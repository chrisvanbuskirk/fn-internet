//! Home's frame: one fixed document, served from the binary, that draws a page the agent wrote. The page counts as
//! hostile, so the frame has no network, no origin of its own, and no way to reach the API, the token, or a command.
//! Also what keeps the app's own webview on the app's own addresses, because that's what stops the frame sending
//! itself somewhere it chose. `scripts/check-home-frame.mjs` runs the attacks against all of this in a real webview.

use base64::Engine;
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::sync::LazyLock;
use tauri::http::{header, Response, StatusCode};
use tauri::webview::NewWindowResponse;
use tauri::{Manager, WebviewWindowBuilder, Wry};
use url::Url;

pub const SCHEME: &str = "fnstage";
const APP_SCHEME: &str = "tauri";
const APP_WEBVIEW: &str = "main";
const TEMPLATE: &str = include_str!("../stage/index.html");
const SCRIPT: &str = include_str!("../stage/stage.js");
const SCRIPT_PLACE: &str = "/*STAGE_SCRIPT*/";
const FONTS_PLACE: &str = "/*STAGE_FONTS*/";
pub const ADDRESS: &str = "fnstage://localhost/";
/// Carried in the document, because the frame has no network. See `stage/fonts/LICENSES.txt`.
const FONTS: &[(&str, &[u8])] = &[
    ("Newsreader", include_bytes!("../stage/fonts/newsreader.woff2")),
    ("Fraunces", include_bytes!("../stage/fonts/fraunces.woff2")),
    ("Source Serif 4", include_bytes!("../stage/fonts/source-serif-4.woff2")),
    ("Archivo", include_bytes!("../stage/fonts/archivo.woff2")),
    ("Instrument Sans", include_bytes!("../stage/fonts/instrument-sans.woff2")),
    ("JetBrains Mono", include_bytes!("../stage/fonts/jetbrains-mono.woff2")),
];

/// The attacks have only passed on this system so far. Elsewhere the window keeps `frame-src 'none'`, set in
/// `tauri.conf.json` and opened in `tauri.macos.conf.json`, and behaves as it did before Home.
pub const FRAME_CHECKED_HERE: bool = cfg!(target_os = "macos");

fn font_faces() -> String {
    FONTS
        .iter()
        .map(|(family, bytes)| {
            let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
            format!("@font-face{{font-family:\"{family}\";src:url(data:font/woff2;base64,{encoded}) format(\"woff2\");font-weight:100 900;font-display:block}}")
        })
        .collect()
}

static DOCUMENT: LazyLock<String> = LazyLock::new(|| TEMPLATE.replace(FONTS_PLACE, &font_faces()).replace(SCRIPT_PLACE, SCRIPT));
static POLICY: LazyLock<String> = LazyLock::new(|| policy_for(SCRIPT));

/// Only the script with this hash runs. WebRTC isn't covered by any of this, which is why no script from a model ever
/// gets this far: in testing, a script in a frame under this policy still sent packets to an address it chose.
pub fn policy_for(script: &str) -> String {
    let hash = base64::engine::general_purpose::STANDARD.encode(Sha256::digest(script.as_bytes()));
    format!(
        "default-src 'none'; script-src 'sha256-{hash}'; style-src 'unsafe-inline'; img-src blob:; font-src data:; \
         base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'; connect-src 'none'; media-src 'none'; \
         manifest-src 'none'; worker-src 'none'; sandbox allow-scripts"
    )
}

/// The frame's script, for a check that has to run it beside something else under the same policy.
pub fn script() -> &'static str {
    SCRIPT
}

/// A document with the headers the frame's document goes out with.
pub fn document_response(body: Cow<'static, [u8]>, policy: Option<&str>) -> Response<Cow<'static, [u8]>> {
    let mut response = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::REFERRER_POLICY, "no-referrer")
        .header(header::CACHE_CONTROL, "no-store");
    if let Some(policy) = policy {
        response = response.header(header::CONTENT_SECURITY_POLICY, policy);
    }
    response.body(body).expect("these headers are all valid")
}

/// Serves the one document, to the app's own webview alone. The page pane is the least trusted thing in the app, and
/// has no use for this.
pub fn respond(webview: &str, path: &str) -> Response<Cow<'static, [u8]>> {
    if webview != APP_WEBVIEW || path != "/" {
        return Response::builder().status(StatusCode::NOT_FOUND).body(Cow::Borrowed(&[][..])).expect("an empty response is valid");
    }
    document_response(Cow::Borrowed(DOCUMENT.as_bytes()), Some(POLICY.as_str()))
}

fn is_own_address(url: &Url, scheme: &str) -> bool {
    url.scheme() == scheme && url.host_str() == Some("localhost") && url.port().is_none() && url.username().is_empty() && url.password().is_none()
}

fn same_origin(url: &Url, other: &Url) -> bool {
    url.scheme() == other.scheme() && url.host_str() == other.host_str() && url.port_or_known_default() == other.port_or_known_default()
}

/// On macOS this runs for every frame as well as the window, so it has to pass the frame's own address. Anything else
/// goes nowhere, which covers web addresses and `file:`, `data:`, `blob:`, and `about:` alike.
pub fn app_may_navigate(url: &Url, development: Option<&Url>) -> bool {
    is_own_address(url, APP_SCHEME) || is_own_address(url, SCHEME) || development.is_some_and(|address| same_origin(url, address))
}

/// `development` is the address of the development server, for a development build only. `refused` hears about each
/// address turned away, and it gets the whole address, so it should not pass that on: it can hold what a page chose to send.
pub fn guarded<'a, M: Manager<Wry>>(builder: WebviewWindowBuilder<'a, Wry, M>, development: Option<Url>, refused: impl Fn(&Url) + Send + 'static) -> WebviewWindowBuilder<'a, Wry, M> {
    if !FRAME_CHECKED_HERE {
        return builder;
    }
    builder
        .on_navigation(move |url| {
            let allowed = app_may_navigate(url, development.as_ref());
            if !allowed {
                refused(url);
            }
            allowed
        })
        .on_new_window(|_url, _features| NewWindowResponse::Deny)
        .on_download(|_webview, _event| false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn address(value: &str) -> Url {
        Url::parse(value).unwrap()
    }

    #[test]
    fn the_app_stays_on_its_own_addresses() {
        for allowed in ["tauri://localhost", "tauri://localhost/", "tauri://localhost/index.html#today", "fnstage://localhost/"] {
            assert!(app_may_navigate(&address(allowed), None), "{allowed}");
        }
        for refused in [
            "https://example.com/",
            "http://127.0.0.1:4317/api/v1/credentials",
            "http://localhost:1420/",
            "tauri://example.com/",
            "tauri://localhost:8080/",
            "tauri://someone@localhost/",
            "fnstage://example.com/",
            "file:///etc/passwd",
            "data:text/html,hello",
            "blob:tauri://localhost/1",
            "about:blank",
            "javascript:alert(1)",
            "ipc://localhost/agent_token",
        ] {
            assert!(!app_may_navigate(&address(refused), None), "{refused}");
        }
    }

    #[test]
    fn only_a_development_build_reaches_its_server() {
        let server = address("http://localhost:1420/");
        assert!(app_may_navigate(&address("http://localhost:1420/#today"), Some(&server)));
        for refused in ["http://localhost:1421/", "https://localhost:1420/", "http://127.0.0.1:1420/", "https://example.com/"] {
            assert!(!app_may_navigate(&address(refused), Some(&server)), "{refused}");
        }
    }

    #[test]
    fn the_document_goes_only_to_the_app_and_only_at_one_address() {
        let served = respond("main", "/");
        assert_eq!(served.status(), StatusCode::OK);
        assert_eq!(served.headers()[header::CONTENT_SECURITY_POLICY].to_str().unwrap(), POLICY.as_str());
        for (webview, path) in [("browser", "/"), ("main", "/index.html"), ("main", "/../secret"), ("main", "")] {
            let refused = respond(webview, path);
            assert_eq!(refused.status(), StatusCode::NOT_FOUND, "{webview} {path}");
            assert!(refused.body().is_empty());
        }
    }

    #[test]
    fn the_policy_leaves_only_the_script_and_the_page_itself() {
        let policy = POLICY.as_str();
        assert!(policy.starts_with("default-src 'none'; script-src 'sha256-"));
        for directive in ["connect-src 'none'", "frame-src 'none'", "form-action 'none'", "base-uri 'none'", "object-src 'none'", "worker-src 'none'", "media-src 'none'", "manifest-src 'none'", "img-src blob:", "font-src data:", "sandbox allow-scripts"] {
            assert!(policy.contains(directive), "{directive}");
        }
        for loosening in ["unsafe-eval", "http:", "https:", "allow-same-origin", "allow-top-navigation", "allow-popups", "allow-forms", "allow-downloads"] {
            assert!(!policy.contains(loosening), "{loosening}");
        }
        assert!(!policy.split("script-src").nth(1).unwrap().split(';').next().unwrap().contains("unsafe-inline"), "the script's hash is the only thing that can run");
    }

    #[test]
    fn the_document_carries_its_fonts_and_loads_nothing() {
        assert_eq!(TEMPLATE.matches(FONTS_PLACE).count(), 1);
        for (family, bytes) in FONTS {
            assert!(DOCUMENT.contains(&format!("font-family:\"{family}\"")), "{family}");
            assert_eq!(&bytes[..4], b"wOF2", "{family}");
        }
        assert!(!DOCUMENT.contains(FONTS_PLACE) && !DOCUMENT.contains(SCRIPT_PLACE));
        let faces = font_faces();
        assert_eq!(faces.matches("url(").count(), FONTS.len());
        assert_eq!(faces.matches("url(data:font/woff2;base64,").count(), FONTS.len(), "fonts come from inside the document");
        // The one address in the script names SVG's namespace, which nothing fetches.
        let words = format!("{TEMPLATE}{}", SCRIPT.replace("http://www.w3.org/2000/svg", ""));
        for address in ["http:", "https:", "src=", "href="] {
            assert!(!words.contains(address), "the document asks for nothing: {address}");
        }
    }

    #[test]
    fn the_document_holds_exactly_the_script_the_policy_names() {
        assert_eq!(TEMPLATE.matches(SCRIPT_PLACE).count(), 1);
        assert_eq!(DOCUMENT.matches(SCRIPT).count(), 1);
        assert!(!SCRIPT.to_ascii_lowercase().contains("</script"), "that would end the script early, and change what the hash covers");
        // Fixed bytes, so what the document holds is what its hash covers.
        let start = DOCUMENT.find("<script>").unwrap() + "<script>".len();
        let end = DOCUMENT.rfind("</script>").unwrap();
        assert_eq!(policy_for(&DOCUMENT[start..end]), *POLICY);
    }

    #[test]
    fn the_frame_can_only_be_loaded_where_the_attacks_have_passed() {
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(config["app"]["security"]["csp"]["frame-src"], "'none'", "every other system stays closed");
        assert_eq!(config["app"]["windows"][0]["create"], false, "the window is made in setup, because that's the only place to give it a guard");
        let mac: Value = serde_json::from_str(include_str!("../tauri.macos.conf.json")).unwrap();
        assert_eq!(mac["app"]["security"]["csp"]["frame-src"], SCHEME.to_string() + ":");
        assert_eq!(mac["app"]["security"]["csp"].as_object().unwrap().len(), 1, "this file opens the frame and changes nothing else");
    }

    /// The check's window has to be held to what the real one is, or passing it says nothing.
    #[test]
    fn the_check_runs_under_the_same_window_policy() {
        let real: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let check: Value = serde_json::from_str(include_str!("../examples/home_frame_check/tauri.conf.json")).unwrap();
        assert_eq!(real["app"]["security"], check["app"]["security"]);
        let real_mac: Value = serde_json::from_str(include_str!("../tauri.macos.conf.json")).unwrap();
        let check_mac: Value = serde_json::from_str(include_str!("../examples/home_frame_check/tauri.macos.conf.json")).unwrap();
        assert_eq!(real_mac, check_mac);
    }
}
