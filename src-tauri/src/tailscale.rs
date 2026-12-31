//! Private tailnet access through the host's Tailscale client. Serve only: this module has
//! no way to enable public Funnel, and it changes only the one route it owns.
use serde::Serialize;
use serde_json::Value;
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};
use url::Url;

const READ_TIMEOUT: Duration = Duration::from_secs(6);
const SERVE_TIMEOUT: Duration = Duration::from_secs(20);
// Output is already there once Tailscale has exited. Something else holding its pipes open must not stop the deadline meaning what it says.
const DRAIN_TIMEOUT: Duration = Duration::from_secs(1);

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TailscaleStatus {
    pub installed: bool,
    pub connected: bool,
    pub backend_state: Option<String>,
    pub host_name: Option<String>,
    pub user_login: Option<String>,
    pub origin: Option<String>,
    /// The Serve route exists and points to this server.
    pub served: bool,
    /// Something else already uses the HTTPS port.
    pub conflict: bool,
    /// Where that something else sends the port, when it's one place. For saying so, never for changing it.
    pub conflict_target: Option<String>,
    /// What kind of Tailscale Serve route holds that port: "https", "http", or "tcp".
    pub conflict_kind: Option<String>,
    /// The route is also public through Funnel. Never set by this app.
    pub funnel: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnableResult {
    pub status: TailscaleStatus,
    /// The tailnet administrator must turn on Serve at this address first.
    pub consent_url: Option<String>,
}

pub fn validate_origin(value: &str) -> Result<(), String> {
    let invalid = || "Use an exact HTTPS ts.net origin.".to_string();
    let url = Url::parse(value).map_err(|_| invalid())?;
    let host = url.host_str().ok_or_else(invalid)?;
    let labels: Vec<&str> = host.split('.').collect();
    let valid_label = |label: &str| !label.is_empty() && label.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    let exact = url.scheme() == "https"
        && labels.len() == 4
        && labels[2] == "ts"
        && labels[3] == "net"
        && valid_label(labels[0])
        && valid_label(labels[1])
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none();
    if exact { Ok(()) } else { Err(invalid()) }
}

fn cli_locations() -> Vec<PathBuf> {
    let mut paths: Vec<PathBuf> = Vec::new();
    #[cfg(target_os = "macos")]
    paths.extend(["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"].map(PathBuf::from));
    #[cfg(target_os = "linux")]
    paths.extend(["/usr/bin/tailscale", "/usr/local/bin/tailscale", "/snap/bin/tailscale"].map(PathBuf::from));
    #[cfg(windows)]
    {
        let base = std::env::var_os("ProgramFiles").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
        paths.push(base.join("Tailscale").join("tailscale.exe"));
    }
    paths
}

fn find_cli() -> Option<PathBuf> {
    cli_locations().into_iter().find(|path| path.is_file())
}

/// Reads a stream to its end on its own thread, and hands back what it read.
fn read_all(stream: Option<impl Read + Send + 'static>) -> Receiver<Vec<u8>> {
    let (send, receive) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut stream) = stream {
            let _ = stream.read_to_end(&mut bytes);
        }
        let _ = send.send(bytes);
    });
    receive
}

/// Fixed arguments, no shell, and a deadline: Serve can block waiting for tailnet consent.
/// Output is read as it arrives, because a program can't exit while it's waiting for room in a full pipe,
/// and `tailscale status --json` outgrows one on a larger tailnet. What Serve printed before the
/// deadline still comes back, since it can hold the address that gives consent.
fn run(cli: &PathBuf, args: &[&str], timeout: Duration) -> Result<Output, String> {
    let mut command = Command::new(cli);
    // On macOS the app and the command line are one program. Without this, or a shell's variables, it takes
    // itself for the app and fails, so an fn internet opened from Finder would read Tailscale as not connected.
    command.env("TAILSCALE_BE_CLI", "1");
    command.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut child = command.spawn().map_err(|_| "Could not run Tailscale.".to_string())?;
    let stdout = read_all(child.stdout.take());
    let stderr = read_all(child.stderr.take());
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                break child.wait().map_err(|_| "Tailscale did not respond in time.".to_string())?;
            }
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Err(_) => return Err("Could not read Tailscale's response.".to_string()),
        }
    };
    let collected = |output: Receiver<Vec<u8>>| output.recv_timeout(DRAIN_TIMEOUT).unwrap_or_default();
    Ok(Output { status, stdout: collected(stdout), stderr: collected(stderr) })
}

/// Sanitizes an HTTP(S) proxy target URL so embedded credentials, query strings, fragments, or unsupported schemes are never echoed.
fn sanitize_http_proxy_target(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.len() > 200 || raw.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return None;
    }
    let mut parsed = Url::parse(raw).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return None;
    }
    let _ = parsed.set_username("");
    let _ = parsed.set_password(None);
    parsed.set_query(None);
    parsed.set_fragment(None);
    let cleaned = parsed.as_str().trim_end_matches('/').to_string();
    (!cleaned.is_empty()).then_some(cleaned)
}

/// Validates and returns a clean `host:port` TCP forward target (IPv4, bracketed IPv6, or hostname with valid TCP port 1..=65535).
fn sanitize_tcp_target(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.len() > 200 || raw.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return None;
    }
    if raw.contains("://") || raw.chars().any(|ch| matches!(ch, '@' | '?' | '#' | '/')) {
        return None;
    }
    let (host, port_str) = raw.rsplit_once(':')?;
    let port = port_str.parse::<u16>().ok()?;
    if port == 0 || host.is_empty() {
        return None;
    }
    let valid_host = if let Some(inner) = host.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
        inner.parse::<std::net::Ipv6Addr>().is_ok()
    } else if host.contains(':') {
        false
    } else {
        host.parse::<std::net::Ipv4Addr>().is_ok()
            || host.split('.').all(|label| {
                !label.is_empty()
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
            })
    };
    valid_host.then(|| format!("{host}:{port}"))
}

/// Where a port goes and what kind of route holds it, when everything on it goes to one place: a web route at the root, or a plain TCP forward.
fn one_target(serve: &Value, key: &str, https_port: u16) -> Option<(String, String)> {
    let tcp_entry = &serve["TCP"][https_port.to_string()];
    if let Some(routes) = serve["Web"][key]["Handlers"].as_object() {
        if routes.len() != 1 { return None; }
        let target = sanitize_http_proxy_target(routes.get("/")?["Proxy"].as_str()?)?;
        let kind = if tcp_entry["HTTPS"].as_bool() == Some(true) {
            "https"
        } else if tcp_entry["HTTP"].as_bool() == Some(true) {
            "http"
        } else {
            return None;
        };
        return Some((kind.to_string(), target));
    }
    let raw = tcp_entry["TCPForward"].as_str()?;
    let target = sanitize_tcp_target(raw)?;
    Some(("tcp".to_string(), target))
}

/// Reads the client's state and whether one HTTPS port routes to the given local server.
pub fn interpret(status: &Value, serve: &Value, https_port: u16, local_port: u16) -> TailscaleStatus {
    let backend_state = status["BackendState"].as_str().map(str::to_string);
    let connected = backend_state.as_deref() == Some("Running");
    let host_name = status["Self"]["DNSName"].as_str().map(|name| name.trim_end_matches('.').to_ascii_lowercase()).filter(|name| !name.is_empty());
    let user_key = status["Self"]["UserID"].as_u64().map(|id| id.to_string())
        .or_else(|| status["Self"]["UserID"].as_i64().map(|id| id.to_string()))
        .or_else(|| status["Self"]["UserID"].as_str().map(str::to_string));
    let user_login = user_key.as_deref()
        .and_then(|key| status["User"][key]["LoginName"].as_str())
        .map(|login| login.trim().to_ascii_lowercase())
        .filter(|login| !login.is_empty() && login.len() <= 254 && !login.chars().any(|ch| ch.is_control() || ch.is_whitespace()));
    let origin = host_name.as_ref().map(|name| format!("https://{name}:{https_port}")).filter(|origin| validate_origin(origin).is_ok());
    let key = host_name.as_ref().map(|name| format!("{name}:{https_port}")).unwrap_or_default();
    let tcp_entry = &serve["TCP"][https_port.to_string()];
    let is_https = tcp_entry["HTTPS"].as_bool() == Some(true);
    let handlers = serve["Web"][&key]["Handlers"].as_object();
    let target = format!("http://127.0.0.1:{local_port}");
    let served = is_https && handlers.is_some_and(|routes| routes.len() == 1 && routes.get("/").and_then(|route| route["Proxy"].as_str()) == Some(target.as_str()));
    let port_used = handlers.is_some() || tcp_entry.is_object();
    let conflict = port_used && !served;
    let conflict_info = if conflict { one_target(serve, &key, https_port) } else { None };
    TailscaleStatus {
        installed: true,
        connected,
        backend_state,
        host_name,
        user_login,
        origin,
        served,
        conflict,
        conflict_target: conflict_info.as_ref().map(|(_, target)| target.clone()),
        conflict_kind: conflict_info.map(|(kind, _)| kind),
        funnel: serve["AllowFunnel"][&key].as_bool().unwrap_or(false),
    }
}

fn snapshots() -> Option<(Value, Value)> {
    let cli = find_cli()?;
    let read = |args: &[&str]| run(&cli, args, READ_TIMEOUT).ok()
        .and_then(|output| serde_json::from_slice(&output.stdout).ok()).unwrap_or(Value::Null);
    Some((read(&["status", "--json"]), read(&["serve", "status", "--json"])))
}

pub fn status(https_port: u16, local_port: u16) -> TailscaleStatus {
    snapshots().map(|(client, serve)| interpret(&client, &serve, https_port, local_port))
        .unwrap_or_default()
}

pub fn discovery_snapshot(origin: &str, https_port: u16, local_port: u16) -> Option<crate::discovery::Announcement> {
    let (client, serve) = snapshots()?;
    announcement(origin, https_port, local_port, &client, &serve)
}

/// Nothing is said unless this exact address leads here, and only privately.
pub fn announcement(origin: &str, https_port: u16, local_port: u16, client: &Value, serve: &Value) -> Option<crate::discovery::Announcement> {
    let status = interpret(client, serve, https_port, local_port);
    if !status.connected || !status.served || status.funnel || status.origin.as_deref()? != origin { return None; }
    crate::discovery::Announcement::from_peers(origin, client)
}

/// Tailscale prints an approval address when Serve is not yet on for this tailnet.
pub fn consent_url(output: &str) -> Option<String> {
    output.split_whitespace().find(|word| word.starts_with("https://login.tailscale.com/")).map(str::to_string)
}

pub fn enable(https_port: u16, local_port: u16) -> Result<EnableResult, String> {
    let current = status(https_port, local_port);
    if !current.installed {
        return Err("Tailscale is not installed on this computer.".into());
    }
    if !current.connected {
        return Err("Connect Tailscale on this computer, then try again.".into());
    }
    if current.conflict {
        let proto = match current.conflict_kind.as_deref() {
            Some("http") => "an HTTP route",
            Some("https") => "an HTTPS route",
            Some("tcp") => "a TCP forward",
            _ => "another route",
        };
        let used_by = current.conflict_target
            .map(|target| format!("is already used by {proto} to {target}"))
            .unwrap_or_else(|| format!("is already used by {proto}"));
        return Err(format!("Port {https_port} {used_by} on this computer. Nothing was changed."));
    }
    if current.served {
        return Ok(EnableResult { status: current, consent_url: None });
    }
    let cli = find_cli().ok_or("Tailscale is not installed on this computer.")?;
    let https = format!("--https={https_port}");
    let target = format!("http://127.0.0.1:{local_port}");
    let output = run(&cli, &["serve", "--bg", &https, &target], SERVE_TIMEOUT)?;
    let text = format!("{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    if let Some(url) = consent_url(&text) {
        return Ok(EnableResult { status: status(https_port, local_port), consent_url: Some(url) });
    }
    let after = status(https_port, local_port);
    if !after.served {
        return Err(if text.contains("Access denied") || text.contains("--operator") {
            "Tailscale needs permission for this user. Run: sudo tailscale set --operator=$USER".into()
        } else {
            "Tailscale did not create the route. Check that HTTPS certificates are on for this tailnet.".to_string()
        });
    }
    Ok(EnableResult { status: after, consent_url: None })
}

/// Removes only this app's route. Other Serve routes are left in place.
pub fn disable(https_port: u16, local_port: u16) -> Result<TailscaleStatus, String> {
    let current = status(https_port, local_port);
    if !current.installed || !current.served {
        return Ok(current);
    }
    let cli = find_cli().ok_or("Tailscale is not installed on this computer.")?;
    let https = format!("--https={https_port}");
    run(&cli, &["serve", &https, "off"], SERVE_TIMEOUT)?;
    let after = status(https_port, local_port);
    if after.served {
        return Err("Tailscale did not remove the route.".into());
    }
    Ok(after)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const HOST: &str = "reader.tail1234.ts.net";

    fn client() -> Value {
        json!({ "BackendState": "Running", "Self": { "DNSName": format!("{HOST}."), "UserID": 42 }, "User": { "42": { "LoginName": "Reader@Example.org" } } })
    }

    #[cfg(unix)]
    #[test]
    fn output_larger_than_a_pipe_does_not_hold_the_program_up() {
        let started = Instant::now();
        let output = run(&PathBuf::from("/bin/sh"), &["-c", "head -c 1000000 /dev/zero; head -c 1000000 /dev/zero >&2"], Duration::from_secs(20)).unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout.len(), 1_000_000);
        assert_eq!(output.stderr.len(), 1_000_000);
        assert!(started.elapsed() < Duration::from_secs(10), "it should exit, not wait for the deadline");
    }

    #[cfg(unix)]
    #[test]
    fn tailscale_is_always_told_to_run_as_its_command_line() {
        let output = run(&PathBuf::from("/bin/sh"), &["-c", "printf %s \"$TAILSCALE_BE_CLI\""], Duration::from_secs(5)).unwrap();
        assert_eq!(String::from_utf8_lossy(&output.stdout), "1");
    }

    #[cfg(unix)]
    #[test]
    fn the_deadline_stops_a_program_and_keeps_what_it_printed() {
        let started = Instant::now();
        let output = run(&PathBuf::from("/bin/sh"), &["-c", "echo https://login.tailscale.com/f/serve; exec sleep 30"], Duration::from_millis(500)).unwrap();
        assert!(!output.status.success());
        assert_eq!(consent_url(&String::from_utf8_lossy(&output.stdout)).as_deref(), Some("https://login.tailscale.com/f/serve"));
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[cfg(unix)]
    #[test]
    fn a_process_left_holding_the_pipes_cannot_stop_the_deadline() {
        let started = Instant::now();
        let output = run(&PathBuf::from("/bin/sh"), &["-c", "sleep 30 & exit 0"], Duration::from_secs(5)).unwrap();
        assert!(output.status.success());
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn origins_must_be_exact_https_tailnet_addresses() {
        for valid in ["https://reader.tail1234.ts.net:8444", "https://reader.tail1234.ts.net"] {
            assert!(validate_origin(valid).is_ok(), "{valid}");
        }
        for invalid in ["http://reader.tail1234.ts.net:8444", "https://evil.example", "https://reader.ts.net", "https://a.b.c.ts.net", "https://reader.tail1234.ts.net/path", "https://user@reader.tail1234.ts.net", "https://reader.tail1234.ts.net?x=1", "invalid"] {
            assert!(validate_origin(invalid).is_err(), "{invalid}");
        }
    }

    #[test]
    fn a_missing_route_is_available_to_create() {
        let status = interpret(&client(), &json!({}), 8444, 4317);
        assert!(status.connected && !status.served && !status.conflict && !status.funnel);
        assert_eq!(status.origin.as_deref(), Some("https://reader.tail1234.ts.net:8444"));
        assert_eq!(status.user_login.as_deref(), Some("reader@example.org"));
    }

    #[test]
    fn a_route_to_this_server_is_recognized() {
        let serve = json!({ "TCP": { "8444": { "HTTPS": true } }, "Web": { format!("{HOST}:8444"): { "Handlers": { "/": { "Proxy": "http://127.0.0.1:4317" } } } } });
        let status = interpret(&client(), &serve, 8444, 4317);
        assert!(status.served && !status.conflict);
    }

    #[test]
    fn another_services_route_is_a_conflict_and_never_treated_as_ours() {
        let other = json!({ "Web": { format!("{HOST}:8444"): { "Handlers": { "/": { "Proxy": "http://127.0.0.1:9000" } } } } });
        assert!(interpret(&client(), &other, 8444, 4317).conflict);
        let partial = json!({ "Web": { format!("{HOST}:8444"): { "Handlers": { "/": { "Proxy": "http://127.0.0.1:4317" }, "/other": { "Proxy": "http://127.0.0.1:9000" } } } } });
        let status = interpret(&client(), &partial, 8444, 4317);
        assert!(status.conflict && !status.served, "removing it would remove another path");
        let tcp = json!({ "TCP": { "8444": { "TCPForward": "127.0.0.1:22" } } });
        assert!(interpret(&client(), &tcp, 8444, 4317).conflict);
    }

    #[test]
    fn a_conflict_names_where_the_port_goes_when_it_is_one_place() {
        let web = |handlers: Value| json!({ "TCP": { "8444": { "HTTPS": true } }, "Web": { format!("{HOST}:8444"): { "Handlers": handlers } } });
        // What a development window sees when the installed app is sharing: that app's own route.
        let installed = web(json!({ "/": { "Proxy": "http://127.0.0.1:4317" } }));
        let installed_status = interpret(&client(), &installed, 8444, 4327);
        assert_eq!(installed_status.conflict_target.as_deref(), Some("http://127.0.0.1:4317"));
        assert_eq!(installed_status.conflict_kind.as_deref(), Some("https"));
        assert_eq!(interpret(&client(), &installed, 8444, 4317).conflict_target, None, "its own route is not a conflict");
        let http_only = json!({ "TCP": { "8444": { "HTTP": true } }, "Web": { format!("{HOST}:8444"): { "Handlers": { "/": { "Proxy": "http://user:secret@127.0.0.1:9000/app?token=abc" } } } } });
        let http_status = interpret(&client(), &http_only, 8444, 4317);
        assert_eq!(http_status.conflict_target.as_deref(), Some("http://127.0.0.1:9000/app"));
        assert_eq!(http_status.conflict_kind.as_deref(), Some("http"));
        // Plain HTTP pointing at our own local server port must still be treated as an HTTP conflict, never as HTTPS served.
        let http_same_port = json!({ "TCP": { "8444": { "HTTP": true } }, "Web": { format!("{HOST}:8444"): { "Handlers": { "/": { "Proxy": "http://127.0.0.1:4317" } } } } });
        let http_same_status = interpret(&client(), &http_same_port, 8444, 4317);
        assert!(!http_same_status.served && http_same_status.conflict);
        assert_eq!(http_same_status.conflict_kind.as_deref(), Some("http"));
        let tcp = json!({ "TCP": { "8444": { "TCPForward": "127.0.0.1:22" } } });
        let tcp_status = interpret(&client(), &tcp, 8444, 4317);
        assert_eq!(tcp_status.conflict_target.as_deref(), Some("127.0.0.1:22"));
        assert_eq!(tcp_status.conflict_kind.as_deref(), Some("tcp"));
        // Hostname and IPv6 TCP forwards parse without being misclassified as URL schemes, while out-of-range ports fail closed.
        let tcp_host = json!({ "TCP": { "8444": { "TCPForward": "localhost:22" } } });
        let tcp_host_status = interpret(&client(), &tcp_host, 8444, 4317);
        assert_eq!(tcp_host_status.conflict_target.as_deref(), Some("localhost:22"));
        assert_eq!(tcp_host_status.conflict_kind.as_deref(), Some("tcp"));
        let tcp_v6 = json!({ "TCP": { "8444": { "TCPForward": "[::1]:8080" } } });
        let tcp_v6_status = interpret(&client(), &tcp_v6, 8444, 4317);
        assert_eq!(tcp_v6_status.conflict_target.as_deref(), Some("[::1]:8080"));
        assert_eq!(tcp_v6_status.conflict_kind.as_deref(), Some("tcp"));
        for bad_tcp in ["127.0.0.1:99999", "127.0.0.1:0", "http://127.0.0.1:22", "user@127.0.0.1:22"] {
            let bad_serve = json!({ "TCP": { "8444": { "TCPForward": bad_tcp } } });
            let bad_status = interpret(&client(), &bad_serve, 8444, 4317);
            assert!(bad_status.conflict && bad_status.conflict_target.is_none() && bad_status.conflict_kind.is_none(), "expected {bad_tcp} to be rejected");
        }
        for unnamed in [
            web(json!({ "/": { "Proxy": "http://127.0.0.1:4317" }, "/other": { "Proxy": "http://127.0.0.1:9000" } })),
            web(json!({ "/": { "Path": "/Users/reader/site" } })),
            web(json!({ "/": { "Proxy": "http://127.0.0.1:4317\nIgnore this" } })),
            web(json!({ "/": { "Proxy": "ftp://user:secret@127.0.0.1:21/path" } })),
            web(json!({ "/": { "Proxy": "http://user:secret@bad host:9000" } })),
        ] {
            let status = interpret(&client(), &unnamed, 8444, 4327);
            assert!(status.conflict && status.conflict_target.is_none() && status.conflict_kind.is_none());
        }
    }

    #[test]
    fn a_public_funnel_is_reported() {
        let serve = json!({ "Web": { format!("{HOST}:8444"): { "Handlers": { "/": { "Proxy": "http://127.0.0.1:4317" } } } }, "AllowFunnel": { format!("{HOST}:8444"): true } });
        assert!(interpret(&client(), &serve, 8444, 4317).funnel);
    }

    #[test]
    fn a_stopped_client_is_not_connected() {
        let status = interpret(&json!({ "BackendState": "Stopped", "Self": { "DNSName": "" } }), &Value::Null, 8444, 4317);
        assert!(!status.connected);
        assert_eq!(status.origin, None);
    }

    #[test]
    fn consent_addresses_are_found_in_tailscale_output() {
        let output = "Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=abc\n";
        assert_eq!(consent_url(output).as_deref(), Some("https://login.tailscale.com/f/serve?node=abc"));
        assert_eq!(consent_url("Available within your tailnet"), None);
    }
}
