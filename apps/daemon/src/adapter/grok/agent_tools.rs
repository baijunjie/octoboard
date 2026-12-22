//! How far Grok Build itself holds an agent written for another agent to the tools its definition
//! allows (Grok Build 1.0.92, measured: `docs/agent-cli-reference.md`, "Agents"). What it does not
//! hold it to is said in words (`AgentDefinition::limits`).
//!
//! - A capability mode takes tools away by what they do: `read-only` editing, the shell and every MCP
//!   tool, `read-write` the shell and MCP, `execute` editing and MCP. One is set only where the tools a
//!   definition lists need nothing the mode takes away.
//! - A `tools` list of Claude Code's names is an allow list, beside which the MCP tools stay, but only
//!   while Grok knows every name in it: one it does not know, or one with a specifier
//!   (`Bash(git *)`), and the list limits nothing.
//! - `disallowedTools` takes Grok's own names; Claude Code's are read past.

use crate::adapter::{AgentDefinition, Upheld};

/// Grok's own names of its tools, for `disallowedTools`.
const EDIT: &str = "search_replace";
const WRITE: &str = "write";
const SHELL: &str = "run_terminal_command";
/// It runs a script too, and stays when [`SHELL`] is taken away.
const MONITOR: &str = "monitor";

/// The tool an agent that edits has to have, without which Grok does not start it.
const READ: &str = "Read";

/// The start of the names of MCP tools.
const MCP: &str = "mcp__";

/// What a tool of Claude Code's does, as far as a capability mode goes by it.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Does {
    /// Neither changes a file nor runs a command.
    Looks,
    Edits,
    Runs,
    /// Another program's to say.
    Mcp,
}

/// The tools of Claude Code Grok knows by name, a list of which it holds an agent to.
const KNOWN: [(&str, Does); 20] = [
    (READ, Does::Looks),
    ("Grep", Does::Looks),
    ("Glob", Does::Looks),
    ("LS", Does::Looks),
    ("Skill", Does::Looks),
    ("WebSearch", Does::Looks),
    ("WebFetch", Does::Looks),
    ("TodoWrite", Does::Looks),
    ("Task", Does::Looks),
    ("Agent", Does::Looks),
    ("AskUserQuestion", Does::Looks),
    ("ToolSearch", Does::Looks),
    ("LSP", Does::Looks),
    // They follow what `Bash` started, and are nothing without it.
    ("BashOutput", Does::Looks),
    ("KillShell", Does::Looks),
    ("TaskOutput", Does::Looks),
    ("Bash", Does::Runs),
    ("Write", Does::Edits),
    ("Edit", Does::Edits),
    ("MultiEdit", Does::Edits),
];

/// Those Grok takes for a tool that does more, or does not know, each with the tool it knows that comes
/// nearest; `None` where Grok gives a started agent no such tool, whatever its list.
const OTHERS: [(&str, Does, Option<&str>); 10] = [
    ("NotebookEdit", Does::Edits, Some("Edit")),
    ("NotebookRead", Does::Looks, Some(READ)),
    ("EnterPlanMode", Does::Looks, None),
    ("ExitPlanMode", Does::Looks, None),
    ("SendMessage", Does::Looks, None),
    ("TaskCreate", Does::Looks, Some("TodoWrite")),
    ("TaskGet", Does::Looks, Some("TodoWrite")),
    ("TaskList", Does::Looks, Some("TodoWrite")),
    ("TaskUpdate", Does::Looks, Some("TodoWrite")),
    ("Monitor", Does::Runs, Some("Bash")),
];

/// Those an agent would lose a tool of Grok's with in the mode `execute`, or was not measured with: Grok
/// gives it `wait_commands_or_subagents` for the first two and `monitor` for the last.
const NOT_WITH_EXECUTE: [&str; 4] = ["Task", "Agent", "TaskOutput", "Monitor"];

/// Claude Code's tools and the one of Grok's that taking each away takes away.
const TAKEN_AWAY: [(&str, &str); 10] = [
    ("Write", WRITE),
    ("Edit", EDIT),
    ("MultiEdit", EDIT),
    ("Bash", SHELL),
    ("Monitor", MONITOR),
    ("Grep", "grep"),
    ("Glob", "list_dir"),
    ("WebSearch", "web_search"),
    ("WebFetch", "web_fetch"),
    ("TodoWrite", "todo_write"),
];

/// How Grok holds an agent to its definition.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Held {
    pub mode: Option<&'static str>,
    /// The `tools` of a file written for the agent; `None` where it states none.
    pub tools: Option<Vec<String>>,
    /// The `disallowedTools` of a file written for the agent.
    pub disallowed: Vec<&'static str>,
    pub upheld: Upheld,
}

/// An agent Grok reads from its own file: only a capability mode can be added to what it makes of that.
/// Its hooks run and the skills it names are read ahead for it.
pub(super) fn from_its_file(agent: &AgentDefinition) -> Held {
    let allowed = agent.allowed_tools.as_deref();
    let allowed_tools = allowed.is_some_and(is_held_to);
    Held {
        mode: allowed.and_then(mode),
        upheld: Upheld {
            allowed_tools,
            disallowed_tools: allowed_tools
                && !agent
                    .disallowed_tools
                    .iter()
                    .any(|tool| allowed.is_some_and(|allowed| allowed.contains(tool))),
            own_hooks: true,
            skills: true,
            ..Upheld::default()
        },
        ..Held::default()
    }
}

/// Whether Grok can start the agent as its own file lists its tools.
pub(super) fn starts_with_its_tools(agent: &AgentDefinition) -> bool {
    let has = |wanted: &str| {
        let tools = agent.allowed_tools.iter().flatten();
        tools.map(|tool| base(tool)).any(|tool| tool == wanted)
    };
    has(READ)
        || !["Edit", "MultiEdit", "NotebookEdit"]
            .iter()
            .any(|tool| has(tool))
}

/// An agent a file is written for.
pub(super) fn written(agent: &AgentDefinition) -> Held {
    let mut held = Held::default();
    if let Some(stated) = &agent.allowed_tools {
        let allowed: Vec<String> = stated
            .iter()
            .filter(|tool| !agent.disallowed_tools.iter().any(|not| not == base(tool)))
            .cloned()
            .collect();
        held.upheld.allowed_tools = is_held_to(&allowed);
        // Without the names it does not know the list holds; one with no counterpart known here is not
        // to be lost, so there is then no list.
        let mut tools: Vec<String> = Vec::new();
        let is_whole = allowed.iter().all(|tool| {
            let counterpart = counterpart(base(tool));
            if let Some(Some(name)) = counterpart {
                if !tools.iter().any(|there| there == name) {
                    tools.push(name.to_string());
                }
            }
            counterpart.is_some()
        });
        if !is_whole {
            tools.clear();
        }
        held.mode = is_whole.then(|| mode(&tools)).flatten();
        let edits = tools
            .iter()
            .any(|tool| tool == "Edit" || tool == "MultiEdit");
        if edits && !tools.iter().any(|tool| tool == READ) {
            tools.push(READ.to_string());
            held.upheld.allowed_tools = false;
        }
        held.tools = Some(tools).filter(|tools| !tools.is_empty());
    }
    let taken_away: Vec<Option<&str>> = agent
        .disallowed_tools
        .iter()
        .map(|tool| find(&TAKEN_AWAY, tool))
        .collect();
    held.upheld.disallowed_tools =
        held.upheld.allowed_tools || taken_away.iter().all(Option::is_some);
    held.disallowed.extend(taken_away.into_iter().flatten());
    // The shell stays, as it reads too, so that it changes no file is still to be said.
    if agent.read_only {
        held.disallowed.extend([EDIT, WRITE]);
    }
    if agent.no_commands {
        held.disallowed.push(SHELL);
        held.upheld.no_commands = true;
    }
    if held.disallowed.contains(&SHELL) {
        held.disallowed.push(MONITOR);
    }
    held.disallowed.sort_unstable();
    held.disallowed.dedup();
    held
}

/// The mode that takes away nothing `allowed` needs, of those that take something away.
fn mode(allowed: &[String]) -> Option<&'static str> {
    let does: Vec<Does> = allowed
        .iter()
        .map(|tool| does(base(tool)))
        .collect::<Option<_>>()?;
    if does.contains(&Does::Mcp) {
        return None;
    }
    match (does.contains(&Does::Edits), does.contains(&Does::Runs)) {
        (false, false) => Some("read-only"),
        (true, false) => Some("read-write"),
        (false, true) => {
            let is_safe = |tool: &String| !NOT_WITH_EXECUTE.contains(&base(tool));
            allowed.iter().all(is_safe).then_some("execute")
        }
        (true, true) => None,
    }
}

/// Whether Grok holds an agent to exactly the tools of `allowed`, given the [`mode`] of the list: with
/// none the MCP tools stay beside it.
fn is_held_to(allowed: &[String]) -> bool {
    let lists = |wanted: &str| allowed.iter().any(|tool| tool == wanted);
    !allowed.is_empty()
        && mode(allowed).is_some()
        && allowed.iter().all(|tool| known(tool).is_some())
        // Grok gives an agent that may use skills its tool for reading any file.
        && (lists(READ) || !lists("Skill"))
}

fn does(tool: &str) -> Option<Does> {
    if tool.starts_with(MCP) {
        return Some(Does::Mcp);
    }
    let other = OTHERS.iter().find(|(name, ..)| *name == tool);
    known(tool).or(other.map(|(_, does, _)| *does))
}

/// The name of a tool Grok knows for `tool`; `Some(None)` where a started agent has none like it,
/// `None` where that is not known.
fn counterpart(tool: &str) -> Option<Option<&str>> {
    if tool.starts_with(MCP) || known(tool).is_some() {
        return Some(Some(tool));
    }
    let other = OTHERS.iter().find(|(name, ..)| *name == tool)?;
    Some(other.2)
}

fn known(tool: &str) -> Option<Does> {
    find(&KNOWN, tool)
}

fn find<T: Copy>(table: &[(&str, T)], tool: &str) -> Option<T> {
    let found = table.iter().find(|(name, _)| *name == tool)?;
    Some(found.1)
}

/// A tool's name without the specifier it may be followed by.
fn base(tool: &str) -> &str {
    tool.split('(').next().unwrap_or(tool).trim()
}

#[cfg(test)]
mod tests;
