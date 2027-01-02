//! The server as a background service: the system starts it at login, and again if it stops, with or without this app.
//! On macOS that's a launch agent inside the app (`LaunchAgent.plist`) that SMAppService registers, and on Windows a task
//! that Task Scheduler runs at sign-in (`service_windows.rs`). Linux has none yet. Whether it's on is only ever asked of the
//! system, because the person can also turn it off there.
use serde::Serialize;
use std::process::Child;
use std::thread;
use std::time::Duration;

#[cfg(windows)]
#[path = "service_windows.rs"]
mod system;

/// The launch agent's name, which starts with the app's own identifier.
pub const LABEL: &str = "com.fninternet.desktop.server";

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Service {
    /// This system, or this copy of the app, can't have one.
    Unavailable,
    Off,
    On,
    /// Asked for, and turned off in the system's own settings, where only the person can allow it.
    NeedsApproval,
}

/// Whether this copy of the app can have one. A development copy can't: it has no bundle, and its own settings and library.
pub fn available(identifier: &str) -> bool {
    LABEL.strip_suffix(".server") == Some(identifier) && system::state() != Service::Unavailable
}

pub fn state() -> Service {
    system::state()
}

/// macOS starts the server as soon as this works, and Windows once it's asked to. The answer can also be that the person has
/// to allow it first.
pub fn turn_on() -> Result<Service, String> {
    let asked = system::register();
    match (system::state(), asked) {
        (state @ (Service::On | Service::NeedsApproval), _) => Ok(state),
        (_, Err(reason)) => Err(format!("The server could not be set up to run in the background. {reason}")),
        (_, Ok(())) => Err("The server could not be set up to run in the background.".into()),
    }
}

/// The system ends the server if it's still running.
pub fn turn_off() -> Result<Service, String> {
    let asked = system::unregister();
    match (system::state(), asked) {
        (state @ (Service::On | Service::NeedsApproval), Err(reason)) => {
            eprintln!("Could not turn off the background server, which is {state:?}: {reason}");
            Err(format!("The background server could not be turned off. {reason}"))
        }
        (state, _) => Ok(state),
    }
}

/// The system being asked to start it. On macOS a program does the asking, and it may not be done yet.
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
pub struct Asked(Option<Child>);

impl Asked {
    /// Whether the system said no, which is what it says when it doesn't know the service.
    pub fn refused(&mut self) -> bool {
        self.0.as_mut().is_some_and(|asking| asking.try_wait().is_ok_and(|ended| ended.is_some_and(|status| !status.success())))
    }
}

/// Has the system start it now. One that was asked to stop stays stopped otherwise, until the next login. This does nothing
/// to one that's running. Nothing comes back when the system couldn't even be asked.
pub fn start() -> Option<Asked> {
    // Apple's own words are that an app has to do this again once it's been updated, or its service may not start. On
    // Windows it puts right a task that leads to where the app was before. It changes nothing for one that's on, and doesn't
    // turn on one that the person turned off.
    let _ = system::register();
    system::start().map_err(|error| eprintln!("Could not ask the system for the background server: {error}")).ok()
}

/// Whether the system has it on and can't even start the program, which it goes on trying every few seconds. For a minute or
/// two at a time, macOS 15 was seen to do this to every service added then: its records have the service and not the app it
/// belongs to. Trying again never helped, and turning it off and on did once that had passed. The server itself never ends
/// this way.
pub fn stuck() -> bool {
    system::last_end().is_some_and(|said| cannot_start(&said))
}

/// What `launchctl list` says of a service that isn't running and whose last end was EX_CONFIG, 78, in a wait status.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn cannot_start(said: &str) -> bool {
    !said.contains("\"PID\" =") && said.contains(&format!("\"LastExitStatus\" = {};", 78 << 8))
}

/// Off and on again, for one the system can't start. Off is what the person didn't ask for, so this doesn't give up while
/// the system still refuses, which it can for a moment after turning one off.
pub fn renew() {
    if system::unregister().is_err() {
        return;
    }
    for _ in 0..20 {
        thread::sleep(Duration::from_millis(500));
        let _ = system::register();
        if matches!(system::state(), Service::On | Service::NeedsApproval) {
            return;
        }
    }
    eprintln!("The background server was turned off and on again, and stayed off.");
}

/// Where the person allows it.
pub fn open_approval() {
    system::open_approval();
}

/// `fn-internet --background-server on|off|status`, for a computer with no screen and for scripts/check-mac-background.mjs
/// and scripts/check-windows-background.mjs. It opens no window, and says what the service is now. Windows has three more:
/// `run` is what the task itself runs, and the installer (`installer-hooks.nsh`) uses `stop` and `start` around a new version.
#[cfg(any(target_os = "macos", windows))]
pub fn command(arguments: &[String]) -> Option<i32> {
    let asked = arguments.iter().position(|argument| argument == "--background-server").map(|at| arguments.get(at + 1).map(String::as_str))?;
    let answer = match asked {
        #[cfg(not(windows))]
        Some("on") => turn_on(),
        #[cfg(windows)]
        Some("on") => turn_on().inspect(|_| drop(start())),
        Some("off") => turn_off(),
        Some("status") => Ok(state()),
        #[cfg(windows)]
        Some("run") => return Some(system::run()),
        #[cfg(windows)]
        Some("stop") => {
            system::end_well();
            Ok(state())
        }
        #[cfg(windows)]
        Some("start") => match state() {
            Service::On => start().map(|_| Service::On).ok_or_else(|| "Windows could not be asked to start it.".into()),
            other => Ok(other),
        },
        _ => Err("Say on, off, or status.".into()),
    };
    match answer {
        Ok(state) => {
            println!("{}", serde_json::json!({ "ok": true, "state": state, "stuck": state == Service::On && stuck() }));
            Some(0)
        }
        Err(error) => {
            println!("{}", serde_json::json!({ "ok": false, "error": error }));
            Some(1)
        }
    }
}

#[cfg(target_os = "macos")]
mod system {
    use super::{Asked, Service, LABEL};
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2_foundation::{NSError, NSString};
    use std::process::{Command, Stdio};

    #[link(name = "ServiceManagement", kind = "framework")]
    extern "C" {}

    /// None before macOS 13, and in a copy with no launch agent inside it.
    fn agent() -> Option<Retained<AnyObject>> {
        let contents = std::env::current_exe().ok()?.parent()?.parent()?.to_path_buf();
        if !contents.join("Library/LaunchAgents").join(format!("{LABEL}.plist")).is_file() {
            return None;
        }
        let class = AnyClass::get(c"SMAppService")?;
        let name = NSString::from_str(&format!("{LABEL}.plist"));
        unsafe { msg_send![class, agentServiceWithPlistName: &*name] }
    }

    pub fn state() -> Service {
        let Some(agent) = agent() else { return Service::Unavailable };
        let status: isize = unsafe { msg_send![&*agent, status] };
        match status {
            1 => Service::On,
            2 => Service::NeedsApproval,
            // Not registered, or not found, which is what one that was never registered is.
            _ => Service::Off,
        }
    }

    fn sentence(error: &NSError) -> String {
        eprintln!("SMAppService said: {error:?}");
        let text: String = error.localizedDescription().to_string().chars().filter(|c| !c.is_control()).take(200).collect();
        let text = text.trim().trim_end_matches('.');
        if text.is_empty() { String::new() } else { format!("macOS said: {text}.") }
    }

    pub fn register() -> Result<(), String> {
        // macOS runs a newly downloaded app from a hidden copy until it's moved, and that copy is gone after a restart.
        if std::env::current_exe().is_ok_and(|path| path.components().any(|part| part.as_os_str() == "AppTranslocation")) {
            return Err("Move fn internet to the Applications folder, open it from there, and try again.".into());
        }
        let agent = agent().ok_or("This copy of the app can't do that.")?;
        let asked: Result<(), Retained<NSError>> = unsafe { msg_send![&*agent, registerAndReturnError: _] };
        asked.map_err(|error| sentence(&error))
    }

    pub fn unregister() -> Result<(), String> {
        let agent = agent().ok_or("This copy of the app can't do that.")?;
        let asked: Result<(), Retained<NSError>> = unsafe { msg_send![&*agent, unregisterAndReturnError: _] };
        asked.map_err(|error| sentence(&error))
    }

    pub fn open_approval() {
        if let Some(class) = AnyClass::get(c"SMAppService") {
            let _: () = unsafe { msg_send![class, openSystemSettingsLoginItems] };
        }
    }

    pub fn last_end() -> Option<String> {
        let output = Command::new("/bin/launchctl").args(["list", LABEL]).stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
        output.status.success().then(|| String::from_utf8_lossy(&output.stdout).into_owned())
    }

    /// SMAppService has no way to start one that's registered and stopped. This is launchd's own, and it waits for as long as
    /// launchd does between two starts.
    pub fn start() -> Result<Asked, String> {
        let target = format!("gui/{}/{LABEL}", unsafe { libc::getuid() });
        let asking = Command::new("/bin/launchctl").args(["kickstart", &target]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
        asking.map(|child| Asked(Some(child))).map_err(|error| error.to_string())
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod system {
    use super::{Asked, Service};

    const NOT_HERE: &str = "This system can't do that yet.";

    pub fn state() -> Service {
        Service::Unavailable
    }

    pub fn register() -> Result<(), String> {
        Err(NOT_HERE.into())
    }

    pub fn unregister() -> Result<(), String> {
        Err(NOT_HERE.into())
    }

    pub fn open_approval() {}

    pub fn last_end() -> Option<String> {
        None
    }

    pub fn start() -> Result<Asked, String> {
        Err(NOT_HERE.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// launchd keeps the definition it was given when the service was turned on, so a change to it reaches nobody who has it
    /// on already. If this fails, the change also has to turn the service off and on again for them.
    #[test]
    fn the_launch_agent_says_what_it_did_when_people_turned_it_on() {
        let plist = include_str!("../LaunchAgent.plist");
        let mut said = String::new();
        let mut rest = plist.split_once("<plist").unwrap().1.split_once('>').unwrap().1;
        while let Some((before, after)) = rest.split_once("<!--") {
            said.push_str(before);
            rest = after.split_once("-->").unwrap().1;
        }
        said.push_str(rest);
        let said: String = said.split_whitespace().collect();
        assert_eq!(said, format!("<dict><key>Label</key><string>{LABEL}</string>\
            <key>BundleProgram</key><string>Contents/MacOS/fn-internet-server</string>\
            <key>ProgramArguments</key><array><string>fn-internet-server</string><string>--service</string></array>\
            <key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>\
            <key>ThrottleInterval</key><integer>5</integer><key>ExitTimeOut</key><integer>15</integer>\
            <key>ProcessType</key><string>Interactive</string></dict></plist>"));
    }

    #[test]
    fn the_bundle_carries_the_launch_agent_for_the_app_it_belongs_to() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let files = config["bundle"]["macOS"]["files"].as_object().unwrap();
        assert_eq!(files.get(&format!("Library/LaunchAgents/{LABEL}.plist")).and_then(|from| from.as_str()), Some("LaunchAgent.plist"));
        assert_eq!(LABEL.strip_suffix(".server"), config["identifier"].as_str());
        // The server's own default, so it reads the settings of the app that has it.
        assert!(include_str!("../../src/adapters/app-files.ts").contains(&format!("APP_ID = {}", config["identifier"]).replace('"', "'")));
    }

    #[test]
    fn a_service_the_system_cannot_start_is_told_from_one_that_stopped() {
        let said = |lines: &str| format!("{{\n\t\"LimitLoadToSessionType\" = \"Aqua\";\n\t\"Label\" = \"{LABEL}\";\n\t\"OnDemand\" = true;\n{lines}\t\"Program\" = \"Contents/MacOS/fn-internet-server\";\n}};\n");
        assert!(cannot_start(&said("\t\"LastExitStatus\" = 19968;\n")));
        for fine in ["\t\"LastExitStatus\" = 0;\n", "\t\"LastExitStatus\" = 9;\n", "\t\"LastExitStatus\" = 36608;\n", "\t\"LastExitStatus\" = 19968;\n\t\"PID\" = 812;\n", ""] {
            assert!(!cannot_start(&said(fine)), "{fine}");
        }
        assert!(!stuck());
    }

    #[test]
    fn a_copy_with_another_name_or_no_bundle_has_no_service() {
        assert!(!available("com.fninternet.desktop.dev"));
        assert!(!available("com.fninternet.desktop"), "a test program has no bundle");
        assert_eq!(state(), Service::Unavailable);
        assert!(turn_on().is_err());
        assert_eq!(serde_json::json!(Service::NeedsApproval), "needs_approval");
    }
}
