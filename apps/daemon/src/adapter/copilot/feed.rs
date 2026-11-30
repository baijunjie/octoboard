//! Copilot's transcript gives messages and the start and result of each tool invocation.

use serde_json::Value;

use super::records::{edit_paths, is_edit, main_event};
use crate::adapter::patch::patch_changes;
use crate::protocol::{ToolCategory, ToolStatus};
use crate::providers::AgentId;
use crate::records::conversation::text_of;
use crate::records::feed::{
    at_of, EntriesReader, FeedOut, FeedReader, FileChange, ToolCall, ToolOutcome,
};

pub(super) struct CopilotFeed;

impl FeedReader for CopilotFeed {
    fn line(&mut self, line: &Value, out: &mut FeedOut) {
        let Some((kind, data)) = main_event(line) else {
            return;
        };
        match kind {
            "tool.execution_start" => {
                if let Some(call) = tool_call(data) {
                    out.tool_call(call, at_of(line));
                }
            }
            "tool.execution_complete" => {
                if let Some((id, outcome)) = tool_result(data) {
                    out.tool_result(id, outcome);
                }
            }
            _ => EntriesReader::new(AgentId::COPILOT).line(line, out),
        }
    }
}

fn tool_call(data: &Value) -> Option<ToolCall> {
    let name = data.get("toolName")?.as_str()?;
    let input = &data["arguments"];
    let category = match name {
        "bash" | "powershell" | "read_bash" | "write_bash" => ToolCategory::Command,
        "view" => ToolCategory::FileRead,
        "glob" | "grep" => ToolCategory::Search,
        "web_fetch" | "web_search" => ToolCategory::Web,
        "task" => ToolCategory::Subagent,
        _ if is_edit(data) => ToolCategory::FileEdit,
        _ if data.get("mcpServerName").is_some() => ToolCategory::Mcp,
        _ => ToolCategory::Other,
    };
    let (paths, changes) = if category == ToolCategory::FileEdit {
        (edit_paths(input), edit_changes(name, input))
    } else {
        (Vec::new(), Vec::new())
    };
    Some(ToolCall {
        call_id: text_of(data, "toolCallId")?,
        name: name.to_owned(),
        category,
        title: text_of(data, "toolTitle"),
        input: input.clone(),
        paths,
        status: ToolStatus::Running,
        output: None,
        exit_code: None,
        changes,
    })
}

/// The change an edit tool's arguments ask for: the whole file `create` writes, the text `edit`
/// replaces, or the files of `apply_patch`'s patch.
fn edit_changes(name: &str, input: &Value) -> Vec<FileChange> {
    if let Value::String(patch) = input {
        return patch_changes(patch);
    }
    // The texts as written: a replacement may be empty, and its spaces count.
    let field = |key: &str| input.get(key).and_then(Value::as_str);
    let Some(path) = text_of(input, "path") else {
        return Vec::new();
    };
    let change = match name {
        "create" => field("file_text").and_then(|text| FileChange::written(&path, text)),
        "edit" => match (field("old_str"), field("new_str")) {
            (Some(old), Some(new)) => FileChange::replaced(&path, old, new),
            _ => None,
        },
        _ => None,
    };
    change.into_iter().collect()
}

fn tool_result(data: &Value) -> Option<(&str, ToolOutcome)> {
    let status = if data.get("success")?.as_bool()? {
        ToolStatus::Completed
    } else {
        match data.pointer("/error/code").and_then(Value::as_str) {
            Some("denied" | "permission_denied") => ToolStatus::Declined,
            _ => ToolStatus::Failed,
        }
    };
    let output = text_of(&data["result"], "content").or_else(|| text_of(&data["error"], "message"));
    Some((
        data.get("toolCallId")?.as_str()?,
        ToolOutcome {
            status,
            output,
            exit_code: None,
            changes: None,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::feed::changes::published_patches;

    fn started(name: &str, arguments: Value) -> ToolCall {
        tool_call(&serde_json::json!({"toolName": name, "toolCallId": "c", "arguments": arguments}))
            .unwrap()
    }

    /// `create` carries the file it writes, `edit` the text it replaces and `apply_patch` the
    /// files of its patch; other tools carry none.
    #[test]
    fn edit_tools_carry_the_change_their_arguments_ask_for() {
        let create = started(
            "create",
            serde_json::json!({"path": "/w/n.txt", "file_text": "x\n"}),
        );
        assert_eq!(
            published_patches(create.changes),
            [("/w/n.txt".to_owned(), "@@ -0,0 +1,1 @@\n+x\n".to_owned())]
        );
        let edit = started(
            "edit",
            serde_json::json!({"path": "/w/n.txt", "old_str": "x", "new_str": "y"}),
        );
        assert_eq!(
            published_patches(edit.changes),
            [(
                "/w/n.txt".to_owned(),
                "@@ -1,1 +1,1 @@\n-x\n+y\n".to_owned()
            )]
        );
        let patch = started(
            "apply_patch",
            Value::String(
                "*** Begin Patch\n*** Update File: a.rs\n@@\n-a\n+b\n*** End Patch".into(),
            ),
        );
        assert_eq!(
            published_patches(patch.changes),
            [("a.rs".to_owned(), "@@ -1,1 +1,1 @@\n-a\n+b\n".to_owned())]
        );
        assert!(started("view", serde_json::json!({"path": "/w/n.txt"}))
            .changes
            .is_empty());
    }
}
