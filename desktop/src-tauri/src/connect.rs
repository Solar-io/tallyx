//! "Connect my AI" (plan track C): put Tallyx into an AI program's settings file and take it out
//! again, and switch access on and off (`mcp.rs` reads that switch).
//!
//! A settings file is backed up before it changes, only the `tallyx` entry is touched, and a file
//! that cannot be read is left exactly as it was.
use crate::mcp;
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;
use std::fs;
use std::io::{self, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const ENTRY: &str = "tallyx";
const MOVE_FIRST: &str = "Move Tallyx to Applications first, then open it from there.";

#[derive(Clone, Copy)]
enum Client {
    ClaudeDesktop,
    ClaudeCode,
    Codex,
}

const CLIENTS: [Client; 3] = [Client::ClaudeDesktop, Client::ClaudeCode, Client::Codex];
/// A program set up by hand: no file of ours to edit, only the switch.
const OTHER: &str = "other";

impl Client {
    fn id(self) -> &'static str {
        match self {
            Client::ClaudeDesktop => "claude-desktop",
            Client::ClaudeCode => "claude-code",
            Client::Codex => "codex",
        }
    }

    fn config(self, home: &Path) -> PathBuf {
        match self {
            Client::ClaudeDesktop => home.join("Library/Application Support/Claude/claude_desktop_config.json"),
            Client::ClaudeCode => home.join(".claude.json"),
            Client::Codex => home.join(".codex/config.toml"),
        }
    }
}

/// A saved path into the disk image or a quarantine folder stops working once that goes away.
fn installed(exe: &Path, home: &Path) -> bool {
    exe.starts_with("/Applications") || exe.starts_with(home.join("Applications"))
}

/// The command in an entry this app (at any path) wrote.
fn ours(command: Option<&str>, args: &[&str]) -> bool {
    command.is_some_and(|c| c.ends_with("/Contents/MacOS/tallyx")) && args == ["mcp"]
}

#[derive(Debug, PartialEq)]
enum State {
    Connected,
    NotConnected,
    /// Someone else's entry is already called `tallyx`.
    Taken,
    Unreadable,
}

impl State {
    fn name(&self) -> &'static str {
        match self {
            State::Connected => "connected",
            State::NotConnected => "not_connected",
            State::Taken => "taken",
            State::Unreadable => "unreadable",
        }
    }
}

enum Doc {
    Json(Map<String, Value>),
    Toml(toml_edit::DocumentMut),
}

impl Doc {
    /// A missing or empty file is an empty document. Anything unexpected is None.
    fn read(client: Client, path: &Path) -> Option<Doc> {
        let text = match fs::read_to_string(path) {
            Ok(text) => text,
            Err(e) if e.kind() == io::ErrorKind::NotFound => String::new(),
            Err(_) => return None,
        };
        match client {
            Client::Codex => {
                let doc: toml_edit::DocumentMut = text.parse().ok()?;
                if doc.get("mcp_servers").is_some_and(|s| s.as_table_like().is_none()) {
                    return None;
                }
                Some(Doc::Toml(doc))
            }
            _ => {
                let map: Map<String, Value> = if text.trim().is_empty() { Map::new() } else { serde_json::from_str(&text).ok()? };
                if map.get("mcpServers").is_some_and(|s| !s.is_object()) {
                    return None;
                }
                Some(Doc::Json(map))
            }
        }
    }

    /// The `tallyx` entry's command and arguments, if there is an entry.
    fn entry(&self) -> Option<(Option<String>, Vec<String>)> {
        match self {
            Doc::Json(map) => {
                let entry = map.get("mcpServers")?.get(ENTRY)?;
                let args = entry["args"].as_array().map(|a| a.iter().map(|v| v.as_str().unwrap_or("?").to_string()).collect());
                Some((entry["command"].as_str().map(String::from), args.unwrap_or_default()))
            }
            Doc::Toml(doc) => {
                let entry = doc.get("mcp_servers")?.as_table_like()?.get(ENTRY)?;
                let entry = entry.as_table_like();
                let command = entry.and_then(|e| e.get("command")).and_then(|c| c.as_str()).map(String::from);
                let args = entry
                    .and_then(|e| e.get("args"))
                    .and_then(|a| a.as_array())
                    .map(|a| a.iter().map(|v| v.as_str().unwrap_or("?").to_string()).collect());
                Some((command, args.unwrap_or_default()))
            }
        }
    }

    fn state(&self) -> State {
        match self.entry() {
            None => State::NotConnected,
            Some((command, args)) if ours(command.as_deref(), &args.iter().map(String::as_str).collect::<Vec<_>>()) => State::Connected,
            Some(_) => State::Taken,
        }
    }

    fn add(&mut self, client: Client, exe: &str) {
        match self {
            Doc::Json(map) => {
                let entry = match client {
                    Client::ClaudeCode => json!({ "type": "stdio", "command": exe, "args": ["mcp"], "env": {} }),
                    _ => json!({ "command": exe, "args": ["mcp"] }),
                };
                let servers = map.entry("mcpServers").or_insert_with(|| json!({}));
                servers.as_object_mut().expect("checked on read").insert(ENTRY.into(), entry);
            }
            Doc::Toml(doc) => {
                if doc.get("mcp_servers").is_none() {
                    let mut servers = toml_edit::Table::new();
                    servers.set_implicit(true);
                    doc.insert("mcp_servers", toml_edit::Item::Table(servers));
                }
                let mut args = toml_edit::Array::new();
                args.push("mcp");
                // An inline `mcp_servers = { ... }` takes inline values only.
                if let Some(inline) = doc["mcp_servers"].as_inline_table_mut() {
                    let mut entry = toml_edit::InlineTable::new();
                    entry.insert("command", exe.into());
                    entry.insert("args", args.into());
                    inline.insert(ENTRY, entry.into());
                } else {
                    let mut entry = toml_edit::Table::new();
                    entry.insert("command", toml_edit::value(exe));
                    entry.insert("args", toml_edit::value(args));
                    doc["mcp_servers"][ENTRY] = toml_edit::Item::Table(entry);
                }
            }
        }
    }

    fn remove(&mut self) {
        match self {
            Doc::Json(map) => {
                if let Some(servers) = map.get_mut("mcpServers").and_then(Value::as_object_mut) {
                    servers.shift_remove(ENTRY);
                }
            }
            Doc::Toml(doc) => {
                if let Some(servers) = doc.get_mut("mcp_servers").and_then(|s| s.as_table_like_mut()) {
                    servers.remove(ENTRY);
                }
            }
        }
    }

    fn text(&self) -> String {
        match self {
            Doc::Json(map) => serde_json::to_string_pretty(map).expect("a JSON map serialises") + "\n",
            Doc::Toml(doc) => doc.to_string(),
        }
    }
}

/// Keep a copy of the old file, then replace it in one step, with its permissions. A symlinked
/// settings file stays a symlink.
fn replace(path: &Path, text: &str) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let name = target.file_name().and_then(|n| n.to_str()).unwrap_or("settings");
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let mode = match fs::metadata(&target) {
        Ok(meta) => {
            fs::copy(&target, target.with_file_name(format!("{name}.tallyx-backup-{stamp}")))?;
            meta.permissions().mode() & 0o777
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => 0o600,
        Err(e) => return Err(e),
    };
    let temp = target.with_file_name(format!(".{name}.tallyx-{}", std::process::id()));
    let written = (|| {
        let mut file = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(mode).open(&temp)?;
        file.set_permissions(fs::Permissions::from_mode(mode))?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        fs::rename(&temp, &target)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written
}

/// Who switched access on. Empty means off, and the file is removed.
fn connected(dir: &Path) -> BTreeSet<String> {
    fs::read_to_string(dir.join(mcp::ENABLED_FILE))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn save_connected(dir: &Path, who: &BTreeSet<String>) -> io::Result<()> {
    let file = dir.join(mcp::ENABLED_FILE);
    if who.is_empty() {
        return match fs::remove_file(file) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
    }
    mcp::private_dir(dir)?;
    fs::write(file, serde_json::to_string(who)?)
}

struct Setup {
    home: PathBuf,
    dir: PathBuf,
    exe: PathBuf,
}

impl Setup {
    fn status(&self) -> Value {
        let clients: Vec<Value> = CLIENTS
            .iter()
            .map(|&c| {
                let path = c.config(&self.home);
                let state = Doc::read(c, &path).map_or(State::Unreadable, |d| d.state());
                json!({ "id": c.id(), "state": state.name(), "configPath": path })
            })
            .collect();
        let who = connected(&self.dir);
        json!({
            "enabled": mcp::enabled(&self.dir),
            "other": who.contains(OTHER),
            "blocked": (!installed(&self.exe, &self.home)).then_some(MOVE_FIRST),
            "clients": clients,
            "manual": { "command": self.exe, "args": ["mcp"] },
        })
    }

    fn client(&self, id: &str) -> Result<Option<Client>, String> {
        if id == OTHER {
            return Ok(None);
        }
        CLIENTS.iter().find(|c| c.id() == id).map(|&c| Some(c)).ok_or_else(|| format!("unknown program: {id}"))
    }

    fn connect(&self, id: &str) -> Result<(), String> {
        let client = self.client(id)?;
        if !installed(&self.exe, &self.home) {
            return Err(MOVE_FIRST.into());
        }
        let exe = self.exe.to_str().ok_or("Tallyx's own path cannot be written to a settings file")?;
        if let Some(client) = client {
            let path = client.config(&self.home);
            let mut doc = Doc::read(client, &path).ok_or_else(|| unreadable(&path))?;
            if doc.state() == State::Taken {
                return Err(format!("{} already has another entry called tallyx. Remove or rename it first.", path.display()));
            }
            if doc.entry() != Some((Some(exe.to_string()), vec!["mcp".to_string()])) {
                doc.add(client, exe);
                replace(&path, &doc.text()).map_err(|e| format!("{} could not be changed: {e}", path.display()))?;
            }
        }
        let mut who = connected(&self.dir);
        who.insert(id.to_string());
        save_connected(&self.dir, &who).map_err(|e| e.to_string())
    }

    fn remove_entry(&self, client: Client) -> Result<(), String> {
        let path = client.config(&self.home);
        let mut doc = Doc::read(client, &path).ok_or_else(|| unreadable(&path))?;
        if doc.state() != State::Connected {
            return Ok(());
        }
        doc.remove();
        replace(&path, &doc.text()).map_err(|e| format!("{} could not be changed: {e}", path.display()))
    }

    /// `all` switches access off first, so it is off even if a settings file cannot be edited.
    fn disconnect(&self, id: &str) -> Result<(), String> {
        if id == "all" {
            save_connected(&self.dir, &BTreeSet::new()).map_err(|e| e.to_string())?;
            let failed: Vec<String> = CLIENTS.iter().filter_map(|&c| self.remove_entry(c).err()).collect();
            return if failed.is_empty() { Ok(()) } else { Err(failed.join(" ")) };
        }
        if let Some(client) = self.client(id)? {
            self.remove_entry(client)?;
        }
        let mut who = connected(&self.dir);
        who.remove(id);
        save_connected(&self.dir, &who).map_err(|e| e.to_string())
    }
}

fn unreadable(path: &Path) -> String {
    format!("{} could not be read, so it was left unchanged.", path.display())
}

#[tauri::command]
pub fn connect(app: AppHandle, action: String, args: Value) -> Result<Value, String> {
    let setup = Setup {
        home: app.path().home_dir().map_err(|e| e.to_string())?,
        dir: app.path().app_data_dir().map_err(|e| e.to_string())?,
        exe: std::env::current_exe().map_err(|e| e.to_string())?,
    };
    let client = args["client"].as_str().unwrap_or("");
    match action.as_str() {
        "status" => {}
        "connect" => setup.connect(client)?,
        "disconnect" => setup.disconnect(client)?,
        _ => return Err(format!("unknown action: {action}")),
    }
    Ok(setup.status())
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXE: &str = "/Applications/Tallyx.app/Contents/MacOS/tallyx";

    fn setup(home: &Path) -> Setup {
        Setup { home: home.into(), dir: home.join("data"), exe: EXE.into() }
    }

    fn write(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn read(path: &Path) -> String {
        fs::read_to_string(path).unwrap()
    }

    fn backups(dir: &Path) -> Vec<PathBuf> {
        fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()).filter(|p| p.to_str().unwrap().contains(".tallyx-backup-")).collect()
    }

    const DESKTOP: &str = "{\n  \"zeta\": 1,\n  \"mcpServers\": {\n    \"other\": {\n      \"command\": \"x\"\n    }\n  },\n  \"alpha\": 2\n}\n";
    const CODEX: &str = "# mine\nmodel = \"m\"\n\n[mcp_servers.other]\ncommand = \"x\" # keep\n";

    #[test]
    fn other_tools_survive_connect_and_disconnect() {
        let home = tempfile::tempdir().unwrap();
        let s = setup(home.path());
        let desktop = Client::ClaudeDesktop.config(home.path());
        let codex = Client::Codex.config(home.path());
        write(&desktop, DESKTOP);
        write(&codex, CODEX);
        fs::set_permissions(&desktop, fs::Permissions::from_mode(0o640)).unwrap();

        for id in ["claude-desktop", "claude-code", "codex"] {
            s.connect(id).unwrap();
        }
        let parsed: Value = serde_json::from_str(&read(&desktop)).unwrap();
        assert_eq!(parsed["mcpServers"]["tallyx"], json!({ "command": EXE, "args": ["mcp"] }));
        assert_eq!(parsed["mcpServers"]["other"], json!({ "command": "x" }));
        // Keys stay in the order the person had them.
        assert_eq!(parsed.as_object().unwrap().keys().collect::<Vec<_>>(), ["zeta", "mcpServers", "alpha"]);
        assert!(read(&codex).starts_with(CODEX), "{}", read(&codex));
        assert!(read(&codex).contains("[mcp_servers.tallyx]\ncommand = \"/Applications/Tallyx.app/Contents/MacOS/tallyx\"\nargs = [\"mcp\"]\n"));
        assert_eq!(read(&backups(desktop.parent().unwrap())[0]), DESKTOP);
        assert_eq!(fs::metadata(&desktop).unwrap().permissions().mode() & 0o777, 0o640);
        assert_eq!(s.status()["clients"][1]["state"], "connected");
        assert!(mcp::enabled(&s.dir));

        // Connecting again changes nothing and makes no second backup.
        s.connect("claude-desktop").unwrap();
        assert_eq!(backups(desktop.parent().unwrap()).len(), 1);

        s.disconnect("claude-desktop").unwrap();
        assert_eq!(read(&desktop), DESKTOP);
        assert!(mcp::enabled(&s.dir), "two programs are still connected");
        s.disconnect("codex").unwrap();
        assert_eq!(read(&codex), CODEX);
        s.disconnect("claude-code").unwrap();
        assert!(!mcp::enabled(&s.dir));
    }

    #[test]
    fn a_broken_settings_file_is_left_untouched() {
        let home = tempfile::tempdir().unwrap();
        let s = setup(home.path());
        for (client, broken) in [
            (Client::ClaudeDesktop, "{ \"mcpServers\": {,"),
            (Client::ClaudeCode, "{ \"mcpServers\": [] }"),
            (Client::Codex, "[mcp_servers\n"),
        ] {
            let path = client.config(home.path());
            write(&path, broken);
            assert!(s.connect(client.id()).unwrap_err().contains("left unchanged"));
            assert!(s.disconnect(client.id()).is_err());
            assert_eq!(read(&path), broken);
            assert!(backups(path.parent().unwrap()).is_empty());
        }
        assert!(!mcp::enabled(&s.dir));
    }

    #[test]
    fn someone_elses_tallyx_entry_is_not_overwritten_or_removed() {
        let home = tempfile::tempdir().unwrap();
        let s = setup(home.path());
        let path = Client::ClaudeDesktop.config(home.path());
        let theirs = r#"{"mcpServers":{"tallyx":{"command":"node","args":["dist/index.js"]}}}"#;
        write(&path, theirs);
        assert_eq!(s.status()["clients"][0]["state"], "taken");
        assert!(s.connect("claude-desktop").unwrap_err().contains("already has another entry"));
        s.disconnect("claude-desktop").unwrap();
        assert_eq!(read(&path), theirs);
    }

    #[test]
    fn a_symlinked_settings_file_stays_a_symlink() {
        let home = tempfile::tempdir().unwrap();
        let s = setup(home.path());
        let real = home.path().join("dotfiles/claude.json");
        write(&real, "{}");
        std::os::unix::fs::symlink(&real, Client::ClaudeCode.config(home.path())).unwrap();
        s.connect("claude-code").unwrap();
        assert!(fs::symlink_metadata(Client::ClaudeCode.config(home.path())).unwrap().file_type().is_symlink());
        assert!(read(&real).contains(EXE));
    }

    #[test]
    fn connecting_is_refused_outside_applications() {
        let home = tempfile::tempdir().unwrap();
        for exe in [
            "/Volumes/Tallyx/Tallyx.app/Contents/MacOS/tallyx",
            "/private/var/folders/ab/T/AppTranslocation/1/d/Tallyx.app/Contents/MacOS/tallyx",
        ] {
            let s = Setup { exe: exe.into(), ..setup(home.path()) };
            assert!(s.connect("claude-desktop").unwrap_err().contains("Move Tallyx to Applications first"));
            assert!(s.connect("other").is_err());
            assert!(!Client::ClaudeDesktop.config(home.path()).exists());
            assert!(!mcp::enabled(&s.dir));
        }
        assert!(installed(&home.path().join("Applications/Tallyx.app/x"), home.path()));
    }

    #[test]
    fn turning_everything_off_works_even_with_one_broken_file() {
        let home = tempfile::tempdir().unwrap();
        let s = setup(home.path());
        s.connect("other").unwrap();
        s.connect("claude-code").unwrap();
        write(&Client::Codex.config(home.path()), "[broken");
        assert!(s.disconnect("all").is_err());
        assert!(!mcp::enabled(&s.dir));
        assert!(!read(&Client::ClaudeCode.config(home.path())).contains("tallyx"));
    }
}
