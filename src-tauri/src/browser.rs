//! The page pane: one child webview over the window's Browser view. It shows other people's pages, so
//! it holds no permissions, gets no events, and its storage ends when it closes. Reading mode shows a page's article in
//! a second child webview of the same kind, in the pane's place, and leaves the page itself as it was. It can read the
//! article aloud with the computer's own voice, which the shell speaks itself.

use crate::speech;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::http::{header, Response, StatusCode};
use tauri::webview::{Color, DownloadEvent, NewWindowResponse, PageLoadEvent, PermissionResponse, WebviewBuilder};
use tauri::{AppHandle, Emitter, EventTarget, LogicalPosition, LogicalSize, Manager, WebviewUrl, Wry};
use url::{Host, Url};

pub const PANE: &str = "browser";
/// Reading mode's own view, which takes the pane's place while it shows a page's article.
const READER_VIEW: &str = "reader";
/// Where reading mode's view gets its one document from. See `reader_respond`.
pub const READER_SCHEME: &str = "fnreader";
const APP_WEBVIEW: &str = "main";
const STATE_EVENT: &str = "browser-state";
const MAX_TITLE_CHARS: usize = 300;
const DOWNLOAD_REFUSED: &str = "This page tried to download a file. Open it in your browser to save it.";
const LOCAL_REFUSED: &str = "This page tried to open an address on your own computer or network, which stays closed here.";
const NOT_PUBLIC: &str = "Only public web addresses open here.";
/// How long reading mode waits for a page to answer. A page that's busy longer counts as not ready yet.
const READER_WAIT: Duration = Duration::from_secs(8);
/// The longest answer reading mode reads, as JSON. The script keeps its document well under this.
const READER_MAX_ANSWER: usize = 24 * 1024 * 1024;
/// The most of an article's words reading mode reads aloud, as in reader.js.
const READER_MAX_SPOKEN: usize = 300_000;
/// Reading mode's view loads pictures and nothing else. It runs no scripts, whatever its document holds, because
/// that document came from a page, and the page's own scripts could have had a hand in it.
const READER_POLICY: &str = "default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'; base-uri 'none'; \
     form-action 'none'; frame-ancestors 'none'; sandbox";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageError {
    pub kind: &'static str,
    pub title: &'static str,
    pub detail: &'static str,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageState {
    url: Option<String>,
    title: Option<String>,
    loading: bool,
    notice: Option<String>,
    error: Option<PageError>,
    /// Whether reading mode shows in the pane's place now. Every page that starts loading starts without it.
    reader: bool,
    /// Changes each time a page starts loading, so the window can tell a reload of the same address from the last load.
    load: u64,
    /// Whether the page has an earlier page in this visit, or a later page, to go to. See `back_in_visit`.
    can_go_back: bool,
    can_go_forward: bool,
    /// Whether this system says where the page is in its history. Where it doesn't, the window's arrows move only
    /// places, and the page keeps arrows of its own.
    history_known: bool,
}

impl Default for PageState {
    fn default() -> Self {
        PageState {
            url: None,
            title: None,
            loading: false,
            notice: None,
            error: None,
            reader: false,
            load: 0,
            can_go_back: false,
            can_go_forward: false,
            history_known: HISTORY_KNOWN,
        }
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, Debug, PartialEq, Eq)]
enum LoadOutcome {
    Ignore,
    PolicyInterrupted,
    Error(PageError),
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const PAGE_STOPPED: PageError = PageError {
    kind: "load",
    title: "Page stopped",
    detail: "This page stopped responding. Try again to reload it.",
};

/// Map WebKit / NSURL errors to plain messages without forwarding raw OS or remote text.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn classify_load_error(domain: &str, code: isize) -> LoadOutcome {
    if domain == "NSURLErrorDomain" && code == -999 {
        return LoadOutcome::Ignore;
    }
    if domain == "WebKitErrorDomain" && matches!(code, 102 | 204) {
        return LoadOutcome::PolicyInterrupted;
    }
    let error = match (domain, code) {
        ("NSURLErrorDomain", -1201) => PageError {
            kind: "certificate",
            title: "Certificate error",
            detail: "This site’s security certificate has expired.",
        },
        ("NSURLErrorDomain", -1204) => PageError {
            kind: "certificate",
            title: "Certificate error",
            detail: "This site’s security certificate is not valid yet.",
        },
        ("NSURLErrorDomain", -1202 | -1203) => PageError {
            kind: "certificate",
            title: "Certificate error",
            detail: "This site’s security certificate is not trusted.",
        },
        ("NSURLErrorDomain", -1205 | -1206) => PageError {
            kind: "certificate",
            title: "Certificate error",
            detail: "This site requires a client certificate that is not available here.",
        },
        ("NSURLErrorDomain", -1200 | -1217) => PageError {
            kind: "certificate",
            title: "Certificate error",
            detail: "A secure connection to this site could not be established.",
        },
        ("NSURLErrorDomain", -1009) => PageError {
            kind: "load",
            title: "Page could not be loaded",
            detail: "You appear to be offline.",
        },
        ("NSURLErrorDomain", -1003 | -1006) => PageError {
            kind: "load",
            title: "Page could not be loaded",
            detail: "The server for this address could not be found.",
        },
        ("NSURLErrorDomain", -1004) => PageError {
            kind: "load",
            title: "Page could not be loaded",
            detail: "Could not connect to this server.",
        },
        ("NSURLErrorDomain", -1001) => PageError {
            kind: "load",
            title: "Page could not be loaded",
            detail: "The server took too long to respond.",
        },
        ("NSURLErrorDomain", -1005) => PageError {
            kind: "load",
            title: "Page could not be loaded",
            detail: "The connection to this server was lost.",
        },
        ("NSURLErrorDomain", -1007) => PageError {
            kind: "load",
            title: "Page could not be loaded",
            detail: "This address redirected too many times.",
        },
        ("NSURLErrorDomain", -1000 | -1002) => PageError {
            kind: "load",
            title: "Page could not be loaded",
            detail: "That web address could not be loaded.",
        },
        ("NSURLErrorDomain", -1011 | -1015 | -1016 | -1017) => PageError {
            kind: "load",
            title: "Page could not be loaded",
            detail: "The server returned a response that could not be read.",
        },
        _ => PageError {
            kind: "load",
            title: "Page could not be loaded",
            detail: "This page could not be loaded.",
        },
    };
    LoadOutcome::Error(error)
}

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct PaneBounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl PaneBounds {
    fn valid(&self) -> bool {
        [self.x, self.y, self.width, self.height].iter().all(|value| value.is_finite() && *value >= 0.0)
    }
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PaneAction {
    Back,
    Forward,
    Reload,
}

/// What the window last asked for, because a page can open before or after the Browser view is showing.
#[derive(Default)]
pub struct Pane {
    page: Mutex<PageState>,
    bounds: Mutex<Option<PaneBounds>>,
    /// Serializes `open` so concurrent `browser_open` calls cannot race `add_child` for `PANE`.
    opening: Mutex<()>,
    /// Counts every page that starts loading, and outlives closing the pane, so a load is never mistaken for an earlier one.
    loads: AtomicU64,
    /// The article reading mode shows, as its view's one document.
    reading: Mutex<Option<Reading>>,
    /// Counts every article reading mode shows, so its view never shows one from before.
    articles: AtomicU64,
    /// A look at the page's history is waiting to run. See `check_history`.
    history_check: AtomicBool,
    /// Where in the page's history this visit began. See `back_in_visit`.
    visit: Mutex<Option<usize>>,
    /// Where an arrow last sent the page, and when, until the page gets there. See `after_step`.
    stepped: Mutex<Option<(usize, Instant)>>,
    /// What the voice last started reading of reading mode's article, by the window's number for it.
    listening: Mutex<Option<u64>>,
}

struct Reading {
    id: u64,
    document: String,
    /// The article's words in the parts they're read aloud in. They stay here: the window only learns how many.
    parts: Vec<String>,
}

/// A page starts loading: it has no reading mode yet, and a new number. `apply_bounds` then puts the page back.
fn begin_load(app: &AppHandle, page: &mut PageState) {
    page.reader = false;
    page.load = app.state::<Pane>().loads.fetch_add(1, Ordering::SeqCst) + 1;
    end_reading(app);
}

/// Reading mode has no article any more, and the voice stops if it's still reading it.
fn end_reading(app: &AppHandle) {
    let pane = app.state::<Pane>();
    *pane.reading.lock().unwrap() = None;
    let listening = pane.listening.lock().unwrap().take();
    if let Some(id) = listening {
        let _ = speech::stop_if_saying(app, id);
    }
}

fn is_public_v4(ip: Ipv4Addr) -> bool {
    let [first, second, ..] = ip.octets();
    let shared = first == 100 && (64..128).contains(&second);
    !(ip.is_private() || ip.is_loopback() || ip.is_link_local() || ip.is_broadcast() || ip.is_documentation() || ip.is_unspecified() || ip.is_multicast() || shared || first == 0 || first >= 240)
}

fn is_public_v6(ip: Ipv6Addr) -> bool {
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_public_v4(mapped);
    }
    let first = ip.segments()[0];
    let unique_local = first & 0xfe00 == 0xfc00;
    let link_local = first & 0xffc0 == 0xfe80;
    !(ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() || unique_local || link_local)
}

/// By name only, so a public name that resolves to a local address still loads. The server's exact
/// Host and Origin checks are what guard it then. This covers the app's own origins, such as
/// `http://tauri.localhost` on Windows and the development address.
fn is_public_host(url: &Url) -> bool {
    match url.host() {
        Some(Host::Ipv4(ip)) => is_public_v4(ip),
        Some(Host::Ipv6(ip)) => is_public_v6(ip),
        Some(Host::Domain(name)) => {
            let name = name.trim_end_matches('.').to_ascii_lowercase();
            let tail = name.rsplit('.').next().unwrap_or_default();
            name.contains('.') && !matches!(tail, "localhost" | "local" | "internal" | "home" | "lan" | "test" | "invalid" | "arpa")
        }
        None => false,
    }
}

fn is_public_page(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https") && url.username().is_empty() && url.password().is_none() && is_public_host(url)
}

/// What a person typed or a link held. A bare name becomes https.
pub fn page_address(value: &str) -> Result<Url, String> {
    let value = value.trim();
    let written = if value.contains("://") { value.to_string() } else { format!("https://{value}") };
    let url = Url::parse(&written).map_err(|_| "That is not a web address.".to_string())?;
    if is_public_page(&url) {
        Ok(url)
    } else {
        Err(NOT_PUBLIC.to_string())
    }
}

/// Runs for every frame on macOS, so it also has to pass what frames load by themselves. Everything else
/// stays closed, which is what keeps a page from reaching `tauri:`, `ipc:`, or `file:` addresses.
fn may_navigate(url: &Url) -> bool {
    match url.scheme() {
        "http" | "https" => is_public_page(url),
        "about" => matches!(url.path(), "blank" | "srcdoc"),
        "blob" | "data" => true,
        _ => false,
    }
}

fn publish(app: &AppHandle, change: impl FnOnce(&mut PageState)) {
    let pane = app.state::<Pane>();
    let state = {
        let mut page = pane.page.lock().unwrap();
        change(&mut page);
        page.clone()
    };
    let _ = app.emit_to(EventTarget::webview_window(APP_WEBVIEW), STATE_EVENT, state);
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn record_load_failure(app: &AppHandle, domain: &str, code: isize, failing_url: Option<String>) {
    match classify_load_error(domain, code) {
        LoadOutcome::Ignore => {}
        LoadOutcome::PolicyInterrupted => {
            publish(app, |page| page.loading = false);
        }
        LoadOutcome::Error(error) => {
            publish(app, |page| {
                if let Some(url) = failing_url {
                    page.url = Some(url);
                }
                page.loading = false;
                page.error = Some(error);
            });
            let _ = apply_bounds(app);
        }
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn record_page_stopped(app: &AppHandle) {
    publish(app, |page| {
        page.loading = false;
        page.error = Some(PAGE_STOPPED);
    });
    let _ = apply_bounds(app);
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use block2::Block;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObject, ProtocolObject};
    use objc2::{define_class, msg_send, sel, DeclaredClass, MainThreadOnly};
    use objc2_foundation::{MainThreadMarker, NSError, NSObjectProtocol, NSString};
    use objc2_web_kit::{
        WKDownload, WKNavigation, WKNavigationAction, WKNavigationActionPolicy, WKNavigationDelegate,
        WKNavigationResponse, WKNavigationResponsePolicy, WKWebView,
    };

    const OBJC_ASSOCIATION_RETAIN_NONATOMIC: usize = 1;
    static DELEGATE_KEY: u8 = 0;

    extern "C" {
        fn objc_setAssociatedObject(
            object: *mut AnyObject,
            key: *const std::ffi::c_void,
            value: *mut AnyObject,
            policy: usize,
        );
    }

    struct DelegateIvars {
        inner: Retained<ProtocolObject<dyn WKNavigationDelegate>>,
        app: AppHandle,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[ivars = DelegateIvars]
        struct BrowserNavigationDelegate;

        unsafe impl NSObjectProtocol for BrowserNavigationDelegate {}

        unsafe impl WKNavigationDelegate for BrowserNavigationDelegate {
            #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
            unsafe fn navigation_policy(
                &self,
                webview: &WKWebView,
                action: &WKNavigationAction,
                handler: &Block<dyn Fn(WKNavigationActionPolicy)>,
            ) {
                let inner = &self.ivars().inner;
                if inner.respondsToSelector(sel!(webView:decidePolicyForNavigationAction:decisionHandler:)) {
                    inner.webView_decidePolicyForNavigationAction_decisionHandler(webview, action, handler);
                } else {
                    handler.call((WKNavigationActionPolicy::Cancel,));
                }
            }

            #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
            unsafe fn navigation_policy_response(
                &self,
                webview: &WKWebView,
                response: &WKNavigationResponse,
                handler: &Block<dyn Fn(WKNavigationResponsePolicy)>,
            ) {
                let inner = &self.ivars().inner;
                if inner.respondsToSelector(sel!(webView:decidePolicyForNavigationResponse:decisionHandler:)) {
                    inner.webView_decidePolicyForNavigationResponse_decisionHandler(webview, response, handler);
                } else {
                    handler.call((WKNavigationResponsePolicy::Cancel,));
                }
            }

            #[unsafe(method(webView:didStartProvisionalNavigation:))]
            unsafe fn did_start_provisional(
                &self,
                webview: &WKWebView,
                navigation: Option<&WKNavigation>,
            ) {
                let inner = &self.ivars().inner;
                if inner.respondsToSelector(sel!(webView:didStartProvisionalNavigation:)) {
                    inner.webView_didStartProvisionalNavigation(webview, navigation);
                }
                if let Some(url) = public_webview_url(webview) {
                    let app = &self.ivars().app;
                    publish(app, |page| {
                        page.url = Some(url);
                        page.loading = true;
                        page.notice = None;
                        page.error = None;
                        begin_load(app, page);
                    });
                    let _ = apply_bounds(&self.ivars().app);
                }
            }

            #[unsafe(method(webView:didCommitNavigation:))]
            unsafe fn did_commit(
                &self,
                webview: &WKWebView,
                navigation: Option<&WKNavigation>,
            ) {
                let inner = &self.ivars().inner;
                if inner.respondsToSelector(sel!(webView:didCommitNavigation:)) {
                    inner.webView_didCommitNavigation(webview, navigation);
                }
                // The page's history has its new place once a page commits, well before it finishes loading.
                check_history(&self.ivars().app);
            }

            #[unsafe(method(webView:didFinishNavigation:))]
            unsafe fn did_finish(
                &self,
                webview: &WKWebView,
                navigation: Option<&WKNavigation>,
            ) {
                let inner = &self.ivars().inner;
                if inner.respondsToSelector(sel!(webView:didFinishNavigation:)) {
                    inner.webView_didFinishNavigation(webview, navigation);
                }
            }

            #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
            unsafe fn did_fail_provisional(
                &self,
                _webview: &WKWebView,
                _navigation: Option<&WKNavigation>,
                error: &NSError,
            ) {
                report_error(&self.ivars().app, error);
            }

            #[unsafe(method(webView:didFailNavigation:withError:))]
            unsafe fn did_fail(
                &self,
                _webview: &WKWebView,
                _navigation: Option<&WKNavigation>,
                error: &NSError,
            ) {
                report_error(&self.ivars().app, error);
            }

            #[unsafe(method(webView:navigationAction:didBecomeDownload:))]
            unsafe fn download_action(
                &self,
                webview: &WKWebView,
                action: &WKNavigationAction,
                download: &WKDownload,
            ) {
                let inner = &self.ivars().inner;
                if inner.respondsToSelector(sel!(webView:navigationAction:didBecomeDownload:)) {
                    inner.webView_navigationAction_didBecomeDownload(webview, action, download);
                }
            }

            #[unsafe(method(webView:navigationResponse:didBecomeDownload:))]
            unsafe fn download_response(
                &self,
                webview: &WKWebView,
                response: &WKNavigationResponse,
                download: &WKDownload,
            ) {
                let inner = &self.ivars().inner;
                if inner.respondsToSelector(sel!(webView:navigationResponse:didBecomeDownload:)) {
                    inner.webView_navigationResponse_didBecomeDownload(webview, response, download);
                }
            }

            #[unsafe(method(webViewWebContentProcessDidTerminate:))]
            unsafe fn process_terminated(&self, webview: &WKWebView) {
                let inner = &self.ivars().inner;
                if inner.respondsToSelector(sel!(webViewWebContentProcessDidTerminate:)) {
                    inner.webViewWebContentProcessDidTerminate(webview);
                }
                record_page_stopped(&self.ivars().app);
            }
        }
    );

    impl BrowserNavigationDelegate {
        fn new(
            inner: Retained<ProtocolObject<dyn WKNavigationDelegate>>,
            app: AppHandle,
            mtm: MainThreadMarker,
        ) -> Retained<Self> {
            let this = mtm.alloc::<Self>().set_ivars(DelegateIvars { inner, app });
            unsafe { msg_send![super(this), init] }
        }
    }

    fn public_webview_url(webview: &WKWebView) -> Option<String> {
        let url = unsafe { webview.URL() }?;
        let text = url.absoluteString()?.to_string();
        Url::parse(&text).ok().filter(is_public_page).map(|parsed| parsed.to_string())
    }

    fn failing_url(error: &NSError) -> Option<String> {
        let key = NSString::from_str("NSErrorFailingURLStringKey");
        let value = error.userInfo().objectForKey(&key)?;
        let text = value.downcast_ref::<NSString>()?.to_string();
        Url::parse(&text).ok().filter(is_public_page).map(|parsed| parsed.to_string())
    }

    fn report_error(app: &AppHandle, error: &NSError) {
        let domain = error.domain().to_string();
        let code = error.code();
        record_load_failure(app, &domain, code, failing_url(error));
    }

    /// Where the page is in its history. Never asked from one of the webview's own callbacks: see `check_history`.
    pub(super) fn history(webview: &tauri::Webview<Wry>) -> Option<History> {
        let (sent, answer) = std::sync::mpsc::channel();
        webview
            .with_webview(move |platform| {
                let wk = unsafe { &*platform.inner().cast::<WKWebView>() };
                let history = unsafe {
                    History { back: wk.canGoBack(), forward: wk.canGoForward(), index: Some(wk.backForwardList().backList().count()) }
                };
                let _ = sent.send(history);
            })
            .ok()?;
        answer.recv_timeout(HISTORY_WAIT).ok()
    }

    /// Wrap wry's navigation delegate on this child webview so load and certificate errors surface instead of a blank pane.
    pub(super) fn attach_error_delegate(app: &AppHandle, webview: &tauri::Webview<Wry>) {
        let handle = app.clone();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let scheduled = webview.with_webview(move |platform| {
            unsafe {
                if let Some(mtm) = MainThreadMarker::new() {
                    let wk = &*platform.inner().cast::<WKWebView>();
                    if let Some(inner) = wk.navigationDelegate() {
                        let proxy = BrowserNavigationDelegate::new(inner, handle, mtm);
                        let protocol: &ProtocolObject<dyn WKNavigationDelegate> = ProtocolObject::from_ref(&*proxy);
                        wk.setNavigationDelegate(Some(protocol));
                        objc_setAssociatedObject(
                            platform.inner().cast::<AnyObject>(),
                            (&raw const DELEGATE_KEY).cast(),
                            Retained::as_ptr(&proxy) as *mut AnyObject,
                            OBJC_ASSOCIATION_RETAIN_NONATOMIC,
                        );
                    }
                }
            }
            let _ = done_tx.send(());
        });
        if scheduled.is_ok() {
            let _ = done_rx.recv_timeout(std::time::Duration::from_secs(2));
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod macos {
    use super::*;
    pub(super) fn attach_error_delegate(_app: &AppHandle, _webview: &tauri::Webview<Wry>) {}
}

/// How long a look at the page's history waits for the webview to answer.
const HISTORY_WAIT: Duration = Duration::from_secs(1);
/// How long after a page moves its history is looked at. A link to a place on the same page loads nothing, so this is
/// how it gets seen, and the moves close together are looked at once.
const HISTORY_SETTLE: Duration = Duration::from_millis(150);

/// What the page's webview says of its history. `index` is how many pages are behind the one showing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct History {
    back: bool,
    forward: bool,
    index: Option<usize>,
}

/// The systems where the shell can ask. Elsewhere (Windows) the page keeps arrows of its own, which are always on.
const HISTORY_KNOWN: bool = cfg!(any(target_os = "macos", target_os = "linux"));

#[cfg(target_os = "macos")]
fn page_history(webview: &tauri::Webview<Wry>) -> Option<History> {
    macos::history(webview)
}

#[cfg(target_os = "linux")]
fn page_history(webview: &tauri::Webview<Wry>) -> Option<History> {
    use webkit2gtk::{BackForwardListExt, WebViewExt};
    let (sent, answer) = std::sync::mpsc::channel();
    webview
        .with_webview(move |platform| {
            let page = platform.inner();
            let index = page.back_forward_list().map(|list| list.back_list().len());
            let _ = sent.send(History { back: page.can_go_back(), forward: page.can_go_forward(), index });
        })
        .ok()?;
    answer.recv_timeout(HISTORY_WAIT).ok()
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn page_history(_webview: &tauri::Webview<Wry>) -> Option<History> {
    Some(History { back: true, forward: true, index: None })
}

/// How long a step the page hasn't taken yet still counts. A page that isn't kept goes back over the network.
const STEP_WAIT: Duration = Duration::from_secs(5);

/// The page's history as the next arrow should see it. The page only moves once it has the page it's going to, so a
/// step it hasn't taken yet still counts, and two quick presses never both go from one page, or out of the visit.
fn after_step(history: History, stepped: Option<usize>) -> History {
    match (history.index, stepped) {
        (Some(index), Some(target)) if index != target => {
            History { back: target > 0, forward: history.forward || target < index, index: Some(target) }
        }
        _ => history,
    }
}

/// Where an arrow sent the page, while it still counts.
fn stepped(pane: &Pane) -> Option<usize> {
    let mut stepped = pane.stepped.lock().unwrap();
    if stepped.is_some_and(|(_, at)| at.elapsed() >= STEP_WAIT) {
        *stepped = None;
    }
    stepped.map(|(target, _)| target)
}

/// Whether Back has a page of this visit to go to. A page opened from somewhere else in the app starts a visit, so Back
/// from its first page goes back to where it was opened, and never to an older page the pane happened to hold.
fn back_in_visit(history: History, visit: Option<usize>) -> bool {
    history.back
        && match (history.index, visit) {
            (Some(index), Some(start)) => index > start,
            _ => true,
        }
}

/// Where the visit began, looked at again once a load is over. The page itself may have gone back past it, and an
/// address that was already showing loads in its place instead of adding a page, so the visit begins where the page is.
fn settle_visit(visit: Option<usize>, index: Option<usize>, loading: bool) -> Option<usize> {
    match (visit, index) {
        (Some(start), Some(index)) if !loading && index < start => Some(index),
        _ => visit,
    }
}

/// Looks again at whether the page can go back or forward, a moment after it moved, and tells the window if that
/// changed. It runs on a thread of its own, because asking the webview from one of its own callbacks could run inside
/// the work that called it. `None` from the webview, as when it closed meanwhile, changes nothing. A page can also move
/// its history without loading or changing its title, so the window asks again when a pointer reaches the page's bar.
pub fn check_history(app: &AppHandle) {
    if app.state::<Pane>().history_check.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(HISTORY_SETTLE);
        app.state::<Pane>().history_check.store(false, Ordering::SeqCst);
        let Some(webview) = app.get_webview(PANE) else { return };
        let Some(history) = page_history(&webview) else { return };
        // The pane may have closed while the webview answered, and a closed pane has nowhere to go.
        if app.get_webview(PANE).is_none() {
            return;
        }
        let pane = app.state::<Pane>();
        let loading = pane.page.lock().unwrap().loading;
        if history.index.is_some() && history.index == stepped(&pane) {
            *pane.stepped.lock().unwrap() = None;
        }
        let history = after_step(history, stepped(&pane));
        let visit = {
            let mut visit = pane.visit.lock().unwrap();
            *visit = settle_visit(*visit, history.index, loading);
            *visit
        };
        let (back, forward) = (back_in_visit(history, visit), history.forward);
        let same = {
            let page = pane.page.lock().unwrap();
            page.can_go_back == back && page.can_go_forward == forward
        };
        if !same {
            publish(&app, |page| {
                page.can_go_back = back;
                page.can_go_forward = forward;
            });
        }
    });
}

fn pane_builder(app: &AppHandle) -> WebviewBuilder<Wry> {
    let (on_navigation, on_new_window, on_download, on_load, on_title) = (app.clone(), app.clone(), app.clone(), app.clone(), app.clone());
    WebviewBuilder::new(PANE, WebviewUrl::External(Url::parse("about:blank").expect("about:blank is valid")))
        // Its own storage, kept in memory, so nothing a page stores reaches the app window or outlives the pane.
        .incognito(true)
        .disable_drag_drop_handler()
        // A page can still fetch the app's own scheme. This pane has no use for what the app ships there.
        .on_web_resource_request(|_request, response| {
            *response.status_mut() = StatusCode::FORBIDDEN;
            *response.body_mut() = Cow::Borrowed(&[]);
        })
        .on_navigation(move |url| {
            let allowed = may_navigate(url);
            if !allowed && matches!(url.scheme(), "http" | "https") {
                publish(&on_navigation, |page| page.notice = Some(LOCAL_REFUSED.to_string()));
            }
            if allowed {
                check_history(&on_navigation);
            }
            allowed
        })
        // There are no other windows, so a new one becomes the next page here.
        .on_new_window(move |url, _features| {
            if is_public_page(&url) {
                if let Some(webview) = on_new_window.get_webview(PANE) {
                    let _ = webview.navigate(url);
                }
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_webview, event| {
            if matches!(event, DownloadEvent::Requested { .. }) {
                publish(&on_download, |page| page.notice = Some(DOWNLOAD_REFUSED.to_string()));
            }
            false
        })
        .on_permission_request(|_webview, _kind| PermissionResponse::Deny)
        .on_page_load(move |_webview, payload| {
            if !is_public_page(payload.url()) {
                return;
            }
            let (url, event) = (payload.url().to_string(), payload.event());
            publish(&on_load, |page| {
                page.url = Some(url);
                page.loading = matches!(event, PageLoadEvent::Started);
                if page.loading {
                    page.notice = None;
                    page.error = None;
                    begin_load(&on_load, page);
                }
            });
            if matches!(event, PageLoadEvent::Started) {
                let _ = apply_bounds(&on_load);
            }
            check_history(&on_load);
        })
        .on_document_title_changed(move |webview, title| {
            // A page that changes address without loading also changes its title, usually.
            let url = webview.url().ok().filter(is_public_page).map(|url| url.to_string());
            if url.is_none() && title.is_empty() {
                return;
            }
            publish(&on_title, |page| {
                page.title = Some(title.chars().take(MAX_TITLE_CHARS).collect());
                if url.is_some() {
                    page.url = url;
                }
            });
            check_history(&on_title);
        })
}

/// Shows the page, or reading mode in its place, where the window last asked, or hides both. Reading mode's view ends
/// here once the page has none, so it never outlasts the article it was made for.
fn apply_bounds(app: &AppHandle) -> Result<(), String> {
    let reader = app.get_webview(READER_VIEW);
    let Some(webview) = app.get_webview(PANE) else {
        if let Some(reader) = reader {
            let _ = reader.close();
        }
        return Ok(());
    };
    let pane = app.state::<Pane>();
    let (has_error, reading) = {
        let page = pane.page.lock().unwrap();
        (page.error.is_some(), page.reader)
    };
    let reader = match reader {
        Some(reader) if !reading => {
            let _ = reader.close();
            None
        }
        reader => reader,
    };
    let bounds = *pane.bounds.lock().unwrap();
    let placed = match (bounds, reader) {
        (Some(bounds), Some(reader)) if !has_error => place_view(&reader, bounds).and_then(|()| webview.hide()),
        (Some(bounds), None) if !has_error => place_view(&webview, bounds),
        (_, reader) => {
            if let Some(reader) = reader {
                let _ = reader.hide();
            }
            webview.hide()
        }
    };
    placed.map_err(|_| "Could not show the page.".to_string())
}

fn place_view(view: &tauri::Webview<Wry>, bounds: PaneBounds) -> tauri::Result<()> {
    view.set_position(LogicalPosition::new(bounds.x, bounds.y))
        .and_then(|()| view.set_size(LogicalSize::new(bounds.width, bounds.height)))
        .and_then(|()| view.show())
}

#[derive(Debug, PartialEq, Eq)]
enum ErrorNavAction {
    RestorePrevious(String),
    Reopen(String),
    Delegate,
}

/// Decides how Back/Forward/Reload behave while an error overlay is shown.
/// Never wipes the error speculatively before history navigation, because empty history is a no-op
/// and real navigation clears `page.error` on `didStartProvisionalNavigation` / `PageLoadEvent::Started`.
fn plan_error_navigation(action: PaneAction, current_url: Option<&str>, webview_url: Option<String>) -> ErrorNavAction {
    match action {
        PaneAction::Reload => match current_url {
            Some(url) => ErrorNavAction::Reopen(url.to_string()),
            None => ErrorNavAction::Delegate,
        },
        PaneAction::Back => match webview_url {
            Some(previous) if current_url != Some(previous.as_str()) => ErrorNavAction::RestorePrevious(previous),
            _ => ErrorNavAction::Delegate,
        },
        PaneAction::Forward => ErrorNavAction::Delegate,
    }
}

/// Opens a page in the pane. One opened from somewhere else in the app starts a visit, and an address typed in the
/// page's own bar, or the page tried again, `continues` the one it's in.
pub fn open(app: &AppHandle, value: &str, continues: bool) -> Result<PageState, String> {
    let url = page_address(value)?;
    let pane = app.state::<Pane>();
    let _opening = pane.opening.lock().unwrap();
    let existing = app.get_webview(PANE);
    *pane.stepped.lock().unwrap() = None;
    if existing.is_none() || !continues {
        // A new page goes after the one showing, and drops any ahead of it.
        let start = match &existing {
            Some(webview) => page_history(webview).and_then(|history| history.index).map(|index| index + 1),
            None => HISTORY_KNOWN.then_some(0),
        };
        *pane.visit.lock().unwrap() = start;
    }
    publish(app, |page| {
        page.url = Some(url.to_string());
        page.title = None;
        page.loading = true;
        page.notice = None;
        page.error = None;
        begin_load(app, page);
    });
    let outcome: Result<(), String> = (|| {
        if let Some(webview) = existing {
            webview.navigate(url).map_err(|_| "Could not open that page.".to_string())?;
        } else {
            let window = app.get_window(APP_WEBVIEW).ok_or("The app window is not open.")?;
            let webview = window
                .add_child(pane_builder(app), LogicalPosition::new(0.0, 0.0), LogicalSize::new(1.0, 1.0))
                .map_err(|_| "Could not open that page.".to_string())?;
            macos::attach_error_delegate(app, &webview);
            webview.navigate(url).map_err(|_| "Could not open that page.".to_string())?;
        }
        apply_bounds(app)?;
        Ok(())
    })();
    if let Err(error) = outcome {
        publish(app, |page| page.loading = false);
        return Err(error);
    }
    Ok(state(app))
}

/// Native webviews sit above the window's own content, so the window hides this for anything that has to show.
pub fn place(app: &AppHandle, bounds: Option<PaneBounds>) -> Result<(), String> {
    if bounds.is_some_and(|bounds| !bounds.valid()) {
        return Err("Those bounds are not valid.".to_string());
    }
    *app.state::<Pane>().bounds.lock().unwrap() = bounds;
    apply_bounds(app)?;
    if bounds.is_none() {
        // Otherwise the keyboard stays with a page nobody can see.
        if let Some(main) = app.get_webview(APP_WEBVIEW) {
            let _ = main.set_focus();
        }
    }
    Ok(())
}

/// Moves the page, and says whether it did. Back from the first page of a visit, or Forward with nothing ahead, leaves
/// the page where it is, for the window to go back to where the page was opened, or on to the next place.
pub fn go(app: &AppHandle, action: PaneAction) -> Result<bool, String> {
    let Some(webview) = app.get_webview(PANE) else { return Ok(false) };
    let current = state(app);
    if current.error.is_some() {
        let webview_url = webview.url().ok().filter(is_public_page).map(|u| u.to_string());
        match plan_error_navigation(action, current.url.as_deref(), webview_url) {
            ErrorNavAction::Reopen(url) => return open(app, &url, true).map(|_| true),
            ErrorNavAction::RestorePrevious(previous) => {
                publish(app, |page| {
                    page.url = Some(previous);
                    page.loading = false;
                    page.error = None;
                });
                check_history(app);
                return apply_bounds(app).map(|()| true);
            }
            ErrorNavAction::Delegate => {}
        }
    }
    if matches!(action, PaneAction::Reload) {
        return webview.reload().map(|()| true).map_err(|_| "Could not do that on this page.".to_string());
    }
    let back = matches!(action, PaneAction::Back);
    let pane = app.state::<Pane>();
    let visit = *pane.visit.lock().unwrap();
    let Some(now) = page_history(&webview) else { return Ok(false) };
    let history = after_step(now, stepped(&pane));
    if !(if back { back_in_visit(history, visit) } else { history.forward }) {
        return Ok(false);
    }
    let target = history.index.map(|index| if back { index.saturating_sub(1) } else { index + 1 });
    *pane.stepped.lock().unwrap() = target.map(|target| (target, Instant::now()));
    // A step within the same page loads nothing, so nothing else would look.
    check_history(app);
    webview.eval(step_script(back, now.index, target)).map(|()| true).map_err(|_| "Could not do that on this page.".to_string())
}

/// Goes from where the page is to where the arrows sent it, so a press before the last step landed adds to that step
/// instead of starting it again from the same page.
fn step_script(back: bool, index: Option<usize>, target: Option<usize>) -> String {
    match (index, target) {
        (Some(index), Some(target)) => format!("history.go({})", target as i64 - index as i64),
        _ if back => "history.back()".to_string(),
        _ => "history.forward()".to_string(),
    }
}

/// Ends the page and everything it stored, including any sign-in.
pub fn close(app: &AppHandle) {
    if let Some(reader) = app.get_webview(READER_VIEW) {
        let _ = reader.close();
    }
    end_reading(app);
    *app.state::<Pane>().visit.lock().unwrap() = None;
    *app.state::<Pane>().stepped.lock().unwrap() = None;
    if let Some(webview) = app.get_webview(PANE) {
        let _ = webview.close();
    }
    publish(app, |page| *page = PageState::default());
    if let Some(main) = app.get_webview(APP_WEBVIEW) {
        let _ = main.set_focus();
    }
}

pub fn state(app: &AppHandle) -> PageState {
    app.state::<Pane>().page.lock().unwrap().clone()
}

// Reading mode: one fixed script, shipped in the app, that the shell runs in the page. It finds the article in a copy of
// the page as the person sees it, without changing the page, and answers with a document for it. That document goes to
// reading mode's own view, which takes the pane's place and runs no scripts, and nowhere else: not the window, not the
// core, not a model. See `reader/reader.js`.

const READER_WRAP: &str = include_str!("../reader/wrap.js");
const READABILITY: &str = include_str!("../reader/Readability.js");
const READERABLE: &str = include_str!("../reader/Readability-readerable.js");
const READER: &str = include_str!("../reader/reader.js");
const ARGS_PLACE: &str = "/*ARGS*/";

/// The script before and after the arguments it's called with.
static READER_SCRIPT: LazyLock<(String, String)> = LazyLock::new(|| {
    let whole = READER_WRAP.replace("/*READABILITY*/", READABILITY).replace("/*READERABLE*/", READERABLE).replace("/*READER*/", READER);
    let (before, after) = whole.split_once(ARGS_PLACE).expect("reader/wrap.js has a place for its arguments");
    (before.to_string(), after.to_string())
});

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ReaderAction {
    Show,
    Hide,
    Check,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ReaderFont {
    System,
    Serif,
    Rounded,
    Mono,
}

/// The window's own look, which reading mode follows: its colors, font, and text size.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReaderLook {
    background: String,
    text: String,
    muted: String,
    link: String,
    sunk: String,
    font: ReaderFont,
    size: u16,
    dark: bool,
}

impl ReaderLook {
    fn valid(&self) -> bool {
        let hex = |value: &str| value.len() == 7 && value.starts_with('#') && value[1..].bytes().all(|byte| byte.is_ascii_hexdigit());
        [&self.background, &self.text, &self.muted, &self.link, &self.sunk].iter().all(|value| hex(value)) && (50..=300).contains(&self.size)
    }

    /// Reading mode's view starts in the article's own background, so it doesn't flash white in the dark.
    fn background_color(&self) -> Option<Color> {
        let channel = |at: usize| u8::from_str_radix(self.background.get(at..at + 2)?, 16).ok();
        Some(Color(channel(1)?, channel(3)?, channel(5)?, 255))
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReaderOutcome {
    Shown,
    Hidden,
    NoArticle,
    NotReady,
    /// The page puts something in front of its article, such as a request to allow ads, so it stays as it is.
    AsksFirst,
}

#[derive(Serialize)]
struct ReaderCall<'a> {
    action: &'static str,
    expected: &'a str,
    look: &'a ReaderLook,
    auto: bool,
}

fn reader_script(call: &ReaderCall) -> Result<String, String> {
    let args = serde_json::to_string(call).map_err(|_| "Could not start reading mode.".to_string())?;
    let (before, after) = &*READER_SCRIPT;
    Ok(format!("{before}{args}{after}"))
}

#[derive(Debug, PartialEq, Eq)]
enum ReaderAnswer {
    Article { document: String, spoken: String },
    NotReady,
    AsksFirst,
    NoArticle,
}

/// The page's answer is JSON it could have tampered with. Only an article, or one of two numbers, means anything. An
/// article is its words to read aloud, a NUL, and its document, which is only ever shown in reading mode's view, which
/// runs no scripts. The words are only ever read aloud by the computer's own voice.
fn reader_answer(answer: &str) -> ReaderAnswer {
    if answer.len() > READER_MAX_ANSWER {
        return ReaderAnswer::NoArticle;
    }
    match serde_json::from_str::<serde_json::Value>(answer.trim()) {
        Ok(serde_json::Value::String(article)) => match article.split_once('\0') {
            Some((spoken, document)) if document.starts_with("<!DOCTYPE html>") => {
                ReaderAnswer::Article { document: document.to_string(), spoken: spoken.chars().take(READER_MAX_SPOKEN).collect() }
            }
            _ => ReaderAnswer::NoArticle,
        },
        Ok(serde_json::Value::Number(number)) if number.as_i64() == Some(2) => ReaderAnswer::NotReady,
        Ok(serde_json::Value::Number(number)) if number.as_i64() == Some(4) => ReaderAnswer::AsksFirst,
        _ => ReaderAnswer::NoArticle,
    }
}

/// Reading mode's address for one article. Windows serves an app's own schemes over `http`.
fn reader_address(id: u64) -> Url {
    let address = if cfg!(windows) { format!("http://{READER_SCHEME}.localhost/{id}") } else { format!("{READER_SCHEME}://localhost/{id}") };
    Url::parse(&address).expect("reading mode's address is valid")
}

fn is_reader_address(url: &Url) -> bool {
    let (scheme, host) = if cfg!(windows) { ("http", format!("{READER_SCHEME}.localhost")) } else { (READER_SCHEME, "localhost".to_string()) };
    url.scheme() == scheme && url.host_str() == Some(host.as_str()) && url.port().is_none() && url.username().is_empty() && url.password().is_none()
}

/// Serves the article reading mode shows now, to its own view alone, with the policy that keeps scripts out of it.
pub fn reader_respond(app: &AppHandle, webview: &str, path: &str) -> Response<Cow<'static, [u8]>> {
    let document = (webview == READER_VIEW)
        .then(|| app.state::<Pane>().reading.lock().unwrap().as_ref().filter(|reading| path == format!("/{}", reading.id)).map(|reading| reading.document.clone()))
        .flatten();
    let response = Response::builder().header(header::CACHE_CONTROL, "no-store");
    match document {
        Some(document) => response
            .status(StatusCode::OK)
            // Without a charset, which WebKitGTK takes as part of the type and then won't show. The document says it.
            .header(header::CONTENT_TYPE, "text/html")
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
            .header(header::REFERRER_POLICY, "no-referrer")
            .header(header::CONTENT_SECURITY_POLICY, READER_POLICY)
            .body(Cow::Owned(document.into_bytes())),
        None => response.status(StatusCode::NOT_FOUND).body(Cow::Borrowed(&[][..])),
    }
    .expect("these headers are all valid")
}

/// A link in reading mode takes the page itself there, as a click on the page would, and the page comes back.
fn follow_link(app: &AppHandle, url: &Url) {
    if is_public_page(url) {
        if let Some(webview) = app.get_webview(PANE) {
            let _ = webview.navigate(url.clone());
        }
    }
}

fn reader_builder(app: &AppHandle, address: Url, look: &ReaderLook) -> Result<WebviewBuilder<Wry>, String> {
    let (on_navigation, on_new_window) = (app.clone(), app.clone());
    let builder = WebviewBuilder::new(READER_VIEW, WebviewUrl::CustomProtocol(address));
    // On Linux, Tauri gives an app's own schemes to each storage only once, and never to a private one, so there the
    // view gets storage of its own, apart from the window's. It runs no scripts, so all that could land there is a
    // picture's cookie.
    let builder = if cfg!(target_os = "linux") {
        let folder = app.path().app_cache_dir().map_err(|_| "Could not show reading mode.".to_string())?.join("reading-mode");
        builder.data_directory(folder)
    } else {
        builder.incognito(true)
    };
    let builder = builder
        .disable_drag_drop_handler()
        .on_web_resource_request(|_request, response| {
            *response.status_mut() = StatusCode::FORBIDDEN;
            *response.body_mut() = Cow::Borrowed(&[]);
        })
        .on_navigation(move |url| {
            if is_reader_address(url) {
                return true;
            }
            follow_link(&on_navigation, url);
            false
        })
        .on_new_window(move |url, _features| {
            follow_link(&on_new_window, &url);
            NewWindowResponse::Deny
        })
        .on_download(|_webview, _event| false)
        .on_permission_request(|_webview, _kind| PermissionResponse::Deny);
    Ok(match look.background_color() {
        Some(color) => builder.background_color(color),
        None => builder,
    })
}

/// Puts an article in reading mode's view, made the first time, and the view in the page's place.
fn show_reading(app: &AppHandle, document: String, spoken: &str, look: &ReaderLook) -> Result<(), String> {
    let pane = app.state::<Pane>();
    let id = pane.articles.fetch_add(1, Ordering::SeqCst) + 1;
    *pane.reading.lock().unwrap() = Some(Reading { id, document, parts: speech::parts(spoken) });
    let address = reader_address(id);
    let shown = (|| match app.get_webview(READER_VIEW) {
        Some(reader) => {
            let _ = reader.set_background_color(look.background_color());
            reader.navigate(address).map(|()| reader).map_err(|_| "Could not show reading mode.".to_string())
        }
        None => {
            let window = app.get_window(APP_WEBVIEW).ok_or("The app window is not open.")?;
            window
                .add_child(reader_builder(app, address, look)?, LogicalPosition::new(0.0, 0.0), LogicalSize::new(1.0, 1.0))
                .map_err(|_| "Could not show reading mode.".to_string())
        }
    })();
    let reader = match shown {
        Ok(reader) => reader,
        Err(error) => {
            end_reading(app);
            return Err(error);
        }
    };
    publish(app, |page| page.reader = true);
    apply_bounds(app)?;
    if pane.bounds.lock().unwrap().is_some() {
        let _ = reader.set_focus();
    }
    Ok(())
}

/// Puts the page back, which was never changed, as it was and where it was.
fn stop_reading(app: &AppHandle) -> Result<(), String> {
    end_reading(app);
    publish(app, |page| page.reader = false);
    apply_bounds(app)?;
    if app.state::<Pane>().bounds.lock().unwrap().is_some() {
        if let Some(webview) = app.get_webview(PANE) {
            let _ = webview.set_focus();
        }
    }
    Ok(())
}

/// Shows the open page in reading mode, shows the page again, or says which is showing. `auto` is when the person's
/// setting asked for it rather than the person, so a page that only looks a little like an article is left alone.
pub async fn reader(app: &AppHandle, action: ReaderAction, look: Option<ReaderLook>, auto: bool) -> Result<ReaderOutcome, String> {
    match action {
        ReaderAction::Check => {
            let shown = state(app).reader && app.get_webview(READER_VIEW).is_some();
            return Ok(if shown { ReaderOutcome::Shown } else { ReaderOutcome::Hidden });
        }
        ReaderAction::Hide => {
            stop_reading(app)?;
            return Ok(ReaderOutcome::Hidden);
        }
        ReaderAction::Show => {}
    }
    let Some(look) = look.filter(ReaderLook::valid) else {
        return Err("Reading mode needs the window's look.".to_string());
    };
    let webview = app.get_webview(PANE).ok_or("No page is open.")?;
    let page = state(app);
    let expected = match (&page.url, &page.error) {
        (Some(url), None) => url.clone(),
        _ => return Err("No page is open.".to_string()),
    };
    let script = reader_script(&ReaderCall { action: "read", expected: &expected, look: &look, auto })?;
    let load = page.load;
    let (sender, answers) = std::sync::mpsc::channel::<String>();
    webview
        .eval_with_callback(script, move |answer| {
            let _ = sender.send(answer);
        })
        .map_err(|_| "Could not reach the page.".to_string())?;
    // A page that hasn't started yet never answers, and one that's frozen answers late, so neither holds this up.
    let answer = tauri::async_runtime::spawn_blocking(move || answers.recv_timeout(READER_WAIT))
        .await
        .map_err(|_| "Could not reach the page.".to_string())?;
    let Ok(answer) = answer else { return Ok(ReaderOutcome::NotReady) };
    // Another page may have started while this one answered, and the answer is about the one before.
    if state(app).load != load {
        return Ok(ReaderOutcome::NotReady);
    }
    match reader_answer(&answer) {
        ReaderAnswer::Article { document, spoken } => {
            show_reading(app, document, &spoken, &look)?;
            Ok(ReaderOutcome::Shown)
        }
        ReaderAnswer::NotReady => Ok(ReaderOutcome::NotReady),
        // Drawing it again in a new look found nothing this time, so the article already showing stays.
        ReaderAnswer::NoArticle | ReaderAnswer::AsksFirst if page.reader => Ok(ReaderOutcome::Shown),
        ReaderAnswer::AsksFirst => Ok(ReaderOutcome::AsksFirst),
        ReaderAnswer::NoArticle => Ok(ReaderOutcome::NoArticle),
    }
}

/// What the window asks to hear: one part of reading mode's article, by number, for the page it was shown for.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReaderListen {
    /// The window's number for this part, which the voice's `native-speech-event`s carry.
    id: u64,
    load: u64,
    part: usize,
    voice_uri: Option<String>,
    rate: f64,
    volume: f64,
}

/// All the window learns of the article it hears: how many parts it has.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReaderListening {
    parts: usize,
}

/// Reads one part of reading mode's article aloud with the computer's own voice. The words stay in the shell and go
/// only to the voice, never to the window, the core, or a model.
pub fn listen(app: &AppHandle, request: ReaderListen) -> Result<ReaderListening, String> {
    let page = state(app);
    let pane = app.state::<Pane>();
    let (text, parts) = {
        let reading = pane.reading.lock().unwrap();
        let reading = reading
            .as_ref()
            .filter(|_| page.reader && page.load == request.load)
            .ok_or("Reading mode isn't showing that article any more.")?;
        let text = part_to_read(&reading.parts, request.part)?;
        (text.to_string(), reading.parts.len())
    };
    *pane.listening.lock().unwrap() = Some(request.id);
    speech::speak(
        app,
        speech::NativeSpeakRequest { id: request.id, text, voice_uri: request.voice_uri, rate: request.rate, volume: request.volume },
    )?;
    Ok(ReaderListening { parts })
}

fn part_to_read(parts: &[String], part: usize) -> Result<&str, String> {
    match parts.get(part) {
        Some(text) => Ok(text),
        None if parts.is_empty() => Err("This article has no words to read aloud.".to_string()),
        None => Err("That's past the end of the article.".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_closed_page_has_nowhere_to_go_and_the_window_reads_the_names_it_expects() {
        let state = serde_json::to_value(PageState::default()).unwrap();
        assert_eq!(state["canGoBack"], serde_json::json!(false));
        assert_eq!(state["canGoForward"], serde_json::json!(false));
        assert_eq!(state["historyKnown"], serde_json::json!(HISTORY_KNOWN));
    }

    #[test]
    fn back_stays_within_the_visit_that_a_link_from_the_app_began() {
        let at = |index: usize| History { back: index > 0, forward: false, index: Some(index) };
        // The pane held two pages before an answer's link opened a third.
        assert!(!back_in_visit(at(2), Some(2)), "the visit's first page goes back to where it was opened");
        assert!(back_in_visit(at(3), Some(2)), "a link followed from it can be undone");
        assert!(!back_in_visit(at(0), Some(0)), "a new pane's first page has nowhere to go");
        assert!(!back_in_visit(History { back: false, forward: true, index: Some(4) }, Some(2)), "the webview's own answer still counts");
        // Where the system doesn't say where the page is, its own answer is all there is.
        assert!(back_in_visit(History { back: true, forward: false, index: None }, Some(2)));
        assert!(back_in_visit(at(1), None));
    }

    #[test]
    fn a_quick_second_press_goes_on_from_where_the_first_one_sent_the_page() {
        let at = |index: usize| History { back: index > 0, forward: false, index: Some(index) };
        // Back from the third page of a visit that began at the first, pressed twice before the page moved.
        let seen = after_step(at(2), Some(1));
        assert_eq!(seen, History { back: true, forward: true, index: Some(1) });
        assert!(back_in_visit(seen, Some(0)), "the second press still has a page of the visit to go to");
        assert!(!back_in_visit(after_step(at(2), Some(0)), Some(0)), "a third press doesn't leave the visit early");
        assert_eq!(step_script(true, Some(2), Some(0)), "history.go(-2)", "it adds to the step not yet taken");
        assert_eq!(step_script(false, Some(1), Some(2)), "history.go(1)");
        assert_eq!(step_script(true, None, None), "history.back()");
        // Once the page is there, it's the page's own answer again.
        assert_eq!(after_step(at(1), Some(1)), at(1));
        assert_eq!(after_step(at(1), None), at(1));
    }

    #[test]
    fn the_visit_begins_where_the_page_is_once_a_load_is_over() {
        // The address already showing loaded in its place, so the page stayed where it was.
        assert_eq!(settle_visit(Some(3), Some(2), false), Some(2));
        // While the new page loads, the one before still shows.
        assert_eq!(settle_visit(Some(3), Some(2), true), Some(3));
        assert_eq!(settle_visit(Some(3), Some(5), false), Some(3));
        assert_eq!(settle_visit(None, Some(2), false), None);
        assert_eq!(settle_visit(Some(3), None, false), Some(3));
    }

    fn address(value: &str) -> Result<String, String> {
        page_address(value).map(|url| url.to_string())
    }

    #[test]
    fn public_web_addresses_open() {
        assert_eq!(address("https://example.com/story?id=1").unwrap(), "https://example.com/story?id=1");
        assert_eq!(address("http://news.example.org").unwrap(), "http://news.example.org/");
        assert_eq!(address("  example.com/a%20b ").unwrap(), "https://example.com/a%20b");
        assert_eq!(address("example.com:8443/x").unwrap(), "https://example.com:8443/x");
        assert_eq!(address("https://8.8.8.8/").unwrap(), "https://8.8.8.8/");
    }

    #[test]
    fn nothing_else_opens() {
        for refused in [
            "file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "mailto:a@b.example.com", "tauri://localhost/", "ipc://localhost/agent_token", "smb://host/share",
            "https://user:secret@example.com/", "not a url", "hello", "",
            "localhost", "localhost:4317", "http://localhost:1420", "http://tauri.localhost/", "https://tauri.localhost/", "http://ipc.localhost/", "http://asset.localhost/", "http://LOCALHOST./",
            "http://127.0.0.1:4317/", "http://0.0.0.0/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://10.0.0.1/", "http://192.168.1.1/", "http://172.16.0.1/", "http://169.254.169.254/", "http://100.100.100.100/", "http://[fd00::1]/", "http://[fe80::1]/",
            "http://printer.local/", "http://router.lan/", "http://server.internal/", "http://nas.home/", "https://something.test/",
        ] {
            assert!(address(refused).is_err(), "{refused}");
        }
    }

    #[test]
    fn a_page_can_not_navigate_to_the_app_or_the_computer() {
        for refused in ["tauri://localhost/", "http://tauri.localhost/", "https://tauri.localhost/index.html", "ipc://localhost/x", "http://ipc.localhost/x", "asset://localhost/x", "file:///etc/passwd", "http://127.0.0.1:4317/status", "http://localhost:1420/", "mailto:a@b.example.com", "about:config", "x-apple.systempreferences:", "https://a:b@example.com/"] {
            assert!(!may_navigate(&Url::parse(refused).unwrap()), "{refused}");
        }
        for allowed in ["https://example.com/", "http://example.com/", "about:blank", "about:srcdoc", "blob:https://example.com/1234", "data:text/html,hi"] {
            assert!(may_navigate(&Url::parse(allowed).unwrap()), "{allowed}");
        }
    }

    fn look() -> ReaderLook {
        ReaderLook {
            background: "#fbf8f1".into(),
            text: "#0d0d0d".into(),
            muted: "#5d5d5d".into(),
            link: "#9a4a0c".into(),
            sunk: "#ece6d8".into(),
            font: ReaderFont::Serif,
            size: 125,
            dark: false,
        }
    }

    #[test]
    fn reading_mode_takes_only_plain_colors_and_sizes() {
        assert!(look().valid());
        for broken in ["red", "#fff", "#12345g", "#1234567", "url(x)", "#000000;background:url(https://example.com/)", ""] {
            assert!(!ReaderLook { background: broken.into(), ..look() }.valid(), "{broken}");
            assert!(!ReaderLook { link: broken.into(), ..look() }.valid(), "{broken}");
        }
        assert!(!ReaderLook { size: 49, ..look() }.valid());
        assert!(!ReaderLook { size: 301, ..look() }.valid());
        // Anything else the window might send is refused, and so is a font the reader doesn't know.
        assert!(serde_json::from_str::<ReaderLook>(r##"{"background":"#ffffff","text":"#000000","muted":"#555555","link":"#0000ff","sunk":"#eeeeee","font":"system","size":100,"dark":false,"css":"x"}"##).is_err());
        assert!(serde_json::from_str::<ReaderLook>(r##"{"background":"#ffffff","text":"#000000","muted":"#555555","link":"#0000ff","sunk":"#eeeeee","font":"Comic Sans","size":100,"dark":false}"##).is_err());
    }

    #[test]
    fn reading_mode_is_one_fixed_script_with_its_arguments_as_json() {
        let script = reader_script(&ReaderCall { action: "read", expected: "https://example.com/a?b=\"c\"", look: &look(), auto: true }).unwrap();
        assert!(script.starts_with("(function () {"));
        assert!(script.trim_end().ends_with("})()"));
        assert!(script.contains("function Readability(doc, options)"));
        assert!(script.contains("function isProbablyReaderable("));
        assert!(script.contains("function fnReader(args)"));
        assert!(!script.contains("/*READ"), "a place was left unfilled");
        assert!(script.contains(r##"return fnReader({"action":"read","expected":"https://example.com/a?b=\"c\"","look":{"background":"#fbf8f1","text":"#0d0d0d","muted":"#5d5d5d","link":"#9a4a0c","sunk":"#ece6d8","font":"serif","size":125,"dark":false},"auto":true});"##));
    }

    #[test]
    fn only_a_document_or_not_yet_means_anything() {
        assert_eq!(
            reader_answer(r#""A title\nAn article\u0000<!DOCTYPE html><html><body>An article</body></html>""#),
            ReaderAnswer::Article { document: "<!DOCTYPE html><html><body>An article</body></html>".to_string(), spoken: "A title\nAn article".to_string() }
        );
        assert_eq!(
            reader_answer(r#""\u0000<!DOCTYPE html><p>\u0000</p>""#),
            ReaderAnswer::Article { document: "<!DOCTYPE html><p>\0</p>".to_string(), spoken: String::new() }
        );
        let long = format!("\"{}\\u0000<!DOCTYPE html>\"", "a".repeat(READER_MAX_SPOKEN + 10));
        assert!(matches!(reader_answer(&long), ReaderAnswer::Article { spoken, .. } if spoken.len() == READER_MAX_SPOKEN));
        assert_eq!(reader_answer("2"), ReaderAnswer::NotReady);
        assert_eq!(reader_answer(" 2\n"), ReaderAnswer::NotReady);
        assert_eq!(reader_answer("4"), ReaderAnswer::AsksFirst);
        for other in ["", "0", "1", "3", "5", "null", "true", "\"2\"", "2.5", "-1", "{\"document\":\"<!DOCTYPE html>\"}", "[\"<!DOCTYPE html>\"]", "\"<html>no doctype</html>\"", "\"\"", "\"<!DOCTYPE html><p>No words first</p>\"", "\"words\\u0000<html>no doctype</html>\"", "\"<!DOCTYPE html>\\u0000words after\""] {
            assert_eq!(reader_answer(other), ReaderAnswer::NoArticle, "{other}");
        }
        let huge = format!("\"\\u0000<!DOCTYPE html>{}\"", "a".repeat(READER_MAX_ANSWER));
        assert_eq!(reader_answer(&huge), ReaderAnswer::NoArticle);
    }

    #[test]
    fn reading_mode_reads_aloud_only_its_own_words_and_tells_the_window_only_how_many_parts() {
        let parts = vec!["A title".to_string(), "A paragraph.".to_string()];
        assert_eq!(part_to_read(&parts, 1), Ok("A paragraph."));
        assert_eq!(part_to_read(&parts, 2), Err("That's past the end of the article.".to_string()));
        assert_eq!(part_to_read(&[], 0), Err("This article has no words to read aloud.".to_string()));
        assert_eq!(serde_json::to_string(&ReaderListening { parts: 2 }).unwrap(), r#"{"parts":2}"#);
        let asked = r#"{"id":7,"load":3,"part":0,"voiceUri":null,"rate":1.0,"volume":1.0}"#;
        let listen: ReaderListen = serde_json::from_str(asked).unwrap();
        assert_eq!((listen.id, listen.load, listen.part), (7, 3, 0));
        // The window can't hand the voice words of its own here, or name some other text to read.
        assert!(serde_json::from_str::<ReaderListen>(r#"{"id":7,"load":3,"part":0,"voiceUri":null,"rate":1.0,"volume":1.0,"text":"Other words"}"#).is_err());
        assert!(READER.contains(&format!("var READER_MAX_SPOKEN = {READER_MAX_SPOKEN};")));
    }

    #[test]
    fn reading_mode_s_view_runs_no_scripts() {
        for directive in ["default-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'"] {
            assert!(READER_POLICY.contains(directive), "{directive}");
        }
        // A sandbox with nothing allowed: no scripts, forms, pop-ups, or plug-ins, whatever the document holds.
        assert!(READER_POLICY.trim_end().ends_with("; sandbox"));
        assert!(!READER_POLICY.contains("script-src") && !READER_POLICY.contains("allow-"));
        assert!(READER.contains(r#"var READER_POLICY = "default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";"#));
    }

    #[test]
    fn reading_mode_s_view_stays_on_its_own_address() {
        let own = reader_address(7);
        assert!(is_reader_address(&own));
        assert!(is_reader_address(&Url::parse(&format!("{own}#note-1")).unwrap()));
        for other in ["https://example.com/", "http://localhost/7", "fnstage://localhost/", "tauri://localhost/", "fnreader://example.com/7", "fnreader://user@localhost/7", "fnreader://localhost:8080/7", "about:blank", "data:text/html,hi", "javascript:alert(1)"] {
            assert!(!is_reader_address(&Url::parse(other).unwrap()), "{other}");
        }
    }

    #[test]
    fn reading_mode_starts_in_its_own_background() {
        assert_eq!(look().background_color(), Some(Color(0xfb, 0xf8, 0xf1, 255)));
        assert_eq!(ReaderLook { background: "nope".into(), ..look() }.background_color(), None);
    }

    #[test]
    fn bounds_have_to_be_real_numbers() {
        assert!(PaneBounds { x: 0.0, y: 48.0, width: 900.0, height: 500.0 }.valid());
        assert!(!PaneBounds { x: f64::NAN, y: 0.0, width: 1.0, height: 1.0 }.valid());
        assert!(!PaneBounds { x: 0.0, y: 0.0, width: f64::INFINITY, height: 1.0 }.valid());
        assert!(!PaneBounds { x: -1.0, y: 0.0, width: 1.0, height: 1.0 }.valid());
    }

    #[test]
    fn load_and_certificate_errors_are_classified_cleanly() {
        assert_eq!(classify_load_error("NSURLErrorDomain", -999), LoadOutcome::Ignore);
        assert_eq!(classify_load_error("WebKitErrorDomain", 102), LoadOutcome::PolicyInterrupted);
        assert_eq!(classify_load_error("WebKitErrorDomain", 204), LoadOutcome::PolicyInterrupted);

        for code in [-1200, -1201, -1202, -1203, -1204, -1205, -1206, -1217] {
            let LoadOutcome::Error(err) = classify_load_error("NSURLErrorDomain", code) else {
                panic!("expected certificate error for {code}");
            };
            assert_eq!(err.kind, "certificate", "code {code}");
            assert_eq!(err.title, "Certificate error");
        }

        for code in [-1009, -1003, -1006, -1004, -1001, -1005, -1007, -1000, -1011] {
            let LoadOutcome::Error(err) = classify_load_error("NSURLErrorDomain", code) else {
                panic!("expected load error for {code}");
            };
            assert_eq!(err.kind, "load", "code {code}");
            assert_eq!(err.title, "Page could not be loaded");
        }

        let LoadOutcome::Error(fallback) = classify_load_error("OtherDomain", 42) else {
            panic!("expected fallback error");
        };
        assert_eq!(fallback.kind, "load");
        assert_eq!(fallback.detail, "This page could not be loaded.");
    }

    #[test]
    fn error_navigation_preserves_error_on_empty_history_and_restores_previous_good_page() {
        // Reload with a failed URL reopens it.
        assert_eq!(
            plan_error_navigation(PaneAction::Reload, Some("https://bad.example/"), None),
            ErrorNavAction::Reopen("https://bad.example/".into())
        );
        // Back after a provisional failure reveals the still-loaded previous good page.
        assert_eq!(
            plan_error_navigation(PaneAction::Back, Some("https://bad.example/"), Some("https://good.example/".into())),
            ErrorNavAction::RestorePrevious("https://good.example/".into())
        );
        // Back when there is no previous public page (empty history) delegates without wiping error.
        assert_eq!(
            plan_error_navigation(PaneAction::Back, Some("https://bad.example/"), None),
            ErrorNavAction::Delegate
        );
        // Back when webview is still on the same URL (e.g. content process terminated) delegates to history.back().
        assert_eq!(
            plan_error_navigation(PaneAction::Back, Some("https://bad.example/"), Some("https://bad.example/".into())),
            ErrorNavAction::Delegate
        );
        // Forward always delegates without wiping error speculatively.
        assert_eq!(
            plan_error_navigation(PaneAction::Forward, Some("https://bad.example/"), Some("https://good.example/".into())),
            ErrorNavAction::Delegate
        );
    }
}
