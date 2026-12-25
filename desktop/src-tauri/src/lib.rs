mod backup;
mod connect;
mod lanhost;
mod links;
#[cfg(target_os = "macos")]
mod mac;
pub mod mcp;
mod notify;
#[cfg(feature = "probe")]
mod probe;
mod quit;
mod windows;

use tauri::{
    utils::config::BackgroundThrottlingPolicy, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder,
};

/// Started by an AI program: run without showing a window.
const BACKGROUND: &str = "--background";

#[tauri::command]
fn desktop_info() -> serde_json::Value {
    serde_json::json!({ "version": env!("CARGO_PKG_VERSION"), "os": std::env::consts::OS })
}

/// Open a web or mail link in the system's browser or mail program.
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let url = links::external(&url).ok_or("only web and mail links can be opened")?;
    open::that_detached(url.as_str()).map_err(|e| e.to_string())
}

/// Show the main window (a second launch, a Dock click, a clicked reminder).
pub(crate) fn front(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn run() {
    let builder = tauri::Builder::default()
        // first, so a second copy hands over before it touches the library
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().any(|a| a == BACKGROUND) {
                front(app);
            }
        }))
        .invoke_handler(tauri::generate_handler![
            desktop_info,
            open_external,
            quit::quit_ready,
            backup::backup_libraries,
            backup::backup_list,
            backup::backup_read,
            backup::backup_write,
            backup::backup_remove,
            backup::backup_folder,
            backup::backup_folder_pick,
            backup::backup_folder_clear,
            backup::backup_reveal,
            notify::notify,
            notify::notify_permission,
            notify::notify_status,
            connect::connect,
            mcp::mcp_reply,
            lanhost::lan_host_start,
            lanhost::lan_host_stop,
            lanhost::lan_host_remove
        ])
        .manage(lanhost::Host::default())
        .on_window_event(quit::on_window_event);
    #[cfg(target_os = "macos")]
    let builder = builder.menu(quit::menu).on_menu_event(quit::on_menu_event);
    builder
        .setup(|app| {
            let saver = app.handle().clone();
            let main = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Tallyx")
                .inner_size(1200.0, 820.0)
                .min_inner_size(420.0, 480.0)
                .visible(!std::env::args().any(|a| a == BACKGROUND))
                // Tauri's own drop handler swallows the page's drag and drop.
                .disable_drag_drop_handler()
                // A hidden window must keep answering and keep its reminder timers (macOS 14+).
                .background_throttling(BackgroundThrottlingPolicy::Disabled)
                .on_navigation(links::stays_in_app)
                .on_new_window(|url, _| windows::open_window(url))
                .on_download(move |_, event| windows::download(&saver, event))
                .build()?;
            #[cfg(target_os = "macos")]
            {
                mac::stay_awake();
                mac::page_dialogs(&main)?;
                notify::watch(app.handle());
                quit::watch_system_quit(app.handle());
            }
            #[cfg(not(target_os = "macos"))]
            let _ = main;
            #[cfg(feature = "probe")]
            probe::start(app.handle());
            mcp::start(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while starting Tallyx")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let RunEvent::Reopen { .. } = event {
                front(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
