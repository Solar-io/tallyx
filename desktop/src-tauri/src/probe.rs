//! TEST BUILDS ONLY (`--features probe`; never publish one). Lets a test in a VM run script in
//! the page: a file named `probe.js` dropped into the app data folder is evaluated, and what it
//! evaluates to is appended to `probe.log` with the milliseconds it took from being noticed.
use std::{
    fs,
    io::Write,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

pub fn start(app: &AppHandle) {
    let Ok(data) = app.path().app_data_dir() else {
        return;
    };
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(100));
        let script = data.join("probe.js");
        let Ok(js) = fs::read_to_string(&script) else {
            continue;
        };
        let _ = fs::remove_file(&script);
        let Some(window) = app.get_webview_window("main") else {
            continue;
        };
        let visible = window.is_visible().unwrap_or(false);
        let (log, began) = (data.join("probe.log"), Instant::now());
        let _ = window.eval_with_callback(js, move |result| {
            let at = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&log) {
                let _ = writeln!(
                    f,
                    "{at} ms={} visible={visible} {result}",
                    began.elapsed().as_millis()
                );
            }
        });
    });
}
