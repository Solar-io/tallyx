//! Claude access (plan track C).
//!
//! `tallyx mcp` is the program an AI runs. It speaks MCP on stdin/stdout and passes each line to
//! the running app over a Unix socket in the app's data folder, starting the app hidden if it is
//! closed. The app hands the line to the page (`window.__tallyxDesktop.mcp(id, line)`), which owns
//! the tools and the only write path, and the page answers with `mcp_reply`.
//!
//! Socket: newline-delimited UTF-8. The `mcp` process sends one JSON-RPC message per line and gets
//! exactly one line back for each: the response, or an empty line when none is owed.
//!
//! No network port. The folder is 0700 and the socket 0600, so only this account can open it, and
//! requests are refused until Connect my AI is on (`connect.rs`).
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// The app's identifier (tauri.conf.json): permanent, it also names the data folder.
const IDENTIFIER: &str = "online.tallyx.desktop";
/// Present (and naming who was connected) while Connect my AI is on.
pub const ENABLED_FILE: &str = "ai-access.json";
const SOCKET: &str = "mcp.sock";
const LAUNCH_LOCK: &str = "mcp-launch.lock";
/// Longest message either side accepts.
const MAX_LINE: u64 = 1024 * 1024;
/// How long a freshly started app has to open its socket.
const START_WAIT: Duration = Duration::from_secs(20);
/// How long the page has to take a request, and then to answer it.
const RECEIVE_WAIT: Duration = Duration::from_secs(20);
const ANSWER_WAIT: Duration = Duration::from_secs(60);
const RESEND: Duration = Duration::from_millis(250);

const OFF: &str = "AI access is off. Open Tallyx, go to Settings > Connect my AI and connect.";

pub fn data_dir(home: &Path) -> PathBuf {
    home.join("Library/Application Support").join(IDENTIFIER)
}

pub fn enabled(dir: &Path) -> bool {
    dir.join(ENABLED_FILE).is_file()
}

/// The id to answer, or None for a notification (which gets no response).
fn request_id(line: &str) -> Option<Value> {
    let Ok(message) = serde_json::from_str::<Value>(line) else { return Some(Value::Null) };
    match message.get("id") {
        Some(id) if !id.is_null() => Some(id.clone()),
        _ if message.get("method").is_some() => None,
        _ => Some(Value::Null),
    }
}

fn failure(id: Option<Value>, text: &str) -> String {
    match id {
        Some(id) => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32001, "message": text } }).to_string(),
        None => String::new(),
    }
}

/// One line without its newline; None at the end of the stream. An over-long line is an error.
fn read_line(reader: &mut impl BufRead) -> io::Result<Option<String>> {
    let mut buf = Vec::new();
    reader.by_ref().take(MAX_LINE + 1).read_until(b'\n', &mut buf)?;
    if buf.is_empty() {
        return Ok(None);
    }
    if buf.last() == Some(&b'\n') {
        buf.pop();
    } else if buf.len() as u64 > MAX_LINE {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "message too long"));
    }
    String::from_utf8(buf).map(Some).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

fn send_line(stream: &mut impl Write, line: &str) -> io::Result<()> {
    stream.write_all(format!("{line}\n").as_bytes())?;
    stream.flush()
}

// ---------------------------------------------------------------------------------------------
// `tallyx mcp`
// ---------------------------------------------------------------------------------------------

/// Connect, starting the app first if nothing is listening. The lock makes two AI programs that
/// arrive together start it once.
fn connect_or_launch(dir: &Path, launch: &dyn Fn() -> io::Result<()>, wait: Duration) -> io::Result<UnixStream> {
    let socket = dir.join(SOCKET);
    if let Ok(stream) = UnixStream::connect(&socket) {
        return Ok(stream);
    }
    let lock = fs::OpenOptions::new().create(true).truncate(false).write(true).open(dir.join(LAUNCH_LOCK))?;
    // SAFETY: flock on a descriptor we own; released when `lock` is closed.
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) } != 0 {
        return Err(io::Error::last_os_error());
    }
    if let Ok(stream) = UnixStream::connect(&socket) {
        return Ok(stream);
    }
    launch()?;
    let until = Instant::now() + wait;
    loop {
        match UnixStream::connect(&socket) {
            Ok(stream) => return Ok(stream),
            Err(e) if Instant::now() >= until => return Err(e),
            Err(_) => std::thread::sleep(Duration::from_millis(100)),
        }
    }
}

struct Link {
    reader: BufReader<UnixStream>,
}

/// Pass stdin to the app and its answers to stdout until stdin closes. A request is sent again
/// only if it never left this process: once the app may have it, a second send could write twice.
fn pipe(
    input: impl BufRead,
    mut output: impl Write,
    dir: &Path,
    launch: &dyn Fn() -> io::Result<()>,
    wait: Duration,
) -> io::Result<()> {
    let mut input = input;
    let mut link: Option<Link> = None;
    while let Some(line) = read_line(&mut input)? {
        if line.trim().is_empty() {
            continue;
        }
        let id = request_id(&line);
        let reply = if !enabled(dir) {
            // Do not start the app only to be refused.
            failure(id, OFF)
        } else {
            match exchange(&mut link, &line, dir, launch, wait) {
                Ok(reply) => reply,
                Err(e) => {
                    link = None;
                    eprintln!("tallyx mcp: {e}");
                    failure(id, "Tallyx did not answer. Check in Tallyx whether the change was made before trying again.")
                }
            }
        };
        if !reply.is_empty() {
            send_line(&mut output, &reply)?;
        }
    }
    Ok(())
}

fn exchange(
    link: &mut Option<Link>,
    line: &str,
    dir: &Path,
    launch: &dyn Fn() -> io::Result<()>,
    wait: Duration,
) -> io::Result<String> {
    // A connection from before the app was quit fails on write; then connect again.
    let sent = link.as_mut().is_some_and(|l| send_line(l.reader.get_mut(), line).is_ok());
    if !sent {
        let mut stream = connect_or_launch(dir, launch, wait)?;
        send_line(&mut stream, line)?;
        *link = Some(Link { reader: BufReader::new(stream) });
    }
    let reader = &mut link.as_mut().expect("connected above").reader;
    reader.get_ref().set_read_timeout(Some(RECEIVE_WAIT + ANSWER_WAIT + Duration::from_secs(5)))?;
    read_line(reader)?.ok_or_else(|| io::Error::new(io::ErrorKind::UnexpectedEof, "Tallyx closed the connection"))
}

/// Start the app without a window. Through `open` when bundled, so it is not the AI program's
/// child and outlives it.
fn launch_app() -> io::Result<()> {
    use std::process::{Command, Stdio};
    let exe = std::env::current_exe()?;
    let bundle = exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app"));
    let mut command = match bundle {
        Some(app) if cfg!(target_os = "macos") => {
            let mut c = Command::new("/usr/bin/open");
            c.arg("-g").arg(app).args(["--args", "--background"]);
            c
        }
        _ => {
            let mut c = Command::new(&exe);
            c.arg("--background");
            c
        }
    };
    // stdout belongs to the protocol.
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map(drop)
}

pub fn run_stdio() -> i32 {
    let Some(home) = std::env::var_os("HOME") else {
        eprintln!("tallyx mcp: HOME is not set");
        return 1;
    };
    let dir = data_dir(Path::new(&home));
    if let Err(e) = private_dir(&dir) {
        eprintln!("tallyx mcp: {}: {e}", dir.display());
        return 1;
    }
    match pipe(io::stdin().lock(), io::stdout().lock(), &dir, &launch_app, START_WAIT) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("tallyx mcp: {e}");
            1
        }
    }
}

// ---------------------------------------------------------------------------------------------
// the app
// ---------------------------------------------------------------------------------------------

pub fn private_dir(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
}

/// Listen on the private socket, replacing one left by an earlier run (only one app runs at once).
fn listen(dir: &Path) -> io::Result<UnixListener> {
    private_dir(dir)?;
    let path = dir.join(SOCKET);
    match fs::remove_file(&path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    let listener = UnixListener::bind(&path)?;
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
    Ok(listener)
}

type Ask = dyn Fn(&str) -> Result<String, &'static str> + Send + Sync;

fn serve(listener: UnixListener, dir: PathBuf, ask: Arc<Ask>) {
    for stream in listener.incoming().flatten() {
        let (dir, ask) = (dir.clone(), ask.clone());
        std::thread::spawn(move || {
            let _ = converse(stream, &dir, &*ask);
        });
    }
}

fn converse(stream: UnixStream, dir: &Path, ask: &Ask) -> io::Result<()> {
    let mut out = stream.try_clone()?;
    let mut reader = BufReader::new(stream);
    while let Some(line) = read_line(&mut reader)? {
        let id = request_id(&line);
        // Checked for every message, so Disconnect takes effect on open connections too.
        let reply = if !enabled(dir) {
            failure(id, OFF)
        } else {
            match ask(&line) {
                // The page's JSON never holds a raw newline; refuse to break the framing if it did.
                Ok(reply) if !reply.contains('\n') => reply,
                Ok(_) => failure(id, "Tallyx gave an unreadable answer."),
                Err(text) => failure(id, text),
            }
        };
        send_line(&mut out, &reply)?;
    }
    Ok(())
}

/// Requests handed to the page and not yet answered.
#[derive(Default)]
struct Waiting(Mutex<HashMap<String, Sender<Value>>>);

impl Waiting {
    fn answer(&self, id: &str, reply: Value) {
        if let Some(tx) = self.0.lock().unwrap().get(id) {
            let _ = tx.send(reply);
        }
    }

    /// Call the page until it says `{received: true}` (it may still be loading), then wait for
    /// `{response}`. Never called again after that, so one request cannot run twice.
    fn ask(&self, message: &str, deliver: &dyn Fn(&str), receive_wait: Duration, answer_wait: Duration) -> Result<String, &'static str> {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let id = NEXT.fetch_add(1, Ordering::Relaxed).to_string();
        let (tx, rx) = channel();
        self.0.lock().unwrap().insert(id.clone(), tx);
        // A JSON string is a JavaScript string literal, so task text cannot become code.
        let script = format!(
            "window.__tallyxDesktop && window.__tallyxDesktop.mcp && window.__tallyxDesktop.mcp({}, {})",
            Value::from(id.as_str()),
            Value::from(message)
        );
        let mut received = false;
        let mut deadline = Instant::now() + receive_wait;
        let result = loop {
            if !received {
                deliver(&script);
            }
            let left = deadline.saturating_duration_since(Instant::now());
            match rx.recv_timeout(if received { left } else { left.min(RESEND) }) {
                Ok(reply) if reply.get("response").is_some() => {
                    break Ok(reply["response"].as_str().unwrap_or("").to_string());
                }
                Ok(_) => {
                    if !received {
                        received = true;
                        deadline = Instant::now() + answer_wait;
                    }
                }
                Err(RecvTimeoutError::Timeout) if Instant::now() < deadline => {}
                Err(_) if received => break Err("Tallyx took too long. Check in Tallyx whether the change was made before trying again."),
                Err(_) => break Err("Tallyx is not ready. Open its window and try again."),
            }
        };
        self.0.lock().unwrap().remove(&id);
        result
    }
}

fn waiting() -> &'static Waiting {
    static WAITING: OnceLock<Waiting> = OnceLock::new();
    WAITING.get_or_init(Waiting::default)
}

pub fn start(app: &AppHandle) {
    let listening = app
        .path()
        .app_data_dir()
        .map_err(io::Error::other)
        .and_then(|dir| listen(&dir).map(|listener| (listener, dir)));
    let (listener, dir) = match listening {
        Ok(found) => found,
        Err(e) => return eprintln!("tallyx: AI programs cannot connect: {e}"),
    };
    let app = app.clone();
    let ask: Arc<Ask> = Arc::new(move |message: &str| {
        let deliver = |script: &str| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.eval(script);
            }
        };
        waiting().ask(message, &deliver, RECEIVE_WAIT, ANSWER_WAIT)
    });
    std::thread::spawn(move || serve(listener, dir, ask));
}

#[tauri::command]
pub fn mcp_reply(id: String, reply: Value) -> Result<(), String> {
    waiting().answer(&id, reply);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    const PING: &str = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
    const NOTE: &str = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;

    /// A short path: a socket address holds about 100 bytes.
    fn dir() -> tempfile::TempDir {
        let d = tempfile::Builder::new().prefix("tx").tempdir_in("/tmp").unwrap();
        fs::write(d.path().join(ENABLED_FILE), "{}").unwrap();
        d
    }

    /// An app that records what it was asked and echoes it back.
    fn app(dir: &Path, seen: Arc<Mutex<Vec<String>>>) {
        let listener = listen(dir).unwrap();
        let dir = dir.to_path_buf();
        let ask: Arc<Ask> = Arc::new(move |line: &str| {
            seen.lock().unwrap().push(line.to_string());
            Ok(if line == NOTE { String::new() } else { format!("answer:{line}") })
        });
        std::thread::spawn(move || serve(listener, dir, ask));
    }

    fn run(dir: &Path, input: &str, launch: &dyn Fn() -> io::Result<()>) -> String {
        let mut out = Vec::new();
        pipe(input.as_bytes(), &mut out, dir, launch, Duration::from_secs(5)).unwrap();
        String::from_utf8(out).unwrap()
    }

    fn never() -> io::Result<()> {
        panic!("the app is running; it must not be started again")
    }

    #[test]
    fn lines_reach_the_app_and_only_responses_come_back() {
        let d = dir();
        let seen = Arc::default();
        app(d.path(), Arc::clone(&seen));
        assert_eq!(run(d.path(), &format!("{PING}\n{NOTE}\n\n{PING}\n"), &never), format!("answer:{PING}\nanswer:{PING}\n"));
        assert_eq!(*seen.lock().unwrap(), vec![PING, NOTE, PING]);
    }

    #[test]
    fn the_socket_and_its_folder_are_for_this_account_only() {
        let d = dir();
        let _listener = listen(d.path()).unwrap();
        let mode = |p: PathBuf| fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(d.path().to_path_buf()), 0o700);
        assert_eq!(mode(d.path().join(SOCKET)), 0o600);
    }

    #[test]
    fn nothing_reaches_the_page_while_access_is_off_and_the_app_is_not_started() {
        let d = dir();
        fs::remove_file(d.path().join(ENABLED_FILE)).unwrap();
        let answer = run(d.path(), &format!("{PING}\n{NOTE}\n"), &never);
        assert_eq!(answer.lines().count(), 1);
        assert!(answer.contains("AI access is off"), "{answer}");

        // The app refuses on its own too: any program of this account can open the socket.
        let seen: Arc<Mutex<Vec<String>>> = Arc::default();
        app(d.path(), seen.clone());
        let mut stream = UnixStream::connect(d.path().join(SOCKET)).unwrap();
        send_line(&mut stream, PING).unwrap();
        let reply = read_line(&mut BufReader::new(stream)).unwrap().unwrap();
        assert!(reply.contains("AI access is off"), "{reply}");
        assert!(seen.lock().unwrap().is_empty());
    }

    #[test]
    fn two_programs_at_once_start_a_closed_app_once_and_both_are_answered() {
        let d = dir();
        let starts = Arc::new(AtomicUsize::new(0));
        let seen: Arc<Mutex<Vec<String>>> = Arc::default();
        let handles: Vec<_> = (0..2)
            .map(|_| {
                let (path, starts, seen) = (d.path().to_path_buf(), starts.clone(), seen.clone());
                std::thread::spawn(move || {
                    let launch = || {
                        starts.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(200));
                        app(&path, seen.clone());
                        Ok(())
                    };
                    run(&path, &format!("{PING}\n").repeat(20), &launch)
                })
            })
            .collect();
        for handle in handles {
            assert_eq!(handle.join().unwrap().lines().count(), 20);
        }
        assert_eq!(starts.load(Ordering::SeqCst), 1);
        assert_eq!(seen.lock().unwrap().len(), 40);
    }

    #[test]
    fn a_request_the_app_may_have_taken_is_not_sent_twice() {
        let d = dir();
        let listener = listen(d.path()).unwrap();
        let taken = Arc::new(AtomicUsize::new(0));
        let count = taken.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                // Read the request, then quit without answering.
                if read_line(&mut BufReader::new(stream)).unwrap().is_some() {
                    count.fetch_add(1, Ordering::SeqCst);
                }
            }
        });
        let answer = run(d.path(), &format!("{PING}\n"), &never);
        assert!(answer.contains("did not answer"), "{answer}");
        assert_eq!(taken.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn the_page_is_called_until_it_takes_the_request_and_not_after() {
        let waiting = Waiting::default();
        let calls = AtomicUsize::new(0);
        let id_of = |script: &str| script.split("mcp(\"").nth(1).unwrap().split('"').next().unwrap().to_string();
        let deliver = |script: &str| {
            // The first two calls find the page still loading.
            if calls.fetch_add(1, Ordering::SeqCst) == 2 {
                waiting.answer(&id_of(script), json!({ "received": true }));
                waiting.answer(&id_of(script), json!({ "response": "done" }));
            }
        };
        assert_eq!(waiting.ask("m", &deliver, Duration::from_secs(5), Duration::from_secs(5)), Ok("done".into()));
        assert_eq!(calls.load(Ordering::SeqCst), 3);

        let taken_only = |script: &str| {
            calls.fetch_add(1, Ordering::SeqCst);
            waiting.answer(&id_of(script), json!({ "received": true }));
        };
        calls.store(0, Ordering::SeqCst);
        let late = waiting.ask("m", &taken_only, Duration::from_secs(5), Duration::from_millis(600));
        assert!(late.unwrap_err().contains("took too long"));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(waiting.ask("m", &|_| {}, Duration::from_millis(300), Duration::from_secs(5)).unwrap_err().contains("not ready"));
    }

    #[test]
    fn task_text_cannot_leave_its_string_in_the_page_call() {
        let waiting = Waiting::default();
        let script = Mutex::new(String::new());
        let _ = waiting.ask("\"); alert(1); (\"", &|s| *script.lock().unwrap() = s.to_string(), Duration::from_millis(1), Duration::from_millis(1));
        assert!(script.lock().unwrap().ends_with(r#""\"); alert(1); (\"")"#), "{}", script.lock().unwrap());
    }
}
