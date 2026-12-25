// Every command the page may call is listed here AND granted in capabilities/main.json.
fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "desktop_info",
        "open_external",
        "quit_ready",
        "backup_libraries",
        "backup_list",
        "backup_read",
        "backup_write",
        "backup_remove",
        "backup_folder",
        "backup_folder_pick",
        "backup_folder_clear",
        "backup_reveal",
        "notify",
        "notify_permission",
        "notify_status",
        "connect",
        "mcp_reply",
        "lan_host_start",
        "lan_host_stop",
        "lan_host_remove",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("tauri build");
}
