//! Sync through this Mac: runs `tallyx-lanhost` (desktop/lanhost, devsync's LAN host) while the page
//! asks for it. Off until then. The child's standard input is a pipe this process holds, so it ends
//! when Tallyx stops it, quits or dies.
use std::{
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Manager, State};

const PROGRAM: &str = "tallyx-lanhost";
const DATA: &str = "lanhost";
/// The listener retries a busy port for about a second before it takes another.
const START_LIMIT: Duration = Duration::from_secs(10);

#[derive(Default)]
pub struct Host(Mutex<Option<Running>>);

struct Running {
    child: Child,
    mailbox: String,
    port: u16,
}

impl Running {
    fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(serde::Serialize)]
pub struct Started {
    port: u16,
    /// This Mac's Bonjour name (`Name.local`), which pairing codes carry so they outlive a new IP address.
    name: String,
}

/// base64url of an exact length: what a mailbox id (22) and an auth key (43) look like.
fn is_b64url(s: &str, len: usize) -> bool {
    s.len() == len
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn start(
    program: &Path,
    data: &Path,
    mailbox: &str,
    auth_key: &str,
    port: u16,
) -> Result<Running, String> {
    let mut child = Command::new(program)
        .arg("--data")
        .arg(data.join(mailbox))
        .arg("--port")
        .arg(port.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|e| format!("the local network host could not be started: {e}"))?;
    // on standard input, never an argument: other users of the Mac can list arguments
    let told = match child.stdin.as_mut() {
        Some(pipe) => writeln!(pipe, "{mailbox} {auth_key}").and_then(|()| pipe.flush()),
        None => Err(std::io::ErrorKind::BrokenPipe.into()),
    };
    let out = child.stdout.take();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        if let Some(out) = out {
            let _ = BufReader::new(out).read_line(&mut line);
        }
        let _ = tx.send(line);
    });
    let mut running = Running {
        child,
        mailbox: mailbox.to_string(),
        port: 0,
    };
    let line = rx.recv_timeout(START_LIMIT).unwrap_or_default();
    match line.trim().strip_prefix("listening ").and_then(|p| p.parse().ok()) {
        Some(bound) if told.is_ok() => {
            running.port = bound;
            Ok(running)
        }
        // dropping `running` ends the child
        _ => Err("the local network host did not start (it needs macOS 14 or later)".into()),
    }
}

fn bonjour_name() -> Result<String, String> {
    let out = Command::new("/usr/sbin/scutil")
        .args(["--get", "LocalHostName"])
        .output()
        .map_err(|e| e.to_string())?;
    let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err(
            "this Mac has no local network name. Set one in System Settings, General, Sharing."
                .into(),
        );
    }
    Ok(format!("{name}.local"))
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join(DATA))
}

/// Listen for this mailbox (and only this one). Asking again for the same one changes nothing.
/// `port` is the one used before, or 0.
#[tauri::command]
pub async fn lan_host_start(
    app: AppHandle,
    host: State<'_, Host>,
    mailbox_id: String,
    auth_key: String,
    port: u16,
) -> Result<Started, String> {
    if !is_b64url(&mailbox_id, 22) || !is_b64url(&auth_key, 43) {
        return Err("not a library mailbox".into());
    }
    let name = bonjour_name()?;
    let program = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .with_file_name(PROGRAM);
    let data = data_dir(&app)?;
    let mut slot = host.0.lock().map_err(|e| e.to_string())?;
    if let Some(running) = slot.as_mut() {
        if running.mailbox == mailbox_id && running.alive() {
            return Ok(Started {
                port: running.port,
                name,
            });
        }
    }
    *slot = None; // the old one lets go of its port first
    let running = start(&program, &data, &mailbox_id, &auth_key, port)?;
    let port = running.port;
    *slot = Some(running);
    Ok(Started { port, name })
}

#[tauri::command]
pub fn lan_host_stop(host: State<'_, Host>) -> Result<(), String> {
    *host.0.lock().map_err(|e| e.to_string())? = None;
    Ok(())
}

/// Delete the host's copy of one library (sync was turned off on this Mac).
#[tauri::command]
pub fn lan_host_remove(
    app: AppHandle,
    host: State<'_, Host>,
    mailbox_id: String,
) -> Result<(), String> {
    if !is_b64url(&mailbox_id, 22) {
        return Err("not a library mailbox".into());
    }
    let mut slot = host.0.lock().map_err(|e| e.to_string())?;
    if slot.as_ref().is_some_and(|r| r.mailbox == mailbox_id) {
        *slot = None;
    }
    match std::fs::remove_dir_all(data_dir(&app)?.join(mailbox_id)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    const MAILBOX: &str = "AAAAAAAAAAAAAAAAAAAAAA";
    const KEY: &str = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

    fn script(dir: &Path, body: &str) -> PathBuf {
        let path = dir.join("fake-host");
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        path
    }

    #[test]
    fn only_base64url_of_the_right_length_is_a_mailbox() {
        assert!(is_b64url(MAILBOX, 22));
        assert!(is_b64url(KEY, 43));
        for bad in ["", "../AAAAAAAAAAAAAAAAAAA", "AAAAAAAAAAAAAAAAAAAAA/", "AAAA"] {
            assert!(!is_b64url(bad, 22), "{bad}");
        }
    }

    #[test]
    fn the_secret_goes_to_standard_input_and_stopping_ends_the_host() {
        let dir = tempfile::tempdir().unwrap();
        let seen = dir.path().join("seen");
        let program = script(
            dir.path(),
            &format!(
                "read line; echo \"$* | $line\" > '{}'; echo 'listening 4567'; exec cat >/dev/null",
                seen.display()
            ),
        );
        let mut running = start(&program, dir.path(), MAILBOX, KEY, 12).unwrap();
        assert_eq!(running.port, 4567);
        assert!(running.alive());
        let pid = running.child.id() as libc::pid_t;
        assert_eq!(
            std::fs::read_to_string(&seen).unwrap().trim(),
            format!(
                "--data {} --port 12 | {MAILBOX} {KEY}",
                dir.path().join(MAILBOX).display()
            )
        );
        drop(running);
        // SAFETY: signal 0 only asks whether the process exists
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
    }

    #[test]
    fn a_host_that_says_nothing_useful_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let program = script(dir.path(), "read line; exit 1");
        assert!(start(&program, dir.path(), MAILBOX, KEY, 0).is_err());
        assert!(start(&dir.path().join("missing"), dir.path(), MAILBOX, KEY, 0).is_err());
    }
}
