//! What a launch was to give its session and left out (`StandingNotice::skipped`), each with a
//! neutral reason a client words in its own language.

use serde::{Deserialize, Serialize};

/// The kind of a thing a launch gives its session. More may be added within a generation: a client
/// names an item of a kind it does not know by its name alone.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkippedItemKind {
    Skill,
    /// An agent the session's own could have started.
    Agent,
    /// A command the user could have run in the session.
    Command,
}

/// Why a launch left an item out. More may be added within a generation: a client says of an item
/// with a reason it does not know that it was left out, and no more.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkipReason {
    /// The agent has one of that name, built in or from the user's own configuration, or the project
    /// states one, whether or not the agent trusts the project yet.
    NameTaken,
    /// Another item the launch gives has the name, and comes first.
    NameRepeated,
    /// The agent's own configuration turns the name off.
    TurnedOff,
    /// The agent did not take it; `detail` says why where the agent told.
    NotAccepted,
    /// It holds shell commands to be run as it loads, which the agent does not do.
    RunsCommands,
    /// It sets hooks of its own, which the agent does not run.
    OwnHooks,
    /// It is the project's, and a link or a path leads out of the project to it.
    OutsideProject,
    /// The agent cannot use the name it has.
    NameUnusable,
    /// Its file is too large, is no text or cannot be read.
    Unreadable,
    /// What the agent was to read of it could not be written; `detail` is the system's word on it.
    NotPrepared,
    /// It holds another skill, `other`, of a name that is in use, which the agent would load with it.
    HoldsNameTaken,
    /// The command line the agent is started with has no room left for it.
    NoRoom,
    /// The agent had not said that it has it by the time the session started; it may have it later.
    NotConfirmed,
}

/// One item a launch left out.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkippedItem {
    pub kind: SkippedItemKind,
    pub name: String,
    pub reason: SkipReason,
    /// The agent's or the system's own words on it, in its language, absent where it gave none. Never
    /// the daemon's, whose reasons a client words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub detail: Option<String>,
    /// The name of the other item the reason is about (`holds_name_taken`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub other: Option<String>,
}

impl SkippedItem {
    /// One with no more to say than its reason.
    pub fn new(kind: SkippedItemKind, name: impl Into<String>, reason: SkipReason) -> Self {
        Self {
            kind,
            name: name.into(),
            reason,
            detail: None,
            other: None,
        }
    }

    /// This one with the agent's or the system's words on it.
    pub fn saying(self, detail: Option<String>) -> Self {
        Self { detail, ..self }
    }
}

/// The words of the system on the failure `err`; `None` for one the daemon found itself, such as a
/// file over its limit.
pub fn system_words(err: &std::io::Error) -> Option<String> {
    err.raw_os_error()
        .map(|code| std::io::Error::from_raw_os_error(code).to_string())
}
