//! The background server on Linux: a systemd user service, which systemd starts when this person logs in, starts again after
//! a crash, and stops once they've logged out everywhere. It needs no administrator, because it's only for them. A system
//! without systemd, or without its part for each person, has none.
//!
//! What systemd runs is this app's own program with `--background-server run`, which becomes the server. An AppImage's
//! server has no path of its own: it's only there while the AppImage runs.
use super::{Asked, Service, LABEL};
use crate::server;
use std::fs;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Folders that the app and its server both look in, and that systemd may not have been told about yet at login.
const FOLDERS: [&str; 2] = ["XDG_CONFIG_HOME", "XDG_DATA_HOME"];

fn unit() -> String {
    format!("{LABEL}.service")
}

fn folder(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).map(PathBuf::from).filter(|path| path.is_absolute())
}

/// Where a person's own units go.
fn definition_path() -> Option<PathBuf> {
    let settings = folder("XDG_CONFIG_HOME").or_else(|| Some(folder("HOME")?.join(".config")))?;
    Some(settings.join("systemd/user").join(unit()))
}

/// What starts this copy of the app, when the server is beside it as in every installed copy. For an AppImage that's the
/// file itself, and not for one that was told to unpack: its server isn't what systemd would be asking to stop.
fn program() -> Option<PathBuf> {
    let program = std::env::current_exe().ok()?;
    if !server::bundled_binary().is_ok_and(|binary| binary.is_file()) {
        return None;
    }
    // Another AppImage that started this one, such as a terminal, leaves its own names here.
    let inside = folder("APPDIR").filter(|inside| program.starts_with(inside));
    let program = match inside {
        Some(unpacked) if unpacked.to_string_lossy().contains("appimage_extracted") => return None,
        Some(_) => folder("APPIMAGE")?,
        None => program,
    };
    program.to_str().is_some_and(|path| !path.contains(char::is_control)).then_some(program)
}

/// systemd takes `%` for something to fill in.
fn plain(value: &str) -> String {
    value.replace('%', "%%")
}

fn quoted(value: &str) -> String {
    format!("\"{}\"", plain(value).replace('\\', "\\\\").replace('"', "\\\""))
}

/// Deleting the app leaves this file, so it does nothing once the program is gone. The server is the one that gives up after
/// a few crashes in a row, and systemd would otherwise do it sooner. The program takes the shell's place at once: the shell
/// is there because systemd takes any path as an argument, and no quotes in one for the program itself. Only the server is
/// told to stop, and not what shows an AppImage its own files. That ends by itself once nothing uses it, and killing it
/// would leave the folder behind.
///
/// 143 is how a server ends that was told to, which is no failure. When it wasn't systemd that told it, another starts.
fn definition(program: &Path, folders: &[(&str, PathBuf)]) -> String {
    let path = program.to_string_lossy();
    let folders: String = folders.iter().map(|(name, folder)| format!("Environment={}\n", quoted(&format!("{name}={}", folder.to_string_lossy())))).collect();
    format!(
        "# fn internet wrote this when \"Keep the server running after you quit\" was turned on, and deletes it when that's turned off.\n\
        [Unit]\n\
        Description=fn internet server\n\
        ConditionFileIsExecutable={condition}\n\
        StartLimitIntervalSec=0\n\
        \n\
        [Service]\n\
        ExecStart=/bin/sh -c 'exec \"$$0\" --background-server run' {program}\n\
        {folders}\
        Restart=on-failure\n\
        RestartSec=5\n\
        SuccessExitStatus=143\n\
        RestartForceExitStatus=143\n\
        KillMode=process\n\
        TimeoutStopSec=15\n\
        \n\
        [Install]\n\
        WantedBy=default.target\n",
        condition = plain(&path),
        program = quoted(&path).replace('$', "$$")
    )
}

fn systemctl(arguments: &[&str]) -> Command {
    let mut command = Command::new("systemctl");
    // An AppImage can bring libraries of its own, and the system's programs need the system's.
    command.arg("--user").args(arguments).env_remove("LD_LIBRARY_PATH").stdin(Stdio::null());
    command
}

fn ask(arguments: &[&str]) -> Result<String, String> {
    let answer = systemctl(arguments).output().map_err(|error| error.to_string())?;
    if answer.status.success() {
        return Ok(String::from_utf8_lossy(&answer.stdout).trim().to_string());
    }
    let said = String::from_utf8_lossy(&answer.stderr);
    eprintln!("systemctl {arguments:?} said: {said}");
    let text: String = said.lines().next().unwrap_or_default().chars().filter(|c| !c.is_control()).take(200).collect();
    let text = text.trim().trim_end_matches('.');
    Err(if text.is_empty() { String::new() } else { format!("systemd said: {text}.") })
}

/// What systemd calls the state of the service's file, which is nothing when it has none. This only fails when there's no
/// systemd to ask.
fn file_state() -> Result<String, String> {
    ask(&["show", "--property=UnitFileState", "--value", &unit()])
}

pub fn state() -> Service {
    if program().is_none() {
        return Service::Unavailable;
    }
    match file_state() {
        Ok(said) if said == "enabled" => Service::On,
        Ok(_) => Service::Off,
        Err(_) => Service::Unavailable,
    }
}

/// The service as this copy of the app would have it, where it goes, and whether that's what is there.
fn wanted() -> Result<(PathBuf, String, bool), String> {
    let program = program().ok_or("This copy of the app can't do that.")?;
    let path = definition_path().ok_or("This account has no home folder.")?;
    let folders: Vec<_> = FOLDERS.iter().filter_map(|name| Some((*name, folder(name)?))).collect();
    let text = definition(&program, &folders);
    let same = fs::read_to_string(&path).is_ok_and(|there| there == text);
    Ok((path, text, same))
}

/// An AppImage can be moved while its server runs, and the service then leads nowhere at the next login.
pub fn settle() {
    if wanted().is_ok_and(|(path, _, same)| !same && path.exists()) && state() == Service::On {
        let _ = register();
    }
}

pub fn register() -> Result<(), String> {
    let (path, text, same) = wanted()?;
    if same && state() == Service::On {
        return Ok(());
    }
    if !same {
        write(&path, &text).map_err(|error| {
            eprintln!("Could not write {}: {error}", path.display());
            format!("{} could not be written.", path.display())
        })?;
        ask(&["daemon-reload"])?;
    }
    // By its path, for when systemd looks for people's own units somewhere else than this app was told to.
    ask(&["enable", &path.to_string_lossy()]).map(drop)
}

/// All of it or none, because systemd can read it at any time.
fn write(path: &Path, text: &str) -> std::io::Result<()> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    let new = path.with_extension("new");
    fs::write(&new, text)?;
    fs::rename(&new, path)
}

pub fn unregister() -> Result<(), String> {
    if file_state()?.is_empty() {
        return Ok(());
    }
    // It's off before it stops, so that an app that sees its server go doesn't ask for another.
    ask(&["disable", "--now", &unit()])?;
    if let Some(path) = definition_path() {
        let _ = fs::remove_file(path);
    }
    let _ = ask(&["daemon-reload"]);
    Ok(())
}

pub fn start() -> Result<Asked, String> {
    let asking = systemctl(&["start", "--no-block", &unit()]).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
    asking.map(|child| Asked(Some(child))).map_err(|error| error.to_string())
}

/// Linux has no such place: turning the switch on is all it takes.
pub fn open_approval() {}

/// Nothing like the fault that `stuck` is for was seen here.
pub fn last_end() -> Option<String> {
    None
}

/// What systemd runs. The server takes this program's place, so it's the one systemd watches and asks to stop. It keeps its
/// own log, which only this person can read, where the system's can be read by others.
pub fn run() -> i32 {
    let Ok(binary) = server::bundled_binary() else { return 1 };
    let refused = Command::new(&binary).arg("--service").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).exec();
    eprintln!("Could not start {}: {refused}", binary.display());
    1
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_service_says_what_systemd_needs_to_keep_the_server_running() {
        let said = definition(Path::new("/opt/100% $my \"app's\"/fn internet.AppImage"), &[("XDG_DATA_HOME", PathBuf::from("/data/a b"))]);
        let lines: Vec<&str> = said.lines().filter(|line| !line.is_empty() && !line.starts_with('#')).collect();
        assert_eq!(lines, [
            "[Unit]", "Description=fn internet server", "ConditionFileIsExecutable=/opt/100%% $my \"app's\"/fn internet.AppImage", "StartLimitIntervalSec=0",
            "[Service]", "ExecStart=/bin/sh -c 'exec \"$$0\" --background-server run' \"/opt/100%% $$my \\\"app's\\\"/fn internet.AppImage\"", "Environment=\"XDG_DATA_HOME=/data/a b\"",
            "Restart=on-failure", "RestartSec=5", "SuccessExitStatus=143", "RestartForceExitStatus=143", "KillMode=process", "TimeoutStopSec=15",
            "[Install]", "WantedBy=default.target",
        ]);
        assert!(!definition(Path::new("/usr/bin/fn-internet"), &[]).contains("Environment"));
    }

    #[test]
    fn a_definition_is_replaced_whole() {
        let folder = std::env::temp_dir().join(format!("fn-internet-unit-{}", std::process::id()));
        let path = folder.join("systemd/user").join(unit());
        write(&path, "one").unwrap();
        write(&path, "two").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "two");
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
        fs::remove_dir_all(folder).unwrap();
    }
}
