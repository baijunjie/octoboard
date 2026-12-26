use super::*;
use crate::coordinator::handle;
use crate::coordinator::test_support::{
    bound_coordinator, bound_session, status_of, wait_until, workspace, workspace_workdir_in,
};
use crate::hostfs::trash::TrashFailure;
use crate::protocol::{
    error_code, AgentId, CodedError, Event, Origin, Project, ProjectSource, RequestBody, Session,
    SessionKind, SessionStatus,
};
use crate::records;
use crate::state::Deletion;
use crate::store::LOCAL_HOST_ID;
use crate::test_support::bare_session;
use crate::test_support::code_of;
use crate::test_support::{
    hub_session, idle_stand_in, project_session, session_ids, workspace_with_project_and_accounts,
};
use std::collections::HashMap;
use std::path::Path;
use std::time::{Duration, Instant};

/// Only an archived session can be deleted, and the bulk delete takes exactly its scope: a
/// project's archived sessions, or with no project the workspace's own archived hub sessions.
#[test]
fn deleting_sessions_is_limited_to_archived_ones_in_scope() {
    let (state, dir) = crate::test_support::app_state("coordinator-delete-sessions");
    let workdir = workspace_workdir_in(&dir);
    for id in ["workspace-1", "workspace-2"] {
        let mut other = workspace(AgentId::CLAUDE, &workdir);
        other.id = id.to_string();
        state.store.insert_workspace(&other).unwrap();
    }
    state
        .store
        .insert_project(&Project {
            id: "project-1".to_string(),
            workspace_id: "workspace-1".to_string(),
            host_id: LOCAL_HOST_ID.to_string(),
            name: "Project".to_string(),
            path: "/tmp/project-1".to_string(),
            default_agent: None,
            source: ProjectSource::Local,
            remote_url: None,
            accounts: Default::default(),
            launch: Default::default(),
            trust_consent: false,
            pinned: false,
            tags: Vec::new(),
            description: None,
            git_workflow: Default::default(),
            versions: Default::default(),
        })
        .unwrap();
    let add = |id: &str, workspace: &str, kind: SessionKind, project: Option<&str>, status| {
        state
            .store
            .insert_session(&Session {
                workspace_id: workspace.to_string(),
                project_id: project.map(str::to_string),
                host_id: LOCAL_HOST_ID.to_string(),
                title: id.to_string(),
                status,
                ..bare_session(id, kind)
            })
            .unwrap();
    };
    let archived = SessionStatus::Archived;
    add(
        "project-archived",
        "workspace-1",
        SessionKind::Project,
        Some("project-1"),
        archived,
    );
    add(
        "project-idle",
        "workspace-1",
        SessionKind::Project,
        Some("project-1"),
        SessionStatus::Idle,
    );
    add(
        "workspace-archived",
        "workspace-1",
        SessionKind::Hub,
        None,
        archived,
    );
    add(
        "other-workspace-archived",
        "workspace-2",
        SessionKind::Hub,
        None,
        archived,
    );
    let remaining = || -> Vec<String> {
        let mut ids: Vec<String> = state
            .store
            .list_sessions()
            .unwrap()
            .into_iter()
            .map(|session| session.id)
            .collect();
        ids.sort();
        ids
    };

    // A resume in flight holds the session's launch claim, which keeps it from being deleted.
    let claim = state.begin_launch("project-archived").unwrap();
    assert!(!state.delete_if_archived("project-archived").unwrap());
    drop(claim);

    delete_archived_sessions(&state, "workspace-1", Some("project-1"), None).unwrap();
    assert_eq!(
        remaining(),
        [
            "other-workspace-archived",
            "project-idle",
            "workspace-archived"
        ]
    );

    delete_archived_sessions(&state, "workspace-1", None, None).unwrap();
    assert_eq!(remaining(), ["other-workspace-archived", "project-idle"]);
}

/// The line is the process, not the status: any bound session with one refuses the archive,
/// working, awaiting instructions or waiting for the user alike, and so does one being
/// launched right now. The refusal counts them and names them, and nothing was archived.
#[tokio::test]
async fn archiving_a_hub_session_is_refused_while_a_bound_process_runs() {
    use SessionStatus::{Idle, Interrupted, WaitingUser, Working};
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-archive-refused");
    state
        .store
        .insert_session(&hub_session("hub", Idle))
        .unwrap();
    state
        .store
        .insert_session(&bound_session("no-process", Interrupted, "hub"))
        .unwrap();

    // (what runs, the statuses of the bound sessions that have a process)
    let cases: [(&str, &[SessionStatus]); 4] = [
        ("working", &[Working]),
        ("awaiting instructions", &[Idle]),
        ("waiting for the user", &[WaitingUser]),
        ("several", &[Working, Idle]),
    ];
    for (name, statuses) in cases {
        let mut live = Vec::new();
        let ids: Vec<String> = (0..statuses.len()).map(|n| format!("run-{n}")).collect();
        for (id, status) in ids.iter().zip(statuses) {
            state
                .store
                .insert_session(&Session {
                    title: format!("Task “{id}”, notes"),
                    ..bound_session(id, *status, "hub")
                })
                .unwrap();
            let fake = idle_stand_in(id);
            state.register_live(fake.clone());
            live.push(fake);
        }

        let err = archive_session(&state, "hub").expect_err(name);
        assert_eq!(code_of(&err), error_code::SESSION_HAS_RUNNING_SESSIONS);
        let coded = err.downcast_ref::<CodedError>().unwrap();
        assert_eq!(coded.params["count"], statuses.len().to_string(), "{name}");
        let mut shown_ids: Vec<String> =
            serde_json::from_str(&coded.params["session_ids"]).unwrap();
        shown_ids.sort();
        assert_eq!(shown_ids, ids, "{name}");
        for id in &ids {
            assert!(
                coded.params["sessions"].contains(&format!("Task “{id}”, notes")),
                "{name}"
            );
            assert!(coded.message.contains(id.as_str()), "{name}");
        }
        assert!(!coded.params["sessions"].contains("no-process"), "{name}");
        assert_eq!(status_of(&state, "hub"), Some(Idle), "{name}");
        assert_eq!(status_of(&state, "no-process"), Some(Interrupted), "{name}");

        drop(live); // ends the stand-in processes
        for id in &ids {
            state.store.delete_session(id).unwrap();
        }
    }

    // A bound session being launched has no registered process yet, and still counts.
    let claim = state.begin_launch("no-process").unwrap();
    let err = archive_session(&state, "hub").expect_err("launching");
    assert_eq!(code_of(&err), error_code::SESSION_HAS_RUNNING_SESSIONS);
    assert_eq!(status_of(&state, "hub"), Some(Idle));
    drop(claim);
}

/// The user's confirmed control request ends both levels, including manually bound
/// sessions and launches in progress. Agent-driven archives keep their separate safeguard.
#[tokio::test]
async fn user_archive_ends_running_descendants_and_preserves_other_sessions() {
    use SessionStatus::{Archived, Idle, Interrupted, WaitingUser, Working};
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-user-archive-cascade");
    for session in [
        hub_session("hub", Idle),
        bound_coordinator("coordinator", Working, "hub"),
        Session {
            origin: Origin::User,
            ..bound_session("manual", WaitingUser, "hub")
        },
        bound_session("nested", Idle, "coordinator"),
        bound_session("launching", Interrupted, "coordinator"),
        Session {
            ended_at: Some(5),
            ..bound_session("old", Archived, "hub")
        },
        hub_session("other-hub", Idle),
        bound_session("elsewhere", Working, "other-hub"),
        project_session("unbound", AgentId::CLAUDE, Working),
    ] {
        state.store.insert_session(&session).unwrap();
    }
    let processes: Vec<_> = [
        "hub",
        "coordinator",
        "manual",
        "nested",
        "elsewhere",
        "unbound",
    ]
    .into_iter()
    .map(|id| {
        let live = idle_stand_in(id);
        state.register_live(live.clone());
        live
    })
    .collect();
    let launch = state.begin_launch("launching").unwrap();

    // Preflight includes descendants before ending any process.
    state.store.set_session_locked("nested", true).unwrap();
    let request = || RequestBody::ArchiveSession {
        session: "hub".to_string(),
        force_remove: Vec::new(),
        keep: Vec::new(),
        keep_process_ids: Vec::new(),
    };
    let err = handle(&state, None, request()).await.unwrap_err();
    assert_eq!(code_of(&err), error_code::SESSION_LOCKED);
    for id in ["hub", "coordinator", "manual", "nested", "launching"] {
        assert_ne!(status_of(&state, id), Some(Archived), "{id}");
    }
    state.store.set_session_locked("nested", false).unwrap();
    let mut events = state.subscribe();
    handle(&state, None, request()).await.unwrap();
    let mut archived = Vec::new();
    while let Ok(event) = events.try_recv() {
        if let Event::SessionUpserted { session } = event {
            archived.push(session.id);
        }
    }
    assert_eq!(archived.last().map(String::as_str), Some("hub"));
    let position = |id: &str| archived.iter().position(|session| session == id).unwrap();
    assert!(position("nested") < position("coordinator"));
    assert!(position("launching") < position("coordinator"));
    for process in &processes[..4] {
        wait_until(|| process.poll_exit()).await;
    }
    for process in &processes[4..] {
        assert!(!process.poll_exit(), "unrelated process was ended");
    }

    for id in ["hub", "coordinator", "manual", "nested", "launching"] {
        assert_eq!(status_of(&state, id), Some(Archived), "{id}");
    }
    for id in ["elsewhere", "unbound"] {
        assert_eq!(status_of(&state, id), Some(Working), "{id}");
    }
    assert_eq!(status_of(&state, "other-hub"), Some(Idle));
    assert_eq!(state.session_record("old").unwrap().ended_at, Some(5));
    drop(launch);
    drop(processes);
}

/// With no bound process running, archiving a hub session archives every bound session
/// that is not archived yet, and only those: not an unbound session, not one bound to another
/// hub session, and an archived one keeps its own ended time.
#[tokio::test]
async fn archiving_a_hub_session_archives_its_interrupted_bound_sessions() {
    use SessionStatus::{Archived, Idle, Interrupted};
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-archive-cascade");
    for session in [
        hub_session("hub", Idle),
        hub_session("other-hub", Idle),
        bound_session("a", Interrupted, "hub"),
        bound_session("b", Interrupted, "hub"),
        Session {
            ended_at: Some(5),
            ..bound_session("old", Archived, "hub")
        },
        bound_session("elsewhere", Interrupted, "other-hub"),
        project_session("unbound", AgentId::CLAUDE, Interrupted),
    ] {
        state.store.insert_session(&session).unwrap();
    }

    archive_session(&state, "hub").unwrap();

    let statuses: Vec<(String, SessionStatus)> = session_ids(&state)
        .into_iter()
        .map(|id| {
            let status = status_of(&state, &id).unwrap();
            (id, status)
        })
        .collect();
    assert_eq!(
        statuses,
        [
            ("a".to_string(), Archived),
            ("b".to_string(), Archived),
            ("elsewhere".to_string(), Interrupted),
            ("hub".to_string(), Archived),
            ("old".to_string(), Archived),
            ("other-hub".to_string(), Idle),
            ("unbound".to_string(), Interrupted),
        ]
    );
    assert_eq!(
        state.store.get_session("old").unwrap().unwrap().ended_at,
        Some(5)
    );
}

/// A project session that started sessions is an owner like a hub session: archiving it is
/// refused while one of them has a process, and otherwise takes the interrupted ones along.
#[tokio::test]
async fn archiving_a_project_session_follows_the_rule_for_the_sessions_bound_to_it() {
    use SessionStatus::{Archived, Idle, Interrupted};
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-archive-project-owner");
    for session in [
        project_session("starter", AgentId::CLAUDE, Idle),
        bound_session("running", Idle, "starter"),
        bound_session("no-process", Interrupted, "starter"),
    ] {
        state.store.insert_session(&session).unwrap();
    }
    let running = idle_stand_in("running");
    state.register_live(running.clone());

    let err = archive_session(&state, "starter").expect_err("a bound session is running");
    assert_eq!(code_of(&err), error_code::SESSION_HAS_RUNNING_SESSIONS);
    assert_eq!(status_of(&state, "starter"), Some(Idle));
    assert_eq!(status_of(&state, "no-process"), Some(Interrupted));

    drop(running);
    state.store.delete_session("running").unwrap();
    archive_session(&state, "starter").unwrap();
    assert_eq!(status_of(&state, "starter"), Some(Archived));
    assert_eq!(status_of(&state, "no-process"), Some(Archived));
}

/// Archiving a project session reaches no other session: the automatic archive of a `done` report
/// (see `messaging/reporting.rs`) and a `delete_project` that stops sessions both end here, and
/// neither takes the hub session the session is bound to.
#[tokio::test]
async fn archiving_a_bound_project_session_leaves_its_hub_session_alone() {
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-archive-bound-alone");
    state
        .store
        .insert_session(&hub_session("hub", SessionStatus::Idle))
        .unwrap();
    state
        .store
        .insert_session(&bound_session("worker", SessionStatus::Idle, "hub"))
        .unwrap();

    archive_session(&state, "worker").unwrap();

    assert_eq!(status_of(&state, "worker"), Some(SessionStatus::Archived));
    assert_eq!(status_of(&state, "hub"), Some(SessionStatus::Idle));
}

#[tokio::test]
async fn session_lock_changes_cannot_cross_a_removal_claim() {
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-lock-removal-race");
    state
        .store
        .insert_session(&hub_session("session", SessionStatus::Interrupted))
        .unwrap();
    set_session_locked(&state, "session", true).unwrap();
    let removal = state.claim_session_removal();
    let nested = state.claim_session_removal();
    let task_state = state.clone();
    tokio::spawn(async move {
        tokio::task::yield_now().await;
        for locked in [true, false] {
            assert_eq!(
                code_of(&set_session_locked(&task_state, "session", locked).unwrap_err()),
                error_code::SESSION_LOCK_BUSY
            );
        }
    })
    .await
    .unwrap();
    drop(nested);
    assert_eq!(
        code_of(&set_session_locked(&state, "session", false).unwrap_err()),
        error_code::SESSION_LOCK_BUSY
    );
    assert_eq!(
        code_of(&archive_session(&state, "session").unwrap_err()),
        error_code::SESSION_LOCKED
    );
    drop(removal);
    assert!(state.session_record("session").unwrap().locked);
    set_session_locked(&state, "session", false).unwrap();
    archive_session(&state, "session").unwrap();
    assert_eq!(status_of(&state, "session"), Some(SessionStatus::Archived));
}

#[test]
fn locking_an_archived_session_is_refused_but_unlocking_one_is_not() {
    use SessionStatus::{Archived, Interrupted};
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-lock-archived");
    for (id, status) in [("live", Interrupted), ("old", Archived)] {
        state
            .store
            .insert_session(&hub_session(id, status))
            .unwrap();
    }

    assert_eq!(
        code_of(&set_session_locked(&state, "old", true).unwrap_err()),
        error_code::SESSION_ARCHIVED
    );
    assert!(!state.session_record("old").unwrap().locked);

    state.store.set_session_locked("old", true).unwrap();
    assert!(!set_session_locked(&state, "old", false).unwrap().locked);

    assert!(set_session_locked(&state, "live", true).unwrap().locked);
}

#[test]
fn locked_sessions_refuse_archive_and_delete_cascades_without_partial_changes() {
    use SessionStatus::{Archived, Interrupted};
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-locked-cascades");
    for session in [
        hub_session("hub", Interrupted),
        bound_coordinator("coordinator", Interrupted, "hub"),
        bound_session("worker", Interrupted, "coordinator"),
    ] {
        state.store.insert_session(&session).unwrap();
    }
    set_session_locked(&state, "worker", true).unwrap();
    for id in ["worker", "coordinator", "hub"] {
        assert_eq!(
            code_of(&archive_session(&state, id).unwrap_err()),
            error_code::SESSION_LOCKED
        );
        assert_eq!(status_of(&state, id), Some(Interrupted));
    }
    set_session_locked(&state, "worker", false).unwrap();
    archive_session(&state, "hub").unwrap();
    // Straight to the store: the lock a session archived before locking was refused still carries.
    state.store.set_session_locked("worker", true).unwrap();
    assert_eq!(
        code_of(&delete_session(&state, "hub").unwrap_err()),
        error_code::SESSION_LOCKED
    );
    assert_eq!(
        code_of(&delete_archived_sessions(&state, "workspace-1", None, None).unwrap_err()),
        error_code::SESSION_LOCKED
    );
    for id in ["hub", "coordinator", "worker"] {
        assert_eq!(status_of(&state, id), Some(Archived));
    }
    set_session_locked(&state, "worker", false).unwrap();
    assert_eq!(delete_session(&state, "hub").unwrap().len(), 3);
}

#[test]
fn a_locked_unused_session_cannot_be_deleted() {
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-locked-unused");
    state
        .store
        .insert_session(&hub_session("unused", SessionStatus::Idle))
        .unwrap();
    set_session_locked(&state, "unused", true).unwrap();
    assert_eq!(
        code_of(&delete_session(&state, "unused").unwrap_err()),
        error_code::SESSION_LOCKED
    );
    assert_eq!(
        code_of(&delete_unused_session(&state, "unused").unwrap_err()),
        error_code::SESSION_LOCKED
    );
}

/// Deleting an archived hub session takes the archived sessions bound to it, at both
/// levels, and no others; an archived bound coordinator takes its own archived sessions and leaves
/// its hub session; one bound session on its own leaves the hub session; a hub
/// session that is not archived is refused and takes nothing with it.
#[tokio::test]
async fn deleting_an_archived_hub_session_deletes_its_archived_bound_sessions() {
    use SessionStatus::{Archived, Idle, Interrupted};
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-delete-cascade");
    for session in [
        hub_session("hub", Archived),
        bound_session("a", Archived, "hub"),
        bound_coordinator("b", Archived, "hub"),
        bound_session("of-b", Archived, "b"),
        bound_session("still-here", Interrupted, "hub"),
        hub_session("other-hub", Archived),
        bound_session("c", Archived, "other-hub"),
        project_session("unbound", AgentId::CLAUDE, Archived),
        hub_session("live-hub", Idle),
        bound_session("d", Archived, "live-hub"),
        bound_coordinator("coordinator", Archived, "live-hub"),
        bound_session("of-coordinator", Archived, "coordinator"),
    ] {
        state.store.insert_session(&session).unwrap();
    }

    delete_session(&state, "hub").unwrap();
    assert_eq!(
        session_ids(&state),
        [
            "c",
            "coordinator",
            "d",
            "live-hub",
            "of-coordinator",
            "other-hub",
            "still-here",
            "unbound"
        ]
    );

    delete_session(&state, "coordinator").unwrap();
    assert_eq!(
        session_ids(&state),
        ["c", "d", "live-hub", "other-hub", "still-here", "unbound"],
        "the bound coordinator takes its own and leaves its hub session"
    );

    delete_session(&state, "c").unwrap();
    assert_eq!(
        session_ids(&state),
        ["d", "live-hub", "other-hub", "still-here", "unbound"],
        "the bound session alone leaves its hub session"
    );

    let err = delete_session(&state, "live-hub").expect_err("sessions bound to it");
    assert_eq!(code_of(&err), error_code::SESSION_NOT_DELETABLE);
    assert_eq!(
        session_ids(&state),
        ["d", "live-hub", "other-hub", "still-here", "unbound"]
    );
}

/// A deleted session's conversation that its agent keeps as rows is removed by the provider
/// itself, from the session's own account: nothing of it goes through the trash function, and one
/// a remaining session still refers to is left.
#[test]
fn the_rows_of_a_deleted_session_are_removed_by_its_provider_unless_shared() {
    use crate::records::fixtures::{row_database, ROW_ID, ROW_TURNS};
    use SessionStatus::{Archived, Interrupted};
    let _declared = crate::providers::test_provider::with_row_records();
    let (state, dir) = workspace_with_project_and_accounts("coordinator-delete-remove-rows");
    let account = dir.join("row-account");
    row_database(&account, &[(ROW_ID, ROW_TURNS), ("row_shared", ROW_TURNS)]);
    let native = |id: &str, native: &str, status| Session {
        agent_session_id: Some(native.to_owned()),
        config_dir: Some(account.to_string_lossy().into_owned()),
        ..project_session(id, AgentId::TEST, status)
    };
    for session in [
        native("solo", ROW_ID, Archived),
        native("copy-a", "row_shared", Archived),
        native("copy-b", "row_shared", Interrupted),
    ] {
        state.store.insert_session(&session).unwrap();
    }
    let trashed = std::sync::Mutex::new(Vec::new());
    let trash = |path: &Path| {
        trashed.lock().unwrap().push(path.to_path_buf());
        Ok(())
    };
    let locator = || records::Locator::with_shell(HashMap::new());
    let held = |id: &str| locator().holds_conversation(&native("asked", id, Archived));

    let deleted = delete_archived_sessions(&state, "workspace-1", Some("project-1"), None).unwrap();
    assert_eq!(deleted.len(), 2);
    trash_agent_records_of(&state, &deleted, locator(), trash);

    assert_eq!(held(ROW_ID), Some(false), "the deleted session's rows");
    assert_eq!(
        held("row_shared"),
        Some(true),
        "rows a remaining session refers to"
    );
    assert!(trashed.lock().unwrap().is_empty());
}

/// Two deleted sessions that name one conversation kept as rows (an original and its resumed
/// copy) have the provider asked to remove it once, not once for each.
#[test]
fn rows_two_deleted_sessions_name_are_removed_once() {
    use crate::adapter::test_provider::row_removals;
    use crate::records::fixtures::{row_database, ROW_ID, ROW_TURNS};
    let _declared = crate::providers::test_provider::with_row_records();
    let (state, dir) = workspace_with_project_and_accounts("coordinator-delete-remove-rows-once");
    let account = dir.join("row-account");
    row_database(&account, &[(ROW_ID, ROW_TURNS), ("row_other", ROW_TURNS)]);
    let native = |id: &str, native: &str| Session {
        agent_session_id: Some(native.to_owned()),
        config_dir: Some(account.to_string_lossy().into_owned()),
        ..project_session(id, AgentId::TEST, SessionStatus::Archived)
    };
    for session in [
        native("original", ROW_ID),
        native("resumed", ROW_ID),
        native("other", "row_other"),
    ] {
        state.store.insert_session(&session).unwrap();
    }
    let locator = || records::Locator::with_shell(HashMap::new());

    let deleted = delete_archived_sessions(&state, "workspace-1", Some("project-1"), None).unwrap();
    assert_eq!(deleted.len(), 3);
    let before = row_removals();
    trash_agent_records_of(&state, &deleted, locator(), |_: &Path| Ok(()));

    assert_eq!(row_removals(), before + 2, "one for each conversation");
    for id in [ROW_ID, "row_other"] {
        assert_eq!(
            locator().holds_conversation(&native("asked", id)),
            Some(false),
            "{id}"
        );
    }
}

/// The agent's records of the sessions a delete removed go through the trash function, Claude's
/// subagent directory with the transcript when there is one, unless a remaining session refers
/// to the same agent session; a missing record never reaches it and a failing move is not an
/// error.
#[test]
fn the_agent_records_of_deleted_sessions_are_trashed_unless_shared() {
    use SessionStatus::{Archived, Interrupted};
    let (state, dir) = workspace_with_project_and_accounts("coordinator-delete-trash-records");
    let account = dir.join("claude-account");
    let uuid = |name: &str| {
        let n = ["solo", "tail", "shared", "never-written"]
            .iter()
            .position(|each| *each == name)
            .unwrap();
        format!("00000000-0000-0000-0000-00000000000{n}")
    };
    let project_dir = account.join("projects").join("-work");
    std::fs::create_dir_all(project_dir.join(uuid("solo")).join("subagents")).unwrap();
    for name in ["solo", "tail", "shared"] {
        std::fs::write(project_dir.join(format!("{}.jsonl", uuid(name))), "{}\n").unwrap();
    }
    let native = |id: &str, native: &str, status| Session {
        agent_session_id: Some(uuid(native)),
        config_dir: Some(account.to_string_lossy().into_owned()),
        ..project_session(id, AgentId::CLAUDE, status)
    };
    for session in [
        native("solo", "solo", Archived),
        native("tail", "tail", Archived),
        native("copy-a", "shared", Archived),
        native("copy-b", "shared", Interrupted),
        native("unrecorded", "never-written", Archived),
    ] {
        state.store.insert_session(&session).unwrap();
    }
    let trashed = std::sync::Mutex::new(Vec::new());
    let trash = |path: &Path| {
        trashed.lock().unwrap().push(path.to_path_buf());
        Err(TrashFailure::new(path, "the Trash refused it"))
    };
    let locator = || {
        records::Locator::with_shell(HashMap::from([(
            "HOME".to_string(),
            dir.join("home").to_string_lossy().into_owned(),
        )]))
    };
    let deleted = delete_session(&state, "solo").unwrap();
    trash_agent_records_of(&state, &deleted, locator(), trash);
    assert_eq!(
        *trashed.lock().unwrap(),
        [
            project_dir.join(format!("{}.jsonl", uuid("solo"))),
            project_dir.join(uuid("solo"))
        ]
    );
    trashed.lock().unwrap().clear();
    let deleted = delete_archived_sessions(&state, "workspace-1", Some("project-1"), None).unwrap();
    assert_eq!(deleted.len(), 3);
    trash_agent_records_of(&state, &deleted, locator(), trash);
    assert_eq!(
        *trashed.lock().unwrap(),
        [project_dir.join(format!("{}.jsonl", uuid("tail")))],
        "the shared copy, the unwritten record and the missing subagent directory are left"
    );
}

/// Which records a deletion moves is decided by whether each removed session had a conversation:
/// without the user's tick only a never-used session's records go, a used session's stay in every
/// account that holds them, and the tick moves both. A deletion nobody confirmed has no tick.
#[tokio::test]
async fn only_the_users_tick_moves_the_records_of_a_session_that_had_a_conversation() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-delete-records-consent");
    let project_dir = dir.join("claude-account/projects/-work");
    std::fs::create_dir_all(&project_dir).unwrap();
    // The used session's conversation also has a copy in another of the accounts.
    let other_copy = dir.join("claude-a/projects/-work");
    std::fs::create_dir_all(&other_copy).unwrap();
    let transcript =
        |n: usize| project_dir.join(format!("00000000-0000-0000-0000-00000000000{n}.jsonl"));
    let subagents = |n: usize| project_dir.join(format!("00000000-0000-0000-0000-00000000000{n}"));
    let copy = |n: usize| other_copy.join(format!("00000000-0000-0000-0000-00000000000{n}.jsonl"));
    let seed = |n: usize, used: bool| {
        std::fs::write(transcript(n), "{}\n").unwrap();
        if used {
            std::fs::create_dir_all(subagents(n).join("subagents")).unwrap();
            std::fs::write(copy(n), "{}\n").unwrap();
        }
        let session = Session {
            agent_session_id: Some(format!("00000000-0000-0000-0000-00000000000{n}")),
            config_dir: Some(dir.join("claude-account").to_string_lossy().into_owned()),
            has_conversation: used,
            ..project_session(&format!("s{n}"), AgentId::CLAUDE, SessionStatus::Archived)
        };
        state.store.insert_session(&session).unwrap();
        delete_session(&state, &session.id).unwrap()
    };
    let locator = || {
        records::Locator::with_shell(HashMap::from([(
            "HOME".to_string(),
            dir.join("home").to_string_lossy().into_owned(),
        )]))
    };
    let remove = |path: &Path| {
        let removed = if path.is_dir() {
            std::fs::remove_dir_all(path)
        } else {
            std::fs::remove_file(path)
        };
        removed.map_err(|err| TrashFailure::new(path, err))
    };

    // A deletion nobody confirmed: the automatic one.
    let deleted = [seed(1, true), seed(2, false)].concat();
    trash_unconfirmed_agent_records_with(&state, deleted, locator(), remove).await;
    assert!(transcript(1).exists() && subagents(1).is_dir() && copy(1).exists());
    assert!(
        !transcript(2).exists(),
        "the never-used session's record moved"
    );

    // A deletion the user confirmed with the option left unticked.
    let deleted = [seed(3, true), seed(4, false)].concat();
    trash_agent_records_with(
        &state,
        deleted,
        RecordsConsent::of_request(false),
        locator(),
        remove,
    )
    .await;
    assert!(transcript(3).exists() && subagents(3).is_dir() && copy(3).exists());
    assert!(
        !transcript(4).exists(),
        "the never-used session's record moved"
    );

    // And with it ticked.
    let deleted = [seed(5, true), seed(6, false)].concat();
    trash_agent_records_with(
        &state,
        deleted,
        RecordsConsent::of_request(true),
        locator(),
        remove,
    )
    .await;
    assert!(!transcript(5).exists() && !subagents(5).exists() && !copy(5).exists());
    assert!(!transcript(6).exists());
}

/// A session that counts as never used is not taken at its word: without the user's tick its
/// records move only when none of them holds a prompt the user sent. One whose record holds such a
/// prompt (the agent's report of it never arrived) keeps its records, and so does one whose record
/// cannot be read; the user's tick still moves them.
#[tokio::test]
async fn an_unused_sessions_records_stay_when_they_hold_a_prompt_or_cannot_be_read() {
    // What Claude Code wrote for a `/clear` with no prompt sent, and a typed prompt.
    let unprompted = include_str!("../../../testdata/unprompted_claude_2.1.330_clear.jsonl");
    let handoff = include_str!("../../../testdata/handoff_claude_2.1.302.jsonl");
    let (injected, prompt) = (unprompted.trim_end(), handoff.lines().nth(1).unwrap());
    #[allow(non_snake_case)]
    let (INJECTED, PROMPT) = (injected, prompt);
    let (state, dir) = workspace_with_project_and_accounts("coordinator-delete-records-unreported");
    let project_dir = dir.join("claude-account/projects/-work");
    std::fs::create_dir_all(&project_dir).unwrap();
    let rollouts = dir.join("codex-account/sessions/2026/10/17");
    std::fs::create_dir_all(&rollouts).unwrap();
    let native = |n: usize| format!("00000000-0000-0000-0000-00000000000{n}");
    let transcript = |n: usize| project_dir.join(format!("{}.jsonl", native(n)));
    let rollout = |n: usize| {
        rollouts.join(format!(
            "rollout-2026-10-17T01-02-03-{}.jsonl.zst",
            native(n)
        ))
    };
    let delete = |n: usize, agent: AgentId, account: &str| {
        let session = Session {
            agent_session_id: Some(native(n)),
            config_dir: Some(dir.join(account).to_string_lossy().into_owned()),
            has_conversation: false,
            ..project_session(&format!("s{n}"), agent, SessionStatus::Archived)
        };
        state.store.insert_session(&session).unwrap();
        delete_session(&state, &session.id).unwrap()
    };
    let claude = |n: usize, lines: &[&str]| {
        std::fs::write(transcript(n), lines.join("\n") + "\n").unwrap();
        delete(n, AgentId::CLAUDE, "claude-account")
    };
    // A compressed rollout whose content is no zstd stream cannot be read.
    let unreadable = |n: usize| {
        std::fs::write(rollout(n), b"not a zstd stream").unwrap();
        delete(n, AgentId::CODEX, "codex-account")
    };
    let locator = || {
        records::Locator::with_shell(HashMap::from([(
            "HOME".to_string(),
            dir.join("home").to_string_lossy().into_owned(),
        )]))
    };
    let remove =
        |path: &Path| std::fs::remove_file(path).map_err(|err| TrashFailure::new(path, err));

    // A deletion nobody confirmed.
    let deleted = [
        claude(1, &[INJECTED, PROMPT]),
        claude(2, &[INJECTED]),
        unreadable(3),
    ]
    .concat();
    trash_unconfirmed_agent_records_with(&state, deleted, locator(), remove).await;
    assert!(transcript(1).exists(), "the record holds the user's prompt");
    assert!(!transcript(2).exists(), "the record holds no prompt");
    assert!(rollout(3).exists(), "the record cannot be read");

    // A deletion the user confirmed with the option left unticked.
    let deleted = [
        claude(4, &[INJECTED, PROMPT]),
        claude(5, &[INJECTED]),
        unreadable(6),
    ]
    .concat();
    trash_agent_records_with(
        &state,
        deleted,
        RecordsConsent::of_request(false),
        locator(),
        remove,
    )
    .await;
    assert!(transcript(4).exists(), "the record holds the user's prompt");
    assert!(!transcript(5).exists(), "the record holds no prompt");
    assert!(rollout(6).exists(), "the record cannot be read");

    // And with it ticked.
    let deleted = [claude(7, &[INJECTED, PROMPT]), unreadable(8)].concat();
    trash_agent_records_with(
        &state,
        deleted,
        RecordsConsent::of_request(true),
        locator(),
        remove,
    )
    .await;
    assert!(!transcript(7).exists() && !rollout(8).exists());
}

/// The first prompt of a session whose agent never reported it reads as a prompt whatever it
/// holds: a pasted block of markup, or an image alone, keeps the transcript where it is, and so
/// does a line too long to be read, which may have been the prompt.
#[tokio::test]
async fn a_first_prompt_of_markup_or_an_image_keeps_an_unused_sessions_records() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-delete-records-shapes");
    let project_dir = dir.join("claude-account/projects/-work");
    std::fs::create_dir_all(&project_dir).unwrap();
    let unprompted = include_str!("../../../testdata/unprompted_claude_2.1.330_clear.jsonl");
    let user = |content: &str| {
        format!(r#"{{"type":"user","message":{{"role":"user","content":{content}}}}}"#)
    };
    let long = "x".repeat(records::line_file::LINE_LIMIT);
    let firsts = [
        user(r#""<error>\nconnection refused\n</error>""#),
        user(
            r#"[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"AAAA"}}]"#,
        ),
        user(&format!(
            r#"[{{"type":"image","source":{{"data":"{long}"}}}}]"#
        )),
    ];
    let mut deleted = Vec::new();
    let mut transcripts = Vec::new();
    for (n, first) in firsts.iter().enumerate() {
        let native = format!("00000000-0000-0000-0000-00000000000{n}");
        let transcript = project_dir.join(format!("{native}.jsonl"));
        std::fs::write(&transcript, format!("{unprompted}{first}\n")).unwrap();
        let session = Session {
            agent_session_id: Some(native),
            config_dir: Some(dir.join("claude-account").to_string_lossy().into_owned()),
            has_conversation: false,
            ..project_session(&format!("s{n}"), AgentId::CLAUDE, SessionStatus::Archived)
        };
        state.store.insert_session(&session).unwrap();
        deleted.extend(delete_session(&state, &session.id).unwrap());
        transcripts.push(transcript);
    }
    let locator = records::Locator::with_shell(HashMap::from([(
        "HOME".to_string(),
        dir.join("home").to_string_lossy().into_owned(),
    )]));
    let remove =
        |path: &Path| std::fs::remove_file(path).map_err(|err| TrashFailure::new(path, err));
    trash_unconfirmed_agent_records_with(&state, deleted, locator, remove).await;
    for transcript in transcripts {
        assert!(transcript.exists(), "{}", transcript.display());
    }
}

/// Deleting every archived session in a scope moves records only on the user's tick: left
/// unticked, nothing moves, a never-used session's records included; ticked, a used session's and
/// a never-used one's both go, with no check of the records.
#[tokio::test]
async fn the_bulk_deletion_moves_records_only_on_the_users_tick() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-delete-records-bulk");
    let project_dir = dir.join("claude-account/projects/-work");
    std::fs::create_dir_all(&project_dir).unwrap();
    let unprompted = include_str!("../../../testdata/unprompted_claude_2.1.330_clear.jsonl");
    let transcript =
        |n: usize| project_dir.join(format!("00000000-0000-0000-0000-00000000000{n}.jsonl"));
    let seed = |n: usize, used: bool| {
        std::fs::write(transcript(n), unprompted).unwrap();
        state
            .store
            .insert_session(&Session {
                agent_session_id: Some(format!("00000000-0000-0000-0000-00000000000{n}")),
                config_dir: Some(dir.join("claude-account").to_string_lossy().into_owned()),
                has_conversation: used,
                ..project_session(&format!("s{n}"), AgentId::CLAUDE, SessionStatus::Archived)
            })
            .unwrap();
    };
    let locator = || {
        records::Locator::with_shell(HashMap::from([(
            "HOME".to_string(),
            dir.join("home").to_string_lossy().into_owned(),
        )]))
    };
    let remove =
        |path: &Path| std::fs::remove_file(path).map_err(|err| TrashFailure::new(path, err));
    let delete_all = || delete_archived_sessions(&state, "workspace-1", Some("project-1"), None);

    // Through the request: left unticked, it reaches no record.
    seed(1, true);
    seed(2, false);
    delete_archived_requested(
        &state,
        "workspace-1".to_string(),
        Some("project-1".to_string()),
        None,
        false,
        Vec::new(),
        Vec::new(),
    )
    .await
    .unwrap();
    assert!(session_ids(&state).is_empty());
    assert!(transcript(1).exists() && transcript(2).exists());
    for consent in [false, true] {
        let consent = RecordsConsent::of_bulk_request(consent);
        let moves = |used: bool| {
            let session = Session {
                has_conversation: used,
                ..project_session("s", AgentId::CLAUDE, SessionStatus::Archived)
            };
            may_move_agent_records(&session, consent)
        };
        assert_eq!(
            (moves(true), moves(false)),
            (
                consent == RecordsConsent::Ticked,
                consent == RecordsConsent::Ticked
            )
        );
    }

    seed(3, true);
    seed(4, false);
    let deleted = delete_all().unwrap();
    trash_agent_records_with(
        &state,
        deleted,
        RecordsConsent::of_bulk_request(false),
        locator(),
        remove,
    )
    .await;
    assert!(transcript(3).exists() && transcript(4).exists());

    seed(5, true);
    seed(6, false);
    let deleted = delete_all().unwrap();
    trash_agent_records_with(
        &state,
        deleted,
        RecordsConsent::of_bulk_request(true),
        locator(),
        remove,
    )
    .await;
    assert!(!transcript(5).exists() && !transcript(6).exists());
}

/// Through the request's own path (the delete, the consent the request carries and the move, with
/// only the Trash and the default account stood in for): an unused session deleted with no
/// confirmation loses its records when they hold no prompt, and keeps them when the user's prompt
/// is in them, whatever the session's own record says.
#[tokio::test]
async fn a_delete_request_leaves_the_records_of_an_unused_session_that_was_prompted() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-delete-request-unreported");
    let project_dir = dir.join("claude-account/projects/-work");
    std::fs::create_dir_all(&project_dir).unwrap();
    let unprompted = include_str!("../../../testdata/unprompted_claude_2.1.330_clear.jsonl");
    let prompt = include_str!("../../../testdata/handoff_claude_2.1.302.jsonl")
        .lines()
        .nth(1)
        .unwrap();
    let transcript =
        |n: usize| project_dir.join(format!("00000000-0000-0000-0000-00000000000{n}.jsonl"));
    for (n, content) in [
        (1, unprompted.to_owned()),
        (2, format!("{unprompted}{prompt}\n")),
    ] {
        std::fs::write(transcript(n), content).unwrap();
        state
            .store
            .insert_session(&Session {
                agent_session_id: Some(format!("00000000-0000-0000-0000-00000000000{n}")),
                config_dir: Some(dir.join("claude-account").to_string_lossy().into_owned()),
                has_conversation: false,
                ..project_session(&format!("s{n}"), AgentId::CLAUDE, SessionStatus::Idle)
            })
            .unwrap();
        delete_requested_with(
            &state,
            format!("s{n}"),
            RecordsConsent::of_request(false),
            true,
            (Vec::new(), Vec::new()),
            records::Locator::with_shell(HashMap::from([(
                "HOME".to_string(),
                dir.join("home").to_string_lossy().into_owned(),
            )])),
            |path: &Path| std::fs::remove_file(path).map_err(|err| TrashFailure::new(path, err)),
        )
        .await
        .unwrap();
    }
    assert!(session_ids(&state).is_empty());
    assert!(!transcript(1).exists(), "never prompted");
    assert!(transcript(2).exists(), "the record holds the user's prompt");
}

/// A Codex thread that had a turn reverted goes to the Trash whole: its first rollout and every
/// later segment, plain or compressed.
#[test]
fn a_reverted_codex_threads_whole_chain_is_trashed() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-delete-trash-chain");
    let account = dir.join("codex-account");
    let thread = "019a0000-0000-7000-8000-000000000001";
    let mut expected = Vec::new();
    for compressed in [false, true] {
        expected.extend(crate::test_support::codex_chain(&account, thread, compressed).all());
    }
    state
        .store
        .insert_session(&Session {
            agent_session_id: Some(thread.to_owned()),
            config_dir: Some(account.to_string_lossy().into_owned()),
            ..project_session("reverted", AgentId::CODEX, SessionStatus::Archived)
        })
        .unwrap();
    let deleted = delete_session(&state, "reverted").unwrap();
    let trashed = std::sync::Mutex::new(Vec::new());
    trash_agent_records_of(
        &state,
        &deleted,
        records::Locator::with_shell(HashMap::from([(
            "HOME".to_owned(),
            dir.join("home").to_string_lossy().into_owned(),
        )])),
        |path| {
            trashed.lock().unwrap().push(path.to_path_buf());
            Ok(())
        },
    );
    let mut trashed = trashed.into_inner().unwrap();
    trashed.sort();
    expected.sort();
    assert_eq!(trashed, expected);
}

#[tokio::test]
async fn guarded_deletion_accepts_an_unused_codex_session_without_a_native_id() {
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-delete-unused-codex");
    state
        .store
        .insert_session(&project_session(
            "unused",
            AgentId::CODEX,
            SessionStatus::Idle,
        ))
        .unwrap();
    let mut events = state.subscribe();
    handle(
        &state,
        None,
        RequestBody::DeleteSession {
            session: "unused".to_owned(),
            only_if_unused: true,
            trash_agent_records: false,
            force_remove: Vec::new(),
            keep: Vec::new(),
        },
    )
    .await
    .unwrap();
    assert!(matches!(
        events.try_recv().unwrap(),
        Event::SessionDeleted { session } if session == "unused"
    ));
    assert!(state.store.get_session("unused").unwrap().is_none());
}

#[tokio::test]
async fn guarded_deletion_accepts_and_trashes_unused_grok_native_records() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-delete-unused-grok");
    let account = dir.join("account");
    let native_id = "11111111-2222-3333-4444-555555555555";
    let records = account.join("sessions/work").join(native_id);
    std::fs::create_dir_all(&records).unwrap();
    std::fs::write(records.join("usage.json"), "{}").unwrap();
    std::fs::write(records.join("messages.json"), "[]").unwrap();
    state
        .store
        .insert_session(&Session {
            agent_session_id: Some(native_id.to_owned()),
            config_dir: Some(account.to_string_lossy().into_owned()),
            ..project_session("unused", AgentId::GROK, SessionStatus::Idle)
        })
        .unwrap();
    let deleted = delete_unused_session(&state, "unused").unwrap();
    assert!(state.store.get_session("unused").unwrap().is_none());
    let trashed = dir.join("trash");
    trash_agent_records_of(
        &state,
        &deleted,
        records::Locator::with_shell(HashMap::from([(
            "HOME".to_owned(),
            dir.join("home").to_string_lossy().into_owned(),
        )])),
        |path| {
            assert_eq!(path, records);
            std::fs::rename(path, &trashed).map_err(|err| TrashFailure::new(path, err))
        },
    );
    assert!(!records.exists());
    assert!(trashed.join("messages.json").exists());
}

#[tokio::test]
async fn unused_deletion_returns_the_native_identity_at_the_atomic_delete() {
    let (state, dir) = workspace_with_project_and_accounts("coordinator-delete-unused-identity");
    let initial = project_session("unused", AgentId::CODEX, SessionStatus::Idle);
    state.store.insert_session(&initial).unwrap();
    let stale = state.session_record("unused").unwrap();
    assert!(stale.agent_session_id.is_none());
    let native_id = "11111111-2222-3333-4444-555555555555";
    let account = dir.join("codex-account");
    let rollout = account
        .join("sessions/2026/10/17")
        .join(format!("rollout-2026-10-17T01-02-03-{native_id}.jsonl"));
    std::fs::create_dir_all(rollout.parent().unwrap()).unwrap();
    std::fs::write(&rollout, "{}\n").unwrap();
    let discovered = Session {
        agent_session_id: Some(native_id.to_owned()),
        config_dir: Some(account.to_string_lossy().into_owned()),
        ..initial
    };
    state.save_session(&discovered).unwrap();
    state
        .set_session_account("unused", None, discovered.config_dir.as_deref())
        .unwrap();
    let Deletion::Deleted { session, .. } = state.delete_if_unused("unused").unwrap() else {
        panic!("native-id discovery must leave an unused session deletable");
    };
    assert_eq!(session.agent_session_id, discovered.agent_session_id);
    assert_eq!(session.config_dir, discovered.config_dir);
    let trashed = dir.join("trashed-rollout.jsonl");
    trash_agent_records_of(
        &state,
        &[*session],
        records::Locator::with_shell(HashMap::from([(
            "HOME".to_owned(),
            dir.join("home").to_string_lossy().into_owned(),
        )])),
        |path| {
            assert_eq!(path, rollout);
            std::fs::rename(path, &trashed).map_err(|err| TrashFailure::new(path, err))
        },
    );
    assert!(!rollout.exists());
    assert!(trashed.exists());
}

#[tokio::test]
async fn guarded_deletion_refuses_a_first_turn_or_archived_owner_instead_of_cascading() {
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-delete-unused-race");
    let session = project_session("first-turn", AgentId::CODEX, SessionStatus::Idle);
    state.store.insert_session(&session).unwrap();
    let mut started = session.clone();
    started.has_conversation = true;
    started.status = SessionStatus::Archived;
    state.save_session(&started).unwrap();
    state
        .store
        .insert_session(&hub_session("owner", SessionStatus::Archived))
        .unwrap();
    state
        .store
        .insert_session(&Session {
            origin: Origin::Session,
            ..bound_session("child", SessionStatus::Archived, "owner")
        })
        .unwrap();
    for id in ["first-turn", "owner", "child"] {
        let err = handle(
            &state,
            None,
            RequestBody::DeleteSession {
                session: id.to_owned(),
                only_if_unused: true,
                trash_agent_records: false,
                force_remove: Vec::new(),
                keep: Vec::new(),
            },
        )
        .await
        .unwrap_err();
        assert_eq!(code_of(&err), error_code::SESSION_NOT_DELETABLE, "{id}");
    }
    assert_eq!(session_ids(&state), ["child", "first-turn", "owner"]);
}

/// A session that is not archived is deleted only while it is unused: no turn yet, with none
/// bound to it, and bound to no owner or opened by the user. Deleting one stops its process;
/// any other is refused and keeps both its record and its process.
#[tokio::test]
async fn deleting_a_session_that_is_not_archived_needs_it_to_be_unused() {
    use SessionStatus::{Idle, Interrupted};
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-delete-unused");
    for session in [
        project_session("fresh", AgentId::CLAUDE, Idle),
        project_session("never-used", AgentId::CLAUDE, Interrupted),
        Session {
            has_conversation: true,
            ..project_session("used", AgentId::CLAUDE, Idle)
        },
        hub_session("hub", Idle),
        bound_session("opened-by-user", Idle, "hub"),
        Session {
            origin: Origin::Session,
            ..bound_session("started-by-agent", Idle, "hub")
        },
    ] {
        state.store.insert_session(&session).unwrap();
    }
    let fresh = idle_stand_in("fresh");
    state.register_live(fresh.clone());
    let used = idle_stand_in("used");
    state.register_live(used.clone());
    let mut events = state.subscribe();

    delete_session(&state, "fresh").unwrap();
    assert!(matches!(
        events.try_recv().unwrap(),
        Event::SessionDeleted { session } if session == "fresh"
    ));
    let deadline = Instant::now() + crate::test_support::PATIENCE;
    while !fresh.poll_exit() {
        assert!(Instant::now() < deadline, "the process was never stopped");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    let claim = state.begin_launch("never-used").unwrap();
    let err = delete_session(&state, "never-used").expect_err("starting");
    assert_eq!(code_of(&err), error_code::SESSION_NOT_DELETABLE);
    drop(claim);
    delete_session(&state, "never-used").unwrap();
    delete_unused_session(&state, "opened-by-user").unwrap();

    for refused in ["used", "hub", "started-by-agent"] {
        let err = delete_session(&state, refused).expect_err(refused);
        assert_eq!(
            code_of(&err),
            error_code::SESSION_NOT_DELETABLE,
            "{refused}"
        );
    }
    assert_eq!(session_ids(&state), ["hub", "started-by-agent", "used"]);
    assert!(!used.poll_exit());
}

/// Deleting every archived hub session of a workspace takes their archived bound sessions
/// too, at both levels; deleting a project's archived sessions takes the bound ones among them
/// and leaves the hub sessions; deleting a hub session's archive takes its archived
/// bound sessions, a bound coordinator's own included, and nothing else, and a project together
/// with a hub session is refused.
#[tokio::test]
async fn deleting_archived_sessions_in_bulk_follows_the_binding_for_hub_sessions_only() {
    use SessionStatus::Archived;
    let seed = |name: &str| {
        let (state, dir) = workspace_with_project_and_accounts(&format!("coordinator-{name}"));
        for session in [
            hub_session("hub", Archived),
            bound_session("a", Archived, "hub"),
            bound_coordinator("coordinator", Archived, "hub"),
            bound_session("of-coordinator", Archived, "coordinator"),
            project_session("unbound", AgentId::CLAUDE, Archived),
        ] {
            state.store.insert_session(&session).unwrap();
        }
        (state, dir)
    };

    let (state, _dir) = seed("bulk-workspace-scope");
    delete_archived_sessions(&state, "workspace-1", None, None).unwrap();
    assert_eq!(session_ids(&state), ["unbound"]);

    let (state, _dir) = seed("bulk-project-scope");
    delete_archived_sessions(&state, "workspace-1", Some("project-1"), None).unwrap();
    assert_eq!(session_ids(&state), ["hub"]);

    let (state, _dir) = seed("bulk-bound-scope");
    delete_archived_sessions(&state, "workspace-1", None, Some("hub")).unwrap();
    assert_eq!(session_ids(&state), ["hub", "unbound"]);
    for (project, owner, code) in [
        (
            Some("project-1"),
            Some("hub"),
            error_code::CONFLICTING_FIELDS,
        ),
        (None, Some("unbound"), error_code::UNKNOWN_SESSION),
        (None, Some("nobody"), error_code::UNKNOWN_SESSION),
    ] {
        let refused = delete_archived_sessions(&state, "workspace-1", project, owner)
            .expect_err("not a scope");
        assert_eq!(code_of(&refused), code);
    }
    assert_eq!(session_ids(&state), ["hub", "unbound"]);
}

/// Archiving a hub session reaches through its bound coordinator to the bound coordinator's own
/// sessions: refused, naming it, while one of those has a process although the bound coordinator
/// itself has none, and otherwise archiving both levels.
#[tokio::test]
async fn archiving_a_hub_session_covers_its_bound_coordinators_own_sessions() {
    use SessionStatus::{Archived, Idle, Interrupted, Working};
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-archive-two-levels");
    for session in [
        hub_session("hub", Idle),
        bound_coordinator("coordinator", Interrupted, "hub"),
        bound_session("running", Working, "coordinator"),
        bound_session("no-process", Interrupted, "coordinator"),
    ] {
        state.store.insert_session(&session).unwrap();
    }
    let running = idle_stand_in("running");
    state.register_live(running.clone());

    let err = archive_session(&state, "hub").expect_err("a session two levels down runs");
    assert_eq!(code_of(&err), error_code::SESSION_HAS_RUNNING_SESSIONS);
    let coded = err.downcast_ref::<CodedError>().unwrap();
    assert_eq!(coded.params["count"], "1");
    assert!(coded.params["sessions"].contains("running"));
    for (id, status) in [
        ("hub", Idle),
        ("coordinator", Interrupted),
        ("no-process", Interrupted),
    ] {
        assert_eq!(status_of(&state, id), Some(status), "{id}");
    }

    drop(running);
    state.store.delete_session("running").unwrap();
    archive_session(&state, "hub").unwrap();
    for id in ["hub", "coordinator", "no-process"] {
        assert_eq!(status_of(&state, id), Some(Archived), "{id}");
    }
}

/// A session's own archive as finished work: the `Team` rule asks every session below the owner,
/// both levels, to be archived and the owner to report to nobody, the `Direct` rule only the
/// sessions bound to it, and either refuses a lock anywhere in the group, naming it, before
/// anything is changed. A session archived meanwhile is left as it is.
#[tokio::test]
async fn a_finished_sessions_own_archive_follows_its_rule() {
    use SessionStatus::{Archived, Idle, Interrupted};
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-archive-finished");
    for session in [
        hub_session("hub", Idle),
        bound_coordinator("coordinator", Archived, "hub"),
        bound_session("under-coordinator", Interrupted, "coordinator"),
        bound_session("own", Archived, "hub"),
    ] {
        state.store.insert_session(&session).unwrap();
    }

    let Finish::Refused(why) = archive_finished(
        &state,
        &state.admit_change().unwrap(),
        "hub",
        Finished::Team,
    )
    .unwrap() else {
        panic!("a session two levels down is not archived");
    };
    let hub = state.session_record("hub").unwrap();
    let text = why.refusal(&hub);
    assert!(
        text.starts_with(
            "this session cannot archive itself while sessions under it are not archived. "
        ),
        "{text}"
    );
    assert!(
        text.contains(
            "`under-coordinator` (\"under-coordinator\") under the project coordinator `coordinator`: not yours"
        ),
        "{text}"
    );
    // The same group is finished for the rule that looks at the sessions bound directly.
    let Finish::Archived(archived) = archive_finished(
        &state,
        &state.admit_change().unwrap(),
        "hub",
        Finished::Direct,
    )
    .unwrap() else {
        panic!("every session bound to it is archived");
    };
    assert_eq!(archived.len(), 2, "the unarchived one below and the owner");
    assert_eq!(status_of(&state, "hub"), Some(Archived));
    assert!(matches!(
        archive_finished(
            &state,
            &state.admit_change().unwrap(),
            "hub",
            Finished::Direct
        )
        .unwrap(),
        Finish::AlreadyArchived
    ));

    for session in [
        hub_session("hub-2", Idle),
        Session {
            locked: true,
            ..bound_session("locked", Archived, "hub-2")
        },
    ] {
        state.store.insert_session(&session).unwrap();
    }
    let Finish::Refused(why) = archive_finished(
        &state,
        &state.admit_change().unwrap(),
        "hub-2",
        Finished::Team,
    )
    .unwrap() else {
        panic!("a session under it is locked");
    };
    assert_eq!(
        why.refusal(&state.session_record("hub-2").unwrap()),
        "this session cannot archive itself while sessions under it are locked: `locked` \
         (\"locked\"). The user has to unlock them first"
    );
    assert_eq!(status_of(&state, "hub-2"), Some(Idle));

    state
        .store
        .insert_session(&bound_session("bound", Idle, "hub"))
        .unwrap();
    let Finish::Refused(why) = archive_finished(
        &state,
        &state.admit_change().unwrap(),
        "bound",
        Finished::Team,
    )
    .unwrap() else {
        panic!("a session that reports to an owner does not archive itself");
    };
    assert!(why
        .refusal(&state.session_record("bound").unwrap())
        .starts_with("this session reports to an owner, so it does not archive itself"));
}

/// Once a planned stop has raised its handover barrier, no session is archived or deleted, by the
/// user's request or a session's own tool alike, and the refusal changes nothing.
#[tokio::test]
async fn nothing_is_archived_or_deleted_once_the_handover_barrier_is_raised() {
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-archive-barrier");
    for (id, status) in [
        ("worker", SessionStatus::Idle),
        ("archived", SessionStatus::Archived),
    ] {
        state
            .store
            .insert_session(&project_session(id, AgentId::TEST, status))
            .unwrap();
    }
    state.settle_for_planned_stop().await;

    for refused in [
        archive_session(&state, "worker").err(),
        archive_requested(
            &state,
            "worker".to_string(),
            Vec::new(),
            Vec::new(),
            Vec::new(),
        )
        .await
        .err(),
        delete_requested(
            &state,
            "archived".to_string(),
            false,
            false,
            Vec::new(),
            Vec::new(),
        )
        .await
        .err(),
    ] {
        let err = refused.expect("refused");
        assert_eq!(code_of(&err), error_code::DAEMON_SHUTTING_DOWN);
    }
    assert_eq!(status_of(&state, "worker"), Some(SessionStatus::Idle));
    assert_eq!(status_of(&state, "archived"), Some(SessionStatus::Archived));
}
