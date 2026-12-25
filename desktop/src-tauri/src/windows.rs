//! New windows and downloads. The page never gets a second window: web links go to the browser.
use crate::links;
use std::path::{Path, PathBuf};
use tauri::{
    webview::{DownloadEvent, NewWindowResponse},
    AppHandle, Manager, Url,
};

/// What Tallyx saves (backups, exports) and other things that open as a document. The page's
/// content names the file, so anything else, scripts and programs above all (.command, .app,
/// .exe, .lnk, .url, .scpt...), gets `.txt` on the end and opens in a text editor.
const DOCUMENTS: [&str; 12] = [
    "json", "csv", "txt", "md", "ics", "png", "jpg", "jpeg", "gif", "webp", "pdf", "zip",
];

/// Names Windows treats as devices, whatever their extension.
const RESERVED: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// One harmless file name made from what the page asked for.
pub fn safe_name(asked: &str) -> String {
    let invisible = |c: char| matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}');
    let cleaned: String = asked
        .chars()
        .filter(|c| !c.is_control() && !invisible(*c))
        .map(|c| if "/\\:<>\"|?*".contains(c) { '_' } else { c })
        .collect();
    // no hidden files, and nothing Windows would silently trim off the end
    let trimmed = cleaned
        .trim_start_matches(|c: char| c == '.' || c.is_whitespace())
        .trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    let mut name: String = trimmed.chars().take(120).collect();
    let extension = trimmed
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase());
    let document = extension.as_deref().is_some_and(|e| DOCUMENTS.contains(&e));
    if name.is_empty() {
        name = "tallyx-download".into();
    } else if name.len() < trimmed.len() {
        // cut short: put the real extension back, so the check above still describes the file
        if let Some(e) = &extension {
            name = format!("{name}.{}", e.chars().take(10).collect::<String>());
        }
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_lowercase();
    if RESERVED.contains(&stem.as_str()) {
        name = format!("_{name}");
    }
    if !document {
        name.push_str(".txt");
    }
    name
}

/// `name`, or `name (2)`, `name (3)`...: an export never replaces an earlier file.
pub fn unused(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .map(|e| format!(".{e}"))
        .unwrap_or_default();
    let mut i = 2;
    loop {
        let next = dir.join(format!("{stem} ({i}){ext}"));
        if !next.exists() {
            return next;
        }
        i += 1;
    }
}

/// Put every download in the Downloads folder and tell the page its name.
pub fn download(app: &AppHandle, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { destination, .. } => {
            let Ok(dir) = app.path().download_dir() else {
                return false;
            };
            let name = safe_name(
                destination
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(""),
            );
            // The web view writes the file, and refuses to write over one that appears meanwhile.
            *destination = unused(&dir, &name);
            announce(app, destination.clone());
        }
        DownloadEvent::Finished { success: false, .. } => tell(app, "", false),
        _ => {}
    }
    true
}

/// Say so once the file is there (the Mac's web view does not report where a download landed).
fn announce(app: &AppHandle, file: PathBuf) {
    let app = app.clone();
    std::thread::spawn(move || {
        for _ in 0..600 {
            std::thread::sleep(std::time::Duration::from_millis(200));
            if file.is_file() {
                let name = file.file_name().and_then(|n| n.to_str()).unwrap_or("");
                return tell(&app, name, true);
            }
        }
    });
}

fn tell(app: &AppHandle, name: &str, ok: bool) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.eval(format!(
            "window.__tallyxDesktop && window.__tallyxDesktop.saved({}, {ok})",
            serde_json::Value::from(name)
        ));
    }
}

/// `window.open` and `target="_blank"`.
pub fn open_window(url: Url) -> NewWindowResponse<tauri::Wry> {
    if !links::stays_in_app(&url) {
        if let Some(url) = links::external(url.as_str()) {
            let _ = open::that_detached(url.as_str());
        }
    }
    NewWindowResponse::Deny
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_download_name_cannot_hide_escape_or_run() {
        for (asked, saved) in [
            (
                "tallyx-backup-2026-12-23-101500.json",
                "tallyx-backup-2026-12-23-101500.json",
            ),
            ("tasks.CSV", "tasks.CSV"),
            ("run.command", "run.command.txt"),
            ("Tallyx.app", "Tallyx.app.txt"),
            ("setup.exe", "setup.exe.txt"),
            ("a.lnk", "a.lnk.txt"),
            ("a.url", "a.url.txt"),
            ("a.scpt", "a.scpt.txt"),
            ("run.command. ", "run.command.txt"),
            (".zshrc", "zshrc.txt"),
            ("../../x.json", "_.._x.json"),
            ("a:b?.json", "a_b_.json"),
            ("gpj.\u{202e}exe", "gpj.exe.txt"),
            ("CON.json", "_CON.json"),
            ("", "tallyx-download.txt"),
            ("...", "tallyx-download.txt"),
        ] {
            assert_eq!(safe_name(asked), saved, "{asked:?}");
        }
        let long = safe_name(&format!("{}.json", "a".repeat(300)));
        assert_eq!(long, format!("{}.json", "a".repeat(120)));
    }

    #[test]
    fn a_download_never_replaces_a_file() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(unused(dir.path(), "a.md"), dir.path().join("a.md"));
        std::fs::write(dir.path().join("a.md"), "1").unwrap();
        std::fs::write(dir.path().join("a (2).md"), "2").unwrap();
        assert_eq!(unused(dir.path(), "a.md"), dir.path().join("a (3).md"));
    }
}
