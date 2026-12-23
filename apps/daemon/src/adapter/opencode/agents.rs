//! The agents a launch gives OpenCode: those of the Claude Code configuration it reads (its
//! `claude_compatibility` setting), of which OpenCode itself reads the skills and instructions only.
//! They are written to the session's scratch directory, and Octoboard's plugin adds them in
//! OpenCode's memory (`agents.js`), since the inline configuration has OpenCode put variables and
//! files in place of `{env:…}` and `{file:…}` in an agent's text, and stops where a file is missing.
//!
//! An agent's limits on its tools become OpenCode's permission rules, never a looser one than the
//! user's own; what those cannot say is told to it in words. What it runs on is chosen as it is
//! started, from the catalogue OpenCode then has. Measured on 1.19.6, 2.3.2, 2.4.1 and 2.6.6
//! (`docs/agent-cli-reference.md`, "OpenCode").

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};

use super::version::Generation;
use crate::adapter::files::{read_regular_text, SMALL_FILE_LIMIT};
use crate::adapter::{
    provider, AgentDefinition, LaunchSpec, ModelTier, NamedTool, RequestedModel, ToolKind, Upheld,
};
use crate::extensions::outcome::{GivenExtensions, UnmatchedModel};
use crate::hostfs::replace::{replace_beside, Permissions};
use crate::protocol::{AgentId, ItemSource, SkipReason, SkippedItem, SkippedItemKind};
use crate::providers::{opencode, ProviderSettings, AGENT_MODEL_PARENT};
use crate::session_tools::role::spawned_agent_description;

/// What both generations' plugins give the agents with, beside `octoboard.js`, which imports it.
const SCRIPT_FILE: &str = "octoboard-agents.js";
const SCRIPT_SOURCE: &str = include_str!("agents.js");
/// The agents, read by the script from beside itself.
const AGENTS_FILE: &str = "octoboard-agents.json";
/// What came of them, written by the script.
const REPORT_FILE: &str = "octoboard-agents-given.json";

const REPORT_POLL: Duration = Duration::from_millis(50);

/// The names a JavaScript object has without being given any: OpenCode 1 exits as it starts on an
/// agent of one (1.19.6).
const OBJECT_NAMES: [&str; 12] = [
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
    "__proto__",
    "constructor",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "toString",
    "valueOf",
];

/// The agents one launch hands to OpenCode's plugin.
pub(super) struct Given {
    agents: Vec<GivenAgent>,
    report: PathBuf,
}

struct GivenAgent {
    name: String,
    /// The model it asks for, where the user chose the family that stands for it.
    asked: Option<String>,
    source: ItemSource,
}

/// Writes the script and the agents of the launch of `spec` to `dir`, afresh. What is given, `None`
/// where nothing is, and what is known of the others without asking OpenCode.
pub(super) fn write(
    spec: &LaunchSpec<'_>,
    dir: &Path,
    generation: Generation,
) -> Result<(Option<Given>, GivenExtensions)> {
    let found = spec
        .compatibility_source(AgentId::CLAUDE)
        .map(|source| source.extensions(spec.shell_env, spec.cwd).agents)
        .unwrap_or_default();
    let mut outcome = GivenExtensions::default();
    // The agents given, by name, with where each comes from.
    let mut names: HashMap<String, ItemSource> = HashMap::new();
    let mut given = Vec::new();
    let mut entries = Vec::new();
    for agent in found {
        let skipped = if let Some(hindrance) = agent.not_read {
            Some(hindrance.into())
        } else if OBJECT_NAMES.contains(&agent.name.as_str()) {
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
        let source = agent.told_source();
        names.insert(agent.name.clone(), source.clone());
        let model = model_of(&agent.model, spec.settings);
        let asked = match &agent.model {
            RequestedModel::Unknown(named) => {
                outcome.on_starters_model.push(UnmatchedModel {
                    agent: agent.name.clone(),
                    model: named.clone(),
                });
                None
            }
            RequestedModel::Tier { named, .. } if model.get("family").is_some() => {
                Some(named.clone())
            }
            _ => None,
        };
        entries.push(entry(&agent, model, spec, generation));
        given.push(GivenAgent {
            name: agent.name,
            asked,
            source,
        });
    }
    let report = dir.join(REPORT_FILE);
    // One of an earlier launch would be taken for this one's.
    match std::fs::remove_file(&report) {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => {
            return Err(err).with_context(|| format!("clearing {}", report.display()))
        }
        _ => {}
    }
    let data = json!({ "agents": entries, "report": super::path_text(&report) });
    for (name, text) in [
        (SCRIPT_FILE, SCRIPT_SOURCE),
        (AGENTS_FILE, &data.to_string()),
    ] {
        let path = dir.join(name);
        replace_beside(&path, text.as_bytes(), Permissions::Private)
            .with_context(|| format!("writing {}", path.display()))?;
    }
    let given = (!given.is_empty()).then_some(Given {
        agents: given,
        report,
    });
    Ok((given, outcome))
}

/// The agent as the script reads it (`agents.js`).
fn entry(
    agent: &AgentDefinition,
    model: Value,
    spec: &LaunchSpec<'_>,
    generation: Generation,
) -> Value {
    let rules = Rules::of(agent, generation);
    let limits = agent.limits(AgentId::OPENCODE, rules.upheld);
    let session = spawned_agent_description(spec.kind, AgentId::OPENCODE);
    let prompt = [
        Some(agent.instructions.as_str()),
        limits.as_deref(),
        Some(session.as_str()),
    ]
    .into_iter()
    .flatten()
    .filter(|part| !part.is_empty())
    .collect::<Vec<_>>()
    .join("\n\n");
    json!({
        "name": agent.name,
        "description": agent.description,
        "prompt": prompt,
        "model": model,
        "effort": agent.effort,
        "allow": rules.allow,
        "deny": rules.deny,
    })
}

/// Which model the script is to look for: `family` for one of the user's choice, `same` for the
/// Claude family asked for at the model provider of the agent that starts it; `null` for that
/// agent's own model.
fn model_of(model: &RequestedModel, settings: &ProviderSettings) -> Value {
    let RequestedModel::Tier { tier, .. } = model else {
        return Value::Null;
    };
    let (setting, family) = match tier {
        ModelTier::Light => (opencode::AGENT_MODEL_HAIKU, "claude-haiku"),
        ModelTier::Everyday => (opencode::AGENT_MODEL_SONNET, "claude-sonnet"),
        ModelTier::Strong => (opencode::AGENT_MODEL_OPUS, "claude-opus"),
        ModelTier::Strongest => (opencode::AGENT_MODEL_FABLE, "claude-fable"),
    };
    match settings.choice(setting) {
        None | Some(opencode::AGENT_MODEL_SAME_FAMILY) => json!({ "same": family }),
        Some(AGENT_MODEL_PARENT) => Value::Null,
        Some(chosen) => json!({ "family": chosen }),
    }
}

/// An agent's limits as OpenCode's permissions.
#[derive(Debug, PartialEq)]
struct Rules {
    /// The only actions it may take, each on a resource, `*` for any; `None` for no such limit.
    allow: Option<Vec<(String, String)>>,
    /// The actions it may not take.
    deny: Vec<String>,
    /// Which of its limits these keep whole.
    upheld: Upheld,
}

impl Rules {
    fn of(agent: &AgentDefinition, generation: Generation) -> Self {
        let source = provider(agent.source).compatibility_source();
        let named = |tool: &String| source.and_then(|source| source.tool(tool));
        let mut upheld = Upheld {
            allowed_tools: true,
            disallowed_tools: true,
            no_commands: true,
            ..Upheld::default()
        };
        let allow = agent.allowed_tools.as_ref().map(|tools| {
            let mut allow: Vec<(String, String)> = Vec::new();
            // A tool not known here is none OpenCode has.
            for NamedTool { kind, whole } in tools.iter().filter_map(named) {
                upheld.allowed_tools &= whole;
                allow.extend(action(&kind, generation).map(|action| (action, "*".to_string())));
            }
            // It is told to read these, which OpenCode does with a tool of its own.
            if !allow.iter().any(|(action, _)| action == "skill") {
                let skills = agent.skills.iter().cloned();
                allow.extend(skills.map(|skill| ("skill".to_string(), skill)));
            }
            allow
        });
        let mut deny = Vec::new();
        for tool in &agent.disallowed_tools {
            match named(tool) {
                Some(NamedTool { kind, whole: true }) => deny.extend(action(&kind, generation)),
                _ => upheld.disallowed_tools = false,
            }
        }
        // To change nothing is more than to edit no file, so it is said as well.
        if agent.read_only {
            deny.extend(action(&ToolKind::Edit, generation));
        }
        if agent.no_commands {
            deny.extend(action(&ToolKind::Command, generation));
        }
        Self {
            allow,
            deny,
            upheld,
        }
    }
}

/// The permission OpenCode asks for as a tool of `kind` is used; `None` for one it has no tool of.
fn action(kind: &ToolKind, generation: Generation) -> Option<String> {
    let v1 = generation == Generation::V1;
    Some(
        match kind {
            ToolKind::Read => "read",
            ToolKind::FindFiles => "glob",
            ToolKind::SearchFiles => "grep",
            ToolKind::Edit => "edit",
            ToolKind::Command if v1 => "bash",
            ToolKind::Command => "shell",
            ToolKind::FetchPage => "webfetch",
            ToolKind::SearchWeb => "websearch",
            ToolKind::StartAgent if v1 => "task",
            ToolKind::StartAgent => "subagent",
            ToolKind::Skill => "skill",
            ToolKind::TaskList if v1 => "todowrite",
            ToolKind::TaskList => return None,
            // Rules know a tool by its name alone, in which a server's ends nowhere: the whole of `kit`
            // takes in the tools of a server `kit_extra`.
            ToolKind::Mcp { server, tool } => {
                let tool = tool.as_deref().map_or("*".to_string(), mcp_name);
                return Some(format!("{}_{tool}", mcp_name(server)));
            }
        }
        .to_string(),
    )
}

/// The name of an MCP server or tool in the name OpenCode gives the tool.
fn mcp_name(name: &str) -> String {
    name.chars()
        .map(|c| match c {
            'a'..='z' | 'A'..='Z' | '0'..='9' | '_' | '-' => c,
            _ => '_',
        })
        .collect()
}

/// What the script reports.
#[derive(Debug, Default, Deserialize)]
struct Report {
    /// The agents whose names OpenCode or the user's configuration already has.
    taken: Vec<String>,
    /// Those whose family the account does not offer; absent until, and unless, its catalogue is
    /// known.
    #[serde(default)]
    unmatched: Option<Vec<String>>,
    /// Whether nothing more is to come.
    #[serde(default)]
    done: bool,
}

impl Given {
    /// Waits for the script's report until `deadline`, or until OpenCode has `exited`, and says what
    /// came of the agents. Where there is none by then, OpenCode may be without any of them.
    pub(super) fn outcome(&self, deadline: Instant, exited: impl Fn() -> bool) -> GivenExtensions {
        let report = loop {
            // Asked before the report is read, which OpenCode may write just before it exits.
            let last = Instant::now() >= deadline || exited();
            let report = self.reported();
            if last || report.as_ref().is_some_and(|report| report.done) {
                break report;
            }
            std::thread::sleep(REPORT_POLL);
        };
        self.told(report)
    }

    /// What the script has reported by now, `None` where it has not.
    pub(super) fn learned(&self) -> Option<GivenExtensions> {
        self.reported().map(|report| self.told(Some(report)))
    }

    fn reported(&self) -> Option<Report> {
        let text = read_regular_text(&self.report, SMALL_FILE_LIMIT).ok()?;
        serde_json::from_str(&text).ok()
    }

    fn told(&self, report: Option<Report>) -> GivenExtensions {
        let mut outcome = GivenExtensions::default();
        let known = report.is_some();
        let report = report.unwrap_or_default();
        let unmatched = report.unmatched.unwrap_or_default();
        for agent in &self.agents {
            let name = &agent.name;
            let skipped = |reason| {
                SkippedItem::new(SkippedItemKind::Agent, name.as_str(), reason)
                    .of(agent.source.clone())
            };
            if !known {
                outcome.skipped.push(skipped(SkipReason::NotConfirmed));
            } else if report.taken.contains(name) {
                outcome.skipped.push(skipped(SkipReason::NameTaken));
            } else if let Some(model) = agent.asked.as_ref().filter(|_| unmatched.contains(name)) {
                outcome.on_starters_model.push(UnmatchedModel {
                    agent: name.clone(),
                    model: model.clone(),
                });
            }
        }
        outcome
    }
}

#[cfg(test)]
mod tests;
