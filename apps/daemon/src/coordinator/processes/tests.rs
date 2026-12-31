//! The requests over real processes: a stand-in agent whose shell commands each start a
//! terminal session of their own, as an agent CLI's do.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::{
    long_running, ASK_AFTER, ASK_AFTER_OVERRIDE, COUNT_WAIT_OVERRIDE, LIST_FLOOR_OVERRIDE,
};
use crate::coordinator::account_switch::switch_session_account_with;
use crate::coordinator::handle;
use crate::coordinator::handoff::{handoff_session_with, Handoff};
use crate::coordinator::launch::LaunchEdit;
use crate::platform::proc::ProcessIdentity;
use crate::processes::ledger::AGENT_CONSOLE_OVERRIDE;
#[cfg(unix)]
use crate::protocol::UnkeepableReason;
use crate::protocol::{
    error_code, Account, AgentId, CodedError, Event, ProcessTarget, ProcessTree, RequestBody, Role,
    SessionStatus,
};
use crate::state::AppState;
#[cfg(windows)]
use crate::test_support::fixture::Steps;
use crate::test_support::{
    assert_stops_running, code_of, is_running, kill, project_session, running_leaving_one,
    stand_in_launch, stand_in_launch_echoing, stand_in_starting, stops_running, wait_for_pid,
    within, workspace_with_project_and_accounts, Background, KillOnDrop, Launched, StandIn,
    PATIENCE,
};
#[cfg(unix)]
use crate::test_support::{detached_sleep_in, perl_write};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// A stand-in agent for session `id` (with a stored record) that runs, in the background, one
/// command per file in `pid_files`: a process in a terminal session of its own that writes its pid
/// to the file and becomes `sleep`.
fn agent_with(state: &Arc<AppState>, id: &str, pid_files: &[&Path]) -> (StandIn, Vec<i32>) {
    state
        .store
        .insert_session(&project_session(id, AgentId::CLAUDE, SessionStatus::Idle))
        .unwrap();
    let live = stand_in_starting(
        id,
        pid_files
            .iter()
            .map(|file| Background::sleeper(file))
            .collect(),
    );
    state.register_live(live.clone());
    let pids = pid_files.iter().map(|file| wait_for_pid(file)).collect();
    (live, pids)
}

/// Lists `target` until `count` trees show, since the ledger attributes a process only once a
/// scan has seen it; every list reads the table, whatever the floor.
async fn trees_when(
    state: &Arc<AppState>,
    target: fn() -> ProcessTarget,
    count: usize,
) -> Vec<ProcessTree> {
    let deadline = Instant::now() + PATIENCE;
    loop {
        LIST_FLOOR_OVERRIDE.set(Some(Duration::ZERO));
        let trees = super::list(state, target()).await;
        LIST_FLOOR_OVERRIDE.set(None);
        let trees = trees.unwrap();
        if trees.len() == count {
            return trees;
        }
        assert!(Instant::now() < deadline, "never {count} trees: {trees:?}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// [`trees_when`] once every tree runs the `sleep` image its stand-in command ends in. On Unix a
/// stand-in command is a `perl` that writes its pid and then becomes `sleep`, whose memory
/// footprint is a fraction of `perl`'s, so a tree is measured only once it has settled in the image
/// it keeps; a count read after it then measures the same processes as the listing.
async fn sleeping_trees_when(
    state: &Arc<AppState>,
    target: fn() -> ProcessTarget,
    count: usize,
) -> Vec<ProcessTree> {
    let deadline = Instant::now() + PATIENCE;
    loop {
        let trees = trees_when(state, target, count).await;
        #[cfg(unix)]
        let settled = trees
            .iter()
            .all(|tree| tree.command.starts_with("/bin/sleep"));
        #[cfg(windows)]
        let settled = trees.iter().all(|tree| tree.command.contains("sleep"));
        if settled {
            return trees;
        }
        assert!(
            Instant::now() < deadline,
            "the trees never settled in sleep: {trees:?}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn session_s1() -> ProcessTarget {
    ProcessTarget::Session {
        session_id: "s1".to_string(),
    }
}

fn project_1() -> ProcessTarget {
    ProcessTarget::Project {
        project_id: "project-1".to_string(),
    }
}

/// A `sleep` working in `cwd`, which a test then removes, detached as an agent's leftover is.
#[cfg(unix)]
fn sleeper_in(cwd: &Path) -> i32 {
    detached_sleep_in(cwd, 60)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_lists_its_trees_and_a_session_without_a_process_or_a_record_is_refused() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-session");
    let (_live, pids) = agent_with(&state, "s1", &[&dir.join("one")]);
    let _guard = KillOnDrop(pids.clone());
    state
        .store
        .insert_session(&project_session(
            "s2",
            AgentId::CLAUDE,
            SessionStatus::Interrupted,
        ))
        .unwrap();

    let trees = trees_when(&state, session_s1, 1).await;
    assert_eq!(trees[0].session_id.as_deref(), Some("s1"));
    assert!(trees[0].id.starts_with(&format!("{}:", pids[0])));
    assert!(trees[0].command.contains("sleep"), "{:?}", trees[0]);
    // A `list_processes` answer says which ports serve web pages, even when there is none.
    assert_eq!(trees[0].http_ports, Some(Vec::new()));
    assert!(serde_json::to_string(&trees[0])
        .unwrap()
        .contains("\"http_ports\":[]"));

    let not_running = super::list(
        &state,
        ProcessTarget::Session {
            session_id: "s2".to_string(),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&not_running), error_code::SESSION_NOT_RUNNING);
    let unknown = super::list(
        &state,
        ProcessTarget::Session {
            session_id: "nobody".to_string(),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&unknown), error_code::UNKNOWN_SESSION);
}

#[tokio::test(flavor = "multi_thread")]
// Unix only: a leftover is a process working in a removed directory, which Windows never lets a
// process's directory be.
#[cfg(unix)]
async fn a_project_lists_its_running_sessions_trees_and_its_leftovers_without_a_session() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-project");
    let (_live, pids) = agent_with(&state, "s1", &[&dir.join("one")]);
    let _guard = KillOnDrop(pids);
    let gone = dir.join("no-such-project").join(".worktrees").join("gone");
    std::fs::create_dir_all(&gone).unwrap();
    let left_id = sleeper_in(&gone);
    let _left = KillOnDrop(vec![left_id]);
    std::fs::remove_dir(&gone).unwrap();

    let trees = trees_when(&state, project_1, 2).await;
    let leftover = trees
        .iter()
        .find(|tree| tree.id.starts_with(&format!("{left_id}:")))
        .expect("the leftover");
    assert_eq!(leftover.session_id, None);
    assert!(leftover.cwd_missing);
    assert!(
        trees.iter().all(|tree| tree.http_ports == Some(Vec::new())),
        "{trees:?}"
    );
    assert_eq!(
        trees
            .iter()
            .filter(|tree| tree.session_id.as_deref() == Some("s1"))
            .count(),
        1
    );

    let unknown = super::list(
        &state,
        ProcessTarget::Project {
            project_id: "nowhere".to_string(),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&unknown), error_code::UNKNOWN_PROJECT);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_stop_ends_the_named_trees_alone_and_names_only_those_it_stopped() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-stop");
    // Besides the session's two trees, one no session owns: a leftover on Unix; on Windows, where
    // a directory a process works in cannot be removed and nothing is left behind in one, a
    // third tree of the session that the user keeps.
    #[cfg(unix)]
    let (_live, pids) = agent_with(&state, "s1", &[&dir.join("one"), &dir.join("two")]);
    #[cfg(windows)]
    let (_live, pids) = agent_with(
        &state,
        "s1",
        &[&dir.join("one"), &dir.join("two"), &dir.join("three")],
    );
    let _guard = KillOnDrop(pids.clone());
    #[cfg(unix)]
    let (left, _left) = {
        let gone = dir.join("no-such-project").join("gone");
        std::fs::create_dir_all(&gone).unwrap();
        let left = sleeper_in(&gone);
        let guard = KillOnDrop(vec![left]);
        std::fs::remove_dir(&gone).unwrap();
        (left, guard)
    };
    #[cfg(windows)]
    let left = {
        let trees = trees_when(&state, session_s1, 3).await;
        let kept = trees
            .iter()
            .find(|tree| tree.id.starts_with(&format!("{}:", pids[2])))
            .unwrap()
            .id
            .clone();
        assert_eq!(super::keep(&state, vec![kept]).await.unwrap().len(), 1);
        pids[2]
    };
    let trees = trees_when(&state, project_1, 3).await;
    let by_pid = |pid: u32| {
        trees
            .iter()
            .find(|tree| tree.id.starts_with(&format!("{pid}:")))
            .expect("tree")
            .id
            .clone()
    };
    let (first, leftover) = (by_pid(pids[0] as u32), by_pid(left as u32));

    let reply = handle(
        &state,
        Some("r".to_string()),
        RequestBody::StopProcesses {
            ids: vec![first.clone(), leftover.clone(), "1:1".to_string()],
        },
    )
    .await
    .unwrap();
    let Some(Event::ProcessesStopped {
        id,
        ids,
        not_stopped,
    }) = reply
    else {
        panic!("not processes_stopped");
    };
    assert_eq!(id.as_deref(), Some("r"));
    assert_eq!(ids, vec![first, leftover]);
    assert!(not_stopped.is_empty(), "{not_stopped:?}");
    assert_stops_running(pids[0]);
    assert_stops_running(left);
    assert!(is_running(pids[1]), "a tree not named was stopped");
}

/// A kept tree leaves its session's list for its project's, as one no session owns, and is
/// stopped only when the user asks.
#[tokio::test(flavor = "multi_thread")]
async fn a_kept_tree_is_listed_under_its_project_as_no_sessions() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-keep");
    let (_live, pids) = agent_with(&state, "s1", &[&dir.join("one"), &dir.join("two")]);
    let _guard = KillOnDrop(pids.clone());
    let trees = trees_when(&state, session_s1, 2).await;
    let kept = trees
        .iter()
        .find(|tree| tree.id.starts_with(&format!("{}:", pids[0])))
        .unwrap()
        .id
        .clone();

    let reply = handle(
        &state,
        None,
        RequestBody::KeepProcesses {
            ids: vec![kept.clone(), "1:1".to_string()],
        },
    )
    .await
    .unwrap();
    let Some(Event::ProcessesKept { ids, .. }) = reply else {
        panic!("not processes_kept");
    };
    assert_eq!(ids, vec![kept.clone()]);
    let left = trees_when(&state, session_s1, 1).await;
    assert!(left[0].id.starts_with(&format!("{}:", pids[1])));
    assert!(!left[0].kept);
    let in_project = trees_when(&state, project_1, 2).await;
    let unowned: Vec<&ProcessTree> = in_project
        .iter()
        .filter(|tree| tree.session_id.is_none())
        .collect();
    assert_eq!(unowned.len(), 1, "{in_project:?}");
    assert_eq!(unowned[0].id, kept);
    assert!(unowned[0].kept && !unowned[0].cwd_missing);
    assert!(is_running(pids[0]));

    assert_eq!(
        super::stop(&state, vec![kept]).await.unwrap().stopped.len(),
        1
    );
    assert_stops_running(pids[0]);
    assert!(is_running(pids[1]));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_preflight_lists_only_the_trees_that_have_run_long_enough_and_only_when_asked() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-preflight");
    let (_live, pids) = agent_with(&state, "s1", &[&dir.join("one")]);
    let _guard = KillOnDrop(pids.clone());
    trees_when(&state, session_s1, 1).await;

    let inspect = |processes| {
        handle(
            &state,
            None,
            RequestBody::InspectSessionBranches {
                sessions: vec!["s1".to_string(), "unknown".to_string()],
                processes,
            },
        )
    };
    let Some(Event::SessionBranchesInspected { processes, .. }) = inspect(true).await.unwrap()
    else {
        panic!("not session_branches_inspected");
    };
    assert!(
        processes.is_empty(),
        "a tree younger than {ASK_AFTER:?}: {processes:?}"
    );
    // With the threshold lowered, the same tree is old enough.
    ASK_AFTER_OVERRIDE.set(Some(Duration::ZERO));
    let asked = inspect(true).await;
    ASK_AFTER_OVERRIDE.set(None);
    let Some(Event::SessionBranchesInspected { processes, .. }) = asked.unwrap() else {
        panic!("not session_branches_inspected");
    };
    assert_eq!(processes.len(), 1, "{processes:?}");
    assert!(processes[0].id.starts_with(&format!("{}:", pids[0])));
    assert_eq!(processes[0].session_id.as_deref(), Some("s1"));
    // Raising it past the tree's age hides the tree again.
    assert!(
        long_running(&state, vec!["s1".to_string()], Duration::from_secs(3600))
            .await
            .unwrap()
            .is_empty()
    );
    ASK_AFTER_OVERRIDE.set(Some(Duration::ZERO));
    let unasked = inspect(false).await;
    ASK_AFTER_OVERRIDE.set(None);
    let Some(Event::SessionBranchesInspected { processes, .. }) = unasked.unwrap() else {
        panic!("not session_branches_inspected");
    };
    assert!(processes.is_empty(), "listed without being asked for");
}

/// A tree whose top exited between the listing and the keep — a wrapper that ended, its child
/// reparented and now a top of its own — is still kept by the id the listing gave it, whatever
/// was listed since: what was in it then and still runs becomes the user's, and an archive
/// leaves it running.
#[tokio::test(flavor = "multi_thread")]
async fn a_tree_whose_top_exited_since_it_was_listed_is_kept_by_its_listed_id() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-top-exited");
    state
        .store
        .insert_session(&project_session("s1", AgentId::CLAUDE, SessionStatus::Idle))
        .unwrap();
    let (top_file, child_file, go) = (dir.join("top"), dir.join("child"), dir.join("go"));
    #[cfg(unix)]
    let wrapper = Background::perl(&format!(
        "{} my $c = fork(); if ($c == 0) {{ exec \"/bin/sleep\", \"300\" }} {} \
         select(undef, undef, undef, 0.02) until -e \"{}\"; exit 0;",
        perl_write(&top_file, "$$"),
        perl_write(&child_file, "$c"),
        go.display()
    ));
    #[cfg(windows)]
    let wrapper = Background::process(
        "top",
        Steps::new()
            .write_pid(&top_file)
            .spawn("sleep", Steps::new().sleep(300))
            .write_child_pid(&child_file)
            .wait_for(&go)
            .exit(),
    );
    let live = stand_in_starting("s1", vec![wrapper]);
    state.register_live(live.clone());
    crate::coordinator::exit_watch::watch_exit(&state, (*live).clone());
    let (top, child) = (wait_for_pid(&top_file), wait_for_pid(&child_file));
    let _guard = KillOnDrop(vec![top, child]);
    let deadline = Instant::now() + PATIENCE;
    let listed = loop {
        let trees = long_running(&state, vec!["s1".to_string()], Duration::ZERO)
            .await
            .unwrap();
        if trees.first().is_some_and(|tree| tree.process_count == 2) {
            break trees[0].id.clone();
        }
        assert!(Instant::now() < deadline, "never listed whole: {trees:?}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    assert!(listed.starts_with(&format!("{top}:")));

    std::fs::write(&go, "").unwrap();
    assert_stops_running(top);
    // Another client's poll lists the session again meanwhile, its tree now topped by the child.
    let deadline = Instant::now() + PATIENCE;
    loop {
        let trees = trees_when(&state, session_s1, 1).await;
        if trees[0].id.starts_with(&format!("{child}:")) {
            break;
        }
        assert!(Instant::now() < deadline, "never relisted: {trees:?}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    handle(
        &state,
        None,
        RequestBody::ArchiveSession {
            session: "s1".to_string(),
            force_remove: Vec::new(),
            keep: Vec::new(),
            keep_process_ids: vec![listed],
        },
    )
    .await
    .unwrap();
    let deadline = Instant::now() + PATIENCE;
    while state.has_process("s1") {
        assert!(Instant::now() < deadline, "the session never stopped");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(is_running(child), "the kept tree's child was stopped");
}

/// A process left behind is kept like a tree of a running launch, and still listed under the
/// project it was left in, as kept, until the user stops it.
#[tokio::test(flavor = "multi_thread")]
// Unix only: a leftover is a process working in a removed directory, which Windows never lets a
// process's directory be.
#[cfg(unix)]
async fn a_leftover_is_kept_and_listed_as_kept() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-keep-leftover");
    let gone = dir.join("no-such-project").join(".worktrees").join("gone");
    std::fs::create_dir_all(&gone).unwrap();
    let left = sleeper_in(&gone);
    let _left = KillOnDrop(vec![left]);
    std::fs::remove_dir(&gone).unwrap();
    let trees = trees_when(&state, project_1, 1).await;
    let leftover = trees[0].id.clone();
    assert!(leftover.starts_with(&format!("{left}:")));

    let reply = handle(
        &state,
        None,
        RequestBody::KeepProcesses {
            ids: vec![leftover.clone()],
        },
    )
    .await
    .unwrap();
    let Some(Event::ProcessesKept { ids, .. }) = reply else {
        panic!("not processes_kept");
    };
    assert_eq!(ids, vec![leftover.clone()]);
    let trees = trees_when(&state, project_1, 1).await;
    assert_eq!(trees[0].id, leftover);
    assert!(trees[0].kept && trees[0].cwd_missing);
    assert_eq!(trees[0].session_id, None);
    assert!(is_running(left));
    assert_eq!(
        super::stop(&state, vec![leftover.clone()])
            .await
            .unwrap()
            .stopped,
        vec![leftover]
    );
    assert_stops_running(left);
}

/// A process no launch has, working in a directory under a project's, is no leftover on Windows:
/// the directory cannot be removed from under it, so the project lists nothing but the trees of its
/// sessions.
#[tokio::test(flavor = "multi_thread")]
#[cfg(windows)]
async fn a_process_working_in_a_project_directory_is_no_leftover_for_it_cannot_be_removed() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-no-leftover");
    let (_live, pids) = agent_with(&state, "s1", &[&dir.join("one")]);
    let project = dir.join("no-such-project").join(".worktrees").join("gone");
    std::fs::create_dir_all(&project).unwrap();
    let left = crate::test_support::detached_sleep_in(&project, 60);
    let _guard = KillOnDrop(vec![pids[0], left]);

    assert!(
        std::fs::remove_dir(&project).is_err(),
        "a directory a process works in was removed"
    );
    let trees = trees_when(&state, project_1, 1).await;
    assert_eq!(trees[0].session_id.as_deref(), Some("s1"));
    assert!(trees[0].id.starts_with(&format!("{}:", pids[0])));
    assert!(is_running(left));
}

#[tokio::test(flavor = "multi_thread")]
async fn an_archive_keeps_the_trees_the_user_chose_and_stops_the_rest() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-archive");
    let (live, pids) = agent_with(&state, "s1", &[&dir.join("one"), &dir.join("two")]);
    crate::coordinator::exit_watch::watch_exit(&state, (*live).clone());
    let _guard = KillOnDrop(pids.clone());
    let trees = trees_when(&state, session_s1, 2).await;
    let kept = trees
        .iter()
        .find(|tree| tree.id.starts_with(&format!("{}:", pids[0])))
        .unwrap()
        .id
        .clone();

    handle(
        &state,
        None,
        RequestBody::ArchiveSession {
            session: "s1".to_string(),
            force_remove: Vec::new(),
            keep: Vec::new(),
            keep_process_ids: vec![kept],
        },
    )
    .await
    .unwrap();
    assert_stops_running(pids[1]);
    assert!(
        is_running(pids[0]),
        "the kept tree was stopped with the session"
    );
    let in_project = trees_when(&state, project_1, 1).await;
    assert!(in_project[0].id.starts_with(&format!("{}:", pids[0])));
    assert_eq!(in_project[0].session_id, None);
    assert!(in_project[0].kept);
}

async fn keep_alone_and_on_archive(
    state: &Arc<AppState>,
    tree: String,
) -> [anyhow::Result<Option<Event>>; 2] {
    let keep = handle(
        state,
        None,
        RequestBody::KeepProcesses {
            ids: vec![tree.clone()],
        },
    )
    .await;
    let archive = handle(
        state,
        None,
        RequestBody::ArchiveSession {
            session: "s1".to_string(),
            force_remove: Vec::new(),
            keep: Vec::new(),
            keep_process_ids: vec![tree],
        },
    )
    .await;
    [keep, archive]
}

/// A keep, alone or with an archive, naming a tree with a process on its agent's own console is
/// refused with the process named, keeping nothing and archiving nothing.
#[tokio::test(flavor = "multi_thread")]
async fn a_keep_of_a_tree_on_its_agent_s_console_is_refused_and_nothing_is_archived() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-agent-workspace");
    let (_live, pids) = agent_with(&state, "s1", &[&dir.join("one")]);
    let _guard = KillOnDrop(pids.clone());
    let trees = trees_when(&state, session_s1, 1).await;
    let tree = trees[0].id.clone();
    let shared = ProcessIdentity::parse(&tree).unwrap();
    AGENT_CONSOLE_OVERRIDE.lock().unwrap().push(shared);

    let results = keep_alone_and_on_archive(&state, tree).await;
    AGENT_CONSOLE_OVERRIDE
        .lock()
        .unwrap()
        .retain(|kept| *kept != shared);

    for refused in results {
        let err = refused.expect_err("a tree on its agent's console was kept");
        let coded = CodedError::of(&err);
        assert_eq!(coded.code, error_code::PROCESS_SHARES_AGENT_CONSOLE);
        assert_eq!(coded.params.get("pid"), Some(&pids[0].to_string()));
        assert!(coded.params.contains_key("name"));
    }
    assert_ne!(
        state.session_record("s1").unwrap().status,
        SessionStatus::Archived
    );
    assert!(is_running(pids[0]));
}

/// A tree with a process in the process group of a command its agent ends as it exits is listed
/// as one that cannot be kept, and a keep, alone or with an archive, naming it is refused with the
/// process named and the code that says why, keeping nothing and archiving nothing.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_keep_of_a_tree_in_an_agent_command_group_is_refused_and_nothing_is_archived() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-command-group");
    let (live, pids) = agent_with(&state, "s1", &[&dir.join("one")]);
    let _guard = KillOnDrop(pids.clone());
    let trees = trees_when(&state, session_s1, 1).await;
    let tree = trees[0].id.clone();
    assert!(trees[0].keepable);
    assert_eq!(trees[0].unkeepable_reason, None);

    // The stand-in's command leads a group of its own and runs directly under the agent.
    state
        .process_ledger
        .command_groups_end(&live.launch_id, None);
    let trees = trees_when(&state, session_s1, 1).await;
    assert!(!trees[0].keepable);
    assert_eq!(
        trees[0].unkeepable_reason,
        Some(UnkeepableReason::AgentCommandGroup)
    );

    let results = keep_alone_and_on_archive(&state, tree).await;

    for refused in results {
        let err = refused.expect_err("a tree in an agent's command group was kept");
        let coded = CodedError::of(&err);
        assert_eq!(coded.code, error_code::PROCESS_IN_AGENT_COMMAND_GROUP);
        assert_eq!(coded.params.get("pid"), Some(&pids[0].to_string()));
        assert!(coded.params.contains_key("name"));
    }
    assert_ne!(
        state.session_record("s1").unwrap().status,
        SessionStatus::Archived
    );
    assert!(is_running(pids[0]));
    let after = trees_when(&state, session_s1, 1).await;
    assert!(!after[0].kept, "a refused keep kept the tree");
    assert_eq!(after[0].session_id.as_deref(), Some("s1"));
}

/// The trees chosen to keep when a session's process is ended are made the user's, as a keep does;
/// naming none touches nothing, even for a session that does not exist.
#[tokio::test(flavor = "multi_thread")]
async fn the_trees_chosen_to_keep_for_an_ended_process_are_kept() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-keep-chosen");
    super::keep_chosen(&state, "nobody", Vec::new())
        .await
        .expect("naming none is not an error");

    let (_live, pids) = agent_with(&state, "s1", &[&dir.join("one"), &dir.join("two")]);
    let _guard = KillOnDrop(pids.clone());
    let trees = trees_when(&state, session_s1, 2).await;
    let chosen = trees
        .iter()
        .find(|tree| tree.id.starts_with(&format!("{}:", pids[0])))
        .unwrap()
        .id
        .clone();

    super::keep_chosen(&state, "s1", vec![chosen])
        .await
        .expect("kept");

    let in_project = trees_when(&state, project_1, 2).await;
    let kept = in_project
        .iter()
        .find(|tree| tree.id.starts_with(&format!("{}:", pids[0])))
        .unwrap();
    assert!(kept.kept);
    assert_eq!(kept.session_id, None);
    let owned = trees_when(&state, session_s1, 1).await;
    assert!(owned[0].id.starts_with(&format!("{}:", pids[1])));
}

/// A tree that is no longer there, or that a hub session owns (which keeps none), is not an
/// error: whatever is left of it is stopped with the process, and nothing is kept.
#[tokio::test(flavor = "multi_thread")]
async fn a_chosen_tree_that_cannot_be_kept_is_passed_over_and_not_refused() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-keep-chosen-missed");
    let (_live, pid) = workspace_agent(&state, &dir.join("child"));
    let _guard = KillOnDrop(vec![pid]);
    let trees = trees_when(&state, session_hub, 1).await;
    let workspace_tree = trees[0].id.clone();

    super::keep_chosen(
        &state,
        "hub",
        vec![workspace_tree.clone(), "2147483646:1".to_string()],
    )
    .await
    .expect("passed over");

    let after = trees_when(&state, session_hub, 1).await;
    assert_eq!(after[0].id, workspace_tree);
    assert!(!after[0].kept);
}

/// A chosen tree that ends with its session whatever keeps it is refused as a keep refuses it, with
/// nothing kept, so the caller does not go on to end the process.
#[tokio::test(flavor = "multi_thread")]
async fn a_chosen_tree_on_its_agent_s_console_is_refused() {
    let (state, dir) =
        workspace_with_project_and_accounts("process-requests-keep-chosen-workspace");
    let (_live, pids) = agent_with(&state, "s1", &[&dir.join("one")]);
    let _guard = KillOnDrop(pids.clone());
    let tree = trees_when(&state, session_s1, 1).await[0].id.clone();
    let shared = ProcessIdentity::parse(&tree).unwrap();
    AGENT_CONSOLE_OVERRIDE.lock().unwrap().push(shared);

    let refused = super::keep_chosen(&state, "s1", vec![tree]).await;
    AGENT_CONSOLE_OVERRIDE
        .lock()
        .unwrap()
        .retain(|kept| *kept != shared);

    let err = refused.expect_err("a tree on its agent's console was kept");
    let coded = CodedError::of(&err);
    assert_eq!(coded.code, error_code::PROCESS_SHARES_AGENT_CONSOLE);
    assert_eq!(coded.params.get("pid"), Some(&pids[0].to_string()));
    let after = trees_when(&state, session_s1, 1).await;
    assert!(!after[0].kept);
    assert!(is_running(pids[0]));
}

/// A list of the same target computed a moment ago answers again, so clients polling it do not
/// each read the table; a keep through the daemon makes the next list read it.
#[tokio::test(flavor = "multi_thread")]
async fn a_list_polled_again_at_once_is_answered_from_the_last_one_until_a_keep() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-floor");
    let (_live, pids) = agent_with(&state, "s1", &[&dir.join("one"), &dir.join("two")]);
    let _guard = KillOnDrop(pids.clone());
    let trees = trees_when(&state, session_s1, 2).await;
    let kept = trees
        .iter()
        .find(|tree| tree.id.starts_with(&format!("{}:", pids[0])))
        .unwrap()
        .id
        .clone();
    let listed = |state: &Arc<AppState>| {
        let state = Arc::clone(state);
        async move {
            LIST_FLOOR_OVERRIDE.set(Some(Duration::from_secs(3600)));
            let trees = super::list(&state, session_s1()).await;
            LIST_FLOOR_OVERRIDE.set(None);
            trees.unwrap()
        }
    };
    assert_eq!(listed(&state).await.len(), 2);

    kill(pids[1]);
    assert_stops_running(pids[1]);
    assert_eq!(listed(&state).await.len(), 2, "the table was read again");
    assert_eq!(super::keep(&state, vec![kept]).await.unwrap().len(), 1);
    assert!(
        listed(&state).await.is_empty(),
        "a keep left the last list standing"
    );
}

/// A stand-in hub session `hub` whose shell command leaves one process running in a terminal
/// session of its own; answers it and that process's pid.
fn workspace_agent(state: &Arc<AppState>, pid_file: &Path) -> (StandIn, i32) {
    state
        .store
        .insert_session(&crate::test_support::hub_session(
            "hub",
            SessionStatus::Idle,
        ))
        .unwrap();
    let live = stand_in_starting("hub", vec![Background::sleeper(pid_file)]);
    state.register_live(live.clone());
    crate::coordinator::exit_watch::watch_exit(state, live.clone());
    let pid = wait_for_pid(pid_file);
    (live, pid)
}

fn session_hub() -> ProcessTarget {
    ProcessTarget::Session {
        session_id: "hub".to_string(),
    }
}

/// A hub session keeps nothing: a keep of its tree keeps nothing, and an archive that names
/// it among the trees to keep stops it all the same.
#[tokio::test(flavor = "multi_thread")]
async fn a_hub_sessions_tree_is_not_kept() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-workspace-keep");
    let (_live, pid) = workspace_agent(&state, &dir.join("child"));
    let _guard = KillOnDrop(vec![pid]);
    let trees = trees_when(&state, session_hub, 1).await;
    let tree = trees[0].id.clone();

    assert!(super::keep(&state, vec![tree.clone()])
        .await
        .unwrap()
        .is_empty());
    assert_eq!(trees_when(&state, session_hub, 1).await[0].id, tree);

    handle(
        &state,
        None,
        RequestBody::ArchiveSession {
            session: "hub".to_string(),
            force_remove: Vec::new(),
            keep: Vec::new(),
            keep_process_ids: vec![tree],
        },
    )
    .await
    .unwrap();
    assert_stops_running(pid);
}

/// The global count has an entry for each project with a tree (a session's and a kept one alike)
/// and one for each hub session with a tree, and none for a stopped one.
#[tokio::test(flavor = "multi_thread")]
async fn the_global_count_has_an_entry_per_project_and_hub_session() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-all");
    let (_live, pids) = agent_with(&state, "s1", &[&dir.join("one"), &dir.join("two")]);
    let (_hub, hub_pid) = workspace_agent(&state, &dir.join("hub-child"));
    let _guard = KillOnDrop(vec![pids[0], pids[1], hub_pid]);
    let trees = trees_when(&state, session_s1, 2).await;
    let kept = trees
        .iter()
        .find(|tree| tree.id.starts_with(&format!("{}:", pids[0])))
        .unwrap()
        .id
        .clone();
    trees_when(&state, session_hub, 1).await;
    assert_eq!(
        super::keep(&state, vec![kept.clone()]).await.unwrap().len(),
        1
    );

    let deadline = Instant::now() + PATIENCE;
    let counts = loop {
        LIST_FLOOR_OVERRIDE.set(Some(Duration::ZERO));
        let counts = super::list_all(&state).await;
        LIST_FLOOR_OVERRIDE.set(None);
        let counts = counts.unwrap();
        if counts.iter().map(|count| count.trees).sum::<usize>() == 3 {
            break counts;
        }
        assert!(Instant::now() < deadline, "never 3 trees: {counts:?}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    assert_eq!(counts.len(), 2);
    assert_eq!(counts[0].project_id.as_deref(), Some("project-1"));
    assert_eq!(
        (counts[0].session_id.as_deref(), counts[0].trees),
        (None, 2)
    );
    assert_eq!(counts[1].project_id, None);
    assert_eq!(
        (counts[1].session_id.as_deref(), counts[1].trees),
        (Some("hub"), 1)
    );

    assert_eq!(
        super::stop(&state, vec![kept]).await.unwrap().stopped.len(),
        1
    );
    assert_stops_running(pids[0]);
    // However long the floor, a stop makes the next count read the table.
    let deadline = Instant::now() + PATIENCE;
    loop {
        LIST_FLOOR_OVERRIDE.set(Some(Duration::from_secs(3600)));
        let counts = super::list_all(&state).await;
        LIST_FLOOR_OVERRIDE.set(None);
        let counts = counts.unwrap();
        let project = counts
            .iter()
            .find(|count| count.project_id.as_deref() == Some("project-1"));
        if project.map(|count| count.trees) == Some(1) {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "never 1 tree left for project-1: {counts:?}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// The memory of an entry of the global count is that of the trees the listings describe for the
/// same project or hub session, every member process summed: a project's trees (a session's,
/// a kept one, and on Unix one left behind) together, and a hub session's alone.
/// A process's memory footprint moves a little between two reads, so the sums agree within a
/// quarter, which still tells one tree's memory from two trees' or none.
#[tokio::test(flavor = "multi_thread")]
async fn the_global_count_carries_the_memory_of_the_trees_it_counts() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-all-memory");
    let (_live, pids) = agent_with(&state, "s1", &[&dir.join("one"), &dir.join("two")]);
    let (_hub, hub_pid) = workspace_agent(&state, &dir.join("hub-child"));
    #[cfg_attr(windows, allow(unused_mut))]
    let mut pids_to_end = vec![pids[0], pids[1], hub_pid];
    // Unix only: a leftover is a process working in a removed directory.
    #[cfg(unix)]
    let leftovers = {
        let gone = dir.join("no-such-project").join(".worktrees").join("gone");
        std::fs::create_dir_all(&gone).unwrap();
        let left = sleeper_in(&gone);
        pids_to_end.push(left);
        std::fs::remove_dir(&gone).unwrap();
        1
    };
    #[cfg(windows)]
    let leftovers = 0;
    let _guard = KillOnDrop(pids_to_end);
    let trees = trees_when(&state, session_s1, 2).await;
    let kept = trees
        .iter()
        .find(|tree| tree.id.starts_with(&format!("{}:", pids[0])))
        .unwrap()
        .id
        .clone();
    trees_when(&state, session_hub, 1).await;
    assert_eq!(super::keep(&state, vec![kept]).await.unwrap().len(), 1);

    // A project's listing holds its running sessions' trees as well as the ones no session owns.
    let project_trees = sleeping_trees_when(&state, project_1, 2 + leftovers).await;
    let hub_trees = sleeping_trees_when(&state, session_hub, 1).await;
    let described =
        |trees: &[ProcessTree]| -> u64 { trees.iter().map(|tree| tree.memory_bytes).sum() };
    let project_memory = described(&project_trees);
    let hub_memory = described(&hub_trees);
    assert!(hub_memory > 0, "{hub_trees:?}");

    let deadline = Instant::now() + PATIENCE;
    let counts = loop {
        LIST_FLOOR_OVERRIDE.set(Some(Duration::ZERO));
        let counts = super::list_all(&state).await;
        LIST_FLOOR_OVERRIDE.set(None);
        let counts = counts.unwrap();
        if counts.iter().map(|count| count.trees).sum::<usize>() == 2 + leftovers + 1 {
            break counts;
        }
        assert!(Instant::now() < deadline, "never all the trees: {counts:?}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    assert_eq!(counts.len(), 2, "{counts:?}");
    let within_a_quarter = |counted: u64, listed: u64| {
        assert!(
            counted.abs_diff(listed) * 4 <= listed,
            "counted {counted} bytes against {listed} listed: {counts:?}"
        );
    };
    assert_eq!(counts[0].project_id.as_deref(), Some("project-1"));
    within_a_quarter(counts[0].memory_bytes, project_memory);
    assert_eq!(counts[1].session_id.as_deref(), Some("hub"));
    within_a_quarter(counts[1].memory_bytes, hub_memory);
    // The project holds several trees of the same image the hub session holds one of, so it
    // holds more memory.
    assert!(
        counts[0].memory_bytes > counts[1].memory_bytes,
        "{counts:?}"
    );
}

/// The confirmation of a project's removal is told of the project's processes, kept and left
/// behind alike, and the removal stops them, the folder left in place.
#[tokio::test(flavor = "multi_thread")]
async fn removing_a_project_stops_its_processes() {
    let (state, dir) = workspace_with_project_and_accounts("process-requests-project-removal");
    let (live, pids) = agent_with(&state, "s1", &[&dir.join("one")]);
    crate::coordinator::exit_watch::watch_exit(&state, (*live).clone());
    // What is left behind in a removed directory exists only where a directory a process works in
    // can be removed.
    #[cfg(unix)]
    let left = {
        let gone = dir.join("no-such-project").join(".worktrees").join("gone");
        std::fs::create_dir_all(&gone).unwrap();
        let left = sleeper_in(&gone);
        std::fs::remove_dir(&gone).unwrap();
        vec![left]
    };
    #[cfg(windows)]
    let left: Vec<i32> = Vec::new();
    let _guard = KillOnDrop([vec![pids[0]], left.clone()].concat());
    let trees = trees_when(&state, session_s1, 1).await;
    assert_eq!(
        super::keep(&state, vec![trees[0].id.clone()])
            .await
            .unwrap()
            .len(),
        1
    );

    let reply = handle(
        &state,
        None,
        RequestBody::InspectProjectRemoval {
            project: "project-1".to_string(),
        },
    )
    .await
    .unwrap();
    let Some(Event::ProjectRemovalInspected { processes, .. }) = reply else {
        panic!("not project_removal_inspected");
    };
    let mut listed: Vec<(i32, bool)> = processes
        .iter()
        .map(|tree| {
            (
                tree.id.split(':').next().unwrap().parse().unwrap(),
                tree.kept,
            )
        })
        .collect();
    listed.sort();
    let mut expected = vec![(pids[0], true)];
    expected.extend(left.iter().map(|left| (*left, false)));
    expected.sort();
    assert_eq!(listed, expected);
    assert!(processes.iter().all(|tree| tree.session_id.is_none()));

    handle(
        &state,
        None,
        RequestBody::DeleteProject {
            expected_path: None,
            delete_memory: false,
            project: "project-1".to_string(),
            stop_sessions: true,
            trash_directory: false,
            force_remove: Vec::new(),
            inspection: None,
        },
    )
    .await
    .unwrap();
    assert_stops_running(pids[0]);
    for left in left {
        assert_stops_running(left);
    }
}

/// The global count computed a moment ago answers again, so clients polling it do not each read
/// the table.
#[tokio::test(flavor = "multi_thread")]
async fn the_global_count_polled_again_at_once_is_answered_from_the_last_one() {
    let (state, _dir) = workspace_with_project_and_accounts("process-requests-all-floor");
    let counted = || {
        let state = Arc::clone(&state);
        async move {
            LIST_FLOOR_OVERRIDE.set(Some(Duration::from_secs(3600)));
            let counts = super::list_all(&state).await;
            LIST_FLOOR_OVERRIDE.set(None);
            counts.unwrap()
        }
    };
    assert_eq!(counted().await, counted().await);
    assert_eq!(state.process_ledger.counts_computed(), 1);

    LIST_FLOOR_OVERRIDE.set(Some(Duration::ZERO));
    super::list_all(&state).await.unwrap();
    LIST_FLOOR_OVERRIDE.set(None);
    assert_eq!(
        state.process_ledger.counts_computed(),
        2,
        "past the floor the count is computed again"
    );
}

/// Counts asked for while one is being computed wait for it and are answered by it, instead of
/// each reading the table.
#[tokio::test(flavor = "multi_thread")]
async fn overlapping_global_counts_share_one_computation() {
    let (state, _dir) = workspace_with_project_and_accounts("process-requests-all-claim");
    // Every read of the table waits until the holder lets go, so the first count stays under way.
    let (held_tx, held_rx) = std::sync::mpsc::channel::<()>();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let holder = {
        let state = Arc::clone(&state);
        std::thread::spawn(move || {
            let _held = state.process_ledger.hold_scans();
            held_tx.send(()).unwrap();
            release_rx.recv().ok();
        })
    };
    held_rx.recv().unwrap();
    let count = |state: &Arc<AppState>| {
        let state = Arc::clone(state);
        tokio::spawn(async move {
            LIST_FLOOR_OVERRIDE.set(Some(Duration::from_secs(3600)));
            let counts = super::list_all(&state).await;
            LIST_FLOOR_OVERRIDE.set(None);
            counts.unwrap()
        })
    };
    let first = count(&state);
    let deadline = Instant::now() + PATIENCE;
    while state.process_ledger.counts_computed() == 0 {
        assert!(Instant::now() < deadline, "the first count never started");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // Not spawned, so the test sees it reach the claim: polled once, it waits there on the first.
    let second = {
        let state = Arc::clone(&state);
        async move {
            LIST_FLOOR_OVERRIDE.set(Some(Duration::from_secs(3600)));
            let counts = super::list_all(&state).await;
            LIST_FLOOR_OVERRIDE.set(None);
            counts.unwrap()
        }
    };
    let mut second = std::pin::pin!(second);
    let polled = std::future::poll_fn(|cx| {
        std::task::Poll::Ready(std::future::Future::poll(second.as_mut(), cx))
    })
    .await;
    assert!(polled.is_pending(), "the second count did not wait");
    release_tx.send(()).unwrap();
    holder.join().unwrap();
    let (first, second) = (first.await.unwrap(), second.await);
    assert_eq!(first, second);
    assert_eq!(state.process_ledger.counts_computed(), 1);
}

/// A count asked for while another has been under way for longer than it waits does not wait on
/// for it: without counts noted before it fails, and with counts noted before it answers with
/// them, however old.
#[tokio::test(flavor = "multi_thread")]
async fn a_count_that_waits_too_long_for_another_answers_with_the_last_counts_or_fails() {
    let (state, _dir) = workspace_with_project_and_accounts("process-requests-all-wait");
    // Every read of the table waits until the holder lets go, so a count stays under way.
    let hold = |state: &Arc<AppState>| {
        let state = Arc::clone(state);
        let (held_tx, held_rx) = std::sync::mpsc::channel::<()>();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let holder = std::thread::spawn(move || {
            let _held = state.process_ledger.hold_scans();
            held_tx.send(()).unwrap();
            release_rx.recv().ok();
        });
        held_rx.recv().unwrap();
        (release_tx, holder)
    };
    let count = |state: &Arc<AppState>| {
        let state = Arc::clone(state);
        tokio::spawn(async move {
            LIST_FLOOR_OVERRIDE.set(Some(Duration::ZERO));
            let counts = super::list_all(&state).await;
            LIST_FLOOR_OVERRIDE.set(None);
            counts.unwrap()
        })
    };
    let impatient = |state: &Arc<AppState>| {
        let state = Arc::clone(state);
        async move {
            LIST_FLOOR_OVERRIDE.set(Some(Duration::ZERO));
            COUNT_WAIT_OVERRIDE.set(Some(Duration::from_millis(100)));
            let counts = super::list_all(&state).await;
            COUNT_WAIT_OVERRIDE.set(None);
            LIST_FLOOR_OVERRIDE.set(None);
            counts
        }
    };
    let under_way = |computed: usize| {
        let state = Arc::clone(&state);
        async move {
            let deadline = Instant::now() + PATIENCE;
            while state.process_ledger.counts_computed() < computed {
                assert!(Instant::now() < deadline, "the count never started");
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }
    };

    let (release, holder) = hold(&state);
    let first = count(&state);
    under_way(1).await;
    let refused = impatient(&state)
        .await
        .expect_err("no counts were noted to answer with");
    assert_eq!(code_of(&refused), error_code::PROCESS_COUNT_TIMED_OUT);
    release.send(()).unwrap();
    holder.join().unwrap();
    let noted = first.await.unwrap();

    let (release, holder) = hold(&state);
    let second = count(&state);
    under_way(2).await;
    assert_eq!(impatient(&state).await.unwrap(), noted);
    release.send(()).unwrap();
    holder.join().unwrap();
    second.await.unwrap();
}

// What a connector's confirmations say of these trees. Here rather than beside the external tools'
// other tests: how long a tree must have run before an archive or a move shows it is overridden
// for this module's threads alone, so the connector is served on the test's own.

/// The external MCP endpoint, as a connector reaches it.
struct Connector {
    port: u16,
    token: String,
}

impl Connector {
    async fn to(state: &Arc<AppState>) -> Self {
        let manage = |body| crate::mcp::external::manage(state, None, body);
        manage(RequestBody::SetExternalMcp { enabled: true })
            .await
            .unwrap();
        let name = "Connector".to_string();
        let Event::ExternalMcpStatus {
            address, secret, ..
        } = manage(RequestBody::IssueExternalMcpToken { name })
            .await
            .unwrap()
        else {
            panic!("an MCP settings reply");
        };
        let port = address
            .as_deref()
            .and_then(|address| address.strip_prefix("http://127.0.0.1:"))
            .and_then(|address| address.strip_suffix("/mcp"))
            .and_then(|port| port.parse().ok())
            .expect("a loopback endpoint");
        Self {
            port,
            token: secret.expect("a new token"),
        }
    }

    /// The answer of a tool call, or the `error` it was refused with.
    async fn call(&self, name: &str, arguments: Value) -> Result<Value, Value> {
        let body = json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": { "name": name, "arguments": arguments },
        })
        .to_string();
        let request = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\
             Content-Type: application/json\r\nAccept: application/json, text/event-stream\r\n\
             MCP-Protocol-Version: 2025-06-18\r\nAuthorization: Bearer {}\r\n\
             Content-Length: {}\r\n\r\n{body}",
            self.port,
            self.token,
            body.len()
        );
        let response = tokio::time::timeout(PATIENCE, async {
            let mut stream = TcpStream::connect(("127.0.0.1", self.port)).await.unwrap();
            stream.write_all(request.as_bytes()).await.unwrap();
            let mut response = String::new();
            stream.read_to_string(&mut response).await.unwrap();
            response
        })
        .await
        .expect("the MCP response arrived");
        let (_, body) = response.split_once("\r\n\r\n").expect("an HTTP response");
        let result = serde_json::from_str::<Value>(body).expect(&response)["result"].clone();
        let text = result["content"][0]["text"].as_str().expect(body);
        let mut answer: Value = serde_json::from_str(text).expect(text);
        if result["isError"] == true {
            Err(answer["error"].take())
        } else {
            Ok(answer)
        }
    }

    /// The details of the confirmation a guarded call is answered with, and its id.
    async fn asked(&self, name: &str, arguments: Value) -> (Value, String) {
        let mut answer = self.call(name, arguments).await.expect(name);
        assert_eq!(
            answer["status"], "confirmation_required",
            "{name}: {answer}"
        );
        let id = answer["action"]["action_id"].as_str().unwrap().to_string();
        (answer["action"]["details"].take(), id)
    }

    async fn confirm(&self, action_id: &str) {
        let arguments = json!({ "action_id": action_id, "choice": "confirm" });
        let done = self.call("answer_pending_action", arguments).await;
        assert_eq!(done.unwrap()["status"], "done");
    }
}

/// Whether each process of a confirmation's list `field` would stop, and can be kept.
fn outcomes(details: &Value, field: &str) -> BTreeMap<String, (Value, Value)> {
    details[field]
        .as_array()
        .unwrap_or_else(|| panic!("no {field}: {details}"))
        .iter()
        .map(|process| {
            let id = process["process"].as_str().unwrap().to_string();
            (
                id,
                (process["stops"].clone(), process["can_be_kept"].clone()),
            )
        })
        .collect()
}

fn outcome(stops: bool, can_be_kept: bool) -> (Value, Value) {
    (json!(stops), json!(can_be_kept))
}

fn tree_of(trees: &[ProcessTree], pid: i32) -> String {
    let prefix = format!("{pid}:");
    let tree = trees.iter().find(|tree| tree.id.starts_with(&prefix));
    tree.unwrap_or_else(|| panic!("no tree of {pid}: {trees:?}"))
        .id
        .clone()
}

#[tokio::test]
async fn a_connectors_confirmation_stops_every_tree_but_a_kept_one_that_can_be_kept() {
    let (state, dir) = workspace_with_project_and_accounts("process-connector-keep");
    let (live, pids) = agent_with(&state, "s1", &[&dir.join("one"), &dir.join("two")]);
    crate::coordinator::exit_watch::watch_exit(&state, (*live).clone());
    let _guard = KillOnDrop(pids.clone());
    ASK_AFTER_OVERRIDE.set(Some(Duration::ZERO));
    let trees = sleeping_trees_when(&state, session_s1, 2).await;
    let (kept, shared) = (tree_of(&trees, pids[0]), tree_of(&trees, pids[1]));
    // The second shares its agent's console, so it ends with the agent whatever keeps it.
    let on_console = ProcessIdentity::parse(&shared).unwrap();
    AGENT_CONSOLE_OVERRIDE.lock().unwrap().push(on_console);
    let connector = Connector::to(&state).await;
    let archive = |keep: &[&str]| json!({ "session": "s1", "keep_processes": keep });

    let refused = connector
        .call("archive_session", archive(&[&kept, &shared]))
        .await
        .expect_err("an unkeepable tree");
    assert_eq!(refused["code"], "process_shares_agent_console", "{refused}");
    let refused = connector
        .call("archive_session", archive(&["1:2"]))
        .await
        .expect_err("an unknown tree");
    assert!(
        refused["message"].as_str().unwrap().contains("1:2"),
        "{refused}"
    );
    let waiting = connector.call("list_pending_actions", json!({})).await;
    assert_eq!(waiting.unwrap()["actions"], json!([]));

    let (details, _) = connector.asked("archive_session", archive(&[])).await;
    assert_eq!(
        outcomes(&details, "processes"),
        BTreeMap::from([
            (kept.clone(), outcome(true, true)),
            (shared.clone(), outcome(true, false)),
        ])
    );
    let (details, _) = connector
        .asked(
            "delete_project",
            json!({ "project": "project-1", "stop_sessions": true }),
        )
        .await;
    let removal = outcomes(&details, "processes");
    assert!(removal.contains_key(&kept) && removal.contains_key(&shared));
    assert!(
        removal.values().all(|(stops, _)| *stops == true),
        "{details}"
    );

    let (details, action) = connector.asked("archive_session", archive(&[&kept])).await;
    assert_eq!(
        outcomes(&details, "processes"),
        BTreeMap::from([
            (kept.clone(), outcome(false, true)),
            (shared.clone(), outcome(true, false)),
        ])
    );
    assert!(is_running(pids[0]) && is_running(pids[1]));
    // The stand-in's console takes nothing with it, so from here the tree is stopped as any other.
    AGENT_CONSOLE_OVERRIDE
        .lock()
        .unwrap()
        .retain(|shared| *shared != on_console);
    connector.confirm(&action).await;
    assert!(stops_running(&state, pids[1]).await);
    assert!(is_running(pids[0]), "the kept tree was stopped");
}

#[tokio::test]
async fn a_connectors_confirmation_says_a_hub_sessions_tree_stops_though_named_to_keep() {
    let (state, dir) = workspace_with_project_and_accounts("process-connector-hub-keep");
    let (_hub, hub_pid) = workspace_agent(&state, &dir.join("hub-child"));
    let (live, pids) = agent_with(&state, "s1", &[&dir.join("one")]);
    crate::coordinator::exit_watch::watch_exit(&state, (*live).clone());
    let _guard = KillOnDrop(vec![hub_pid, pids[0]]);
    state
        .store
        .set_binding("s1", None, "hub", Role::Worker, false, false)
        .unwrap()
        .expect("bound");
    ASK_AFTER_OVERRIDE.set(Some(Duration::ZERO));
    let of_hub = tree_of(&sleeping_trees_when(&state, session_hub, 1).await, hub_pid);
    let of_project = tree_of(&sleeping_trees_when(&state, session_s1, 1).await, pids[0]);
    let connector = Connector::to(&state).await;

    let (details, action) = connector
        .asked(
            "archive_session",
            json!({ "session": "hub", "keep_processes": [of_hub, of_project] }),
        )
        .await;
    assert_eq!(
        outcomes(&details, "processes"),
        BTreeMap::from([
            (of_hub, outcome(true, true)),
            (of_project, outcome(false, true)),
        ])
    );
    connector.confirm(&action).await;
    assert!(stops_running(&state, hub_pid).await);
    assert!(
        is_running(pids[0]),
        "the project session's tree was stopped"
    );
}

fn session_s() -> ProcessTarget {
    ProcessTarget::Session {
        session_id: "s".to_string(),
    }
}

fn listed(details: &Value, field: &str) -> Vec<String> {
    outcomes(details, field).into_keys().collect()
}

fn running_under(state: &Arc<AppState>, session: &str) -> Vec<String> {
    let trees = state
        .process_ledger
        .trees_of_sessions(&[session.to_string()], Duration::ZERO);
    trees.into_iter().map(|tree| tree.id).collect()
}

// The confirmed moves are made here with stand-ins for the agents, which answering the
// confirmations would launch for real.
#[tokio::test]
async fn a_connectors_confirmation_of_a_move_lists_the_trees_that_then_go_with_the_session() {
    let (state, dir) = workspace_with_project_and_accounts("process-connector-moves");
    std::fs::create_dir_all(dir.join("no-such-project")).unwrap();
    std::fs::create_dir_all(dir.join("claude-b")).unwrap();
    state
        .store
        .insert_account(&Account {
            id: "claude-b".to_string(),
            agent: AgentId::CLAUDE,
            name: "claude-b".to_string(),
            config_dir: dir.join("claude-b").to_string_lossy().into_owned(),
            share_default_config: false,
            share_default_config_incomplete: false,
            disabled: false,
            versions: Default::default(),
        })
        .unwrap();
    let mut session = project_session("s", AgentId::CLAUDE, SessionStatus::Idle);
    session.account_id = Some("claude-a".to_string());
    session.has_conversation = true;
    state.store.insert_session(&session).unwrap();
    let (_first, child) = running_leaving_one(&state, &dir, "s");
    let _guard = KillOnDrop(vec![child]);
    ASK_AFTER_OVERRIDE.set(Some(Duration::ZERO));
    let tree = tree_of(&sleeping_trees_when(&state, session_s, 1).await, child);
    let connector = Connector::to(&state).await;
    let started = Arc::new(Mutex::new(Vec::<StandIn>::new()));
    let launches = Arc::new(Mutex::new(Vec::<Launched>::new()));

    let (details, _) = connector
        .asked(
            "switch_session_account",
            json!({ "session": "s", "account": "claude-b" }),
        )
        .await;
    assert_eq!(
        listed(&details, "processes_carried_over"),
        std::slice::from_ref(&tree)
    );
    switch_session_account_with(
        &state,
        "s",
        Some(Some("claude-b".to_string())),
        None,
        None,
        LaunchEdit::default(),
        || Ok(HashMap::new()),
        stand_in_launch(&started, &launches, || {}),
    )
    .await
    .unwrap();
    assert_eq!(running_under(&state, "s"), std::slice::from_ref(&tree));
    assert!(is_running(child));

    let (details, _) = connector
        .asked(
            "handoff_session",
            json!({ "session": "s", "agent": "codex" }),
        )
        .await;
    assert_eq!(
        listed(&details, "processes_moving"),
        std::slice::from_ref(&tree)
    );
    let moved = handoff_session_with(
        &state,
        Handoff {
            session: "s".to_string(),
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
    // The trees go over once the original's process has ended.
    let (watched, receiving) = (state.clone(), moved.receiving.id.clone());
    let went = within(PATIENCE, move || {
        watched.process_ledger.tick_now();
        running_under(&watched, &receiving) == [tree.as_str()]
    })
    .await;
    assert!(
        went,
        "{:?} under the receiving session, {:?} under the original",
        running_under(&state, &moved.receiving.id),
        running_under(&state, "s")
    );
    assert!(running_under(&state, "s").is_empty());
    assert!(is_running(child));
}
