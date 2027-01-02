mod background;
mod browser;
mod discovery;
mod home_watch;
mod server;
mod podcast_clip;
mod service;
mod settings;
mod speech;
pub mod stage;
mod tailscale;
mod updater;
mod voice;
mod web_process;
mod window_place;

use browser::{PageState, Pane, PaneAction, PaneBounds, ReaderAction, ReaderLook, ReaderOutcome};
use serde::Serialize;
use server::{ServerManager, ServerPaths, ServerStatus};
use settings::{Overrides, Settings, SettingsChange};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tailscale::{EnableResult, TailscaleStatus};
use tauri::image::Image;
#[cfg(target_os = "macos")]
use tauri::menu::MenuItemKind;
use tauri::menu::{Menu, MenuBuilder, MenuItem, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Listener, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent, Wry};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_notification::NotificationExt;
use url::Url;
use window_place::WindowPlace;

const BACKGROUND_ARG: &str = "--background";

pub struct AppState {
    pub server: ServerManager,
    /// What's saved. This launch's overrides stay out of it, because the real app reads the same file.
    saved: Mutex<Settings>,
    /// Serializes settings and Tailscale mutations so concurrent edits never overwrite each other.
    settings_edit: Mutex<()>,
    overrides: Overrides,
    settings_path: PathBuf,
    tray_ready: AtomicBool,
    /// The window is being replaced, so the moment with no window isn't the app closing.
    replacing_window: AtomicBool,
    home_watch: Mutex<home_watch::HomeWatch>,
    pub updater: updater::UpdaterState,
}

impl AppState {
    fn saved(&self) -> Settings {
        self.saved.lock().unwrap().clone()
    }

    /// What this launch runs with.
    fn current(&self) -> Settings {
        self.overrides.effective(&self.saved())
    }

    fn store(&self, next: Settings) -> Result<(), String> {
        next.save(&self.settings_path)?;
        *self.saved.lock().unwrap() = next;
        Ok(())
    }
}

fn opens_podcasts(action: &tauri_plugin_notification::ActionPerformed) -> bool {
    action.action_id() == "tap" && action.notification().and_then(|notice| notice.group()) == Some("podcast-releases")
}

fn show_main(app: &AppHandle) {
    // Having no window here means replacing one failed, and this is the only way left to get one back.
    if app.get_webview_window("main").is_none() && !app.state::<AppState>().replacing_window.load(Ordering::SeqCst) {
        if let Err(error) = make_main_window(app, Some("today")) {
            eprintln!("Could not open the window again: {error}");
        }
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Made here and not from the config alone, because only a builder can hold a guard. `page` is where it opens.
fn make_main_window(app: &AppHandle, page: Option<&str>) -> tauri::Result<()> {
    let mut window = app.config().app.windows.first().cloned().ok_or(tauri::Error::WindowNotFound)?;
    if let Some(page) = page {
        window.url = WebviewUrl::App(format!("index.html#{page}").into());
    }
    let server_address = tauri::is_dev().then(|| app.config().build.dev_url.clone()).flatten();
    let mut builder = WebviewWindowBuilder::from_config(app, &window)?;
    // Where it was left, or the config's size where nothing was kept or the screen it was on has gone.
    let least = (window.min_width.unwrap_or(0.0), window.min_height.unwrap_or(0.0));
    if let Some(place) = app.try_state::<WindowPlace>().and_then(|places| places.opening(app, least)) {
        builder = builder.inner_size(place.width, place.height).maximized(place.maximized);
        if let (Some(x), Some(y)) = (place.x, place.y) {
            builder = builder.position(x, y);
        }
    }
    // Only the scheme, because a refused address can hold whatever a page chose to send.
    stage::guarded(builder, server_address, |url| eprintln!("The app window refused to go to a {} address.", url.scheme()))
        // The microphone, camera, and location are refused to the window and anything in it, with no prompt. Voice input
        // records in the shell, and the window only gets the words back.
        .on_permission_request(|_webview, _kind| tauri::webview::PermissionResponse::Deny)
        // A page that reloads or goes elsewhere can't stop what it started, so a recording it left on stops here, and the
        // microphone doesn't stay open with nothing to show it.
        .on_page_load(|_window, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                voice::cancel_all();
            }
        })
        .build()?;
    Ok(())
}

/// A page can freeze the whole window, and telling a frozen one to go elsewhere does nothing, so this replaces it. Only
/// the shell can do that, because everything in the window is stuck. The server carries on, and this opens Today.
fn open_without_home(app: &AppHandle) {
    if app.state::<AppState>().replacing_window.swap(true, Ordering::SeqCst) {
        return;
    }
    // The new window opens on Today, so it has no page to say it's alive for.
    app.state::<AppState>().home_watch.lock().unwrap().stop();
    let _ = speech::stop(app);
    voice::cancel_all();
    browser::close(app);
    let app = app.clone();
    // On a thread of its own, because finding the window's content process waits on the main thread.
    std::thread::spawn(move || {
        let stuck = app.get_webview_window("main").and_then(|window| {
            let process = web_process::of(&window);
            let _ = window.destroy();
            process
        });
        for _ in 0..200 {
            if app.get_webview_window("main").is_none() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        // A frozen page keeps its process running flat out after its window has gone, and WebKit never ends it.
        if let Some(process) = stuck {
            web_process::end(process);
        }
        if let Err(error) = make_main_window(&app, Some("today")) {
            eprintln!("Could not open the window again: {error}");
        }
        app.state::<AppState>().replacing_window.store(false, Ordering::SeqCst);
        show_main(&app);
    });
}

#[derive(Serialize)]
struct HomeFrame {
    available: bool,
    address: &'static str,
}

/// The window saying it can still run while it shows a page. See home_watch.rs.
#[tauri::command]
fn home_beat(version: Option<i64>, state: tauri::State<'_, AppState>) {
    state.home_watch.lock().unwrap().beat(version);
}

/// The version the shell replaced the window to get away from, once, so the new window can report it to the core.
#[tauri::command]
fn home_frozen(state: tauri::State<'_, AppState>) -> Option<i64> {
    state.home_watch.lock().unwrap().take_frozen()
}

/// Whether this system has Home yet, which only the shell knows, and where its frame's document is.
#[tauri::command]
fn home_frame() -> HomeFrame {
    HomeFrame { available: stage::FRAME_CHECKED_HERE, address: stage::ADDRESS }
}

/// Lists installed macOS AVFoundation speech voices (including downloaded Enhanced/Premium and Siri voices).
#[tauri::command]
fn speech_voices() -> speech::NativeSpeechVoicesResult {
    speech::list_voices()
}

/// Speaks one chunk through macOS AVSpeechSynthesizer, emitting `native-speech-event` on finish.
#[tauri::command]
fn speech_speak(app: AppHandle, request: speech::NativeSpeakRequest) -> Result<(), String> {
    speech::speak(&app, request)
}

/// Stops any active macOS AVSpeechSynthesizer utterance immediately.
#[tauri::command]
fn speech_stop(app: AppHandle) -> Result<(), String> {
    speech::stop(&app)
}

/// Voice input: which Whisper models are in the models folder, which one a recording uses, and the microphone's permission.
#[tauri::command]
fn voice_status(state: tauri::State<'_, AppState>) -> voice::VoiceStatus {
    voice::status(&state.current().voice_input)
}

/// Starts recording for the mic beside a message box. Asks for the microphone the first time, which can wait on the person.
#[tauri::command]
async fn voice_start(app: AppHandle, request: voice::VoiceStart) -> Result<(), String> {
    let settings = app.state::<AppState>().current().voice_input;
    tauri::async_runtime::spawn_blocking(move || voice::start(&app, &settings, request)).await.map_err(|_| "Could not start recording.".to_string())?
}

/// Stops recording and answers with the words, transcribed on this computer. The audio is dropped.
#[tauri::command]
async fn voice_stop(app: AppHandle, id: u64) -> Result<voice::VoiceText, String> {
    let settings = app.state::<AppState>().current().voice_input;
    tauri::async_runtime::spawn_blocking(move || voice::stop(&settings, id)).await.map_err(|_| "Could not turn that into text.".to_string())?
}

#[tauri::command]
async fn voice_cancel(id: u64) {
    let _ = tauri::async_runtime::spawn_blocking(move || voice::cancel(id)).await;
}

/// Feed links are untrusted, so the window can only ask for plain public web addresses.
fn external_url(value: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|_| "That link is not a valid address.".to_string())?;
    let scheme_allowed = matches!(url.scheme(), "http" | "https");
    if !scheme_allowed || !url.username().is_empty() || url.password().is_some() || url.host_str().is_none() {
        return Err("Only web links can be opened.".into());
    }
    Ok(url)
}

#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    let url = external_url(&url)?;
    app.opener().open_url(url.as_str(), None::<&str>).map_err(|_| "Could not open your browser.".to_string())
}

// Async, because building a webview from a command on the main thread can deadlock on Windows.
#[tauri::command]
async fn browser_open(app: AppHandle, url: String, continues: Option<bool>) -> Result<PageState, String> {
    browser::open(&app, &url, continues.unwrap_or(false))
}

#[tauri::command]
fn browser_place(app: AppHandle, bounds: Option<PaneBounds>) -> Result<(), String> {
    browser::place(&app, bounds)
}

/// Whether the page moved. When it can't, the window's arrows go on to a place instead.
#[tauri::command]
fn browser_go(app: AppHandle, action: PaneAction) -> Result<bool, String> {
    browser::go(&app, action)
}

/// Reading mode for the open page. Async, because it waits for the page to answer.
#[tauri::command]
async fn browser_reader(app: AppHandle, action: ReaderAction, look: Option<ReaderLook>, auto: Option<bool>) -> Result<ReaderOutcome, String> {
    browser::reader(&app, action, look, auto.unwrap_or(false)).await
}

/// Reads one part of reading mode's article aloud with the Mac's own voice. The article's words stay in the shell.
#[tauri::command]
fn browser_reader_listen(app: AppHandle, request: browser::ReaderListen) -> Result<browser::ReaderListening, String> {
    browser::listen(&app, request)
}

#[tauri::command]
fn browser_close(app: AppHandle) {
    browser::close(&app);
}

/// What the page is now. It also looks at the page's history again, and says so with the next state if that moved.
#[tauri::command]
fn browser_state(app: AppHandle) -> PageState {
    browser::check_history(&app);
    browser::state(&app)
}

#[tauri::command]
fn agent_token(state: tauri::State<'_, AppState>) -> Option<String> {
    state.server.agent_token()
}

#[tauri::command]
async fn export_podcast_clip(window: tauri::WebviewWindow, state: tauri::State<'_, AppState>, request: podcast_clip::ClipRequest) -> Result<bool, String> {
    let token = state.server.agent_token().ok_or("The local server is not ready.")?;
    podcast_clip::export(window, state.server.status().port, token, request).await
}

#[tauri::command]
fn server_status(state: tauri::State<'_, AppState>) -> ServerStatus {
    state.server.status()
}

#[tauri::command]
async fn restart_server(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.server.restart(&state.current());
    })
    .await
    .map_err(|_| "Could not restart the server.".to_string())
}

/// The server as a background service, which the system starts and keeps running without this app.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BackgroundServer {
    state: service::Service,
    /// Whether it's the one this window is using. It can be on without that, when it couldn't start.
    in_use: bool,
}

impl BackgroundServer {
    fn now(server: &ServerManager) -> Self {
        Self { state: server.service(), in_use: server.runs_by_itself() }
    }
}

#[tauri::command]
async fn background_server(app: AppHandle) -> Result<BackgroundServer, String> {
    tauri::async_runtime::spawn_blocking(move || BackgroundServer::now(&server::from_app(&app)))
        .await
        .map_err(|_| "Could not read whether the server runs in the background.".to_string())
}

#[tauri::command]
async fn set_background_server(app: AppHandle, enabled: bool) -> Result<BackgroundServer, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _edit = state.settings_edit.lock().unwrap();
        state.server.set_service(&state.current(), enabled)?;
        Ok(BackgroundServer::now(&state.server))
    })
    .await
    .map_err(|_| "Could not change whether the server runs in the background.".to_string())?
}

/// Where the person allows the background server, once they've turned it off there.
#[tauri::command]
fn open_login_items() {
    service::open_approval();
}

#[tauri::command]
async fn stop_server(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || server::from_app(&app).stop_and_say())
        .await
        .map_err(|_| "Could not stop the server.".to_string())
}

#[tauri::command]
fn get_settings(state: tauri::State<'_, AppState>) -> Settings {
    state.current()
}

impl AppState {
    fn store_and_restart(&self, previous: &Settings, to_save: Settings) -> Result<Settings, String> {
        self.store(to_save)?;
        let next = self.current();
        if previous.restart_required(&next) {
            self.server.restart(&next);
        }
        Ok(next)
    }
}

#[tauri::command]
async fn update_settings(app: AppHandle, change: SettingsChange) -> Result<Settings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _edit = state.settings_edit.lock().unwrap();
        let current = state.current();
        let saved = state.saved();
        let mut to_save = state.overrides.apply(&saved, change)?;
        if to_save.tailscale_only_self && (!saved.tailscale_only_self || to_save.tailscale_user_login.is_none()) {
            let live = tailscale::status(to_save.tailnet_port, to_save.port);
            if let Some(login) = live.user_login {
                to_save.tailscale_user_login = Some(login);
            } else if to_save.tailscale_user_login.is_none() {
                return Err("Connect Tailscale first so fn internet can read your Tailscale account.".to_string());
            }
        }
        to_save.validate()?;
        to_save.check_new_cli_paths(&saved)?;
        let next = state.overrides.effective(&to_save);
        if next.port != current.port && current.tailscale_origin.is_some() {
            if state.server.status().state == "failed" {
                // Recovering from a port conflict on boot: turn off tailnet sharing so the user isn't trapped.
                let _ = tailscale::disable(current.tailnet_port, current.port);
                to_save.tailscale_origin = None;
            } else {
                return Err("Turn off tailnet sharing before changing the port.".to_string());
            }
        }
        state.store_and_restart(&current, to_save)
    })
    .await
    .map_err(|_| "Could not save settings.".to_string())?
}

#[tauri::command]
async fn tailscale_status(app: AppHandle) -> Result<TailscaleStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let settings = app.state::<AppState>().current();
        tailscale::status(settings.tailnet_port, settings.port)
    })
    .await
    .map_err(|_| "Could not read Tailscale's status.".to_string())
}

#[tauri::command]
async fn tailscale_enable(app: AppHandle) -> Result<EnableResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _edit = state.settings_edit.lock().unwrap();
        let current = state.current();
        let result = tailscale::enable(current.tailnet_port, current.port)?;
        if result.status.served {
            let origin = result.status.origin.clone().ok_or("Tailscale did not report this computer's address.")?;
            let saved = state.saved();
            let user_login = result.status.user_login.clone().or(saved.tailscale_user_login.clone());
            state.store_and_restart(&current, Settings { tailscale_origin: Some(origin), tailscale_user_login: user_login, ..saved })?;
        }
        Ok(result)
    })
    .await
    .map_err(|_| "Could not turn on tailnet sharing.".to_string())?
}

#[tauri::command]
async fn tailscale_disable(app: AppHandle) -> Result<TailscaleStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _edit = state.settings_edit.lock().unwrap();
        let current = state.current();
        let status = tailscale::disable(current.tailnet_port, current.port)?;
        state.store_and_restart(&current, Settings { tailscale_origin: None, ..state.saved() })?;
        Ok(status)
    })
    .await
    .map_err(|_| "Could not turn off tailnet sharing.".to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Autostart {
    enabled: bool,
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> Result<Autostart, String> {
    let enabled = app.autolaunch().is_enabled().map_err(|_| "Could not read the login setting.".to_string())?;
    Ok(Autostart { enabled })
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<Autostart, String> {
    let manager = app.autolaunch();
    let changed = if enabled { manager.enable() } else { manager.disable() };
    changed.map_err(|_| "Could not change the login setting.".to_string())?;
    Ok(Autostart { enabled })
}

#[tauri::command]
fn reveal_data_dir(app: AppHandle, feed_exports: Option<bool>, backups: Option<bool>) -> Result<(), String> {
    let path = server::from_app(&app).data_dir().ok_or("The library folder is not known yet.")?;
    let path = if backups == Some(true) {
        let dir = path.join("backups");
        let _ = std::fs::create_dir_all(&dir);
        dir
    } else if feed_exports == Some(true) {
        path.join("exports")
    } else {
        path
    };
    app.opener().open_path(path.to_string_lossy(), None::<&str>).map_err(|_| "Could not open the library folder.".to_string())
}

fn valid_backup_filename(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 120
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && name.starts_with("fn-internet-")
        && (name.ends_with(".sqlite") || name.ends_with(".ndjson"))
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_'))
}

#[tauri::command]
async fn pick_backup_folder(window: tauri::WebviewWindow) -> Result<Option<String>, String> {
    let picked = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("Choose backup copy folder")
        .pick_folder()
        .await;
    Ok(picked.map(|folder| folder.path().to_string_lossy().into_owned()))
}

/// Whether a library that was set aside has part of itself in a log beside it. An empty log holds nothing, so the file is whole without it.
fn set_aside_with_log(backups: &std::path::Path, name: &str) -> bool {
    name.starts_with("fn-internet-before-restore-") && std::fs::metadata(backups.join(format!("{name}-wal"))).is_ok_and(|log| log.len() > 0)
}

#[tauri::command]
async fn export_backup_file(window: tauri::WebviewWindow, app: AppHandle, name: String) -> Result<bool, String> {
    if !valid_backup_filename(&name) {
        return Err("Invalid backup file name.".to_string());
    }
    let dir = server::from_app(&app).data_dir().ok_or("The library folder is not known yet.")?;
    let backups_dir = dir.join("backups");
    let source = backups_dir.join(&name);
    let source_meta = std::fs::symlink_metadata(&source).map_err(|_| "That backup file no longer exists.".to_string())?;
    if source_meta.file_type().is_symlink() || !source_meta.is_file() {
        return Err("That backup file cannot be exported safely.".to_string());
    }
    if set_aside_with_log(&backups_dir, &name) {
        return Err("This set-aside library also has a write-ahead log file. Use Open folder to copy both files together.".to_string());
    }
    let ext = if name.ends_with(".ndjson") { "ndjson" } else { "sqlite" };
    let Some(target) = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("Export library backup")
        .set_file_name(&name)
        .add_filter("fn internet backup", &[ext])
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let dest = target.path().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || std::fs::copy(&source, &dest).map(|_| ()))
        .await
        .map_err(|_| "Could not export the backup.".to_string())?
        .map_err(|_| "Could not write the backup file.".to_string())?;
    Ok(true)
}

/// The library's own backups, for the window when the library itself can't be opened to ask.
#[tauri::command]
async fn list_backups(app: AppHandle) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || server::from_app(&app).backups())
        .await
        .map_err(|_| "Could not read the backups folder.".to_string())?
}

/// Puts one of the library's own backups in its place. The library in use is set aside whole, never replaced.
#[tauri::command]
async fn restore_backup(app: AppHandle, name: String) -> Result<serde_json::Value, String> {
    if !valid_backup_filename(&name) || !name.ends_with(".sqlite") {
        return Err("Invalid backup file name.".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _edit = state.settings_edit.lock().unwrap();
        state.server.restore_backup(&state.current(), &name)
    })
    .await
    .map_err(|_| "Could not restore the backup.".to_string())?
}

#[tauri::command]
fn reveal_logs(app: AppHandle) -> Result<(), String> {
    let log = server::from_app(&app).log_path();
    app.opener().reveal_item_in_dir(log).map_err(|_| "Could not open the log folder.".to_string())
}

#[tauri::command]
fn update_status(app: AppHandle) -> updater::UpdateState {
    app.state::<AppState>().updater.snapshot()
}

#[tauri::command]
async fn check_for_update(app: AppHandle, silent: Option<bool>) -> updater::UpdateState {
    updater::check(&app, silent.unwrap_or(false)).await
}

#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    updater::install(&app).await
}

fn tray_label(status: &ServerStatus) -> String {
    match status.state.as_str() {
        "running" => format!("Server running on port {}", status.port),
        "starting" => "Server starting…".to_string(),
        "restoring" => "Restoring backup…".to_string(),
        "failed" => "Server needs attention".to_string(),
        _ => "Server stopped".to_string(),
    }
}

struct TrayMenu {
    menu: Menu<Wry>,
    review: MenuItem<Wry>,
    /// Below this one goes `power`, while there's something for it to do.
    status: MenuItem<Wry>,
    power: MenuItem<Wry>,
    power_shown: AtomicBool,
}

/// What the tray offers to do with the server. Quit already stops one the app started, so stopping is for the one that
/// goes on after that.
fn power_label(server: &ServerManager) -> Option<&'static str> {
    if server.rests() { Some("Start Server") } else { server.runs_by_itself().then_some("Stop Server") }
}

fn sync_tray_menu(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(tray) = handle.try_state::<TrayMenu>() else { return };
        // Read the latest state on the UI thread, including if the server restarted before this ran.
        let server = server::from_app(&handle);
        let label = power_label(&server);
        if let Some(label) = label {
            let _ = tray.power.set_text(label);
        }
        if tray.power_shown.swap(label.is_some(), Ordering::SeqCst) != label.is_some() {
            let below = tray.menu.items().ok().and_then(|items| items.iter().position(|item| item.id() == tray.status.id()));
            let _ = match (label, below) {
                (Some(_), Some(at)) => tray.menu.insert(&tray.power, at + 1),
                _ => tray.menu.remove(&tray.power),
            };
        }
        let waiting = server.sign_in_waiting();
        let _ = tray.review.set_enabled(waiting);
        #[cfg(target_os = "macos")]
        if let Some(tray) = handle.tray_by_id("main") {
            let _ = tray.set_title(waiting.then_some("Sign-in"));
        }
    });
}

#[tauri::command]
fn take_sign_in_review(state: tauri::State<'_, AppState>) -> Option<String> {
    state.server.take_sign_in_review()
}

const GO_BACK: &str = "go-back";
const GO_FORWARD: &str = "go-forward";

/// Back or Forward from the menu, for the window's arrows to do. The window knows where they go.
fn go_from_menu(app: &AppHandle, by: i8) {
    let _ = app.emit_to(tauri::EventTarget::webview("main"), "go", by);
}

fn trigger_update_check(app: &AppHandle) {
    show_main(app);
    let _ = app.emit_to(tauri::EventTarget::webview("main"), "check-for-updates", ());
}

#[cfg(target_os = "macos")]
fn install_app_menu(app: &AppHandle) -> tauri::Result<()> {
    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(app_submenu)) = menu.items()?.first() {
        let check_updates = MenuItemBuilder::with_id("check-updates", "Check for Updates…").build(app)?;
        app_submenu.insert(&check_updates, 1)?;
    }
    // The menu has the keys even while a page has the keyboard, which the window's own shortcuts never see.
    let back = MenuItemBuilder::with_id(GO_BACK, "Back").accelerator("CmdOrCtrl+[").build(app)?;
    let forward = MenuItemBuilder::with_id(GO_FORWARD, "Forward").accelerator("CmdOrCtrl+]").build(app)?;
    let go = tauri::menu::SubmenuBuilder::new(app, "Go").item(&back).item(&forward).build()?;
    let items = menu.items()?;
    let window_menu = items.iter().position(|item| matches!(item, MenuItemKind::Submenu(submenu) if submenu.text().is_ok_and(|text| text == "Window")));
    menu.insert(&go, window_menu.unwrap_or(items.len()))?;
    app.set_menu(menu)?;
    Ok(())
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let status_item: MenuItem<Wry> = MenuItemBuilder::with_id("status", tray_label(&server::from_app(app).status())).enabled(false).build(app)?;
    let review = MenuItemBuilder::with_id("review-sign-in", "Review Device Sign-in…").enabled(false).build(app)?;
    let power = MenuItemBuilder::with_id("server-power", "Stop Server").build(app)?;
    let mut menu = MenuBuilder::new(app).item(&review).text("open", "Open fn internet");
    if stage::FRAME_CHECKED_HERE {
        menu = menu.text("without-home", "Open without Home");
    }
    let menu = menu
        .item(&status_item)
        .separator()
        .text("refresh", "Refresh Feeds")
        .text("check-updates", "Check for Updates…")
        .separator()
        .text("quit", "Quit fn internet")
        .build()?;
    let icon = if cfg!(target_os = "macos") {
        Image::from_bytes(include_bytes!("../icons/tray-template.png"))?
    } else {
        Image::from_bytes(include_bytes!("../icons/32x32.png"))?
    };
    TrayIconBuilder::with_id("main")
        .icon(icon)
        .icon_as_template(cfg!(target_os = "macos"))
        .tooltip("fn internet")
        .menu(&menu)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| match event.id().as_ref() {
            "review-sign-in" => {
                if server::from_app(app).select_sign_in() {
                    show_main(app);
                    let _ = app.emit_to(tauri::EventTarget::webview("main"), "review-sign-in", ());
                }
            }
            "open" => show_main(app),
            "without-home" => open_without_home(app),
            "refresh" => {
                let _ = app.emit_to(tauri::EventTarget::webview("main"), "tray-refresh", ());
            }
            "check-updates" => trigger_update_check(app),
            "server-power" => {
                let app = app.clone();
                // Either can take a few seconds, and this is the UI thread.
                std::thread::spawn(move || {
                    let state = app.state::<AppState>();
                    if state.server.runs_by_itself() { state.server.stop_and_say() } else { state.server.restart(&state.current()) }
                });
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if !cfg!(target_os = "macos") && matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    app.manage(TrayMenu { menu, review, status: status_item.clone(), power, power_shown: AtomicBool::new(false) });
    sync_tray_menu(app);
    app.listen("server-status", move |event| {
        if let Ok(status) = serde_json::from_str::<ServerStatus>(event.payload()) {
            let _ = status_item.set_text(tray_label(&status));
        }
    });
    Ok(())
}

/// Development builds use a private library and settings inside the repository, so they
/// can never open or migrate the real one unless explicitly pointed at it.
fn development_directory() -> Option<PathBuf> {
    cfg!(debug_assertions).then(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join(".data").join("dev"))
}

/// For testing a release build. `FN_INTERNET_NO_REFRESH` can only turn scheduled collection off, so pointing a
/// build at a library with paid sources can't spend anything by opening it.
fn overrides_from_environment() -> Overrides {
    Overrides::from_values(std::env::var("FN_INTERNET_PORT").ok().as_deref(), std::env::var_os("FN_INTERNET_NO_REFRESH").is_some())
}

pub fn run() {
    #[cfg(any(target_os = "macos", windows))]
    if let Some(code) = service::command(&std::env::args().skip(1).collect::<Vec<_>>()) {
        std::process::exit(code);
    }
    let background = std::env::args().any(|argument| argument == BACKGROUND_ARG);
    let app = tauri::Builder::default()
        // Registered first: a second launch must focus this app before anything else starts.
        .plugin(tauri_plugin_single_instance::init(|app, _arguments, _directory| show_main(app)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![BACKGROUND_ARG])))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .register_uri_scheme_protocol(stage::SCHEME, |context, request| stage::respond(context.webview_label(), request.uri().path()))
        .register_uri_scheme_protocol(browser::READER_SCHEME, |context, request| browser::reader_respond(context.app_handle(), context.webview_label(), request.uri().path()))
        .setup(move |app| {
            let handle = app.handle().clone();
            let development = development_directory();
            let config_dir = development.clone().map_or_else(|| app.path().app_config_dir(), Ok)?;
            app.manage(WindowPlace::load(config_dir.join("window.json")));
            make_main_window(&handle, None)?;
            let log = development.clone().map_or_else(|| app.path().app_log_dir(), Ok)?.join("server.log");
            let settings_path = config_dir.join("desktop-settings.json");
            let saved = Settings::load(&settings_path);
            let overrides = overrides_from_environment();
            let settings = overrides.effective(&saved);
            let data_dir = std::env::var_os("FN_INTERNET_DATA_DIR").map(PathBuf::from).or(development);
            let binary = server::bundled_binary()?;
            let as_saved = overrides == Overrides::default();
            let socket = as_saved.then(|| config_dir.join(background::MEETING_PLACE));
            // The system starts it with nothing but the saved settings, so it's not for a launch that was told anything else.
            let service = as_saved && data_dir.is_none() && service::available(&app.config().identifier);
            let server = ServerManager::new(handle.clone(), ServerPaths { binary, data_dir, log, no_automatic_backups: overrides.no_refresh, socket, service }, &settings);
            server.start(&settings);
            app.manage(Pane::default());
            let app_version = app.package_info().version.to_string();
            app.manage(AppState { server, saved: Mutex::new(saved), settings_edit: Mutex::new(()), overrides, settings_path, tray_ready: AtomicBool::new(false), home_watch: Mutex::new(home_watch::HomeWatch::default()), replacing_window: AtomicBool::new(false), updater: updater::UpdaterState::new(app_version) });
            let notices_app = handle.clone();
            handle.notification().on_action(move |action| {
                if opens_podcasts(action) {
                    let app = notices_app.clone();
                    let _ = notices_app.run_on_main_thread(move || {
                        if app.state::<AppState>().replacing_window.load(Ordering::SeqCst) {
                            return;
                        }
                        if app.get_webview_window("main").is_none() {
                            let _ = make_main_window(&app, Some("podcasts"));
                        }
                        show_main(&app);
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.eval("window.location.hash = 'podcasts'");
                        }
                    });
                }
            })?;
            let discovery_app = handle.clone();
            std::thread::spawn(move || {
                let mut cursor = 0;
                loop {
                    let state = discovery_app.state::<AppState>();
                    let settings = state.current();
                    if let Some(ref origin) = settings.tailscale_origin {
                        // One that runs by itself tells the phones itself, and goes on once this app has quit.
                        if state.server.status().state == "running" && !state.server.runs_by_itself() {
                            if let Some(announcement) = tailscale::discovery_snapshot(origin, settings.tailnet_port, settings.port) {
                                // Sharing or the server may have been stopped while Tailscale answered.
                                if state.current() == settings && state.server.status().state == "running" {
                                    announcement.send(&mut cursor);
                                }
                            }
                        }
                    }
                    std::thread::sleep(std::time::Duration::from_secs(30));
                }
            });
            // No other system can show a page yet, so nothing there can freeze the window this way.
            if stage::FRAME_CHECKED_HERE {
                home_watch::start(handle.clone());
            }
            // Some Linux desktops have no tray. The window then stays the way to quit.
            match build_tray(&handle) {
                Ok(()) => app.state::<AppState>().tray_ready.store(true, Ordering::Relaxed),
                Err(error) => eprintln!("No system tray is available: {error}"),
            }
            #[cfg(target_os = "macos")]
            if let Err(error) = install_app_menu(&handle) {
                eprintln!("Could not customize application menu: {error}");
            }
            if !background {
                show_main(&handle);
            }
            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "check-updates" => trigger_update_check(app),
            GO_BACK => go_from_menu(app, -1),
            GO_FORWARD => go_from_menu(app, 1),
            _ => {}
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_)) {
                if let Some(places) = window.try_state::<WindowPlace>() {
                    places.note(window);
                }
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                if state.current().keep_running && state.tray_ready.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                    // Otherwise a video keeps playing with nothing on screen.
                    browser::close(window.app_handle());
                }
                // A microphone left on with no window to stop it would keep listening.
                voice::cancel_all();
            }
        })
        .invoke_handler(tauri::generate_handler![
            take_sign_in_review,
            agent_token,
            open_external,
            export_podcast_clip,
            server_status,
            restart_server,
            stop_server,
            background_server,
            set_background_server,
            open_login_items,
            get_settings,
            update_settings,
            tailscale_status,
            tailscale_enable,
            tailscale_disable,
            get_autostart,
            set_autostart,
            reveal_data_dir,
            pick_backup_folder,
            export_backup_file,
            list_backups,
            restore_backup,
            reveal_logs,
            browser_open,
            browser_place,
            browser_go,
            browser_reader,
            browser_reader_listen,
            browser_close,
            browser_state,
            home_frame,
            home_beat,
            home_frozen,
            speech_voices,
            speech_speak,
            speech_stop,
            voice_status,
            voice_start,
            voice_stop,
            voice_cancel,
            update_status,
            check_for_update,
            install_update,
        ])
        .build(tauri::generate_context!())
        .expect("fn internet could not start");
    app.run(|app, event| match event {
        RunEvent::ExitRequested { code: None, api, .. } if app.try_state::<AppState>().is_some_and(|state| state.replacing_window.load(Ordering::SeqCst)) => api.prevent_exit(),
        RunEvent::Exit => {
            if let Some(places) = app.try_state::<WindowPlace>() {
                places.write();
            }
            let _ = speech::stop(app);
            voice::cancel_all();
            if let Some(state) = app.try_state::<AppState>() {
                state.server.quit();
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_main(app),
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tap_on_a_podcast_release_opens_podcasts() {
        for (action, group, opens) in [("tap", "podcast-releases", true), ("dismiss", "podcast-releases", false), ("tap", "other", false)] {
            let event = serde_json::json!({ "actionId": action, "notification": { "id": 23, "group": group } });
            assert_eq!(opens_podcasts(&serde_json::from_value(event).unwrap()), opens);
        }
    }

    #[test]
    fn a_library_set_aside_with_an_empty_log_is_whole() {
        let dir = tempfile::tempdir().unwrap();
        let name = "fn-internet-before-restore-20261005-120000-000.sqlite";
        assert!(!set_aside_with_log(dir.path(), name));
        let log = dir.path().join(format!("{name}-wal"));
        std::fs::write(&log, "").unwrap();
        assert!(!set_aside_with_log(dir.path(), name));
        std::fs::write(&log, "a write that never reached the library").unwrap();
        assert!(set_aside_with_log(dir.path(), name));
    }

    #[test]
    fn a_test_launch_never_gives_the_server_refresh_hours() {
        let saved = Settings { refresh_enabled: true, ..Settings::default() };
        let hours = |settings: &Settings| server::arguments(settings, "0.1.0", None).contains(&"--refresh-hours".to_string());
        assert!(hours(&Overrides::default().effective(&saved)));
        let overrides = Overrides::from_values(None, true);
        assert!(!hours(&overrides.effective(&saved)));
        // Nor after a change that restarts the server, which is what could have started collecting.
        let changed = overrides.apply(&saved, SettingsChange { refresh_hours: Some(vec![6, 18]), ..SettingsChange::default() }).unwrap();
        assert!(!hours(&overrides.effective(&changed)));
    }

    #[test]
    fn only_plain_web_links_can_be_opened() {
        for valid in ["https://example.com/story?id=1", "http://example.com"] {
            assert!(external_url(valid).is_ok(), "{valid}");
        }
        for invalid in ["file:///etc/passwd", "javascript:alert(1)", "smb://host/share", "x-apple.systempreferences:", "https://user:secret@example.com", "not a url", "data:text/html,hi"] {
            assert!(external_url(invalid).is_err(), "{invalid}");
        }
    }

    /// Tauri's setting reaches every webview, and it breaks other people's pages, such as YouTube's player.
    #[test]
    fn only_the_app_window_freezes_its_prototype() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(config["app"]["security"]["freezePrototype"], serde_json::json!(false));
        assert!(include_str!("../../ui/src/main.tsx").starts_with("import './lib/freeze.ts';"), "it has to run before anything else loads");
        assert!(include_str!("../../ui/src/lib/freeze.ts").contains("Object.freeze(Object.prototype);"));
    }

    fn quoted_names(text: &str) -> Vec<String> {
        text.split('"').skip(1).step_by(2).map(str::to_string).collect()
    }

    /// A command missing from either list fails in the window, and only there.
    #[test]
    fn every_command_is_granted_to_the_app_webview_alone() {
        let build = include_str!("../build.rs");
        let listed = build.split("&[&str] = &[").nth(1).and_then(|rest| rest.split("];").next()).unwrap();
        let mut commands = quoted_names(listed);
        let source = include_str!("lib.rs");
        let handler = source.split("generate_handler![").nth(1).and_then(|rest| rest.split(']').next()).unwrap();
        let mut handled: Vec<String> = handler.split(',').map(|name| name.trim().to_string()).filter(|name| !name.is_empty()).collect();
        commands.sort();
        handled.sort();
        assert_eq!(commands, handled);

        let capability: serde_json::Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        assert_eq!(capability["webviews"], serde_json::json!(["main"]));
        assert!(capability.get("windows").is_none(), "a window's grant would reach the page pane");
        assert!(capability.get("remote").is_none(), "no web page gets a grant");
        let granted: Vec<&str> = capability["permissions"].as_array().unwrap().iter().filter_map(|value| value.as_str()).collect();
        for command in &commands {
            let permission = format!("allow-{}", command.replace('_', "-"));
            assert!(granted.contains(&permission.as_str()), "{permission}");
        }
    }
}
