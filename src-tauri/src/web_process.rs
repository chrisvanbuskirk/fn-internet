//! The process a webview's pages run in. A page that freezes the window keeps that process busy after the window has
//! been replaced, at nearly a whole core, until the app quits, because WebKit asks it to finish and it never answers.
//! Only macOS shows pages on Home, so only there is there anything to end.

/// The content process behind the window, read before it goes, so the number is WebKit's own and not a guess.
#[cfg(target_os = "macos")]
pub fn of(window: &tauri::WebviewWindow) -> Option<i32> {
    use objc2::{msg_send, runtime::AnyObject, sel};
    let (sender, receiver) = std::sync::mpsc::channel();
    window
        .with_webview(move |webview| {
            let view = webview.inner().cast::<AnyObject>();
            // WebKit's own way to ask, and not part of its public API, so it's checked for before it's used.
            let process = unsafe {
                let answers: bool = msg_send![view, respondsToSelector: sel!(_webProcessIdentifier)];
                answers.then(|| msg_send![view, _webProcessIdentifier])
            };
            let _ = sender.send(process);
        })
        .ok()?;
    receiver.recv_timeout(std::time::Duration::from_secs(2)).ok().flatten().filter(|process: &i32| *process > 0)
}

#[cfg(not(target_os = "macos"))]
pub fn of(_window: &tauri::WebviewWindow) -> Option<i32> {
    None
}

/// Ends it, but only if that number still belongs to a WebKit content process, because a number can be used again.
#[cfg(target_os = "macos")]
pub fn end(process: i32) {
    if is_web_content(process) {
        unsafe { libc::kill(process, libc::SIGKILL) };
    }
}

#[cfg(not(target_os = "macos"))]
pub fn end(_process: i32) {}

#[cfg(target_os = "macos")]
fn is_web_content(process: i32) -> bool {
    let mut path = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let length = unsafe { libc::proc_pidpath(process, path.as_mut_ptr().cast(), path.len() as u32) };
    length > 0 && String::from_utf8_lossy(&path[..length as usize]).ends_with("/com.apple.WebKit.WebContent")
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    #[test]
    fn only_a_web_content_process_is_ended() {
        assert!(!super::is_web_content(std::process::id() as i32), "this test isn't one");
        assert!(!super::is_web_content(1), "and nor is launchd");
        assert!(!super::is_web_content(-1));
        super::end(std::process::id() as i32);
    }
}
