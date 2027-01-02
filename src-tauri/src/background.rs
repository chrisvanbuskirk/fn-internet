//! A server that's already running by itself, for the app to join instead of starting one of its own. It keeps a socket
//! beside the app's settings, which only this account can open, and says there what a server the app started says on its
//! pipe. `src/adapters/owner-socket.ts` is the other end, and says why Windows has a door instead.
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::Shutdown;
use std::path::Path;
use std::time::Duration;

/// What's beside the settings while a server runs by itself: its socket, or on Windows the file that says where its door is.
pub const MEETING_PLACE: &str = if cfg!(windows) { "server-door.json" } else { "server.sock" };

/// It answers at once unless it's busy upgrading the library, and the app's window waits for this.
const HELLO_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_HELLO: u64 = 16 * 1024;

#[cfg(unix)]
type Stream = std::os::unix::net::UnixStream;
#[cfg(not(unix))]
type Stream = std::net::TcpStream;

#[cfg(unix)]
fn connect(socket: &Path) -> io::Result<Stream> {
    Stream::connect(socket)
}

#[cfg(not(unix))]
fn connect(socket: &Path) -> io::Result<Stream> {
    door::knock(socket)
}

/// A port of this computer's own, and two words that only someone who can read this account's files knows. The app says one,
/// and believes nothing until it has heard the other: a server that was killed leaves its file, and anyone can have its port.
#[cfg(any(not(unix), test))]
mod door {
    use std::fs;
    use std::io::{self, ErrorKind, Read, Write};
    use std::net::{Ipv4Addr, SocketAddr, TcpStream};
    use std::path::Path;
    use std::time::{Duration, Instant};

    /// The system itself takes the connection, whatever the server is doing. Windows tries a port nobody has for two seconds.
    const KNOCK_TIMEOUT: Duration = Duration::from_millis(500);

    #[derive(serde::Deserialize)]
    struct Door {
        port: u16,
        ask: String,
        answer: String,
    }

    pub fn knock(file: &Path) -> io::Result<TcpStream> {
        let door: Door = serde_json::from_slice(&fs::read(file)?)?;
        if [&door.ask, &door.answer].iter().any(|word| word.len() != 64 || !word.bytes().all(|byte| byte.is_ascii_hexdigit())) {
            return Err(io::Error::from(ErrorKind::InvalidData));
        }
        let mut stream = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, door.port)), KNOCK_TIMEOUT)?;
        let until = Instant::now() + super::HELLO_TIMEOUT;
        stream.set_write_timeout(Some(super::HELLO_TIMEOUT))?;
        stream.write_all(format!("{}\n", door.ask).as_bytes())?;
        // No more than the answer, because what follows is for whoever this is given to.
        let mut heard = vec![0; door.answer.len() + 1];
        let mut so_far = 0;
        while so_far < heard.len() {
            let left = until.checked_duration_since(Instant::now()).filter(|left| !left.is_zero()).ok_or(ErrorKind::TimedOut)?;
            stream.set_read_timeout(Some(left))?;
            match stream.read(&mut heard[so_far..])? {
                0 => return Err(io::Error::from(ErrorKind::UnexpectedEof)),
                more => so_far += more,
            }
        }
        if heard != format!("{}\n", door.answer).as_bytes() {
            return Err(io::Error::from(ErrorKind::PermissionDenied));
        }
        Ok(stream)
    }
}

pub type Events = BufReader<Stream>;

/// Who answers at the socket.
pub enum Found {
    Nobody,
    /// One this app can use.
    Ours(Background, Events),
    /// One with this app's library and another version, from before the app was replaced.
    OtherVersion(Background, Events),
}

pub struct Background {
    stream: Stream,
}

impl Background {
    /// Asks it to finish and close, as closing the pipe asks a server the app started. It says so by closing the socket.
    pub fn stop(&self) {
        let _ = self.stream.set_write_timeout(Some(HELLO_TIMEOUT));
        let _ = (&self.stream).write_all(b"{\"do\":\"stop\"}\n");
    }

    /// Stops listening to it. It carries on.
    pub fn leave(&self) {
        let _ = self.stream.shutdown(Shutdown::Both);
    }

    /// Asks it to finish, and waits until it has, for as long as it says nothing more than this.
    pub fn end(self, mut events: Events, limit: Duration) {
        self.stop();
        let _ = self.stream.set_read_timeout(Some(limit));
        let _ = io::copy(&mut events, &mut io::sink());
    }
}

fn same_folder(a: &Path, b: &Path) -> bool {
    a == b || matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b)
}

/// This window's library is the only one it may show. Without a folder of its own, that's the default one, which only the
/// server knows the place of.
fn our_library(hello: &serde_json::Value, data_dir: Option<&Path>) -> bool {
    hello["event"] == "hello"
        && match data_dir {
            Some(folder) => hello["dataDir"].as_str().is_some_and(|theirs| same_folder(Path::new(theirs), folder)),
            None => hello["defaultLibrary"] == true,
        }
}

fn greet(socket: &Path) -> Option<(serde_json::Value, Background, Events)> {
    let stream = connect(socket).ok()?;
    stream.set_read_timeout(Some(HELLO_TIMEOUT)).ok()?;
    let mut events = BufReader::new(stream.try_clone().ok()?);
    let mut first = String::new();
    events.by_ref().take(MAX_HELLO).read_line(&mut first).ok()?;
    let hello = serde_json::from_str(&first).ok()?;
    stream.set_read_timeout(None).ok()?;
    Some((hello, Background { stream }, events))
}

/// Finds the one running here. The window and its server are always one version, so with any but ours the app starts its
/// own server, which then says that the library is in use, and by which version.
pub fn find(socket: &Path, version: &str, data_dir: Option<&Path>) -> Found {
    match greet(socket) {
        Some((hello, server, events)) if our_library(&hello, data_dir) => {
            if hello["version"] == version { Found::Ours(server, events) } else { Found::OtherVersion(server, events) }
        }
        _ => Found::Nobody,
    }
}

/// Whether one is running here, whoever's it is.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn answers(socket: &Path) -> bool {
    greet(socket).is_some()
}

/// Asks the one running here to finish, whoever's it is, and waits until it has.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn end(socket: &Path, limit: Duration) {
    if let Some((_, server, events)) = greet(socket) {
        server.end(events, limit);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{TcpListener, TcpStream};
    use std::path::PathBuf;
    use std::thread;

    const ASK: &str = "00000000000000000000000000000000000000000000000000000000000000aa";
    const ANSWER: &str = "00000000000000000000000000000000000000000000000000000000000000bb";

    fn leave_word(folder: &Path, port: u16) -> PathBuf {
        let file = folder.join("server-door.json");
        fs::write(&file, serde_json::json!({ "port": port, "ask": ASK, "answer": ANSWER }).to_string()).unwrap();
        file
    }

    /// Lets in whoever says the word, as `owner-socket.ts` does.
    fn let_in(listener: &TcpListener) -> TcpStream {
        let (mut stream, _) = listener.accept().unwrap();
        let mut said = vec![0; ASK.len() + 1];
        stream.read_exact(&mut said).unwrap();
        assert_eq!(said, format!("{ASK}\n").as_bytes());
        stream.write_all(format!("{ANSWER}\n").as_bytes()).unwrap();
        stream
    }

    #[cfg(unix)]
    fn open(folder: &Path) -> (PathBuf, std::os::unix::net::UnixListener) {
        let socket = folder.join("server.sock");
        let _ = fs::remove_file(&socket);
        let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        (socket, listener)
    }

    #[cfg(unix)]
    fn accept(listener: &std::os::unix::net::UnixListener) -> Stream {
        listener.accept().unwrap().0
    }

    #[cfg(not(unix))]
    fn open(folder: &Path) -> (PathBuf, TcpListener) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        (leave_word(folder, listener.local_addr().unwrap().port()), listener)
    }

    #[cfg(not(unix))]
    fn accept(listener: &TcpListener) -> Stream {
        let_in(listener)
    }

    /// A server that says these lines to whoever comes, then gives back what it was asked, or nothing for one that left.
    fn server(folder: &Path, lines: &str) -> (PathBuf, thread::JoinHandle<String>) {
        let (socket, listener) = open(folder);
        let lines = lines.to_string();
        let asked = thread::spawn(move || {
            let mut stream = accept(&listener);
            stream.write_all(lines.as_bytes()).unwrap();
            let mut asked = String::new();
            let _ = BufReader::new(stream).read_line(&mut asked);
            asked
        });
        (socket, asked)
    }

    fn join(socket: &Path, version: &str, data_dir: Option<&Path>) -> Option<(Background, Events)> {
        match find(socket, version, data_dir) {
            Found::Ours(server, events) => Some((server, events)),
            _ => None,
        }
    }

    #[test]
    fn it_joins_a_server_of_its_own_version_and_library_and_hears_what_comes_next() {
        let dir = tempfile::tempdir().unwrap();
        let hello = serde_json::json!({ "event": "hello", "version": "1.2.3", "dataDir": dir.path(), "defaultLibrary": false });
        let (socket, asked) = server(dir.path(), &format!("{hello}\n{{\"event\":\"listening\"}}\n"));
        let (background, events) = join(&socket, "1.2.3", Some(&dir.path().join("..").join(dir.path().file_name().unwrap()))).unwrap();
        assert_eq!(events.lines().next().unwrap().unwrap(), "{\"event\":\"listening\"}");
        background.stop();
        assert_eq!(asked.join().unwrap(), "{\"do\":\"stop\"}\n");
    }

    #[test]
    fn leaving_asks_nothing_of_it() {
        let dir = tempfile::tempdir().unwrap();
        let (socket, asked) = server(dir.path(), "{\"event\":\"hello\",\"version\":\"1.2.3\",\"dataDir\":\"/elsewhere\",\"defaultLibrary\":true}\n");
        let (background, mut events) = join(&socket, "1.2.3", None).unwrap();
        background.leave();
        assert_eq!(asked.join().unwrap(), "");
        assert_eq!(events.read_line(&mut String::new()).unwrap(), 0, "and what was listening to it hears the end");
    }

    #[test]
    fn one_of_another_version_can_be_asked_to_make_way() {
        let dir = tempfile::tempdir().unwrap();
        let (socket, asked) = server(dir.path(), "{\"event\":\"hello\",\"version\":\"1.2.2\",\"dataDir\":\"/elsewhere\",\"defaultLibrary\":true}\n{\"event\":\"listening\"}\n");
        let Found::OtherVersion(older, events) = find(&socket, "1.2.3", None) else { panic!("it has this app's library") };
        older.end(events, Duration::from_secs(10));
        assert_eq!(asked.join().unwrap(), "{\"do\":\"stop\"}\n");
        let (socket, _asked) = server(dir.path(), "{\"event\":\"hello\",\"version\":\"1.2.2\",\"dataDir\":\"/elsewhere\",\"defaultLibrary\":false}\n");
        assert!(matches!(find(&socket, "1.2.3", None), Found::Nobody), "one on another library is left alone");
    }

    #[test]
    fn it_joins_no_other_server() {
        let dir = tempfile::tempdir().unwrap();
        let hello = |version: &str, default: bool| format!("{}\n", serde_json::json!({ "event": "hello", "version": version, "dataDir": dir.path(), "defaultLibrary": default }));
        let other = tempfile::tempdir().unwrap();
        for (said, library, why) in [
            (hello("1.2.4", true), None, "a newer one"),
            (hello("1.2.3", false), None, "one on a library that was chosen for it"),
            (hello("1.2.3", true), Some(other.path()), "one on the default library, for an app with its own"),
            ("{\"event\":\"listening\",\"version\":\"1.2.3\",\"defaultLibrary\":true}\n".into(), None, "one that doesn't say who it is first"),
            ("not json\n".into(), None, "something else"),
            (String::new(), None, "one that says nothing"),
        ] {
            let (socket, _asked) = server(dir.path(), &said);
            assert!(join(&socket, "1.2.3", library).is_none(), "{why}");
        }
        assert!(join(&dir.path().join("nobody.sock"), "1.2.3", None).is_none());
        // What a server that was killed leaves behind.
        let (stale, listener) = open(dir.path());
        drop(listener);
        assert!(stale.exists() && join(&stale, "1.2.3", None).is_none());
    }

    #[test]
    fn at_a_door_it_hears_the_word_before_it_believes_anything() {
        let dir = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let file = leave_word(dir.path(), listener.local_addr().unwrap().port());
        let served = thread::spawn(move || {
            let mut stream = let_in(&listener);
            stream.write_all(b"hello\n").unwrap();
            // Whoever has the port after it was killed: it can say anything but the answer.
            for says in [ASK.to_string() + "\n", "{\"event\":\"hello\"}\n".repeat(20), String::new()] {
                let (mut stream, _) = listener.accept().unwrap();
                let _ = stream.write_all(says.as_bytes());
            }
        });
        let mut next = String::new();
        BufReader::new(door::knock(&file).unwrap()).read_line(&mut next).unwrap();
        assert_eq!(next, "hello\n", "and nothing that followed is lost");
        for _ in 0..3 {
            assert!(door::knock(&file).is_err());
        }
        served.join().unwrap();
        let started = std::time::Instant::now();
        assert!(door::knock(&file).is_err());
        assert!(started.elapsed() < Duration::from_secs(2), "the window waits for this");
        for left in ["", "{}", "{\"port\":1,\"ask\":\"\",\"answer\":\"\"}"] {
            fs::write(&file, left).unwrap();
            assert!(door::knock(&file).is_err());
        }
    }

    #[test]
    fn whoever_holds_the_door_for_long_is_left() {
        let dir = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let file = leave_word(dir.path(), listener.local_addr().unwrap().port());
        let slow = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            while stream.write_all(b"0").is_ok() {
                thread::sleep(Duration::from_millis(200));
            }
        });
        let started = std::time::Instant::now();
        assert!(door::knock(&file).is_err());
        assert!(started.elapsed() < HELLO_TIMEOUT + Duration::from_secs(1));
        slow.join().unwrap();
    }
}
