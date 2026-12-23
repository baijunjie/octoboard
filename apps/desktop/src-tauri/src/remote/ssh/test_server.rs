//! An SSH server in the test process standing in for a remote host running `octoboardd`: it accepts
//! the password `right` and one user key, answers `address --json` as it is told to, says `127`
//! (not found) for the commands it is told are missing, and echoes the bytes of a `proxy` run back,
//! so the tunnel's carrying can be seen. It answers the shell probe as the shell it is told to be
//! (a POSIX one unless told otherwise) and takes the commands in that shell's forms. Given a home
//! directory, it runs the other `sh -c` commands there for real and also accepts the keys its
//! `.ssh/authorized_keys` lists, so installing a device key can be seen working. Its connections
//! can be dropped while it keeps listening, as a network that went away and came back. Its port is
//! one the system hands out, which anything else on the machine can connect to (see
//! `crate::test_support::port_probe`): it counts as its connections only those that begin as an SSH
//! client's does, and answers any other as a web server that knows no such page. It can stand in
//! for a host that signs in through keyboard-interactive alone, as PAM hosts do, and for one that
//! never finishes some commands. It refuses a `direct-tcpip` channel unless it is told to carry
//! them, to a listener of the test, and then reports a port nothing answers at (or a loopback
//! address it is told nothing listens on) as a connection that failed, as OpenSSH on Unix does, or,
//! told to stand in for Win32-OpenSSH, confirms the channel and then closes it.

use std::sync::{Arc, Mutex};

use russh::keys::ssh_key::private::Ed25519Keypair;
use russh::keys::ssh_key::LineEnding;
use russh::keys::{HashAlg, PrivateKey};
use russh::server::{self, Auth, Msg, Response as Answers, Session, VerifiedPublicKey};
use russh::{Channel, ChannelId, ChannelOpenFailure, MethodKind, MethodSet};

use crate::remote::octoboardd::{Shell, SHELL_PROBE};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

/// What a client that speaks SSH sends first: its identification string (RFC 4253, 4.2).
const SSH_IDENTIFICATION: &[u8; 4] = b"SSH-";

/// The most of a request that is not SSH that is read before it is answered.
const REQUEST_AT_MOST: usize = 8 * 1024;

/// Answers a connection that began with `first`, which is not SSH, as a web server that knows no
/// such page, once its request has come whole, so that the answer is read rather than the
/// connection reset.
async fn answer_stranger(mut stream: TcpStream, first: &[u8]) {
    let mut request = first.to_vec();
    let mut buffer = [0u8; 1024];
    while !request.ends_with(b"\r\n\r\n") && request.len() < REQUEST_AT_MOST {
        match stream.read(&mut buffer).await {
            Ok(read) if read > 0 => request.extend_from_slice(&buffer[..read]),
            _ => break,
        }
    }
    let _ = stream
        .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        .await;
}

/// A user key encrypted with the passphrase `secret phrase`, made by `ssh-keygen` for these tests
/// alone; the server does not authorize it.
pub const ENCRYPTED_USER_KEY: &str = "-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAACmFlczI1Ni1jdHIAAAAGYmNyeXB0AAAAGAAAABAZCyHPTl
fsBMZkJtLYxMHmAAAAGAAAAAEAAAAzAAAAC3NzaC1lZDI1NTE5AAAAIFQfDxrDI6S0/f7s
tlaDCEH9v1pVHoNvCsA5+F805e/aAAAAkLdW51u5bHorBU+5dI6J+x+mRbPRoM8+OVYMvY
q5ALMAGqnMsO9dgGLykSryYrXebQxGPFSXF/ng8e3zxbJZEimZjiMqOkDaeXVWbeaqd30o
JOtXJo3cJIeTkcBrh7/d+q8yxkmQpsa5L85PqwEYUUbmwi3AfujSH1UZKmu7nkuy0sMoQG
bxQui/Lqr0u2MGGA==
-----END OPENSSH PRIVATE KEY-----
";

/// Keys of the other types a host or a user may have (Ed25519 ones are `host_key` and `user_key`),
/// each with its type's name, made by `ssh-keygen` for these tests alone.
pub const OTHER_KEY_TYPES: [(&str, &str); 4] = [
    (
        "RSA",
        "-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAABFwAAAAdzc2gtcn
NhAAAAAwEAAQAAAQEAv9VV4niOwnSGYwg5gdJtutBdx/A1+Xfnz9ekNR5p64ixLdsvQ0sm
O0w/JXu3mP6MbBKwN5sOD0PYj6E6VPmFuSiJ9UcHn9dwO2g8kONiu6QgUvU08VaD1Y6gfp
N2vzW464V6FZa9ZFBEh1EccfsWl/XygqfXQyX+EulifTvKcqTKMcv2dhVU7LbI/1sgHlmQ
bmTJ1GibGfgZAeO2983gHBAXklJbCGucGiIGS0YZHJyS9LRB/KKNhWCqaa9eoHsq0UeYqx
i12L+Aum1LMDb5aRnXZVG7ixy8O3V20Fvn0rx5L1nZVTZmAPko0xN/Ea86LgcfzquxmUtG
CDPaOAnOgQAAA7hv8Mldb/DJXQAAAAdzc2gtcnNhAAABAQC/1VXieI7CdIZjCDmB0m260F
3H8DX5d+fP16Q1HmnriLEt2y9DSyY7TD8le7eY/oxsErA3mw4PQ9iPoTpU+YW5KIn1Rwef
13A7aDyQ42K7pCBS9TTxVoPVjqB+k3a/NbjrhXoVlr1kUESHURxx+xaX9fKCp9dDJf4S6W
J9O8pypMoxy/Z2FVTstsj/WyAeWZBuZMnUaJsZ+BkB47b3zeAcEBeSUlsIa5waIgZLRhkc
nJL0tEH8oo2FYKppr16geyrRR5irGLXYv4C6bUswNvlpGddlUbuLHLw7dXbQW+fSvHkvWd
lVNmYA+SjTE38RrzouBx/Oq7GZS0YIM9o4Cc6BAAAAAwEAAQAAAQEAhNBxO/D39g2zFVGW
bxl/uz2UEF9xHx0zM6U7HUPHVbk34mXEXTTkbV2mwo7bWGO0WQa/VmBV5Z+1igu4VSjEuq
MkkNrynmoMXDUY6b9klkFV19nJI+YgNHUhDUGPj2bkdrvdAKFy0sb4Cy/PH+MVi3ROyMLn
uKfPNsy60bXZvnDCPl3rFmvpD2AGzrXDf+Ma9jyIw7egCfcIMe4IwW8UcVJtVVfbBlLSlO
cG7JcJCK7G5caiply+hD0vVZLRBgQw/1nhpc96Hshkmkw5DWDa+C5IUXCTmih8iG2UL29g
KE867Sw9VvvPndrIoVvMI3K+Ksp421j+ZgZAPqzNxgkAAQAAAIAmMbZi8A39gPDGeoE+MP
TUYU/jvRG4PRv1+HqIsnrJJbinpX8qLUEV10ZNQfE32V4UXYed/igwTOkFs65tOe8pXzH3
G6RUmwIAwSgEgSRSZ+PBj8cY0pokrC0bUcW2sHTEeUWXmEhDeBC7mfkQT8kNUDGF/+ndGR
YVP10X9HTD6gAAAIEA5QAX8HEa0jPig6WZCrzKhgDHFknkOgNqCMDxUK75QuPGB/tb8XRg
GQupUI1ruZsiev02nJaCRdQVzgnftmHDC5u+l0/zPBTPimXVrB8BMWAIq4k+/IPxXHTdWC
UkmbbQlJmQj+9Ce6u5A6N/X9SBLSDS68xK3N9C5STizU4quIEAAACBANZzbnu7b2Snd+Bj
eG6D7SffMTj+13QR8e0KzhKPbJOO+rVJAYlO0Yp7opX30bKi9SXgdnp1K8vJ6nEGfHfdpb
7vyKn5eiDp6pgyCTiTst+xLiVT6l2+mf+eow/TG4DvF/YSsYrTxf9VnAFqL20uiiFr/GIa
/U68GvYxS1xcBBYBAAAAAAEC
-----END OPENSSH PRIVATE KEY-----
",
    ),
    (
        "ECDSA nistp256",
        "-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAaAAAABNlY2RzYS
1zaGEyLW5pc3RwMjU2AAAACG5pc3RwMjU2AAAAQQQkzr+QDcCSaIBnWsiVuqeSoIpwaiQd
GXox9VjmpeovlJKPA2koYPvhpmVXtZc5Q2odiZUwgVo1gNb25kIUB+E8AAAAmO8euWfvHr
lnAAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBCTOv5ANwJJogGda
yJW6p5KginBqJB0ZejH1WOal6i+Uko8DaShg++GmZVe1lzlDah2JlTCBWjWA1vbmQhQH4T
wAAAAgU63R1r2ueWdJNOasWvPqntDQyEj5ONG9wyqCURUDtgAAAAAA
-----END OPENSSH PRIVATE KEY-----
",
    ),
    (
        "ECDSA nistp384",
        "-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAiAAAABNlY2RzYS
1zaGEyLW5pc3RwMzg0AAAACG5pc3RwMzg0AAAAYQRS6gzWyQpblB2MaRNDTimoHZ166ZIy
L0vi6FgPs5q/beyLLyUerYU++3Yuxmhz7Aj/axpbpsi/8z4il5jeztrQYDp/nLdS1Cwt9a
6TWsgefe+Bl41aq7kH4i+tH/k6M+oAAADImG3ufZht7n0AAAATZWNkc2Etc2hhMi1uaXN0
cDM4NAAAAAhuaXN0cDM4NAAAAGEEUuoM1skKW5QdjGkTQ04pqB2deumSMi9L4uhYD7Oav2
3siy8lHq2FPvt2LsZoc+wI/2saW6bIv/M+IpeY3s7a0GA6f5y3UtQsLfWuk1rIHn3vgZeN
Wqu5B+IvrR/5OjPqAAAAMG7EB1FldO4R11Q3l4FwEQYqEmZbNMUxRbMrJOLj40k59ET7NB
y2pc1/PAdiyd+o+AAAAAA=
-----END OPENSSH PRIVATE KEY-----
",
    ),
    (
        "ECDSA nistp521",
        "-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAArAAAABNlY2RzYS
1zaGEyLW5pc3RwNTIxAAAACG5pc3RwNTIxAAAAhQQBCCRwnhkqrYheCNIZPOP7AyqxEwsO
sWh0tddiEmao7gePHq/KjHzLRjhbNP8Gy/HPo0URgPbNTIAZLrwGmXgedRcAhFRy0LhvIr
YrQiWt0gHpaD0g40xJBIbi8isRiZhSRUV1FoX1FcZ9Y5WVVmgCgdoMbA3O4fuIvdmAtHP8
BK+vLScAAAEAQ+viUkPr4lIAAAATZWNkc2Etc2hhMi1uaXN0cDUyMQAAAAhuaXN0cDUyMQ
AAAIUEAQgkcJ4ZKq2IXgjSGTzj+wMqsRMLDrFodLXXYhJmqO4Hjx6vyox8y0Y4WzT/Bsvx
z6NFEYD2zUyAGS68Bpl4HnUXAIRUctC4byK2K0IlrdIB6Wg9IONMSQSG4vIrEYmYUkVFdR
aF9RXGfWOVlVZoAoHaDGwNzuH7iL3ZgLRz/ASvry0nAAAAQgGYX+9UmAc15iJk8pJPn7+C
AjjKJDbJE/Qi4QRdTnXEmzNZVhAadAC7uyviKgifaJPAxhc18bmqUJ/MYQIKa6ZvNgAAAA
ABAg==
-----END OPENSSH PRIVATE KEY-----
",
    ),
];

fn host_key() -> PrivateKey {
    PrivateKey::from(Ed25519Keypair::from_seed(&[7; 32]))
}

fn user_key() -> PrivateKey {
    PrivateKey::from(Ed25519Keypair::from_seed(&[9; 32]))
}

/// The user key the server authorizes, as an OpenSSH private key file holds it.
pub fn user_key_openssh() -> String {
    user_key().to_openssh(LineEnding::LF).unwrap().to_string()
}

/// How the stand-in host answers.
#[derive(Clone, Default)]
pub struct Behaviour {
    /// What `address --json` exits with and prints on stdout and stderr; `None` answers with the
    /// owner key `aa` at the application's own generation.
    pub address: Option<(u32, Vec<u8>, Vec<u8>)>,
    /// The `octoboardd` words (as the command line begins) the shell does not find.
    pub missing: Vec<String>,
    /// The remote user's home directory: `sh -c` commands run with it as `HOME`, and the keys of
    /// its `.ssh/authorized_keys` are accepted.
    pub home: Option<std::path::PathBuf>,
    /// The shell the host's SSH server runs a command through, as its answer to the probe says.
    pub shell: Shell,
    /// What `start`, `update` and `restart` exit with and print on stdout and stderr, where they
    /// are told to fail; `None` lets them succeed silently.
    pub action: Option<(u32, Vec<u8>, Vec<u8>)>,
    /// The authentication methods that take the password.
    pub methods: Methods,
    /// The commands (whole, as run) the host starts and never finishes.
    pub hang: Vec<String>,
    /// What `update --to` exits with and prints, standing for an update with a report; `None` lets
    /// it succeed silently, or as `action` says.
    pub update: Option<(u32, Vec<u8>, Vec<u8>)>,
    /// What `address --json` answers once an `update --to` has exited 0, as a daemon restarted into
    /// another version does.
    pub updated_address: Option<(u32, Vec<u8>, Vec<u8>)>,
    /// The port of this computer a `direct-tcpip` channel (to whatever port) is carried to; `None`
    /// refuses them as a host that does not allow forwarding does.
    pub forward_to: Option<u16>,
    /// The loopback addresses a `direct-tcpip` channel asks for that nothing listens on, as for a server
    /// listening on the other family alone.
    pub not_listening_on: Vec<String>,
    /// When the host says that nothing listens where a `direct-tcpip` channel asks: a Windows host
    /// takes its connect attempt's time to find out. Channels are answered each on its own.
    pub refusal: Refusal,
    /// Whether a `direct-tcpip` channel to where nothing listens is confirmed and then closed, as
    /// Win32-OpenSSH does, rather than refused.
    pub confirms_then_closes: bool,
    /// How many public keys a connection may offer before the host closes it, as OpenSSH does at
    /// its `MaxAuthTries`; `None` never closes it.
    pub key_attempts: Option<usize>,
    /// The algorithms the host offers: russh's own choice unless a test narrows it.
    pub preferred: russh::Preferred,
    /// The key the host shows; its fixed Ed25519 one where `None`.
    pub host_key: Option<PrivateKey>,
}

/// When the host answers a `direct-tcpip` channel to where nothing listens. A host that takes its
/// time is stood in for by an event, not a delay, so that no test's outcome is a matter of how long
/// something took.
#[derive(Clone, Copy, Default, PartialEq)]
pub enum Refusal {
    /// As soon as it is asked.
    #[default]
    AtOnce,
    /// Once this many such channels have been waiting for their answer at once, as channels asked
    /// for at once wait out the host's time together; after `PATIENCE` all the same, so that a
    /// client that asks for one after the other is answered in the end.
    Together(usize),
    /// Not until the test says so (`TestServer::refuse`).
    Held,
}

/// The `direct-tcpip` channels to where nothing listens that wait for their answer.
#[derive(Clone, Copy, Default)]
struct Refusals {
    waiting: usize,
    /// The most that have waited at once.
    most: usize,
    /// Whether `TestServer::refuse` was called.
    let_go: bool,
}

/// How the host takes the password.
#[derive(Clone, Copy, Default, PartialEq)]
pub enum Methods {
    /// The password method alone.
    #[default]
    Password,
    /// No password method: the password is asked for through keyboard-interactive.
    KeyboardInteractive,
    /// Keyboard-interactive beside the password method, both taking the password.
    Both,
}

/// The authentication methods the host offers.
fn methods(behaviour: &Behaviour) -> MethodSet {
    match behaviour.methods {
        Methods::KeyboardInteractive => {
            MethodSet::from(&[MethodKind::PublicKey, MethodKind::KeyboardInteractive][..])
        }
        Methods::Both => MethodSet::from(
            &[
                MethodKind::Password,
                MethodKind::PublicKey,
                MethodKind::KeyboardInteractive,
            ][..],
        ),
        Methods::Password => MethodSet::from(&[MethodKind::Password, MethodKind::PublicKey][..]),
    }
}

/// Whether `command` runs `octoboardd` with `arguments`, in any shell's form.
fn runs(command: &str, arguments: &str) -> bool {
    [
        format!(" {arguments}"),
        format!(" {arguments}) else (exit 127)"),
        format!(" {arguments}; exit $LASTEXITCODE }} else {{ exit 127 }}"),
    ]
    .iter()
    .any(|tail| command.ends_with(tail))
}

/// The answer of `address --json` from a daemon of `generation` and `version` that updates itself.
pub fn self_updating_answer(generation: u32, version: &str) -> (u32, Vec<u8>, Vec<u8>) {
    let line = format!(
        "{{\"owner_key\":\"aa\",\"generation\":{generation},\"daemon_version\":\"{version}\",\
         \"updates_itself\":true}}\n"
    );
    (0, line.into_bytes(), Vec::new())
}

/// The default answer of `address --json` with `key`.
pub fn answer(key: &str) -> (u32, Vec<u8>, Vec<u8>) {
    let line = format!(
        "{{\"owner_key\":\"{key}\",\"generation\":{},\"daemon_version\":\"1.0.0\"}}\n",
        crate::remote::octoboardd::LOCAL_GENERATION
    );
    (0, line.into_bytes(), Vec::new())
}

#[derive(Default)]
struct Shared {
    behaviour: Behaviour,
    commands: Vec<String>,
    authentications: usize,
    keyboard_interactive_starts: usize,
    connections: usize,
    /// The host and port each `direct-tcpip` channel asked for.
    forwarded: Vec<(String, u32)>,
    sessions: Vec<JoinHandle<()>>,
    refusals: Arc<tokio::sync::watch::Sender<Refusals>>,
}

pub struct TestServer {
    pub port: u16,
    pub fingerprint: String,
    shared: Arc<Mutex<Shared>>,
    accept: JoinHandle<()>,
}

impl TestServer {
    pub async fn start(behaviour: Behaviour) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let key = behaviour.host_key.clone().unwrap_or_else(host_key);
        let fingerprint = key.public_key().fingerprint(HashAlg::Sha256).to_string();
        let methods = methods(&behaviour);
        let mut config = server::Config::default();
        config.keys = vec![key];
        config.methods = methods;
        config.preferred = behaviour.preferred.clone();
        config.auth_rejection_time = std::time::Duration::from_millis(10);
        config.auth_rejection_time_initial = Some(std::time::Duration::ZERO);
        let config = Arc::new(config);
        let shared = Arc::new(Mutex::new(Shared {
            behaviour,
            ..Shared::default()
        }));
        let accepting = shared.clone();
        let accept = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let handler = Host {
                    shared: accepting.clone(),
                    direct: Default::default(),
                    keys_offered: 0,
                };
                let config = config.clone();
                // The host's side of the connection runs on one end of a pipe, the client's TCP
                // stream relayed to the other by a task of its own: aborting that task drops the
                // client's stream, as a network gone away does. The relay begins once the client
                // has said it speaks SSH, which every SSH client does unasked, and counts the
                // connection then; one that says anything else is none of the host's.
                let (near, far) = tokio::io::duplex(64 * 1024);
                tokio::spawn(async move {
                    if let Ok(running) = server::run_stream(config, far, handler).await {
                        let _ = running.await;
                    }
                });
                let counting = accepting.clone();
                let session = tokio::spawn(async move {
                    let (mut stream, mut near) = (stream, near);
                    let mut first = [0u8; SSH_IDENTIFICATION.len()];
                    if stream.read_exact(&mut first).await.is_err() {
                        return;
                    }
                    if &first != SSH_IDENTIFICATION {
                        answer_stranger(stream, &first).await;
                        return;
                    }
                    counting.lock().unwrap().connections += 1;
                    if near.write_all(&first).await.is_err() {
                        return;
                    }
                    let _ = tokio::io::copy_bidirectional(&mut stream, &mut near).await;
                });
                accepting.lock().unwrap().sessions.push(session);
            }
        });
        Self {
            port,
            fingerprint,
            shared,
            accept,
        }
    }

    /// Every command run so far, in order.
    pub fn commands(&self) -> Vec<String> {
        self.shared.lock().unwrap().commands.clone()
    }

    /// How many authentications were attempted.
    pub fn authentications(&self) -> usize {
        self.shared.lock().unwrap().authentications
    }

    /// How many keyboard-interactive logins were begun.
    pub fn keyboard_interactive_starts(&self) -> usize {
        self.shared.lock().unwrap().keyboard_interactive_starts
    }

    /// How many SSH connections were made to this host: those whose client said it speaks SSH,
    /// however far they went after that. A connection to the port that says nothing or anything
    /// else is none of them, so the count does not depend on what else on the machine connects.
    pub fn connections(&self) -> usize {
        self.shared.lock().unwrap().connections
    }

    /// The host and port each `direct-tcpip` channel asked for, in order.
    pub fn forwarded(&self) -> Vec<(String, u32)> {
        self.shared.lock().unwrap().forwarded.clone()
    }

    /// The most `direct-tcpip` channels to where nothing listens that waited for their answer at
    /// once.
    pub fn most_refusals_waiting(&self) -> usize {
        self.shared.lock().unwrap().refusals.borrow().most
    }

    /// Lets the host answer the channels it holds (`Refusal::Held`), and those to come.
    pub fn refuse(&self) {
        let refusals = self.shared.lock().unwrap().refusals.clone();
        refusals.send_modify(|refusals| refusals.let_go = true);
    }

    /// Changes the port `direct-tcpip` channels are carried to from now on.
    pub fn set_forward_to(&self, port: Option<u16>) {
        self.shared.lock().unwrap().behaviour.forward_to = port;
    }

    /// Changes the loopback addresses nothing listens on from now on.
    pub fn set_not_listening_on(&self, hosts: &[&str]) {
        self.shared.lock().unwrap().behaviour.not_listening_on =
            hosts.iter().map(|host| (*host).to_owned()).collect();
    }

    /// Changes how the host answers from now on.
    pub fn set_address(&self, address: Option<(u32, Vec<u8>, Vec<u8>)>) {
        self.shared.lock().unwrap().behaviour.address = address;
    }

    /// Drops every connection, abruptly, the listener staying.
    pub fn drop_connections(&self) {
        for session in self.shared.lock().unwrap().sessions.drain(..) {
            session.abort();
        }
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        self.accept.abort();
        self.drop_connections();
    }
}

struct Host {
    shared: Arc<Mutex<Shared>>,
    /// The `direct-tcpip` channels, whose data goes to their own stream and is not echoed.
    direct: Arc<Mutex<std::collections::HashSet<ChannelId>>>,
    /// The public keys this connection has offered.
    keys_offered: usize,
}

impl Host {
    fn respond(&self, command: &str) -> Response {
        let mut shared = self.shared.lock().unwrap();
        shared.commands.push(command.to_owned());
        if shared.behaviour.hang.iter().any(|hung| hung == command) {
            return Response::Hang;
        }
        if command == SHELL_PROBE {
            let printed = match shared.behaviour.shell {
                Shell::Posix => "%OS% :OS\n",
                Shell::Cmd => "Windows_NT $env:OS\r\n",
                Shell::PowerShell => "%OS%\r\nWindows_NT\r\n",
            };
            return Response::Exit(0, printed.as_bytes().to_vec(), Vec::new());
        }
        if shared
            .behaviour
            .missing
            .iter()
            .any(|word| command.starts_with(&format!("{word} ")))
        {
            return Response::Exit(127, Vec::new(), b"sh: command not found".to_vec());
        }
        if runs(command, "proxy") {
            return Response::Echo;
        }
        if runs(command, "address --json") {
            let (status, stdout, stderr) = shared
                .behaviour
                .address
                .clone()
                .unwrap_or_else(|| answer("aa"));
            return Response::Exit(status, stdout, stderr);
        }
        if command.contains(" update --to ") {
            if let Some((status, stdout, stderr)) = shared.behaviour.update.clone() {
                if status == 0 {
                    if let Some(updated) = shared.behaviour.updated_address.clone() {
                        shared.behaviour.address = Some(updated);
                    }
                }
                return Response::Exit(status, stdout, stderr);
            }
        }
        if let Some((status, stdout, stderr)) = shared.behaviour.action.clone() {
            if ["start", "update", "restart"]
                .iter()
                .any(|action| runs(command, action))
            {
                return Response::Exit(status, stdout, stderr);
            }
        }
        if let (Some(home), Some(_)) = (&shared.behaviour.home, command.strip_prefix("sh -c ")) {
            let _spawning = crate::spawning();
            let output = std::process::Command::new("sh")
                .arg("-c")
                .arg(command)
                .env("HOME", home)
                .output()
                .unwrap();
            let status = output.status.code().map_or(255, |code| code as u32);
            return Response::Exit(status, output.stdout, output.stderr);
        }
        Response::Exit(0, Vec::new(), Vec::new())
    }

    /// Whether `key` is listed in the home directory's `.ssh/authorized_keys`.
    fn authorized(&self, key: &russh::keys::PublicKey) -> bool {
        let Some(home) = self.shared.lock().unwrap().behaviour.home.clone() else {
            return false;
        };
        let Ok(listed) = std::fs::read_to_string(home.join(".ssh/authorized_keys")) else {
            return false;
        };
        let offered = key.to_openssh().unwrap();
        let Some(body) = offered.split_whitespace().nth(1) else {
            return false;
        };
        listed
            .lines()
            .any(|line| line.split_whitespace().nth(1) == Some(body))
    }
}

enum Response {
    Exit(u32, Vec<u8>, Vec<u8>),
    Echo,
    /// Nothing, ever.
    Hang,
}

impl server::Handler for Host {
    type Error = russh::Error;

    async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
        let mut shared = self.shared.lock().unwrap();
        shared.authentications += 1;
        Ok(
            if shared.behaviour.methods != Methods::KeyboardInteractive
                && user == "owner"
                && password == "right"
            {
                Auth::Accept
            } else {
                // As OpenSSH does, every method is still offered after a refused password (russh
                // would take the password method out).
                Auth::Reject {
                    proceed_with_methods: Some(methods(&shared.behaviour)),
                    partial_success: false,
                }
            },
        )
    }

    async fn auth_keyboard_interactive<'a>(
        &'a mut self,
        user: &str,
        _submethods: &str,
        response: Option<Answers<'a>>,
    ) -> Result<Auth, Self::Error> {
        {
            let mut shared = self.shared.lock().unwrap();
            if shared.behaviour.methods == Methods::Password {
                return Ok(Auth::reject());
            }
            if response.is_none() {
                shared.keyboard_interactive_starts += 1;
            }
        }
        let Some(mut answers) = response else {
            // As PAM asks: who it is shown, then the password, hidden.
            return Ok(Auth::Partial {
                name: "".into(),
                instructions: "".into(),
                prompts: vec![("Login: ".into(), true), ("Password: ".into(), false)].into(),
            });
        };
        self.shared.lock().unwrap().authentications += 1;
        let (shown, password) = (answers.next(), answers.next());
        Ok(
            if user == "owner"
                && shown.as_deref() == Some(&b""[..])
                && password.as_deref() == Some(&b"right"[..])
            {
                Auth::Accept
            } else {
                Auth::reject()
            },
        )
    }

    async fn auth_publickey(
        &mut self,
        user: &str,
        key: VerifiedPublicKey<'_>,
    ) -> Result<Auth, Self::Error> {
        let most = {
            let mut shared = self.shared.lock().unwrap();
            shared.authentications += 1;
            shared.behaviour.key_attempts
        };
        self.keys_offered += 1;
        if most.is_some_and(|most| self.keys_offered > most) {
            return Err(russh::Error::Disconnect);
        }
        Ok(
            if user == "owner"
                && (key.public_key.key_data() == user_key().public_key().key_data()
                    || self.authorized(key.public_key))
            {
                Auth::Accept
            } else {
                Auth::reject()
            },
        )
    }

    async fn channel_open_session(
        &mut self,
        channel: Channel<Msg>,
        reply: server::ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        let _ = channel;
        reply.accept().await;
        Ok(())
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<Msg>,
        host_to_connect: &str,
        port_to_connect: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: server::ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        let (to, listening, confirms_then_closes, refusal, refusals) = {
            let mut shared = self.shared.lock().unwrap();
            shared
                .forwarded
                .push((host_to_connect.to_owned(), port_to_connect));
            let behaviour = &shared.behaviour;
            (
                behaviour.forward_to,
                !behaviour
                    .not_listening_on
                    .iter()
                    .any(|host| host == host_to_connect),
                behaviour.confirms_then_closes,
                behaviour.refusal,
                shared.refusals.clone(),
            )
        };
        let Some(to) = to else {
            reply
                .reject(ChannelOpenFailure::AdministrativelyProhibited)
                .await;
            return Ok(());
        };
        // Answered on a task of its own, so that a channel the host is slow to answer holds up no other.
        let direct = self.direct.clone();
        tokio::spawn(async move {
            // Connected before the channel is confirmed, as OpenSSH does.
            let connected = if listening {
                tokio::net::TcpStream::connect(("127.0.0.1", to)).await.ok()
            } else {
                refusals.send_modify(|refusals| {
                    refusals.waiting += 1;
                    refusals.most = refusals.most.max(refusals.waiting);
                });
                let mut told = refusals.subscribe();
                match refusal {
                    Refusal::AtOnce => {}
                    Refusal::Together(many) => {
                        let together = told.wait_for(|refusals| refusals.most >= many);
                        let _ = tokio::time::timeout(crate::test_support::PATIENCE, together).await;
                    }
                    Refusal::Held => {
                        let _ = told.wait_for(|refusals| refusals.let_go).await;
                    }
                }
                refusals.send_modify(|refusals| refusals.waiting -= 1);
                None
            };
            let Some(mut target) = connected else {
                if confirms_then_closes {
                    direct.lock().unwrap().insert(channel.id());
                    reply.accept().await;
                    let _ = channel.eof().await;
                    let _ = channel.close().await;
                } else {
                    reply.reject(ChannelOpenFailure::ConnectFailed).await;
                }
                return;
            };
            direct.lock().unwrap().insert(channel.id());
            reply.accept().await;
            let mut stream = channel.into_stream();
            let _ = tokio::io::copy_bidirectional(&mut stream, &mut target).await;
        });
        Ok(())
    }

    async fn exec_request(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.channel_success(channel)?;
        match self.respond(&String::from_utf8_lossy(data)) {
            Response::Echo | Response::Hang => {}
            Response::Exit(status, stdout, stderr) => {
                if !stdout.is_empty() {
                    session.data(channel, stdout)?;
                }
                if !stderr.is_empty() {
                    session.extended_data(channel, 1, stderr)?;
                }
                session.exit_status_request(channel, status)?;
                session.eof(channel)?;
                session.close(channel)?;
            }
        }
        Ok(())
    }

    async fn data(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if self.direct.lock().unwrap().contains(&channel) {
            return Ok(());
        }
        session.data(channel, data.to_vec())?;
        Ok(())
    }

    async fn channel_eof(
        &mut self,
        channel: ChannelId,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if self.direct.lock().unwrap().contains(&channel) {
            return Ok(());
        }
        session.exit_status_request(channel, 0)?;
        session.eof(channel)?;
        session.close(channel)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote::ssh::{connect, ConnectError, Secret, Target};
    use crate::test_support::port_probed;

    #[tokio::test]
    async fn only_a_connection_that_speaks_ssh_is_one_of_the_host_s() {
        let server = TestServer::start(Behaviour::default()).await;
        // The daemon's probe of the port is answered, and a connection that says nothing waits.
        assert_eq!(port_probed(server.port).await, "HTTP/1.1 404 Not Found");
        let _silent = TcpStream::connect(("127.0.0.1", server.port))
            .await
            .unwrap();
        assert_eq!(server.connections(), 0);
        // An SSH client is counted however far it goes: this one refuses the host's key.
        let refused = connect(&Target {
            host: "127.0.0.1".into(),
            port: server.port,
            user: "owner".into(),
            secret: Secret::Password("right".into()),
            pinned: None,
        })
        .await;
        assert!(matches!(refused, Err(ConnectError::HostKeyUnknown { .. })));
        assert_eq!(server.connections(), 1);
        assert_eq!(server.authentications(), 0);
    }
}
