//! Claude Code as a consumer of a compatibility source (Codex's, through the switch
//! `codex_compatibility`): the source's MCP servers merged into the launch's `--mcp-config`, and
//! its skills, custom prompts and agents offered as a plugin directory of the session's scratch
//! space.
//! The source's instructions are appended to the role text by `plan`.
//!
//! A server given with `--mcp-config` replaces a project's `.mcp.json` server of the same name
//! (Claude Code 2.1.319), so a name Claude Code defines itself is never taken from the source, and
//! with Claude Code's own definitions unknown (an unreadable file) no server is taken at all.
//! `${VAR}` and `${VAR:-default}` are expanded in the `args`, `env` values and `headers` of that
//! flag; that is how the source says "this variable of your environment" (see
//! `CompatibilitySource::mcp_servers`). A reference to a variable the launch's environment lacks is
//! settled as the source's agent would have: an `env` entry or header that is only that reference
//! is dropped, and a server whose other value refers to one is left out
//! (`compatibility_offer::translate`).
//!
//! Values that may be secrets stay off Claude Code's argv, which anyone on the machine can list: a
//! literal `env` or header value goes into the Claude Code process's environment under
//! `OCTOBOARD_CODEX_MCP_<n>_<m>`, `<n>` the server's position among the source's servers and `<m>`
//! the entry's within its `env` or `headers`, and the JSON refers to it. A value that already
//! refers to a variable stays as it is. `command`, `args` and `url` are on argv, which is
//! accepted: they are the server's own argv when it is started.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use super::compatibility::defined_server_names;
use super::compatibility_agents::NAME_LIMIT;
use super::models::CLAUDE_EFFORTS;
use crate::adapter::compatibility_offer::{is_name, offer_entries, translate};
use crate::adapter::skills::front_matter_string;
use crate::adapter::{
    AgentDefinition, CompatibilitySource, LaunchSpec, ModelTier, RequestedModel, Upheld,
};
use crate::extensions::outcome::{GivenExtensions, UnmatchedModel};
use crate::protocol::{system_words, AgentId, ItemSource, SkipReason};
use crate::providers::{claude, AGENT_MODEL_PARENT};
use crate::session_tools::role::spawned_agent_description;

/// Prefix of the variables set on the Claude Code process to carry literal `env` and header values.
const VALUE_ENV_PREFIX: &str = "OCTOBOARD_CODEX_MCP_";

/// The name of the plugin the source's skills, prompts and agents are offered as, so that they are
/// invoked as `codex-compat:<name>`; Claude Code takes it from the directory's name. Not `codex`, the name
/// of the plugin OpenAI ships for Claude Code.
pub(super) const PLUGIN_DIR: &str = "codex-compat";

/// What a Claude Code launch adds for the source's servers.
#[derive(Debug, Default, PartialEq)]
pub(super) struct Servers {
    /// The servers to add to the `mcpServers` of `--mcp-config`, by name.
    pub servers: Map<String, Value>,
    /// Variables to set on the Claude Code process.
    pub env: Vec<(String, String)>,
}

/// The source's servers for this launch, less those that cannot be given (see the module's text).
pub(super) fn servers(
    source: &dyn CompatibilitySource,
    spec: &LaunchSpec<'_>,
    pinned: Option<&Path>,
) -> Servers {
    let mut out = Servers::default();
    let Some(own) = defined_server_names(spec.shell_env, pinned, spec.cwd) else {
        return out;
    };
    let from = source.mcp_servers(spec.shell_env, spec.cwd);
    for (index, (name, raw)) in from.into_iter().enumerate() {
        if name == crate::session_tools::catalogue::SERVER_KEY
            || own.contains(&name)
            || !is_name(&name)
        {
            continue;
        }
        let mut env = Vec::new();
        match translate(
            &raw,
            VALUE_ENV_PREFIX,
            index,
            Some(spec.shell_env),
            &mut env,
        ) {
            Some(server) => {
                out.servers.insert(name, server);
                out.env.extend(env);
            }
            None => {
                tracing::warn!(server = %name, "skipping a compatibility source's MCP server for Claude Code");
            }
        }
    }
    out
}

/// What the plugin directory of a launch gives.
#[derive(Default)]
pub(super) struct Plugin {
    /// `None` while there is nothing to offer.
    pub dir: Option<PathBuf>,
    /// The source has agents, given or left out.
    pub agents_given: bool,
    pub outcome: GivenExtensions,
}

/// Builds the plugin directory of the skills, prompts and agents of `source`, in the session's
/// scratch space, afresh: `skills/<name>` a link to each skill directory, `commands/<name>.md` a link
/// to each prompt file, or a copy of it where the host makes no file links, and `agents/<n>.md`
/// written for each agent. An entry that cannot be made is left out.
pub(super) fn plugin(source: &dyn CompatibilitySource, spec: &LaunchSpec<'_>) -> Plugin {
    let skills: Vec<PathBuf> = source
        .skill_dirs(spec.shell_env, spec.cwd)
        .into_iter()
        .map(|skill| skill.dir)
        .collect();
    let commands = source.command_files(spec.shell_env);
    let agents = source.extensions(spec.shell_env, spec.cwd).agents;
    let dir = spec.scratch.join(PLUGIN_DIR);
    if let Err(err) = crate::hostfs::remove_any(&dir) {
        tracing::warn!(path = %dir.display(), %err, "could not clear the compatibility plugin directory");
        return Plugin::default();
    }
    let file_links = crate::platform::fs::file_links_available();
    let made = offer_entries("Claude Code", &dir.join("skills"), skills, true, file_links)
        + offer_entries(
            "Claude Code",
            &dir.join("commands"),
            commands,
            false,
            file_links,
        );
    let (written, outcome) = give_agents(&dir.join("agents"), agents, spec);
    Plugin {
        dir: (made + written > 0).then_some(dir),
        agents_given: written > 0,
        outcome,
    }
}

/// Writes a file to `dir` for each of `agents` Claude Code can take; how many were written, and what
/// came of the rest.
fn give_agents(
    dir: &Path,
    agents: Vec<AgentDefinition>,
    spec: &LaunchSpec<'_>,
) -> (usize, GivenExtensions) {
    let mut outcome = GivenExtensions::default();
    // The agents given, by name, with where each comes from.
    let mut names: HashMap<String, ItemSource> = HashMap::new();
    let mut written = 0;
    for agent in agents {
        let skipped = if let Some(hindrance) = agent.not_read {
            Some(hindrance.into())
        } else if agent.name.chars().count() > NAME_LIMIT {
            // Claude Code would call it by its file.
            Some(SkipReason::NameUnusable)
        } else if names.contains_key(&agent.name) {
            Some(SkipReason::NameRepeated)
        } else {
            None
        };
        if let Some(reason) = skipped {
            let kept = names.get(&agent.name).cloned();
            outcome.skipped.push(agent.skipped(reason).beside(kept));
            continue;
        }
        let file = dir.join(format!("{written}.md"));
        let text = agent_file(&agent, spec);
        if let Err(err) = std::fs::create_dir_all(dir).and_then(|()| std::fs::write(&file, text)) {
            tracing::warn!(path = %file.display(), %err, "could not write an agent for Claude Code");
            let item = agent.skipped(SkipReason::NotPrepared);
            outcome.skipped.push(item.saying(system_words(&err)));
            continue;
        }
        names.insert(agent.name.clone(), agent.told_source());
        written += 1;
        if let RequestedModel::Unknown(model) = agent.model {
            outcome.on_starters_model.push(UnmatchedModel {
                agent: agent.name,
                model,
            });
        }
    }
    (written, outcome)
}

/// An agent in Claude Code's format.
fn agent_file(agent: &AgentDefinition, spec: &LaunchSpec<'_>) -> String {
    let mut text = String::from("---\n");
    let mut set = |key: &str, value: &str| {
        text.push_str(&format!("{key}: {}\n", front_matter_string(value)));
    };
    set("name", &agent.name);
    set("description", &agent.description);
    // Without a model it runs on that of whoever starts it. The choices are Claude Code's own aliases,
    // each for the newest model of its tier.
    let model = match &agent.model {
        RequestedModel::Tier { tier, .. } => spec.settings.choice(model_setting(*tier)),
        RequestedModel::Inherited | RequestedModel::Unknown(_) => None,
    };
    if let Some(model) = model.filter(|model| *model != AGENT_MODEL_PARENT) {
        set("model", model);
    }
    if let Some(effort) = agent
        .effort
        .as_deref()
        .filter(|effort| CLAUDE_EFFORTS.contains(effort))
    {
        set("effort", effort);
    }
    text.push_str("---\n\n");
    let limits = agent.limits(AgentId::CLAUDE, Upheld::default());
    let session = spawned_agent_description(spec.kind, AgentId::CLAUDE);
    let parts: Vec<&str> = [
        Some(agent.instructions.as_str()),
        limits.as_deref(),
        Some(session.as_str()),
    ]
    .into_iter()
    .flatten()
    .filter(|part| !part.is_empty())
    .collect();
    text.push_str(&parts.join("\n\n"));
    text.push('\n');
    text
}

/// The setting saying what an agent of the source's `tier` runs on.
fn model_setting(tier: ModelTier) -> &'static str {
    match tier {
        ModelTier::Light => claude::AGENT_MODEL_LUNA,
        ModelTier::Everyday => claude::AGENT_MODEL_TERRA,
        ModelTier::Strong => claude::AGENT_MODEL_SOL,
        ModelTier::Strongest => claude::AGENT_MODEL_ASTRA,
    }
}
