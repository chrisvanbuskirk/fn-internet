//! Native macOS text-to-speech bridge backed by AVSpeechSynthesizer.
//!
//! WebKit's `window.speechSynthesis.getVoices()` hides all user-downloaded voices on macOS
//! (such as Zoe Premium, Ava Premium, Allison Enhanced, and downloaded Siri neural voices)
//! for browser anti-fingerprinting. Running speech through AVFoundation in the desktop shell
//! exposes every installed system voice while keeping Windows and Linux on the Web Speech API.

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

const MAX_SPEAK_CHARS: usize = 16_000;
/// About how much the window reads aloud at a time, as `splitIntoSpeechChunks` in ui/src/lib/speech-text.ts does.
const PART_CHARS: usize = 420;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeSpeechVoice {
    #[serde(rename = "voiceURI")]
    pub voice_uri: String,
    pub name: String,
    pub lang: String,
    pub local_service: bool,
    pub default: bool,
    pub quality: &'static str,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeSpeechVoicesResult {
    pub available: bool,
    pub voices: Vec<NativeSpeechVoice>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeSpeakRequest {
    pub id: u64,
    pub text: String,
    pub voice_uri: Option<String>,
    pub rate: f64,
    pub volume: f64,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeSpeechEvent {
    id: u64,
    kind: &'static str,
}

/// Maps a 0.75x..2.0x speed multiplier onto AVSpeechUtterance's 0.0..1.0 rate scale (default 0.5).
pub fn utterance_rate(multiplier: f64) -> f32 {
    const MIN: f32 = 0.0;
    const DEFAULT: f32 = 0.5;
    const MAX: f32 = 1.0;
    let clamped = if multiplier.is_finite() { multiplier.clamp(0.75, 2.0) } else { 1.0 };
    let mapped = if clamped >= 1.0 {
        DEFAULT + ((clamped - 1.0) as f32) * ((MAX - DEFAULT) * 0.34)
    } else {
        DEFAULT - ((1.0 - clamped) as f32) * ((DEFAULT - MIN) * 0.55)
    };
    mapped.clamp(MIN, MAX)
}

/// Formats a clean display name for macOS voices (tagging Siri voices and Premium/Enhanced tiers without duplicating).
pub fn format_voice_name(raw_name: &str, identifier: &str, quality: &str) -> String {
    let mut name = raw_name.trim().to_string();
    if name.is_empty() {
        name = identifier.rsplit('.').next().unwrap_or("System voice").to_string();
    }
    let lower_id = identifier.to_ascii_lowercase();
    let lower_name = name.to_ascii_lowercase();
    if lower_id.contains(".siri.") && !lower_name.contains("siri") {
        name = format!("Siri {name}");
    }
    let lower_after = name.to_ascii_lowercase();
    match quality {
        "premium" if !lower_after.contains("premium") => format!("{name} (Premium)"),
        "enhanced" if !lower_after.contains("enhanced") => format!("{name} (Enhanced)"),
        _ => name,
    }
}

pub fn list_voices() -> NativeSpeechVoicesResult {
    macos::list_voices()
}

pub fn speak(app: &AppHandle, request: NativeSpeakRequest) -> Result<(), String> {
    let trimmed = request.text.trim();
    if trimmed.is_empty() {
        return Err("Nothing to read aloud.".into());
    }
    let bounded: String = trimmed.chars().take(MAX_SPEAK_CHARS).collect();
    let voice_uri = request
        .voice_uri
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let rate = utterance_rate(request.rate);
    let volume = if request.volume.is_finite() {
        request.volume.clamp(0.0, 1.0) as f32
    } else {
        1.0
    };
    macos::speak(app, request.id, bounded, voice_uri, rate, volume)
}

pub fn stop(app: &AppHandle) -> Result<(), String> {
    macos::stop(app)
}

/// Stops the voice only while it's still saying what `id` started, so nothing read aloud since is cut off.
pub fn stop_if_saying(app: &AppHandle, id: u64) -> Result<(), String> {
    macos::stop_if_saying(app, id)
}

/// Splits text into the parts it's read aloud in, one after another: a line at a time, and a long line at the end of a
/// sentence, or else a word, near `PART_CHARS`. The same as `splitIntoSpeechChunks` in ui/src/lib/speech-text.ts.
pub fn parts(text: &str) -> Vec<String> {
    text.split(['\n', '\r'])
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|line| !line.is_empty())
        .flat_map(|line| split_line(&line, PART_CHARS))
        .collect()
}

fn split_line(line: &str, limit: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = line.trim();
    while rest.chars().nth(limit).is_some() {
        let window: Vec<(usize, char)> = rest.char_indices().take(limit + 1).collect();
        let sentence = (limit * 45 / 100..window.len()).rev().find(|&at| {
            matches!(window[at].1, '.' | '!' | '?' | ';') && matches!(window.get(at + 1), None | Some((_, ' ')))
        });
        let split = match sentence {
            Some(at) => at + 1,
            None => match window.iter().rposition(|&(_, ch)| ch == ' ') {
                Some(at) if at > limit * 30 / 100 => at,
                _ => limit,
            },
        };
        let byte = rest.char_indices().nth(split).map_or(rest.len(), |(at, _)| at);
        let piece = rest[..byte].trim();
        if !piece.is_empty() {
            out.push(piece.to_string());
        }
        rest = rest[byte..].trim();
    }
    if !rest.is_empty() {
        out.push(rest.to_string());
    }
    out
}

#[cfg(target_os = "macos")]
mod macos {
    use super::{format_voice_name, NativeSpeechEvent, NativeSpeechVoice, NativeSpeechVoicesResult};
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, NSObject, NSObjectProtocol};
    use objc2::{define_class, msg_send, DefinedClass};
    use objc2_foundation::{MainThreadMarker, NSString};
    use std::cell::RefCell;
    use std::collections::HashSet;
    use std::sync::Mutex;
    use tauri::{AppHandle, Emitter, EventTarget};

    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" {}

    const EVENT_NAME: &str = "native-speech-event";
    const APP_WEBVIEW: &str = "main";
    const AV_SPEECH_BOUNDARY_IMMEDIATE: isize = 0;

    #[derive(Clone, Copy, Default)]
    struct ActiveUtterance {
        ptr: usize,
        id: u64,
    }

    struct DelegateIvars {
        app: AppHandle,
        active: Mutex<Option<ActiveUtterance>>,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "FnInternetSpeechDelegate"]
        #[ivars = DelegateIvars]
        struct SpeechDelegate;

        unsafe impl NSObjectProtocol for SpeechDelegate {}

        impl SpeechDelegate {
            #[unsafe(method(speechSynthesizer:didStartSpeechUtterance:))]
            unsafe fn did_start(&self, _synthesizer: *mut AnyObject, utterance: *mut AnyObject) {
                self.emit_matching(utterance as usize, "start", false);
            }

            #[unsafe(method(speechSynthesizer:didFinishSpeechUtterance:))]
            unsafe fn did_finish(&self, _synthesizer: *mut AnyObject, utterance: *mut AnyObject) {
                self.emit_matching(utterance as usize, "end", true);
            }

            #[unsafe(method(speechSynthesizer:didCancelSpeechUtterance:))]
            unsafe fn did_cancel(&self, _synthesizer: *mut AnyObject, utterance: *mut AnyObject) {
                self.emit_matching(utterance as usize, "cancel", true);
            }
        }
    );

    fn emit_speech_event(app: &AppHandle, id: u64, kind: &'static str) {
        let _ = app.emit_to(
            EventTarget::webview(APP_WEBVIEW),
            EVENT_NAME,
            NativeSpeechEvent { id, kind },
        );
    }

    impl SpeechDelegate {
        fn new(app: AppHandle, mtm: MainThreadMarker) -> Retained<Self> {
            let this = mtm.alloc::<Self>().set_ivars(DelegateIvars {
                app,
                active: Mutex::new(None),
            });
            unsafe { msg_send![super(this), init] }
        }

        fn set_active(&self, active: Option<ActiveUtterance>) {
            if let Ok(mut guard) = self.ivars().active.lock() {
                *guard = active;
            }
        }

        fn active_id(&self) -> Option<u64> {
            self.ivars().active.lock().ok().and_then(|guard| guard.as_ref().map(|active| active.id))
        }

        fn emit_matching(&self, ptr: usize, kind: &'static str, clear: bool) {
            let matched = {
                let Ok(mut guard) = self.ivars().active.lock() else { return };
                match *guard {
                    Some(current) if current.ptr == ptr => {
                        if clear {
                            *guard = None;
                        }
                        Some(current.id)
                    }
                    _ => None,
                }
            };
            if let Some(id) = matched {
                emit_speech_event(&self.ivars().app, id, kind);
            }
        }
    }

    struct Controller {
        synthesizer: Option<Retained<AnyObject>>,
        delegate: Option<Retained<SpeechDelegate>>,
    }

    thread_local! {
        static CONTROLLER: RefCell<Controller> = const { RefCell::new(Controller { synthesizer: None, delegate: None }) };
    }

    fn quality_name(raw: isize) -> &'static str {
        match raw {
            3 => "premium",
            2 => "enhanced",
            _ => "default",
        }
    }

    unsafe fn nsstring_to_rust(ptr: *const AnyObject) -> String {
        if ptr.is_null() {
            return String::new();
        }
        (&*ptr.cast::<NSString>()).to_string()
    }

    pub(super) fn list_voices() -> NativeSpeechVoicesResult {
        objc2::rc::autoreleasepool(|_| {
            let Some(voice_cls) = AnyClass::get(c"AVSpeechSynthesisVoice") else {
                return NativeSpeechVoicesResult { available: false, voices: Vec::new() };
            };
            let mut voices = Vec::new();
            let mut seen = HashSet::new();
            unsafe {
                let default_ptr: *const AnyObject = msg_send![voice_cls, voiceWithLanguage: std::ptr::null::<AnyObject>()];
                let default_id = if !default_ptr.is_null() {
                    let id_ptr: *const AnyObject = msg_send![default_ptr, identifier];
                    nsstring_to_rust(id_ptr)
                } else {
                    String::new()
                };

                let array: *const AnyObject = msg_send![voice_cls, speechVoices];
                if !array.is_null() {
                    let count: usize = msg_send![array, count];
                    for index in 0..count {
                        let voice: *const AnyObject = msg_send![array, objectAtIndex: index];
                        if voice.is_null() {
                            continue;
                        }
                        let id_ptr: *const AnyObject = msg_send![voice, identifier];
                        let voice_uri = nsstring_to_rust(id_ptr);
                        if voice_uri.is_empty() || !seen.insert(voice_uri.clone()) {
                            continue;
                        }
                        let name_ptr: *const AnyObject = msg_send![voice, name];
                        let lang_ptr: *const AnyObject = msg_send![voice, language];
                        let raw_quality: isize = msg_send![voice, quality];
                        let quality = quality_name(raw_quality);
                        let raw_name = nsstring_to_rust(name_ptr);
                        let lang = nsstring_to_rust(lang_ptr);
                        let is_default = !default_id.is_empty() && voice_uri == default_id;
                        voices.push(NativeSpeechVoice {
                            name: format_voice_name(&raw_name, &voice_uri, quality),
                            voice_uri,
                            lang,
                            local_service: true,
                            default: is_default,
                            quality,
                        });
                    }
                }
            }
            NativeSpeechVoicesResult { available: true, voices }
        })
    }

    fn teardown_controller(ctrl: &mut Controller) {
        if let Some(delegate) = ctrl.delegate.as_ref() {
            delegate.set_active(None);
        }
        if let Some(synth) = ctrl.synthesizer.take() {
            unsafe {
                let _: () = msg_send![&*synth, setDelegate: std::ptr::null::<AnyObject>()];
                let speaking: bool = msg_send![&*synth, isSpeaking];
                let paused: bool = msg_send![&*synth, isPaused];
                if speaking || paused {
                    let _: bool = msg_send![&*synth, stopSpeakingAtBoundary: AV_SPEECH_BOUNDARY_IMMEDIATE];
                }
            }
        }
        ctrl.delegate = None;
    }

    fn stop_on_main() {
        CONTROLLER.with(|cell| teardown_controller(&mut cell.borrow_mut()));
    }

    /// Resolves an AVSpeechSynthesisVoice by identifier, falling back to scanning installed
    /// `speechVoices` (some downloaded Enhanced/Premium/Siri voices are only returned by enumeration).
    unsafe fn resolve_voice(voice_cls: &AnyClass, uri: &str) -> *const AnyObject {
        let ns_uri = NSString::from_str(uri);
        let direct: *const AnyObject = msg_send![voice_cls, voiceWithIdentifier: &*ns_uri];
        if !direct.is_null() {
            return direct;
        }
        let array: *const AnyObject = msg_send![voice_cls, speechVoices];
        if !array.is_null() {
            let count: usize = msg_send![array, count];
            for index in 0..count {
                let voice: *const AnyObject = msg_send![array, objectAtIndex: index];
                if voice.is_null() {
                    continue;
                }
                let id_ptr: *const AnyObject = msg_send![voice, identifier];
                if nsstring_to_rust(id_ptr) == uri {
                    return voice;
                }
            }
        }
        std::ptr::null()
    }

    pub(super) fn speak(
        app: &AppHandle,
        id: u64,
        text: String,
        voice_uri: Option<String>,
        rate: f32,
        volume: f32,
    ) -> Result<(), String> {
        let handle = app.clone();
        app.run_on_main_thread(move || {
            objc2::rc::autoreleasepool(|_| {
                let Some(mtm) = MainThreadMarker::new() else { return };
                let (Some(synth_cls), Some(utter_cls), Some(voice_cls)) = (
                    AnyClass::get(c"AVSpeechSynthesizer"),
                    AnyClass::get(c"AVSpeechUtterance"),
                    AnyClass::get(c"AVSpeechSynthesisVoice"),
                ) else {
                    emit_speech_event(&handle, id, "error");
                    return;
                };

                CONTROLLER.with(|cell| {
                    let mut ctrl = cell.borrow_mut();

                    // Recreate the synthesizer whenever replacing an active/paused utterance so macOS's
                    // async stopSpeaking teardown can never cancel the newly queued utterance.
                    let needs_fresh = match ctrl.synthesizer.as_ref() {
                        None => true,
                        Some(existing) => unsafe {
                            let speaking: bool = msg_send![&**existing, isSpeaking];
                            let paused: bool = msg_send![&**existing, isPaused];
                            speaking || paused
                        },
                    };

                    if needs_fresh {
                        teardown_controller(&mut ctrl);
                        let delegate = SpeechDelegate::new(handle.clone(), mtm);
                        let synth: Option<Retained<AnyObject>> = unsafe {
                            let alloc: *mut AnyObject = msg_send![synth_cls, alloc];
                            if alloc.is_null() {
                                None
                            } else {
                                let raw: *mut AnyObject = msg_send![alloc, init];
                                Retained::from_raw(raw)
                            }
                        };
                        if let Some(synth) = synth {
                            unsafe {
                                let delegate_ptr: *const AnyObject = Retained::as_ptr(&delegate).cast();
                                let _: () = msg_send![&*synth, setDelegate: delegate_ptr];
                            }
                            ctrl.delegate = Some(delegate);
                            ctrl.synthesizer = Some(synth);
                        }
                    }

                    let (Some(synth), Some(delegate)) = (ctrl.synthesizer.as_ref(), ctrl.delegate.as_ref()) else {
                        emit_speech_event(&handle, id, "error");
                        return;
                    };

                    unsafe {
                        let resolved_voice = if let Some(ref uri) = voice_uri {
                            let voice = resolve_voice(voice_cls, uri);
                            if voice.is_null() {
                                // Never silently fall back to compact Samantha when an explicit voice ID is unavailable.
                                emit_speech_event(&handle, id, "error");
                                return;
                            }
                            voice
                        } else {
                            std::ptr::null()
                        };

                        let ns_text = NSString::from_str(&text);
                        let utterance: Option<Retained<AnyObject>> = msg_send![utter_cls, speechUtteranceWithString: &*ns_text];
                        let Some(utterance) = utterance else {
                            emit_speech_event(&handle, id, "error");
                            return;
                        };

                        if !resolved_voice.is_null() {
                            let _: () = msg_send![&*utterance, setVoice: resolved_voice];
                        }

                        let _: () = msg_send![&*utterance, setRate: rate];
                        let _: () = msg_send![&*utterance, setVolume: volume];
                        let _: () = msg_send![&*utterance, setPreUtteranceDelay: 0.0_f64];
                        let _: () = msg_send![&*utterance, setPostUtteranceDelay: 0.06_f64];

                        let ptr = Retained::as_ptr(&utterance) as usize;
                        delegate.set_active(Some(ActiveUtterance { ptr, id }));
                        let _: () = msg_send![&**synth, speakUtterance: &*utterance];
                    }
                });
            });
        })
        .map_err(|_| "Could not start system speech.".to_string())
    }

    pub(super) fn stop(app: &AppHandle) -> Result<(), String> {
        app.run_on_main_thread(stop_on_main)
            .map_err(|_| "Could not stop system speech.".to_string())
    }

    pub(super) fn stop_if_saying(app: &AppHandle, id: u64) -> Result<(), String> {
        app.run_on_main_thread(move || {
            CONTROLLER.with(|cell| {
                let mut ctrl = cell.borrow_mut();
                if ctrl.delegate.as_ref().is_some_and(|delegate| delegate.active_id() == Some(id)) {
                    teardown_controller(&mut ctrl);
                }
            });
        })
        .map_err(|_| "Could not stop system speech.".to_string())
    }
}

#[cfg(not(target_os = "macos"))]
mod macos {
    use super::NativeSpeechVoicesResult;
    use tauri::AppHandle;

    pub(super) fn list_voices() -> NativeSpeechVoicesResult {
        NativeSpeechVoicesResult { available: false, voices: Vec::new() }
    }

    pub(super) fn speak(
        _app: &AppHandle,
        _id: u64,
        _text: String,
        _voice_uri: Option<String>,
        _rate: f32,
        _volume: f32,
    ) -> Result<(), String> {
        Err("Native system speech is only used on macOS.".into())
    }

    pub(super) fn stop(_app: &AppHandle) -> Result<(), String> {
        Ok(())
    }

    pub(super) fn stop_if_saying(_app: &AppHandle, _id: u64) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_read_a_line_at_a_time() {
        assert_eq!(parts("A title\n\n  First   paragraph.\r\nSecond\tone.  \n \n"), ["A title", "First paragraph.", "Second one."]);
        assert!(parts("").is_empty());
        assert!(parts(" \n\t\n").is_empty());
    }

    #[test]
    fn a_long_line_is_split_at_a_sentence_or_a_word() {
        let sentence = "This sentence has a few words in it. ";
        let line = sentence.repeat(40);
        let split = parts(&line);
        assert!(split.len() > 1);
        for part in &split {
            assert!(part.chars().count() <= PART_CHARS, "{part}");
            assert!(part.ends_with('.'), "{part}");
        }
        assert_eq!(split.join(" "), line.trim());

        let words = "word ".repeat(300);
        let split = parts(&words);
        assert!(split.iter().all(|part| part.chars().count() <= PART_CHARS && part.split(' ').all(|word| word == "word")));
        assert_eq!(split.join(" "), words.trim());

        let unbroken = "x".repeat(1000);
        assert_eq!(parts(&unbroken).concat(), unbroken);
        assert_eq!(parts(&unbroken)[0].chars().count(), PART_CHARS);
    }

    #[test]
    fn parts_never_split_a_character() {
        let line = "é😀".repeat(500);
        let split = parts(&line);
        assert_eq!(split.concat(), line);
        assert!(split.iter().all(|part| part.chars().count() <= PART_CHARS));
    }

    #[test]
    fn rate_multiplier_maps_within_avfoundation_bounds() {
        assert!((utterance_rate(1.0) - 0.5).abs() < 0.001);
        assert!(utterance_rate(0.75) < 0.5 && utterance_rate(0.75) > 0.0);
        assert!(utterance_rate(2.0) > 0.5 && utterance_rate(2.0) < 1.0);
        assert!((utterance_rate(f64::NAN) - 0.5).abs() < 0.001);
    }

    #[test]
    fn formats_siri_and_quality_voice_names_without_duplication() {
        assert_eq!(
            format_voice_name("Zoe (Premium)", "com.apple.voice.premium.en-US.Zoe", "premium"),
            "Zoe (Premium)"
        );
        assert_eq!(
            format_voice_name("Zoe", "com.apple.voice.premium.en-US.Zoe", "premium"),
            "Zoe (Premium)"
        );
        assert_eq!(
            format_voice_name("Voice 4", "com.apple.siri.natural.Nora", "enhanced"),
            "Siri Voice 4 (Enhanced)"
        );
        assert_eq!(
            format_voice_name("Samantha", "com.apple.voice.compact.en-US.Samantha", "default"),
            "Samantha"
        );
    }

    #[test]
    fn serializes_voice_uri_using_exact_ui_contract_key() {
        let voice = NativeSpeechVoice {
            voice_uri: "com.apple.voice.premium.en-US.Zoe".into(),
            name: "Zoe (Premium)".into(),
            lang: "en-US".into(),
            local_service: true,
            default: true,
            quality: "premium",
        };
        let value = serde_json::to_value(&voice).expect("voice should serialize");
        assert_eq!(value.get("voiceURI").and_then(|v| v.as_str()), Some("com.apple.voice.premium.en-US.Zoe"));
        assert!(value.get("voiceUri").is_none(), "must serialize as voiceURI to match SystemVoiceCandidate");
        assert_eq!(value.get("localService").and_then(|v| v.as_bool()), Some(true));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn lists_installed_macos_avfoundation_voices() {
        let result = list_voices();
        assert!(result.available);
        assert!(!result.voices.is_empty(), "macOS should expose at least one AVSpeechSynthesisVoice");
        assert!(result.voices.iter().all(|voice| !voice.voice_uri.is_empty() && !voice.name.is_empty()));
        let serialized = serde_json::to_value(&result).expect("voices result should serialize");
        let list = serialized.get("voices").and_then(|v| v.as_array()).expect("voices array");
        assert!(list.iter().all(|entry| entry.get("voiceURI").and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty())));
    }
}
