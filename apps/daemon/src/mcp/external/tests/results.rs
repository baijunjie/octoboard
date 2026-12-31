//! The one shape of what the tools answer: no control event, a change `status: done` with what it
//! made or changed as the matching read describes it, and a refusal as `error`.

use super::support::{answer, ask_questions, id_of, permission, prompted, tool};
use crate::mcp::test_support::peer_state;
use crate::protocol::{AgentId, ExtensionMarketplace, GitActivity, GitStatus, SessionStatus};
use crate::state::AppState;
use crate::test_support::{
    app_state, offer_models, workspace_with_project_and_accounts, ScratchDir,
};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;

/// Neither a control event's envelope nor, in what it names, a record's wire id.
fn assert_no_envelope(result: &Value) {
    assert!(result.get("type").is_none(), "{result}");
    assert!(result.get("id").is_none(), "{result}");
    for value in result.as_object().unwrap().values() {
        for record in value
            .as_array()
            .map_or(std::slice::from_ref(value), Vec::as_slice)
        {
            assert!(record.get("id").is_none(), "{result}");
        }
    }
}

async fn read(state: &Arc<AppState>, name: &str, arguments: Value) -> Value {
    let result = tool(state, name, arguments)
        .await
        .unwrap_or_else(|err| panic!("{name}: {err}"));
    assert_no_envelope(&result);
    result
}

/// The answer to a change, which says it was done.
async fn done(state: &Arc<AppState>, name: &str, arguments: Value) -> Value {
    let result = read(state, name, arguments).await;
    assert_eq!(result["status"], "done", "{name}: {result}");
    result
}

/// The answer to a call that is confirmed first.
async fn confirmed(state: &Arc<AppState>, name: &str, arguments: Value) -> Value {
    let asked = read(state, name, arguments).await;
    assert_eq!(asked["status"], "confirmation_required", "{name}: {asked}");
    let id = id_of(&asked["action"]);
    let result = answer(state, &id, "confirm")
        .await
        .unwrap_or_else(|err| panic!("{name}: {err}"));
    assert_no_envelope(&result);
    assert_eq!(result["status"], "done", "{name}: {result}");
    result
}

/// The entry of `collection` in the read `name` whose `key` is `id`.
async fn entry(
    state: &Arc<AppState>,
    name: &str,
    arguments: Value,
    collection: &str,
    key: &str,
    id: &Value,
) -> Value {
    let listed = read(state, name, arguments).await;
    listed[collection]
        .as_array()
        .unwrap_or_else(|| panic!("{name}: no {collection} in {listed}"))
        .iter()
        .find(|entry| entry[key] == *id)
        .unwrap_or_else(|| panic!("{name}: {id} is not in {listed}"))
        .clone()
}

fn text_of(value: &Value) -> &str {
    value
        .as_str()
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| panic!("an id: {value}"))
}

fn scratch_folder(dir: &ScratchDir, name: &str, files: &[(&str, &str)]) -> String {
    let folder = dir.join(name);
    for (path, content) in files {
        let path = folder.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }
    std::fs::create_dir_all(&folder).unwrap();
    folder.to_string_lossy().into_owned()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_workspace_project_task_and_memory_entry_are_returned_under_their_own_ids() {
    let (state, dir) = app_state("external-results-records");
    let state = &state;

    // Two of each under one name, so that only the operation itself can tell which is which.
    let mut workspaces = Vec::new();
    for prompt in ["First", "Second"] {
        let created = done(
            state,
            "create_workspace",
            json!({ "name": "Notes", "default_agent": "claude", "hub_session_prompt": prompt }),
        )
        .await;
        let id = text_of(&created["workspace"]["workspace"]).to_owned();
        let reread = read(state, "get_workspace", json!({ "workspace": id })).await;
        assert_eq!(created["workspace"], reread);
        assert_eq!(reread["hub_session_prompt"], prompt);
        workspaces.push(id);
    }
    assert_ne!(workspaces[0], workspaces[1]);
    let workspace = workspaces[1].clone();

    let mut projects = Vec::new();
    for (folder, description) in [("one", "First"), ("two", "Second")] {
        let added = done(
            state,
            "add_project",
            json!({
                "workspace": workspace,
                "source": "local",
                "path": scratch_folder(&dir, folder, &[]),
                "name": "Same",
                "description": description,
                "detect_default_agent": false,
            }),
        )
        .await;
        let [made] = added["projects"].as_array().unwrap().as_slice() else {
            panic!("one project: {added}");
        };
        let id = text_of(&made["project"]).to_owned();
        let reread = read(state, "get_project", json!({ "project": id })).await;
        assert_eq!(*made, reread);
        assert_eq!(reread["description"], description);
        projects.push(id);
    }
    assert_ne!(projects[0], projects[1]);

    let updated = done(
        state,
        "update_workspace",
        json!({ "workspace": workspace, "name": "Renamed" }),
    )
    .await;
    let reread = read(state, "get_workspace", json!({ "workspace": workspace })).await;
    assert_eq!(updated["workspace"], reread);
    let updated = done(
        state,
        "update_project",
        json!({ "project": projects[0], "name": "Renamed" }),
    )
    .await;
    let reread = read(state, "get_project", json!({ "project": projects[0] })).await;
    assert_eq!(updated["project"], reread);

    let mut tasks = Vec::new();
    for prompt in ["first check", "second check"] {
        let created = done(
            state,
            "create_scheduled_task",
            json!({ "workspace": workspace, "prompt": prompt, "schedule": { "kind": "manual" } }),
        )
        .await;
        let id = created["task"]["task"].clone();
        text_of(&id);
        let listed = entry(
            state,
            "list_scheduled_tasks",
            json!({}),
            "tasks",
            "task",
            &id,
        )
        .await;
        assert_eq!(created["task"], listed);
        assert_eq!(listed["prompt"], prompt);
        assert_eq!(listed["workspace"], workspace.as_str());
        tasks.push(id);
    }
    assert_ne!(tasks[0], tasks[1]);
    for (name, arguments) in [
        (
            "update_scheduled_task",
            json!({ "task": tasks[0], "prompt": "another check" }),
        ),
        (
            "set_scheduled_task_enabled",
            json!({ "task": tasks[0], "enabled": false }),
        ),
    ] {
        let changed = done(state, name, arguments).await;
        let listed = entry(
            state,
            "list_scheduled_tasks",
            json!({}),
            "tasks",
            "task",
            &tasks[0],
        )
        .await;
        assert_eq!(changed["task"], listed, "{name}");
    }

    let mut memories = Vec::new();
    for content in ["First", "Second"] {
        let saved = done(
            state,
            "save_memory",
            json!({ "workspace": workspace, "summary": "Same", "content": content }),
        )
        .await;
        let id = text_of(&saved["memory"]["memory"]).to_owned();
        let reread = read(
            state,
            "read_memory",
            json!({ "workspace": workspace, "memory": id }),
        )
        .await;
        assert_eq!(saved["memory"], reread["memory"]);
        assert_eq!(reread["memory"]["content"], content);
        memories.push(id);
    }
    assert_ne!(memories[0], memories[1]);

    let settings = done(
        state,
        "update_settings",
        json!({ "notify_session_waiting": false }),
    )
    .await;
    let reread = read(state, "get_settings", json!({})).await;
    assert_eq!(settings["settings"], reread["settings"]);

    // A removal answers the id under its noun.
    for (name, arguments, noun, id) in [
        (
            "delete_scheduled_task",
            json!({ "task": tasks[1] }),
            "task",
            tasks[1].clone(),
        ),
        (
            "delete_memory",
            json!({ "workspace": workspace, "memory": memories[1] }),
            "memory",
            json!(memories[1]),
        ),
        (
            "delete_project",
            json!({ "project": projects[1] }),
            "project",
            json!(projects[1]),
        ),
        (
            "delete_workspace",
            json!({ "workspace": workspaces[0] }),
            "workspace",
            json!(workspaces[0]),
        ),
    ] {
        let removed = confirmed(state, name, arguments).await;
        assert_eq!(removed, json!({ "status": "done", noun: id }), "{name}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn library_changes_answer_the_extension_or_marketplace_as_its_list_has_it() {
    let (state, dir) = app_state("external-results-library");
    let state = &state;
    let listed = |id: Value| async move {
        entry(
            state,
            "list_extensions",
            json!({}),
            "extensions",
            "extension",
            &id,
        )
        .await
    };
    let market = |id: Value| async move {
        entry(
            state,
            "list_extension_marketplaces",
            json!({}),
            "marketplaces",
            "marketplace",
            &id,
        )
        .await
    };

    let created = done(
        state,
        "create_connector",
        json!({
            "name": "docs",
            "server": {
                "type": "remote",
                "url": "https://example.test/mcp",
                "transport": "streamable_http",
            },
        }),
    )
    .await;
    let connector = created["extension"]["extension"].clone();
    text_of(&connector);
    let entry_now = listed(connector.clone()).await;
    assert_eq!(created["extension"], entry_now);
    assert_eq!(entry_now["name"], "docs");
    for (name, arguments) in [
        (
            "update_connector",
            json!({ "extension": connector, "description": "Reference pages" }),
        ),
        (
            "set_extension_enabled",
            json!({ "extension": connector, "enabled": false }),
        ),
    ] {
        let changed = done(state, name, arguments).await;
        assert_eq!(
            changed["extension"],
            listed(connector.clone()).await,
            "{name}"
        );
    }

    let skill = scratch_folder(
        &dir,
        "pdf-tools",
        &[(
            "SKILL.md",
            "---\nname: pdf-tools\ndescription: Reads PDFs.\n---\nRead the PDF.\n",
        )],
    );
    let imported = done(state, "import_extension", json!({ "path": skill })).await;
    let package = imported["extension"]["extension"].clone();
    text_of(&package);
    assert_ne!(package, connector);
    assert_eq!(imported["extension"], listed(package.clone()).await);

    let source = scratch_folder(
        &dir,
        "market",
        &[
            (
                ".claude-plugin/marketplace.json",
                r#"{"name":"team-tools","owner":{"name":"t"},"plugins":[{"name":"kit","source":"./plugins/kit"}]}"#,
            ),
            (
                "plugins/kit/.claude-plugin/plugin.json",
                r#"{"name":"kit","version":"1.0.0","description":"Helpers."}"#,
            ),
            (
                "plugins/kit/skills/review/SKILL.md",
                "---\nname: review\n---\nReview.\n",
            ),
        ],
    );
    let added = done(
        state,
        "add_extension_marketplace",
        json!({ "source": source }),
    )
    .await;
    let marketplace = added["marketplace"]["marketplace"].clone();
    text_of(&marketplace);
    assert_eq!(added["marketplace"], market(marketplace.clone()).await);
    let plugins = read(
        state,
        "list_marketplace_plugins",
        json!({ "marketplace": marketplace }),
    )
    .await;
    assert!(plugins.to_string().contains("\"kit\""), "{plugins}");
    let refreshed = done(
        state,
        "refresh_extension_marketplace",
        json!({ "marketplace": marketplace }),
    )
    .await;
    assert_eq!(refreshed["marketplace"], market(marketplace.clone()).await);
    let installed = done(
        state,
        "install_marketplace_plugin",
        json!({ "marketplace": marketplace, "plugin": "kit" }),
    )
    .await;
    let plugin = installed["extension"]["extension"].clone();
    text_of(&plugin);
    assert_eq!(installed["extension"], listed(plugin.clone()).await);

    for (name, arguments, noun, id) in [
        (
            "delete_extension",
            json!({ "extension": package }),
            "extension",
            package.clone(),
        ),
        (
            "remove_extension_marketplace",
            json!({ "marketplace": marketplace }),
            "marketplace",
            marketplace.clone(),
        ),
    ] {
        let removed = confirmed(state, name, arguments).await;
        assert_eq!(removed, json!({ "status": "done", noun: id }), "{name}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_change_answers_the_session_as_the_reads_describe_it() {
    let (state, _dir) = peer_state("external-results-session");
    let state = &state;
    let mut record = state.session_record("mine").unwrap();
    record.agent_session_id = Some("conversation-1".to_string());
    state.save_session(&record).unwrap();
    let _live = prompted(state, "mine", permission());
    ask_questions(state, "set-1", "mine");
    let listed = || async {
        entry(
            state,
            "list_sessions",
            json!({ "status": "any" }),
            "sessions",
            "session",
            &json!("mine"),
        )
        .await
    };

    for (name, arguments) in [
        (
            "rename_session",
            json!({ "session": "mine", "title": "Renamed" }),
        ),
        (
            "set_session_pinned",
            json!({ "session": "mine", "pinned": true }),
        ),
    ] {
        let changed = done(state, name, arguments).await;
        assert_eq!(changed["session"], listed().await, "{name}");
    }

    let entry = listed().await;
    let read = read(state, "get_session", json!({ "session": "mine" })).await;
    for described in [&entry, &read] {
        assert_eq!(
            described["pending_actions"].as_array().unwrap().len(),
            2,
            "{described}"
        );
        assert_eq!(described["conversation"], "conversation-1", "{described}");
        for wire in ["agent_session_id", "interaction", "pending_question_set"] {
            assert!(described.get(wire).is_none(), "{wire}: {described}");
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_model_change_answers_the_session_and_what_became_of_it() {
    let (state, _dir) = peer_state("external-results-model");
    let state = &state;
    let mut record = state.session_record("mine").unwrap();
    record.agent = AgentId::TEST;
    record.status = SessionStatus::Interrupted;
    state.save_session(&record).unwrap();
    offer_models(state, AgentId::TEST, &[("test-model", &[])]);

    let changed = done(
        state,
        "set_session_model",
        json!({ "session": "mine", "model": "test-model" }),
    )
    .await;
    assert!(!changed["outcome"].is_null(), "{changed}");
    let listed = entry(
        state,
        "list_sessions",
        json!({ "status": "any" }),
        "sessions",
        "session",
        &json!("mine"),
    )
    .await;
    assert_eq!(changed["session"], listed);
    assert_eq!(listed["model"], "test-model");
}

/// The error of a refusal, which holds nothing else.
async fn refused(state: &Arc<AppState>, name: &str, arguments: Value) -> Value {
    let refused = tool(state, name, arguments).await.expect_err(name);
    let refused: Value = serde_json::from_str(&refused.to_string()).unwrap();
    assert_eq!(
        refused.as_object().unwrap().keys().collect::<Vec<_>>(),
        ["error"],
        "{name}: {refused}"
    );
    refused["error"].clone()
}

fn keys(error: &Value) -> Vec<&str> {
    let mut keys: Vec<&str> = error
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    keys
}

#[tokio::test]
async fn a_refusal_is_an_error_with_a_code_only_where_there_is_one() {
    let (state, _dir) = peer_state("external-results-errors");
    let state = &state;

    let coded = refused(state, "get_session", json!({ "session": "none" })).await;
    assert_eq!(keys(&coded), ["code", "message", "params"]);
    assert_eq!(coded["code"], "unknown_session");
    assert_eq!(coded["params"]["session"], "none");

    for (name, arguments, named) in [
        ("send_message", json!({ "session": "mine" }), "`text`"),
        ("list_workspaces", json!({ "bogus": 1 }), "`bogus`"),
        ("answer_pending_action", json!({}), "`action_id`"),
    ] {
        let uncoded = refused(state, name, arguments).await;
        assert_eq!(keys(&uncoded), ["message"], "{name}: {uncoded}");
        assert!(
            uncoded["message"].as_str().unwrap().contains(named),
            "{name}: {uncoded}"
        );
    }

    // The tools that answering one way replaced are unknown like any other.
    for name in [
        "no_such_tool",
        "answer_session_request",
        "answer_interaction",
        "submit_question_set",
        "list_session_requests",
        "get_question_set",
    ] {
        let unknown = refused(state, name, json!({})).await;
        assert!(
            unknown["message"].as_str().unwrap().contains(name),
            "{unknown}"
        );
    }
}

#[tokio::test]
async fn the_wires_names_and_the_windows_fields_are_refused_as_unknown() {
    let (state, _dir) = peer_state("external-results-wire-names");
    let state = &state;
    let before = (
        state.store.list_sessions().unwrap().len(),
        state.store.list_projects().unwrap().len(),
    );
    for (name, argument, value) in [
        ("open_session", "workspace_id", json!("workspace-1")),
        ("open_session", "project_id", json!("project-3")),
        ("open_session", "bound_to", json!("mine")),
        ("open_session", "task", json!("Start")),
        ("open_session", "resume_agent_session_id", json!("c")),
        ("open_session", "terminal_appearance", json!({})),
        ("open_session", "default_title", json!("Title")),
        ("add_project", "workspace_id", json!("workspace-1")),
        ("create_scheduled_task", "project_id", json!("project-3")),
        ("archive_session", "keep_process_ids", json!([])),
        ("delete_session", "keep", json!([])),
        ("delete_project", "inspection", json!("token")),
        ("delete_project", "expected_path", json!("/elsewhere")),
        ("update_project", "path", json!("/elsewhere")),
        ("set_session_model", "reapply", json!(true)),
    ] {
        let mut arguments = json!({});
        arguments[argument] = value;
        let error = refused(state, name, arguments).await;
        assert!(
            error["message"]
                .as_str()
                .unwrap()
                .contains(&format!("`{argument}`")),
            "{name}: {error}"
        );
    }
    assert_eq!(
        (
            state.store.list_sessions().unwrap().len(),
            state.store.list_projects().unwrap().len(),
        ),
        before
    );
}

#[tokio::test]
async fn a_project_answered_by_a_change_or_a_failed_clone_carries_no_credentials() {
    let (state, dir) = workspace_with_project_and_accounts("external-results-masked");
    let state = &state;
    let address = "https://fixture-user:fixture-secret@127.0.0.1:1/repository.git";
    state
        .store
        .set_project_remote_url("project-1", Some(address))
        .unwrap();
    state.publish_git_status(GitStatus {
        project: "project-1".into(),
        repository: true,
        branch: Some("main".into()),
        detached: false,
        upstream: Some("origin/main".into()),
        ahead: 0,
        behind: 0,
        activity: GitActivity::Idle,
        error: Some(format!("fatal: unable to access '{address}': refused")),
        error_code: None,
    });

    let changed = done(
        state,
        "update_project",
        json!({ "project": "project-1", "name": "Renamed" }),
    )
    .await;
    let reread = read(state, "get_project", json!({ "project": "project-1" })).await;
    for result in [&changed, &reread] {
        let shown = result.to_string();
        assert!(shown.contains("127.0.0.1"), "{shown}");
        assert!(!shown.contains("fixture-secret"), "{shown}");
    }

    // Nothing listens on port 1, so the clone fails on this machine.
    let error = refused(
        state,
        "add_project",
        json!({
            "workspace": "workspace-1",
            "source": "git",
            "remote_url": address,
            "path": Path::new(&dir.join("clone")),
        }),
    )
    .await;
    assert!(!error.to_string().contains("fixture-secret"), "{error}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_marketplaces_source_carries_no_credentials() {
    let (state, _dir) = app_state("external-results-marketplace-masked");
    let state = &state;
    // Nothing listens on port 1, so reading the catalogue fails on this machine.
    let address = "https://fixture-user:fixture-secret@127.0.0.1:1/market.git";

    let error = refused(
        state,
        "add_extension_marketplace",
        json!({ "source": address }),
    )
    .await;
    assert!(error.to_string().contains("127.0.0.1"), "{error}");
    assert!(!error.to_string().contains("fixture-secret"), "{error}");

    state
        .store
        .insert_extension_marketplace(&ExtensionMarketplace {
            id: "market-1".into(),
            name: "team-tools".into(),
            format: AgentId::CLAUDE,
            source: address.into(),
            revision: None,
            refreshed_at: 0,
            created_at: 0,
        })
        .unwrap();
    let listed = read(state, "list_extension_marketplaces", json!({})).await;
    assert_eq!(
        listed["marketplaces"][0]["source"],
        "https://127.0.0.1:1/market.git"
    );

    let error = refused(
        state,
        "refresh_extension_marketplace",
        json!({ "marketplace": "market-1" }),
    )
    .await;
    assert!(!error.to_string().contains("fixture-secret"), "{error}");
    assert_ne!(error["code"], "unknown_extension_marketplace", "{error}");
    let stored = state
        .store
        .require_extension_marketplace("market-1")
        .unwrap();
    assert_eq!(stored.source, address);

    let removed = confirmed(
        state,
        "remove_extension_marketplace",
        json!({ "marketplace": "market-1" }),
    )
    .await;
    assert_eq!(removed["marketplace"], "market-1");
}
