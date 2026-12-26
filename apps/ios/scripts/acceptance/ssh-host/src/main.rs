//! A loopback SSH server standing in for the machine a daemon runs on, for the iOS app's release
//! acceptance. It takes one throwaway password and the public keys of a scratch home, and runs only
//! the commands the app sends (`commands.rs`), each in the sandbox and environment its settings
//! name, never as the login user. `../host.mjs` writes the settings, starts it and puts the port the
//! app is given in front of it.

mod commands;

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use russh::keys::{load_secret_key, PublicKey};
use russh::server::{self, Auth, Msg, Session, VerifiedPublicKey};
use russh::{Channel, ChannelId, MethodKind, MethodSet};
use serde::Deserialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use commands::Run;

/// The settings file, readable by its owner alone since it holds the password.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    users: Vec<String>,
    password: String,
    host_key_file: PathBuf,
    /// The files whose public keys sign in, read at each attempt, so a key the app adds counts at once.
    authorized_keys_files: Vec<PathBuf>,
    home: PathBuf,
    /// The one `octoboardd` commands may run.
    octoboardd: PathBuf,
    /// The program and arguments every command is run through: the sandbox.
    launcher: Vec<String>,
    /// The whole environment of a command.
    environment: HashMap<String, String>,
}

struct Host {
    settings: Arc<Settings>,
    channels: HashMap<ChannelId, Channel<Msg>>,
}

/// A refusal that leaves every method on offer, as OpenSSH does.
fn refused() -> Auth {
    Auth::Reject {
        proceed_with_methods: Some(methods()),
        partial_success: false,
    }
}

fn methods() -> MethodSet {
    MethodSet::from(&[MethodKind::PublicKey, MethodKind::Password][..])
}

impl Host {
    fn knows(&self, user: &str) -> bool {
        self.settings.users.iter().any(|known| known == user)
    }

    fn authorized(&self, key: &PublicKey) -> bool {
        self.settings.authorized_keys_files.iter().any(|file| {
            std::fs::read_to_string(file).is_ok_and(|listed| {
                listed
                    .lines()
                    .filter_map(|line| PublicKey::from_openssh(line).ok())
                    .any(|known| known.key_data() == key.key_data())
            })
        })
    }
}

impl server::Handler for Host {
    type Error = russh::Error;

    async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
        let accepted = self.knows(user) && password == self.settings.password;
        eprintln!("password sign-in: {}", outcome(accepted));
        Ok(if accepted { Auth::Accept } else { refused() })
    }

    async fn auth_publickey(
        &mut self,
        user: &str,
        key: VerifiedPublicKey<'_>,
    ) -> Result<Auth, Self::Error> {
        let accepted = self.knows(user) && self.authorized(key.public_key);
        eprintln!("public key sign-in: {}", outcome(accepted));
        Ok(if accepted { Auth::Accept } else { refused() })
    }

    async fn channel_open_session(
        &mut self,
        channel: Channel<Msg>,
        reply: server::ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.channels.insert(channel.id(), channel);
        reply.accept().await;
        Ok(())
    }

    // Refused in words the client hears: left unanswered, it would wait for good.
    async fn shell_request(
        &mut self,
        id: ChannelId,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        eprintln!("login shell: refused");
        session.channel_failure(id)?;
        session.close(id)
    }

    async fn subsystem_request(
        &mut self,
        id: ChannelId,
        _name: &str,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        eprintln!("subsystem: refused");
        session.channel_failure(id)?;
        session.close(id)
    }

    async fn exec_request(
        &mut self,
        id: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let Some(channel) = self.channels.remove(&id) else {
            return session.channel_failure(id);
        };
        session.channel_success(id)?;
        let run = commands::allowed(
            &String::from_utf8_lossy(data),
            &self.settings.home,
            &self.settings.octoboardd,
        );
        eprintln!("command: {}", run.label());
        tokio::spawn(carry(self.settings.clone(), run, channel, session.handle()));
        Ok(())
    }
}

fn outcome(accepted: bool) -> &'static str {
    if accepted {
        "accepted"
    } else {
        "refused"
    }
}

/// Runs `run` with the channel as its standard streams, then ends the channel with its status.
async fn carry(settings: Arc<Settings>, run: Run, channel: Channel<Msg>, handle: server::Handle) {
    let id = channel.id();
    let status = match run {
        Run::Octoboardd(arguments) => {
            let mut words = vec![settings.octoboardd.to_string_lossy().into_owned()];
            words.extend(arguments.iter().map(|word| (*word).to_owned()));
            spawn(&settings, &words, channel, &handle).await
        }
        Run::Shell(script) => {
            let words = ["/bin/sh".to_owned(), "-c".to_owned(), script];
            spawn(&settings, &words, channel, &handle).await
        }
        Run::Missing => 127,
        Run::Refused => {
            let said = b"this host runs only the commands of the acceptance checks\n".to_vec();
            let _ = handle.extended_data(id, 1, said).await;
            126
        }
    };
    let _ = handle.exit_status_request(id, status).await;
    let _ = handle.eof(id).await;
    let _ = handle.close(id).await;
}

async fn spawn(
    settings: &Settings,
    words: &[String],
    channel: Channel<Msg>,
    handle: &server::Handle,
) -> u32 {
    let id = channel.id();
    let [program, launcher @ ..] = &settings.launcher[..] else {
        return 126;
    };
    let child = tokio::process::Command::new(program)
        .args(launcher)
        .args(words)
        .env_clear()
        .envs(&settings.environment)
        .current_dir(&settings.home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match child {
        Ok(child) => child,
        Err(error) => {
            eprintln!("the command did not start: {error}");
            return 126;
        }
    };
    let mut stdin = child.stdin.take().expect("piped");
    let mut stdout = child.stdout.take().expect("piped");
    let mut stderr = child.stderr.take().expect("piped");
    let (mut from_client, mut to_client) = tokio::io::split(channel.into_stream());
    // Ends with the client's input or its connection, which closes the command's standard input.
    let input = tokio::spawn(async move {
        let _ = tokio::io::copy(&mut from_client, &mut stdin).await;
    });
    let errors = async {
        let mut buffer = vec![0; 8 * 1024];
        while let Ok(read @ 1..) = stderr.read(&mut buffer).await {
            if handle
                .extended_data(id, 1, buffer[..read].to_vec())
                .await
                .is_err()
            {
                break;
            }
        }
    };
    let output = async {
        let _ = tokio::io::copy(&mut stdout, &mut to_client).await;
        let _ = to_client.flush().await;
    };
    tokio::join!(output, errors);
    let status = child.wait().await;
    input.abort();
    status
        .ok()
        .and_then(|status| status.code())
        .map_or(255, |code| code as u32)
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let file = std::env::args_os().nth(1).expect("the settings file");
    let text = std::fs::read_to_string(file).expect("read the settings file");
    let settings: Settings = serde_json::from_str(&text).expect("the settings");
    let key = load_secret_key(&settings.host_key_file, None).expect("the host key");
    let mut config = server::Config::default();
    config.methods = methods();
    config.auth_rejection_time = Duration::from_millis(200);
    config.auth_rejection_time_initial = Some(Duration::ZERO);
    config.keys = vec![key];
    config.inactivity_timeout = None;
    config.nodelay = true;
    let config = Arc::new(config);
    let settings = Arc::new(settings);
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .expect("listen on loopback");
    // The line `host.mjs` waits for.
    println!("{}", listener.local_addr().expect("the port").port());
    // The parent holds this process's standard input: its end is this server's.
    let mut held = tokio::io::stdin();
    let mut ignored = [0; 64];
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { continue };
                let host = Host { settings: settings.clone(), channels: HashMap::new() };
                let config = config.clone();
                tokio::spawn(async move {
                    if let Ok(running) = server::run_stream(config, stream, host).await {
                        let _ = running.await;
                    }
                });
            }
            read = held.read(&mut ignored) => {
                if !matches!(read, Ok(1..)) {
                    return;
                }
            }
        }
    }
}
