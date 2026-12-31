//! The server as a background service: the system starts it at login, and again if it stops, with or without this app.
//! Only macOS has one so far, a launch agent inside the app (`LaunchAgent.plist`) that SMAppService registers. Whether it's
//! on is only ever asked of the system, because the person can also turn it off in System Settings.
use serde::Serialize;
use std::process::Child;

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

/// The system starts the server as soon as this works. The answer can also be that the person has to allow it first.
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

/// Has the system start it now. One that was asked to stop stays stopped otherwise, until the next login. This does nothing
/// to one that's running. What it gives back fails when the system can't start it.
pub fn start() -> Option<Child> {
    system::start().map_err(|error| eprintln!("Could not ask the system for the background server: {error}")).ok()
}

/// Where the person allows it.
pub fn open_approval() {
    system::open_approval();
}

/// `fn-internet --background-server on|off|status`, for a Mac with no screen and for scripts/check-mac-background.mjs. It
/// opens no window, and says what the service is now.
#[cfg(target_os = "macos")]
pub fn command(arguments: &[String]) -> Option<i32> {
    let asked = arguments.iter().position(|argument| argument == "--background-server").map(|at| arguments.get(at + 1).map(String::as_str))?;
    let answer = match asked {
        Some("on") => turn_on(),
        Some("off") => turn_off(),
        Some("status") => Ok(state()),
        _ => Err("Say on, off, or status.".into()),
    };
    match answer {
        Ok(state) => {
            println!("{}", serde_json::json!({ "ok": true, "state": state }));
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
    use super::{Service, LABEL};
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2_foundation::{NSError, NSString};
    use std::process::{Child, Command, Stdio};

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

    /// SMAppService has no way to start one that's registered and stopped. This is launchd's own, and it waits for as long as
    /// launchd does between two starts.
    pub fn start() -> std::io::Result<Child> {
        let target = format!("gui/{}/{LABEL}", unsafe { libc::getuid() });
        Command::new("/bin/launchctl").args(["kickstart", &target]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()
    }
}

#[cfg(not(target_os = "macos"))]
mod system {
    use super::Service;
    use std::io;
    use std::process::Child;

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

    pub fn start() -> io::Result<Child> {
        Err(io::Error::from(io::ErrorKind::Unsupported))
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
    fn a_copy_with_another_name_or_no_bundle_has_no_service() {
        assert!(!available("com.fninternet.desktop.dev"));
        assert!(!available("com.fninternet.desktop"), "a test program has no bundle");
        assert_eq!(state(), Service::Unavailable);
        assert!(turn_on().is_err());
        assert_eq!(serde_json::json!(Service::NeedsApproval), "needs_approval");
    }
}
