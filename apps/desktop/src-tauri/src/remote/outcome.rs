//! What the UI and the shell exchange about connections: the request a connection is made with,
//! how it ended, and the state of each connection held, each named as the UI reads it.

use serde::{Deserialize, Serialize};

use super::authorized_keys::HeldLock;
use super::octoboardd::{GenerationMismatch, RemoteSession};
use super::ssh::ConnectError;
use super::ssh_config::Unresolved;

/// How a remote daemon with a window open is connected.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ConnectionState {
    Connected,
    /// The window is waiting for its transport to recover.
    Reconnecting,
}

/// The state of one connection held to a remote daemon, for the UI.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Status {
    #[serde(
        rename = "sshFallback",
        default,
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub ssh_fallback: bool,
    /// The saved daemon it is a connection to; `None` where the one it was made for has been
    /// removed, or names another account or server since.
    pub id: Option<String>,
    pub state: ConnectionState,
    /// Whether a window of the application shows it, or the system's browser.
    pub via: ViaName,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ViaName {
    Window,
    Direct,
    Browser,
}

/// What the UI asks a connection to do.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectRequest {
    #[serde(default)]
    pub switch_to_ssh: bool,
    pub id: String,
    /// The password (`Auth::Password`), or for a pasted key (`Auth::KeyText`) its text; for
    /// `Auth::Device`, either, as the entry signed in before the key, to sign in again; `None` for
    /// `Auth::Auto` and `Auth::Key`, which ask for none. The
    /// password, or the key decoded from the text, is kept for this connection's reconnections
    /// alone.
    pub secret: Option<String>,
    /// The passphrase of a key that has one: the key file's (`Auth::Key`) or the pasted key's
    /// (`Auth::KeyText`).
    #[serde(default)]
    pub passphrase: Option<String>,
    /// The fingerprint the owner just confirmed, for an entry with none pinned.
    pub confirm_fingerprint: Option<String>,
    pub action: Option<Action>,
    /// Hold the connection for the system's browser instead of a window: the daemon's own UI is
    /// opened there, whatever its protocol generation.
    #[serde(default)]
    pub browser: bool,
    /// The owner's answer to `ConnectOutcome::DeviceKeyOffered`: install this device's key, or
    /// do not and remember it; `None` while it was not asked.
    #[serde(default)]
    pub device_key: Option<bool>,
    /// The saved daemon whose device key this connection signs in with, where the entry has none of
    /// its own yet: the owner chose it for a new entry of the same account of the same host
    /// (`lent_key`). Named by every request that is to use it, and kept nowhere.
    #[serde(default)]
    pub lent_by: Option<String>,
    /// The connection goes on without this device's key where the owner would have to be asked
    /// about it: one made at launch, which asks nothing. Never the UI's to set.
    #[serde(skip)]
    pub without_asking: bool,
    /// Bound to the calling webview for this invocation only.
    #[serde(skip)]
    pub progress: Option<tauri::ipc::Channel<super::update_progress::Phase>>,
}

/// Prints no secret: a request is never to put what the owner typed into a log or a panic message.
impl std::fmt::Debug for ConnectRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let given = |secret: &Option<String>| secret.as_ref().map(|_| "<given>");
        f.debug_struct("ConnectRequest")
            .field("id", &self.id)
            .field("secret", &given(&self.secret))
            .field("passphrase", &given(&self.passphrase))
            .field("confirm_fingerprint", &self.confirm_fingerprint)
            .field("action", &self.action)
            .field("browser", &self.browser)
            .field("device_key", &self.device_key)
            .field("lent_by", &self.lent_by)
            .field("without_asking", &self.without_asking)
            .finish()
    }
}

/// What is run on the remote machine before the daemon is reached.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    /// `octoboardd start`, for a server with no daemon running.
    Start,
    /// `octoboardd update --to <the application's version>`, for a daemon of an older protocol
    /// generation that updates itself, and only for one (`Answer::update_offered`): it installs
    /// that version and restarts into it, unless the restart would interrupt work
    /// (`RestartWouldInterrupt`). The shell updates a remote daemon only here: the window opened
    /// on one can also have the daemon install this application's version itself, from its
    /// Settings.
    Update,
    /// The same, restarting into the version even where that interrupts work (`--yes`): the
    /// owner's answer to `RestartWouldInterrupt`.
    UpdateAndRestart,
}

/// How a connection ended, for the UI to say what happened and offer what can be done.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum ConnectOutcome {
    DirectFailed {
        reason: super::direct::Failure,
        ssh_fallback: bool,
    },
    Opened,
    /// The connection is held for the browser, which the shell has opened at the tunnel's loopback
    /// address with the owner key, as `octoboardd address` prints a browser's address. The address
    /// is not returned: no page is handed the owner key.
    OpenedInBrowser,
    SecretNeeded {
        kind: SecretKindName,
    },
    HostKeyUnknown {
        fingerprint: String,
    },
    HostKeyMismatch {
        expected: String,
        actual: String,
    },
    Unreachable {
        detail: String,
    },
    /// The user's SSH configuration reaches the host through `keyword` (`ProxyJump` or
    /// `ProxyCommand`), which is not supported: the host is not connected to directly.
    ConfigUnsupported {
        host: String,
        keyword: &'static str,
    },
    /// The entry names no user, nor does the SSH configuration, and this computer's user name,
    /// which `ssh` then uses, is not known.
    UserUnknown,
    /// The host name could not be looked up, so nothing was asked of any server.
    HostNotFound {
        detail: String,
    },
    AuthFailed {
        detail: String,
    },
    /// The host no longer accepts this device's key (it was removed there): the owner signs in
    /// as the entry did before the key, with `kind`, a password or a pasted key, and is then asked
    /// about the key as at a first connection.
    DeviceKeyRefused {
        kind: SecretKindName,
    },
    /// This device's key is installed for `user` at `host`, and the entry now signs in as another
    /// user, `signs_in_as` (a changed SSH configuration, say), so the key was not offered and stays
    /// as it is: the owner signs in as the entry did before the key, with `kind`.
    #[serde(rename_all = "camelCase")]
    DeviceKeyElsewhere {
        kind: SecretKindName,
        host: String,
        user: String,
        signs_in_as: String,
    },
    /// The owner signed in with a password or a pasted private key, and is asked before this device's key
    /// is installed: a line marked `mark` would be added to `file` for the remote user. Nothing
    /// was written on the host, and the connection was ended; it is made again with the answer.
    DeviceKeyOffered {
        mark: String,
        file: String,
    },
    /// The key of the saved daemon the request names was not lent, or not accepted: nothing was
    /// changed on the host, and nothing is connected.
    LentKeyUnavailable {
        problem: LentKeyProblem,
    },
    /// The connection signed in with a lent key, and the entry's own could not be installed: the
    /// connection was ended, since the entry has nothing to sign in with again. `line_left` is the
    /// line that may have stayed on the host, which stopped answering before it was taken out;
    /// `locked` where nothing was written because another change held the host's file.
    OwnKeyNotInstalled {
        detail: String,
        line_left: Option<Box<LineLeft>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        locked: Option<HeldLock>,
    },
    KeyUnreadable {
        detail: String,
    },
    OctoboarddNotFound {
        tried: Vec<String>,
    },
    NoDaemon,
    /// The host's `octoboardd` is the desktop application's, and the application is not running.
    ApplicationNotRunning {
        detail: String,
    },
    NoOwnerEndpoint {
        detail: String,
    },
    EndpointUnreachable {
        detail: String,
    },
    GenerationMismatch {
        remote_generation: u32,
        local_generation: u32,
        remote_version: String,
        local_version: String,
        /// The daemon is behind and updates itself, so it can be updated to `local_version`
        /// (`Action::Update`).
        update_offered: bool,
    },
    /// `Action::Update` installed `version`, and left the daemon's restart into it for later, as it
    /// would interrupt these sessions and shell terminals (`uncertain`: it may, the daemon could not
    /// tell). The daemon still runs its own version, `remote_version`; nothing is connected.
    RestartWouldInterrupt {
        version: String,
        remote_version: String,
        uncertain: bool,
        sessions: Vec<RemoteSession>,
        shell_terminals: Vec<String>,
        unreached_shell_terminals: u32,
    },
    /// `Action::Update` or `Action::UpdateAndRestart` failed: the daemon runs the version it did,
    /// and nothing is connected. `code` is `octoboardd update`'s, or `refused`, `restart_failed`,
    /// `unsupported` or `failed` (see `octoboardd::Update::Failed`). `version` is the one it was
    /// updating to, and `remote_version` the one the daemon ran when it started.
    UpdateFailed {
        version: String,
        remote_version: String,
        code: String,
        detail: String,
    },
    ActionFailed {
        action: Action,
        detail: String,
    },
    Failed {
        detail: String,
    },
}

/// Why the device key of another saved daemon was not lent to a connection.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "reason",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum LentKeyProblem {
    /// It is not saved any more, does not sign in with a device key any more, or this computer
    /// cannot read its key.
    Gone,
    /// Its key is not known to have signed in, for an account and under a host key the entry still
    /// has pinned (`Entry::proven_key_place`), so nothing says whose key it is.
    NotProven,
    /// Its key signs in to its host as `lender`, and the entry would sign in as `entry`.
    Account { lender: String, entry: String },
    /// The host reached does not have the host key pinned for it, `expected`: it was not signed in
    /// to.
    HostKey { expected: String, actual: String },
    /// The host is its host and did not accept its key.
    Refused,
}

/// A device key's line that may have stayed in a host's authorized keys, for the owner to remove
/// there.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LineLeft {
    pub mark: String,
    pub file: String,
    pub host: String,
    pub user: String,
}

impl From<LentKeyProblem> for ConnectOutcome {
    fn from(problem: LentKeyProblem) -> Self {
        Self::LentKeyUnavailable { problem }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SecretKindName {
    Password,
    Passphrase,
    /// The text of a private key, for an entry that signs in with a pasted one.
    #[serde(rename = "keyText")]
    KeyText,
}

impl From<ConnectError> for ConnectOutcome {
    fn from(err: ConnectError) -> Self {
        match err {
            ConnectError::Unreachable(detail) => Self::Unreachable { detail },
            ConnectError::HostNotFound(detail) => Self::HostNotFound { detail },
            ConnectError::HostKeyUnknown { fingerprint } => Self::HostKeyUnknown { fingerprint },
            ConnectError::HostKeyMismatch { expected, actual } => {
                Self::HostKeyMismatch { expected, actual }
            }
            ConnectError::PassphraseNeeded => Self::SecretNeeded {
                kind: SecretKindName::Passphrase,
            },
            ConnectError::KeyUnreadable(detail) => Self::KeyUnreadable { detail },
            ConnectError::AuthFailed(detail) => Self::AuthFailed { detail },
        }
    }
}

impl From<Unresolved> for ConnectOutcome {
    fn from(err: Unresolved) -> Self {
        match err {
            Unresolved::Unsupported { host, keyword } => Self::ConfigUnsupported { host, keyword },
            Unresolved::UserUnknown => Self::UserUnknown,
        }
    }
}

impl From<GenerationMismatch> for ConnectOutcome {
    fn from(mismatch: GenerationMismatch) -> Self {
        Self::GenerationMismatch {
            remote_generation: mismatch.remote_generation,
            local_generation: mismatch.local_generation,
            remote_version: mismatch.remote_version,
            local_version: mismatch.local_version,
            update_offered: mismatch.update_offered,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::authorized_keys::ChangeError;
    use super::super::octoboardd::Shell;
    use super::*;

    #[test]
    fn a_request_prints_no_secret_and_a_pasted_key_is_asked_for_by_its_own_name() {
        let request: ConnectRequest = serde_json::from_value(serde_json::json!({
            "id": "a", "secret": "KEY-TEXT-SECRET", "passphrase": "PHRASE-SECRET",
            "confirmFingerprint": null, "action": null
        }))
        .unwrap();
        assert_eq!(request.passphrase.as_deref(), Some("PHRASE-SECRET"));
        let printed = format!("{request:?}");
        assert!(!printed.contains("KEY-TEXT-SECRET") && !printed.contains("PHRASE-SECRET"));
        assert_eq!(
            serde_json::to_value(ConnectOutcome::SecretNeeded {
                kind: SecretKindName::KeyText
            })
            .unwrap(),
            serde_json::json!({"outcome": "secret_needed", "kind": "keyText"})
        );
    }

    #[test]
    fn what_became_of_a_lent_key_is_told_as_the_ui_reads_it() {
        let json = |outcome: ConnectOutcome| serde_json::to_value(outcome).unwrap();
        assert_eq!(
            json(
                LentKeyProblem::Account {
                    lender: "a".into(),
                    entry: "b".into()
                }
                .into()
            ),
            serde_json::json!({
                "outcome": "lent_key_unavailable",
                "problem": {"reason": "account", "lender": "a", "entry": "b"}
            })
        );
        assert_eq!(
            json(LentKeyProblem::NotProven.into()),
            serde_json::json!({
                "outcome": "lent_key_unavailable", "problem": {"reason": "not_proven"}
            })
        );
        assert_eq!(
            json(ConnectOutcome::OwnKeyNotInstalled {
                detail: "d".into(),
                line_left: Some(Box::new(LineLeft {
                    mark: "m".into(),
                    file: "f".into(),
                    host: "h".into(),
                    user: "u".into()
                })),
                locked: None,
            }),
            serde_json::json!({
                "outcome": "own_key_not_installed", "detail": "d",
                "lineLeft": {"mark": "m", "file": "f", "host": "h", "user": "u"}
            })
        );
        assert_eq!(
            json(ConnectOutcome::OwnKeyNotInstalled {
                detail: "d".into(),
                line_left: None,
                locked: HeldLock::of(&ChangeError::Locked, Shell::Posix),
            }),
            serde_json::json!({
                "outcome": "own_key_not_installed", "detail": "d", "lineLeft": null,
                "locked": {"folder": "~/.ssh/authorized_keys.octoboard-lock"}
            })
        );
        let request: ConnectRequest = serde_json::from_value(serde_json::json!({
            "id": "b", "secret": null, "confirmFingerprint": null, "action": null, "lentBy": "a"
        }))
        .unwrap();
        assert_eq!(request.lent_by.as_deref(), Some("a"));
    }

    #[test]
    fn the_outcome_is_tagged_for_the_ui() {
        let json = |outcome: ConnectOutcome| serde_json::to_value(outcome).unwrap();
        assert_eq!(
            json(ConnectOutcome::Opened),
            serde_json::json!({"outcome": "opened"})
        );
        assert_eq!(
            json(ConnectOutcome::ApplicationNotRunning {
                detail: "closed".into()
            }),
            serde_json::json!({"outcome": "application_not_running", "detail": "closed"})
        );
        assert_eq!(
            json(ConnectOutcome::GenerationMismatch {
                remote_generation: 3,
                local_generation: 4,
                remote_version: "a".into(),
                local_version: "b".into(),
                update_offered: true,
            }),
            serde_json::json!({
                "outcome": "generation_mismatch",
                "remoteGeneration": 3,
                "localGeneration": 4,
                "remoteVersion": "a",
                "localVersion": "b",
                "updateOffered": true,
            })
        );
        assert_eq!(
            json(ConnectOutcome::ConfigUnsupported {
                host: "box".into(),
                keyword: "ProxyJump"
            }),
            serde_json::json!({"outcome": "config_unsupported", "host": "box", "keyword": "ProxyJump"})
        );
        assert_eq!(
            json(ConnectOutcome::UserUnknown),
            serde_json::json!({"outcome": "user_unknown"})
        );
        assert_eq!(
            json(ConnectOutcome::RestartWouldInterrupt {
                version: "2.0.0".into(),
                remote_version: "1.4.0".into(),
                uncertain: false,
                sessions: vec![RemoteSession {
                    id: "s1".into(),
                    title: "Fix".into(),
                    status: "working".into(),
                    agent: "claude".into(),
                    account: Some(super::super::octoboardd::RemoteAccount {
                        name: String::new(),
                        path: false,
                    }),
                }],
                shell_terminals: vec!["make".into()],
                unreached_shell_terminals: 1,
            }),
            serde_json::json!({
                "outcome": "restart_would_interrupt",
                "version": "2.0.0",
                "remoteVersion": "1.4.0",
                "uncertain": false,
                "sessions": [{"id": "s1", "title": "Fix", "status": "working", "agent": "claude",
                              "account": {"name": "", "path": false}}],
                "shellTerminals": ["make"],
                "unreachedShellTerminals": 1,
            })
        );
        assert_eq!(
            json(ConnectOutcome::UpdateFailed {
                version: "2.0.0".into(),
                remote_version: "1.4.0".into(),
                code: "no_release".into(),
                detail: "x".into()
            }),
            serde_json::json!({"outcome": "update_failed", "version": "2.0.0",
                               "remoteVersion": "1.4.0", "code": "no_release", "detail": "x"})
        );
        assert_eq!(
            json(ConnectOutcome::ActionFailed {
                action: Action::Start,
                detail: "x".into()
            }),
            serde_json::json!({"outcome": "action_failed", "action": "start", "detail": "x"})
        );
        assert_eq!(
            json(ConnectOutcome::SecretNeeded {
                kind: SecretKindName::Passphrase
            }),
            serde_json::json!({"outcome": "secret_needed", "kind": "passphrase"})
        );
        assert_eq!(
            json(ConnectOutcome::DeviceKeyRefused {
                kind: SecretKindName::KeyText
            }),
            serde_json::json!({"outcome": "device_key_refused", "kind": "keyText"})
        );
        assert_eq!(
            json(ConnectOutcome::DeviceKeyElsewhere {
                kind: SecretKindName::Password,
                host: "h".into(),
                user: "u".into(),
                signs_in_as: "v".into(),
            }),
            serde_json::json!({
                "outcome": "device_key_elsewhere", "kind": "password", "host": "h", "user": "u",
                "signsInAs": "v"
            })
        );
        assert_eq!(
            json(ConnectOutcome::DeviceKeyOffered {
                mark: "Octoboard on Desk".into(),
                file: "~/.ssh/authorized_keys".into(),
            }),
            serde_json::json!({
                "outcome": "device_key_offered",
                "mark": "Octoboard on Desk",
                "file": "~/.ssh/authorized_keys"
            })
        );
    }

    #[test]
    fn the_status_is_named_for_the_ui() {
        assert_eq!(
            serde_json::to_value(Status {
                ssh_fallback: false,
                id: Some("e".into()),
                state: ConnectionState::Reconnecting,
                via: ViaName::Browser,
            })
            .unwrap(),
            serde_json::json!({"id": "e", "state": "reconnecting", "via": "browser"})
        );
        assert_eq!(
            serde_json::to_value(ConnectOutcome::OpenedInBrowser).unwrap(),
            serde_json::json!({"outcome": "opened_in_browser"}),
            "the browser's address, which carries the owner key, is never returned to a page"
        );
    }

    #[test]
    fn a_request_holds_for_a_window_unless_it_asks_for_the_browser() {
        let read = |json| {
            serde_json::from_value::<ConnectRequest>(json)
                .unwrap()
                .browser
        };
        assert!(!read(serde_json::json!({
            "id": "e", "secret": null, "confirmFingerprint": null, "action": null
        })));
        assert!(read(serde_json::json!({
            "id": "e", "secret": null, "confirmFingerprint": null, "action": null, "browser": true
        })));
    }

    #[test]
    fn the_request_reads_the_ui_s_names() {
        let request: ConnectRequest = serde_json::from_value(serde_json::json!({
            "id": "e", "secret": null, "confirmFingerprint": "SHA256:x", "action": "start"
        }))
        .unwrap();
        assert_eq!(request.confirm_fingerprint.as_deref(), Some("SHA256:x"));
        assert_eq!(request.action, Some(Action::Start));
        // Not asked about this device's key yet.
        assert_eq!(request.device_key, None);
    }

    #[test]
    fn the_answer_about_the_device_key_is_the_ui_s_and_going_on_unasked_is_not() {
        let read = |answer: serde_json::Value| {
            serde_json::from_value::<ConnectRequest>(serde_json::json!({
                "id": "e", "secret": null, "confirmFingerprint": null, "action": null,
                "deviceKey": answer, "withoutAsking": true
            }))
            .unwrap()
        };
        assert_eq!(read(serde_json::json!(true)).device_key, Some(true));
        assert_eq!(read(serde_json::json!(false)).device_key, Some(false));
        assert_eq!(read(serde_json::Value::Null).device_key, None);
        assert!(!read(serde_json::Value::Null).without_asking);
    }

    #[test]
    fn every_way_the_ssh_connection_fails_is_told_to_the_ui_by_its_kind() {
        let outcome = |err: ConnectError| serde_json::to_value(ConnectOutcome::from(err)).unwrap();
        assert_eq!(
            outcome(ConnectError::Unreachable("down".into())),
            serde_json::json!({"outcome": "unreachable", "detail": "down"})
        );
        assert_eq!(
            outcome(ConnectError::HostNotFound("no such name".into())),
            serde_json::json!({"outcome": "host_not_found", "detail": "no such name"})
        );
        assert_eq!(
            outcome(ConnectError::HostKeyUnknown {
                fingerprint: "SHA256:a".into()
            }),
            serde_json::json!({"outcome": "host_key_unknown", "fingerprint": "SHA256:a"})
        );
        assert_eq!(
            outcome(ConnectError::HostKeyMismatch {
                expected: "SHA256:a".into(),
                actual: "SHA256:b".into()
            }),
            serde_json::json!({"outcome": "host_key_mismatch", "expected": "SHA256:a", "actual": "SHA256:b"})
        );
        assert_eq!(
            outcome(ConnectError::PassphraseNeeded),
            serde_json::json!({"outcome": "secret_needed", "kind": "passphrase"})
        );
        assert_eq!(
            outcome(ConnectError::KeyUnreadable("x".into())),
            serde_json::json!({"outcome": "key_unreadable", "detail": "x"})
        );
        assert_eq!(
            outcome(ConnectError::AuthFailed("no".into())),
            serde_json::json!({"outcome": "auth_failed", "detail": "no"})
        );
    }

    #[test]
    fn every_other_outcome_is_tagged_for_the_ui_too() {
        let json = |outcome: ConnectOutcome| serde_json::to_value(outcome).unwrap();
        assert_eq!(
            json(ConnectOutcome::OctoboarddNotFound {
                tried: vec!["a".into(), "b".into()]
            }),
            serde_json::json!({"outcome": "octoboardd_not_found", "tried": ["a", "b"]})
        );
        assert_eq!(
            json(ConnectOutcome::NoDaemon),
            serde_json::json!({"outcome": "no_daemon"})
        );
        assert_eq!(
            json(ConnectOutcome::NoOwnerEndpoint { detail: "d".into() }),
            serde_json::json!({"outcome": "no_owner_endpoint", "detail": "d"})
        );
        assert_eq!(
            json(ConnectOutcome::EndpointUnreachable { detail: "d".into() }),
            serde_json::json!({"outcome": "endpoint_unreachable", "detail": "d"})
        );
        assert_eq!(
            json(ConnectOutcome::Failed { detail: "d".into() }),
            serde_json::json!({"outcome": "failed", "detail": "d"})
        );
        assert_eq!(
            json(ConnectOutcome::HostKeyUnknown {
                fingerprint: "f".into()
            }),
            serde_json::json!({"outcome": "host_key_unknown", "fingerprint": "f"})
        );
        assert_eq!(
            json(ConnectOutcome::ActionFailed {
                action: Action::Start,
                detail: "d".into()
            }),
            serde_json::json!({"outcome": "action_failed", "action": "start", "detail": "d"})
        );
        assert_eq!(
            json(ConnectOutcome::SecretNeeded {
                kind: SecretKindName::Password
            }),
            serde_json::json!({"outcome": "secret_needed", "kind": "password"})
        );
    }

    #[test]
    fn a_daemon_of_another_generation_names_both_generations_and_both_versions() {
        let outcome = ConnectOutcome::from(GenerationMismatch {
            remote_generation: 4,
            local_generation: 5,
            remote_version: "0.9.0".into(),
            local_version: "1.0.0".into(),
            update_offered: true,
        });
        assert_eq!(
            outcome,
            ConnectOutcome::GenerationMismatch {
                remote_generation: 4,
                local_generation: 5,
                remote_version: "0.9.0".into(),
                local_version: "1.0.0".into(),
                update_offered: true,
            }
        );
    }

    #[test]
    fn a_connection_can_only_ask_for_starting_or_updating() {
        let read = |action: &str| {
            serde_json::from_value::<ConnectRequest>(serde_json::json!({
                "id": "e", "secret": null, "confirmFingerprint": null, "action": action
            }))
        };
        assert_eq!(read("start").unwrap().action, Some(Action::Start));
        assert_eq!(read("update").unwrap().action, Some(Action::Update));
        assert_eq!(
            read("update_and_restart").unwrap().action,
            Some(Action::UpdateAndRestart)
        );
        for refused in ["stop", "restart", "rollback", "rm -rf ~", ""] {
            assert!(read(refused).is_err(), "{refused:?}");
        }
    }

    #[test]
    fn the_connection_states_and_the_places_a_daemon_is_shown_are_named_for_the_ui() {
        let status = |state, via| {
            serde_json::to_value(Status {
                ssh_fallback: false,
                id: Some("e".into()),
                state,
                via,
            })
            .unwrap()
        };
        assert_eq!(
            status(ConnectionState::Connected, ViaName::Window),
            serde_json::json!({"id": "e", "state": "connected", "via": "window"})
        );
        assert_eq!(
            status(ConnectionState::Reconnecting, ViaName::Window)["state"],
            "reconnecting"
        );
    }
}
