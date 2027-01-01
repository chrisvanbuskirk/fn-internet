// Listing the commands makes each one need a grant, which capabilities/default.json gives to the app's
// own webview. The page pane has none, even if a page were to reach the app's own address.
const COMMANDS: &[&str] = &[
    "agent_token",
    "take_sign_in_review",
    "open_external",
    "export_podcast_clip",
    "server_status",
    "restart_server",
    "stop_server",
    "background_server",
    "set_background_server",
    "open_login_items",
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
    "voice_status",
    "voice_start",
    "voice_stop",
    "voice_cancel",
    "update_status",
    "check_for_update",
    "install_update",
];

fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS))).expect("could not build the app's permissions");
    link_clang_runtime();
}

/// whisper.cpp's Metal code checks the macOS version with `@available`, which clang turns into a call to
/// `__isPlatformVersionAtLeast` when the build targets a macOS older than the one it checks for. `tauri build` targets
/// the app's minimumSystemVersion (12.0), so a release build needs that function, and it lives in clang's own runtime,
/// which rustc leaves out when it links (`-nodefaultlibs`). A build for this Mac's own version folds the checks away,
/// which is why `cargo test` and a dev run link without it. Only Apple silicon builds whisper.cpp with Metal.
fn link_clang_runtime() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") || std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() != Ok("aarch64") {
        return;
    }
    let resource_dir = std::process::Command::new("xcrun")
        .args(["clang", "--print-resource-dir"])
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned())
        .filter(|dir| !dir.is_empty());
    let Some(resource_dir) = resource_dir else {
        println!("cargo:warning=couldn't find clang's runtime with xcrun, so a build for an older macOS may not link");
        return;
    };
    let runtime = std::path::Path::new(&resource_dir).join("lib/darwin/libclang_rt.osx.a");
    if runtime.is_file() {
        println!("cargo:rustc-link-arg={}", runtime.display());
    } else {
        println!("cargo:warning=no {} to link, so a build for an older macOS may not link", runtime.display());
    }
}
