// Listing the commands makes each one need a grant, which capabilities/default.json gives to the app's
// own webview. The page pane has none, even if a page were to reach the app's own address.
const COMMANDS: &[&str] = &[
    "agent_token",
    "take_sign_in_review",
    "open_external",
    "export_podcast_clip",
    "server_status",
    "restart_server",
    "get_settings",
    "update_settings",
    "tailscale_status",
    "tailscale_enable",
    "tailscale_disable",
    "get_autostart",
    "set_autostart",
    "reveal_data_dir",
    "pick_backup_folder",
    "export_backup_file",
    "list_backups",
    "restore_backup",
    "reveal_logs",
    "browser_open",
    "browser_place",
    "browser_go",
    "browser_reader",
    "browser_reader_listen",
    "browser_close",
    "browser_state",
    "home_frame",
    "home_beat",
    "home_frozen",
    "speech_voices",
    "speech_speak",
    "speech_stop",
    "update_status",
    "check_for_update",
    "install_update",
];

fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS))).expect("could not build the app's permissions");
}
