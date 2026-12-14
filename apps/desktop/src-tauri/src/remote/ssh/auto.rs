//! Signing in without asking, as `ssh` does: with the keys the SSH agent holds, then the key files
//! of the user's configuration that need no passphrase. What was offered goes into the refusal, for
//! the owner to read.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use russh::client::{AuthResult, Handle};
use russh::keys::agent::client::{AgentClient, AgentStream};
use russh::keys::agent::AgentIdentity;
use russh::keys::{HashAlg, PrivateKey, PrivateKeyWithHashAlg, PublicKey};

use super::{bounded, expand_home_in, ConnectError, HostCheck, SignIn, Target};
use super::{AGENT_SIGN_TIMEOUT, DEFAULT_KEY_FILES};

/// Where the SSH agent is reached.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AgentSource {
    /// No agent is asked (`IdentityAgent none`).
    Off,
    /// The agent the environment names (`SSH_AUTH_SOCK`), on Windows the OpenSSH agent's pipe
    /// where it names none.
    Environment,
    /// The socket (or pipe) at this path, `~` already expanded.
    Socket(String),
}

impl AgentSource {
    /// The agent a configuration's `IdentityAgent` names: the environment's where it names none or
    /// says `SSH_AUTH_SOCK`, none for `none`, the one an environment variable (`$NAME`) holds the
    /// path of, and otherwise the path, a leading `~` being `home`.
    pub fn from_config(home: Option<&Path>, value: Option<&str>) -> Self {
        let socket = |path: &str| Self::Socket(expand_home_in(home, path).display().to_string());
        match value {
            None => Self::Environment,
            Some(value) if value.eq_ignore_ascii_case("none") => Self::Off,
            Some("SSH_AUTH_SOCK") => Self::Environment,
            Some(value) => match value.strip_prefix('$') {
                Some(name) => match std::env::var(name) {
                    Ok(path) if !path.is_empty() => socket(&path),
                    _ => Self::Off,
                },
                None => socket(value),
            },
        }
    }

    /// The path of the agent's socket or pipe, `None` where there is no agent to ask.
    fn path(&self) -> Option<String> {
        match self {
            Self::Off => None,
            Self::Socket(path) => Some(path.clone()),
            Self::Environment => std::env::var("SSH_AUTH_SOCK")
                .ok()
                .filter(|path| !path.is_empty())
                .or_else(platform::default_agent),
        }
    }
}

/// What signing in without asking tries, as `ssh` does: the agent's keys, then the key files.
#[derive(Clone, Debug)]
pub struct Auto {
    pub agent: AgentSource,
    /// The key files to try, in order: the configuration's, or the default ones where it names
    /// none ([`key_files`]). A file that is not there is passed over.
    pub identity_files: Vec<PathBuf>,
    /// Only the agent's keys that one of the key files names are offered.
    pub identities_only: bool,
}

/// The key files `ssh` tries for a host: the ones its configuration names (`configured`), or the
/// default ones only where it names none; a leading `~` is `home`.
pub fn key_files(home: Option<&Path>, configured: &[String]) -> Vec<PathBuf> {
    let names: Vec<&str> = if configured.is_empty() {
        DEFAULT_KEY_FILES.to_vec()
    } else {
        configured.iter().map(String::as_str).collect()
    };
    names
        .into_iter()
        .map(|file| expand_home_in(home, file))
        .collect()
}

/// An agent connected to, whichever kind of stream it is reached on.
type Agent = AgentClient<Box<dyn AgentStream + Send + Unpin>>;

#[cfg(unix)]
mod unix {
    use russh::keys::agent::client::AgentClient;
    use std::path::Path;

    use super::Agent;

    /// Connects to the agent listening on the socket at `path`.
    pub async fn connect_agent(path: &str) -> Result<Agent, russh::keys::Error> {
        Ok(AgentClient::connect_uds(Path::new(path)).await?.dynamic())
    }

    /// Where an agent is when the environment names none: nowhere.
    pub fn default_agent() -> Option<String> {
        None
    }
}
#[cfg(unix)]
use unix as platform;

#[cfg(windows)]
mod windows {
    use russh::keys::agent::client::AgentClient;

    use super::Agent;

    /// The named pipe of Windows' OpenSSH agent.
    const AGENT_PIPE: &str = r"\\.\pipe\openssh-ssh-agent";

    /// Connects to the agent at the named pipe `path`.
    pub async fn connect_agent(path: &str) -> Result<Agent, russh::keys::Error> {
        Ok(AgentClient::connect_named_pipe(path).await?.dynamic())
    }

    /// Where an agent is when the environment names none: Windows' OpenSSH agent's pipe.
    pub fn default_agent() -> Option<String> {
        Some(AGENT_PIPE.to_owned())
    }
}
#[cfg(windows)]
use windows as platform;

/// What a key file holds.
enum Contents {
    Usable(Arc<PrivateKey>),
    /// Needs a passphrase, which this sign-in does not ask for.
    Encrypted,
    /// A public key, which names a key for the agent to sign with and is not one to sign with.
    Public(PublicKey),
    Unreadable,
}

/// A key file the configuration names, as it is on disk.
struct Identity {
    path: PathBuf,
    /// `None` where there is no such file.
    contents: Option<Contents>,
}

impl Identity {
    fn read(path: &Path) -> Self {
        let contents = std::fs::read_to_string(path).ok().map(|text| {
            if let Ok(key) = PublicKey::from_openssh(text.trim()) {
                return Contents::Public(key);
            }
            match russh::keys::decode_secret_key(&text, None) {
                Ok(key) => Contents::Usable(Arc::new(key)),
                Err(russh::keys::Error::KeyIsEncrypted) => Contents::Encrypted,
                Err(_) => Contents::Unreadable,
            }
        });
        Self {
            path: path.to_owned(),
            contents,
        }
    }

    /// The public key this names, as `ssh` takes it for `IdentitiesOnly`, whether or not the
    /// private key is there (a password manager keeps it): the file itself where it is a public
    /// key, else its `.pub` file's, else the public half of a private key that needs no passphrase.
    fn public_key(&self) -> Option<PublicKey> {
        if let Some(Contents::Public(key)) = &self.contents {
            return Some(key.clone());
        }
        let mut beside = self.path.as_os_str().to_owned();
        beside.push(".pub");
        if let Some(key) = std::fs::read_to_string(beside)
            .ok()
            .and_then(|text| PublicKey::from_openssh(text.trim()).ok())
        {
            return Some(key);
        }
        match &self.contents {
            Some(Contents::Usable(key)) => Some(key.public_key().clone()),
            _ => None,
        }
    }
}

/// What a step against the agent says went wrong, within `limit`: a request it does not answer
/// does not stop the sign-in, which goes on with the key files.
async fn agent_step<T>(
    limit: Duration,
    step: impl Future<Output = Result<T, russh::keys::Error>>,
) -> Result<T, String> {
    match tokio::time::timeout(limit, step).await {
        Ok(Ok(done)) => Ok(done),
        Ok(Err(err)) => Err(err.to_string()),
        Err(_) => Err("timed out".to_owned()),
    }
}

/// A sign-in in progress.
struct Run<'a> {
    handle: &'a mut Handle<HostCheck>,
    target: &'a Target,
    /// How long each step but the agent's signing may take.
    limit: Duration,
    hash: Option<HashAlg>,
    /// What was offered, for the refusal.
    notes: Vec<String>,
    /// The keys the host has answered so far.
    attempts: usize,
    /// The keys the agent offered, which a key file holding the same key does not offer again, as
    /// `ssh` does not.
    offered: Vec<PublicKey>,
}

impl Run<'_> {
    /// The refusal, with what was offered.
    fn refused(&self) -> SignIn {
        SignIn::Refused(format!(
            "{}@{} accepted none of the keys offered ({})",
            self.target.user,
            self.target.host,
            self.notes.join("; ")
        ))
    }

    /// The refusal of a host that ended the connection while keys were being offered, as one does
    /// after too many.
    fn closed(&mut self) -> SignIn {
        self.notes.push(format!(
            "the host closed the connection after {} attempt(s)",
            self.attempts
        ));
        self.refused()
    }

    /// Whether an attempt that failed with `err` failed because the host ended the connection.
    fn ended_by_host(&self, err: &russh::Error) -> bool {
        self.handle.is_closed()
            || matches!(
                err,
                russh::Error::SendError | russh::Error::Disconnect | russh::Error::HUP
            )
    }

    /// Offers each key the agent holds (the ones a key file names, where only those are offered).
    /// `Some` where signing in is over, `None` to go on with the key files.
    async fn agent(&mut self, auto: &Auto, named: &[PublicKey]) -> Option<SignIn> {
        let Some(path) = auto.agent.path() else {
            self.notes.push("no SSH agent".to_owned());
            return None;
        };
        let mut agent = match agent_step(self.limit, platform::connect_agent(&path)).await {
            Ok(agent) => agent,
            Err(err) => {
                self.notes.push(format!("SSH agent not reached ({err})"));
                return None;
            }
        };
        let mut identities = match agent_step(self.limit, agent.request_identities()).await {
            Ok(identities) => identities,
            Err(err) => {
                self.notes
                    .push(format!("SSH agent did not list its keys ({err})"));
                return None;
            }
        };
        if auto.identities_only {
            identities.retain(|identity| {
                let key = identity.public_key();
                named.iter().any(|named| named.key_data() == key.key_data())
            });
        }
        self.notes
            .push(format!("SSH agent: {} key(s)", identities.len()));
        for identity in identities {
            self.offered.push(identity.public_key().into_owned());
            let user = self.target.user.clone();
            let hash = self.hash;
            let handle = &mut *self.handle;
            let signing = async {
                match &identity {
                    AgentIdentity::PublicKey { key, .. } => {
                        handle
                            .authenticate_publickey_with(user, key.clone(), hash, &mut agent)
                            .await
                    }
                    AgentIdentity::Certificate { certificate, .. } => {
                        handle
                            .authenticate_certificate_with(
                                user,
                                certificate.clone(),
                                hash,
                                &mut agent,
                            )
                            .await
                    }
                }
            };
            // A request the agent leaves unanswered leaves the host's side of the sign-in half
            // done, so nothing more is tried after it.
            let Ok(result) = tokio::time::timeout(AGENT_SIGN_TIMEOUT, signing).await else {
                self.notes.push(format!(
                    "SSH agent did not answer within {} seconds",
                    AGENT_SIGN_TIMEOUT.as_secs()
                ));
                return Some(self.refused());
            };
            match result {
                Ok(AuthResult::Success) => return Some(SignIn::Accepted),
                Ok(AuthResult::Failure { .. }) => self.attempts += 1,
                Err(err)
                    if self.handle.is_closed() || matches!(err, russh::AgentAuthError::Send(_)) =>
                {
                    return Some(self.closed())
                }
                Err(err) => {
                    self.notes
                        .push(format!("SSH agent stopped signing ({err})"));
                    break;
                }
            }
        }
        None
    }

    /// Offers each key file that needs no passphrase, and notes the ones that could not be.
    async fn key_files(&mut self, identities: Vec<Identity>) -> Result<SignIn, ConnectError> {
        let mut tried = Vec::new();
        let mut encrypted = Vec::new();
        let mut unreadable = Vec::new();
        for Identity { path, contents } in identities {
            let shown = path.display().to_string();
            match contents {
                Some(Contents::Usable(key)) => {
                    let held = key.public_key().key_data();
                    if self
                        .offered
                        .iter()
                        .any(|offered| offered.key_data() == held)
                    {
                        continue;
                    }
                    tried.push(shown);
                    let offered = bounded(
                        self.target,
                        self.limit,
                        self.handle.authenticate_publickey(
                            &self.target.user,
                            PrivateKeyWithHashAlg::new(key, self.hash),
                        ),
                    )
                    .await?;
                    match offered {
                        Ok(result) if result.success() => return Ok(SignIn::Accepted),
                        Ok(_) => self.attempts += 1,
                        Err(err) if self.ended_by_host(&err) => {
                            self.note_files(tried, encrypted, unreadable);
                            return Ok(self.closed());
                        }
                        Err(err) => return Err(ConnectError::Unreachable(err.to_string())),
                    }
                }
                Some(Contents::Encrypted) => encrypted.push(shown),
                Some(Contents::Unreadable) => unreadable.push(shown),
                Some(Contents::Public(_)) | None => {}
            }
        }
        if tried.is_empty() && encrypted.is_empty() && unreadable.is_empty() {
            self.notes.push("no key files found".to_owned());
        }
        self.note_files(tried, encrypted, unreadable);
        // The last key may be the one the host closed the connection after.
        if self.handle.is_closed() {
            return Ok(self.closed());
        }
        Ok(self.refused())
    }

    /// Notes the key files that were tried, skipped as encrypted and unreadable.
    fn note_files(&mut self, tried: Vec<String>, encrypted: Vec<String>, unreadable: Vec<String>) {
        for (what, paths) in [
            ("key files tried", tried),
            ("encrypted key files skipped", encrypted),
            ("key files that could not be read", unreadable),
        ] {
            if !paths.is_empty() {
                self.notes.push(format!("{what}: {}", paths.join(", ")));
            }
        }
    }
}

/// Signs in the way `ssh` does without asking anything: with each key the agent holds, then each
/// key file that needs no passphrase. Each step but the agent's signing is bounded by `limit`, as
/// signing in with a key is.
pub(super) async fn authenticate_auto(
    handle: &mut Handle<HostCheck>,
    target: &Target,
    auto: &Auto,
    limit: Duration,
) -> Result<SignIn, ConnectError> {
    let hash = bounded(target, limit, handle.best_supported_rsa_hash())
        .await?
        .map_err(|err| ConnectError::Unreachable(err.to_string()))?
        .flatten();
    let mut identities: Vec<Identity> = Vec::new();
    for path in &auto.identity_files {
        if !identities.iter().any(|seen| &seen.path == path) {
            identities.push(Identity::read(path));
        }
    }
    // The keys the files name, each on its own: a password manager's setup names a public key and
    // keeps the private one, so no private key file is needed to name one.
    let named: Vec<PublicKey> = identities.iter().filter_map(Identity::public_key).collect();
    let mut run = Run {
        handle,
        target,
        limit,
        hash,
        notes: Vec::new(),
        attempts: 0,
        offered: Vec::new(),
    };
    if let Some(done) = run.agent(auto, &named).await {
        return Ok(done);
    }
    run.key_files(identities).await
}

#[cfg(test)]
mod tests {
    use super::super::test_server::{self, Behaviour, TestServer, ENCRYPTED_USER_KEY};
    use super::super::tests::target;
    use super::super::{connect, ConnectError, Secret};
    use super::*;
    use crate::config_dir::test_support::Scratch;

    fn auto(agent: AgentSource, files: &[&Path], identities_only: bool) -> Secret {
        Secret::Auto(Auto {
            agent,
            identity_files: files.iter().map(|file| file.to_path_buf()).collect(),
            identities_only,
        })
    }

    /// A directory holding the key file the server authorizes (`id_ok`), an encrypted one
    /// (`id_locked`) and a file that is no key (`id_junk`).
    fn key_dir(name: &str) -> Scratch {
        let scratch = Scratch::new("ssh", name);
        std::fs::create_dir_all(&scratch.0).unwrap();
        std::fs::write(scratch.0.join("id_ok"), test_server::user_key_openssh()).unwrap();
        std::fs::write(scratch.0.join("id_locked"), ENCRYPTED_USER_KEY).unwrap();
        std::fs::write(scratch.0.join("id_junk"), "not a key").unwrap();
        scratch
    }

    #[tokio::test]
    async fn signing_in_automatically_uses_a_key_file_that_needs_no_passphrase() {
        let server = TestServer::start(Behaviour::default()).await;
        let files = key_dir("auto-file");
        let pinned = Some(server.fingerprint.clone());
        let secret = auto(
            AgentSource::Off,
            &[
                &files.0.join("missing"),
                &files.0.join("id_locked"),
                &files.0.join("id_junk"),
                &files.0.join("id_ok"),
            ],
            false,
        );
        connect(&target(&server, secret, pinned)).await.unwrap();
    }

    #[tokio::test]
    async fn a_refused_automatic_sign_in_says_what_was_offered() {
        let server = TestServer::start(Behaviour::default()).await;
        let files = key_dir("auto-refused");
        let secret = auto(
            AgentSource::Socket(files.0.join("no-agent").display().to_string()),
            &[
                &files.0.join("id_locked"),
                &files.0.join("id_junk"),
                &files.0.join("missing"),
            ],
            false,
        );
        let refused = connect(&target(&server, secret, Some(server.fingerprint.clone()))).await;
        match refused.err() {
            Some(ConnectError::AuthFailed(detail)) => {
                assert!(detail.contains("SSH agent not reached"), "{detail}");
                assert!(
                    detail.contains("encrypted key files skipped") && detail.contains("id_locked"),
                    "{detail}"
                );
                assert!(
                    detail.contains("could not be read") && detail.contains("id_junk"),
                    "{detail}"
                );
                assert!(!detail.contains("missing"), "{detail}");
            }
            other => panic!("{other:?}"),
        }
        let none = connect(&target(
            &server,
            auto(AgentSource::Off, &[], false),
            Some(server.fingerprint.clone()),
        ))
        .await;
        match none.err() {
            Some(ConnectError::AuthFailed(detail)) => {
                assert!(detail.contains("no SSH agent"), "{detail}");
                assert!(detail.contains("no key files found"), "{detail}");
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn the_agent_is_the_one_the_configuration_names() {
        let home = Path::new("/home/me");
        let from = |value| AgentSource::from_config(Some(home), value);
        assert_eq!(from(None), AgentSource::Environment);
        assert_eq!(from(Some("none")), AgentSource::Off);
        assert_eq!(from(Some("SSH_AUTH_SOCK")), AgentSource::Environment);
        assert_eq!(
            from(Some("~/agent.sock")),
            AgentSource::Socket(home.join("agent.sock").display().to_string())
        );
        assert_eq!(from(Some("$OCTOBOARD_TEST_AGENT_UNSET")), AgentSource::Off);
        assert_eq!(AgentSource::Off.path(), None);
        assert_eq!(
            AgentSource::Socket("/a".into()).path().as_deref(),
            Some("/a")
        );
    }

    #[test]
    fn an_agent_named_by_a_variable_is_the_path_the_variable_holds() {
        // `PATH` is set on every host the tests run on.
        let path = std::env::var("PATH").unwrap();
        assert_eq!(
            AgentSource::from_config(None, Some("$PATH")),
            AgentSource::Socket(path)
        );
        assert_eq!(
            AgentSource::from_config(None, Some("NONE")),
            AgentSource::Off
        );
    }

    #[test]
    fn the_default_key_files_are_tried_only_where_the_configuration_names_none() {
        let home = Path::new("/home/me");
        let defaults = key_files(Some(home), &[]);
        assert_eq!(
            defaults,
            DEFAULT_KEY_FILES.map(|file| expand_home_in(Some(home), file))
        );
        assert_eq!(
            key_files(Some(home), &["~/.ssh/work".to_owned()]),
            vec![home.join(".ssh/work")]
        );
    }

    #[cfg(unix)]
    mod with_an_agent {
        use super::super::super::test_agent;
        use super::super::super::{connect_with, resolve};
        use super::*;
        use tokio::sync::Notify;

        fn ours() -> PrivateKey {
            russh::keys::decode_secret_key(&test_server::user_key_openssh(), None).unwrap()
        }

        fn stranger(seed: u8) -> PrivateKey {
            PrivateKey::from(russh::keys::ssh_key::private::Ed25519Keypair::from_seed(
                &[seed; 32],
            ))
        }

        #[tokio::test]
        async fn signing_in_automatically_uses_the_agent_s_keys_before_any_file() {
            let server = TestServer::start(Behaviour::default()).await;
            let files = key_dir("auto-agent");
            let socket = files.0.join("s");
            test_agent::serve(&socket, vec![stranger(3), ours()]);
            let secret = auto(
                AgentSource::Socket(socket.display().to_string()),
                &[],
                false,
            );
            connect(&target(&server, secret, Some(server.fingerprint.clone())))
                .await
                .unwrap();
        }

        #[tokio::test]
        async fn identities_only_limits_the_agent_to_the_keys_the_files_name() {
            let server = TestServer::start(Behaviour::default()).await;
            let files = key_dir("auto-only");
            let socket = files.0.join("s");
            test_agent::serve(&socket, vec![ours()]);
            // The agent holds the key the host accepts, but no file names it: it is not offered.
            let other = files.0.join("id_locked");
            let refused = connect(&target(
                &server,
                auto(
                    AgentSource::Socket(socket.display().to_string()),
                    &[&other],
                    true,
                ),
                Some(server.fingerprint.clone()),
            ))
            .await;
            match refused.err() {
                Some(ConnectError::AuthFailed(detail)) => {
                    assert!(detail.contains("SSH agent: 0 key(s)"), "{detail}")
                }
                other => panic!("{other:?}"),
            }
            // A file that names it, its public key beside it or its own key, lets it through.
            connect(&target(
                &server,
                auto(
                    AgentSource::Socket(socket.display().to_string()),
                    &[&files.0.join("id_ok")],
                    true,
                ),
                Some(server.fingerprint.clone()),
            ))
            .await
            .unwrap();
        }

        #[tokio::test]
        async fn identities_only_takes_a_public_key_beside_a_key_file_as_naming_the_key() {
            let server = TestServer::start(Behaviour::default()).await;
            let files = key_dir("auto-pub");
            let socket = files.0.join("s");
            // The file itself needs a passphrase, so only its `.pub` can name the key.
            std::fs::write(
                files.0.join("id_locked.pub"),
                ours().public_key().to_openssh().unwrap(),
            )
            .unwrap();
            test_agent::serve(&socket, vec![ours()]);
            let secret = auto(
                AgentSource::Socket(socket.display().to_string()),
                &[&files.0.join("id_locked")],
                true,
            );
            connect(&target(&server, secret, Some(server.fingerprint.clone())))
                .await
                .unwrap();
        }

        #[tokio::test]
        async fn identities_only_takes_a_public_key_file_alone_as_naming_the_key() {
            // A password manager's setup: the configuration names the public key, and the private
            // one is nowhere on this computer. Neither the path nor a file beside it holds a
            // private key, and the public key file is not reported as one that could not be read.
            let server = TestServer::start(Behaviour::default()).await;
            let files = key_dir("auto-pub-only");
            let socket = files.0.join("s");
            let named = files.0.join("manager.pub");
            std::fs::write(&named, ours().public_key().to_openssh().unwrap()).unwrap();
            test_agent::serve(&socket, vec![stranger(6), ours()]);
            let secret = auto(
                AgentSource::Socket(socket.display().to_string()),
                &[&named, &files.0.join("absent")],
                true,
            );
            connect(&target(&server, secret, Some(server.fingerprint.clone())))
                .await
                .unwrap();
            // Another key named beside the first does not hide it, and a key the agent holds that
            // no file names is not offered.
            let other = files.0.join("other.pub");
            std::fs::write(&other, stranger(8).public_key().to_openssh().unwrap()).unwrap();
            let refused = connect(&target(
                &server,
                auto(
                    AgentSource::Socket(socket.display().to_string()),
                    &[&other],
                    true,
                ),
                Some(server.fingerprint.clone()),
            ))
            .await;
            match refused.err() {
                Some(ConnectError::AuthFailed(detail)) => {
                    assert!(detail.contains("SSH agent: 0 key(s)"), "{detail}");
                    assert!(!detail.contains("could not be read"), "{detail}");
                }
                other => panic!("{other:?}"),
            }
        }

        #[tokio::test]
        async fn the_agent_is_given_longer_to_sign_than_the_rest_of_signing_in() {
            let server = TestServer::start(Behaviour::default()).await;
            let files = key_dir("auto-slow");
            let socket = files.0.join("s");
            let approval = Arc::new(Notify::new());
            test_agent::serve_gated(&socket, vec![ours()], Some(approval.clone()));
            let secret = auto(
                AgentSource::Socket(socket.display().to_string()),
                &[],
                false,
            );
            let target = target(&server, secret, Some(server.fingerprint.clone()));
            let limit = Duration::from_secs(2);
            let signing = tokio::spawn(async move { connect_with(&target, resolve, limit).await });
            // The approval is held until the time the rest of signing in is given has gone by.
            tokio::time::sleep(limit + Duration::from_millis(300)).await;
            assert!(!signing.is_finished());
            approval.notify_one();
            signing.await.unwrap().unwrap();
        }

        #[tokio::test]
        async fn the_key_files_are_tried_once_the_agent_s_keys_are_refused() {
            let server = TestServer::start(Behaviour::default()).await;
            let files = key_dir("auto-after-agent");
            let socket = files.0.join("s");
            test_agent::serve(&socket, vec![stranger(4)]);
            let secret = auto(
                AgentSource::Socket(socket.display().to_string()),
                &[&files.0.join("id_ok")],
                false,
            );
            connect(&target(&server, secret, Some(server.fingerprint.clone())))
                .await
                .unwrap();
        }

        #[tokio::test]
        async fn a_refusal_names_the_agent_s_keys_and_each_key_file_tried_once() {
            let server = TestServer::start(Behaviour::default()).await;
            let files = key_dir("auto-listing");
            let socket = files.0.join("s");
            let write = |name: &str, key: &PrivateKey| {
                std::fs::write(
                    files.0.join(name),
                    key.to_openssh(russh::keys::ssh_key::LineEnding::LF)
                        .unwrap()
                        .as_str(),
                )
                .unwrap();
            };
            write("id_held", &stranger(5));
            write("id_other", &stranger(6));
            test_agent::serve(&socket, vec![stranger(5)]);
            // The same file named twice is offered once, and a file holding a key the agent
            // offered is not offered again.
            let held = files.0.join("id_held");
            let other = files.0.join("id_other");
            let secret = auto(
                AgentSource::Socket(socket.display().to_string()),
                &[&held, &other, &other],
                false,
            );
            let refused = connect(&target(&server, secret, Some(server.fingerprint.clone()))).await;
            match refused.err() {
                Some(ConnectError::AuthFailed(detail)) => {
                    assert!(detail.contains("SSH agent: 1 key(s)"), "{detail}");
                    assert!(detail.contains("key files tried"), "{detail}");
                    assert_eq!(detail.matches("id_other").count(), 1, "{detail}");
                    assert_eq!(detail.matches("id_held").count(), 0, "{detail}");
                }
                other => panic!("{other:?}"),
            }
        }

        #[tokio::test]
        async fn a_host_that_closes_the_connection_after_some_attempts_is_a_refusal() {
            let server = TestServer::start(Behaviour {
                key_attempts: Some(2),
                ..Default::default()
            })
            .await;
            let files = key_dir("auto-closed");
            let socket = files.0.join("s");
            test_agent::serve(&socket, vec![stranger(11), stranger(12), stranger(13)]);
            let secret = auto(
                AgentSource::Socket(socket.display().to_string()),
                &[&files.0.join("id_ok")],
                false,
            );
            let refused = connect(&target(&server, secret, Some(server.fingerprint.clone()))).await;
            match refused.err() {
                Some(ConnectError::AuthFailed(detail)) => {
                    assert!(
                        detail.contains("the host closed the connection after 3 attempt(s)"),
                        "{detail}"
                    );
                    assert!(detail.contains("SSH agent: 3 key(s)"), "{detail}");
                }
                other => panic!("{other:?}"),
            }
        }
    }
}
