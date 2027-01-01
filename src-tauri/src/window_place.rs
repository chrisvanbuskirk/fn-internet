//! Where the window was and how big, so it opens again the way it was left. The sidebar folds to icons in a narrow
//! window, so a window that always opened at the config's size looked like a sidebar that had changed by itself after a
//! restart. It has a file of its own, because a server that runs by itself reads the settings file and never writes it.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager, Monitor, Window};

/// In points, the same on any screen whatever its scale. The position is the frame's top left corner, and the size
/// is what's inside the frame, as a window builder takes them.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Place {
    /// None where the system doesn't say where a window is, as on Wayland, and then the system places it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    pub width: f64,
    pub height: f64,
    /// The frame above is the one it goes back to from there.
    #[serde(default)]
    pub maximized: bool,
}

/// A screen's area, in points.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Screen {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Screen {
    fn of(monitor: &Monitor) -> Self {
        let scale = monitor.scale_factor();
        let position = monitor.position().to_logical::<f64>(scale);
        let size = monitor.size().to_logical::<f64>(scale);
        Self { x: position.x, y: position.y, width: size.width, height: size.height }
    }

    fn holds(&self, x: f64, y: f64) -> bool {
        x >= self.x && x < self.x + self.width && y >= self.y && y < self.y + self.height
    }
}

/// How far below the top of the frame the point is that has to be on a screen: on the title bar, so the window can be
/// dragged from there.
const GRIP: f64 = 12.0;

/// Where to open a window that was last at `place`, on the screens there are now, no smaller than `least`. None means
/// opening the way a window with nothing saved does: a screen it was on may have gone, or the file held nonsense.
pub fn opening(place: Place, screens: &[Screen], least: (f64, f64)) -> Option<Place> {
    let sizes = [place.width, place.height, least.0, least.1];
    if sizes.iter().any(|size| !size.is_finite()) || place.width <= 0.0 || place.height <= 0.0 {
        return None;
    }
    let width = place.width.max(least.0);
    let height = place.height.max(least.1);
    match (place.x, place.y) {
        (Some(x), Some(y)) if x.is_finite() && y.is_finite() => {
            // The middle of the title bar, or its left end in a window wider than the screen.
            let grip = x + (width / 2.0).min(120.0);
            let screen = screens.iter().find(|screen| screen.holds(grip, y + GRIP))?;
            Some(Place { x: Some(x), y: Some(y), width: width.min(screen.width), height: height.min(screen.height), maximized: place.maximized })
        }
        (None, None) => {
            let widest = screens.iter().map(|screen| screen.width).fold(0.0, f64::max);
            let tallest = screens.iter().map(|screen| screen.height).fold(0.0, f64::max);
            (widest > 0.0 && tallest > 0.0).then(|| Place { x: None, y: None, width: width.min(widest), height: height.min(tallest), maximized: place.maximized })
        }
        _ => None,
    }
}

pub fn parse(bytes: &[u8]) -> Option<Place> {
    serde_json::from_slice(bytes).ok()
}

/// The window's place now, given the one saved before. None while it's minimized or full screen, when neither says
/// where it goes back to. Maximized, it keeps the frame it had before, so leaving that state later goes back there.
fn now(window: &Window, before: Option<Place>) -> Option<Place> {
    if window.is_minimized().unwrap_or(true) || window.is_fullscreen().unwrap_or(true) {
        return None;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        if let Some(before) = before {
            return Some(Place { maximized: true, ..before });
        }
    }
    let scale = window.scale_factor().ok()?;
    let size = window.inner_size().ok()?.to_logical::<f64>(scale);
    let position = window.outer_position().ok().map(|position| position.to_logical::<f64>(scale));
    Some(Place { x: position.map(|at| at.x), y: position.map(|at| at.y), width: size.width, height: size.height, maximized })
}

/// The app's one saved place, kept up to date as the window moves, and written a moment after it stops, so a power
/// cut or a crash loses no more than that moment.
pub struct WindowPlace {
    path: PathBuf,
    last: Mutex<Option<Place>>,
    writing: AtomicBool,
}

impl WindowPlace {
    pub fn load(path: PathBuf) -> Self {
        let last = fs::read(&path).ok().and_then(|bytes| parse(&bytes));
        Self { path, last: Mutex::new(last), writing: AtomicBool::new(false) }
    }

    /// Where a new window goes, or None for the config's size and the system's choice of place.
    pub fn opening(&self, app: &AppHandle, least: (f64, f64)) -> Option<Place> {
        let saved = (*self.last.lock().unwrap())?;
        let screens: Vec<Screen> = app.available_monitors().ok()?.iter().map(Screen::of).collect();
        opening(saved, &screens, least)
    }

    /// After the window moved or changed size.
    pub fn note(&self, window: &Window) {
        let before = *self.last.lock().unwrap();
        let Some(place) = now(window, before) else { return };
        if before == Some(place) {
            return;
        }
        *self.last.lock().unwrap() = Some(place);
        if self.writing.swap(true, Ordering::SeqCst) {
            return;
        }
        // A drag sends dozens of these a second, so one write a second at most, of wherever it got to.
        let app = window.app_handle().clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(1));
            let places = app.state::<WindowPlace>();
            places.writing.store(false, Ordering::SeqCst);
            places.write();
        });
    }

    /// Only a convenience, so a place that can't be written is left for next time.
    pub fn write(&self) {
        let Some(place) = *self.last.lock().unwrap() else { return };
        if let Err(error) = save(&self.path, &place) {
            eprintln!("Could not keep the window's place: {error}");
        }
    }
}

fn save(path: &Path, place: &Place) -> std::io::Result<()> {
    let directory = path.parent().ok_or_else(|| std::io::Error::other("no folder"))?;
    fs::create_dir_all(directory)?;
    let mut temporary = tempfile::Builder::new().prefix(".window-").suffix(".tmp").tempfile_in(directory)?;
    temporary.write_all(&serde_json::to_vec_pretty(place).map_err(std::io::Error::other)?)?;
    temporary.as_file().sync_all()?;
    temporary.persist(path).map_err(|error| error.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const LEAST: (f64, f64) = (900.0, 560.0);
    const STUDIO: Screen = Screen { x: 0.0, y: 0.0, width: 2560.0, height: 1440.0 };
    const LAPTOP: Screen = Screen { x: -1512.0, y: 200.0, width: 1512.0, height: 982.0 };

    fn at(x: f64, y: f64, width: f64, height: f64) -> Place {
        Place { x: Some(x), y: Some(y), width, height, maximized: false }
    }

    #[test]
    fn a_window_opens_where_it_was_left() {
        let wide = at(200.0, 80.0, 1900.0, 1200.0);
        assert_eq!(opening(wide, &[STUDIO], LEAST), Some(wide));
        let maximized = Place { maximized: true, ..wide };
        assert_eq!(opening(maximized, &[STUDIO], LEAST), Some(maximized));
    }

    #[test]
    fn a_window_on_a_second_screen_opens_there_while_that_screen_is_there() {
        let left = at(-1400.0, 260.0, 1200.0, 800.0);
        assert_eq!(opening(left, &[STUDIO, LAPTOP], LEAST), Some(left));
        // With that screen gone it opens as a window with nothing saved does, rather than out of sight.
        assert_eq!(opening(left, &[STUDIO], LEAST), None);
    }

    #[test]
    fn a_window_whose_title_bar_is_off_every_screen_opens_as_new() {
        assert_eq!(opening(at(100.0, -400.0, 1280.0, 820.0), &[STUDIO], LEAST), None);
        assert_eq!(opening(at(2500.0, 100.0, 1280.0, 820.0), &[STUDIO], LEAST), None);
        assert_eq!(opening(at(100.0, 1430.0, 1280.0, 820.0), &[STUDIO], LEAST), None);
        // Partly off a screen is fine, as long as the title bar can still be reached.
        let hanging = at(2000.0, 900.0, 1280.0, 820.0);
        assert_eq!(opening(hanging, &[STUDIO], LEAST), Some(hanging));
    }

    #[test]
    fn a_window_is_never_smaller_than_the_least_or_bigger_than_its_screen() {
        assert_eq!(opening(at(10.0, 10.0, 300.0, 200.0), &[STUDIO], LEAST), Some(at(10.0, 10.0, 900.0, 560.0)));
        assert_eq!(opening(at(-1500.0, 210.0, 3000.0, 2000.0), &[STUDIO, LAPTOP], LEAST), Some(at(-1500.0, 210.0, 1512.0, 982.0)));
    }

    #[test]
    fn a_window_the_system_cant_place_keeps_its_size() {
        let unplaced = Place { x: None, y: None, width: 1800.0, height: 1100.0, maximized: false };
        assert_eq!(opening(unplaced, &[STUDIO], LEAST), Some(unplaced));
        assert_eq!(opening(Place { width: 4000.0, ..unplaced }, &[STUDIO], LEAST), Some(Place { width: 2560.0, ..unplaced }));
        assert_eq!(opening(unplaced, &[], LEAST), None);
        assert_eq!(opening(Place { x: Some(10.0), ..unplaced }, &[STUDIO], LEAST), None);
    }

    #[test]
    fn nonsense_in_the_file_opens_a_new_window() {
        for text in ["", "{}", "[]", "not json", r#"{"width":"wide","height":800}"#] {
            assert_eq!(parse(text.as_bytes()), None, "{text}");
        }
        let zero = Place { x: Some(0.0), y: Some(0.0), width: 0.0, height: 800.0, maximized: false };
        assert_eq!(opening(zero, &[STUDIO], LEAST), None);
        let negative = Place { height: -5.0, ..zero };
        assert_eq!(opening(negative, &[STUDIO], LEAST), None);
    }

    #[test]
    fn a_place_survives_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("window.json");
        for place in [at(-1400.5, 260.25, 1200.0, 800.0), Place { x: None, y: None, width: 1500.0, height: 900.0, maximized: true }] {
            save(&path, &place).unwrap();
            assert_eq!(parse(&fs::read(&path).unwrap()), Some(place));
        }
        // A file from before `maximized` was kept, or written by hand, still reads.
        assert_eq!(parse(br#"{"x":5,"y":6,"width":1000,"height":700}"#), Some(at(5.0, 6.0, 1000.0, 700.0)));
        assert!(fs::read_dir(path.parent().unwrap()).unwrap().all(|entry| !entry.unwrap().file_name().to_string_lossy().ends_with(".tmp")));
    }
}
