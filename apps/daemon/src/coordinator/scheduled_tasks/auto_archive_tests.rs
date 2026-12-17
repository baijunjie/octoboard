//! Archiving the session a run started once its first turn ends, for a task with the switch on.

use super::runs::{run_scheduled_task_now, Launcher};
use super::*;
use crate::coordinator::test_support::{project_of, state_for_opening};
use crate::protocol::{AgentId, ScheduledRunOutcome, SessionStatus};
use crate::test_support::clock::runtime_settled;
use crate::test_support::screens::CODEX_CREDIT_LIMIT;
use crate::test_support::{stand_in_launch, Launched, ScratchDir, StandIn, PATIENCE};
use std::sync::Mutex;
use std::time::Duration;

type StandIns = Arc<Mutex<Vec<StandIn>>>;

/// A launcher that starts a stand-in for every launch, keeping it in `started`: the stand-in's
/// process ends when it is dropped.
fn launcher(started: &StandIns) -> Launcher {
    let started = started.clone();
    let launches: Arc<Mutex<Vec<Launched>>> = Arc::default();
    Arc::new(move |request| (stand_in_launch(&started, &launches, || {}))(request))
}

/// Where the session a run starts reports to.
#[derive(Clone, Copy, PartialEq)]
enum ReportsTo {
    /// The user: the task names no console session.
    User,
    /// The console session `hub`, which can take it.
    Hub,
    /// The console session `hub`, archived, so that the session starts independent.
    ArchivedHub,
}

/// What a test keeps alive: the scratch directory and the stand-ins the launches started.
struct Kept {
    _dir: ScratchDir,
    stand_ins: StandIns,
}

/// Runs a manual project task with the switch `auto_archive`, run by `agent` and reporting as
/// `reports_to` says, and gives the session it started, which is working.
async fn started(
    name: &str,
    auto_archive: bool,
    reports_to: ReportsTo,
    agent: AgentId,
) -> (Arc<AppState>, String, Kept) {
    let stand_ins = StandIns::default();
    let (state, dir) = state_for_opening(name);
    let mut project = project_of("console-1", "project-1");
    project.path = dir.to_string_lossy().into_owned();
    state.store.insert_project(&project).unwrap();
    let mut hub = crate::test_support::bare_session("hub", crate::protocol::SessionKind::Console);
    if reports_to == ReportsTo::ArchivedHub {
        hub.status = SessionStatus::Archived;
    }
    state.store.insert_session(&hub).unwrap();
    let mut task = ScheduledTask {
        id: "t".to_string(),
        console_id: "console-1".to_string(),
        project_id: Some("project-1".to_string()),
        launch: Default::default(),
        prompt: "Check the build".to_string(),
        schedule: Schedule::Manual,
        enabled: true,
        auto_archive,
        catch_up_hours: 0,
        script: None,
        script_running: false,
        created_at: 0,
        updated_at: 0,
        next_run_at: None,
        last_run_at: None,
        run_sessions: vec![],
    };
    task.launch.agent = Some(agent);
    if reports_to != ReportsTo::User {
        task.launch.bound_to = Some("hub".to_string());
    }
    state.store.insert_scheduled_task(&task).unwrap();
    let mut events = state.subscribe();
    run_scheduled_task_now(&state, "t", launcher(&stand_ins)).unwrap();
    let run = tokio::time::timeout(PATIENCE, async {
        loop {
            if let Event::ScheduledTaskRunAdded { run } = events.recv().await.unwrap() {
                return run;
            }
        }
    })
    .await
    .expect("a run was recorded");
    let ScheduledRunOutcome::Started { session, .. } = run.outcome else {
        panic!("not started: {run:?}");
    };
    assert_eq!(
        state.session_record(&session).unwrap().status,
        SessionStatus::Working
    );
    (
        state,
        session,
        Kept {
            _dir: dir,
            stand_ins,
        },
    )
}

/// A turn of the session `id` that opens and ends at the prompt.
fn turn_ends_at_prompt(state: &Arc<AppState>, id: &str) {
    state.turn_started(id, None);
    state.apply_hook_status(id, SessionStatus::Working).unwrap();
    state.close_turn(id, false);
    state.apply_hook_status(id, SessionStatus::Idle).unwrap();
}

async fn archived(state: &Arc<AppState>, id: &str) -> bool {
    tokio::time::timeout(PATIENCE, async {
        while state.session_record(id).unwrap().status != SessionStatus::Archived {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .is_ok()
}

/// Whether the session is still not archived once everything the runtime can run has run, the
/// watch's look at the change just made included: it has no outcome to wait for.
async fn stays(state: &Arc<AppState>, id: &str) -> bool {
    runtime_settled().await;
    state.session_record(id).unwrap().status != SessionStatus::Archived
}

/// The session is archived when its first turn ends at the prompt.
#[tokio::test]
async fn a_session_is_archived_when_its_first_turn_ends() {
    let (state, id, _dir) =
        started("auto-archive-ends", true, ReportsTo::User, AgentId::CLAUDE).await;
    assert!(stays(&state, &id).await, "not before the turn ends");

    turn_ends_at_prompt(&state, &id);

    assert!(archived(&state, &id).await);
}

/// With the switch off nothing is archived.
#[tokio::test]
async fn a_task_with_the_switch_off_archives_nothing() {
    let (state, id, _dir) =
        started("auto-archive-off", false, ReportsTo::User, AgentId::CLAUDE).await;

    turn_ends_at_prompt(&state, &id);

    assert!(stays(&state, &id).await);
}

/// A first turn that stops on a prompt or a question has not ended: the session is archived once
/// the turn finally does.
#[tokio::test]
async fn a_turn_waiting_on_the_user_is_archived_only_once_it_ends() {
    let (state, id, _dir) = started(
        "auto-archive-waiting",
        true,
        ReportsTo::User,
        AgentId::CLAUDE,
    )
    .await;
    state.turn_started(&id, None);
    state
        .apply_hook_status(&id, SessionStatus::WaitingUser)
        .unwrap();
    assert!(stays(&state, &id).await);

    state
        .apply_hook_status(&id, SessionStatus::Working)
        .unwrap();
    assert!(stays(&state, &id).await);
    state.close_turn(&id, false);
    state.apply_hook_status(&id, SessionStatus::Idle).unwrap();

    assert!(archived(&state, &id).await);
}

/// A first turn that ended abnormally, as one stopped on the usage limit does, leaves the session
/// paused and is not archived, and a later turn that ends well does not archive it either.
#[tokio::test]
async fn an_abnormal_first_turn_is_not_archived_and_neither_is_a_later_one() {
    let (state, id, _dir) = started(
        "auto-archive-abnormal",
        true,
        ReportsTo::User,
        AgentId::CLAUDE,
    )
    .await;
    state.turn_started(&id, None);
    state.close_turn(&id, false);
    state.set_paused(&id, true);
    state.apply_hook_status(&id, SessionStatus::Idle).unwrap();
    assert!(stays(&state, &id).await);

    state.set_paused(&id, false);
    turn_ends_at_prompt(&state, &id);

    assert!(stays(&state, &id).await);
}

/// A session reporting to a console session is left to the rule that archives it on its `done`
/// report, whatever the switch says.
#[tokio::test]
async fn a_session_reporting_to_a_console_session_is_left_alone() {
    let (state, id, _dir) =
        started("auto-archive-bound", true, ReportsTo::Hub, AgentId::CLAUDE).await;
    assert_eq!(
        state.session_record(&id).unwrap().bound_to.as_deref(),
        Some("hub")
    );

    turn_ends_at_prompt(&state, &id);

    assert!(stays(&state, &id).await);
}

/// A first turn that ends with a usage-limit dialog up, which the session is shown waiting on, is
/// not archived, and neither is a later turn.
#[tokio::test]
async fn a_first_turn_ending_at_a_usage_limit_dialog_is_not_archived() {
    let (state, id, kept) = started(
        "auto-archive-usage-limit",
        true,
        ReportsTo::User,
        AgentId::CODEX,
    )
    .await;
    {
        let stand_ins = kept.stand_ins.lock().unwrap();
        stand_ins[0].on_output(CODEX_CREDIT_LIMIT.as_bytes());
        assert!(stand_ins[0].look_for_dialog().current.is_some());
    }

    turn_ends_at_prompt(&state, &id);
    assert!(stays(&state, &id).await);

    kept.stand_ins.lock().unwrap()[0].on_output(b"\x1b[2J\x1b[H");
    kept.stand_ins.lock().unwrap()[0].look_for_dialog();
    turn_ends_at_prompt(&state, &id);
    assert!(stays(&state, &id).await);
}

/// A session that could not report to the console session its task names starts independent and
/// is archived like any other.
#[tokio::test]
async fn a_session_started_independent_is_archived_like_any_other() {
    let (state, id, _kept) = started(
        "auto-archive-independent",
        true,
        ReportsTo::ArchivedHub,
        AgentId::CLAUDE,
    )
    .await;
    assert_eq!(state.session_record(&id).unwrap().bound_to, None);

    turn_ends_at_prompt(&state, &id);

    assert!(archived(&state, &id).await);
}

/// An archive that is refused (here for a locked session) leaves the session as it is, and is not
/// tried again: not when the lock is lifted, nor when a later turn ends.
#[tokio::test]
async fn a_refused_archive_is_left_and_not_tried_again() {
    let (state, id, _kept) = started(
        "auto-archive-refused",
        true,
        ReportsTo::User,
        AgentId::CLAUDE,
    )
    .await;
    state.set_session_locked(&id, true).unwrap();

    turn_ends_at_prompt(&state, &id);
    assert!(stays(&state, &id).await);

    state.set_session_locked(&id, false).unwrap();
    assert!(stays(&state, &id).await);
    turn_ends_at_prompt(&state, &id);
    assert!(stays(&state, &id).await);
}

/// A session whose process has gone before its first turn ends (as a restart, a resume or an
/// account switch leaves it) is never archived, whatever turn ends after it is running again.
#[tokio::test]
async fn a_session_that_lost_its_process_before_its_first_turn_ended_is_never_archived() {
    let (state, id, _kept) = started(
        "auto-archive-interrupted",
        true,
        ReportsTo::User,
        AgentId::CLAUDE,
    )
    .await;
    let mut record = state.session_record(&id).unwrap();
    record.status = SessionStatus::Interrupted;
    state.save_session(&record).unwrap();
    runtime_settled().await;

    record.status = SessionStatus::Working;
    state.save_session(&record).unwrap();
    turn_ends_at_prompt(&state, &id);

    assert!(stays(&state, &id).await);
}

/// A first turn that ends at its prompt with questions waiting for the user's answers is not
/// archived: the user has yet to answer, and the answers start the next turn.
#[tokio::test]
async fn a_session_with_unanswered_questions_is_not_archived() {
    let (state, id, _dir) = started(
        "auto-archive-questions",
        true,
        ReportsTo::User,
        AgentId::CLAUDE,
    )
    .await;
    state
        .store
        .replace_question_set(&crate::test_support::test_question_set("set", &id, 1))
        .unwrap();

    turn_ends_at_prompt(&state, &id);

    assert!(stays(&state, &id).await);
}
