//! Backup files on disk. The page never names a path: it names a library (`lib-…`) and one of
//! Tallyx's own backup file names. Everything lives in `<app data>/backups/<library>/`, and is
//! copied to `<chosen folder>/Tallyx Backups/<library>/` when the user picked a second folder in
//! the system's folder dialog. A new, empty library gets its own folder, so it can never
//! overwrite or prune the backups of the one before it.
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
};
use tauri::{AppHandle, Manager};

const LIVE: &str = "tallyx-live.json";
const MIRROR: &str = "Tallyx Backups";
/// Where the chosen second folder is remembered.
const CHOSEN: &str = "backup-folder";

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// `tallyx-live.json` or `tallyx-backup-YYYY-MM-DD-HHMMSS.json`.
fn is_dated(n: &str) -> bool {
    let Some(stamp) = n
        .strip_prefix("tallyx-backup-")
        .and_then(|r| r.strip_suffix(".json"))
    else {
        return false;
    };
    stamp.len() == 17
        && stamp.bytes().enumerate().all(|(i, b)| match i {
            4 | 7 | 10 => b == b'-',
            _ => b.is_ascii_digit(),
        })
}

fn file_name(n: &str) -> Result<&str, String> {
    if n == LIVE || is_dated(n) {
        Ok(n)
    } else {
        Err("not a Tallyx backup file name".into())
    }
}

fn library_name(n: &str) -> Result<&str, String> {
    let ok = n.strip_prefix("lib-").is_some_and(|id| {
        !id.is_empty()
            && id.len() <= 64
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    });
    if ok {
        Ok(n)
    } else {
        Err("not a library name".into())
    }
}

/// Write beside, sync, rename: a crash leaves the old file or the new one, never half.
fn write_atomic(dir: &Path, file: &str, bytes: &[u8]) -> Result<(), String> {
    static N: AtomicUsize = AtomicUsize::new(0);
    fs::create_dir_all(dir).map_err(err)?;
    let tmp = dir.join(format!(
        ".tallyx-{}-{}.tmp",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let done = (|| {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        fs::rename(&tmp, dir.join(file))
    })();
    if done.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    done.map_err(err)
}

/// The two places. `chosen` is the second folder, whether or not it is there right now.
struct Store {
    own: PathBuf,
    chosen: Option<PathBuf>,
}

impl Store {
    fn at(data: &Path) -> Store {
        let chosen = fs::read_to_string(data.join(CHOSEN))
            .ok()
            .filter(|s| !s.is_empty());
        Store {
            own: data.join("backups"),
            chosen: chosen.map(PathBuf::from),
        }
    }

    /// The copy's folder. The chosen folder itself is never re-created: with its drive
    /// unplugged, the copy must fail rather than land on the system disk.
    fn mirror(&self, library: &str) -> Option<Result<PathBuf, String>> {
        let root = self.chosen.as_ref()?;
        Some((|| {
            if !root.is_dir() {
                return Err("the second backup folder is not available".to_string());
            }
            let top = root.join(MIRROR);
            let dir = top.join(library);
            // a link here would send writes and removals outside the chosen folder
            if top.is_symlink() || dir.is_symlink() {
                return Err(
                    "the second backup folder holds a link where a folder should be".to_string(),
                );
            }
            Ok(dir)
        })())
    }

    fn list(&self, library: &str) -> Result<Vec<String>, String> {
        let dir = self.own.join(library_name(library)?);
        let entries = match fs::read_dir(dir) {
            Ok(e) => e,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(err(e)),
        };
        let mut names: Vec<String> = entries
            .filter_map(|e| e.ok()?.file_name().into_string().ok())
            .filter(|n| file_name(n).is_ok())
            .collect();
        names.sort();
        Ok(names)
    }

    fn read(&self, library: &str, name: &str) -> Result<String, String> {
        fs::read_to_string(self.own.join(library_name(library)?).join(file_name(name)?))
            .map_err(err)
    }

    /// Ok(Some(warning)) when the file is safe in the app's folder but the copy failed.
    fn write(&self, library: &str, name: &str, text: &str) -> Result<Option<String>, String> {
        let (library, name) = (library_name(library)?, file_name(name)?);
        write_atomic(&self.own.join(library), name, text.as_bytes())?;
        let copy = self
            .mirror(library)
            .map(|d| d.and_then(|d| write_atomic(&d, name, text.as_bytes())));
        Ok(copy.and_then(Result::err))
    }

    /// Only dated files are ever removed.
    fn remove(&self, library: &str, name: &str) -> Result<(), String> {
        let library = library_name(library)?;
        if !is_dated(name) {
            return Err("only dated backups are removed".into());
        }
        fs::remove_file(self.own.join(library).join(name)).map_err(err)?;
        if let Some(Ok(dir)) = self.mirror(library) {
            let _ = fs::remove_file(dir.join(name));
        }
        Ok(())
    }

    /// Libraries that have at least one dated backup.
    fn libraries(&self) -> Vec<String> {
        let Ok(entries) = fs::read_dir(&self.own) else {
            return Vec::new();
        };
        entries
            .filter_map(|e| e.ok()?.file_name().into_string().ok())
            .filter(|l| {
                self.list(l)
                    .is_ok_and(|names| names.iter().any(|n| is_dated(n)))
            })
            .collect()
    }

    /// Bring a newly chosen folder up to date. A file already there is left as it is, except
    /// the live one.
    fn copy_all(&self) -> Result<(), String> {
        for library in self.libraries() {
            let Some(to) = self.mirror(&library) else {
                return Ok(());
            };
            let to = to?;
            for name in self.list(&library)? {
                if name == LIVE || !to.join(&name).exists() {
                    write_atomic(&to, &name, self.read(&library, &name)?.as_bytes())?;
                }
            }
        }
        Ok(())
    }
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(err)
}

fn store(app: &AppHandle) -> Result<Store, String> {
    Ok(Store::at(&data_dir(app)?))
}

#[tauri::command]
pub fn backup_libraries(app: AppHandle) -> Result<Vec<String>, String> {
    Ok(store(&app)?.libraries())
}

#[tauri::command]
pub fn backup_list(app: AppHandle, library: String) -> Result<Vec<String>, String> {
    store(&app)?.list(&library)
}

#[tauri::command]
pub fn backup_read(app: AppHandle, library: String, name: String) -> Result<String, String> {
    store(&app)?.read(&library, &name)
}

#[tauri::command]
pub fn backup_write(
    app: AppHandle,
    library: String,
    name: String,
    text: String,
) -> Result<Option<String>, String> {
    store(&app)?.write(&library, &name, &text)
}

#[tauri::command]
pub fn backup_remove(app: AppHandle, library: String, name: String) -> Result<(), String> {
    store(&app)?.remove(&library, &name)
}

/// The second folder, or null.
#[tauri::command]
pub fn backup_folder(app: AppHandle) -> Result<Option<String>, String> {
    Ok(store(&app)?.chosen.map(|p| p.display().to_string()))
}

/// Ask for the second folder. Async: the dialog must not block the main thread.
#[tauri::command]
pub async fn backup_folder_pick(app: AppHandle) -> Result<Option<String>, String> {
    let Some(picked) = rfd::AsyncFileDialog::new().pick_folder().await else {
        return Ok(None);
    };
    let path = picked.path();
    let text = path.to_str().ok_or("that folder's name cannot be used")?;
    let data = data_dir(&app)?;
    write_atomic(&data, CHOSEN, text.as_bytes())?;
    Store::at(&data).copy_all()?;
    Ok(Some(text.to_string()))
}

#[tauri::command]
pub fn backup_folder_clear(app: AppHandle) -> Result<(), String> {
    match fs::remove_file(data_dir(&app)?.join(CHOSEN)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(err(e)),
        _ => Ok(()),
    }
}

/// Show the app's own backup folder in Finder.
#[tauri::command]
pub fn backup_reveal(app: AppHandle) -> Result<(), String> {
    let dir = store(&app)?.own;
    fs::create_dir_all(&dir).map_err(err)?;
    open::that_detached(dir).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "tallyx-backup-2026-12-23-101500.json";
    const B: &str = "tallyx-backup-2026-12-23-101600.json";

    #[test]
    fn only_tallyx_backups_in_a_library_folder_can_be_named() {
        let dir = tempfile::tempdir().unwrap();
        let s = Store::at(dir.path());
        for name in [
            "../x.json",
            "tallyx-backup-2026-12-23-101500.json/..",
            "notes.txt",
            "tallyx-backup-x.json",
        ] {
            assert!(s.write("lib-a", name, "{}").is_err(), "{name}");
        }
        for library in ["..", "lib-", "lib-../a", "other"] {
            assert!(s.write(library, A, "{}").is_err(), "{library}");
        }
        assert!(!dir.path().join("x.json").exists());
    }

    #[test]
    fn writes_reads_lists_and_removes_dated_files_only() {
        let dir = tempfile::tempdir().unwrap();
        let s = Store::at(dir.path());
        assert_eq!(s.libraries(), Vec::<String>::new());
        assert_eq!(s.write("lib-a", A, "one").unwrap(), None);
        s.write("lib-a", LIVE, "one").unwrap();
        s.write("lib-b", B, "two").unwrap();
        assert_eq!(s.read("lib-a", A).unwrap(), "one");
        assert_eq!(s.list("lib-a").unwrap(), [A, LIVE]);
        let mut libs = s.libraries();
        libs.sort();
        assert_eq!(libs, ["lib-a", "lib-b"]);
        assert!(s.remove("lib-a", LIVE).is_err());
        s.remove("lib-a", A).unwrap();
        assert_eq!(s.list("lib-a").unwrap(), [LIVE]);
    }

    #[test]
    fn the_second_folder_gets_a_copy_and_is_never_recreated() {
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        Store::at(dir.path()).write("lib-a", A, "one").unwrap();
        fs::write(dir.path().join(CHOSEN), other.path().to_str().unwrap()).unwrap();
        let s = Store::at(dir.path());
        s.copy_all().unwrap();
        assert_eq!(s.write("lib-a", B, "two").unwrap(), None);
        let copy = other.path().join(MIRROR).join("lib-a");
        assert_eq!(fs::read_to_string(copy.join(A)).unwrap(), "one");
        assert_eq!(fs::read_to_string(copy.join(B)).unwrap(), "two");
        // unplugged: the app's own copy is still written, and says the other was not
        let gone = other.path().to_path_buf();
        drop(other);
        assert!(s.write("lib-a", B, "three").unwrap().is_some());
        assert_eq!(s.read("lib-a", B).unwrap(), "three");
        assert!(!gone.exists());
    }
}
