//! The skills a session's agent offers, as `list_session_skills` reports them. See "Session
//! skills" in `apps/daemon/PROTOCOL.md`.

use serde::{Deserialize, Serialize};

/// A skill, or a command that acts as one, that a session's agent offers the user to invoke.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionSkill {
    /// What the user types after the agent's skill prefix (`Capabilities::skill_mention`) to
    /// invoke it: `review`, `plugin:skill`, or `dir:command` for a nested command.
    pub name: String,
    /// What the skill says it is for; absent when its file gives none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
}
