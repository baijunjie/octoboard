//! `address`: the address to open the running daemon at in a browser, its key included, and
//! `address --rotate`, which replaces the owner key first.

use std::path::Path;
use std::time::Duration;

use anyhow::{Context, Result};

use crate::browser::browser_address;
use crate::instance_lock;
use crate::owner_record::Owner;

use super::background::{not_running, request_over_loopback, Asked, NOT_RUNNING, RESTART_WAIT};
use super::succession::{find_daemon, Found};

/// Prints the address to open the running daemon at in a browser, its key included, as one line on
/// stdout: `http://127.0.0.1:<port>/?key=<key>`, a loopback address a browser treats as a secure
/// context: the browser port's while browser access serves, which a browser on this computer opens
/// as it is, else the one address the forward `octoboardd address` prints for the owner socket
/// binds on the owner's machine while remote access serves it. Exits 3 when no daemon runs. The key
/// is the owner key when the daemon's record says it accepts one and `owner.key` holds one, which
/// outlives the daemon, else the launch key from the daemon's owner-only record. Only the daemon's
/// own user obtains either. The desktop application's daemon with neither setting on has no
/// address for a browser, which is said with status 1, and on Windows, whose owner pipe is no
/// browser's way in, with remote access on alone likewise.
///
/// With `rotate`, the owner key is replaced first (see [`rotate_owner_key`]) and the address
/// printed is the new one's, except where the daemon does not take an owner key: it is the launch
/// key's, and the new owner key is for the next daemon that serves the browser.
pub(super) fn print_address(rotate: bool) -> Result<i32> {
    let result = print_address_of(rotate, false);
    if rotate {
        eprintln!(
            "Rotation covers browser and SSH access only. Review paired devices with \
             `octoboardd direct list` and remove access with `octoboardd direct revoke <device-id>`."
        );
    }
    result
}

/// [`print_address`], waiting through a daemon that holds the lock but has not recorded itself when
/// `through_unrecorded`: it is a daemon this command saw start, whose record is yet to come.
fn print_address_of(rotate: bool, through_unrecorded: bool) -> Result<i32> {
    let owner = match find_daemon(RESTART_WAIT, through_unrecorded)? {
        Found::NotRunning { .. } => {
            if rotate {
                return match rotate_without_daemon(
                    &crate::paths::data_dir(),
                    instance_lock::is_running,
                )? {
                    Some(status) => Ok(status),
                    // A daemon started while the file was being replaced, and may have read the
                    // earlier key before it was: rotate through the daemon, which keeps the file
                    // and its memory alike. It has only just started, so its record may be still
                    // to come: wait through a daemon that has not recorded itself yet.
                    None => print_address_of(true, true),
                };
            }
            eprintln!("{}", not_running());
            return Ok(NOT_RUNNING);
        }
        Found::Running { owner, .. } => owner,
        Found::Unrecorded => {
            eprintln!(
                "{} is running, but its address is not known (it may still be starting or \
                 stopping)",
                crate::APP_NAME
            );
            return Ok(1);
        }
    };
    let data = crate::paths::data_dir();
    let Some(key) = owner.recorded_key() else {
        eprintln!("{}", address_key_not_recorded(&owner));
        return Ok(1);
    };
    if owner.follows_application == Some(true) && !owner.takes_key_anywhere() {
        return both_off(rotate, &data);
    }
    if rotate && owner.takes_key_anywhere() {
        return rotate_owner_key(&owner, &key, &data);
    }
    if rotate {
        return rotate_for_daemon_without_owner_key(&owner, &key, &data);
    }
    if no_browser_way(&owner) {
        eprintln!("{}", browser_access_off_note(false));
        return Ok(1);
    }
    let (address, shown, lasting) = address_to_print(&owner, &key, &data);
    if !lasting {
        eprintln!(
            "the address printed lasts only until {} restarts, as owner.key is missing or holds no \
             usable key; `octoboardd address --rotate` makes a lasting one",
            crate::APP_NAME
        );
    }
    println!("{address}");
    if owner.takes_key_anywhere() {
        note_browser_forward(&owner, &data, &shown);
    } else if crate::browser::socket::AVAILABLE {
        eprintln!("{}", no_browser_note());
    }
    Ok(0)
}

/// Says on stderr how the address of `owner`, a daemon that serves the browser on its way in (its
/// browser port, else the owner socket), is reached from the owner's machine, and whether the
/// daemon accepts `key` there.
fn note_browser_forward(owner: &Owner, data: &Path, key: &str) {
    let notes = match owner.browser_port {
        Some(port) => port_address_notes(port, key),
        None => address_notes(address_port(owner), data, key),
    };
    for note in notes {
        eprintln!("{note}");
    }
}

/// The address `address` prints for `owner`, the key in it, and whether it is one that outlives
/// the daemon: with the owner key when the daemon accepts one and `data` holds one, else with the
/// launch key `key`. A daemon that takes no owner key has no lasting address to lose, so it counts
/// as one.
fn address_to_print(owner: &Owner, key: &str, data: &Path) -> (String, String, bool) {
    let owner_key = owner
        .takes_key_anywhere()
        .then(|| crate::owner_key::read_in(data))
        .flatten();
    let lasting = owner_key.is_some() || !owner.takes_key_anywhere();
    let shown = owner_key.unwrap_or_else(|| key.to_owned());
    (browser_address(address_port(owner), &shown), shown, lasting)
}

/// The port of the address printed for `owner`, which is also the one its forward binds on the
/// browser's machine: for a daemon that takes the owner key, the fixed port its Settings show too,
/// since the daemon's own port is one the system assigns at each start: on Windows and macOS, and
/// in the server form where it is turned on, the port it serves the browser at, which its record
/// names (the default browser port where it has none open); for a daemon that takes none, whose
/// address carries the launch key and is for programs, its own.
fn address_port(owner: &Owner) -> u16 {
    if owner.follows_application == Some(true) || owner.takes_key_anywhere() {
        owner
            .browser_port
            .unwrap_or(crate::coordinator::remote_access::DEFAULT_BROWSER_PORT)
    } else {
        owner.port
    }
}

/// Whether the browser has no way to the address of `owner`, a daemon that takes the owner key
/// only at its owner endpoint on a host with no socket (the owner pipe is no browser's way in):
/// browser access is off.
fn no_browser_way(owner: &Owner) -> bool {
    owner.takes_owner_key && owner.browser_port.is_none() && !crate::browser::socket::AVAILABLE
}

/// `address` for the desktop application's daemon while neither remote access nor browser access
/// is on: there is no address for a browser, which is said on stderr with status 1. With `rotate`,
/// the owner key in `data` is replaced all the same, for when one is turned on, and the status is
/// 0.
fn both_off(rotate: bool, data: &Path) -> Result<i32> {
    if rotate {
        crate::owner_key::replace_in(data).context("replacing the owner key")?;
    }
    eprintln!("{}", both_off_note(rotate));
    Ok(if rotate { 0 } else { 1 })
}

/// What `address` says of the desktop application's daemon while neither setting is on.
fn both_off_note(rotated: bool) -> String {
    let rotated = if rotated {
        "the owner key was replaced, for when one is turned on; "
    } else {
        ""
    };
    format!(
        "{rotated}neither browser access nor remote access to the {app} application's daemon is \
         on: turn on Allow browser access in its Settings, under Remote access, or run \
         `octoboardd browser on`, for a browser address",
        app = crate::APP_NAME
    )
}

/// What `address` says of the desktop application's daemon where only remote access is on and
/// there is no socket for a browser to be forwarded to (Windows).
fn browser_access_off_note(rotated: bool) -> String {
    let rotated = if rotated {
        "the owner key was replaced; "
    } else {
        ""
    };
    format!(
        "{rotated}browser access to the {app} application's daemon is off, and remote access \
         gives a browser no address here: turn on Allow browser access in its Settings, under \
         Remote access, or run `octoboardd browser on`, for a browser address",
        app = crate::APP_NAME
    )
}

/// `address --rotate` for a running daemon that takes no owner key: replaces the owner key in
/// `data` for the next daemon that serves the browser, says so on stderr, and prints the launch-key
/// address of the running one.
fn rotate_for_daemon_without_owner_key(owner: &Owner, key: &str, data: &Path) -> Result<i32> {
    crate::owner_key::replace_in(data).context("replacing the owner key")?;
    eprintln!(
        "the running {} does not take the owner key (it is an earlier build, serves no browser, or \
         could not read or write owner.key at its start); the next daemon that serves the browser \
         takes the new one",
        crate::APP_NAME
    );
    println!("{}", browser_address(owner.port, key));
    Ok(0)
}

/// Why `address` cannot print the address of a daemon whose launch key is not recorded.
fn address_key_not_recorded(owner: &Owner) -> String {
    format!(
        "{} is running (pid {}, port {}), but its key is not recorded: it may be an earlier \
         build, which a restart with this build replaces, or one that could not record it, \
         as its log says",
        crate::APP_NAME,
        owner.identity.pid.0,
        owner.port
    )
}

/// Asks the running daemon `owner` names to replace its owner key, presenting its launch key
/// `key`, and prints the address with the new one. A refusal or a failure is said on stderr, with
/// status 1 and nothing on stdout.
fn rotate_owner_key(owner: &Owner, key: &str, data: &Path) -> Result<i32> {
    let failed = |what: String| {
        eprintln!("the owner key was not rotated: {what}");
        Ok(1)
    };
    match request_over_loopback(owner, key, "/owner-key/rotate") {
        Ok(Asked::Accepted) => {}
        Ok(Asked::Refused(message)) => return failed(format!("the daemon refused: {message}")),
        Ok(Asked::Gone) => return failed("the daemon no longer accepts connections".to_owned()),
        Err(err) => return failed(format!("{err:#}")),
    }
    match crate::owner_key::read_in(data) {
        Some(_) if no_browser_way(owner) => {
            eprintln!("{}", browser_access_off_note(true));
            Ok(0)
        }
        Some(new) => {
            println!("{}", browser_address(address_port(owner), &new));
            note_browser_forward(owner, data, &new);
            Ok(0)
        }
        None => failed("the daemon took the request, but owner.key holds no key".to_owned()),
    }
}

/// `address --rotate` with no daemon running: replaces the owner key in the data directory `data`
/// for the next daemon that serves the browser, unless there is no data directory, which it does
/// not create. Prints nothing on stdout, and exits 3 as `address` does.
///
/// The instance lock cannot be held while the file is written (it is the daemon's for its
/// lifetime, and a probe holds it for a moment), so `running` is asked again afterwards: `None`
/// when a daemon holds the lock by then, which the caller rotates through instead.
fn rotate_without_daemon(data: &Path, running: impl Fn() -> Result<bool>) -> Result<Option<i32>> {
    if crate::hostfs::require_directory(data).is_err() {
        eprintln!("{}", not_running());
        return Ok(Some(NOT_RUNNING));
    }
    crate::owner_key::replace_in(data).context("replacing the owner key")?;
    if running()? {
        return Ok(None);
    }
    eprintln!(
        "{} is not running; the next daemon that serves the browser takes the new owner key",
        crate::APP_NAME
    );
    Ok(Some(NOT_RUNNING))
}

/// How long `octoboardd address` waits on the daemon's answer to its key check.
const CHECK_WAIT: Duration = Duration::from_secs(5);

/// What `octoboardd address` says on stderr beside the address of a daemon that serves the browser
/// on its socket (`data`'s), the address being for `port` with `key`: a warning when the daemon
/// does not accept `key` there, as after `owner.key` was changed behind its back, or the socket
/// cannot be asked, and the command that forwards the socket.
fn address_notes(port: u16, data: &Path, key: &str) -> Vec<String> {
    let mut notes = Vec::new();
    match crate::browser::socket::key_accepted(data, port, key, CHECK_WAIT) {
        Ok(true) => {}
        Ok(false) => notes.push(format!(
            "the running {} refuses the key in this address (owner.key may have been changed \
             since it started); `octoboardd address --rotate` makes one it accepts",
            crate::APP_NAME
        )),
        Err(err) => notes.push(format!(
            "whether the running {} accepts this address could not be checked on {}: {err}",
            crate::APP_NAME,
            crate::browser::socket::path_in(data).display()
        )),
    }
    notes.push(format!(
        "forward it to your own machine with `{}`, then open the address there",
        crate::browser::forward::to_socket_in(port, data)
    ));
    notes
}

/// What `octoboardd address` says on stderr beside the address of the desktop application's daemon
/// on Windows or macOS, which serves the browser at the loopback `port`, the address being for
/// `key`: a warning when the daemon does not accept `key` there, or nothing answers there, and
/// the command that forwards the port to another machine (a browser on this computer opens the
/// address as it is).
fn port_address_notes(port: u16, key: &str) -> Vec<String> {
    let mut notes = Vec::new();
    match crate::browser::port::key_accepted(port, key, CHECK_WAIT) {
        Ok(true) => {}
        Ok(false) => notes.push(format!(
            "the running {} refuses the key in this address at port {port} (owner.key \
             may have been changed since it started, or another program holds the port); \
             `octoboardd address --rotate` makes a key it accepts",
            crate::APP_NAME
        )),
        Err(err) => notes.push(format!(
            "whether the running {} accepts this address could not be checked at \
             port {port}: {err}",
            crate::APP_NAME
        )),
    }
    notes.push(format!(
        "forward it to your own machine with `{}`, then open the address there",
        crate::browser::forward::to_port_for_account(port)
    ));
    notes
}

/// What `octoboardd address` says on stderr beside the address of a daemon that serves no browser
/// on a host where one would be served on a socket: no page opens at that address.
fn no_browser_note() -> String {
    format!(
        "this {app} serves no browser page: it is an earlier build, its build embeds no UI, or its \
         data directory is not private to its user or its browser socket could not be opened, as \
         its log says; the address is for programs that take its launch key",
        app = crate::APP_NAME
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::background::tests::{answer_once, owner_on, KEY};

    #[test]
    fn the_browser_address_is_the_loopback_address_at_the_port_with_the_key() {
        assert_eq!(
            browser_address(7531, KEY),
            format!("http://127.0.0.1:7531/?key={KEY}")
        );
    }

    const OWNER_KEY: &str = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

    fn owner_taking_key_on(port: u16) -> Owner {
        owner_on(port).with_owner_key(true)
    }

    /// The owner key is printed only for a daemon that accepts one and only when the file holds a
    /// key; every other case gets the launch key.
    #[test]
    fn the_address_has_the_owner_key_only_where_the_daemon_takes_it() {
        let dir = crate::test_support::ScratchDir::new("address-owner-key");
        // A daemon that takes the owner key is addressed at the fixed forward port, not its own.
        let fixed = crate::coordinator::remote_access::DEFAULT_BROWSER_PORT;
        let launch = format!("http://127.0.0.1:{fixed}/?key={KEY}");
        let owner = format!("http://127.0.0.1:{fixed}/?key={OWNER_KEY}");
        // No file.
        assert_eq!(
            address_to_print(&owner_taking_key_on(7531), KEY, &dir),
            (launch.clone(), KEY.to_owned(), false)
        );
        crate::owner_key::write_in(&dir, OWNER_KEY);
        assert_eq!(
            address_to_print(&owner_taking_key_on(7531), KEY, &dir),
            (owner, OWNER_KEY.to_owned(), true)
        );
        // A daemon without the token (desktop application, earlier build).
        assert_eq!(
            address_to_print(&owner_on(7531), KEY, &dir),
            (
                format!("http://127.0.0.1:7531/?key={KEY}"),
                KEY.to_owned(),
                true
            )
        );
        // A file that holds no key.
        std::fs::write(crate::owner_key::path_in(&dir), "nonsense\n").unwrap();
        assert_eq!(
            address_to_print(&owner_taking_key_on(7531), KEY, &dir),
            (launch, KEY.to_owned(), false)
        );
    }

    /// The rotation goes to `/owner-key/rotate` with the launch key, and on a `204` the address
    /// printed is of the key the daemon wrote.
    #[test]
    fn a_rotation_asks_with_the_launch_key_and_reads_the_new_key() {
        let dir = crate::test_support::ScratchDir::new("rotate-asked");
        crate::owner_key::write_in(&dir, OWNER_KEY);
        let (port, served) = answer_once("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
        let status = rotate_owner_key(&owner_taking_key_on(port), KEY, &dir).unwrap();
        assert_eq!(status, 0);
        assert_eq!(
            served.join().unwrap(),
            format!("POST /owner-key/rotate?key={KEY} HTTP/1.1\r\n")
        );
    }

    /// A refusal or a failed request is status 1, and the owner key is not read.
    #[test]
    fn a_refused_or_failed_rotation_is_status_1() {
        let dir = crate::test_support::ScratchDir::new("rotate-refused");
        crate::owner_key::write_in(&dir, OWNER_KEY);
        let refusal = r#"{"message":"this daemon holds no owner key"}"#;
        for response in [
            "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n".to_owned(),
            "HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n".to_owned(),
            format!(
                "HTTP/1.1 409 Conflict\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{refusal}",
                refusal.len()
            ),
        ] {
            let (port, served) = answer_once(response.clone());
            assert_eq!(
                rotate_owner_key(&owner_taking_key_on(port), KEY, &dir).unwrap(),
                1,
                "{response}"
            );
            served.join().unwrap();
        }
        // A daemon that took the request but left no key behind.
        std::fs::remove_file(crate::owner_key::path_in(&dir)).unwrap();
        let (port, served) = answer_once("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
        assert_eq!(
            rotate_owner_key(&owner_taking_key_on(port), KEY, &dir).unwrap(),
            1
        );
        served.join().unwrap();
    }

    /// With no daemon, a rotation replaces the file when the data directory exists and creates
    /// nothing when it does not; both are status 3.
    #[test]
    fn a_rotation_with_no_daemon_replaces_the_file_only_in_an_existing_data_directory() {
        let dir = crate::test_support::ScratchDir::new("rotate-no-daemon");
        crate::owner_key::write_in(&dir, OWNER_KEY);
        assert_eq!(
            rotate_without_daemon(&dir, || Ok(false)).unwrap(),
            Some(NOT_RUNNING)
        );
        let new = crate::owner_key::read_in(&dir).expect("a key");
        assert_ne!(new, OWNER_KEY);

        let missing = dir.join("no-such-data-directory");
        assert_eq!(
            rotate_without_daemon(&missing, || Ok(false)).unwrap(),
            Some(NOT_RUNNING)
        );
        assert!(!missing.exists());
    }

    /// A daemon that takes no owner key is told so and the file is replaced for the next one; the
    /// address is its launch key's.
    #[test]
    fn a_rotation_for_a_daemon_without_an_owner_key_replaces_the_file_and_exits_0() {
        let dir = crate::test_support::ScratchDir::new("rotate-daemon-without");
        crate::owner_key::write_in(&dir, OWNER_KEY);
        assert_eq!(
            rotate_for_daemon_without_owner_key(&owner_on(7531), KEY, &dir).unwrap(),
            0
        );
        let new = crate::owner_key::read_in(&dir).expect("a key");
        assert_ne!(new, OWNER_KEY);
    }

    /// A daemon that holds the lock once the file is written is not told the next one takes the
    /// key: the caller rotates through it.
    #[test]
    fn a_daemon_that_started_during_a_rotation_without_one_is_rotated_through() {
        let dir = crate::test_support::ScratchDir::new("rotate-raced");
        assert_eq!(rotate_without_daemon(&dir, || Ok(true)).unwrap(), None);
    }

    /// A failure the daemon gives a message for, as a failed write of the new owner key, is status 1
    /// as well; the message goes to stderr.
    #[test]
    fn a_failed_rotation_with_the_daemons_message_is_status_1() {
        let dir = crate::test_support::ScratchDir::new("rotate-failed-message");
        crate::owner_key::write_in(&dir, OWNER_KEY);
        let body = r#"{"reason":"write_failed","message":"writing owner.key failed"}"#;
        let response = format!(
            "HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        let (port, served) = answer_once(response);
        assert_eq!(
            rotate_owner_key(&owner_taking_key_on(port), KEY, &dir).unwrap(),
            1
        );
        served.join().unwrap();
    }

    /// What `octoboardd address` says beside the address, asked of a daemon on its socket: when the
    /// daemon accepts the key there is only the forward command; when it refuses the key, a warning
    /// comes first; when the socket cannot be asked, a warning naming the socket comes first. The
    /// forward command is there each time.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_notes_beside_an_address_warn_of_a_key_the_daemon_refuses() {
        let dir = crate::test_support::ScratchDir::new("bsock-notes");
        let data = dir.to_path_buf();
        let notes_for = |key: &'static str| {
            let data = data.clone();
            tokio::task::spawn_blocking(move || address_notes(3369, &data, key))
        };
        let assert_forward = |note: &str| {
            assert!(
                note.contains("ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:3369:"),
                "{note}"
            );
            assert!(note.contains("browser.sock"), "{note}");
            assert!(note.contains("<server>"), "{note}");
        };

        // Nothing listens yet.
        let notes = notes_for("good").await.unwrap();
        assert_eq!(notes.len(), 2, "{notes:?}");
        assert!(
            notes[0].contains(&crate::browser::socket::path_in(&data).display().to_string()),
            "the warning says which socket: {notes:?}"
        );
        assert_forward(&notes[1]);

        let listener = crate::platform::local_socket::Listener::bind_replacing_stale(
            &crate::browser::socket::path_in(&dir),
        )
        .unwrap();
        let _served = crate::browser::serve_on(listener, crate::browser::key_check_router());

        let notes = notes_for("good").await.unwrap();
        assert_eq!(
            notes.len(),
            1,
            "an accepted key warns of nothing: {notes:?}"
        );
        assert_forward(&notes[0]);

        let notes = notes_for("bad").await.unwrap();
        assert_eq!(notes.len(), 2, "{notes:?}");
        assert!(notes[0].contains("refuses"), "{notes:?}");
        assert!(notes[0].contains("--rotate"), "{notes:?}");
        assert_forward(&notes[1]);
    }

    /// The note beside the address of a daemon with no browser page says there is none, and that the
    /// address is for programs holding the launch key.
    #[test]
    fn the_note_for_a_daemon_serving_no_browser_says_no_page_opens() {
        let note = no_browser_note();
        assert!(note.contains(crate::APP_NAME), "{note}");
        assert!(note.contains("serves no browser page"), "{note}");
        assert!(note.contains("launch key"), "{note}");
    }

    /// A daemon that takes the owner key is given the fixed forward port in its address, the
    /// daemon's own port being one the system assigns at each start, or the port its record names
    /// where it serves the browser at one (the server form, once browser access is on); a daemon
    /// that takes none is told by its own.
    #[test]
    fn a_daemon_taking_the_owner_key_has_the_fixed_forward_port_in_its_address() {
        let dir = crate::test_support::ScratchDir::new("address-application");
        crate::owner_key::write_in(&dir, OWNER_KEY);
        let fixed = crate::coordinator::remote_access::DEFAULT_BROWSER_PORT;
        for follows in [true, false] {
            let owner = Owner {
                follows_application: Some(follows),
                ..owner_taking_key_on(54321)
            };
            assert_eq!(
                address_to_print(&owner, KEY, &dir).0,
                format!("http://127.0.0.1:{fixed}/?key={OWNER_KEY}")
            );
        }
        let on_a_port = Owner {
            follows_application: Some(false),
            ..owner_taking_key_on(54321).with_browser_port(Some(4000))
        };
        assert_eq!(
            address_to_print(&on_a_port, KEY, &dir).0,
            format!("http://127.0.0.1:4000/?key={OWNER_KEY}")
        );
        let takes_none = Owner {
            follows_application: Some(false),
            takes_owner_key: false,
            ..owner_taking_key_on(7531)
        };
        assert_eq!(
            address_to_print(&takes_none, KEY, &dir).0,
            format!("http://127.0.0.1:7531/?key={KEY}")
        );
    }

    /// The desktop application's daemon on Windows is given the port its record names, the one it
    /// serves the browser at.
    #[test]
    fn the_application_daemons_address_on_windows_has_its_browser_port() {
        let dir = crate::test_support::ScratchDir::new("address-browser-port");
        crate::owner_key::write_in(&dir, OWNER_KEY);
        let application = Owner {
            follows_application: Some(true),
            ..owner_taking_key_on(54321).with_browser_port(Some(4000))
        };
        assert_eq!(
            address_to_print(&application, KEY, &dir).0,
            format!("http://127.0.0.1:4000/?key={OWNER_KEY}")
        );
    }

    /// Beside the address at the browser port: only the forward when the daemon accepts the key
    /// there, a warning first when it refuses it or nothing answers.
    #[tokio::test]
    async fn the_notes_beside_a_browser_port_address_check_the_key_at_the_port() {
        let assert_forward = |note: &str, port: u16| {
            assert!(
                note.contains(&format!("-L 127.0.0.1:{port}:127.0.0.1:{port} ")),
                "{note}"
            );
        };
        let unserved = crate::browser::port::bind(0)
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let notes = tokio::task::spawn_blocking(move || port_address_notes(unserved, "good"))
            .await
            .unwrap();
        assert_eq!(notes.len(), 2, "nothing serves there: {notes:?}");
        assert!(notes[0].contains(&unserved.to_string()), "{notes:?}");
        assert_forward(&notes[1], unserved);

        let listener = crate::browser::port::bind(0).unwrap();
        let port = listener.local_addr().unwrap().port();

        let _served = crate::browser::serve_on_port(
            tokio::net::TcpListener::from_std(listener).unwrap(),
            crate::browser::key_check_router(),
        );
        let notes = tokio::task::spawn_blocking(move || port_address_notes(port, "good"))
            .await
            .unwrap();
        assert_eq!(notes.len(), 1, "{notes:?}");
        assert_forward(&notes[0], port);
        let notes = tokio::task::spawn_blocking(move || port_address_notes(port, "bad"))
            .await
            .unwrap();
        assert_eq!(notes.len(), 2, "{notes:?}");
        assert!(notes[0].contains("refuses"), "{notes:?}");
        assert_forward(&notes[1], port);
    }

    /// The application's daemon with neither setting on has no address for a browser, and a
    /// rotation then replaces the key for when one is turned on.
    #[test]
    fn the_application_daemon_with_both_settings_off_has_no_address() {
        let dir = crate::test_support::ScratchDir::new("address-both-off");
        crate::owner_key::write_in(&dir, OWNER_KEY);
        assert_eq!(both_off(false, &dir).unwrap(), 1);
        assert_eq!(
            crate::owner_key::read_in(&dir).as_deref(),
            Some(OWNER_KEY),
            "nothing was replaced"
        );
        assert_eq!(both_off(true, &dir).unwrap(), 0);
        let replaced = crate::owner_key::read_in(&dir).expect("a new key");
        assert_ne!(replaced, OWNER_KEY);
        assert!(both_off_note(false).contains("Allow browser access"));
        assert!(both_off_note(true).starts_with("the owner key was replaced"));
    }

    /// A daemon that takes the owner key at its browser port alone has an address, at the port,
    /// with the owner key; one that takes it at its owner endpoint alone has the owner socket's
    /// forward port, where the host has a socket; and it counts as taking the key either way.
    #[test]
    fn the_address_follows_whichever_way_in_takes_the_owner_key() {
        let dir = crate::test_support::ScratchDir::new("address-ways");
        crate::owner_key::write_in(&dir, OWNER_KEY);
        let at_port = owner_on(7531).with_browser_port(Some(4000));
        assert!(at_port.takes_key_anywhere());
        assert!(!at_port.takes_owner_key);
        assert_eq!(
            address_to_print(&at_port, KEY, &dir),
            (
                format!("http://127.0.0.1:4000/?key={OWNER_KEY}"),
                OWNER_KEY.to_owned(),
                true
            )
        );
        let at_endpoint = owner_taking_key_on(7531);
        let fixed = crate::coordinator::remote_access::DEFAULT_BROWSER_PORT;
        assert_eq!(
            address_to_print(&at_endpoint, KEY, &dir).0,
            format!("http://127.0.0.1:{fixed}/?key={OWNER_KEY}")
        );
        // The owner pipe of a host with no socket gives a browser no address.
        assert_eq!(
            no_browser_way(&at_endpoint),
            !crate::browser::socket::AVAILABLE
        );
        assert!(!no_browser_way(&at_port));
        assert!(browser_access_off_note(true).starts_with("the owner key was replaced"));
    }
}
