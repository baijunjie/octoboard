//! What the confirmation of each guarded operation tells, and that carrying it out does what was
//! told.

use super::confirmations::{archived, asked, background_task, fixture, queue, scratch_state};
use super::support::{actions, answer, id_of, permission, publish, refusal, tool};
use crate::branch_origin::repo_key;
use crate::coordinator::account_switch::switch_session_account_with;
use crate::coordinator::handoff::{handoff_session_with, Handoff};
use crate::coordinator::launch::LaunchEdit;
use crate::git::repo_files::repository_of;
use crate::mcp::test_support::{
    account, hub_session, project_session, with_status, workspace, RepoState,
};
use crate::protocol::{notice_code, AgentId, Event, Role, Session, SessionStatus, Workspace};
use crate::session::term::Shape;
use crate::state::AppState;
use crate::test_support::{
    app_state, branch_made_by, git, insert_project, output_containing, repo_with, running,
    stand_in_launch, stand_in_launch_echoing, until, Launched, ScratchDir, StandIn,
};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::{Arc, Mutex};

#[tokio::test]
async fn a_removal_names_what_goes_with_it() {
    let fixture = fixture("external-confirm-details").await;
    let state = &fixture.state;
    let project_path = fixture.dir.join("project-1").to_string_lossy().into_owned();

    tool(
        state,
        "save_memory",
        json!({ "workspace": "workspace-1", "summary": "Workspace rule", "content": "Rule" }),
    )
    .await
    .unwrap();
    let workspace = asked(
        state,
        "delete_workspace",
        json!({ "workspace": "workspace-1" }),
    )
    .await;
    let told = workspace["details"].to_string();
    for named in [
        "starter",
        "mine",
        "archived-of-a",
        "project-3",
        "Workspace rule",
        "Nightly dependency check",
        &project_path,
    ] {
        assert!(told.contains(named), "{named}: {told}");
    }

    let project = asked(
        state,
        "delete_project",
        json!({ "project": "project-1", "delete_memory": true }),
    )
    .await;
    assert_eq!(project["details"]["directory"], project_path);
    let told = project["details"].to_string();
    for named in ["starter", "Release on Fridays", "Nightly dependency check"] {
        assert!(told.contains(named), "{named}: {told}");
    }
    for (argument, value) in [
        ("delete_memory", true),
        ("trash_directory", false),
        ("stop_sessions", false),
    ] {
        let option = project["options"]
            .as_array()
            .unwrap()
            .iter()
            .find(|option| option["argument"] == argument)
            .unwrap_or_else(|| panic!("{argument}: {project}"));
        assert_eq!(option["value"], value, "{argument}");
        assert!(!option["effect"].as_str().unwrap().is_empty(), "{argument}");
    }

    let market = asked(
        state,
        "remove_extension_marketplace",
        json!({ "marketplace": "market-1" }),
    )
    .await;
    assert!(
        !market["details"].to_string().contains("fixture-secret"),
        "{market}"
    );
}

#[tokio::test]
async fn an_archive_asks_only_when_something_is_at_stake() {
    type Arrange = fn(&Arc<AppState>);
    let at_stake: [(&str, &str, Arrange); 4] = [
        ("busy", "loose", |state| {
            with_status(state, "loose", SessionStatus::Working)
        }),
        ("background task", "loose", |state| {
            background_task(state, "loose")
        }),
        ("queued message", "loose", |state| {
            queue(state, "loose", "q1")
        }),
        ("sessions below", "starter", |_| {}),
    ];
    for (case, session, arrange) in at_stake {
        let (state, _dir) = scratch_state("external-confirm-archive");
        arrange(&state);
        let action = asked(&state, "archive_session", json!({ "session": session })).await;
        assert_eq!(action["session"], session, "{case}");
        assert!(!archived(&state, session), "{case}");
        let told = action["details"].to_string();
        assert!(told.contains(session), "{case}: {told}");
        match case {
            "background task" => {
                assert!(told.contains("serve the preview"), "{told}");
                assert!(!told.contains("fixture-secret"), "{told}");
            }
            "queued message" => {
                assert_eq!(
                    action["details"]["sessions"][0]["queued_messages_lost"], 1,
                    "{told}"
                );
            }
            "sessions below" => assert!(told.contains("mine"), "{told}"),
            _ => {}
        }
    }

    let (state, _dir) = scratch_state("external-confirm-archive-idle");
    let done = tool(&state, "archive_session", json!({ "session": "loose" }))
        .await
        .unwrap();
    assert_ne!(done["status"], "confirmation_required", "{done}");
    assert!(archived(&state, "loose"));
    assert!(actions(&state).await.is_empty());
}

fn local_branches(repo: &Path) -> BTreeSet<String> {
    let listed = git(
        repo,
        &["for-each-ref", "--format=%(refname:short)", "refs/heads"],
    );
    String::from_utf8(listed)
        .unwrap()
        .lines()
        .map(str::to_owned)
        .collect()
}

/// A branch of `kid`'s holding a commit no other branch has.
fn unmerged_branch(repo: &RepoState) {
    repo.branch("feature", "kid");
    commit_on(&repo.repo, "feature", "work");
}

fn commit_on(repo: &Path, branch: &str, file: &str) {
    git(repo, &["switch", "-q", branch]);
    std::fs::write(repo.join(file), file).unwrap();
    git(repo, &["add", "-A"]);
    git(repo, &["commit", "-q", "-m", file]);
    git(repo, &["switch", "-q", "-"]);
}

#[tokio::test]
async fn an_archive_asks_about_a_branch_git_would_keep_and_says_what_is_removed() {
    let merged = RepoState::new("external-confirm-merged-branch");
    merged.branch("feature", "kid");
    let done = tool(
        &merged.state,
        "archive_session",
        json!({ "session": "kid" }),
    )
    .await
    .unwrap();
    assert_ne!(done["status"], "confirmation_required", "{done}");
    assert!(archived(&merged.state, "kid"));

    let repo = RepoState::new("external-confirm-unmerged-branch");
    unmerged_branch(&repo);
    let action = asked(&repo.state, "archive_session", json!({ "session": "kid" })).await;
    let branch = action["details"]["branches"][0].clone();
    assert_eq!(branch["branch"], "feature", "{action}");
    assert_eq!(branch["removed"], false);
    assert_eq!(branch["needs_force_remove"], true);
    assert!(!archived(&repo.state, "kid"));

    // The force that names the branch of an item as it was listed.
    let force_of = |branch: &Value| {
        let mut force = branch.clone();
        force.as_object_mut().unwrap().retain(|key, _| {
            [
                "kind",
                "repository",
                "branch",
                "path",
                "state",
                "uncommitted",
                "tip",
            ]
            .contains(&key.as_str())
        });
        force
    };
    let forced = asked(
        &repo.state,
        "archive_session",
        json!({ "session": "kid", "force_remove": [force_of(&branch)] }),
    )
    .await;
    assert_eq!(
        forced["details"]["branches"][0]["removed"], true,
        "{forced}"
    );

    // The branch moved on since the user was asked, so the force no longer names it as it is.
    commit_on(&repo.repo, "feature", "more-work");
    let again = answer(&repo.state, &id_of(&forced), "confirm")
        .await
        .unwrap();
    assert_eq!(again["changed"], true, "{again}");
    assert_eq!(again["executed"], false);
    assert!(!archived(&repo.state, "kid"));

    // Spelled otherwise than listed in a part that does not count for a branch, the force reaches
    // it all the same, and is shown to.
    let mut loose = force_of(&again["action"]["details"]["branches"][0]);
    loose["uncommitted"] = json!(true);
    let loosely = asked(
        &repo.state,
        "archive_session",
        json!({ "session": "kid", "force_remove": [loose] }),
    )
    .await;
    assert_eq!(
        loosely["details"]["branches"][0]["removed"], true,
        "{loosely}"
    );
    assert!(local_branches(&repo.repo).contains("feature"));

    let done = answer(&repo.state, &id_of(&loosely), "confirm")
        .await
        .unwrap();

    assert_eq!(done["status"], "done", "{done}");
    assert!(archived(&repo.state, "kid"));
    // What goes along is removed after the call has answered.
    until("the forced branch is deleted", || {
        !local_branches(&repo.repo).contains("feature")
    })
    .await;
}

#[tokio::test]
async fn a_project_folder_is_trashed_only_once_confirmed() {
    let fixture = fixture("external-confirm-trash").await;
    let state = &fixture.state;
    let folder = fixture.dir.join("project-3");
    let given = json!({ "project": "project-3", "trash_directory": true, "inspection": "stale" });
    let refused = tool(state, "delete_project", given).await.unwrap_err();
    assert!(refused.to_string().contains("`inspection`"), "{refused}");
    let action = asked(
        state,
        "delete_project",
        json!({ "project": "project-3", "trash_directory": true }),
    )
    .await;
    assert!(folder.join("kept.txt").exists());
    assert_eq!(
        action["details"]["directory"],
        folder.to_string_lossy().as_ref()
    );
    assert!(!action.to_string().contains("\"inspection\""), "{action}");

    answer(state, &id_of(&action), "confirm").await.unwrap();
    assert!(!folder.exists());
    assert!(state.store.get_project("project-3").unwrap().is_none());
}

/// A worktree of `repo` outside the project's folder, on a new branch `kid` made, holding a file
/// no commit has.
fn dirty_worktree(repo: &RepoState, dir: &Path, branch: &str) -> std::path::PathBuf {
    let worktree = dir.join(branch);
    repo.branch(branch, "kid");
    git(
        &repo.repo,
        &["worktree", "add", "-q", worktree.to_str().unwrap(), branch],
    );
    std::fs::write(worktree.join("new.txt"), "untracked").unwrap();
    worktree
}

#[tokio::test(flavor = "multi_thread")]
async fn a_removal_with_the_folder_shows_every_unlocked_outside_worktree_as_going() {
    let repo = RepoState::new("external-confirm-project-worktrees");
    let worktrees = ScratchDir::new("external-confirm-project-worktrees-outside");
    let feature = dirty_worktree(&repo, &worktrees, "feature");
    let locked = dirty_worktree(&repo, &worktrees, "held");
    git(&repo.repo, &["worktree", "lock", locked.to_str().unwrap()]);

    let action = asked(
        &repo.state,
        "delete_project",
        json!({ "project": "repo", "trash_directory": true }),
    )
    .await;
    let outcome = |kind: &str, branch: &str| {
        let item = action["details"]["branches"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["kind"] == kind && item["branch"] == branch)
            .unwrap_or_else(|| panic!("{kind} {branch}: {action}"));
        (
            item["removed"].as_bool().unwrap(),
            item["needs_force_remove"].as_bool().unwrap(),
        )
    };
    assert_eq!(outcome("worktree", "feature"), (true, false));
    assert_eq!(outcome("worktree", "held"), (false, true));

    answer(&repo.state, &id_of(&action), "confirm")
        .await
        .unwrap();

    // The repository goes with the folder, so only an outside worktree is left to look at.
    assert!(!repo.repo.exists());
    until("the worktree shown as going is gone", || !feature.exists()).await;
}

#[tokio::test]
async fn a_process_to_keep_must_be_one_of_the_sessions_archived() {
    let (state, _dir) = scratch_state("external-confirm-keep");
    let refused = refusal(
        tool(
            &state,
            "archive_session",
            json!({ "session": "loose", "keep_processes": ["123:456"] }),
        )
        .await,
    );
    assert!(
        refused["message"].as_str().unwrap().contains("123:456"),
        "{refused}"
    );
    assert!(!archived(&state, "loose"));
    assert!(actions(&state).await.is_empty());
}

#[tokio::test]
async fn a_model_change_asks_only_when_it_restarts_the_session() {
    let (state, _dir) = scratch_state("external-confirm-model");
    crate::test_support::offer_models(&state, AgentId::CLAUDE, &[("opus", &["high"])]);
    let change = json!({ "session": "loose", "model": "opus" });
    let _live = running(&state, "loose");
    with_status(&state, "of-a", SessionStatus::Interrupted);
    let action = asked(&state, "set_session_model", change).await;
    assert_eq!(action["session"], "loose", "{action}");

    let done = tool(
        &state,
        "set_session_model",
        json!({ "session": "of-a", "model": "opus" }),
    )
    .await
    .unwrap();
    assert_ne!(done["status"], "confirmation_required", "{done}");

    // Running on these settings already, so nothing is restarted.
    let recorded = Some(Some("opus".to_string()));
    assert!(state
        .store
        .set_session_launch_unless_archived("loose", &recorded, &None, &Default::default(), None)
        .unwrap());
    let done = tool(
        &state,
        "set_session_model",
        json!({ "session": "loose", "model": "opus" }),
    )
    .await
    .unwrap();
    assert_eq!(done["status"], "done", "{done}");
}

#[tokio::test]
async fn a_session_is_started_on_a_half_shared_account_only_once_confirmed() {
    let fixture = fixture("external-confirm-half-shared").await;
    let state = &fixture.state;
    state
        .store
        .set_account_sharing("claude-b", true, true)
        .unwrap();
    let opened = asked(
        state,
        "open_session",
        json!({
            "workspace": "workspace-1",
            "project": "project-1",
            "agent": "claude",
            "account": "claude-b",
        }),
    )
    .await;
    assert_eq!(opened["details"]["account_sharing_unfinished"], "Second");

    let mut stopped = state.session_record("loose").unwrap();
    stopped.id = "stopped".to_string();
    stopped.status = SessionStatus::Interrupted;
    stopped.account_id = Some("claude-b".to_string());
    state.store.insert_session(&stopped).unwrap();
    let resumed = asked(state, "resume_session", json!({ "session": "stopped" })).await;
    assert_eq!(resumed["details"]["account_sharing_unfinished"], "Second");

    let switched = asked(
        state,
        "switch_session_account",
        json!({ "session": "of-a", "account": "claude-b" }),
    )
    .await;
    assert_eq!(switched["details"]["account_sharing_unfinished"], "Second");
}

#[tokio::test]
async fn a_handoff_onto_a_half_shared_account_says_so() {
    let fixture = fixture("external-confirm-handoff-half-shared").await;
    let state = &fixture.state;
    let mut record = state.session_record("loose").unwrap();
    record.agent = AgentId::CODEX;
    state.save_session(&record).unwrap();
    let handoff = json!({ "session": "loose", "agent": "claude", "account": "claude-b" });

    let shared = asked(state, "handoff_session", handoff.clone()).await;
    assert!(
        shared["details"]
            .get("account_sharing_unfinished")
            .is_none(),
        "{shared}"
    );
    state
        .store
        .set_account_sharing("claude-b", true, true)
        .unwrap();
    let half = asked(state, "handoff_session", handoff).await;
    assert_eq!(
        half["details"]["account_sharing_unfinished"], "Second",
        "{half}"
    );
}

/// `original`, a running session with what a move takes along: a queued message, responsibility
/// for the branch `one`, the session `owned` under it, and its own owner, `hub`.
struct Moving {
    state: Arc<AppState>,
    repo: ScratchDir,
    live: StandIn,
    _dir: ScratchDir,
}

fn moving(name: &str) -> Moving {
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
    let repo = repo_with(&format!("{name}-repo"), &[(b"a.txt", b"one\n")]);
    insert_project(&state, &repo);
    for id in ["claude-a", "claude-b"] {
        let config = dir.join(id);
        std::fs::create_dir_all(&config).unwrap();
        state
            .store
            .insert_account(&account(
                id,
                AgentId::CLAUDE,
                id,
                config.to_string_lossy().into_owned(),
            ))
            .unwrap();
    }
    state.store.insert_session(&hub_session("hub")).unwrap();
    for (id, owner, role) in [
        ("original", "hub", Role::Coordinator),
        ("owned", "original", Role::Worker),
    ] {
        let session = Session {
            project_id: Some("p1".to_string()),
            account_id: Some("claude-a".to_string()),
            has_conversation: true,
            role,
            ..project_session(id, "workspace-1", Some(owner))
        };
        state.store.insert_session(&session).unwrap();
    }
    let live = running(&state, "original");
    // So that a move, which ends this process, learns that it has ended.
    crate::coordinator::exit_watch::watch_exit(&state, (*live).clone());
    branch_made_by(&state, &repo, "one", "original");
    queue(&state, "original", "q1");
    Moving {
        state,
        repo,
        live,
        _dir: dir,
    }
}

/// Has `original` wait on the user at a permission prompt.
fn at_a_prompt(moving: &Moving) {
    with_status(&moving.state, "original", SessionStatus::WaitingUser);
    publish(&moving.state, &moving.live, "i1", permission());
}

fn responsible(moving: &Moving, branch: &str) -> String {
    let key = repo_key(&repository_of(&moving.repo).unwrap());
    moving
        .state
        .store
        .branch_origins(&key)
        .unwrap()
        .into_iter()
        .find(|origin| origin.branch == branch)
        .unwrap()
        .responsible_session
}

fn queued(state: &AppState, session: &str) -> usize {
    state.queued_messages(session).unwrap().len()
}

fn shown(state: &AppState, session: &str) -> Session {
    state.wire_session(state.session_record(session).unwrap())
}

/// The descriptions of the background tasks a move's confirmation says end.
fn tasks_ending(details: &Value) -> Vec<&str> {
    details["background_tasks_ending"]
        .as_array()
        .unwrap_or_else(|| panic!("no background_tasks_ending: {details}"))
        .iter()
        .map(|task| task["description"].as_str().unwrap())
        .collect()
}

/// Switches `original` to `claude-b` as a confirmed call does, with a stand-in for the agent.
async fn switch_original(state: &Arc<AppState>) -> Vec<StandIn> {
    let started = Arc::new(Mutex::new(Vec::<StandIn>::new()));
    let launches = Arc::new(Mutex::new(Vec::<Launched>::new()));
    switch_session_account_with(
        state,
        "original",
        Some(Some("claude-b".to_string())),
        None,
        None,
        LaunchEdit::default(),
        || Ok(HashMap::new()),
        stand_in_launch(&started, &launches, || {}),
    )
    .await
    .unwrap();
    let mut started = started.lock().unwrap();
    std::mem::take(&mut *started)
}

// The confirmed moves are made here with stand-ins for the agents, which answering the
// confirmations would launch for real.
#[tokio::test(flavor = "multi_thread")]
async fn a_handoffs_confirmation_says_what_the_handoff_then_moves_and_ends() {
    let moving = moving("external-confirm-handoff-moves");
    let state = &moving.state;
    with_status(state, "original", SessionStatus::Idle);
    background_task(state, "original");
    state
        .outbox
        .push("original", "Then tag the release")
        .expect("accepted");
    let action = asked(
        state,
        "handoff_session",
        json!({ "session": "original", "agent": "codex" }),
    )
    .await;
    let details = &action["details"];
    assert_eq!(details["session"]["session"], "original", "{details}");
    assert_eq!(tasks_ending(details), ["serve the preview"]);
    // The one on the composer queue goes with the archive; delivery's goes on.
    assert_eq!(details["queued_messages_discarded"], 1, "{details}");
    assert_eq!(details["queued_messages_moving"], 1, "{details}");
    assert_eq!(details["processes_moving"], json!([]), "{details}");
    assert_eq!(details["branches_moving"], json!(["one"]), "{details}");
    let owned: Vec<&str> = details["owned_sessions_moving"]
        .as_array()
        .unwrap()
        .iter()
        .map(|session| session["session"].as_str().unwrap())
        .collect();
    assert_eq!(owned, ["owned"], "{details}");
    assert_eq!(details["owner_moving"], "hub", "{details}");
    assert_eq!(shown(state, "original").status, SessionStatus::Idle);
    assert_eq!(queued(state, "original"), 1);

    let started = Arc::new(Mutex::new(Vec::<StandIn>::new()));
    let launches = Arc::new(Mutex::new(Vec::<Launched>::new()));
    let mut events = state.subscribe();
    let moved = handoff_session_with(
        state,
        Handoff {
            session: "original".to_string(),
            agent: AgentId::CODEX,
            account: None,
            model: None,
            effort: None,
            compatibility: Default::default(),
            title: None,
            note: None,
            asked_by: None,
            terminal_appearance: None,
        },
        stand_in_launch_echoing(&started, &launches, "handoff-input-ready", || {}),
    )
    .await
    .unwrap();
    let receiving = moved.receiving.id.as_str();

    let original = shown(state, "original");
    assert_eq!(original.status, SessionStatus::Archived);
    assert!(original.background_tasks.is_empty());
    assert_eq!(responsible(&moving, "one"), receiving);
    let owned = state.session_record("owned").unwrap();
    assert_eq!(owned.bound_to.as_deref(), Some(receiving));
    assert_eq!(moved.receiving.bound_to.as_deref(), Some("hub"));
    // The composer's message is handed back to the user, as the confirmation said.
    assert_eq!(queued(state, "original"), 0);
    let mut discarded = Vec::new();
    while let Ok(event) = events.try_recv() {
        if let Event::SessionNotice { session, code, .. } = event {
            if code == notice_code::QUEUED_MESSAGE_DISCARDED {
                discarded.push(session);
            }
        }
    }
    assert_eq!(discarded, ["original"]);
    let started = started.lock().unwrap();
    let live = started
        .iter()
        .find(|live| live.id == receiving)
        .expect("started by the handoff");
    let written = output_containing(live, "Then tag the release");
    assert!(written.contains("Then tag the release"), "{written}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_switchs_confirmation_says_what_the_switch_then_keeps_and_ends() {
    for at_prompt in [true, false] {
        let case = if at_prompt { "at a prompt" } else { "idle" };
        let moving = moving("external-confirm-switch-keeps");
        let state = &moving.state;
        if at_prompt {
            at_a_prompt(&moving);
        } else {
            with_status(state, "original", SessionStatus::Idle);
            background_task(state, "original");
        }
        state
            .outbox
            .push("original", "Then tag the release")
            .expect("accepted");
        let action = asked(
            state,
            "switch_session_account",
            json!({ "session": "original", "account": "claude-b" }),
        )
        .await;
        let details = &action["details"];
        assert_eq!(details["session"]["session"], "original", "{case}");
        if at_prompt {
            assert_eq!(details["prompt_ending"], true, "{details}");
        } else {
            assert_ne!(details["prompt_ending"], true, "{details}");
            assert_eq!(tasks_ending(details), ["serve the preview"]);
        }
        assert_eq!(details["queued_messages_staying"], 2, "{case}: {details}");
        assert_eq!(details["processes_carried_over"], json!([]), "{case}");
        let account = || shown(state, "original").account_id;
        assert_eq!(account().as_deref(), Some("claude-a"), "{case}");

        let _relaunched = switch_original(state).await;

        let switched = shown(state, "original");
        assert_eq!(account().as_deref(), Some("claude-b"), "{case}");
        assert!(switched.interaction.is_none(), "{case}: {switched:?}");
        assert!(switched.background_tasks.is_empty(), "{case}");
        assert_eq!(queued(state, "original"), 1, "{case}");
        let owned = state.session_record("owned").unwrap();
        assert_eq!(owned.bound_to.as_deref(), Some("original"), "{case}");
        assert_eq!(responsible(&moving, "one"), "original", "{case}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_switchs_confirmation_names_the_background_tasks_of_a_session_waiting_at_a_prompt() {
    let moving = moving("external-confirm-switch-prompt-tasks");
    let state = &moving.state;
    at_a_prompt(&moving);
    background_task(state, "original");
    assert_eq!(state.background_tasks_of("original").len(), 1);

    let action = asked(
        state,
        "switch_session_account",
        json!({ "session": "original", "account": "claude-b" }),
    )
    .await;

    // The switch ends the process, and the task with it.
    assert_eq!(tasks_ending(&action["details"]), ["serve the preview"]);

    // So does an archive.
    let action = asked(state, "archive_session", json!({ "session": "original" })).await;
    let listed = action["details"]["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|session| session["session"] == "original")
        .unwrap();
    assert_eq!(
        listed["background_tasks"][0]["description"], "serve the preview",
        "{action}"
    );
}

#[tokio::test]
async fn binding_and_releasing_say_which_session_and_owner_and_do_that() {
    let (state, _dir) = scratch_state("external-confirm-owner");
    let state = &state;
    let _owner = running(state, "a");

    let bind = asked(
        state,
        "bind_session",
        json!({ "session": "loose", "owner": "a" }),
    )
    .await;
    assert_eq!(bind["details"]["session"]["session"], "loose", "{bind}");
    assert_eq!(bind["details"]["owner"]["session"], "a", "{bind}");
    assert_eq!(state.session_record("loose").unwrap().bound_to, None);
    answer(state, &id_of(&bind), "confirm").await.unwrap();
    let loose = state.session_record("loose").unwrap();
    assert_eq!(loose.bound_to.as_deref(), Some("a"));

    let release = asked(state, "release_session", json!({ "session": "mine" })).await;
    assert_eq!(
        release["details"]["session"]["session"], "mine",
        "{release}"
    );
    assert_eq!(
        release["details"]["owner"]["session"], "starter",
        "{release}"
    );
    let mine = state.session_record("mine").unwrap();
    assert_eq!(mine.bound_to.as_deref(), Some("starter"));
    answer(state, &id_of(&release), "confirm").await.unwrap();
    assert_eq!(state.session_record("mine").unwrap().bound_to, None);
}

/// The session ids of the list `details[field]`, none for a list left out.
fn sessions_in(details: &Value, field: &str) -> BTreeSet<String> {
    details[field]
        .as_array()
        .into_iter()
        .flatten()
        .map(|session| session["session"].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test]
async fn deleting_a_session_names_what_goes_and_who_loses_an_owner() {
    let (state, _dir) = scratch_state("external-confirm-delete-session");
    let state = &state;
    use SessionStatus::{Archived, Idle};
    let mut top = hub_session("top");
    top.status = Archived;
    state.store.insert_session(&top).unwrap();
    for (id, owner, role, status) in [
        ("below", "top", Role::Coordinator, Archived),
        ("deeper", "below", Role::Worker, Archived),
        ("alive-under-below", "below", Role::Worker, Idle),
        ("alive-under-top", "top", Role::Coordinator, Idle),
        // Below a session that stays, so it stays too and keeps its owner.
        (
            "archived-under-alive",
            "alive-under-top",
            Role::Worker,
            Archived,
        ),
    ] {
        let mut session = project_session(id, "workspace-1", Some(owner));
        session.role = role;
        session.status = status;
        state.store.insert_session(&session).unwrap();
    }
    let owners = || -> HashMap<String, Option<String>> {
        let sessions = state.store.list_sessions().unwrap();
        sessions
            .into_iter()
            .map(|session| (session.id, session.bound_to))
            .collect()
    };
    let before = owners();

    let action = asked(state, "delete_session", json!({ "session": "top" })).await;
    let going = sessions_in(&action["details"], "sessions");
    let losing = sessions_in(&action["details"], "sessions_losing_their_owner");
    assert_eq!(owners(), before);
    answer(state, &id_of(&action), "confirm").await.unwrap();

    let after = owners();
    let removed: BTreeSet<String> = before
        .keys()
        .filter(|id| !after.contains_key(*id))
        .cloned()
        .collect();
    // Without an owner: the one it had is no longer there.
    let orphaned: BTreeSet<String> = after
        .iter()
        .filter(|(_, owner)| {
            owner
                .as_ref()
                .is_some_and(|owner| !after.contains_key(owner))
        })
        .map(|(id, _)| id.clone())
        .collect();
    let named =
        |ids: &[&str]| -> BTreeSet<String> { ids.iter().map(|id| id.to_string()).collect() };
    assert_eq!(removed, named(&["top", "below", "deeper"]));
    assert_eq!(going, removed, "{action}");
    assert_eq!(orphaned, named(&["alive-under-below", "alive-under-top"]));
    assert_eq!(losing, orphaned, "{action}");
    assert_eq!(
        after["archived-under-alive"].as_deref(),
        Some("alive-under-top")
    );
}

#[tokio::test]
async fn the_messages_an_archive_loses_include_the_ones_delivery_holds_each_counted_once() {
    let (state, _dir) = scratch_state("external-confirm-held-messages");
    let keep = |text: &str| {
        state
            .keep_message_if_not_running("loose", text)
            .unwrap()
            .expect("kept")
    };
    // Kept and queued alike, and kept alone.
    state.queue_kept_message("loose", "kept and queued", keep("kept and queued"));
    let lost = |action: &Value| action["details"]["sessions"][0]["queued_messages_lost"].clone();
    let action = asked(&state, "archive_session", json!({ "session": "loose" })).await;
    assert_eq!(lost(&action), 1, "{action}");

    keep("kept alone");
    queue(&state, "loose", "q1");
    state
        .outbox
        .push_shaped("loose", "/compact", Shape::Command, false)
        .expect("accepted");
    // More than the user was shown is asked again.
    let again = answer(&state, &id_of(&action), "confirm").await.unwrap();
    assert_eq!(again["changed"], true, "{again}");
    assert_eq!(lost(&again["action"]), 4, "{again}");
    assert!(!archived(&state, "loose"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_handoffs_confirmation_counts_what_cannot_go_on_as_text_as_discarded() {
    let moving = moving("external-confirm-handoff-shaped");
    let state = &moving.state;
    with_status(state, "original", SessionStatus::Idle);
    state
        .outbox
        .push("original", "Then tag the release")
        .expect("accepted");
    state
        .outbox
        .push_shaped("original", "/compact", Shape::Command, false)
        .expect("accepted");

    let action = asked(
        state,
        "handoff_session",
        json!({ "session": "original", "agent": "codex" }),
    )
    .await;

    let details = &action["details"];
    assert_eq!(details["queued_messages_discarded"], 2, "{details}");
    assert_eq!(details["queued_messages_moving"], 1, "{details}");
}
