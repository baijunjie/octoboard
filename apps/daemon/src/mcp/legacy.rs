//! A running helper keeps the catalogue and argv it started with. Only translate structural
//! tool fields. Names, prompts, connector definitions and agent data are opaque.

use anyhow::{bail, Result};
use serde_json::{Map, Value};

const TOOL_NAMES: [(&str, &str); 3] = [
    ("list_consoles", "list_workspaces"),
    ("get_console", "get_workspace"),
    ("update_console", "update_workspace"),
];

pub(super) fn current_name(name: &str) -> &str {
    TOOL_NAMES
        .iter()
        .find(|(old, _)| *old == name)
        .map_or(name, |(_, new)| *new)
}

pub(super) fn settings_guide(answer: &mut Value) {
    if let Some(tools) = answer.get_mut("tools").and_then(Value::as_array_mut) {
        for tool in tools {
            if let Some((old, _)) = TOOL_NAMES.iter().find(|(_, new)| tool["tool"] == *new) {
                tool["tool"] = (*old).into();
            }
        }
    }
}

// A helper restarted with cached argv advertises the new catalogue. Explicit names and
// arguments identify the caller even when its launch flags predate that catalogue.
pub(super) fn current_call(name: &str, args: &Map<String, Value>) -> bool {
    TOOL_NAMES.iter().any(|(_, new)| *new == name)
        || uses_fields(args, "workspace", "hub", "workspace_ids")
}

pub(super) fn old_call(name: &str, args: &Map<String, Value>) -> bool {
    current_name(name) != name || uses_fields(args, "console", "console", "console_ids")
}

fn uses_fields(args: &Map<String, Value>, scope: &str, kind: &str, ids: &str) -> bool {
    args.contains_key(scope)
        || args.get("kind").is_some_and(|v| v == kind)
        || args
            .get("rules")
            .and_then(Value::as_array)
            .is_some_and(|rules| {
                rules.iter().any(|r| {
                    r.get(ids).is_some() || r.get("session_kinds").is_some_and(|v| v == kind)
                })
            })
}

fn rename(fields: &mut Map<String, Value>, before: &str, after: &str) -> Result<()> {
    if let Some(value) = fields.remove(before) {
        if fields.contains_key(after) {
            bail!("supply only one of `{before}` and `{after}`");
        }
        fields.insert(after.to_owned(), value);
    }
    Ok(())
}

pub(super) fn arguments(args: &mut Map<String, Value>) -> Result<()> {
    rename(args, "console", "workspace")?;
    if args.get("kind").is_some_and(|v| v == "console") {
        args.insert("kind".into(), "hub".into());
    }
    if let Some(rules) = args.get_mut("rules").and_then(Value::as_array_mut) {
        for rule in rules.iter_mut().filter_map(Value::as_object_mut) {
            rename(rule, "console_ids", "workspace_ids")?;
            if rule.get("session_kinds").is_some_and(|v| v == "console") {
                rule.insert("session_kinds".into(), "hub".into());
            }
        }
    }
    Ok(())
}

pub(super) fn result(value: &mut Value) {
    if let Some(items) = value.as_array_mut() {
        for item in items {
            result(item);
        }
    } else if let Some(record) = value.as_object_mut() {
        for field in [
            "workspaces",
            "projects",
            "sessions",
            "tasks",
            "task",
            "extension",
            "extensions",
            "rules",
            "launch",
            "session",
            "project",
        ] {
            if let Some(child) = record.get_mut(field) {
                result(child);
            }
        }
        for (field, old) in [
            ("workspace", "console"),
            ("workspaces", "consoles"),
            ("workspace_ids", "console_ids"),
        ] {
            if let Some(v) = record.remove(field) {
                record.insert(old.to_owned(), v);
            }
        }
        for field in ["kind", "owner_kind", "session_kinds", "session_kind"] {
            if record.get(field).is_some_and(|v| v == "hub") {
                record.insert(field.to_owned(), "console".into());
            }
        }
        if record.get("origin").is_some_and(|v| v == "session") {
            record.insert("origin".into(), "console".into());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_cached_call_translates_only_contract_fields() {
        let mut args = json!({"console":"console","kind":"console","rules":[{"console_ids":["console"],"session_kinds":"console"}],"brief":{"goal":"console"}});
        let fields = args.as_object_mut().unwrap();
        assert!(old_call("list_sessions", fields));
        arguments(fields).unwrap();
        assert_eq!(
            args,
            json!({"workspace":"console","kind":"hub","rules":[{"workspace_ids":["console"],"session_kinds":"hub"}],"brief":{"goal":"console"}})
        );
        assert_eq!(
            arguments(
                json!({"workspace":"a","console":"b"})
                    .as_object_mut()
                    .unwrap()
            )
            .unwrap_err()
            .to_string(),
            "supply only one of `console` and `workspace`"
        );
        let mut answer = json!({"workspaces":[{"workspace":"workspace","sessions":[{"kind":"hub","owner_kind":"hub","origin":"session","title":"hub"}]}],"connector":{"workspace":"hub"}});
        result(&mut answer);
        assert_eq!(
            answer,
            json!({"consoles":[{"console":"workspace","sessions":[{"kind":"console","owner_kind":"console","origin":"console","title":"hub"}]}],"connector":{"workspace":"hub"}})
        );
    }

    #[tokio::test]
    async fn an_existing_helper_keeps_its_shape_and_its_live_permissions() {
        use super::super::dispatch::forwarded;
        use super::super::test_support::{arguments, shared_workspace_state};
        let (state, _dir) = shared_workspace_state("mcp-cached-catalogue");
        let old = forwarded(&state, "a", "list_consoles", Map::new(), false)
            .await
            .unwrap();
        assert_eq!(old["consoles"][0]["console"], "workspace-1");
        let current = forwarded(&state, "a", "list_workspaces", Map::new(), false)
            .await
            .unwrap();
        assert_eq!(current["workspaces"][0]["workspace"], "workspace-1");
        let old = forwarded(
            &state,
            "a",
            "list_sessions",
            arguments(json!({"kind":"console","console":"workspace-1"})),
            false,
        )
        .await
        .unwrap();
        assert_eq!(old["sessions"][0]["kind"], "console");
        let new = forwarded(
            &state,
            "a",
            "list_sessions",
            arguments(json!({"kind":"hub","workspace":"workspace-1"})),
            false,
        )
        .await
        .unwrap();
        assert_eq!(new["sessions"][0]["kind"], "hub");
        assert_eq!(
            forwarded(&state, "of-a", "update_console", Map::new(), false)
                .await
                .unwrap_err()
                .to_string(),
            "`update_workspace` is not a tool this session can call"
        );
    }

    #[tokio::test]
    async fn the_settings_guide_only_lists_tools_the_helper_can_call() {
        use super::super::dispatch::forwarded;
        use super::super::test_support::shared_workspace_state;
        let (state, _dir) = shared_workspace_state("mcp-guide");
        for (current, scope, absent) in [
            (false, "console", "workspace"),
            (true, "workspace", "console"),
        ] {
            let answer = forwarded(&state, "a", "settings_guide", Map::new(), current)
                .await
                .unwrap();
            let names: Vec<_> = answer["tools"]
                .as_array()
                .unwrap()
                .iter()
                .map(|tool| tool["tool"].as_str().unwrap())
                .collect();
            for action in ["get", "update"] {
                assert!(names.contains(&format!("{action}_{scope}").as_str()));
                assert!(!names.contains(&format!("{action}_{absent}").as_str()));
            }
        }
    }
}
