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

/// Whose configuration an item comes from. More may be added within a generation: a client says
/// nothing of a place it does not know.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemPlace {
    /// Octoboard's extension library.
    Library,
    /// The user's own configuration of an agent, the plugins enabled there included.
    User,
    /// The project's configuration of an agent.
    Project,
}

/// Where an item a launch had for its session comes from.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ItemSource {
    pub place: ItemPlace,
    /// The name of the agent whose configuration it is; absent for the library.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub agent: Option<String>,
    /// The plugin that holds it, where one does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub plugin: Option<String>,
}

impl ItemSource {
    /// The extension library, and the plugin of it that holds the item, where one does.
    pub fn library(plugin: Option<String>) -> Self {
        Self {
            place: ItemPlace::Library,
            agent: None,
            plugin,
        }
    }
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
    /// Where it comes from, absent where that is not known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub source: Option<ItemSource>,
    /// Where the item that has the name in the session comes from (`name_repeated`), absent where that
    /// is not known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub kept: Option<ItemSource>,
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
            source: None,
            kept: None,
        }
    }

    /// This one, which comes from `source`.
    pub fn of(self, source: ItemSource) -> Self {
        Self {
            source: Some(source),
            ..self
        }
    }

    /// This one, whose name the item from `kept` has in the session: said only of one left out for
    /// that (`name_repeated`).
    pub fn beside(self, kept: Option<ItemSource>) -> Self {
        let kept = kept.filter(|_| self.reason == SkipReason::NameRepeated);
        Self { kept, ..self }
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Only one left out for its name is told of beside the one in use.
    #[test]
    fn where_the_one_in_use_comes_from_is_said_only_of_a_repeated_name() {
        let kept = ItemSource::library(None);
        for (reason, said) in [
            (SkipReason::NameRepeated, Some(kept.clone())),
            (SkipReason::NameTaken, None),
            (SkipReason::NoRoom, None),
        ] {
            let item =
                SkippedItem::new(SkippedItemKind::Skill, "lint", reason).beside(Some(kept.clone()));
            assert_eq!(item.kept, said, "{reason:?}");
        }
    }

    /// An item says where it comes from, and where the one in use does, only as far as that is
    /// known: nothing absent is written.
    #[test]
    fn what_is_not_known_of_where_an_item_comes_from_is_left_out_of_the_json() {
        let item = SkippedItem::new(SkippedItemKind::Skill, "lint", SkipReason::NameRepeated);
        assert_eq!(
            serde_json::to_value(&item).unwrap(),
            json!({"kind": "skill", "name": "lint", "reason": "name_repeated"})
        );
        let users_plugin = ItemSource {
            place: ItemPlace::User,
            agent: Some("Codex".to_string()),
            plugin: Some("kit".to_string()),
        };
        let item = item
            .of(ItemSource::library(None))
            .beside(Some(users_plugin));
        assert_eq!(
            serde_json::to_value(&item).unwrap(),
            json!({
                "kind": "skill",
                "name": "lint",
                "reason": "name_repeated",
                "source": {"place": "library"},
                "kept": {"place": "user", "agent": "Codex", "plugin": "kit"},
            })
        );
    }
}
