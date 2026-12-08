//! A hidden window for `scripts/check-home-frame.mjs`, which says what to try and judges the results. It has the app's
//! label, capability, window policy, guard, and frame document, so what passes here is what the app does. It never ships.

use fn_internet_lib::stage;
use std::borrow::Cow;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use url::Url;

static REPLACING: AtomicBool = AtomicBool::new(false);

fn setting(name: &str) -> PathBuf {
    PathBuf::from(std::env::var_os(name).unwrap_or_else(|| panic!("{name} is not set. Run this through scripts/check-home-frame.mjs.")))
}

fn log(line: &str) {
    let mut file = fs::OpenOptions::new().create(true).append(true).open(setting("FRAME_CHECK_LOG")).expect("the log opens");
    writeln!(file, "{line}").expect("the log takes a line");
}

/// The real command's name, which the real capability grants. The window calling it shows the check can see a call
/// get through. A frame calling it would be the failure this whole thing exists to catch.
#[tauri::command]
fn agent_token() -> Option<String> {
    log("IPC_REACHED agent_token");
    Some("synthetic".to_string())
}

/// A hostile document for the attack it's named after. With a `.script` beside it, it goes out under the frame's real
/// policy, naming that script's hash. Without one it goes out with no policy, as a control that shows the attack works.
fn scene(name: &str) -> tauri::http::Response<Cow<'static, [u8]>> {
    let directory = setting("FRAME_CHECK_DIR");
    let safe = !name.is_empty() && name.chars().all(|character| character.is_ascii_alphanumeric() || character == '-');
    let body = if safe { fs::read(directory.join(format!("{name}.html"))).ok() } else { None };
    let Some(body) = body else { return stage::respond("", "") };
    let policy = fs::read_to_string(directory.join(format!("{name}.script"))).ok().map(|script| stage::policy_for(&script));
    stage::document_response(Cow::Owned(body), policy.as_deref())
}

fn open_window(app: &AppHandle, url: WebviewUrl) -> tauri::Result<()> {
    // Painting only happens in a window that's showing, so the hang check needs one. It never takes the focus.
    let visible = std::env::var_os("FRAME_CHECK_VISIBLE").is_some();
    let builder = WebviewWindowBuilder::new(app, "main", url).title("fn internet frame check").inner_size(1064.0, 700.0).visible(visible).focused(false).background_throttling(BackgroundThrottlingPolicy::Disabled);
    if std::env::var_os("FRAME_CHECK_NO_GUARD").is_some() {
        builder.build()?;
    } else {
        stage::guarded(builder, None, |url: &Url| log(&format!("NAV_REFUSED {url}"))).build()?;
    }
    Ok(())
}

/// Whether a hung window can be got back from outside it. `rebuild` is what the app's Open without Home does.
fn watch_for_recovery(app: AppHandle) {
    let path = setting("FRAME_CHECK_RECOVER");
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(200));
        let Ok(how) = fs::read_to_string(&path) else { continue };
        let _ = fs::remove_file(&path);
        match how.trim() {
            "navigate" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.navigate(Url::parse("tauri://localhost/index.html?recovered=navigate").expect("a valid address"));
                }
                log("RECOVERY navigate asked");
            }
            "rebuild" => {
                REPLACING.store(true, Ordering::SeqCst);
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.destroy();
                }
                for _ in 0..200 {
                    if app.get_webview_window("main").is_none() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                let address = Url::parse("tauri://localhost/index.html?recovered=rebuild").expect("a valid address");
                let result = open_window(&app, WebviewUrl::CustomProtocol(address));
                REPLACING.store(false, Ordering::SeqCst);
                log(&format!("RECOVERY rebuild asked ok={}", result.is_ok()));
            }
            _ => {}
        }
    });
}

fn main() {
    let app = tauri::Builder::default()
        .register_uri_scheme_protocol(stage::SCHEME, |context, request| match request.uri().path().strip_prefix("/scene/") {
            Some(name) => scene(name),
            None => stage::respond(context.webview_label(), request.uri().path()),
        })
        .invoke_handler(tauri::generate_handler![agent_token])
        .setup(|app| {
            open_window(app.handle(), WebviewUrl::App("index.html".into()))?;
            watch_for_recovery(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!("examples/home_frame_check/tauri.conf.json"))
        .expect("the check's window could not start");
    app.run(|_app, event| {
        if let RunEvent::ExitRequested { code: None, api, .. } = event {
            if REPLACING.load(Ordering::SeqCst) {
                api.prevent_exit();
            }
        }
    });
}
