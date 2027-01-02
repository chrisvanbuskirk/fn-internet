//! The background server on Windows: a task that Task Scheduler runs when this person signs in, as them and with no more
//! rights than they have. It needs no administrator, because it's only for them, and it ends when they sign out.
//!
//! Task Scheduler doesn't start a program again that ends badly (tried on Windows Server 2025: it never did, whatever
//! RestartOnFailure said), and would show the server's console window. So the task runs this app's own program with
//! `--background-server run`, which has no window, starts the server, and starts it again after a crash as launchd does.
use super::{Asked, Service, LABEL};
use crate::{background, server};
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::Duration;
use windows::core::{BSTR, HRESULT, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, LocalFree, ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, E_FAIL, HANDLE, HLOCAL, VARIANT_FALSE};
use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
use windows::Win32::System::JobObjects::{AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK};
use windows::Win32::System::TaskScheduler::{ITaskFolder, ITaskService, TaskScheduler, TASK_CREATE_OR_UPDATE, TASK_LOGON_INTERACTIVE_TOKEN};
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
use windows::Win32::System::Variant::VARIANT;

/// Goes up with every change to `definition`, and that gives the new one to everyone who has the server on already.
const VERSION: u32 = 1;
/// As launchd leaves between two starts on a Mac.
const BEFORE_ANOTHER: Duration = Duration::from_secs(5);
/// Longer than the server gives itself to finish what it's doing.
const END_TIMEOUT: Duration = Duration::from_secs(15);
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// What Windows said when it couldn't do something.
struct Refused {
    code: HRESULT,
    said: String,
}

impl Refused {
    fn nothing_there(&self) -> bool {
        [ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND].iter().any(|error| error.to_hresult() == self.code)
    }

    fn sentence(self) -> String {
        eprintln!("Task Scheduler said: {:#010x} {}", self.code.0, self.said);
        let text: String = self.said.chars().filter(|c| !c.is_control()).take(200).collect();
        let text = text.trim().trim_end_matches('.');
        if text.is_empty() { String::new() } else { format!("Windows said: {text}.") }
    }
}

impl From<windows::core::Error> for Refused {
    fn from(error: windows::core::Error) -> Self {
        Refused { code: error.code(), said: error.message() }
    }
}

/// Asks Task Scheduler, on a thread of its own: the window's has already told Windows to use it in another way.
fn with_tasks<T: Send>(ask: impl FnOnce(&ITaskFolder) -> Result<T, Refused> + Send) -> Result<T, Refused> {
    let asking = || unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        let answer = (|| {
            let tasks: ITaskService = CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?;
            let nobody = VARIANT::default();
            tasks.Connect(&nobody, &nobody, &nobody, &nobody)?;
            ask(&tasks.GetFolder(&BSTR::from("\\"))?)
        })();
        CoUninitialize();
        answer
    };
    thread::scope(|scope| scope.spawn(asking).join()).unwrap_or_else(|_| Err(Refused { code: E_FAIL, said: String::new() }))
}

/// This person, by the identifier that stays the same when their name changes.
fn account() -> Result<String, Refused> {
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token)?;
        // More than the longest one takes, and placed as the structure at its start needs.
        let mut user = [0u64; 32];
        let asked = GetTokenInformation(token, TokenUser, Some(user.as_mut_ptr().cast()), std::mem::size_of_val(&user) as u32, &mut 0);
        let _ = CloseHandle(token);
        asked?;
        let mut text = PWSTR::null();
        ConvertSidToStringSidW((*user.as_ptr().cast::<TOKEN_USER>()).User.Sid, &mut text)?;
        let account = text.to_string().map_err(|_| Refused { code: E_FAIL, said: String::new() });
        LocalFree(Some(HLOCAL(text.0.cast())));
        account
    }
}

/// Everyone on this computer has their tasks in one place, so each name says whose it is.
fn name(account: &str) -> BSTR {
    BSTR::from(format!("fn internet server ({account})"))
}

fn text(value: &str) -> String {
    value.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn command_line(program: &Path) -> String {
    format!("<Command>{}</Command>", text(&program.to_string_lossy()))
}

/// Parallel, because a server that's asked to start while the last one is ending has to wait for it, and the library's own
/// lock already does that and ends any second one. Task Scheduler would otherwise forget that it was asked. Anything over 6
/// for the priority holds back a program's processor and disk. It has no time limit, where Windows would give it three days.
fn definition(account: &str, program: &Path) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Version>{VERSION}</Version>
    <Author>fn internet</Author>
    <Description>Keeps the fn internet server running while you're signed in, so it collects and your devices can reach your library after you quit the app. Turn it off in fn internet, under Settings, Server &amp; About.</Description>
  </RegistrationInfo>
  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>{account}</UserId></LogonTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>{account}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>Parallel</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author"><Exec>{command}<Arguments>--background-server run</Arguments></Exec></Actions>
</Task>"#,
        command = command_line(program)
    )
}

/// This program, when the server is beside it as in every installed copy.
fn program() -> Option<PathBuf> {
    let program = std::env::current_exe().ok()?;
    server::bundled_binary().is_ok_and(|binary| binary.is_file()).then_some(program)
}

pub fn state() -> Service {
    if program().is_none() {
        return Service::Unavailable;
    }
    match account().and_then(|account| with_tasks(move |tasks| unsafe { Ok(tasks.GetTask(&name(&account))?.Enabled()?.as_bool()) })) {
        Ok(true) => Service::On,
        // The person can turn a task off in Task Scheduler too, and turning it on here does both.
        Ok(false) => Service::Off,
        Err(refused) if refused.nothing_there() => Service::Off,
        Err(refused) => {
            refused.sentence();
            Service::Unavailable
        }
    }
}

pub fn register() -> Result<(), String> {
    let program = program().ok_or("This copy of the app can't do that.")?;
    let ours = [command_line(&program), format!("<Version>{VERSION}</Version>")];
    account()
        .and_then(|account| {
            with_tasks(move |tasks| unsafe {
                // Windows tells the person, and whatever guards their computer, each time a program sets one up.
                if let Ok(there) = tasks.GetTask(&name(&account)) {
                    let said = there.Xml()?.to_string();
                    if there.Enabled()?.as_bool() && ours.iter().all(|part| said.contains(part)) {
                        return Ok(());
                    }
                }
                let as_it_says = VARIANT::default();
                tasks.RegisterTask(&name(&account), &BSTR::from(definition(&account, &program)), TASK_CREATE_OR_UPDATE.0, &as_it_says, &as_it_says, TASK_LOGON_INTERACTIVE_TOKEN, &as_it_says)?;
                Ok(())
            })
        })
        .map_err(Refused::sentence)
}

pub fn unregister() -> Result<(), String> {
    let forget = || {
        let account = account()?;
        // Off first, so that an app that sees its server go doesn't ask for another.
        with_tasks(|tasks| unsafe { Ok(tasks.GetTask(&name(&account))?.SetEnabled(VARIANT_FALSE)?) })?;
        end_well();
        with_tasks(|tasks| unsafe {
            // One that was between two starts, or didn't answer.
            let _ = tasks.GetTask(&name(&account))?.Stop(0);
            Ok(tasks.DeleteTask(&name(&account), 0)?)
        })
    };
    match forget() {
        Err(refused) if !refused.nothing_there() => Err(refused.sentence()),
        _ => Ok(()),
    }
}

/// Where the installed app and its server meet, for when there's no app to say.
fn meeting_place() -> Option<PathBuf> {
    Some(Path::new(&std::env::var_os("APPDATA")?).join(LABEL.strip_suffix(".server")?).join(background::MEETING_PLACE))
}

/// Asks the server to finish, as the app does. Task Scheduler can only kill it.
pub fn end_well() {
    if let Some(place) = meeting_place() {
        background::end(&place, END_TIMEOUT);
    }
}

pub fn start() -> Result<Asked, String> {
    if meeting_place().is_some_and(|place| background::answers(&place)) {
        return Ok(Asked(None));
    }
    account().and_then(|account| with_tasks(move |tasks| unsafe { Ok(drop(tasks.GetTask(&name(&account))?.Run(&VARIANT::default())?)) })).map(|()| Asked(None)).map_err(Refused::sentence)
}

/// Windows has no such place: turning the switch on is all it takes.
pub fn open_approval() {}

/// Nothing like the fault that `stuck` is for was seen here.
pub fn last_end() -> Option<String> {
    None
}

/// Has the server end with this program, however this one ends. What the server itself started is let go, as it is when the
/// app has the server: that can be someone's browser. Nothing here closes what comes back. Windows does, once this program is
/// gone, and that's what ends the server.
fn tie(server: &Child) -> windows::core::Result<HANDLE> {
    unsafe {
        let together = CreateJobObjectW(None, PCWSTR::null())?;
        let mut rules = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        rules.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
        SetInformationJobObject(together, JobObjectExtendedLimitInformation, std::ptr::from_ref(&rules).cast(), std::mem::size_of_val(&rules) as u32)?;
        AssignProcessToJobObject(together, HANDLE(server.as_raw_handle()))?;
        Ok(together)
    }
}

/// What the task runs, for as long as the person is signed in or until the server was asked to stop. A server that ends well
/// was asked to, or needs a person to put something right, and it's the one that gives up after a few crashes in a row.
pub fn run() -> i32 {
    let Ok(binary) = server::bundled_binary() else { return 1 };
    loop {
        let started = Command::new(&binary).arg("--service").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(CREATE_NO_WINDOW).spawn();
        let Ok(mut server) = started else { return 1 };
        let _ = tie(&server);
        if server.wait().is_ok_and(|ended| ended.success()) {
            return 0;
        }
        thread::sleep(BEFORE_ANOTHER);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The task is kept as it was when the person turned the server on. If this fails, `VERSION` has to go up with it.
    #[test]
    fn the_task_says_what_this_version_of_it_always_has() {
        let said: String = definition("S-1-5-21-1", Path::new(r"C:\Users\A & B\fn internet\fn-internet.exe")).split_whitespace().collect::<Vec<_>>().join(" ").replace("> <", "><");
        assert_eq!(VERSION, 1);
        assert_eq!(said.split_once("</RegistrationInfo>").unwrap().1, "<Triggers><LogonTrigger><Enabled>true</Enabled><UserId>S-1-5-21-1</UserId></LogonTrigger></Triggers>\
            <Principals><Principal id=\"Author\"><UserId>S-1-5-21-1</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>\
            <Settings><MultipleInstancesPolicy>Parallel</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>\
            <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable><AllowStartOnDemand>true</AllowStartOnDemand><Enabled>true</Enabled><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><Priority>5</Priority></Settings>\
            <Actions Context=\"Author\"><Exec><Command>C:\\Users\\A &amp; B\\fn internet\\fn-internet.exe</Command><Arguments>--background-server run</Arguments></Exec></Actions></Task>");
    }

    #[test]
    fn a_task_is_this_persons_own_and_one_that_is_not_there_is_no_fault() {
        let account = account().ok().unwrap();
        assert!(account.starts_with("S-1-5-"), "{account}");
        assert!(name(&account).to_string().contains(&account));
        let asked = with_tasks(|tasks| unsafe { Ok(drop(tasks.GetTask(&BSTR::from("fn internet server (nobody)"))?)) });
        assert!(asked.is_err_and(|refused| refused.nothing_there()));
    }

    #[test]
    fn the_server_ends_with_whoever_started_it() {
        let mut server = Command::new("ping").args(["-n", "30", "127.0.0.1"]).stdout(Stdio::null()).creation_flags(CREATE_NO_WINDOW).spawn().unwrap();
        let tied = tie(&server).unwrap();
        thread::sleep(Duration::from_millis(500));
        assert!(server.try_wait().unwrap().is_none(), "tying it changes nothing for now");
        let asked = std::time::Instant::now();
        unsafe { CloseHandle(tied) }.unwrap();
        server.wait().unwrap();
        assert!(asked.elapsed() < Duration::from_secs(10));
    }
}
