//! Notices a page that has frozen the window, and gets away from it.
//!
//! A page has no script, but a stylesheet alone can stop the window, at any moment after it's drawn: an animation with a
//! delay can turn on layout that never finishes. Everything in the window is stuck then, including Undo. So while Home
//! shows a page the window says it's alive every couple of seconds, and if that stops the shell replaces it, as **Open
//! without Home** does, and the new window reports the page to the core so it isn't opened again.
//!
//! A window in the background has its timers slowed, so only time with it in front counts. A window whose content
//! process crashed stops the same way.
use tauri::{AppHandle, Manager};

const TICK: std::time::Duration = std::time::Duration::from_secs(1);
/// Seconds in front with nothing heard. The window speaks every two, so this is several missed in a row.
const FROZEN_AFTER: u32 = 8;

#[derive(Default)]
pub struct HomeWatch {
    watching: Option<i64>,
    beats: u64,
    seen: u64,
    quiet: u32,
    frozen: Option<i64>,
}

impl HomeWatch {
    /// `None` means no page is showing any more.
    pub fn beat(&mut self, version: Option<i64>) {
        self.watching = version;
        self.beats += 1;
    }

    pub fn stop(&mut self) {
        self.watching = None;
        self.quiet = 0;
    }

    /// Each one's only handed out once, and a window that asks is a window running without a page.
    pub fn take_frozen(&mut self) -> Option<i64> {
        self.stop();
        self.frozen.take()
    }

    /// Returns the version to get away from, when it's time. `in_front` says timers there can be trusted to run.
    pub fn tick(&mut self, in_front: bool) -> Option<i64> {
        let version = self.watching?;
        if self.beats != self.seen || !in_front {
            self.seen = self.beats;
            self.quiet = 0;
            return None;
        }
        self.quiet += 1;
        if self.quiet < FROZEN_AFTER {
            return None;
        }
        self.stop();
        self.frozen = Some(version);
        self.frozen
    }
}

pub fn start(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(TICK);
        let Some(state) = app.try_state::<crate::AppState>() else { continue };
        let in_front = app.get_webview_window("main").is_some_and(|window| {
            window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false) && !window.is_minimized().unwrap_or(true)
        });
        let frozen = state.home_watch.lock().unwrap().tick(in_front);
        if frozen.is_some() {
            eprintln!("A page on Home stopped the window, so it's being replaced.");
            crate::open_without_home(&app);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quiet_ticks(watch: &mut HomeWatch, in_front: bool, count: u32) -> Option<i64> {
        (0..count).find_map(|_| watch.tick(in_front))
    }

    #[test]
    fn a_window_that_stops_speaking_is_replaced_once_and_reported_once() {
        let mut watch = HomeWatch::default();
        watch.beat(Some(7));
        assert_eq!(watch.tick(true), None, "it just spoke");
        assert_eq!(quiet_ticks(&mut watch, true, FROZEN_AFTER - 1), None);
        assert_eq!(watch.tick(true), Some(7));
        assert_eq!(quiet_ticks(&mut watch, true, FROZEN_AFTER * 2), None, "and it isn't replaced again");
        assert_eq!(watch.take_frozen(), Some(7));
        assert_eq!(watch.take_frozen(), None);
    }

    #[test]
    fn speaking_starts_the_count_over() {
        let mut watch = HomeWatch::default();
        watch.beat(Some(1));
        for _ in 0..5 {
            assert_eq!(quiet_ticks(&mut watch, true, FROZEN_AFTER - 2), None);
            watch.beat(Some(1));
        }
    }

    #[test]
    fn with_no_page_showing_nothing_is_watched() {
        let mut watch = HomeWatch::default();
        assert_eq!(quiet_ticks(&mut watch, true, FROZEN_AFTER * 2), None);
        watch.beat(Some(1));
        watch.beat(None);
        assert_eq!(quiet_ticks(&mut watch, true, FROZEN_AFTER * 2), None);
    }

    #[test]
    fn only_time_in_front_counts_because_timers_slow_down_behind() {
        let mut watch = HomeWatch::default();
        watch.beat(Some(2));
        assert_eq!(quiet_ticks(&mut watch, false, FROZEN_AFTER * 10), None);
        assert_eq!(quiet_ticks(&mut watch, true, FROZEN_AFTER - 1), None, "it starts counting once it's in front");
        assert_eq!(watch.tick(false), None, "and going behind starts it over");
        assert_eq!(quiet_ticks(&mut watch, true, FROZEN_AFTER - 1), None);
        assert_eq!(watch.tick(true), Some(2));
    }

    #[test]
    fn a_window_that_was_replaced_by_hand_is_not_watched() {
        let mut watch = HomeWatch::default();
        watch.beat(Some(3));
        watch.stop();
        assert_eq!(quiet_ticks(&mut watch, true, FROZEN_AFTER * 2), None);
        assert_eq!(watch.take_frozen(), None);
    }
}
