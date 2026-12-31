use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::Path;

pub const DEFAULT_PORT: u16 = 4317;
pub const DEV_PORT: u16 = 4327;
pub const DEFAULT_TAILNET_PORT: u16 = 8444;

/// Programs a person chose for the agent tools. Each one names a program to run.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentCliPaths {
    pub claude: Option<String>,
    pub codex: Option<String>,
    pub grok: Option<String>,
}

fn clean_path(value: Option<String>) -> Option<String> {
    value.map(|path| path.trim().to_string()).filter(|path| !path.is_empty())
}

impl AgentCliPaths {
    fn all(&self) -> [&Option<String>; 3] {
        [&self.claude, &self.codex, &self.grok]
    }

    fn cleaned(self) -> Self {
        Self { claude: clean_path(self.claude), codex: clean_path(self.codex), grok: clean_path(self.grok) }
    }
}

/// Local media programs and a model chosen only through the app window.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PodcastTools {
    pub ffmpeg: Option<String>,
    pub ffprobe: Option<String>,
    pub whisper: Option<String>,
    pub model: Option<String>,
}
impl PodcastTools {
    fn all(&self) -> [&Option<String>; 4] { [&self.ffmpeg, &self.ffprobe, &self.whisper, &self.model] }
    fn cleaned(self) -> Self {
        Self { ffmpeg: clean_path(self.ffmpeg), ffprobe: clean_path(self.ffprobe), whisper: clean_path(self.whisper), model: clean_path(self.model) }
    }
}

/// Matches the server's own check, so a saved path can never stop the server from starting.
fn validate_cli_path(value: &str) -> Result<(), String> {
    let unsafe_on_windows = cfg!(windows) && value.contains(['"', '&', '|', '<', '>', '^', '%', '!']);
    if !Path::new(value).is_absolute() || value.len() > 4096 || value.chars().any(char::is_control) || unsafe_on_windows {
        return Err("Use the full path to the program.".into());
    }
    Ok(())
}

/// Host choices for this installation. Provider secrets never live here.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub port: u16,
    pub tailnet_port: u16,
    pub tailscale_origin: Option<String>,
    pub tailscale_only_self: bool,
    pub tailscale_user_login: Option<String>,
    pub refresh_enabled: bool,
    pub refresh_hours: Vec<u8>,
    pub keep_running: bool,
    pub agent_cli_paths: AgentCliPaths,
    pub podcast_tools: PodcastTools,
    /// The mic beside a chat's message box. The shell alone uses it, so changing it never restarts the server.
    pub voice_input: crate::voice::VoiceInputSettings,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            port: if cfg!(debug_assertions) { DEV_PORT } else { DEFAULT_PORT },
            tailnet_port: DEFAULT_TAILNET_PORT,
            tailscale_origin: None,
            tailscale_only_self: false,
            tailscale_user_login: None,
            // A development window must never collect from real providers by itself.
            refresh_enabled: !cfg!(debug_assertions),
            refresh_hours: vec![7, 12, 19],
            keep_running: true,
            agent_cli_paths: AgentCliPaths::default(),
            podcast_tools: PodcastTools::default(),
            voice_input: crate::voice::VoiceInputSettings::default(),
        }
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsChange {
    pub port: Option<u16>,
    pub tailscale_only_self: Option<bool>,
    pub refresh_enabled: Option<bool>,
    pub refresh_hours: Option<Vec<u8>>,
    pub keep_running: Option<bool>,
    pub agent_cli_paths: Option<AgentCliPaths>,
    pub podcast_tools: Option<PodcastTools>,
    pub voice_input: Option<crate::voice::VoiceInputSettings>,
}

/// What this launch was told to do differently, for testing a release build. It only affects how this
/// launch runs, and is never saved, because a test launch shares its settings file with the real app.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Overrides {
    pub port: Option<u16>,
    pub no_refresh: bool,
}

impl Overrides {
    pub fn from_values(port: Option<&str>, no_refresh: bool) -> Self {
        Self { port: port.and_then(|value| value.parse().ok()), no_refresh }
    }

    pub fn effective(&self, saved: &Settings) -> Settings {
        Settings {
            port: self.port.unwrap_or(saved.port),
            refresh_enabled: saved.refresh_enabled && !self.no_refresh,
            ..saved.clone()
        }
    }

    /// The settings to save after a change. What this launch couldn't do is refused, rather than saved and not done.
    pub fn apply(&self, saved: &Settings, change: SettingsChange) -> Result<Settings, String> {
        if self.no_refresh && change.refresh_enabled == Some(true) {
            return Err("Scheduled refresh is off for this launch, because FN_INTERNET_NO_REFRESH is set. Start the app without it to turn refresh on.".into());
        }
        if self.port.is_some() && change.port.is_some() && self.port != change.port {
            return Err("The port is fixed for this launch, because FN_INTERNET_PORT is set. Start the app without it to change the port.".into());
        }
        let port = if self.port.is_some() { None } else { change.port };
        Ok(saved.apply(SettingsChange { port, ..change }))
    }
}

impl Settings {
    /// A damaged file falls back to defaults: the library itself is unaffected.
    pub fn load(path: &Path) -> Self {
        fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Settings>(&bytes).ok())
            .and_then(|settings| settings.validate().ok().map(|_| settings))
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        let failed = |_| "Could not save settings.".to_string();
        let directory = path.parent().ok_or("Could not save settings.")?;
        private_directory(directory).map_err(failed)?;
        let body = serde_json::to_vec_pretty(self).map_err(|_| "Could not save settings.".to_string())?;
        let mut temporary = tempfile::Builder::new()
            .prefix(".desktop-settings-")
            .suffix(".tmp")
            .tempfile_in(directory)
            .map_err(failed)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            temporary.as_file().set_permissions(fs::Permissions::from_mode(0o600)).map_err(failed)?;
        }
        temporary.write_all(&body).map_err(failed)?;
        temporary.as_file().sync_all().map_err(failed)?;
        temporary.persist(path).map_err(|_| "Could not save settings.".to_string())?;
        Ok(())
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.port < 1024 {
            return Err("Choose a port from 1024 to 65535.".into());
        }
        if self.refresh_hours.is_empty() || self.refresh_hours.iter().any(|hour| *hour > 23) {
            return Err("Choose at least one refresh hour.".into());
        }
        let mut hours = self.refresh_hours.clone();
        hours.sort_unstable();
        hours.dedup();
        if hours.len() != self.refresh_hours.len() {
            return Err("Refresh hours must not repeat.".into());
        }
        if let Some(origin) = &self.tailscale_origin {
            crate::tailscale::validate_origin(origin)?;
        }
        if let Some(login) = &self.tailscale_user_login {
            if login.is_empty() || login.len() > 254 || login.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
                return Err("Invalid Tailscale account login.".into());
            }
        }
        for path in self.agent_cli_paths.all().into_iter().chain(self.podcast_tools.all()).flatten() {
            validate_cli_path(path)?;
        }
        self.voice_input.validate()?;
        Ok(())
    }

    pub fn apply(&self, change: SettingsChange) -> Self {
        let mut next = self.clone();
        if let Some(port) = change.port {
            next.port = port;
        }
        if let Some(only_self) = change.tailscale_only_self {
            next.tailscale_only_self = only_self;
        }
        if let Some(enabled) = change.refresh_enabled {
            next.refresh_enabled = enabled;
        }
        if let Some(mut hours) = change.refresh_hours {
            hours.sort_unstable();
            next.refresh_hours = hours;
        }
        if let Some(keep_running) = change.keep_running {
            next.keep_running = keep_running;
        }
        if let Some(paths) = change.agent_cli_paths {
            next.agent_cli_paths = paths.cleaned();
        }
        if let Some(tools) = change.podcast_tools { next.podcast_tools = tools.cleaned(); }
        if let Some(voice) = change.voice_input {
            next.voice_input = voice.cleaned();
        }
        next
    }

    /// A newly chosen program must exist. A saved one may disappear later, which detection reports.
    pub fn check_new_cli_paths(&self, previous: &Self) -> Result<(), String> {
        for (next, before) in self.agent_cli_paths.all().into_iter().chain(self.podcast_tools.all()).zip(previous.agent_cli_paths.all().into_iter().chain(previous.podcast_tools.all())) {
            if let Some(path) = next.as_ref().filter(|_| next != before) {
                if !Path::new(path).is_file() {
                    return Err("There is no program at that path.".into());
                }
            }
        }
        Ok(())
    }

    pub fn restart_required(&self, other: &Self) -> bool {
        self.port != other.port
            || self.tailscale_origin != other.tailscale_origin
            || self.tailscale_only_self != other.tailscale_only_self
            || self.tailscale_user_login != other.tailscale_user_login
            || self.refresh_enabled != other.refresh_enabled
            || self.refresh_hours != other.refresh_hours
            || self.agent_cli_paths != other.agent_cli_paths
            || self.podcast_tools != other.podcast_tools
    }
}

pub fn private_directory(path: &Path) -> std::io::Result<()> {
    fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn real_settings() -> Settings {
        Settings { port: 4317, refresh_enabled: true, ..Settings::default() }
    }

    #[test]
    fn testing_settings_can_only_turn_scheduled_collection_off() {
        let on = real_settings();
        assert!(!Overrides::from_values(None, true).effective(&on).refresh_enabled);
        assert!(Overrides::from_values(None, false).effective(&on).refresh_enabled);
        let off = Settings { refresh_enabled: false, ..on.clone() };
        assert!(!Overrides::default().effective(&off).refresh_enabled, "nothing here can turn it on");
        assert_eq!(Overrides::from_values(Some("4331"), false).effective(&on).port, 4331);
        assert_eq!(Overrides::from_values(Some("not a port"), false).effective(&on).port, 4317);
    }

    #[test]
    fn a_settings_change_in_a_test_launch_does_not_save_the_overrides() {
        let directory = std::env::temp_dir().join(format!("fn-internet-overrides-{}", std::process::id()));
        let path = directory.join("desktop-settings.json");
        let saved = real_settings();
        saved.save(&path).unwrap();
        let overrides = Overrides::from_values(Some("4331"), true);

        let next = overrides.apply(&saved, SettingsChange { keep_running: Some(false), ..SettingsChange::default() }).unwrap();
        next.save(&path).unwrap();

        // The next normal launch is what the person had, with only what they changed.
        let later = Settings::load(&path);
        assert!(later.refresh_enabled, "a test launch must not turn off the real app's schedule");
        assert_eq!(later.port, 4317, "a test launch must not move the real app's port");
        assert!(!later.keep_running);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_test_launch_refuses_what_it_could_not_do() {
        let saved = real_settings();
        let no_refresh = Overrides::from_values(None, true);
        let refused = no_refresh.apply(&saved, SettingsChange { refresh_enabled: Some(true), ..SettingsChange::default() }).unwrap_err();
        assert!(refused.contains("FN_INTERNET_NO_REFRESH"), "{refused}");
        // Turning it off is a real choice, and is still saved.
        assert!(!no_refresh.apply(&saved, SettingsChange { refresh_enabled: Some(false), ..SettingsChange::default() }).unwrap().refresh_enabled);

        let port = Overrides::from_values(Some("4331"), false);
        let refused = port.apply(&saved, SettingsChange { port: Some(4400), ..SettingsChange::default() }).unwrap_err();
        assert!(refused.contains("FN_INTERNET_PORT"), "{refused}");
        // Sending back the port it's already on saves nothing.
        assert_eq!(port.apply(&saved, SettingsChange { port: Some(4331), ..SettingsChange::default() }).unwrap().port, 4317);

        // With no overrides, everything works as it always has.
        let normal = Overrides::default();
        assert!(normal.apply(&Settings { refresh_enabled: false, ..saved.clone() }, SettingsChange { refresh_enabled: Some(true), ..SettingsChange::default() }).unwrap().refresh_enabled);
        assert_eq!(normal.apply(&saved, SettingsChange { port: Some(4400), ..SettingsChange::default() }).unwrap().port, 4400);
    }

    #[test]
    fn saved_settings_round_trip_privately() {
        let directory = std::env::temp_dir().join(format!("li-settings-{}", std::process::id()));
        let path = directory.join("nested").join("settings.json");
        let settings = Settings { port: 5000, keep_running: false, ..Settings::default() };
        settings.save(&path).unwrap();
        assert_eq!(Settings::load(&path), settings);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn invalid_or_damaged_files_fall_back_to_defaults() {
        let directory = std::env::temp_dir().join(format!("li-settings-bad-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join("settings.json");
        for body in ["not json", r#"{"port":80}"#, r#"{"refreshHours":[25]}"#, r#"{"tailscaleOrigin":"https://evil.example"}"#] {
            fs::write(&path, body).unwrap();
            assert_eq!(Settings::load(&path), Settings::default(), "{body}");
        }
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn agent_cli_paths_are_exact_and_blank_means_automatic() {
        let base = Settings::default();
        let chosen = |claude: &str| base.apply(SettingsChange { agent_cli_paths: Some(AgentCliPaths { claude: Some(claude.into()), codex: None, grok: None }), ..Default::default() });
        assert_eq!(chosen("   ").agent_cli_paths.claude, None);
        assert!(chosen("claude").validate().is_err(), "relative");
        assert!(chosen("./claude").validate().is_err(), "relative");
        assert!(chosen("/usr/bin/claude\nrm").validate().is_err(), "control characters");
        assert!(base.restart_required(&chosen("/usr/bin/claude")));

        let directory = std::env::temp_dir().join(format!("li-settings-cli-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let real = directory.join("claude");
        fs::write(&real, "").unwrap();
        let real = real.to_string_lossy().into_owned();
        let saved = chosen(&real);
        assert!(saved.validate().is_ok());
        assert!(saved.check_new_cli_paths(&base).is_ok());
        let missing = chosen(&directory.join("not-here").to_string_lossy());
        assert!(missing.check_new_cli_paths(&base).is_err());
        assert!(missing.check_new_cli_paths(&missing).is_ok(), "an unchanged path that later disappeared can still be saved past");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn podcast_tools_are_host_choices_and_new_files_must_exist() {
        let base = Settings::default();
        let chosen = |model: &str| base.apply(SettingsChange { podcast_tools: Some(PodcastTools { model: Some(model.into()), ..Default::default() }), ..Default::default() });
        assert_eq!(chosen("  ").podcast_tools.model, None);
        assert!(chosen("model.bin").validate().is_err());
        let directory = std::env::temp_dir().join(format!("fn-podcast-settings-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let model = directory.join("model with spaces.bin");
        fs::write(&model, "synthetic").unwrap();
        let saved = chosen(&model.to_string_lossy());
        let probe = base.apply(SettingsChange { podcast_tools: Some(PodcastTools { ffprobe: Some(model.to_string_lossy().into_owned()), ..Default::default() }), ..Default::default() });
        assert!(probe.validate().is_ok());
        assert!(probe.check_new_cli_paths(&base).is_ok());
        assert!(base.restart_required(&probe));
        assert!(saved.validate().is_ok());
        assert!(saved.check_new_cli_paths(&base).is_ok());
        assert!(base.restart_required(&saved));
        fs::remove_dir_all(directory).unwrap();
        assert!(probe.check_new_cli_paths(&base).is_err());
        assert!(saved.check_new_cli_paths(&base).is_err());
        assert!(saved.check_new_cli_paths(&saved).is_ok());
    }

    #[test]
    fn only_server_options_require_a_restart() {
        let base = Settings::default();
        assert!(!base.restart_required(&base.apply(SettingsChange { keep_running: Some(false), ..Default::default() })));
        assert!(base.restart_required(&base.apply(SettingsChange { refresh_enabled: Some(!base.refresh_enabled), ..Default::default() })));
        assert!(base.restart_required(&base.apply(SettingsChange { port: Some(5000), ..Default::default() })));
    }

    #[test]
    fn concurrent_saves_use_unique_temp_files_without_clobbering() {
        let directory = std::env::temp_dir().join(format!("fn-settings-concurrent-{}", std::process::id()));
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(8));
        let mut handles = Vec::new();
        for index in 0..8u16 {
            let barrier = barrier.clone();
            // On Unix, hammer the exact same target path; on Windows, use distinct targets in the
            // same directory to avoid MoveFileExW sharing-violation flakiness while still proving
            // temp filenames never collide.
            let target = if cfg!(windows) {
                directory.join(format!("desktop-settings-{index}.json"))
            } else {
                directory.join("desktop-settings.json")
            };
            handles.push(std::thread::spawn(move || {
                let settings = Settings { port: 4400 + index, ..Settings::default() };
                barrier.wait();
                for _ in 0..10 {
                    settings.save(&target).unwrap();
                }
            }));
        }
        for handle in handles {
            handle.join().unwrap();
        }
        if cfg!(windows) {
            for index in 0..8u16 {
                let loaded = Settings::load(&directory.join(format!("desktop-settings-{index}.json")));
                assert_eq!(loaded.port, 4400 + index);
            }
        } else {
            let loaded = Settings::load(&directory.join("desktop-settings.json"));
            assert!((4400..4408).contains(&loaded.port));
        }
        let leftover: Vec<_> = fs::read_dir(&directory)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftover.is_empty(), "leftover temp files: {leftover:?}");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn voice_input_is_saved_without_restarting_the_server() {
        let before = real_settings();
        let change = SettingsChange { voice_input: Some(crate::voice::VoiceInputSettings { model: Some(" ggml-small.bin ".into()), language: Some("en".into()) }), ..SettingsChange::default() };
        let after = before.apply(change);
        assert_eq!(after.voice_input.model.as_deref(), Some("ggml-small.bin"));
        assert!(after.validate().is_ok());
        assert!(!before.restart_required(&after), "the server never uses it");
        let path_like = Settings { voice_input: crate::voice::VoiceInputSettings { model: Some("../ggml-base.bin".into()), language: None }, ..real_settings() };
        assert!(path_like.validate().is_err(), "a model is a name in the models folder, never a path");
        // A settings file from before voice input still loads, with nothing chosen.
        let old: Settings = serde_json::from_str(r#"{"port":4317,"refreshHours":[7]}"#).unwrap();
        assert_eq!(old.voice_input, crate::voice::VoiceInputSettings::default());
    }
}
