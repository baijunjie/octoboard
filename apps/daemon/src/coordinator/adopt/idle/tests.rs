use std::path::PathBuf;

use super::super::tests::{adopt_in_blocking, found_all, left_behind, session_meta};
use super::*;
use crate::holder::client::Holders;
use crate::hooks::BackgroundTasksChange;
use crate::protocol::{AgentId, BackgroundTask};
use crate::test_support::{
    assert_stops_running, exit_settled, is_running, programs, project_session, within,
    workspace_with_project_and_accounts, KillOnDrop, ScratchDir, PATIENCE,
};

const SESSION_ID: &str = "adopt-idle";
const CONVERSATION_ID: &str = "57295f70-0e39-4b1d-8128-a25bc4a61e25";
const CONVERSATION_RECORD: &str =
    "{\"id\":\"turn-1\",\"parent\":null,\"user\":\"Previous turn\"}\n";

struct AdoptedSession {
    state: Arc<AppState>,
    live: Arc<LiveSession>,
    record: PathBuf,
    pid: i32,
    holder_id: String,
    _guard: KillOnDrop,
    holder: Holders,
    dir: ScratchDir,
}

impl AdoptedSession {
    async fn at_prompt(prompt_screen: &[u8], write_record: bool) -> Self {
        let (state, dir) = workspace_with_project_and_accounts(SESSION_ID);
        let account = dir.join("test-account");
        let records = account.join(AgentId::TEST.descriptor().layout.records_dir);
        std::fs::create_dir_all(&records).unwrap();
        let record = records.join(format!("{CONVERSATION_ID}.jsonl"));
        if write_record {
            std::fs::write(&record, CONVERSATION_RECORD).unwrap();
        }
        let mut session = project_session(SESSION_ID, AgentId::TEST, SessionStatus::Idle);
        session.config_dir = Some(account.to_string_lossy().into_owned());
        session.agent_session_id = Some(CONVERSATION_ID.to_owned());
        session.has_conversation = true;
        state.store.insert_session(&session).unwrap();

        let run_dir = dir.join("run");
        let meta = session_meta(SESSION_ID, &run_dir.join(SESSION_ID));
        let pids = left_behind(&dir, vec![("t1", meta, programs::sleep(60))]);
        let pid = pids[0];
        let guard = KillOnDrop(pids);
        let (holder, mut found) = found_all(&dir, 1).await;
        assert!(found[0].held.is_from_other_build());
        let holder_id = found[0].holder_id.clone();
        found[0].tail = prompt_screen.to_vec();
        let adopted = adopt_in_blocking(&state, found, run_dir).await;
        assert_eq!(adopted.sessions, [SESSION_ID]);
        let live = state.live_session(SESSION_ID).expect("the session is live");
        Self {
            state,
            live,
            record,
            pid,
            holder_id,
            _guard: guard,
            holder,
            dir,
        }
    }

    async fn check(&self, mut watch: Watch, at: Instant) -> Watch {
        let (state, live) = (self.state.clone(), self.live.clone());
        tokio::task::spawn_blocking(move || {
            let _records = crate::providers::test_provider::with_tree_records();
            watch.check(&state, &live, at);
            watch
        })
        .await
        .expect("the idle check ran")
    }

    fn stays_running(&self) {
        assert!(is_running(self.pid), "the adopted agent still runs");
        assert!(self.state.is_current(&self.live));
    }

    async fn becomes_interrupted(&self) {
        assert_stops_running(self.pid);
        exit_settled(&self.live).await;
        let session = self.state.session_record(SESSION_ID).unwrap();
        assert_eq!(session.status, SessionStatus::Interrupted);
        assert!(session.has_conversation);
        assert_eq!(session.agent_session_id.as_deref(), Some(CONVERSATION_ID));
        assert_eq!(
            std::fs::read_to_string(&self.record).unwrap(),
            CONVERSATION_RECORD
        );
        assert!(!self.state.has_process(SESSION_ID));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_at_its_prompt_is_interrupted_once_its_idle_time_elapses() {
    let fixture = AdoptedSession::at_prompt(b"INPUT> ", true).await;
    let start = Instant::now();
    let watch = fixture.check(Watch::default(), start).await;
    let watch = fixture.check(watch, start + IDLE - SAMPLE).await;
    fixture.stays_running();
    fixture.check(watch, start + IDLE).await;
    fixture.becomes_interrupted().await;
    let registry = fixture.dir.join("holders");
    let holder_id = fixture.holder_id;
    drop(fixture.live);
    let holder_gone = within(PATIENCE, move || {
        crate::holder::registry::read(&registry, &holder_id).is_none()
    })
    .await;
    assert!(
        holder_gone,
        "the old holder exits after its last terminal ends"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_entire_turn_between_samples_restarts_the_idle_time() {
    let fixture = AdoptedSession::at_prompt(b"INPUT> ", true).await;
    let start = Instant::now();
    let watch = fixture.check(Watch::default(), start).await;
    fixture
        .state
        .turn_started(SESSION_ID, Some("Another question"));
    fixture.state.abandon_turn(SESSION_ID);
    let again = start + IDLE;
    let watch = fixture.check(watch, again).await;
    fixture.stays_running();
    fixture.check(watch, again + IDLE + SAMPLE).await;
    fixture.becomes_interrupted().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_interactive_client_protects_the_session_until_it_has_been_idle_again() {
    let fixture = AdoptedSession::at_prompt(b"INPUT> ", true).await;
    let start = Instant::now();
    let watch = fixture.check(Watch::default(), start).await;
    let client = fixture.live.attach(0).answering.unwrap().client;
    fixture.live.request_size(client, 80, 24).unwrap();
    let watch = fixture.check(watch, start + IDLE).await;
    fixture.stays_running();
    fixture.live.leave(client);
    let again = start + IDLE + SAMPLE;
    let watch = fixture.check(watch, again).await;
    fixture.stays_running();
    fixture.check(watch, again + IDLE).await;
    fixture.becomes_interrupted().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn activity_pending_input_and_background_tasks_protect_idle_sessions() {
    let fixture = AdoptedSession::at_prompt(b"INPUT> ", true).await;
    let start = Instant::now();
    let watch = fixture.check(Watch::default(), start).await;
    fixture
        .state
        .store
        .set_running_status(SESSION_ID, SessionStatus::Working)
        .unwrap();
    let watch = fixture.check(watch, start + IDLE).await;
    fixture.stays_running();
    fixture
        .state
        .store
        .set_running_status(SESSION_ID, SessionStatus::Idle)
        .unwrap();

    let waiting = start + IDLE + SAMPLE;
    let watch = fixture.check(watch, waiting).await;
    fixture
        .state
        .store
        .set_running_status(SESSION_ID, SessionStatus::WaitingUser)
        .unwrap();
    let watch = fixture.check(watch, waiting + IDLE).await;
    fixture.stays_running();
    fixture
        .state
        .store
        .set_running_status(SESSION_ID, SessionStatus::Idle)
        .unwrap();

    let queuing = waiting + IDLE + SAMPLE;
    let watch = fixture.check(watch, queuing).await;
    fixture
        .state
        .outbox
        .push(SESSION_ID, "Queued prompt")
        .unwrap();
    let watch = fixture.check(watch, queuing + IDLE).await;
    fixture.stays_running();
    assert_eq!(fixture.state.outbox.take(SESSION_ID).len(), 1);

    let background = queuing + IDLE + SAMPLE;
    let watch = fixture.check(watch, background).await;
    fixture.state.apply_background_tasks_change(
        SESSION_ID,
        BackgroundTasksChange::Replace(vec![BackgroundTask {
            id: "server".to_owned(),
            standing: true,
            ..Default::default()
        }]),
    );
    fixture.check(watch, background + IDLE).await;
    fixture.stays_running();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_draft_a_stash_or_an_unconfirmed_conversation_keeps_its_process() {
    for (screen, write_record) in [
        (b"INPUT> Must keep this draft".as_slice(), true),
        (b"INPUT> \r\nSTASH".as_slice(), true),
        (b"INPUT> ".as_slice(), false),
    ] {
        let fixture = AdoptedSession::at_prompt(screen, write_record).await;
        let start = Instant::now();
        let watch = fixture.check(Watch::default(), start).await;
        fixture.check(watch, start + IDLE).await;
        fixture.stays_running();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_idle_stop_whose_holder_parts_leaves_the_terminal_unfrozen() {
    let fixture = AdoptedSession::at_prompt(b"INPUT> ", true).await;
    let live = fixture.live.clone();
    let holder = fixture.holder;
    let ended = tokio::task::spawn_blocking(move || {
        live.end_if_idle(|| {
            holder.part_planned();
            true
        })
    })
    .await
    .expect("the stop attempted to reach the holder");
    let (_next, mut found) = found_all(&fixture.dir, 1).await;
    let still_running = is_running(fixture.pid);

    let terminal = found.remove(0).held;
    assert!(
        tokio::task::spawn_blocking(move || terminal.end())
            .await
            .unwrap(),
        "the next daemon was able to stop the fixture's process"
    );
    assert!(still_running, "the disconnected holder kept the agent");
    assert!(!ended);
    assert!(!fixture.live.is_frozen());
    assert!(!fixture.live.was_ended_on_purpose());
}
