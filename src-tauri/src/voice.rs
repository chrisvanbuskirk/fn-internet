//! Voice input: the mic beside a chat's message box.
//!
//! The shell records the microphone itself and turns speech into text with whisper.cpp, on this computer. The window
//! only starts, stops or cancels a recording and gets back the words, which it puts in the message box for the person
//! to read and send. Audio never reaches the window, the server, a model or the network. The models are the whisper.cpp
//! files Settings downloads for podcast transcripts, in the same folder (`modelsFolder` in
//! `src/core/podcast-transcripts.ts`), chosen here by file name only.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, EventTarget};

const EVENT_NAME: &str = "voice-input-event";
const APP_WEBVIEW: &str = "main";
/// Whisper hears 16 kHz mono.
pub const RATE: u32 = 16_000;
/// The longest a recording may run. It stops by itself at this length and is still transcribed.
pub const MAX_SECONDS: u32 = 120;
/// A model smaller than this is whisper.cpp's test file, as the server's own check says.
const SMALLEST_MODEL: u64 = 10 * 1024 * 1024;
/// How long a model stays loaded after its last use. A large one holds several hundred MB.
const KEEP_LOADED: Duration = Duration::from_secs(10 * 60);
/// What a recording too quiet to hold speech is, at its loudest 20 ms.
const QUIET: f32 = 0.004;
/// How often the window hears how loud the microphone is.
const LEVEL_EVERY_MS: u64 = 50;

/// Below this the microphone gave nothing at all, which is a switched-off or blocked microphone, not a quiet room.
const SILENT: f32 = 0.000_05;

/// The models Settings offers, best first for a computer that has a GPU for them. A CPU takes the smaller ones first.
const PREFERRED_GPU: [&str; 3] = ["ggml-large-v3-turbo-q5_0.bin", "ggml-small.bin", "ggml-base.bin"];
const PREFERRED_CPU: [&str; 3] = ["ggml-base.bin", "ggml-small.bin", "ggml-large-v3-turbo-q5_0.bin"];

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VoiceInputSettings {
    /// A model's file name in the models folder. None uses the best one there.
    pub model: Option<String>,
    /// A Whisper language code. None lets Whisper tell from the speech.
    pub language: Option<String>,
}

impl VoiceInputSettings {
    pub fn validate(&self) -> Result<(), String> {
        if let Some(model) = &self.model {
            if !valid_model_name(model) {
                return Err("Choose a Whisper model from the list.".into());
            }
        }
        if let Some(language) = &self.language {
            if !valid_language(language) {
                return Err("Choose a language from the list.".into());
            }
        }
        Ok(())
    }

    pub fn cleaned(self) -> Self {
        let clean = |value: Option<String>| value.map(|text| text.trim().to_string()).filter(|text| !text.is_empty());
        Self { model: clean(self.model), language: clean(self.language) }
    }
}

/// A model file's name, as whisper.cpp names them. Never a path, so the window can only pick from the folder.
pub fn valid_model_name(name: &str) -> bool {
    let Some(middle) = name.strip_prefix("ggml-").and_then(|rest| rest.strip_suffix(".bin")) else { return false };
    !middle.is_empty()
        && name.len() <= 128
        && !middle.starts_with('.')
        && !middle.contains("..")
        && middle.chars().all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
}

/// A language code of two or three lowercase letters. Whisper decides which it knows when it runs.
pub fn valid_language(code: &str) -> bool {
    (2..=3).contains(&code.len()) && code.chars().all(|ch| ch.is_ascii_lowercase())
}

/// Where the server keeps the models Settings downloads. The same rules as `modelsFolder` in the server.
pub fn models_folder() -> PathBuf {
    if let Some(chosen) = std::env::var_os("FN_INTERNET_MODELS_DIR").map(PathBuf::from).filter(|path| path.is_absolute()) {
        return chosen;
    }
    let home = home_folder();
    if cfg!(target_os = "macos") {
        return home.join("Library").join("Application Support").join("fn internet Models");
    }
    if cfg!(windows) {
        let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).filter(|path| !path.as_os_str().is_empty()).unwrap_or_else(|| home.join("AppData").join("Local"));
        return local.join("fn internet Models");
    }
    let data = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).filter(|path| path.is_absolute()).unwrap_or_else(|| home.join(".local").join("share"));
    data.join("fn-internet-models")
}

fn home_folder() -> PathBuf {
    let variable = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(variable).map(PathBuf::from).unwrap_or_default()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceModel {
    pub name: String,
    pub bytes: u64,
}

/// The models in the folder, by name.
pub fn installed_models(folder: &Path) -> Vec<VoiceModel> {
    let Ok(entries) = std::fs::read_dir(folder) else { return Vec::new() };
    let mut models: Vec<VoiceModel> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let meta = entry.metadata().ok()?;
            (valid_model_name(&name) && meta.is_file() && meta.len() >= SMALLEST_MODEL).then_some(VoiceModel { name, bytes: meta.len() })
        })
        .collect();
    models.sort_by(|a, b| a.name.cmp(&b.name));
    models
}

/// Whether whisper.cpp runs on this computer's GPU in this build.
pub const GPU: bool = cfg!(all(target_os = "macos", target_arch = "aarch64"));

/// The model a recording uses: the chosen one while it's there, otherwise the best one installed.
pub fn model_to_use(chosen: Option<&str>, models: &[VoiceModel], gpu: bool) -> Option<String> {
    if let Some(name) = chosen {
        return models.iter().any(|model| model.name == name).then(|| name.to_string());
    }
    let order = if gpu { PREFERRED_GPU } else { PREFERRED_CPU };
    order
        .iter()
        .find(|name| models.iter().any(|model| model.name == **name))
        .map(|name| name.to_string())
        .or_else(|| models.first().map(|model| model.name.clone()))
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStatus {
    /// Whether a recording can start: a model is there, and this computer's processor can run Whisper.
    pub available: bool,
    /// False on a processor older than the instructions Whisper was built for, where it would crash the app.
    pub processor: bool,
    pub models_folder: String,
    pub models: Vec<VoiceModel>,
    /// What the person chose in Settings, whether or not it's still there.
    pub chosen: Option<String>,
    /// The model a recording would use now.
    pub model: Option<String>,
    pub language: Option<String>,
    /// granted, denied, restricted, undetermined, or unknown where the system doesn't say.
    pub microphone: &'static str,
    pub gpu: bool,
}

/// Whisper is built for a fixed set of instructions rather than the build machine's (`GGML_NATIVE` is off in
/// `.cargo/config.toml`), which on x86 means AVX2, FMA, F16C, and BMI2, from about 2013 on. An older processor would stop
/// the whole app at the first one, so it gets no voice input. Every Mac with Apple silicon has what it needs.
pub fn processor_ok() -> bool {
    #[cfg(target_arch = "x86_64")]
    {
        std::arch::is_x86_feature_detected!("avx")
            && std::arch::is_x86_feature_detected!("avx2")
            && std::arch::is_x86_feature_detected!("fma")
            && std::arch::is_x86_feature_detected!("f16c")
            && std::arch::is_x86_feature_detected!("bmi2")
            && std::arch::is_x86_feature_detected!("sse4.2")
    }
    #[cfg(not(target_arch = "x86_64"))]
    {
        true
    }
}

pub fn status(settings: &VoiceInputSettings) -> VoiceStatus {
    let folder = models_folder();
    let models = installed_models(&folder);
    let model = model_to_use(settings.model.as_deref(), &models, GPU);
    VoiceStatus {
        available: model.is_some() && processor_ok(),
        processor: processor_ok(),
        models_folder: folder.display().to_string(),
        models,
        chosen: settings.model.clone(),
        model,
        language: settings.language.clone(),
        microphone: permission::state(),
        gpu: GPU,
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The audio, from what the microphone gave to what Whisper hears.

/// Mono at 16 kHz, through a low-pass filter when the microphone is faster, read off a line between samples.
pub fn to_whisper_rate(samples: &[f32], rate: u32) -> Vec<f32> {
    if rate == RATE || samples.is_empty() || rate == 0 {
        return samples.to_vec();
    }
    let ratio = rate as f64 / RATE as f64;
    // A low-pass filter first, so what's above 8 kHz goes rather than folding back as a lower whine or hiss.
    // Whisper only listens up to 8 kHz, and speech is almost all below 4 kHz. A slower rate than 16 kHz has nothing to lose.
    let filter = (rate > RATE).then(|| low_pass(7_000.0 / rate as f64, (12.0 * ratio).ceil() as usize));
    let last = samples.len() - 1;
    let value = |index: usize| match &filter {
        // Only the samples the slower rate lands on are filtered: a third of them, from 48 kHz.
        Some(taps) => {
            let half = taps.len() / 2;
            (index.saturating_sub(half)..=(index + half).min(last)).map(|at| samples[at] * taps[at + half - index]).sum::<f32>()
        }
        None => samples[index],
    };
    let count = ((samples.len() as f64) / ratio).floor() as usize;
    (0..count)
        .map(|index| {
            let at = index as f64 * ratio;
            let low = (at.floor() as usize).min(last);
            let part = (at - low as f64) as f32;
            if part == 0.0 || low == last { value(low) } else { value(low) * (1.0 - part) + value(low + 1) * part }
        })
        .collect()
}

/// A windowed-sinc filter's taps (Blackman window), keeping what's below `cutoff`, in cycles per sample, at its own level.
fn low_pass(cutoff: f64, half: usize) -> Vec<f32> {
    let width = 2 * half + 1;
    let taps: Vec<f64> = (0..width)
        .map(|index| {
            let offset = index as f64 - half as f64;
            let sinc = if offset == 0.0 { 2.0 * cutoff } else { (2.0 * std::f64::consts::PI * cutoff * offset).sin() / (std::f64::consts::PI * offset) };
            let turn = 2.0 * std::f64::consts::PI * index as f64 / (width - 1) as f64;
            sinc * (0.42 - 0.5 * turn.cos() + 0.08 * (2.0 * turn).cos())
        })
        .collect();
    let total: f64 = taps.iter().sum();
    taps.into_iter().map(|tap| (tap / total) as f32).collect()
}

#[derive(Debug, PartialEq)]
pub enum Heard {
    /// The part with speech in it, with a little room either side, ready for Whisper.
    Speech(Vec<f32>),
    /// Sound, but nothing as loud as speech.
    Quiet,
    /// No sound at all: a muted or blocked microphone.
    Silent,
}

/// Keeps the speech and a quarter second either side, so Whisper isn't left with silence to make words out of.
pub fn find_speech(audio: &[f32]) -> Heard {
    const FRAME: usize = (RATE / 50) as usize; // 20 ms
    const ROOM: usize = (RATE / 4) as usize; // 250 ms
    if audio.iter().all(|value| value.abs() < SILENT) {
        return Heard::Silent;
    }
    let mean = audio.iter().sum::<f32>() / audio.len() as f32;
    let levels: Vec<f32> = audio
        .chunks(FRAME)
        .map(|frame| (frame.iter().map(|value| (value - mean) * (value - mean)).sum::<f32>() / frame.len() as f32).sqrt())
        .collect();
    let loudest = levels.iter().cloned().fold(0.0f32, f32::max);
    if loudest < QUIET {
        return Heard::Quiet;
    }
    let mut sorted = levels.clone();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let floor = sorted[sorted.len() / 10];
    let threshold = (floor * 3.0).max(loudest * 0.08).max(QUIET * 0.5);
    let loud: Vec<usize> = levels.iter().enumerate().filter(|(_, level)| **level >= threshold).map(|(index, _)| index).collect();
    // A click or a bump is a frame or two. Speech is longer.
    if loud.len() < 5 {
        return Heard::Quiet;
    }
    let start = (loud[0] * FRAME).saturating_sub(ROOM);
    let end = ((loud[loud.len() - 1] + 1) * FRAME + ROOM).min(audio.len());
    let mut speech: Vec<f32> = audio[start..end].iter().map(|value| value - mean).collect();
    // whisper.cpp wants at least a second.
    let shortest = RATE as usize + RATE as usize / 10;
    if speech.len() < shortest {
        speech.resize(shortest, 0.0);
    }
    Heard::Speech(speech)
}

/// Whisper's own words for what isn't speech, such as [BLANK_AUDIO] or (music), come out. So do the extra spaces.
pub fn clean_text(segments: &[String]) -> String {
    let mut words = Vec::new();
    for segment in segments {
        let text = segment.trim();
        let enclosed = (text.starts_with('[') && text.ends_with(']')) || (text.starts_with('(') && text.ends_with(')')) || (text.starts_with('*') && text.ends_with('*') && text.len() > 1);
        if text.is_empty() || enclosed {
            continue;
        }
        words.push(text.split_whitespace().collect::<Vec<_>>().join(" "));
    }
    words.join(" ")
}

pub fn threads() -> i32 {
    thread::available_parallelism().map(|count| count.get()).unwrap_or(4).clamp(1, 8) as i32
}

// ---------------------------------------------------------------------------------------------------------------------
// Recording and transcribing.

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VoiceEvent {
    id: u64,
    kind: &'static str,
    /// For `level`: the loudest sound since the last one, 0 to 1.
    #[serde(skip_serializing_if = "Option::is_none")]
    level: Option<f32>,
}

fn emit(app: &AppHandle, id: u64, kind: &'static str, level: Option<f32>) {
    let _ = app.emit_to(EventTarget::webview(APP_WEBVIEW), EVENT_NAME, VoiceEvent { id, kind, level });
}

struct Captured {
    samples: Vec<f32>,
    rate: u32,
}

struct Recording {
    id: u64,
    stop: mpsc::Sender<()>,
    done: thread::JoinHandle<Result<Captured, String>>,
}

struct Loaded {
    path: PathBuf,
    context: Arc<whisper_rs::WhisperContext>,
    used: Instant,
}

#[derive(Default)]
struct Voice {
    recording: Option<Recording>,
}

static VOICE: Mutex<Voice> = Mutex::new(Voice { recording: None });
/// Held while a model loads, so a transcription waits for the load already under way rather than starting a second.
static MODEL: Mutex<Option<Loaded>> = Mutex::new(None);

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStart {
    pub id: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceText {
    pub text: String,
    /// What there was to hear: speech, quiet, or silent.
    pub heard: &'static str,
    /// How long the recording ran, and how long it took to turn into text.
    pub seconds: f32,
    pub transcribe_ms: u64,
}

/// Starts recording, once the system lets it. The model loads while the person speaks.
pub fn start(app: &AppHandle, settings: &VoiceInputSettings, request: VoiceStart) -> Result<(), String> {
    if !processor_ok() {
        return Err(TOO_OLD.into());
    }
    let folder = models_folder();
    let models = installed_models(&folder);
    let Some(model) = model_to_use(settings.model.as_deref(), &models, GPU) else {
        return Err(if settings.model.is_some() { "The Whisper model chosen for voice input is missing. Choose another in Settings." } else { "Download a Whisper model in Settings to use voice input." }.into());
    };
    permission::ask()?;
    cancel_all();
    let (stop, stopped) = mpsc::channel();
    let id = request.id;
    let events = app.clone();
    let (opened, ready) = mpsc::channel();
    let done = thread::Builder::new()
        .name("voice-input".into())
        .spawn(move || record(&events, id, stopped, opened))
        .map_err(|_| "Could not start recording.".to_string())?;
    match ready.recv_timeout(Duration::from_secs(10)) {
        Ok(Ok(())) => {}
        Ok(Err(error)) => {
            let _ = done.join();
            return Err(error);
        }
        Err(_) => {
            let _ = stop.send(());
            return Err("The microphone didn't open. Check that one is connected, then try again.".into());
        }
    }
    VOICE.lock().unwrap().recording = Some(Recording { id, stop, done });
    let path = folder.join(model);
    thread::spawn(move || {
        let _ = loaded(&path);
    });
    Ok(())
}

/// Stops the recording and turns it into text.
pub fn stop(settings: &VoiceInputSettings, id: u64) -> Result<VoiceText, String> {
    let recording = {
        let mut voice = VOICE.lock().unwrap();
        match voice.recording.take() {
            Some(recording) if recording.id == id => recording,
            other => {
                voice.recording = other;
                return Err("That recording already ended.".into());
            }
        }
    };
    let _ = recording.stop.send(());
    let captured = recording.done.join().map_err(|_| "The recording failed.".to_string())??;
    let seconds = captured.samples.len() as f32 / captured.rate.max(1) as f32;
    let audio = to_whisper_rate(&captured.samples, captured.rate);
    let speech = match find_speech(&audio) {
        Heard::Speech(speech) => speech,
        Heard::Quiet => return Ok(VoiceText { text: String::new(), heard: "quiet", seconds, transcribe_ms: 0 }),
        Heard::Silent => return Ok(VoiceText { text: String::new(), heard: "silent", seconds, transcribe_ms: 0 }),
    };
    let folder = models_folder();
    let models = installed_models(&folder);
    let model = model_to_use(settings.model.as_deref(), &models, GPU).ok_or("The Whisper model for voice input is missing. Choose another in Settings.")?;
    let began = Instant::now();
    let context = loaded(&folder.join(model))?;
    let text = transcribe(&context, &speech, settings.language.as_deref())?;
    forget_later();
    Ok(VoiceText { text, heard: "speech", seconds, transcribe_ms: began.elapsed().as_millis() as u64 })
}

const TOO_OLD: &str = "This computer's processor is older than voice input needs.";

/// Ends a recording without keeping it.
pub fn cancel(id: u64) {
    let recording = {
        let mut voice = VOICE.lock().unwrap();
        match voice.recording.take() {
            Some(recording) if recording.id == id => Some(recording),
            other => {
                voice.recording = other;
                None
            }
        }
    };
    if let Some(recording) = recording {
        let _ = recording.stop.send(());
        let _ = recording.done.join();
    }
}

/// Ends any recording, as when the window goes away.
pub fn cancel_all() {
    let recording = VOICE.lock().unwrap().recording.take();
    if let Some(recording) = recording {
        let _ = recording.stop.send(());
        let _ = recording.done.join();
    }
}

fn loaded(path: &Path) -> Result<Arc<whisper_rs::WhisperContext>, String> {
    let mut slot = MODEL.lock().unwrap();
    if let Some(model) = slot.as_mut().filter(|model| model.path == path) {
        model.used = Instant::now();
        return Ok(model.context.clone());
    }
    *slot = None;
    whisper_rs::install_logging_hooks();
    let mut parameters = whisper_rs::WhisperContextParameters::default();
    parameters.use_gpu(GPU);
    let text = path.to_str().ok_or("The model's folder has a name Whisper can't open.")?;
    let context = Arc::new(whisper_rs::WhisperContext::new_with_params(text, parameters).map_err(|_| "The Whisper model couldn't be opened. Download it again in Settings.".to_string())?);
    *slot = Some(Loaded { path: path.to_path_buf(), context: context.clone(), used: Instant::now() });
    Ok(context)
}

/// Lets a model go once it hasn't been used for a while.
fn forget_later() {
    thread::spawn(|| {
        thread::sleep(KEEP_LOADED + Duration::from_secs(1));
        let mut slot = MODEL.lock().unwrap();
        if slot.as_ref().is_some_and(|model| model.used.elapsed() >= KEEP_LOADED) {
            *slot = None;
        }
    });
}

pub fn transcribe(context: &whisper_rs::WhisperContext, audio: &[f32], language: Option<&str>) -> Result<String, String> {
    use whisper_rs::{FullParams, SamplingStrategy};
    let failed = |_| "Whisper couldn't turn that into text. Try again.".to_string();
    let mut state = context.create_state().map_err(failed)?;
    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_n_threads(threads());
    params.set_language(Some(language.filter(|code| whisper_rs::get_lang_id(code).is_some()).unwrap_or("auto")));
    params.set_translate(false);
    params.set_no_context(true);
    params.set_no_timestamps(true);
    params.set_suppress_blank(true);
    params.set_suppress_nst(true);
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    state.full(params, audio).map_err(failed)?;
    let segments: Vec<String> = state
        .as_iter()
        .filter(|segment| segment.no_speech_probability() < 0.8)
        .filter_map(|segment| segment.to_str_lossy().ok().map(|text| text.into_owned()))
        .collect();
    Ok(clean_text(&segments))
}

fn record(app: &AppHandle, id: u64, stopped: mpsc::Receiver<()>, opened: mpsc::Sender<Result<(), String>>) -> Result<Captured, String> {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{FromSample, SampleFormat, SizedSample};

    let fail = |message: &str, opened: &mpsc::Sender<Result<(), String>>| {
        let _ = opened.send(Err(message.to_string()));
        Err(message.to_string())
    };
    let host = cpal::default_host();
    let Some(device) = host.default_input_device() else { return fail("No microphone was found. Connect one, then try again.", &opened) };
    let Ok(supported) = device.default_input_config() else { return fail("The microphone couldn't be opened.", &opened) };
    let channels = supported.channels().max(1) as usize;
    let rate = supported.sample_rate();
    let most = (rate as usize) * (MAX_SECONDS as usize);
    let samples = Arc::new(Mutex::new(Vec::<f32>::with_capacity((rate as usize) * 20)));
    let peak = Arc::new(Mutex::new(0.0f32));
    let broken = Arc::new(Mutex::new(None::<String>));

    fn build<T: SizedSample + Send + 'static>(device: &cpal::Device, config: cpal::StreamConfig, channels: usize, most: usize, samples: Arc<Mutex<Vec<f32>>>, peak: Arc<Mutex<f32>>, broken: Arc<Mutex<Option<String>>>) -> Result<cpal::Stream, cpal::Error>
    where
        f32: FromSample<T>,
    {
        device.build_input_stream(
            config,
            move |data: &[T], _: &cpal::InputCallbackInfo| {
                let mut kept = samples.lock().unwrap();
                let mut loudest = 0.0f32;
                for frame in data.chunks(channels) {
                    let value = frame.iter().map(|sample| sample.to_sample::<f32>()).sum::<f32>() / frame.len() as f32;
                    loudest = loudest.max(value.abs());
                    if kept.len() < most {
                        kept.push(value);
                    }
                }
                let mut highest = peak.lock().unwrap();
                *highest = highest.max(loudest);
            },
            move |_| {
                *broken.lock().unwrap() = Some("The microphone stopped. Check that it's still connected.".into());
            },
            None,
        )
    }

    let config: cpal::StreamConfig = supported.config();
    let (s, p, b) = (samples.clone(), peak.clone(), broken.clone());
    let stream = match supported.sample_format() {
        SampleFormat::F32 => build::<f32>(&device, config, channels, most, s, p, b),
        SampleFormat::I16 => build::<i16>(&device, config, channels, most, s, p, b),
        SampleFormat::U16 => build::<u16>(&device, config, channels, most, s, p, b),
        SampleFormat::I32 => build::<i32>(&device, config, channels, most, s, p, b),
        SampleFormat::I8 => build::<i8>(&device, config, channels, most, s, p, b),
        SampleFormat::U8 => build::<u8>(&device, config, channels, most, s, p, b),
        _ => return fail("The microphone gives sound in a form this app can't read.", &opened),
    };
    let Ok(stream) = stream else { return fail("The microphone couldn't be opened. Another app may be using it.", &opened) };
    if stream.play().is_err() {
        return fail("The microphone couldn't start.", &opened);
    }
    let _ = opened.send(Ok(()));
    let mut limit_told = false;
    // Twenty levels a second, enough for the window's line of bars to move smoothly with the voice.
    loop {
        match stopped.recv_timeout(Duration::from_millis(LEVEL_EVERY_MS)) {
            Ok(()) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let level = std::mem::take(&mut *peak.lock().unwrap());
                emit(app, id, "level", Some(level.min(1.0)));
                if broken.lock().unwrap().is_some() {
                    emit(app, id, "error", None);
                    break;
                }
                if !limit_told && samples.lock().unwrap().len() >= most {
                    limit_told = true;
                    emit(app, id, "limit", None);
                }
            }
        }
    }
    drop(stream);
    if let Some(error) = broken.lock().unwrap().take() {
        return Err(error);
    }
    let samples = std::mem::take(&mut *samples.lock().unwrap());
    Ok(Captured { samples, rate })
}

// ---------------------------------------------------------------------------------------------------------------------
// The system's permission to use the microphone. Only macOS has one an app can ask about; elsewhere a blocked
// microphone shows up as a recording with no sound in it.

#[cfg(target_os = "macos")]
mod permission {
    use block2::RcBlock;
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, Bool};
    use objc2_foundation::NSString;
    use std::sync::mpsc;
    use std::time::Duration;

    /// AVMediaTypeAudio.
    const AUDIO: &str = "soun";

    fn status() -> Option<isize> {
        let class = AnyClass::get(c"AVCaptureDevice")?;
        let media = NSString::from_str(AUDIO);
        Some(unsafe { msg_send![class, authorizationStatusForMediaType: &*media] })
    }

    pub fn state() -> &'static str {
        match status() {
            Some(0) => "undetermined",
            Some(1) => "restricted",
            Some(2) => "denied",
            Some(3) => "granted",
            _ => "unknown",
        }
    }

    /// Asks once, the first time, and waits for the answer. Afterwards the answer stands until System Settings changes it.
    pub fn ask() -> Result<(), String> {
        match state() {
            "granted" | "unknown" => Ok(()),
            "undetermined" => {
                let Some(class) = AnyClass::get(c"AVCaptureDevice") else { return Ok(()) };
                let (answer, answered) = mpsc::channel::<bool>();
                let block = RcBlock::new(move |granted: Bool| {
                    let _ = answer.send(granted.as_bool());
                });
                let media = NSString::from_str(AUDIO);
                unsafe {
                    let _: () = msg_send![class, requestAccessForMediaType: &*media, completionHandler: &*block];
                }
                match answered.recv_timeout(Duration::from_secs(120)) {
                    Ok(true) => Ok(()),
                    _ => Err(denied()),
                }
            }
            _ => Err(denied()),
        }
    }

    fn denied() -> String {
        "fn internet isn't allowed to use the microphone. Turn it on in System Settings, Privacy & Security, Microphone.".into()
    }
}

#[cfg(not(target_os = "macos"))]
mod permission {
    pub fn state() -> &'static str {
        "unknown"
    }

    pub fn ask() -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(seconds: f32, rate: u32, loudness: f32) -> Vec<f32> {
        (0..(seconds * rate as f32) as usize).map(|index| loudness * (index as f32 * 2.0 * std::f32::consts::PI * 220.0 / rate as f32).sin()).collect()
    }

    #[test]
    fn a_model_is_chosen_by_file_name_only() {
        for name in ["ggml-base.bin", "ggml-small.en.bin", "ggml-large-v3-turbo-q5_0.bin"] {
            assert!(valid_model_name(name), "{name}");
        }
        for name in ["../ggml-base.bin", "ggml-.bin", "ggml-a/b.bin", "ggml-..bin", "ggml-base.bin.part", "base.bin", "ggml-a\\b.bin", "ggml-..%2f.bin", "/tmp/ggml-base.bin", "ggml-.hidden.bin"] {
            assert!(!valid_model_name(name), "{name}");
        }
        assert!(VoiceInputSettings { model: Some("/etc/passwd".into()), language: None }.validate().is_err());
        assert!(VoiceInputSettings { model: None, language: Some("en".into()) }.validate().is_ok());
        assert!(VoiceInputSettings { model: None, language: Some("English".into()) }.validate().is_err());
        assert_eq!(VoiceInputSettings { model: Some("  ".into()), language: Some(" de ".into()) }.cleaned(), VoiceInputSettings { model: None, language: Some("de".into()) });
    }

    #[test]
    fn the_best_installed_model_is_used_unless_one_was_chosen() {
        let models = |names: &[&str]| names.iter().map(|name| VoiceModel { name: name.to_string(), bytes: 100 << 20 }).collect::<Vec<_>>();
        let all = models(&["ggml-base.bin", "ggml-large-v3-turbo-q5_0.bin", "ggml-small.bin"]);
        assert_eq!(model_to_use(None, &all, true).as_deref(), Some("ggml-large-v3-turbo-q5_0.bin"));
        assert_eq!(model_to_use(None, &all, false).as_deref(), Some("ggml-base.bin"));
        assert_eq!(model_to_use(Some("ggml-small.bin"), &all, true).as_deref(), Some("ggml-small.bin"));
        assert_eq!(model_to_use(Some("ggml-medium.bin"), &all, true), None, "a chosen model that's gone is reported, not swapped");
        assert_eq!(model_to_use(None, &models(&["ggml-medium.en.bin"]), true).as_deref(), Some("ggml-medium.en.bin"));
        assert_eq!(model_to_use(None, &[], true), None);
    }

    #[test]
    fn only_real_models_in_the_folder_are_listed() {
        let folder = std::env::temp_dir().join(format!("fn-internet-voice-models-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("ggml-tiny-test.bin"), b"too small to be a model").unwrap();
        std::fs::write(folder.join("notes.txt"), vec![0u8; 11 << 20]).unwrap();
        std::fs::File::create(folder.join("ggml-base.bin")).unwrap().set_len(SMALLEST_MODEL).unwrap();
        assert_eq!(installed_models(&folder), vec![VoiceModel { name: "ggml-base.bin".into(), bytes: SMALLEST_MODEL }]);
        assert!(installed_models(&folder.join("missing")).is_empty());
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn microphone_rates_become_sixteen_kilohertz() {
        for rate in [16_000u32, 22_050, 44_100, 48_000, 96_000] {
            let audio = to_whisper_rate(&tone(2.0, rate, 0.5), rate);
            assert!((audio.len() as i64 - 32_000).abs() <= 2, "{rate}: {}", audio.len());
            let loudest = audio.iter().cloned().fold(0.0f32, f32::max);
            assert!(loudest > 0.4 && loudest <= 0.5001, "{rate}: a 220 Hz tone keeps its level, got {loudest}");
        }
        assert!(to_whisper_rate(&[], 48_000).is_empty());
    }

    #[test]
    fn a_high_pitch_does_not_fold_back_into_speech() {
        // 12 kHz is above what 16 kHz can carry, so it should mostly go rather than come back as a lower tone.
        for rate in [44_100u32, 48_000, 96_000] {
            let whine: Vec<f32> = (0..rate as usize).map(|index| 0.5 * (index as f32 * 2.0 * std::f32::consts::PI * 12_000.0 / rate as f32).sin()).collect();
            let audio = to_whisper_rate(&whine, rate);
            // The first and last few milliseconds only half fill the filter.
            let middle = &audio[400..audio.len() - 400];
            let loudest = middle.iter().cloned().fold(0.0f32, |a, b| a.max(b.abs()));
            assert!(loudest < 0.01, "{rate}: got {loudest}");
        }
    }

    #[test]
    fn speech_is_kept_with_room_either_side() {
        let mut audio = vec![0.0005f32; RATE as usize * 2];
        audio.extend(tone(1.5, RATE, 0.3));
        audio.extend(vec![0.0005f32; RATE as usize * 3]);
        let Heard::Speech(speech) = find_speech(&audio) else { panic!("speech was missed") };
        let seconds = speech.len() as f32 / RATE as f32;
        assert!((1.9..=2.1).contains(&seconds), "1.5 s of speech and a quarter second either side, got {seconds}");
    }

    #[test]
    fn a_short_word_is_padded_to_a_second() {
        let mut audio = vec![0.0f32; RATE as usize];
        audio.extend(tone(0.3, RATE, 0.3));
        audio.extend(vec![0.0f32; RATE as usize]);
        let Heard::Speech(speech) = find_speech(&audio) else { panic!("speech was missed") };
        assert!(speech.len() >= RATE as usize, "{}", speech.len());
    }

    #[test]
    fn silence_and_a_quiet_room_are_told_apart() {
        assert_eq!(find_speech(&vec![0.0f32; RATE as usize * 3]), Heard::Silent);
        let hum: Vec<f32> = tone(3.0, RATE, 0.002);
        assert_eq!(find_speech(&hum), Heard::Quiet);
        let mut click = vec![0.0001f32; RATE as usize * 2];
        click[RATE as usize..RATE as usize + 300].iter_mut().for_each(|value| *value = 0.5);
        assert_eq!(find_speech(&click), Heard::Quiet, "a click is not speech");
    }

    #[test]
    fn whispers_own_notes_are_left_out() {
        let segments = [" Hello there. ", "[BLANK_AUDIO]", " (music) ", "  What's   new today? ", "*laughs*", ""].map(String::from);
        assert_eq!(clean_text(&segments), "Hello there. What's new today?");
        assert_eq!(clean_text(&["[Music]".to_string()]), "");
    }

    #[test]
    fn models_are_found_where_the_server_downloads_them() {
        let folder = models_folder();
        if std::env::var_os("FN_INTERNET_MODELS_DIR").is_none() {
            let text = folder.display().to_string();
            if cfg!(target_os = "macos") {
                assert!(text.ends_with("Library/Application Support/fn internet Models"), "{text}");
            } else if cfg!(windows) {
                assert!(text.ends_with("fn internet Models"), "{text}");
            } else {
                assert!(text.ends_with("fn-internet-models"), "{text}");
            }
        }
    }
}
