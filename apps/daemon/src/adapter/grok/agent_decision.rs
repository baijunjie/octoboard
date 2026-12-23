//! What becomes of each agent of Claude Code's format a launch found: whether Grok Build starts it from
//! its own file, or it is written for Grok under another name, or left out.

use std::collections::HashMap;

use super::agent_places::Names;
use crate::adapter::{AgentDefinition, Hindrance};
use crate::protocol::{ItemSource, SkipReason, SkippedItem};

/// The agents Grok has built in, which win over a file's of their name.
const BUILT_IN: [&str; 3] = ["general-purpose", "explore", "plan"];

/// Where Grok finds an agent's file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Seat {
    /// Nowhere, or not for sure.
    Nowhere,
    /// In the directory of agents `at` ([`Names`]), by the file name `stem`.
    Dir { at: usize, stem: String },
    /// In a plugin it loads, by this name, the plugin's before it.
    Plugin(String),
}

/// An agent with what is known of its file.
pub(super) struct Candidate<'a> {
    pub agent: &'a AgentDefinition,
    pub seat: Seat,
    /// Grok can start an agent of what the file says.
    pub starts: bool,
}

#[derive(Default)]
pub(super) struct Decided<'a> {
    /// Those Grok starts from their own files.
    pub laid_over: Vec<&'a AgentDefinition>,
    /// Those to write for it.
    pub to_write: Vec<&'a AgentDefinition>,
    /// The names of those of `to_write` that Grok lists in vain.
    pub hidden: Vec<&'a str>,
    pub skipped: Vec<SkippedItem>,
}

/// Decides on `candidates`, of which the first of a name counts. `names` says what Grok's directories of
/// agents hold, `is_turned_off` whether the user has turned an agent off. While the roles are not known
/// (`roles_unknown`) nothing is laid over an agent, since that could take the place of one.
pub(super) fn decide<'a>(
    candidates: &'a [Candidate<'a>],
    names: &Names,
    roles_unknown: bool,
    is_turned_off: impl Fn(&str) -> bool,
) -> Decided<'a> {
    let mut decided = Decided::default();
    // Where the first of each name comes from, `None` for one the user has turned off.
    let mut seen: HashMap<&str, Option<ItemSource>> = HashMap::new();
    for candidate in candidates {
        let agent = candidate.agent;
        let name = agent.name.as_str();
        if let Some(why) = agent.not_read {
            // Grok follows a link out of the project where Octoboard does not.
            if !(why == Hindrance::OutsideProject && candidate.seat != Seat::Nowhere) {
                decided.skipped.push(agent.skipped(why.into()));
            }
            continue;
        }
        if let Some(first) = seen.get(name) {
            let repeated = agent.skipped(SkipReason::NameRepeated);
            decided.skipped.push(repeated.beside(first.clone()));
            continue;
        }
        let is_off = is_turned_off(name);
        seen.insert(name, (!is_off).then(|| agent.told_source()));
        if is_off {
            tracing::debug!(agent = %name, "the user's Grok configuration turns this agent off");
            continue;
        }
        let is_built_in = BUILT_IN.contains(&name);
        // Whether Grok has the name from this file, and whether from no other.
        let (is_its, is_only_its) = match &candidate.seat {
            Seat::Nowhere => (false, false),
            Seat::Plugin(listed) => (listed == name, true),
            Seat::Dir { at, stem } => (
                !is_built_in && stem == name && names.first(name) == Some(*at),
                !is_built_in && names.has_no_other(name, *at, stem),
            ),
        };
        if is_its && candidate.starts && !roles_unknown {
            decided.laid_over.push(agent);
            continue;
        }
        decided.to_write.push(agent);
        if is_only_its {
            decided.hidden.push(name);
        }
    }
    decided
}

#[cfg(test)]
mod tests;
