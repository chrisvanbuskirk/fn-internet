//! Owns the bundled API server process: start, supervision, and graceful shutdown. It joins one that already runs by itself,
//! and has the system start that one while the background service is on.
use crate::background::{self, Background, Events, Found};
use crate::service::{self, Service};
use crate::settings::Settings;
use tauri_plugin_notification::NotificationExt;
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, EventTarget, Manager};

const MAX_RESTARTS: u32 = 5;
const CRASH_WINDOW: Duration = Duration::from_secs(60);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(60);
const STOP_TIMEOUT: Duration = Duration::from_secs(8);
const READER_DRAIN_TIMEOUT: Duration = Duration::from_secs(2);
/// Longer than the system leaves between two starts and a server waits for the last one to let go of the library, together.
const SERVICE_TIMEOUT: Duration = Duration::from_secs(25);
/// macOS was seen to fail to start any new service for a minute or two at a time.
const MEND_EVERY: Duration = Duration::from_secs(30);
const MENDS: usize = 20;
const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;
/// The longest sentence the window shows about why the server didn't start.
const MAX_ERROR_DETAIL: usize = 300;
/// Reading the names in the backups folder.
const LIST_TIMEOUT: Duration = Duration::from_secs(20);
/// Copying and checking a library of many gigabytes takes a while, and stopping part way only costs the copy.
const RESTORE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const DEV_ORIGIN: &str = "http://localhost:1420";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerStatus {
    /// starting, running, stopped, or failed.
    pub state: String,
    pub port: u16,
    pub url: String,
    pub data_dir: Option<String>,
    /// What the server said stopped it (port_in_use, startup_failed, library_damaged, disk_full, library_in_use, or
    /// library_no_access), or what the shell saw: startup_timeout, missing_binary, or crashed.
    pub error: Option<String>,
    pub error_detail: Option<String>,
    pub version: String,
}

enum Run {
    /// Started here. Closing its pipe is what stops it.
    Child { child: Arc<Mutex<Child>>, stdin: Option<ChildStdin> },
    /// Running by itself before this app opened, and still running after it quits. `gone` once it has closed its end.
    Background { server: Background, gone: Arc<AtomicBool> },
}

type Reader = (thread::JoinHandle<()>, mpsc::Receiver<()>);

struct Inner {
    status: ServerStatus,
    agent_token: Option<String>,
    sign_in: SignIn,
    run: Option<Run>,
    generation: u64,
    crash_times: Vec<Instant>,
    /// The person stopped it, so it isn't between two starts and nothing here starts it again but them.
    resting: bool,
}

impl Inner {
    /// Registers a newly spawned run only if `generation` is still current and no run is active.
    /// Returns `Err(run)` so the caller can terminate an orphaned or duplicate child immediately.
    fn install_run(&mut self, generation: u64, run: Run) -> Result<(), Run> {
        if self.generation != generation || self.run.is_some() {
            return Err(run);
        }
        self.run = Some(run);
        Ok(())
    }

    /// Gives up the server there is, and says what's so until the next one: stopped, or already starting. What the last one
    /// ended of is no longer why anything is.
    fn let_go(&mut self, state: &str) -> Option<Run> {
        self.generation += 1;
        self.crash_times.clear();
        self.status.state = state.into();
        self.status.error = None;
        self.status.error_detail = None;
        self.agent_token = None;
        self.sign_in.update(None);
        self.run.take()
    }

    /// Classifies an exit for `generation` after stdout has drained.
    /// Returns `None` if this generation was already superseded by a stop or restart.
    fn finish_exit(&mut self, generation: u64) -> Option<(Option<u32>, String)> {
        if self.generation != generation {
            return None;
        }
        self.run = None;
        // A server that said why it stopped needs a person's decision, like one that never got started; retrying only loops.
        if let Some(error) = self.status.error.clone().filter(|error| error != "crashed") {
            return Some((None, error));
        }
        let error = "crashed".to_string();
        let now = Instant::now();
        self.crash_times.retain(|at| now.saturating_duration_since(*at) < CRASH_WINDOW);
        let restart = (self.crash_times.len() as u32) < MAX_RESTARTS;
        if restart {
            self.crash_times.push(now);
        }
        Some((restart.then_some(self.crash_times.len() as u32), error))
    }
}

fn is_server_status_target(target: &EventTarget) -> bool {
    matches!(target, EventTarget::App)
        || matches!(
            target,
            EventTarget::Webview { label }
                | EventTarget::WebviewWindow { label }
                | EventTarget::AnyLabel { label }
                if label == "main"
        )
}

fn wait_until(limit: Duration, mut done: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + limit;
    while Instant::now() < deadline {
        if done() {
            return true;
        }
        thread::sleep(Duration::from_millis(50));
    }
    false
}

/// Ends a server that was started here. One that runs by itself is only left, unless `stop` asks it to end as well.
fn end_run(run: Run, stop: bool) {
    match run {
        Run::Child { child, stdin } => {
            drop(stdin);
            if wait_until(STOP_TIMEOUT, || child.lock().unwrap().try_wait().unwrap_or(None).is_some()) {
                return;
            }
            let mut child = child.lock().unwrap();
            let _ = child.kill();
            let _ = child.wait();
        }
        Run::Background { server, gone } => {
            if stop {
                server.stop();
                wait_until(STOP_TIMEOUT, || gone.load(Ordering::SeqCst));
            }
            server.leave();
        }
    }
}

fn join_reader(reader: Option<Reader>) {
    if let Some((handle, done)) = reader {
        if done.recv_timeout(READER_DRAIN_TIMEOUT).is_ok() {
            let _ = handle.join();
        }
    }
}

#[derive(Default)]
struct SignIn {
    waiting: Option<String>,
    selected: Option<String>,
}

impl SignIn {
    fn update(&mut self, id: Option<String>) {
        if self.waiting != id {
            self.waiting = id;
            self.selected = None;
        }
    }

    fn select(&mut self) -> bool {
        self.selected = self.waiting.clone();
        self.selected.is_some()
    }
}

pub struct ServerPaths {
    pub binary: PathBuf,
    pub data_dir: Option<PathBuf>,
    pub log: PathBuf,
    pub no_automatic_backups: bool,
    /// Where a server that runs by itself would be. None for a launch told to run differently from what's saved.
    pub socket: Option<PathBuf>,
    /// Whether the background service is this copy's to use, on or off. A launch that differs from what's saved leaves it alone.
    pub service: bool,
}

#[derive(Clone)]
pub struct ServerManager {
    app: AppHandle,
    paths: Arc<ServerPaths>,
    inner: Arc<Mutex<Inner>>,
    lifecycle: Arc<Mutex<()>>,
}

/// The bundler places the server beside the app's own executable on every platform.
pub fn bundled_binary() -> io::Result<PathBuf> {
    let current = std::env::current_exe()?;
    let directory = current.parent().ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
    Ok(directory.join(format!("fn-internet-server{}", std::env::consts::EXE_SUFFIX)))
}

pub fn arguments(settings: &Settings, version: &str, data_dir: Option<&Path>) -> Vec<String> {
    let mut args = vec!["--desktop".to_string(), "--port".into(), settings.port.to_string(), "--app-version".into(), version.into()];
    if let Some(path) = data_dir {
        args.extend(["--data-dir".into(), path.to_string_lossy().into_owned()]);
    }
    if let Some(origin) = &settings.tailscale_origin {
        args.extend(["--tailscale-origin".into(), origin.clone()]);
        if settings.tailscale_only_self {
            if let Some(user) = &settings.tailscale_user_login {
                args.extend(["--tailscale-user".into(), user.clone()]);
            }
        }
    }
    if settings.refresh_enabled {
        let hours: Vec<String> = settings.refresh_hours.iter().map(u8::to_string).collect();
        args.extend(["--refresh-hours".into(), hours.join(",")]);
    }
    if let Some(path) = &settings.agent_cli_paths.claude {
        args.extend(["--claude-path".into(), path.clone()]);
    }
    if let Some(path) = &settings.agent_cli_paths.codex {
        args.extend(["--codex-path".into(), path.clone()]);
    }
    if let Some(path) = &settings.agent_cli_paths.grok {
        args.extend(["--grok-path".into(), path.clone()]);
    }
    for (flag, value) in [("--podcast-ffmpeg", &settings.podcast_tools.ffmpeg), ("--podcast-ffprobe", &settings.podcast_tools.ffprobe), ("--podcast-whisper", &settings.podcast_tools.whisper), ("--podcast-model", &settings.podcast_tools.model)] {
        if let Some(path) = value { args.extend([flag.into(), path.clone()]); }
    }
    if cfg!(debug_assertions) {
        args.extend(["--dev-origin".into(), DEV_ORIGIN.into(), "--dev-plain-credentials".into()]);
    }
    args
}

/// What the server prints when it's run for one answer: `ok` with what was asked for, or a sentence for the person.
fn one_answer(stdout: &str, otherwise: &str) -> Result<serde_json::Value, String> {
    let answer = stdout.lines().rev().find_map(|line| serde_json::from_str::<serde_json::Value>(line).ok()).ok_or_else(|| otherwise.to_string())?;
    if answer["ok"].as_bool() == Some(true) {
        return Ok(answer);
    }
    let sentence: String = answer["error"].as_str().unwrap_or_default().chars().filter(|c| !c.is_control()).take(MAX_ERROR_DETAIL).collect();
    Err(if sentence.is_empty() { otherwise.to_string() } else { sentence })
}

fn agent_token(event: &serde_json::Value) -> Option<String> {
    event["agentToken"].as_str().filter(|token| token.len() >= 32 && token.len() <= 128 && token.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')).map(str::to_string)
}

fn open_log(path: &Path, rotate: bool) -> io::Result<File> {
    if let Some(directory) = path.parent() {
        crate::settings::private_directory(directory)?;
    }
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "log path is a symlink"));
        }
        if rotate && meta.len() > MAX_LOG_BYTES {
            let previous = path.with_extension("log.1");
            if fs::symlink_metadata(&previous).map(|m| m.file_type().is_symlink()).unwrap_or(false) {
                let _ = fs::remove_file(&previous);
            }
            let _ = fs::rename(path, &previous);
        }
    }
    let mut options = OpenOptions::new();
    options.create(true).append(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
        #[cfg(target_os = "macos")]
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let file = options.open(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(file)
}

impl ServerManager {
    pub fn new(app: AppHandle, paths: ServerPaths, settings: &Settings) -> Self {
        let status = ServerStatus {
            state: "stopped".into(),
            port: settings.port,
            url: format!("http://127.0.0.1:{}", settings.port),
            data_dir: paths.data_dir.as_ref().map(|path| path.to_string_lossy().into_owned()),
            error: None,
            error_detail: None,
            version: app.package_info().version.to_string(),
        };
        Self {
            app,
            paths: Arc::new(paths),
            inner: Arc::new(Mutex::new(Inner { status, agent_token: None, sign_in: SignIn::default(), run: None, generation: 0, crash_times: Vec::new(), resting: false })),
            lifecycle: Arc::new(Mutex::new(())),
        }
    }

    pub fn status(&self) -> ServerStatus {
        self.inner.lock().unwrap().status.clone()
    }

    /// The running server's agent token, for this app's own window. It changes on every start.
    pub fn agent_token(&self) -> Option<String> {
        self.inner.lock().unwrap().agent_token.clone()
    }

    pub fn sign_in_waiting(&self) -> bool {
        self.inner.lock().unwrap().sign_in.waiting.is_some()
    }

    pub fn select_sign_in(&self) -> bool {
        self.inner.lock().unwrap().sign_in.select()
    }

    pub fn take_sign_in_review(&self) -> Option<String> {
        self.inner.lock().unwrap().sign_in.selected.take()
    }

    fn publish(&self, status: ServerStatus) {
        crate::sync_tray_menu(&self.app);
        let _ = self.app.emit_filter("server-status", status, is_server_status_target);
    }

    fn start_locked(&self, settings: &Settings) {
        let (previous, generation, status) = {
            let mut inner = self.inner.lock().unwrap();
            let previous = inner.run.take();
            inner.generation += 1;
            inner.resting = false;
            inner.agent_token = None;
            inner.sign_in.update(None);
            inner.status.state = "starting".into();
            inner.status.error = None;
            inner.status.error_detail = None;
            inner.status.port = settings.port;
            inner.status.url = format!("http://127.0.0.1:{}", settings.port);
            (previous, inner.generation, inner.status.clone())
        };
        if let Some(run) = previous {
            end_run(run, false);
        }
        self.publish(status);
        let version = self.app.package_info().version.to_string();
        let found = self.look(&version);
        if let Found::Ours(server, events) = found {
            if self.paths.service {
                service::settle();
            }
            self.follow((server, events), settings, generation);
        } else if self.service() == Service::On {
            self.start_service(found, settings, generation);
        } else {
            self.start_own(settings, generation);
        }
    }

    fn look(&self, version: &str) -> Found {
        self.paths.socket.as_deref().map_or(Found::Nobody, |socket| background::find(socket, version, self.paths.data_dir.as_deref()))
    }

    fn start_own(&self, settings: &Settings, generation: u64) {
        if let Err(error) = self.spawn(settings, generation) {
            eprintln!("Could not start the fn internet server: {error}");
            self.fail(generation, "missing_binary");
        }
    }

    pub fn service(&self) -> Service {
        if self.paths.service { service::state() } else { Service::Unavailable }
    }

    /// Has the system start the background server, and joins it. If it doesn't answer, this app starts its own as it does
    /// with the service off, so a service that can't run never keeps anyone out of their library, and one that couldn't
    /// start says why the same way. The library's lock keeps the two apart.
    fn start_service(&self, found: Found, settings: &Settings, generation: u64) {
        let (manager, settings) = (self.clone(), settings.clone());
        // Off the main thread, which is about to show the window.
        thread::spawn(move || {
            // From before this app was replaced by hand. The updater stops it first.
            if let Found::OtherVersion(older, events) = found {
                older.end(events, STOP_TIMEOUT);
            }
            let version = manager.app.package_info().version.to_string();
            let before = manager.last_word();
            // Both of these register it, so never while the person may be turning it off.
            let ask = |renew: bool| {
                let _lifecycle = manager.lifecycle.lock().unwrap();
                if manager.inner.lock().unwrap().generation != generation {
                    return None;
                }
                if renew {
                    service::renew();
                }
                service::start()
            };
            let mut asked = ask(false);
            let mut found = Found::Nobody;
            let mut renewed = false;
            let mut looked = Instant::now();
            wait_until(SERVICE_TIMEOUT, || {
                if manager.inner.lock().unwrap().generation != generation {
                    return true;
                }
                found = manager.look(&version);
                let refused = asked.as_mut().is_none_or(|asked| asked.refused());
                let mut stuck = false;
                if matches!(found, Found::Nobody) && looked.elapsed() >= Duration::from_secs(1) {
                    looked = Instant::now();
                    stuck = service::stuck();
                    if stuck && !renewed {
                        eprintln!("The system can't start the background server, so it's turned off and on again.");
                        asked = ask(true);
                        (renewed, stuck, looked) = (true, false, Instant::now());
                    }
                }
                let word = manager.last_word();
                !matches!(found, Found::Nobody) || refused || stuck || (word["state"] == "failed" && word != before)
            });
            let _lifecycle = manager.lifecycle.lock().unwrap();
            if manager.inner.lock().unwrap().generation != generation {
                return;
            }
            match found {
                Found::Ours(server, events) => manager.follow((server, events), &settings, generation),
                _ => {
                    eprintln!("The background server didn't answer, so this app starts its own.");
                    manager.start_own(&settings, generation);
                    if service::stuck() {
                        manager.mend_service(generation);
                    }
                }
            }
        });
    }

    /// While this app runs its own server, keeps at a service the system can't start, so it's there to take over when the
    /// app quits. The system starts it then, and it finds the library in use, says so, and ends, which is how it's known to
    /// be well.
    fn mend_service(&self, generation: u64) {
        let manager = self.clone();
        thread::spawn(move || {
            for _ in 0..MENDS {
                thread::sleep(MEND_EVERY);
                let _lifecycle = manager.lifecycle.lock().unwrap();
                if manager.inner.lock().unwrap().generation != generation || manager.service() != Service::On || !service::stuck() {
                    return;
                }
                service::renew();
            }
        });
    }

    /// What the last server that ran by itself said of how it's doing. Only for why nobody answers.
    fn last_word(&self) -> serde_json::Value {
        let status = self.paths.socket.as_deref().and_then(|socket| fs::read(socket.with_file_name("server-status.json")).ok());
        status.and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default()
    }

    /// Turns the background service on or off. Either way, the server restarts as what it's now meant to be.
    pub fn set_service(&self, settings: &Settings, on: bool) -> Result<Service, String> {
        if !self.paths.service {
            return Err("This copy of fn internet can't run its server in the background.".into());
        }
        let _lifecycle = self.lifecycle.lock().unwrap();
        // First, so the one the system starts finds the library free, and one it ends isn't in the middle of something.
        self.stop_to_start();
        let answer = if on { service::turn_on() } else { service::turn_off() };
        self.start_locked(settings);
        answer
    }

    pub fn start(&self, settings: &Settings) {
        let _lifecycle = self.lifecycle.lock().unwrap();
        self.start_locked(settings);
    }

    fn restart_if_generation(&self, expected: u64, settings: &Settings) {
        let _lifecycle = self.lifecycle.lock().unwrap();
        if self.inner.lock().unwrap().generation != expected {
            return;
        }
        self.start_locked(settings);
    }

    fn fail(&self, generation: u64, error: &str) {
        let status = {
            let mut inner = self.inner.lock().unwrap();
            if inner.generation != generation {
                return;
            }
            inner.status.state = "failed".into();
            inner.sign_in.update(None);
            inner.status.error = Some(error.to_string());
            inner.status.clone()
        };
        self.publish(status);
    }

    fn spawn(&self, settings: &Settings, generation: u64) -> io::Result<()> {
        if self.inner.lock().unwrap().generation != generation {
            return Ok(());
        }
        let version = self.app.package_info().version.to_string();
        let mut args = arguments(settings, &version, self.paths.data_dir.as_deref());
        if self.paths.no_automatic_backups {
            args.push("--no-automatic-backups".into());
        }
        let mut command = Command::new(&self.paths.binary);
        command
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(open_log(&self.paths.log, true).map(Stdio::from).unwrap_or_else(|_| Stdio::null()));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command.spawn()?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let child = Arc::new(Mutex::new(child));
        if let Err(orphaned) = self.inner.lock().unwrap().install_run(generation, Run::Child { child: child.clone(), stdin }) {
            end_run(orphaned, false);
            return Ok(());
        }

        let reader = stdout.map(|stdout| self.read_events(generation, BufReader::new(stdout), || ()));
        self.watch(generation, move || child.lock().unwrap().try_wait().unwrap_or(None).is_some(), reader, settings);
        Ok(())
    }

    /// Listens to a server that was already running by itself, as to one started here.
    fn follow(&self, (server, events): (Background, Events), settings: &Settings, generation: u64) {
        let gone = Arc::new(AtomicBool::new(false));
        if let Err(orphaned) = self.inner.lock().unwrap().install_run(generation, Run::Background { server, gone: gone.clone() }) {
            end_run(orphaned, false);
            return;
        }
        let ended = gone.clone();
        let reader = self.read_events(generation, events, move || ended.store(true, Ordering::SeqCst));
        self.watch(generation, move || gone.load(Ordering::SeqCst), Some(reader), settings);
    }

    fn read_events(&self, generation: u64, events: impl BufRead + Send + 'static, ended: impl FnOnce() + Send + 'static) -> Reader {
        let manager = self.clone();
        let (done_tx, done_rx) = mpsc::channel();
        let handle = thread::spawn(move || {
            for line in events.lines().map_while(Result::ok) {
                manager.on_event(generation, &line);
            }
            ended();
            let _ = done_tx.send(());
        });
        (handle, done_rx)
    }

    fn watch(&self, generation: u64, exited: impl Fn() -> bool + Send + 'static, reader: Option<Reader>, settings: &Settings) {
        let manager = self.clone();
        let settings = settings.clone();
        thread::spawn(move || manager.supervise(generation, exited, reader, settings));
    }

    fn on_event(&self, generation: u64, line: &str) {
        let Ok(event) = serde_json::from_str::<serde_json::Value>(line) else { return };
        let status = {
            let mut inner = self.inner.lock().unwrap();
            if inner.generation != generation {
                return;
            }
            match event["event"].as_str() {
                Some("listening") => {
                    inner.status.state = "running".into();
                    inner.status.error = None;
                    inner.status.error_detail = None;
                    // A server that runs by itself may have been given its own port.
                    if let Some(port) = event["port"].as_u64().and_then(|port| u16::try_from(port).ok()).filter(|port| *port > 0) {
                        inner.status.port = port;
                        inner.status.url = format!("http://127.0.0.1:{port}");
                    }
                    inner.status.data_dir = event["dataDir"].as_str().map(str::to_string).or(inner.status.data_dir.take());
                    inner.agent_token = agent_token(&event);
                }
                Some("error") => {
                    inner.status.error = event["code"].as_str().map(str::to_string);
                    inner.status.error_detail = event["message"]
                        .as_str()
                        .map(|text| text.chars().filter(|c| !c.is_control()).take(MAX_ERROR_DETAIL).collect::<String>())
                        .filter(|text| !text.is_empty());
                }
                Some("podcast-release") if inner.status.state == "running" => {
                    let (Some(title), Some(body)) = (event["title"].as_str(), event["body"].as_str()) else { return };
                    if title.is_empty() || title.chars().count() > 150 || body.len() > 40 || title.chars().chain(body.chars()).any(char::is_control) { return; }
                    drop(inner);
                    let _ = self.app.notification().builder().group("podcast-releases").title(title).body(body).show();
                    return;
                }
                Some("pending-sign-in") if inner.status.state == "running" => {
                    let id = match event.get("id") {
                        Some(serde_json::Value::String(id)) => Some(id.clone()),
                        Some(serde_json::Value::Null) => None,
                        _ => return,
                    };
                    inner.sign_in.update(id);
                    drop(inner);
                    crate::sync_tray_menu(&self.app);
                    return;
                }
                _ => return,
            }
            inner.status.clone()
        };
        self.publish(status);
    }

    fn supervise(
        &self,
        generation: u64,
        exited: impl Fn() -> bool,
        mut reader: Option<Reader>,
        settings: Settings,
    ) {
        let started_at = Instant::now();
        loop {
            thread::sleep(Duration::from_millis(250));
            if !exited() {
                let hung_starting = {
                    let inner = self.inner.lock().unwrap();
                    if inner.generation != generation {
                        return;
                    }
                    inner.status.state == "starting" && started_at.elapsed() >= STARTUP_TIMEOUT
                };
                if hung_starting {
                    let (timed_out_run, error_code) = {
                        let mut inner = self.inner.lock().unwrap();
                        if inner.generation != generation || inner.status.state != "starting" {
                            return;
                        }
                        let code = inner.status.error.clone().unwrap_or_else(|| "startup_timeout".into());
                        inner.status.error = Some(code.clone());
                        (inner.run.take(), code)
                    };
                    if let Some(run) = timed_out_run {
                        end_run(run, false);
                    }
                    join_reader(reader.take());
                    self.fail(generation, &error_code);
                    return;
                }
                continue;
            }
            // Wait for the stdout reader to drain any final event (such as `port_in_use`) before
            // deciding whether the exit was an expected error or an unexpected crash.
            join_reader(reader.take());
            let Some((restart, error)) = self.inner.lock().unwrap().finish_exit(generation) else {
                return;
            };
            self.fail(generation, &error);
            if let Some(attempt) = restart {
                thread::sleep(Duration::from_secs(u64::from(attempt) * 2));
                self.restart_if_generation(generation, &settings);
            }
            return;
        }
    }

    /// `stop` is for a server that runs by itself: whether to ask it to end, or only to leave it.
    fn stop_locked(&self, stop: bool) {
        let run = self.inner.lock().unwrap().let_go("stopped");
        crate::sync_tray_menu(&self.app);
        if let Some(run) = run {
            end_run(run, stop);
        }
    }

    /// Ends a server that another one follows, and says so first. Ending it waits for what it's in the middle of, and until
    /// then nothing else would show that the person was heard.
    fn stop_to_start(&self) {
        let (run, status) = {
            let mut inner = self.inner.lock().unwrap();
            (inner.let_go("starting"), inner.status.clone())
        };
        self.publish(status);
        if let Some(run) = run {
            end_run(run, true);
        }
    }

    /// Closing the pipe asks the server to finish in-flight work and close the database. One that runs by itself is asked too.
    pub fn stop(&self) {
        let _lifecycle = self.lifecycle.lock().unwrap();
        self.stop_locked(true);
    }

    /// The person's own choice, with the app still open. Nothing starts the server again until they do, open the app, or log in.
    pub fn stop_and_say(&self) {
        let _lifecycle = self.lifecycle.lock().unwrap();
        self.stop_locked(true);
        self.inner.lock().unwrap().resting = true;
        self.publish(self.status());
    }

    /// Whether the person stopped it, and it's still stopped.
    pub fn rests(&self) -> bool {
        self.inner.lock().unwrap().resting
    }

    /// For when the app quits. It stops the server the app started, and leaves one that runs by itself running.
    pub fn quit(&self) {
        let _lifecycle = self.lifecycle.lock().unwrap();
        let own = matches!(self.inner.lock().unwrap().run, Some(Run::Child { .. }));
        self.stop_locked(false);
        // The background server couldn't have the library while this app had it. Quitting is what it's there for.
        if own && self.service() == Service::On {
            if service::stuck() {
                service::renew();
            }
            let _ = service::start();
        }
    }

    /// Whether the server was running by itself before this app joined it. Such a server announces itself to phones.
    pub fn runs_by_itself(&self) -> bool {
        matches!(self.inner.lock().unwrap().run, Some(Run::Background { .. }))
    }

    pub fn restart(&self, settings: &Settings) {
        let _lifecycle = self.lifecycle.lock().unwrap();
        self.stop_to_start();
        self.start_locked(settings);
    }

    /// Runs the server for one answer instead of starting it. It opens no port, and the shell reads nothing itself.
    fn ask(&self, args: &[&str], timeout: Duration, otherwise: &str) -> Result<serde_json::Value, String> {
        let mut command = Command::new(&self.paths.binary);
        command.args(args);
        if let Some(path) = &self.paths.data_dir {
            command.arg("--data-dir").arg(path);
        }
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(open_log(&self.paths.log, false).map(Stdio::from).unwrap_or_else(|_| Stdio::null()));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        let mut child = command.spawn().map_err(|_| otherwise.to_string())?;
        let (send, receive) = mpsc::channel();
        if let Some(mut stdout) = child.stdout.take() {
            thread::spawn(move || {
                let mut text = String::new();
                let _ = stdout.read_to_string(&mut text);
                let _ = send.send(text);
            });
        }
        let deadline = Instant::now() + timeout;
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(50)),
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(otherwise.to_string());
                }
            }
        }
        one_answer(&receive.recv_timeout(READER_DRAIN_TIMEOUT).unwrap_or_default(), otherwise)
    }

    /// The backups in the library's own folder, for when the library can't be opened to ask.
    pub fn backups(&self) -> Result<serde_json::Value, String> {
        self.ask(&["--list-backups"], LIST_TIMEOUT, "Could not read the backups folder.").map(|answer| answer["items"].clone())
    }

    /// Puts one of the library's own backups in its place, with the server stopped so nothing has the library open, and
    /// starts it again when restored (or when invoked from a running server). From a failed Boot screen, a rejected backup
    /// keeps the failed status intact so the user sees the restore error instead of silently booting the unmodified library.
    pub fn restore_backup(&self, settings: &Settings, name: &str) -> Result<serde_json::Value, String> {
        let _lifecycle = self.lifecycle.lock().unwrap();
        let previous = self.inner.lock().unwrap().status.clone();
        let was_failed = previous.state == "failed";
        self.stop_locked(true);
        let status = {
            let mut inner = self.inner.lock().unwrap();
            inner.status.state = "restoring".into();
            inner.status.error = None;
            inner.status.error_detail = None;
            inner.status.clone()
        };
        self.publish(status);
        let result = self.ask(&["--restore-backup", name], RESTORE_TIMEOUT, "That backup could not be restored. The log has the details.");
        let ready_armed = self
            .paths
            .data_dir
            .as_deref()
            .or_else(|| previous.data_dir.as_deref().map(Path::new))
            .map(|dir| dir.join("restoring").join("ready.json").exists())
            .unwrap_or(false);
        if result.is_ok() || ready_armed {
            self.start_locked(settings);
            if result.is_err() {
                return Err("The restore took longer than expected, but the replacement was ready and is finishing now.".into());
            }
        } else if was_failed {
            let restored_failure = {
                let mut inner = self.inner.lock().unwrap();
                inner.status.state = "failed".into();
                inner.status.error = previous.error;
                inner.status.error_detail = previous.error_detail;
                inner.status.clone()
            };
            self.publish(restored_failure);
        } else {
            self.start_locked(settings);
        }
        result
    }

    pub fn log_path(&self) -> PathBuf {
        self.paths.log.clone()
    }

    pub fn data_dir(&self) -> Option<PathBuf> {
        self.status().data_dir.map(PathBuf::from)
    }
}

pub fn from_app(app: &AppHandle) -> ServerManager {
    app.state::<crate::AppState>().server.clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_answer_is_what_was_asked_for_or_a_sentence() {
        let good = one_answer("{\"ok\":true,\"items\":[1]}\n", "No.").unwrap();
        assert_eq!(good["items"], serde_json::json!([1]));
        assert_eq!(one_answer("noise\n{\"ok\":false,\"error\":\"That backup is\\n no longer there.\"}\n", "No."), Err("That backup is no longer there.".into()));
        for unreadable in ["", "not json", "{\"ok\":false}", "{}"] {
            assert_eq!(one_answer(unreadable, "No."), Err("No.".into()));
        }
    }

    #[test]
    fn menu_selection_belongs_only_to_the_request_that_was_clicked() {
        let mut sign_in = SignIn::default();
        assert!(!sign_in.select());
        sign_in.update(Some("first".into()));
        assert!(sign_in.select());
        sign_in.update(Some("second".into()));
        assert!(sign_in.selected.is_none());
        assert!(sign_in.select());
        assert_eq!(sign_in.selected.take().as_deref(), Some("second"));
        assert!(sign_in.selected.is_none());
        assert!(sign_in.select());
        sign_in.update(None);
        assert!(sign_in.selected.is_none());
    }

    #[test]
    fn only_a_well_formed_agent_token_is_kept() {
        let token = "a".repeat(43);
        assert_eq!(agent_token(&serde_json::json!({ "agentToken": token })), Some(token));
        assert_eq!(agent_token(&serde_json::json!({})), None);
        assert_eq!(agent_token(&serde_json::json!({ "agentToken": "short" })), None);
        assert_eq!(agent_token(&serde_json::json!({ "agentToken": 7 })), None);
        assert_eq!(agent_token(&serde_json::json!({ "agentToken": format!("{}\n", "a".repeat(43)) })), None);
    }

    #[test]
    fn arguments_carry_only_the_chosen_server_options() {
        let settings = Settings { port: 5000, refresh_enabled: false, tailscale_origin: None, ..Settings::default() };
        let args = arguments(&settings, "1.0.0", None);
        assert!(args.windows(2).any(|pair| pair == ["--port", "5000"]));
        assert!(!args.iter().any(|arg| arg == "--refresh-hours" || arg == "--data-dir" || arg == "--tailscale-origin"));

        let settings = Settings { refresh_enabled: true, refresh_hours: vec![7, 19], tailscale_origin: Some("https://a.b.ts.net:8444".into()), tailscale_only_self: true, tailscale_user_login: Some("owner@example.org".into()), ..Settings::default() };
        let args = arguments(&settings, "1.0.0", Some(Path::new("/tmp/library")));
        assert!(args.windows(2).any(|pair| pair == ["--refresh-hours", "7,19"]));
        assert!(args.windows(2).any(|pair| pair == ["--data-dir", "/tmp/library"]));
        assert!(args.windows(2).any(|pair| pair == ["--tailscale-origin", "https://a.b.ts.net:8444"]));
        assert!(args.windows(2).any(|pair| pair == ["--tailscale-user", "owner@example.org"]));
        assert_eq!(args[0], "--desktop");
        assert!(!args.iter().any(|arg| arg.to_lowercase().contains("token")), "the agent token never goes in arguments");
        assert!(!args.iter().any(|arg| arg == "--claude-path" || arg == "--codex-path" || arg == "--grok-path"));

        let paths = crate::settings::AgentCliPaths { claude: Some("/opt/claude".into()), codex: Some("/opt/codex".into()), grok: Some("/opt/grok".into()) };
        let args = arguments(&Settings { agent_cli_paths: paths, ..Settings::default() }, "1.0.0", None);
        assert!(args.windows(2).any(|pair| pair == ["--claude-path", "/opt/claude"]));
        assert!(args.windows(2).any(|pair| pair == ["--codex-path", "/opt/codex"]));
        assert!(args.windows(2).any(|pair| pair == ["--grok-path", "/opt/grok"]));
    }

    /// `src/adapters/app-files.ts` reads the same file for a server that runs by itself, so the two can't come apart.
    #[test]
    fn saved_settings_become_the_same_arguments_as_for_a_server_that_runs_by_itself() {
        let fixture = include_str!("../../test/fixtures/app-settings.json");
        let fixture: serde_json::Value = serde_json::from_str(&if cfg!(windows) { fixture.replace("\"/opt/", "\"C:/opt/") } else { fixture.into() }).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("desktop-settings.json");
        let load = |settings: &serde_json::Value| {
            fs::write(&path, settings.to_string()).unwrap();
            Settings::load(&path)
        };
        for case in fixture["read"].as_array().unwrap() {
            let args = arguments(&load(&case["settings"]), "1.0.0", None);
            // Which app it is comes first, and what only a development build says comes last.
            assert_eq!([&args[0], &args[3], &args[4]], ["--desktop", "--app-version", "1.0.0"]);
            let end = args.iter().position(|arg| arg == "--dev-origin").unwrap_or(args.len());
            let chosen: Vec<&String> = args[1..3].iter().chain(&args[5..end]).collect();
            assert_eq!(serde_json::json!(chosen), case["args"], "{}", case["name"]);
        }
        for damaged in fixture["damaged"].as_array().unwrap() {
            assert_eq!(load(damaged), Settings::default(), "{damaged}");
        }
        assert_eq!(serde_json::json!(["--port", crate::settings::DEFAULT_PORT.to_string(), "--refresh-hours", Settings::default().refresh_hours.iter().map(u8::to_string).collect::<Vec<_>>().join(",")]), fixture["new"]);
    }

    fn test_inner(generation: u64) -> Inner {
        Inner {
            status: ServerStatus {
                state: "starting".into(),
                port: 4317,
                url: "http://127.0.0.1:4317".into(),
                data_dir: None,
                error: None,
                error_detail: None,
                version: "0.3.1".into(),
            },
            agent_token: None,
            sign_in: SignIn::default(),
            run: None,
            generation,
            crash_times: Vec::new(),
            resting: false,
        }
    }

    fn spawn_dummy_run() -> Run {
        #[cfg(unix)]
        let mut cmd = {
            let mut c = Command::new("/bin/sh");
            c.args(["-c", "exit 0"]);
            c
        };
        #[cfg(windows)]
        let mut cmd = {
            let mut c = Command::new("cmd");
            c.args(["/C", "exit 0"]);
            c
        };
        let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        let stdin = child.stdin.take();
        Run::Child { child: Arc::new(Mutex::new(child)), stdin }
    }

    #[test]
    fn server_status_targets_app_and_main_webview_only() {
        assert!(is_server_status_target(&EventTarget::App));
        assert!(is_server_status_target(&EventTarget::webview("main")));
        assert!(is_server_status_target(&EventTarget::webview_window("main")));
        assert!(is_server_status_target(&EventTarget::labeled("main")));

        assert!(!is_server_status_target(&EventTarget::Any));
        assert!(!is_server_status_target(&EventTarget::webview("browser")));
        assert!(!is_server_status_target(&EventTarget::webview_window("browser")));
        assert!(!is_server_status_target(&EventTarget::labeled("browser")));
    }

    #[test]
    fn letting_go_of_a_server_says_what_comes_next_and_forgets_how_it_went() {
        let mut inner = test_inner(2);
        assert!(inner.install_run(2, spawn_dummy_run()).is_ok());
        inner.status.error = Some("crashed".into());
        inner.agent_token = Some("token".into());
        let run = inner.let_go("starting").expect("the one that was running is given back to be ended");
        end_run(run, true);
        assert_eq!((inner.status.state.as_str(), inner.status.error.as_deref(), inner.generation), ("starting", None, 3));
        assert!(inner.agent_token.is_none() && inner.run.is_none());
        assert!(inner.let_go("stopped").is_none(), "and there's nothing more to end");
    }

    #[test]
    fn install_run_rejects_stale_generation_and_duplicate_run() {
        let mut inner = test_inner(2);

        let stale = spawn_dummy_run();
        let rejected = inner.install_run(1, stale).expect_err("stale generation must be rejected");
        end_run(rejected, false);
        assert!(inner.run.is_none());

        let first = spawn_dummy_run();
        assert!(inner.install_run(2, first).is_ok());
        assert!(inner.run.is_some());

        let duplicate = spawn_dummy_run();
        let rejected = inner.install_run(2, duplicate).expect_err("duplicate run must be rejected");
        end_run(rejected, false);

        if let Some(run) = inner.run.take() {
            end_run(run, false);
        }
    }

    #[test]
    fn join_reader_waits_for_port_in_use_before_classifying_exit() {
        let inner = Arc::new(Mutex::new(test_inner(1)));
        let inner_reader = inner.clone();
        let (done_tx, done_rx) = mpsc::channel();
        let handle = thread::spawn(move || {
            thread::sleep(Duration::from_millis(60));
            inner_reader.lock().unwrap().status.error = Some("port_in_use".into());
            let _ = done_tx.send(());
        });

        join_reader(Some((handle, done_rx)));
        let (restart, error) = inner.lock().unwrap().finish_exit(1).expect("current generation");
        assert_eq!(error, "port_in_use");
        assert_eq!(restart, None, "port_in_use must not trigger crash retries");

        // Stale generation is ignored.
        assert_eq!(inner.lock().unwrap().finish_exit(99), None);

        // A server that said why it couldn't start does not loop, whatever the reason is called.
        for reason in ["startup_failed", "library_damaged", "disk_full", "library_in_use", "library_no_access", "startup_timeout"] {
            let mut startup = test_inner(1);
            startup.status.error = Some(reason.into());
            assert_eq!(startup.finish_exit(1), Some((None, reason.into())));
        }

        // An exit with no reported error classifies as crashed and retries up to MAX_RESTARTS within the window.
        let mut crashed = test_inner(1);
        for attempt in 1..=MAX_RESTARTS {
            let (restart, error) = crashed.finish_exit(1).unwrap();
            assert_eq!(error, "crashed");
            assert_eq!(restart, Some(attempt));
        }
        let (restart, error) = crashed.finish_exit(1).unwrap();
        assert_eq!(error, "crashed");
        assert_eq!(restart, None);
    }

    #[test]
    fn open_log_rotates_only_on_server_start_and_refuses_symlinks() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("server.log");
        // Write > 5 MiB so rotation triggers only when `rotate = true`.
        let payload = vec![b'a'; (MAX_LOG_BYTES as usize) + 64];
        fs::write(&log, &payload).unwrap();

        // Read-only ask() path (`rotate = false`) must append without truncating existing crash diagnostics.
        {
            let mut file = open_log(&log, false).unwrap();
            file.write_all(b"tail\n").unwrap();
        }
        assert_eq!(fs::metadata(&log).unwrap().len(), payload.len() as u64 + 5);
        assert!(!log.with_extension("log.1").exists());

        // Main server spawn (`rotate = true`) rotates to server.log.1 and opens a fresh appendable server.log.
        {
            let mut file = open_log(&log, true).unwrap();
            file.write_all(b"fresh\n").unwrap();
        }
        assert_eq!(fs::read_to_string(&log).unwrap(), "fresh\n");
        assert_eq!(fs::metadata(log.with_extension("log.1")).unwrap().len(), payload.len() as u64 + 5);

        #[cfg(unix)]
        {
            let link = dir.path().join("linked.log");
            std::os::unix::fs::symlink(dir.path().join("target.log"), &link).unwrap();
            assert!(open_log(&link, false).is_err());
        }
    }
}
