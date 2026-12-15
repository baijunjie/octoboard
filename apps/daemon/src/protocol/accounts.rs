//! An account's runtime state as the daemon reports it: its login, its sharing and a change of it,
//! and what deleting its config directory would do. See "Account login" in
//! `apps/daemon/PROTOCOL.md`.

use serde::{Deserialize, Serialize};

use super::agents::AgentId;
use super::codes::Code;
use super::errors::{params, Params};
use super::fields::is_zero;

/// What `delete_account` with `trash_directory` would do with an account's config directory, as
/// `inspect_account_trash` answers.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum AccountTrashOutcome {
    /// The directory is there and may be moved to the Trash.
    Ok,
    /// Nothing is at the path: there is nothing to move, and the removal goes ahead without it.
    Missing,
    /// The home directory, the root of a disk or a directory holding Octoboard's data
    /// (`account_directory_protected`).
    Protected,
    /// Something else's directory is, holds or lies inside it (`account_directory_shared`): by
    /// `kind` another account (`name`, `agent`), an agent's default directory (`agent`) or a
    /// project's folder (`name`).
    Shared {
        kind: AccountTrashSharing,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        agent: Option<String>,
    },
    /// A path that decides it could not be looked at at once (`account_directory_trash_failed`):
    /// the directory, the home directory or Octoboard's data directory, with `cause` `unreadable`
    /// where that is known, or another account's, an agent's default or a project's path, with
    /// `cause` `other_unlooked`.
    Unlookable {
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(
            test,
            ts(type = "\"unreadable\" | \"other_unlooked\""),
            schemars(extend("enum" = ["unreadable", "other_unlooked"]))
        )]
        cause: Option<String>,
    },
    /// A look did not answer within the short time the inspection allows: nothing is said against
    /// the directory, and `delete_account` judges it with the full time.
    Undecided,
}

/// What `AccountTrashOutcome::Shared` shares the directory with.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AccountTrashSharing {
    Account,
    DefaultAccount,
    Project,
}

/// Where an account's login is.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LoginStatus {
    /// The CLI has started and has not yet said where to authorize.
    Starting,
    /// Waiting for the user: to authorize in a browser, where `authorization_url` and
    /// `device_code` say where and with what, or, while `question` is there, to answer it.
    Waiting,
    /// Signed in, confirmed by the agent itself.
    Succeeded,
    /// Ended without signing in; `failure` says why.
    Failed,
    /// Ended by `cancel_account_login`.
    Cancelled,
    /// Ended by the daemon after waiting too long for the authorization.
    TimedOut,
}

/// An account's login as the daemon last saw it. Runtime state: never stored.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AccountLogin {
    pub agent: AgentId,
    /// The account's id; `None` for the agent's default account.
    pub account: Option<String>,
    pub status: LoginStatus,
    /// The page the user authorizes on, once the CLI has given it. Octoboard opens it itself unless
    /// `opened_by_agent`.
    pub authorization_url: Option<String>,
    /// The code the user confirms on that page, for a device-code flow (Grok Build).
    pub device_code: Option<String>,
    /// The agent's CLI opens the page in the browser by itself and cannot be stopped from it (Grok
    /// Build), so a client must not open it again, only offer to reopen it.
    pub opened_by_agent: bool,
    /// A question the login waits on. The login goes on once
    /// `answer_account_login_question` brings the user's answer.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub question: Option<LoginQuestion>,
    /// Why a `failed` login failed, as a coded message of the same shape as an `error`; codes in
    /// `login_failure_code`.
    pub failure: Option<LoginFailure>,
    /// The loopback address on the daemon's host that the authorization page sends the browser
    /// back to, for a login whose agent's CLI waits there for that redirect and makes the address
    /// known; given with `authorization_url`. Absent for a login that ends otherwise (a device
    /// code, a code to copy) and for one whose address the agent does not make known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub callback: Option<LoopbackCallback>,
}

/// The loopback address a sign-in's browser is sent back to on the daemon's host: the sign-in's
/// `redirect_uri`, as the authorization request names it, taken apart. A browser on another
/// computer reaches nothing there unless the port is brought to it.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LoopbackCallback {
    /// `http` today.
    pub scheme: String,
    /// The loopback host as the `redirect_uri` writes it: `127.0.0.1`, `localhost` or `[::1]`.
    pub host: String,
    /// The port the sign-in's listener waits on: the `redirect_uri`'s, 80 where it names none.
    pub port: u16,
    /// The path, `/` at least, without a query or a fragment.
    pub path: String,
}

impl LoopbackCallback {
    /// The callback at `http://<host>:<port><path>`.
    pub fn http(host: &str, port: u16, path: &str) -> Self {
        Self {
            scheme: "http".to_owned(),
            host: host.to_owned(),
            port,
            path: path.to_owned(),
        }
    }

    /// The callback a `redirect_uri` names: `None` unless it is an `http` address on a loopback
    /// host (`127.0.0.1`, `localhost` or `[::1]`), with no user information. A missing port is
    /// 80; a query or a fragment is not part of the callback's path.
    pub fn from_redirect_uri(redirect_uri: &str) -> Option<Self> {
        let (scheme, rest) = redirect_uri.split_once("://")?;
        if !scheme.eq_ignore_ascii_case("http") {
            return None;
        }
        let authority = rest.split(['/', '?', '#']).next()?;
        let after = &rest[authority.len()..];
        let path = after.split(['?', '#']).next().unwrap_or_default();
        let (host, port) = match authority.rsplit_once(':') {
            // A bracketed IPv6 host with no port has its last `:` inside the brackets.
            Some((host, port)) if !port.contains(']') => (host, port.parse::<u16>().ok()?),
            _ => (authority, 80),
        };
        let loopback = ["127.0.0.1", "localhost", "[::1]"]
            .iter()
            .any(|known| known.eq_ignore_ascii_case(host));
        if !loopback || port == 0 || redirect_uri.chars().any(char::is_whitespace) {
            return None;
        }
        let path = if path.is_empty() { "/" } else { path };
        Some(Self::http(&host.to_ascii_lowercase(), port, path))
    }

    /// The callback written as a `redirect_uri`.
    pub fn redirect_uri(&self) -> String {
        format!("{}://{}:{}{}", self.scheme, self.host, self.port, self.path)
    }
}

/// An owned account's sharing state as the daemon holds it now. Runtime state: never stored.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AccountSharing {
    pub account: String,
    /// What refuses a change now; absent when nothing does.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub in_use: Option<AccountInUse>,
    /// How many of the account's sessions are idle — at their prompt, waiting for the user's next
    /// message, with nothing left running in the background. They do not refuse a change: it ends
    /// their processes first and resumes them once it has ended. Absent when none is.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub idle_sessions: usize,
    /// The change running now; absent when none is.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub progress: Option<SharingProgress>,
    /// The last change that failed since the daemon started, until the next one records its
    /// choice.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub failure: Option<SharingFailure>,
}

/// What runs under an account's directory that a change of its sharing must not move files under.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AccountInUse {
    /// The account's sessions working under its directory: in the middle of a turn, with
    /// background work running, waiting for the user's answer (a permission prompt, a question),
    /// holding a message of Octoboard's queued, being written or left unsent in its input box, or
    /// claimed — being started, resumed, switched or handed off, or having their owner changed.
    pub sessions: usize,
    /// Whether the account is being signed in.
    pub signing_in: bool,
}

/// How far a change of an account's sharing has got.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SharingProgress {
    /// The direction: turning sharing on, or off.
    pub share: bool,
    pub phase: SharingPhase,
    /// The entries processed so far, out of `total`: none before `changing`, all of them once
    /// `resuming`.
    pub done: usize,
    pub total: usize,
    /// The entry being processed: an item of the account's directory, or, turning sharing off,
    /// the agent's id of a conversation being taken back. Present only while `changing`, from
    /// the first entry on: absent while the change waits for short CLI reads.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub item: Option<String>,
}

/// What a change of an account's sharing is doing, in order: waiting, while another account of
/// the same agent changes, then ending the account's idle sessions, changing the entries, and
/// resuming those sessions. `waiting` and `stopping` are left out when there is nothing to wait
/// for or stop, and `resuming` when nothing was stopped.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SharingPhase {
    Waiting,
    Stopping,
    Changing,
    Resuming,
}

/// A change of an account's sharing that did not complete, in the form `account_sharing_failed`
/// gives it.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SharingFailure {
    /// The direction of the change.
    pub share: bool,
    /// Why, as a whole: the cause the entries share (`other` when they differ), or why the
    /// change could not start when there are none.
    pub cause: SharingCause,
    /// Each entry not brought in line, as the error's `items`.
    pub items: Vec<SharingItemFailure>,
    pub detail: String,
}

/// What an item was left as by an operation that could not finish it.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SharingLeft {
    /// As it was before the operation.
    Unchanged,
    /// Renamed to its backup, with nothing linked in its place.
    BackedUp,
    /// Some of its conversation history moved into the default directory, the rest still in the
    /// account's own directory.
    PartlyMoved,
    /// Still a link into the default directory.
    Linked,
    /// Not there at all.
    Absent,
}

/// Why something could not be brought in line, for a client to explain it in plain words; the
/// failure's `detail` keeps the system's own text.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SharingCause {
    /// Not allowed to change a file or directory, or on a read-only volume.
    PermissionDenied,
    /// A file is in use: held by another process, or a database locked by one.
    Busy,
    /// A file or directory is gone.
    NotFound,
    /// The volume or a quota is full, or a file too large for it.
    NoSpace,
    /// Something is in the way or not what it has to be: an entry already there, a link leading
    /// elsewhere, a directory where a file is expected or the other way round.
    Conflict,
    /// The agent's default directory is no longer the one the links lead into, or the one sharing
    /// was started into: turning sharing off, then on again, shares the new one.
    DefaultMoved,
    Other,
}

impl SharingCause {
    /// The one of `causes`, or `other` when they differ or there are none.
    pub fn shared(causes: impl IntoIterator<Item = Self>) -> Self {
        let mut causes = causes.into_iter();
        match causes.next() {
            Some(first) if causes.all(|cause| cause == first) => first,
            _ => Self::Other,
        }
    }

    /// The name the wire uses.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::PermissionDenied => "permission_denied",
            Self::Busy => "busy",
            Self::NotFound => "not_found",
            Self::NoSpace => "no_space",
            Self::Conflict => "conflict",
            Self::DefaultMoved => "default_moved",
            Self::Other => "other",
        }
    }
}

/// An item an operation could not bring in line.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SharingItemFailure {
    /// An entry of the account's directory, or for a conversation the agent's own id of it.
    pub item: String,
    pub left: SharingLeft,
    pub cause: SharingCause,
    pub detail: String,
    /// The Octoboard sessions a conversation belongs to, for a failure about one.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub sessions: Vec<String>,
}

/// A question an agent's sign-in puts to the user. A client words it from its own copy for the
/// provider's `id` and shows it only if it supports that question and answer kind.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LoginQuestion {
    /// Which of the provider's questions this is, in the provider's own vocabulary.
    pub id: String,
    /// The values the question's wording names (a path, say), by name.
    pub params: Params,
    /// The question in English, for the log; not for display.
    pub message: String,
    /// When present, the question takes masked text or one of `options`. The default is a yes/no
    /// question.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub answer_kind: Option<LoginAnswerKind>,
    /// The choices of a `choice` question, in the provider's own vocabulary and in the order to
    /// offer them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub options: Vec<String>,
}

impl LoginQuestion {
    pub fn new(id: &str, message: impl Into<String>, pairs: &[(&str, &str)]) -> Self {
        Self {
            id: id.to_string(),
            params: params(pairs),
            message: message.into(),
            answer_kind: None,
            options: Vec::new(),
        }
    }

    /// A question that takes one of `options`.
    pub fn choice(id: &str, message: impl Into<String>, options: &[&str]) -> Self {
        Self {
            answer_kind: Some(LoginAnswerKind::Choice),
            options: options.iter().map(|option| (*option).to_owned()).collect(),
            ..Self::new(id, message, &[])
        }
    }

    pub fn accepts(&self, answer: &LoginAnswer) -> bool {
        match (&self.answer_kind, answer) {
            (None, LoginAnswer::Yes | LoginAnswer::No)
            | (Some(LoginAnswerKind::SecretText), LoginAnswer::SecretText { .. }) => true,
            (Some(LoginAnswerKind::Choice), LoginAnswer::Choice { choice }) => {
                self.options.contains(choice)
            }
            _ => false,
        }
    }
}

/// The input a login question asks the user for.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LoginAnswerKind {
    SecretText,
    Choice,
}

/// The user's answer to a `LoginQuestion`.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoginAnswer {
    Yes,
    No,
    #[serde(untagged)]
    SecretText {
        secret_text: SecretLoginText,
    },
    /// One of the question's `options`.
    #[serde(untagged)]
    Choice {
        choice: String,
    },
}

/// One transient line of login input. Its debug representation is always redacted.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[cfg_attr(test, ts(type = "string"), schemars(transparent))]
#[derive(Clone, PartialEq, Eq)]
pub struct SecretLoginText(String);

impl std::fmt::Debug for SecretLoginText {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("[redacted]")
    }
}

impl SecretLoginText {
    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }
}

impl<'de> Deserialize<'de> for SecretLoginText {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        if text.trim().is_empty() || text.len() > 1024 || text.chars().any(char::is_control) {
            return Err(serde::de::Error::custom(
                "expected one short line of login input",
            ));
        }
        Ok(Self(text))
    }
}

/// Why a login failed.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LoginFailure {
    pub code: Code,
    pub params: Params,
    pub message: String,
}

impl LoginFailure {
    pub fn new(code: Code, message: impl Into<String>, pairs: &[(&str, &str)]) -> Self {
        Self {
            code,
            params: params(pairs),
            message: message.into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::protocol::{
        AccountInUse, AccountLogin, AccountSharing, AccountTrashOutcome, AccountTrashSharing,
        AgentId, Event, LoginAnswer, LoginQuestion, LoginStatus, LoopbackCallback,
        McpServerAuthOutcome, Request, RequestBody, ResetCreditOutcome, SharingCause,
        SharingFailure, SharingPhase, SharingProgress,
    };

    #[test]
    fn an_account_trash_inspection_travels_in_the_documented_shape() {
        let wire = |outcome| {
            serde_json::to_value(Event::AccountTrashInspected {
                id: Some("request-1".to_owned()),
                outcome,
            })
            .unwrap()
        };
        assert_eq!(
            wire(AccountTrashOutcome::Shared {
                kind: AccountTrashSharing::DefaultAccount,
                name: None,
                agent: Some("Codex".to_owned()),
            }),
            serde_json::json!({
                "type": "account_trash_inspected", "id": "request-1",
                "outcome": {"status": "shared", "kind": "default_account", "agent": "Codex"},
            })
        );
        assert_eq!(
            wire(AccountTrashOutcome::Shared {
                kind: AccountTrashSharing::Project,
                name: Some("Held".to_owned()),
                agent: None,
            })["outcome"],
            serde_json::json!({"status": "shared", "kind": "project", "name": "Held"})
        );
        assert_eq!(
            wire(AccountTrashOutcome::Unlookable {
                cause: Some("other_unlooked".to_owned())
            })["outcome"],
            serde_json::json!({"status": "unlookable", "cause": "other_unlooked"})
        );
        assert_eq!(
            wire(AccountTrashOutcome::Unlookable { cause: None })["outcome"],
            serde_json::json!({"status": "unlookable"})
        );
        for (outcome, status) in [
            (AccountTrashOutcome::Undecided, "undecided"),
            (AccountTrashOutcome::Ok, "ok"),
            (AccountTrashOutcome::Missing, "missing"),
            (AccountTrashOutcome::Protected, "protected"),
        ] {
            assert_eq!(
                wire(outcome)["outcome"],
                serde_json::json!({"status": status})
            );
        }
    }

    #[test]
    fn an_mcp_server_sign_in_is_asked_for_by_agent_account_and_server() {
        for name in [
            "sign_in_account_mcp_server",
            "sign_out_account_mcp_server",
            "cancel_account_mcp_sign_in",
        ] {
            let request: Request = serde_json::from_str(&format!(
                r#"{{"type":"{name}","id":"r","agent":"codex","account":null,"server":"s"}}"#
            ))
            .unwrap();
            assert!(matches!(
                request.body,
                RequestBody::SignInAccountMcpServer { account: None, .. }
                    | RequestBody::SignOutAccountMcpServer { account: None, .. }
                    | RequestBody::CancelAccountMcpSignIn { account: None, .. }
            ));
        }
        assert!(serde_json::from_str::<Request>(
            r#"{"type":"sign_in_account_mcp_server","id":"r","agent":"codex"}"#
        )
        .is_err());
        let event = Event::AccountMcpServerAuthEnded {
            id: Some("r".to_string()),
            outcome: McpServerAuthOutcome::failed("no".to_string()),
        };
        assert_eq!(
            serde_json::to_value(event).unwrap(),
            serde_json::json!({"type": "account_mcp_server_auth_ended", "id": "r",
                "outcome": {"status": "failed", "detail": "no"}})
        );
    }

    #[test]
    fn an_account_login_is_asked_for_by_agent_and_account_and_travels_in_the_documented_shape() {
        let request: Request =
            serde_json::from_str(r#"{"type":"start_account_login","id":"r","agent":"grok"}"#)
                .unwrap();
        assert!(matches!(
            request.body,
            RequestBody::StartAccountLogin {
                agent: AgentId::GROK,
                account: None,
                confirm_browser_open: false,
            }
        ));
        let request: Request = serde_json::from_str(
            r#"{"type":"cancel_account_login","id":"r","agent":"codex","account":"a"}"#,
        )
        .unwrap();
        assert!(matches!(
            request.body,
            RequestBody::CancelAccountLogin {
                agent: AgentId::CODEX,
                account: Some(_)
            }
        ));
        let request: Request = serde_json::from_str(
            r#"{"type":"answer_account_login_question","id":"r","agent":"codex","question":"q","answer":"no"}"#,
        )
        .unwrap();
        assert!(matches!(
            request.body,
            RequestBody::AnswerAccountLoginQuestion {
                agent: AgentId::CODEX,
                account: None,
                answer: LoginAnswer::No,
                ..
            }
        ));
        let request: Request = serde_json::from_str(
            r#"{"type":"submit_account_login_callback","id":"r","agent":"codex","address":"http://localhost:1455/auth/callback?code=c"}"#,
        )
        .unwrap();
        let RequestBody::SubmitAccountLoginCallback {
            agent,
            account,
            address,
        } = request.body
        else {
            panic!("expected a pasted login callback");
        };
        assert_eq!((agent, account), (AgentId::CODEX, None));
        assert_eq!(address, "http://localhost:1455/auth/callback?code=c");
        let request: Request = serde_json::from_str(
            r#"{"type":"submit_connector_sign_in_callback","id":"r","extension":"docs","server":"s","address":"http://localhost:1/callback"}"#,
        )
        .unwrap();
        assert!(matches!(
            request.body,
            RequestBody::SubmitConnectorSignInCallback {
                ref extension,
                server: Some(ref server),
                ref address,
            } if extension == "docs" && server == "s" && address == "http://localhost:1/callback"
        ));
        assert!(serde_json::from_str::<Request>(
            r#"{"type":"submit_connector_sign_in_callback","id":"r","extension":"docs"}"#
        )
        .is_err());
        assert!(
            serde_json::from_str::<Request>(r#"{"type":"use_reset_credit","id":"r"}"#).is_err()
        );
        let request: Request =
            serde_json::from_str(r#"{"type":"use_reset_credit","id":"r","agent":"codex"}"#)
                .unwrap();
        assert!(matches!(
            request.body,
            RequestBody::UseResetCredit {
                agent: AgentId::CODEX,
                account: None
            }
        ));
        let request: Request = serde_json::from_str(
            r#"{"type":"use_reset_credit","id":"r","agent":"codex","account":"a"}"#,
        )
        .unwrap();
        assert!(matches!(
            request.body,
            RequestBody::UseResetCredit {
                agent: AgentId::CODEX,
                account: Some(_)
            }
        ));
        let event = serde_json::to_value(Event::ResetCreditUsed {
            id: Some("r".to_string()),
            outcome: ResetCreditOutcome::NothingToReset,
        })
        .unwrap();
        assert_eq!(
            event,
            serde_json::json!({"type": "reset_credit_used", "id": "r",
                "outcome": "nothing_to_reset"})
        );
        let event = serde_json::to_value(Event::AccountLoginUpdated {
            login: AccountLogin {
                agent: AgentId::GROK,
                account: None,
                status: LoginStatus::Waiting,
                authorization_url: Some("https://accounts.x.ai/oauth2/device".to_string()),
                device_code: Some("ABCD-1234".to_string()),
                opened_by_agent: true,
                question: None,
                failure: None,
                callback: None,
            },
        })
        .unwrap();
        assert_eq!(
            event,
            serde_json::json!({
                "type": "account_login_updated",
                "login": {
                    "agent": "grok", "account": null, "status": "waiting",
                    "authorization_url": "https://accounts.x.ai/oauth2/device",
                    "device_code": "ABCD-1234", "opened_by_agent": true, "failure": null,
                },
            })
        );
        let asking = serde_json::to_value(AccountLogin {
            agent: AgentId::GROK,
            account: Some("a".to_string()),
            status: LoginStatus::Waiting,
            authorization_url: None,
            device_code: None,
            opened_by_agent: false,
            question: Some(LoginQuestion::new(
                "keep_token",
                "Keep the token at /tmp/t?",
                &[("path", "/tmp/t")],
            )),
            failure: None,
            callback: None,
        })
        .unwrap();
        assert_eq!(
            asking["question"],
            serde_json::json!({"id": "keep_token", "params": {"path": "/tmp/t"},
                "message": "Keep the token at /tmp/t?"})
        );
    }

    /// A login that waits on a loopback redirect carries its callback taken apart; one that does
    /// not leaves the field out (above).
    #[test]
    fn a_logins_loopback_callback_travels_taken_apart() {
        let login = serde_json::to_value(AccountLogin {
            agent: AgentId::CODEX,
            account: None,
            status: LoginStatus::Waiting,
            authorization_url: Some("https://auth.openai.com/oauth/authorize".to_string()),
            device_code: None,
            opened_by_agent: false,
            question: None,
            failure: None,
            callback: Some(LoopbackCallback::http("127.0.0.1", 1455, "/auth/callback")),
        })
        .unwrap();
        assert_eq!(
            login["callback"],
            serde_json::json!({"scheme": "http", "host": "127.0.0.1", "port": 1455,
                "path": "/auth/callback"})
        );
    }

    /// Only an `http` address on a loopback host is a callback; its port defaults to 80 and its
    /// path to `/`, and a query or a fragment is not part of the path.
    #[test]
    fn a_redirect_uri_is_a_callback_only_on_a_loopback_host() {
        for (uri, host, port, path) in [
            (
                "http://localhost:53692/callback",
                "localhost",
                53692,
                "/callback",
            ),
            (
                "http://127.0.0.1:1455/auth/callback",
                "127.0.0.1",
                1455,
                "/auth/callback",
            ),
            ("HTTP://LocalHost:8080/cb?x=1#f", "localhost", 8080, "/cb"),
            ("http://[::1]:3000", "[::1]", 3000, "/"),
            ("http://[::1]/cb", "[::1]", 80, "/cb"),
            ("http://127.0.0.1/", "127.0.0.1", 80, "/"),
        ] {
            assert_eq!(
                LoopbackCallback::from_redirect_uri(uri),
                Some(LoopbackCallback::http(host, port, path)),
                "{uri}"
            );
        }
        for not_one in [
            "https://localhost:53692/callback",
            "https://platform.claude.com/oauth/code/callback",
            "http://example.com:80/callback",
            "http://127.0.0.2:80/callback",
            "http://localhost.example.com:80/callback",
            "http://user@localhost:80/callback",
            "http://localhost:0/callback",
            "http://localhost:99999/callback",
            "http://localhost:x/callback",
            "http://localhost:80/call back",
            "localhost:80/callback",
            "",
        ] {
            assert_eq!(
                LoopbackCallback::from_redirect_uri(not_one),
                None,
                "{not_one}"
            );
        }
        assert_eq!(
            LoopbackCallback::http("localhost", 53692, "/callback").redirect_uri(),
            "http://localhost:53692/callback"
        );
    }

    #[test]
    fn an_accounts_sharing_state_leaves_out_what_it_does_not_have() {
        let free = serde_json::to_value(Event::AccountSharing(AccountSharing {
            account: "a1".to_string(),
            in_use: None,
            idle_sessions: 0,
            progress: None,
            failure: None,
        }))
        .unwrap();
        assert_eq!(
            free,
            serde_json::json!({"type": "account_sharing", "account": "a1"})
        );
        let changing = serde_json::to_value(Event::AccountSharing(AccountSharing {
            account: "a1".to_string(),
            in_use: Some(AccountInUse {
                sessions: 2,
                signing_in: false,
            }),
            idle_sessions: 1,
            progress: Some(SharingProgress {
                share: true,
                phase: SharingPhase::Changing,
                done: 3,
                total: 31,
                item: Some("skills".to_string()),
            }),
            failure: Some(SharingFailure {
                share: false,
                cause: SharingCause::PermissionDenied,
                items: Vec::new(),
                detail: "denied".to_string(),
            }),
        }))
        .unwrap();
        assert_eq!(
            changing,
            serde_json::json!({
                "type": "account_sharing", "account": "a1",
                "in_use": {"sessions": 2, "signing_in": false},
                "idle_sessions": 1,
                "progress": {
                    "share": true, "phase": "changing", "done": 3, "total": 31, "item": "skills",
                },
                "failure": {
                    "share": false, "cause": "permission_denied", "items": [], "detail": "denied",
                },
            })
        );
    }

    #[test]
    fn a_choice_question_travels_with_its_options_and_others_leave_them_out() {
        let choice = serde_json::to_value(LoginQuestion::choice(
            "sign_in_route",
            "Choose.",
            &["chatgpt", "github-copilot"],
        ))
        .unwrap();
        assert_eq!(
            choice,
            serde_json::json!({
                "id": "sign_in_route", "params": {}, "message": "Choose.",
                "answer_kind": "choice", "options": ["chatgpt", "github-copilot"],
            })
        );
        let yes_no = serde_json::to_value(LoginQuestion::new("keep", "Keep?", &[])).unwrap();
        assert!(yes_no.get("options").is_none());
        assert!(yes_no.get("answer_kind").is_none());
    }

    #[test]
    fn a_choice_answer_travels_as_the_chosen_option() {
        let request: Request = serde_json::from_str(
            r#"{"type":"answer_account_login_question","id":"r","agent":"opencode","question":"sign_in_route","answer":{"choice":"chatgpt"}}"#,
        )
        .unwrap();
        let RequestBody::AnswerAccountLoginQuestion { answer, .. } = request.body else {
            panic!("an answer to a login question");
        };
        assert_eq!(
            answer,
            LoginAnswer::Choice {
                choice: "chatgpt".to_owned()
            }
        );
        // The answers that were there before still read as they did.
        assert_eq!(
            serde_json::from_str::<LoginAnswer>(r#""yes""#).unwrap(),
            LoginAnswer::Yes
        );
        assert!(matches!(
            serde_json::from_str::<LoginAnswer>(r#"{"secret_text":"s"}"#).unwrap(),
            LoginAnswer::SecretText { .. }
        ));
        assert!(serde_json::from_str::<LoginAnswer>(r#"{"other":"s"}"#).is_err());
    }

    /// A question takes only the kind of answer it asks for, and a choice only one of its options.
    #[test]
    fn a_question_accepts_only_its_own_kind_of_answer() {
        let choice = |text: &str| LoginAnswer::Choice {
            choice: text.to_owned(),
        };
        let secret: LoginAnswer = serde_json::from_str(r#"{"secret_text":"s"}"#).unwrap();

        let picking = LoginQuestion::choice("route", "Choose.", &["a", "b"]);
        assert!(picking.accepts(&choice("a")));
        assert!(picking.accepts(&choice("b")));
        assert!(!picking.accepts(&choice("c")));
        assert!(!picking.accepts(&choice("")));
        assert!(!picking.accepts(&choice("A")));
        assert!(!picking.accepts(&LoginAnswer::Yes));
        assert!(!picking.accepts(&LoginAnswer::No));
        assert!(!picking.accepts(&secret));

        let yes_no = LoginQuestion::new("keep", "Keep?", &[]);
        assert!(yes_no.accepts(&LoginAnswer::Yes));
        assert!(yes_no.accepts(&LoginAnswer::No));
        assert!(!yes_no.accepts(&choice("a")));
        assert!(!yes_no.accepts(&secret));

        let mut masked = LoginQuestion::new("key", "Key?", &[]);
        masked.answer_kind = Some(crate::protocol::LoginAnswerKind::SecretText);
        assert!(masked.accepts(&secret));
        assert!(!masked.accepts(&choice("a")));
        assert!(!masked.accepts(&LoginAnswer::Yes));
    }
}
