//! The agents a launch gives Codex as roles of its own: those of the Claude Code configuration it
//! reads (its `claude_compatibility` setting), then those of the extension library's plugins, each
//! written as a role file in the session's scratch directory and named to Codex by one override of
//! the `agents` table. Both the private server and the terminal are started with it.
//!
//! What this rests on was measured on 0.175.0 (`docs/agent-cli-reference.md`, "Agent roles"): a role
//! given this way silently replaces one of Codex's own of its name, so the names Codex already has
//! are read first and an agent of such a name is left out; the table's keys may hold any character
//! only within one inline table, a dotted key being split at its dots; and starting a role is refused
//! where its model does not take the effort in effect, the starter's where the role states none.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;

use super::compatibility::trusted_dirs;
use super::config::ConfigFile;
use super::role_models::Models;
use super::role_sources::{layers, walk_budget, Layer, Reading, AGENTS, SETTINGS};
use super::toml_string;
use crate::adapter::{fits_beside, snapshot_home, AgentDefinition, LaunchSpec, Upheld};
use crate::extensions::outcome::{GivenExtensions, UnmatchedModel};
use crate::protocol::{AgentId, ItemSource, SkipReason};
use crate::session_tools::role::spawned_agent_description;

/// The directory of the role files in the session's scratch directory.
const ROLES_DIR: &str = "octoboard-agents";

/// What the command line keeps free beside the agents, in the host's units: for the program's path, the
/// working directory (`--cd`), the private server's endpoint and token, and the trust of the hooks
/// a resume states (about 170 for each hook).
const ROOM: usize = 3 * 1024;

/// The roles Codex has without any configuration.
const BUILT_IN: [&str; 3] = ["default", "explorer", "worker"];

/// What a launch gives Codex of the agents found for it.
pub(super) struct Roles {
    /// The value of the `-c` override naming the role files; `None` where no agent is given.
    pub override_arg: Option<String>,
    /// The place, among the agents found, of the first one given.
    pub first_given: Option<usize>,
    pub outcome: GivenExtensions,
}

/// Writes the role files of `agents`, those that win a name first, for the launch of `spec`, whose
/// Codex home is `home` with the configuration `config`. `args` are the launch's arguments so far,
/// beside which the override has to fit the host's command line. `source_rules` is what of the
/// configuration they come from binds every agent started, whichever it is.
pub(super) fn give(
    spec: &LaunchSpec<'_>,
    home: &Path,
    config: &ConfigFile,
    project: &Path,
    args: &[String],
    agents: Vec<AgentDefinition>,
    source_rules: Option<&str>,
) -> anyhow::Result<Roles> {
    let mut roles = Roles {
        override_arg: None,
        first_given: None,
        outcome: GivenExtensions::default(),
    };
    if agents.is_empty() {
        return Ok(roles);
    }
    let trusted = match config {
        ConfigFile::Parsed(config) => trusted_dirs(config, project),
        ConfigFile::Absent | ConfigFile::Unreadable => Vec::new(),
    };
    let layers = layers(home, config, project, &trusted, Reading::Names);
    let own = own_role_names(&layers, &snapshot_home(spec.shell_env));
    let models = Models::of(spec, home, &layers);
    let dir = spec.scratch.join(ROLES_DIR);
    // An earlier plan of this launch may have written others.
    match std::fs::remove_dir_all(&dir) {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => return Err(err.into()),
        _ => std::fs::create_dir_all(&dir)?,
    }
    // The agents given, by name, with where each comes from.
    let mut names: HashMap<String, ItemSource> = HashMap::new();
    let mut entries: Vec<String> = Vec::new();
    // The launch's command line as it is with the agents so far, the override last.
    let mut line = args.to_vec();
    line.extend(["-c".to_string(), String::new()]);
    let mut full = false;
    for (place, mut agent) in agents.into_iter().enumerate() {
        // Codex takes a role's name without the white space around it.
        agent.name = agent.name.trim().to_string();
        let skipped = if let Some(hindrance) = agent.not_read {
            Some(hindrance.into())
        } else if own.contains(&agent.name) {
            Some(SkipReason::NameTaken)
        } else if SETTINGS.contains(&agent.name.as_str()) {
            Some(SkipReason::NameUnusable)
        } else if names.contains_key(&agent.name) {
            Some(SkipReason::NameRepeated)
        } else if full {
            Some(SkipReason::NoRoom)
        } else {
            None
        };
        if let Some(reason) = skipped {
            let kept = names.get(&agent.name).cloned();
            let item = agent.skipped(reason).beside(kept);
            roles.outcome.skipped.push(item);
            continue;
        }
        let file = dir.join(format!("{}.toml", entries.len()));
        entries.push(format!(
            "{}={{config_file={}}}",
            toml_string(&agent.name),
            toml_string(&file.to_string_lossy())
        ));
        let with_it = format!("{AGENTS}={{{}}}", entries.join(","));
        let without_it = line.pop();
        line.push(with_it);
        if !fits_beside(&line, ROOM) {
            entries.pop();
            line.pop();
            line.extend(without_it);
            full = true;
            roles
                .outcome
                .skipped
                .push(agent.skipped(SkipReason::NoRoom));
            continue;
        }
        names.insert(agent.name.clone(), agent.told_source());
        roles.first_given.get_or_insert(place);
        let chosen = models.choose(&agent, spec.settings);
        if let Some(model) = chosen.unmatched {
            roles.outcome.on_starters_model.push(UnmatchedModel {
                agent: agent.name.clone(),
                model,
            });
        }
        let mut role = toml::Table::new();
        let mut set = |key: &str, value: String| {
            role.insert(key.to_string(), toml::Value::String(value));
        };
        set("name", agent.name.clone());
        set("description", agent.description.clone());
        set(
            "developer_instructions",
            instructions(spec, &agent, source_rules),
        );
        if let Some(model) = chosen.model {
            set("model", model);
        }
        if let Some(effort) = chosen.effort {
            set("model_reasoning_effort", effort);
        }
        std::fs::write(&file, role.to_string())?;
    }
    roles.override_arg = line.pop().filter(|_| !entries.is_empty());
    Ok(roles)
}

/// A role's whole instructions: the agent's own, what its definition limits it to, and what binds
/// every agent of this session.
fn instructions(
    spec: &LaunchSpec<'_>,
    agent: &AgentDefinition,
    source_rules: Option<&str>,
) -> String {
    let limits = agent.limits(AgentId::CODEX, Upheld::default());
    let session = spawned_agent_description(spec.kind, AgentId::CODEX);
    [
        Some(agent.instructions.as_str()),
        limits.as_deref(),
        Some(session.as_str()),
        source_rules,
    ]
    .into_iter()
    .flatten()
    .filter(|part| !part.is_empty())
    .collect::<Vec<_>>()
    .join("\n\n")
}

/// The names of the roles Codex has by itself: built in, or from the `[agents.<name>]` tables and the
/// role files of `layers`.
fn own_role_names(layers: &[Layer], user_home: &Path) -> BTreeSet<String> {
    let mut names: BTreeSet<String> = BUILT_IN.iter().map(|name| name.to_string()).collect();
    let mut budget = walk_budget();
    for layer in layers {
        names.extend(layer.names(user_home, &mut budget));
    }
    if budget.spent() {
        tracing::warn!("looking for Codex's own agent roles stopped at its limit");
    }
    names
}

#[cfg(test)]
mod tests;
