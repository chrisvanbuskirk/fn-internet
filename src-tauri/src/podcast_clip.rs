//! The main webview names a recording and two times. Only the native Save dialog supplies a path.
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::Path;
use std::time::Duration;

const MAX_BYTES: usize = 64 * 1024 * 1024;
static EXPORTING: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ClipRequest {
    #[serde(skip_serializing)]
    id: String,
    revision: String,
    start: f64,
    end: f64,
}

fn endpoint(port: u16, id: &str) -> Result<String, String> {
    if id.is_empty()
        || id.len() > 200
        || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err("Invalid podcast episode.".into());
    }
    Ok(format!(
        "http://127.0.0.1:{port}/api/v1/podcasts/episodes/{id}/clip"
    ))
}

fn extension(mime: &str) -> Option<&'static str> {
    match mime {
        "audio/mpeg" => Some("mp3"),
        "audio/mp4" => Some("m4a"),
        "audio/aac" => Some("aac"),
        "audio/x-caf" => Some("caf"),
        "audio/ogg" => Some("ogg"),
        "audio/wav" => Some("wav"),
        _ => None,
    }
}

fn save(path: &Path, ext: &str, bytes: &[u8]) -> Result<(), String> {
    if !path
        .extension()
        .and_then(|v| v.to_str())
        .is_some_and(|v| v.eq_ignore_ascii_case(ext))
    {
        return Err(format!("Choose a filename ending in .{ext}."));
    }
    let folder = path.parent().ok_or("Choose a folder for the clip.")?;
    let mut partial = tempfile::NamedTempFile::new_in(folder)
        .map_err(|_| "Could not create the clip in that folder.")?;
    partial
        .write_all(bytes)
        .and_then(|()| partial.as_file().sync_all())
        .map_err(|_| "Could not write the complete clip.")?;
    partial
        .persist(path)
        .map_err(|_| "Could not save the clip to the chosen file.")?;
    Ok(())
}

pub async fn export(
    window: tauri::WebviewWindow,
    port: u16,
    token: String,
    request: ClipRequest,
) -> Result<bool, String> {
    let _export = EXPORTING
        .try_lock()
        .map_err(|_| "Finish the current clip export first.")?;
    let url = endpoint(port, &request.id)?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(55))
        .build()
        .map_err(|_| "Could not open the local server.")?;
    let mut response = client
        .post(url)
        .header("X-Fn-Internet", "1")
        .header("X-Fn-Internet-Agent", token)
        .header("Content-Type", "application/json")
        .body(serde_json::to_vec(&request).map_err(|_| "Invalid clip range.")?)
        .send()
        .await
        .map_err(|_| "Could not reach the local server to export the clip.")?;
    if !response.status().is_success() {
        let fallback = "The local server could not export this clip.";
        if response.content_length().is_some_and(|n| n <= 4096) {
            if let Ok(body) = response.bytes().await {
                if let Ok(value) = serde_json::from_slice::<serde_json::Value>(&body) {
                    return Err(value["error"].as_str().unwrap_or(fallback).to_owned());
                }
            }
        }
        return Err(fallback.into());
    }
    let ext = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .and_then(extension)
        .ok_or("Unknown clip format.")?;
    let size = response
        .content_length()
        .filter(|n| (1..=MAX_BYTES as u64).contains(n))
        .ok_or("Invalid clip size.")? as usize;
    let mut bytes = Vec::with_capacity(size);
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "The clip transfer was interrupted.")?
    {
        if chunk.len() > size - bytes.len() {
            return Err("Invalid clip size.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.len() != size {
        return Err("The clip transfer was interrupted.".into());
    }
    let start = request.start as u64;
    let dialog = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("Export audio clip")
        .set_file_name(format!(
            "Podcast clip - {}m{:02}s.{ext}",
            start / 60,
            start % 60
        ))
        .add_filter("Audio clip", &[ext]);
    let Some(file) = dialog.save_file().await else {
        return Ok(false);
    };
    tauri::async_runtime::spawn_blocking(move || save(file.path(), ext, &bytes))
        .await
        .map_err(|_| "Could not save the clip.")??;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clip_requests_name_only_an_episode_and_times() {
        assert!(endpoint(5432, "../notes").is_err());
        assert_eq!(
            endpoint(5432, "test-123").unwrap(),
            "http://127.0.0.1:5432/api/v1/podcasts/episodes/test-123/clip"
        );
        assert!(extension("text/html").is_none());
        let request = serde_json::json!({"id":"test", "start":0, "end":1, "revision":"abc"});
        assert!(serde_json::from_value::<ClipRequest>(request.clone()).is_ok());
        let mut extra = request;
        extra["path"] = "/unexpected".into();
        assert!(serde_json::from_value::<ClipRequest>(extra).is_err());
    }
    #[test]
    fn a_clip_replaces_only_the_file_selected_for_its_format() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("excerpt.mp3");
        std::fs::write(&path, b"original").unwrap();
        assert!(save(&path, "m4a", b"wrong").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"original");
        save(&path, "mp3", b"new audio").unwrap();
        assert_eq!(std::fs::read(path).unwrap(), b"new audio");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
