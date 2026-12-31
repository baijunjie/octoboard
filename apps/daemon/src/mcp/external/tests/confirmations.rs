//! The queue of confirmations a connector's guarded calls wait in: what is held back, and what
//! answering one does.

use super::settings;
use super::support::{
    actions, answer, choice_ids, gone, id_of, one_of, only, refusal, takes_only, tool, PROMPTLY,
};
use crate::coordinator::memory::place_of;
use crate::coordinator::projects::{update_project_checked, ProjectChanges};
use crate::mcp::external::confirmations::{self, Answered};
use crate::mcp::external::tools;
use crate::mcp::test_support::{account, hub_session, project_session, with_status, workspace};
use crate::protocol::{
    AgentId, ExtensionKind, ExtensionMarketplace, ExtensionOrigin, ExtensionPackage,
    MessageSegment, QueuedMessage, QueuedMessageState, QueuedMode, RequestBody, Session,
    SessionStatus, Workspace,
};
use crate::state::AppState;
use crate::test_support::{app_state, insert_project_with_id, running, ScratchDir};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::time::Duration;

/// How long a confirmation waits, as the connector is promised.
const STATED_LIFETIME: Duration = crate::mcp::external::confirmations::LIFETIME;

pub(super) struct Fixture {
    pub(super) state: Arc<AppState>,
    pub(super) dir: ScratchDir,
    pub(super) task: String,
    pub(super) memory: String,
}

/// The sessions of `peer_state`'s workspace, with every directory in the scratch one, so that a
/// removal reaches nothing else.
pub(super) fn scratch_state(name: &str) -> (Arc<AppState>, ScratchDir) {
    let (state, dir) = app_state(name);
    let workdir = dir.join("workdir");
    std::fs::create_dir_all(&workdir).unwrap();
    state
        .store
        .insert_workspace(&Workspace {
            workdir: workdir.to_string_lossy().into_owned(),
            ..workspace()
        })
        .unwrap();
    for id in ["project-1", "project-3"] {
        let path = dir.join(id);
        std::fs::create_dir_all(&path).unwrap();
        std::fs::write(path.join("kept.txt"), "the user's file").unwrap();
        insert_project_with_id(&state, id, &path);
    }
    let mut archived_below = project_session("archived-of-a", "workspace-1", Some("a"));
    archived_below.status = SessionStatus::Archived;
    for session in [
        hub_session("a"),
        project_session("of-a", "workspace-1", Some("a")),
        project_session("loose", "workspace-1", None),
        archived_below,
        project_session("starter", "workspace-1", None),
        project_session("mine", "workspace-1", Some("starter")),
        Session {
            project_id: Some("project-3".to_string()),
            ..project_session("other-project", "workspace-1", None)
        },
    ] {
        state.store.insert_session(&session).unwrap();
    }
    (state, dir)
}

/// [`scratch_state`] with one of each thing a guarded call removes.
pub(super) async fn fixture(name: &str) -> Fixture {
    let (state, dir) = scratch_state(name);
    state
        .store
        .insert_account(&account(
            "claude-b",
            AgentId::CLAUDE,
            "Second",
            dir.join("claude-b").to_string_lossy().into_owned(),
        ))
        .unwrap();
    state
        .store
        .insert_extension(&ExtensionPackage {
            id: "package-1".into(),
            kind: ExtensionKind::Skill,
            origin: ExtensionOrigin::Import,
            name: "release-notes".into(),
            description: Some("Writes release notes".into()),
            skills: Vec::new(),
            version: None,
            auto_update: false,
            enabled: true,
            servers: Vec::new(),
            disabled_skills: Vec::new(),
            disabled_servers: Vec::new(),
            created_at: 1,
            current_version: String::new(),
            versions: Vec::new(),
            connector: None,
            connector_revision: None,
            connector_sign_in: None,
            connector_missing_variables: Vec::new(),
            overridden_by: Vec::new(),
            connection: None,
            plugin_servers: Vec::new(),
            marketplace: None,
            marketplace_name: None,
        })
        .unwrap();
    state
        .store
        .insert_extension_marketplace(&ExtensionMarketplace {
            id: "market-1".into(),
            name: "team-plugins".into(),
            format: AgentId::CLAUDE,
            source: "https://fixture-user:fixture-secret@example.test/plugins.git".into(),
            revision: None,
            refreshed_at: 1,
            created_at: 1,
        })
        .unwrap();
    tool(
        &state,
        "create_scheduled_task",
        json!({
            "workspace": "workspace-1",
            "project": "project-1",
            "prompt": "Nightly dependency check",
            "schedule": { "kind": "manual" },
        }),
    )
    .await
    .unwrap();
    let task = state.store.list_scheduled_tasks().unwrap()[0].id.clone();
    save_memory(&state, "Release on Fridays").await;
    let memory = memory_ids(&state).remove(0);
    Fixture {
        state,
        dir,
        task,
        memory,
    }
}

pub(super) async fn save_memory(state: &Arc<AppState>, summary: &str) {
    tool(
        state,
        "save_memory",
        json!({ "project": "project-1", "summary": summary, "content": summary }),
    )
    .await
    .unwrap();
}

fn memory_ids(state: &AppState) -> Vec<String> {
    let project = state.store.require_project("project-1").unwrap();
    state
        .store
        .memory_index(&place_of(&project))
        .unwrap()
        .into_iter()
        .map(|entry| entry.id)
        .collect()
}

/// Everything a guarded call could change.
fn stored(state: &AppState) -> Value {
    let mut sessions = state.store.list_sessions().unwrap();
    sessions.sort_by(|a, b| a.id.cmp(&b.id));
    let project = state.store.get_project("project-1").unwrap();
    let memory = project.map(|project| state.store.memory_index(&place_of(&project)).unwrap());
    json!({
        "sessions": sessions,
        "workspaces": state.store.list_workspaces().unwrap(),
        "projects": state.store.list_projects().unwrap(),
        "tasks": state.store.list_scheduled_tasks().unwrap(),
        "memory": memory,
        "extensions": state.store.list_extensions().unwrap(),
        "marketplaces": state.store.list_extension_marketplaces().unwrap(),
        "settings": state.store.get_settings().unwrap(),
    })
}

fn guarded(fixture: &Fixture) -> Vec<(&'static str, Value)> {
    vec![
        ("delete_scheduled_task", json!({ "task": fixture.task })),
        (
            "delete_memory",
            json!({ "project": "project-1", "memory": fixture.memory }),
        ),
        ("delete_extension", json!({ "extension": "package-1" })),
        (
            "remove_extension_marketplace",
            json!({ "marketplace": "market-1" }),
        ),
        ("update_settings", json!({ "auto_approve_handoffs": true })),
        ("release_session", json!({ "session": "mine" })),
        ("delete_session", json!({ "session": "archived-of-a" })),
        ("delete_project", json!({ "project": "project-1" })),
        ("delete_workspace", json!({ "workspace": "workspace-1" })),
        ("archive_session", json!({ "session": "starter" })),
        (
            "switch_session_account",
            json!({ "session": "loose", "account": "claude-b" }),
        ),
        (
            "handoff_session",
            json!({ "session": "loose", "agent": "codex" }),
        ),
        // Last: it has its owner running, which refuses the removals above it.
        ("bind_session", json!({ "session": "loose", "owner": "a" })),
    ]
}

/// The confirmation a guarded call was answered with, after checking that it says nothing ran.
pub(super) async fn asked(state: &Arc<AppState>, name: &str, arguments: Value) -> Value {
    let answer = tool(state, name, arguments)
        .await
        .unwrap_or_else(|err| panic!("{name}: {err}"));
    assert_eq!(
        answer["status"], "confirmation_required",
        "{name}: {answer}"
    );
    assert_eq!(answer["executed"], false, "{name}");
    answer["action"].clone()
}

#[tokio::test]
async fn a_guarded_call_does_nothing_until_answered_and_cancelling_leaves_it_so() {
    let fixture = fixture("external-confirm-held").await;
    let state = &fixture.state;
    let before = stored(state);
    for (name, arguments) in guarded(&fixture) {
        // Only a running session takes another over.
        let _owner = (name == "bind_session").then(|| running(state, "a"));
        let action = asked(state, name, arguments).await;
        assert_eq!(action["kind"], "confirmation", "{name}");
        assert_eq!(action["tool"], name);
        assert_eq!(choice_ids(&action), ["confirm", "cancel"], "{name}");
        assert_eq!(only(state, "confirmation").await, action, "{name}");
        takes_only(
            state,
            &id_of(&action),
            &["choice"],
            json!({ "choice": "cancel" }),
        )
        .await;
        assert_eq!(stored(state), before, "{name}");

        let id = id_of(&action);
        let cancelled = answer(state, &id, "cancel").await.unwrap();
        assert_eq!(cancelled["executed"], false, "{name}");
        assert!(actions(state).await.is_empty(), "{name}");
        gone(answer(state, &id, "confirm").await);
        assert_eq!(stored(state), before, "{name}");
    }
}

/// Whether a confirmed call has been carried out.
type Carried = fn(&AppState) -> bool;

/// A handoff and an account switch are left out: carrying them out launches an agent.
#[tokio::test(flavor = "multi_thread")]
async fn a_confirmed_call_is_carried_out_once() {
    let calls: [(&str, Carried); 11] = [
        ("delete_scheduled_task", |state| {
            state.store.list_scheduled_tasks().unwrap().is_empty()
        }),
        ("delete_memory", |state| memory_ids(state).is_empty()),
        ("delete_extension", |state| {
            state.store.list_extensions().unwrap().is_empty()
        }),
        ("remove_extension_marketplace", |state| {
            state
                .store
                .list_extension_marketplaces()
                .unwrap()
                .is_empty()
        }),
        ("update_settings", |state| {
            state.store.get_settings().unwrap().auto_approve_handoffs
        }),
        ("release_session", |state| {
            state.session_record("mine").unwrap().bound_to.is_none()
        }),
        ("bind_session", |state| {
            state.session_record("loose").unwrap().bound_to.as_deref() == Some("a")
        }),
        ("delete_session", |state| {
            state.store.get_session("archived-of-a").unwrap().is_none()
        }),
        ("delete_project", |state| {
            state.store.get_project("project-1").unwrap().is_none()
        }),
        ("delete_workspace", |state| {
            state.store.get_workspace("workspace-1").unwrap().is_none()
        }),
        ("archive_session", |state| {
            ["starter", "mine"]
                .iter()
                .all(|id| state.session_record(id).unwrap().status == SessionStatus::Archived)
        }),
    ];
    for (name, done) in calls {
        let fixture = fixture(&format!("external-confirm-run-{name}")).await;
        let state = &fixture.state;
        let (_, arguments) = guarded(&fixture)
            .into_iter()
            .find(|(tool, _)| *tool == name)
            .unwrap();
        // Only a running session takes another over.
        let _owner = (name == "bind_session").then(|| running(state, "a"));
        let id = id_of(&asked(state, name, arguments).await);
        assert!(!done(state), "{name}");
        let (first, second) =
            tokio::join!(answer(state, &id, "confirm"), answer(state, &id, "confirm"));
        let ran = one_of([first, second]);
        assert_eq!(ran["status"], "done", "{name}: {ran}");
        assert!(done(state), "{name}");
        assert!(actions(state).await.is_empty(), "{name}");
        gone(answer(state, &id, "confirm").await);
        // Only the user's own files are never touched by a removal that does not ask for it.
        assert!(fixture.dir.join("project-1/kept.txt").exists(), "{name}");
    }
}

/// The queued message `id` of session `session`, which nothing dispatches without a process.
pub(super) fn queue(state: &AppState, session: &str, id: &str) {
    state
        .composer_add(
            session,
            QueuedMessage {
                id: id.into(),
                segments: vec![MessageSegment::Text {
                    text: "And then the changelog".into(),
                }],
                command: false,
                mode: QueuedMode::Manual,
                state: QueuedMessageState::Waiting,
                failure: None,
                created_at: 1,
                wait: None,
            },
            Vec::new(),
        )
        .unwrap();
}

pub(super) fn background_task(state: &Arc<AppState>, session: &str) {
    let task = serde_json::from_value(json!({
        "id": "task-1",
        "description": "serve the preview",
        "command": "serve https://fixture-user:fixture-secret@example.test/site",
    }))
    .unwrap();
    state.apply_background_tasks_change(
        session,
        crate::hooks::BackgroundTasksChange::Replace(vec![task]),
    );
}

pub(super) fn archived(state: &AppState, id: &str) -> bool {
    state.session_record(id).unwrap().status == SessionStatus::Archived
}

#[tokio::test]
async fn a_new_effect_between_asking_and_confirming_asks_again() {
    #[derive(Debug, Clone, Copy)]
    enum Since {
        QueuedMessage,
        Busy,
        SessionBelow,
        MemoryEntry,
        ProjectSession,
        WorkspaceProject,
    }
    use Since::*;
    for since in [
        QueuedMessage,
        Busy,
        SessionBelow,
        MemoryEntry,
        ProjectSession,
        WorkspaceProject,
    ] {
        let case = format!("{since:?}");
        let fixture = fixture("external-confirm-changed").await;
        let state = &fixture.state;
        let (name, arguments) = match since {
            QueuedMessage | Busy => {
                queue(state, "loose", "q1");
                ("archive_session", json!({ "session": "loose" }))
            }
            SessionBelow => ("archive_session", json!({ "session": "starter" })),
            MemoryEntry => (
                "delete_project",
                json!({ "project": "project-1", "delete_memory": true }),
            ),
            ProjectSession => ("delete_project", json!({ "project": "project-3" })),
            WorkspaceProject => ("delete_workspace", json!({ "workspace": "workspace-1" })),
        };
        let first = id_of(&asked(state, name, arguments).await);
        match since {
            QueuedMessage => queue(state, "loose", "q2"),
            Busy => with_status(state, "loose", SessionStatus::Working),
            SessionBelow => state
                .store
                .set_binding(
                    "loose",
                    None,
                    "starter",
                    crate::protocol::Role::Worker,
                    false,
                    false,
                )
                .map(|bound| assert!(bound.is_some()))
                .unwrap(),
            MemoryEntry => save_memory(state, "Tag every release").await,
            ProjectSession => {
                let mut added = state.session_record("other-project").unwrap();
                added.id = "another".into();
                state.store.insert_session(&added).unwrap();
            }
            WorkspaceProject => {
                let mut added = state.store.require_project("project-3").unwrap();
                added.id = "project-4".into();
                added.name = "project-4".into();
                added.path = fixture.dir.join("project-4").to_string_lossy().into_owned();
                state.store.insert_project(&added).unwrap();
            }
        }
        let before = stored(state);

        let again = answer(state, &first, "confirm").await.unwrap();
        assert_eq!(again["status"], "confirmation_required", "{case}: {again}");
        assert_eq!(again["changed"], true, "{case}");
        assert_eq!(again["executed"], false, "{case}");
        assert_eq!(stored(state), before, "{case}");
        let second = id_of(&again["action"]);
        assert_ne!(second, first, "{case}");
        gone(answer(state, &first, "confirm").await);
        assert_eq!(id_of(&only(state, "confirmation").await), second, "{case}");

        let done = answer(state, &second, "confirm").await.unwrap();
        assert_eq!(done["status"], "done", "{case}: {done}");
        assert_ne!(stored(state), before, "{case}");
    }
}

#[tokio::test]
async fn fewer_effects_than_shown_are_carried_out() {
    let fixture = fixture("external-confirm-fewer").await;
    let state = &fixture.state;

    with_status(state, "loose", SessionStatus::Working);
    queue(state, "loose", "q1");
    let id = id_of(&asked(state, "archive_session", json!({ "session": "loose" })).await);
    state.composer_withdraw("loose", "q1", |_| true).unwrap();
    with_status(state, "loose", SessionStatus::Idle);
    assert_eq!(
        answer(state, &id, "confirm").await.unwrap()["status"],
        "done"
    );
    assert!(archived(state, "loose"));

    save_memory(state, "Tag every release").await;
    let id = id_of(
        &asked(
            state,
            "delete_project",
            json!({ "project": "project-1", "delete_memory": true }),
        )
        .await,
    );
    let entry = asked(
        state,
        "delete_memory",
        json!({ "project": "project-1", "memory": fixture.memory }),
    )
    .await;
    answer(state, &id_of(&entry), "confirm").await.unwrap();
    assert_eq!(
        answer(state, &id, "confirm").await.unwrap()["status"],
        "done"
    );
    assert!(state.store.get_project("project-1").unwrap().is_none());
}

#[tokio::test]
async fn calls_the_window_would_not_ask_about_are_carried_out_at_once() {
    let fixture = fixture("external-confirm-direct").await;
    let state = &fixture.state;
    for arguments in [
        json!({ "keep_awake": true }),
        json!({ "auto_approve_handoffs": false }),
    ] {
        let done = tool(state, "update_settings", arguments.clone())
            .await
            .unwrap();
        assert_eq!(done["status"], "done", "{arguments}: {done}");
    }
    assert!(state.store.get_settings().unwrap().keep_awake);

    let on = id_of(
        &asked(
            state,
            "update_settings",
            json!({ "auto_approve_handoffs": true }),
        )
        .await,
    );
    answer(state, &on, "confirm").await.unwrap();
    // On already: nothing is turned on.
    let done = tool(
        state,
        "update_settings",
        json!({ "auto_approve_handoffs": true }),
    )
    .await
    .unwrap();
    assert_eq!(done["status"], "done", "{done}");

    queue(state, "loose", "q1");
    let kept = asked(
        state,
        "delete_session",
        json!({ "session": "loose", "only_if_unused": true }),
    )
    .await;
    answer(state, &id_of(&kept), "cancel").await.unwrap();
    let done = tool(
        state,
        "delete_session",
        json!({ "session": "other-project", "only_if_unused": true }),
    )
    .await
    .unwrap();
    assert_ne!(done["status"], "confirmation_required", "{done}");
    assert!(state.store.get_session("other-project").unwrap().is_none());
    assert!(actions(state).await.is_empty());
}

#[tokio::test]
async fn a_call_that_cannot_be_carried_out_is_refused_at_once() {
    let fixture = fixture("external-confirm-refused").await;
    let state = &fixture.state;
    let before = stored(state);
    for (name, arguments, code) in [
        (
            "archive_session",
            json!({ "session": "none" }),
            "unknown_session",
        ),
        (
            "delete_session",
            json!({ "session": "none" }),
            "unknown_session",
        ),
        (
            "release_session",
            json!({ "session": "none" }),
            "unknown_session",
        ),
        (
            "bind_session",
            json!({ "session": "loose", "owner": "none" }),
            "unknown_session",
        ),
        (
            "bind_session",
            json!({ "session": "loose", "owner": "a" }),
            "owner_cannot_own",
        ),
        (
            "bind_session",
            json!({ "session": "mine", "owner": "a" }),
            "session_already_bound",
        ),
        (
            "bind_session",
            json!({ "session": "a", "owner": "loose" }),
            "hub_session_never_bound",
        ),
        (
            "bind_session",
            json!({ "session": "archived-of-a", "owner": "a" }),
            "session_archived",
        ),
        (
            "delete_project",
            json!({ "project": "none" }),
            "unknown_project",
        ),
        (
            "delete_workspace",
            json!({ "workspace": "none" }),
            "unknown_workspace",
        ),
        (
            "delete_scheduled_task",
            json!({ "task": "none" }),
            "unknown_scheduled_task",
        ),
        (
            "delete_extension",
            json!({ "extension": "none" }),
            "unknown_extension",
        ),
        (
            "remove_extension_marketplace",
            json!({ "marketplace": "none" }),
            "unknown_extension_marketplace",
        ),
        (
            "switch_session_account",
            json!({ "session": "loose", "account": "default" }),
            "session_already_on_account",
        ),
    ] {
        let refused = tool(state, name, arguments)
            .await
            .expect_err(name)
            .to_string();
        let refused: Value = serde_json::from_str(&refused).unwrap_or_else(|_| panic!("{refused}"));
        assert_eq!(refused["error"]["code"], code, "{name}: {refused}");
        assert!(actions(state).await.is_empty(), "{name}");
    }
    assert_eq!(stored(state), before);
}

#[tokio::test]
async fn a_repeated_call_replaces_the_earlier_confirmation_of_the_same_object_alone() {
    let fixture = fixture("external-confirm-replaced").await;
    let state = &fixture.state;
    let first = id_of(&asked(state, "delete_project", json!({ "project": "project-1" })).await);
    let other = id_of(&asked(state, "delete_project", json!({ "project": "project-3" })).await);
    let second = asked(
        state,
        "delete_project",
        json!({ "project": "project-1", "delete_memory": true }),
    )
    .await;
    let second = id_of(&second);
    assert_ne!(second, first);
    let removed = place_of(&state.store.require_project("project-1").unwrap());
    let mut waiting: Vec<String> = actions(state).await.iter().map(id_of).collect();
    waiting.sort();
    let mut expected = vec![other, second.clone()];
    expected.sort();
    assert_eq!(waiting, expected);
    gone(answer(state, &first, "confirm").await);
    assert!(state.store.get_project("project-1").unwrap().is_some());

    answer(state, &second, "confirm").await.unwrap();
    assert!(state.store.get_project("project-1").unwrap().is_none());
    assert!(state.store.memory_index(&removed).unwrap().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_confirmation_expires_after_fifteen_minutes() {
    let fixture = fixture("external-confirm-expiry").await;
    let state = &fixture.state;
    let id = id_of(
        &asked(
            state,
            "delete_scheduled_task",
            json!({ "task": fixture.task }),
        )
        .await,
    );
    tokio::time::advance(STATED_LIFETIME - Duration::from_secs(1)).await;
    assert_eq!(id_of(&only(state, "confirmation").await), id);
    tokio::time::advance(Duration::from_secs(1)).await;
    assert!(actions(state).await.is_empty());
    gone(answer(state, &id, "confirm").await);
    assert_eq!(state.store.list_scheduled_tasks().unwrap().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_confirmation_another_read_drops_as_expired_is_still_announced() {
    let fixture = fixture("external-confirm-pruned").await;
    let state = &fixture.state;
    asked(
        state,
        "delete_scheduled_task",
        json!({ "task": fixture.task }),
    )
    .await;
    // A wait that has read the list and not yet looked when the next entry is due.
    let mut changes = state.external_mcp.confirmations.changes();
    tokio::time::advance(STATED_LIFETIME).await;
    // Another read finds the entry expired and drops it.
    assert!(state.external_mcp.confirmations.list().is_empty());

    tokio::time::timeout(PROMPTLY, changes.next())
        .await
        .expect("the wait is told");
}

#[tokio::test]
async fn confirmations_are_dropped_when_an_application_loses_access() {
    let fixture = fixture("external-confirm-revoked").await;
    let state = &fixture.state;
    let audience = "https://example.test/mcp";
    let (_, token) = crate::mcp::external::issue(state, "Connector", Some(audience)).unwrap();
    for loses in [
        RequestBody::SetExternalMcpTokenInternet {
            token_id: token.clone(),
            audience: audience.into(),
            enabled: false,
        },
        RequestBody::RevokeExternalMcpToken {
            token_id: token.clone(),
        },
        RequestBody::DisableExternalMcpInternet,
        RequestBody::SetExternalMcp { enabled: false },
    ] {
        let id = id_of(
            &asked(
                state,
                "delete_scheduled_task",
                json!({ "task": fixture.task }),
            )
            .await,
        );
        settings(state, loses).await;
        assert!(actions(state).await.is_empty());
        gone(answer(state, &id, "confirm").await);
        assert_eq!(state.store.list_scheduled_tasks().unwrap().len(), 1);
    }
}

#[tokio::test]
async fn a_call_certain_to_be_refused_is_refused_without_asking() {
    let (state, _dir) = scratch_state("external-confirm-certain");
    let used = |id: &str| {
        let mut session = state.session_record(id).unwrap();
        session.has_conversation = true;
        state.save_session(&session).unwrap();
    };
    used("loose");
    let _live = running(&state, "of-a");
    with_status(&state, "starter", SessionStatus::Working);
    let locked = |locked: bool| state.set_session_locked("mine", locked).unwrap();
    locked(true);
    for (name, arguments, code) in [
        (
            "handoff_session",
            json!({ "session": "starter", "agent": "codex" }),
            "session_working",
        ),
        (
            "delete_session",
            json!({ "session": "loose" }),
            "session_not_deletable",
        ),
        (
            "archive_session",
            json!({ "session": "starter" }),
            "session_locked",
        ),
        (
            "delete_workspace",
            json!({ "workspace": "workspace-1" }),
            "session_locked",
        ),
        (
            "delete_project",
            json!({ "project": "project-1" }),
            "session_locked",
        ),
    ] {
        let refused = refusal(tool(&state, name, arguments).await);
        assert_eq!(refused["code"], code, "{name}: {refused}");
    }
    locked(false);
    for (name, arguments, code) in [
        (
            "delete_workspace",
            json!({ "workspace": "workspace-1" }),
            "workspace_has_running_sessions",
        ),
        (
            "delete_project",
            json!({ "project": "project-1" }),
            "project_has_running_sessions",
        ),
    ] {
        let refused = refusal(tool(&state, name, arguments).await);
        assert_eq!(refused["code"], code, "{name}: {refused}");
    }
    assert!(actions(&state).await.is_empty());
}

#[tokio::test]
async fn a_session_that_cannot_be_bound_is_refused_whatever_owner_is_named() {
    let (state, _dir) = scratch_state("external-confirm-bind-ineligible");
    for (session, code) in [
        ("a", "hub_session_never_bound"),
        ("archived-of-a", "session_archived"),
        ("mine", "session_already_bound"),
    ] {
        for owner in ["starter", "no-such-session"] {
            let arguments = json!({ "session": session, "owner": owner });
            let refused = refusal(tool(&state, "bind_session", arguments).await);
            assert_eq!(refused["code"], code, "{session} {owner}: {refused}");
        }
    }
    assert!(actions(&state).await.is_empty());
}

#[tokio::test]
async fn a_claimed_session_is_refused_as_changing_before_its_owner_is_looked_up() {
    let (state, _dir) = scratch_state("external-confirm-bind-claimed");
    let _claim = state.begin_switch("loose").unwrap();
    let arguments = json!({ "session": "loose", "owner": "no-such-session" });
    let refused = refusal(tool(&state, "bind_session", arguments).await);
    assert_eq!(refused["code"], "session_changing", "{refused}");
    assert!(actions(&state).await.is_empty());
}

/// Moves `project-1` with its files to a new directory beside it, and returns both paths.
async fn migrate(state: &Arc<AppState>) -> (String, String) {
    let source = state.store.require_project("project-1").unwrap().path;
    let destination = format!("{source}-moved");
    let changes = ProjectChanges {
        path: Some(Some(destination.clone())),
        move_from: Some(source.clone()),
        migration_check: Some("missing".to_owned()),
        ..Default::default()
    };
    update_project_checked(state, "project-1", changes, &Default::default())
        .await
        .unwrap();
    (source, destination)
}

#[tokio::test]
async fn a_project_migrated_after_its_removal_was_asked_about_is_asked_about_again() {
    let (state, _dir) = scratch_state("external-confirm-migrated");
    for id in ["of-a", "loose", "starter", "mine"] {
        with_status(&state, id, SessionStatus::Interrupted);
    }
    let asked = asked(&state, "delete_project", json!({ "project": "project-1" })).await;
    let (source, destination) = migrate(&state).await;
    assert_eq!(asked["details"]["directory"], source);

    let again = answer(&state, &id_of(&asked), "confirm").await.unwrap();

    assert_eq!(again["changed"], true, "{again}");
    assert_eq!(again["action"]["details"]["directory"], destination);
    assert!(state.store.get_project("project-1").unwrap().is_some());
    answer(&state, &id_of(&again["action"]), "confirm")
        .await
        .unwrap();
    assert!(state.store.get_project("project-1").unwrap().is_none());
}

/// The migration lands after the answer's review, before the removal is carried out.
#[tokio::test]
async fn a_confirmed_removal_is_refused_at_a_directory_it_did_not_show() {
    let (state, _dir) = scratch_state("external-confirm-migrated-late");
    let asked = asked(&state, "delete_project", json!({ "project": "project-1" })).await;
    let Some(Answered::CarryOut(body)) = confirmations::answer(&state, &id_of(&asked), "confirm")
        .await
        .unwrap()
    else {
        panic!("not carried out");
    };
    migrate(&state).await;

    let refused = tools::perform(&state, *body).await.unwrap_err();

    assert!(refused.to_string().contains("in use"), "{refused}");
    assert!(state.store.get_project("project-1").unwrap().is_some());
}

#[tokio::test]
async fn an_operation_on_a_session_of_a_migrating_project_is_refused_without_asking() {
    let (state, _dir) = scratch_state("external-confirm-migrating");
    let project = state.store.require_project("project-1").unwrap();
    let _migrating = state.claim_migration(&project).unwrap();

    let refused = refusal(
        tool(
            &state,
            "switch_session_account",
            json!({ "session": "loose", "account": "default" }),
        )
        .await,
    );

    assert_eq!(refused["code"], "project_location_busy", "{refused}");
    assert!(actions(&state).await.is_empty());
}
