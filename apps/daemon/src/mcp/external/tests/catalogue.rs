//! What every tool of the list tells of its parameters.

use crate::mcp::external::catalogue;
use crate::mcp::external::catalogue::check_arguments;
use crate::mcp::external::confirmations::needs_review;
use crate::test_support::host_path;
use serde_json::{json, Value};

fn parameters(schema: &Value) -> impl Iterator<Item = (&String, &Value)> {
    schema["properties"].as_object().into_iter().flatten()
}

#[test]
fn every_parameter_is_described_under_a_public_name() {
    for tool in catalogue::list() {
        let schema = Value::Object(tool.input_schema.as_ref().clone());
        for (name, property) in parameters(&schema) {
            let tool_name = &tool.name;
            assert!(
                property["description"]
                    .as_str()
                    .is_some_and(|told| !told.is_empty()),
                "{tool_name}.{name} has no description"
            );
            assert!(
                name == "action_id" || !(name.ends_with("_id") || name.ends_with("_ids")),
                "{tool_name}.{name}"
            );
        }
    }
}

#[test]
fn every_wire_field_is_shown_or_hidden_on_purpose() {
    let contract: Value = serde_json::from_str(include_str!(
        "../../../../../../contracts/protocol/control-input.schema.json"
    ))
    .expect("checked control schema");
    let requests = contract["$defs"]["RequestBody"]["oneOf"]
        .as_array()
        .expect("request variants");
    let tools = catalogue::list();
    for request in requests {
        let name = request["properties"]["type"]["const"].as_str().unwrap();
        if !catalogue::control(name) {
            continue;
        }
        let tool = tools.iter().find(|tool| tool.name == name).expect("listed");
        let hidden = catalogue::hidden(name);
        let renames = catalogue::renames(name);
        for (field, _) in parameters(request).filter(|(field, _)| *field != "type") {
            let public = renames
                .iter()
                .find(|(wire, _)| wire == field)
                .map_or(field.as_str(), |(_, public)| public);
            let shown = tool.input_schema["properties"].get(public).is_some();
            assert_ne!(shown, hidden.contains(&field.as_str()), "{name}.{field}");
        }
        let unknown = hidden
            .iter()
            .chain(renames.iter().map(|(wire, _)| wire))
            .find(|field| request["properties"].get(**field).is_none());
        assert_eq!(unknown, None, "{name}");
    }
}

#[test]
fn external_project_updates_accept_settings_but_do_not_accept_directory_changes() {
    let known = |args: Value| {
        check_arguments("update_project", args.as_object().expect("arguments")).is_ok()
    };

    assert!(known(json!({
        "project": "project-1",
        "name": "Renamed project",
        "base_versions": { "name": 1 },
    })));
    for (field, value) in [
        ("path", host_path("/projects/new")),
        ("move_from", host_path("/projects/old")),
        ("migration_check", "empty".to_owned()),
    ] {
        assert!(
            !known(json!({ "project": "project-1", field: value })),
            "{field}"
        );
    }
}

#[test]
fn every_tool_that_can_ask_for_confirmation_says_so() {
    for tool in catalogue::list() {
        if needs_review(&tool.name) {
            let told = tool.description.as_deref().unwrap_or_default();
            assert!(told.contains("confirmation first"), "{}: {told}", tool.name);
        }
    }
}
