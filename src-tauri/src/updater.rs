//! Signed in-app updates via GitHub Releases (`latest.json`).
//! Updates are cryptographically verified with the embedded Ed25519 public key before anything
//! touches disk, and only install when the person explicitly clicks Install and restart.
use crate::AppState;
use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

const MAX_NOTES_BYTES: usize = 4000;

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateState {
    pub status: String,
    pub current_version: String,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub error: Option<String>,
}

impl UpdateState {
    pub fn idle(current_version: impl Into<String>) -> Self {
        Self::with_status("idle", current_version)
    }

    fn with_status(status: &str, current_version: impl Into<String>) -> Self {
        Self {
            status: status.into(),
            current_version: current_version.into(),
            version: None,
            notes: None,
            downloaded: 0,
            total: None,
            error: None,
        }
    }

    fn error(current_version: impl Into<String>, message: String) -> Self {
        Self { status: "error".into(), error: Some(message), ..Self::idle(current_version) }
    }
}

struct UpdateTarget {
    app: AppHandle,
    current_version: String,
    version: String,
    notes: Option<String>,
}

impl UpdateTarget {
    fn state(&self, status: &str, downloaded: u64, total: Option<u64>, error: Option<String>) -> UpdateState {
        UpdateState {
            status: status.into(),
            current_version: self.current_version.clone(),
            version: Some(self.version.clone()),
            notes: self.notes.clone(),
            downloaded,
            total,
            error,
        }
    }

    fn emit(&self, status: &str, downloaded: u64, total: Option<u64>, error: Option<String>) -> UpdateState {
        self.app.state::<AppState>().updater.set(&self.app, self.state(status, downloaded, total, error))
    }
}

pub struct UpdaterState {
    status: Mutex<UpdateState>,
    pending: tauri::async_runtime::Mutex<Option<Update>>,
}

impl UpdaterState {
    pub fn new(current_version: impl Into<String>) -> Self {
        Self {
            status: Mutex::new(UpdateState::idle(current_version)),
            pending: tauri::async_runtime::Mutex::new(None),
        }
    }

    pub fn snapshot(&self) -> UpdateState {
        self.status.lock().unwrap().clone()
    }

    fn set(&self, app: &AppHandle, next: UpdateState) -> UpdateState {
        *self.status.lock().unwrap() = next.clone();
        let _ = app.emit_to(tauri::EventTarget::webview("main"), "update-status", &next);
        next
    }
}

fn clean_notes(notes: Option<&str>) -> Option<String> {
    let trimmed = notes?.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.len() <= MAX_NOTES_BYTES {
        return Some(trimmed.to_string());
    }
    let mut end = MAX_NOTES_BYTES;
    while end > 0 && !trimmed.is_char_boundary(end) {
        end -= 1;
    }
    Some(format!("{}…", trimmed[..end].trim_end()))
}

fn friendly_error(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("404") || lower.contains("not found") || lower.contains("valid release json") {
        return "No published update was found yet.".into();
    }
    if lower.contains("signature") || lower.contains("minisign") || lower.contains("verify") {
        return "The update signature could not be verified, so nothing was installed.".into();
    }
    if lower.contains("dns") || lower.contains("connect") || lower.contains("timed out") || lower.contains("network") {
        return "Could not reach GitHub Releases to check for updates.".into();
    }
    "Could not check for updates right now. Try again in a moment.".into()
}

pub async fn check(app: &AppHandle, silent: bool) -> UpdateState {
    let state = app.state::<AppState>();
    let current = state.updater.snapshot();
    if current.status == "downloading" || current.status == "installing" {
        return current;
    }
    let current_version = app.package_info().version.to_string();
    if !silent {
        state.updater.set(app, UpdateState::with_status("checking", current_version.clone()));
    }
    let fail_check = |prefix: &str, raw: &str| {
        eprintln!("{prefix}: {raw}");
        if silent {
            state.updater.snapshot()
        } else {
            state.updater.set(app, UpdateState::error(current_version.clone(), friendly_error(raw)))
        }
    };

    let updater = match app.updater() {
        Ok(u) => u,
        Err(error) => return fail_check("Updater initialization failed", &error.to_string()),
    };

    match updater.check().await {
        Ok(Some(update)) => {
            let version = update.version.clone();
            let notes = clean_notes(update.body.as_deref());
            *state.updater.pending.lock().await = Some(update);
            state.updater.set(
                app,
                UpdateState {
                    status: "available".into(),
                    version: Some(version),
                    notes,
                    ..UpdateState::idle(current_version)
                },
            )
        }
        Ok(None) => {
            *state.updater.pending.lock().await = None;
            if silent {
                state.updater.snapshot()
            } else {
                state.updater.set(app, UpdateState::with_status("up_to_date", current_version))
            }
        }
        Err(error) => fail_check("Update check failed", &error.to_string()),
    }
}

pub async fn install(app: &AppHandle) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err("Development builds cannot install updates in place. Install a release build instead.".into());
    }
    let state = app.state::<AppState>();
    let update = state.updater.pending.lock().await.take()
        .ok_or_else(|| "No update is ready to install. Check for updates first.".to_string())?;
    let target = Arc::new(UpdateTarget {
        app: app.clone(),
        current_version: app.package_info().version.to_string(),
        version: update.version.clone(),
        notes: clean_notes(update.body.as_deref()),
    });
    target.emit("downloading", 0, None, None);

    let downloaded = Arc::new(AtomicU64::new(0));
    let downloaded_cb = downloaded.clone();
    let chunk_target = target.clone();
    let done_target = target.clone();

    let bytes = match update
        .download(
            move |chunk_len, content_length| {
                let total_so_far = downloaded_cb.fetch_add(chunk_len as u64, Ordering::Relaxed) + chunk_len as u64;
                chunk_target.emit("downloading", total_so_far, content_length, None);
            },
            move || {
                let total_so_far = downloaded.load(Ordering::Relaxed);
                done_target.emit("installing", total_so_far, Some(total_so_far), None);
            },
        )
        .await
    {
        Ok(bytes) => bytes,
        Err(error) => {
            let message = friendly_error(&error.to_string());
            target.emit("error", 0, None, Some(message.clone()));
            return Err(message);
        }
    };

    // Stop the local SQLite sidecar BEFORE installing so Windows never hits locked binary files and macOS never mixes versions.
    state.server.stop();
    if let Err(error) = update.install(bytes) {
        let settings = state.current();
        state.server.start(&settings);
        let message = friendly_error(&error.to_string());
        target.emit("error", 0, None, Some(message.clone()));
        return Err(message);
    }

    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updater_config_pins_https_github_release_endpoint_and_pubkey() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater = &config["plugins"]["updater"];
        let pubkey = updater["pubkey"].as_str().unwrap_or("");
        assert!(pubkey.len() > 40, "updater pubkey must be configured");
        let endpoints: Vec<&str> = updater["endpoints"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(
            endpoints,
            vec!["https://github.com/chrisvanbuskirk/fn-internet/releases/latest/download/latest.json"]
        );
        // Keep createUpdaterArtifacts off in the checked-in config so local builds never need the release private key.
        assert!(config["bundle"].get("createUpdaterArtifacts").is_none() || config["bundle"]["createUpdaterArtifacts"] == false);
    }

    #[test]
    fn release_notes_are_trimmed_and_bounded() {
        assert_eq!(clean_notes(None), None);
        assert_eq!(clean_notes(Some("   \n ")), None);
        assert_eq!(clean_notes(Some("  Fixed a bug.  ")), Some("Fixed a bug.".into()));
        let huge = "a".repeat(MAX_NOTES_BYTES + 200);
        let bounded = clean_notes(Some(&huge)).unwrap();
        assert!(bounded.ends_with('…'));
        assert!(bounded.len() <= MAX_NOTES_BYTES + 4);
    }

    #[test]
    fn updater_errors_stay_plain_and_readable() {
        assert_eq!(friendly_error("HTTP 404 Not Found"), "No published update was found yet.");
        assert_eq!(friendly_error("minisign signature failed"), "The update signature could not be verified, so nothing was installed.");
        assert_eq!(friendly_error("connection timed out"), "Could not reach GitHub Releases to check for updates.");
    }
}
