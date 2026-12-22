use std::path::PathBuf;

use super::*;
use crate::adapter::{ConfigLevel, RequestedModel};
use crate::protocol::AgentId;

fn agent(allowed: Option<&[&str]>, disallowed: &[&str]) -> AgentDefinition {
    let owned = |names: &[&str]| {
        names
            .iter()
            .map(|name| name.to_string())
            .collect::<Vec<_>>()
    };
    AgentDefinition {
        name: "a".to_string(),
        description: "A.".to_string(),
        instructions: String::new(),
        model: RequestedModel::Inherited,
        effort: None,
        allowed_tools: allowed.map(owned),
        disallowed_tools: owned(disallowed),
        read_only: false,
        no_commands: false,
        own_limits: Vec::new(),
        own_hooks: false,
        skills: Vec::new(),
        origin: ConfigLevel::User,
        source: AgentId::CLAUDE,
        file: PathBuf::from("/a.md"),
        not_read: None,
    }
}

/// A mode is set only where it takes away nothing the list allows, and the list needs no words only
/// where Grok holds the agent to exactly it.
#[test]
fn a_mode_takes_away_nothing_the_list_allows() {
    for (allowed, mode, exact) in [
        (&["Read", "Grep", "Glob"][..], Some("read-only"), true),
        (&["Read", "WebFetch"], Some("read-only"), true),
        (&["Read", "Edit", "Write"], Some("read-write"), true),
        (&["Read", "Bash"], Some("execute"), true),
        // MCP tools stay beside a list no mode goes with.
        (&["Read", "Edit", "Bash"], None, false),
        (&["Read", "mcp__db__query"], None, false),
        // A name with a specifier, and one Grok does not know, make it read past the list.
        (&["Read", "Bash(git *)"], Some("execute"), false),
        (&["Read", "ExitPlanMode"], Some("read-only"), false),
        (&["Read", "NewTool"], None, false),
        // What starts or watches others keeps a tool the mode would take away.
        (
            &["Read", "Bash", "WebFetch", "Skill"],
            Some("execute"),
            true,
        ),
        (&["Read", "Bash", "Task"], None, false),
        (&["Read", "Agent"], Some("read-only"), true),
        (&["Read", "Monitor"], None, false),
        // An empty list limits nothing.
        (&[], Some("read-only"), false),
    ] {
        let held = from_its_file(&agent(Some(allowed), &[]));
        assert_eq!(
            (held.mode, held.upheld.allowed_tools),
            (mode, exact),
            "{allowed:?}"
        );
        assert!(held.upheld.own_hooks && held.upheld.skills);
    }
    assert_eq!(from_its_file(&agent(None, &[])).mode, None);
}

/// Grok reads past Claude Code's names in `disallowedTools`, so what a file of Claude Code's forbids
/// needs words unless its list leaves it out already.
#[test]
fn what_a_file_forbids_needs_words_unless_its_list_leaves_it_out() {
    let disallowed = |allowed, not| from_its_file(&agent(allowed, not)).upheld.disallowed_tools;
    assert!(!disallowed(None, &["Write"]));
    assert!(disallowed(Some(&["Read"]), &["Write"]));
    assert!(!disallowed(Some(&["Read", "Write"]), &["Write"]));
}

/// Grok does not start an agent that may edit but not read.
#[test]
fn an_agent_that_edits_without_reading_does_not_start_from_its_file() {
    let starts = |allowed| starts_with_its_tools(&agent(allowed, &[]));
    assert!(!starts(Some(&["Edit"])));
    assert!(starts(Some(&["Edit", "Read"])));
    assert!(starts(Some(&["Write"])));
    assert!(starts(None));
}

/// A file written for an agent names only tools Grok knows, reads where it edits, and forbids by
/// Grok's names.
#[test]
fn a_written_file_speaks_groks_names() {
    let held = written(&agent(Some(&["Edit", "Bash(git *)"]), &[]));
    assert_eq!(held.tools.unwrap(), ["Edit", "Bash", "Read"]);
    assert!(!held.upheld.allowed_tools);

    let held = written(&agent(None, &["Write", "Bash"]));
    assert_eq!(held.disallowed, [MONITOR, SHELL, WRITE]);
    assert!(held.tools.is_none() && held.upheld.disallowed_tools);
    let held = written(&agent(None, &["Write", "NewTool"]));
    assert_eq!(held.disallowed, [WRITE]);
    assert!(!held.upheld.disallowed_tools);

    // What it both lists and forbids it does not have.
    let held = written(&agent(Some(&["Read", "Bash"]), &["Bash"]));
    assert_eq!(held.tools.unwrap(), ["Read"]);
    assert_eq!(held.mode, Some("read-only"));
}

/// A tool Grok does not know keeps its nearest one, and with one that has none known the file states no
/// list, so that nothing the definition allows is lost in silence.
#[test]
fn a_written_list_loses_no_tool() {
    let of = |tools: &[&str]| {
        let held = written(&agent(Some(tools), &[]));
        assert!(!held.upheld.allowed_tools, "{tools:?}");
        (held.tools.unwrap_or_default().join(" "), held.mode)
    };
    let none = (String::new(), None);
    for (tools, given, mode) in [
        (["Read", "NotebookEdit"], "Read Edit", "read-write"),
        (["Read", "Monitor"], "Read Bash", "execute"),
        (["Read", "TaskCreate"], "Read TodoWrite", "read-only"),
        (["Read", "NotebookRead"], "Read", "read-only"),
        (["Read", "ExitPlanMode"], "Read", "read-only"),
    ] {
        assert_eq!(of(&tools), (given.to_string(), Some(mode)));
    }
    assert_eq!(of(&["Read", "NewTool"]), none);
}

/// A read-only agent loses the tools for editing and keeps the shell and MCP, so that it is to change
/// nothing by them still needs words.
#[test]
fn a_read_only_agent_loses_editing_and_keeps_the_shell() {
    let mut reader = agent(None, &[]);
    reader.read_only = true;
    let held = written(&reader);
    assert_eq!((held.mode, held.disallowed), (None, vec![EDIT, WRITE]));
    assert!(!held.upheld.read_only);

    let mut quiet = agent(None, &[]);
    quiet.no_commands = true;
    let held = written(&quiet);
    assert_eq!(held.disallowed, [MONITOR, SHELL]);
    assert!(held.upheld.no_commands);
}
