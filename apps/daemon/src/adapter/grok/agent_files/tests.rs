//! Every front matter here was put in a file Grok Build 1.0.92 was started with, against a stand-in
//! model service, and the agent then either started or was missing from its list
//! (`docs/agent-cli-reference.md`, "Agents").

use super::*;

fn file(front: &str) -> String {
    format!("---\n{front}\n---\nBody.\n")
}

fn with(more: &str) -> String {
    file(&format!("name: a\ndescription: When to use it.\n{more}"))
}

/// What Grok loads and Claude Code's users write is taken as it is.
#[test]
fn files_grok_loads_are_taken() {
    for front in [
        "color: blue",
        "unknown: yes",
        "model: sonnet # the everyday one",
        "tools: Read, Grep, Bash(git *)",
        "tools:\n  - Read\n  - Grep",
        "tools:\n- Read\n- Grep",
        "tools: [Read, Grep]",
        "tools:",
        "model:",
        "effort:",
        "skills:",
        "skills:\n  - review",
        "effort: high",
        "maxTurns: 5",
        "background: true",
        "isolation: worktree",
        "memory: project",
        "permissionMode: default",
        "hooks: {}",
        "hooks:\n  PreToolUse:\n    - matcher: \"Bash\"\n      hooks:\n        - type: command\n          command: \"true\"",
        "hooks:\n  SubagentStop:\n    - hooks:\n        - type: command\n          command: \"true\"\n          timeout: 5\n          once: true",
        "hooks:\n  PreToolUse:\n  - matcher: \"Bash\"\n    hooks:\n    - type: command\n      command: \"true\"",
    ] {
        assert!(loads(&with(front)), "{front}");
    }
    for text in [
        file("name: a\ndescription: \"With: a colon, and \\\"quotes\\\".\""),
        file("name: a\ndescription: 'It''s: quoted.'"),
        file("name: a\ndescription: Written with a literal \\n in it."),
        file("name: a\ndescription: >\n  Folded: with a colon\n  over lines."),
        file("name: a\ndescription: |\n  Kept.\n\n  Over lines."),
        file("name: \"123\"\ndescription: 3 things to do."),
        file("name: a\ndescription: Crlf.").replace('\n', "\r\n"),
        format!("\u{feff}{}", file("name: a\ndescription: Marked.")),
    ] {
        assert!(loads(&text), "{text}");
    }
}

/// What makes Grok drop an agent without a word is never taken for loadable, though Claude Code reads
/// each of them.
#[test]
fn files_grok_drops_are_not_taken() {
    for front in [
        "effort: High",
        "skills: review",
        "maxTurns: many",
        "background: maybe",
        "isolation: weird",
        "mcpServers: github",
        "model: [a]",
        "permissionMode: weird",
        "color: blue\ncolor: red",
    ] {
        assert!(!loads(&with(front)), "{front}");
    }
    for text in [
        file("name: a\ndescription: Use it when: asked."),
        file("name: a\ndescription: Use it. <example>user: do it</example>"),
        file("name: a\ndescription: *starred"),
        file("name: a\ndescription: @someone"),
        file("name: a\ndescription: [x] do"),
        file("name: 123\ndescription: D."),
        file("name: a\ndescription: true"),
        file("name: a\ndescription: null # none"),
        file("name: a\ndescription: 2026-12-22"),
        file("name: a\ndescription: 1.5e3"),
        file("name: a\ndescription: Before --- after."),
        file("name: a\ndescription: |\n  One.\n  ---\n  Two."),
        file("name: a"),
        file("description: No name."),
        "No front matter.\n".to_string(),
        "---\nname: a\ndescription: Never closed.\n".to_string(),
    ] {
        assert!(!loads(&text), "{text}");
    }
}
