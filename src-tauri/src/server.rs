//! Owns the bundled API server process: start, supervision, and graceful shutdown.
use crate::settings::Settings;
use tauri_plugin_notification::NotificationExt;
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const MAX_RESTARTS: u32 = 5;
const STOP_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;
const DEV_ORIGIN: &str = "http://localhost:1420";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerStatus {
    /// starting, running, stopped, or failed.
    pub state: String,
    pub port: u16,
    pub url: String,
    pub data_dir: Option<String>,
    /// port_in_use, startup_failed, missing_binary, or crashed.
    pub error: Option<String>,
    pub version: String,
}

struct Run {
    child: Arc<Mutex<Child>>,
    stdin: Option<ChildStdin>,
}

struct Inner {
    status: ServerStatus,
    agent_token: Option<String>,
    sign_in: SignIn,
    run: Option<Run>,
    generation: u64,
    restarts: u32,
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
}

#[derive(Clone)]
pub struct ServerManager {
    app: AppHandle,
    paths: Arc<ServerPaths>,
    inner: Arc<Mutex<Inner>>,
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

fn agent_token(event: &serde_json::Value) -> Option<String> {
    event["agentToken"].as_str().filter(|token| token.len() >= 32 && token.len() <= 128 && token.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')).map(str::to_string)
}

fn open_log(path: &Path) -> io::Result<File> {
    if let Some(directory) = path.parent() {
        crate::settings::private_directory(directory)?;
    }
    let oversized = fs::metadata(path).map(|meta| meta.len() > MAX_LOG_BYTES).unwrap_or(false);
    let mut options = OpenOptions::new();
    options.create(true).append(!oversized).write(true).truncate(oversized);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

impl ServerManager {
    pub fn new(app: AppHandle, paths: ServerPaths, settings: &Settings) -> Self {
        let status = ServerStatus {
            state: "stopped".into(),
            port: settings.port,
            url: format!("http://127.0.0.1:{}", settings.port),
            data_dir: paths.data_dir.as_ref().map(|path| path.to_string_lossy().into_owned()),
            error: None,
            version: app.package_info().version.to_string(),
        };
        Self { app, paths: Arc::new(paths), inner: Arc::new(Mutex::new(Inner { status, agent_token: None, sign_in: SignIn::default(), run: None, generation: 0, restarts: 0 })) }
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
        if status.state != "running" {
            crate::sync_sign_in_menu(&self.app);
        }
        let _ = self.app.emit("server-status", status);
    }

    pub fn start(&self, settings: &Settings) {
        let (generation, status) = {
            let mut inner = self.inner.lock().unwrap();
            inner.generation += 1;
            inner.agent_token = None;
            inner.sign_in.update(None);
            inner.status.state = "starting".into();
            inner.status.error = None;
            inner.status.port = settings.port;
            inner.status.url = format!("http://127.0.0.1:{}", settings.port);
            (inner.generation, inner.status.clone())
        };
        self.publish(status);
        if let Err(error) = self.spawn(settings, generation) {
            eprintln!("Could not start the fn internet server: {error}");
            self.fail(generation, "missing_binary");
        }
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
        let version = self.app.package_info().version.to_string();
        let mut command = Command::new(&self.paths.binary);
        command
            .args(arguments(settings, &version, self.paths.data_dir.as_deref()))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(open_log(&self.paths.log).map(Stdio::from).unwrap_or_else(|_| Stdio::null()));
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
        self.inner.lock().unwrap().run = Some(Run { child: child.clone(), stdin });

        if let Some(stdout) = stdout {
            let manager = self.clone();
            thread::spawn(move || {
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    manager.on_event(generation, &line);
                }
            });
        }
        let manager = self.clone();
        let settings = settings.clone();
        thread::spawn(move || manager.supervise(generation, child, settings));
        Ok(())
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
                    inner.status.data_dir = event["dataDir"].as_str().map(str::to_string).or(inner.status.data_dir.take());
                    inner.agent_token = agent_token(&event);
                    inner.restarts = 0;
                }
                Some("error") => inner.status.error = event["code"].as_str().map(str::to_string),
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
                    crate::sync_sign_in_menu(&self.app);
                    return;
                }
                _ => return,
            }
            inner.status.clone()
        };
        self.publish(status);
    }

    fn supervise(&self, generation: u64, child: Arc<Mutex<Child>>, settings: Settings) {
        loop {
            thread::sleep(Duration::from_millis(250));
            let exited = child.lock().unwrap().try_wait().unwrap_or(None).is_some();
            if !exited {
                if self.inner.lock().unwrap().generation != generation {
                    return;
                }
                continue;
            }
            let (restart, error) = {
                let mut inner = self.inner.lock().unwrap();
                if inner.generation != generation {
                    return;
                }
                inner.run = None;
                let error = inner.status.error.clone().unwrap_or_else(|| "crashed".to_string());
                // A busy port needs a person's decision; retrying would only repeat the failure.
                let restart = error != "port_in_use" && inner.restarts < MAX_RESTARTS;
                if restart {
                    inner.restarts += 1;
                }
                (restart.then_some(inner.restarts), error)
            };
            self.fail(generation, &error);
            if let Some(attempt) = restart {
                thread::sleep(Duration::from_secs(u64::from(attempt) * 2));
                if self.inner.lock().unwrap().generation == generation {
                    self.start(&settings);
                }
            }
            return;
        }
    }

    /// Closing the pipe asks the server to finish in-flight work and close the database.
    pub fn stop(&self) {
        let run = {
            let mut inner = self.inner.lock().unwrap();
            inner.generation += 1;
            inner.restarts = 0;
            inner.status.state = "stopped".into();
            inner.sign_in.update(None);
            inner.run.take()
        };
        crate::sync_sign_in_menu(&self.app);
        let Some(mut run) = run else { return };
        drop(run.stdin.take());
        let deadline = Instant::now() + STOP_TIMEOUT;
        while Instant::now() < deadline {
            if run.child.lock().unwrap().try_wait().unwrap_or(None).is_some() {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
        let mut child = run.child.lock().unwrap();
        let _ = child.kill();
        let _ = child.wait();
    }

    pub fn restart(&self, settings: &Settings) {
        self.stop();
        self.start(settings);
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
}
