use super::*;
use crate::messaging::texts::SenderNote;
use crate::protocol::{notice_code, AgentId, Event};
use crate::state::composer::{Outcome, COMMAND_SETTLE};
use crate::state::test_support::insert_record;
use crate::test_support::composer_agent::{agent, Agent};
use crate::test_support::{app_state, app_state_again, code_of, param_of, until, ScratchDir};

/// A session `s` of the test provider at `status`, with no process.
fn bare(label: &str, status: SessionStatus) -> (Arc<AppState>, ScratchDir) {
    let (state, dir) = app_state(label);
    insert_record(&state, &dir, "s", status);
    let mut record = state.session_record("s").unwrap();
    record.agent = AgentId::TEST;
    state.save_session(&record).unwrap();
    (state, dir)
}

/// [`bare`] with an agent of its own drawing its input box.
fn running(label: &str, status: SessionStatus) -> (Arc<AppState>, Agent, ScratchDir) {
    let (state, dir) = bare(label, status);
    let agent = agent("s", "yes", "0", "");
    state.register_live(agent.live.clone());
    (state, agent, dir)
}

/// [`running`] with the session's watch, which a launch starts for every session
/// (`crate::session::dialogs::watch`) and which writes out what a drain left queued every two
/// seconds, for a test whose drain writes one message right behind another. The next write can
/// read the box empty before the agent has drawn the message before it, and again showing that
/// message once it has: it is refused, the message left queued for that retry, and without the
/// watch nothing would write it.
fn watched(label: &str, status: SessionStatus) -> (Arc<AppState>, Agent, ScratchDir) {
    let (state, agent, dir) = running(label, status);
    crate::session::dialogs::watch(&state, &agent.live);
    (state, agent, dir)
}

fn set_status(state: &Arc<AppState>, status: SessionStatus) {
    let mut record = state.session_record("s").unwrap();
    record.status = status;
    state.save_session(&record).unwrap();
}

/// A text segment.
fn say(text: &str) -> MessageSegment {
    MessageSegment::Text {
        text: text.to_string(),
    }
}

/// An image segment of each of `paths`, in their order.
fn pictures(paths: Vec<String>) -> Vec<MessageSegment> {
    paths
        .into_iter()
        .map(|path| MessageSegment::Image { path })
        .collect()
}

/// A file segment.
fn file(path: &str) -> MessageSegment {
    MessageSegment::File {
        path: path.to_string(),
    }
}

/// A message of `segments`, in their order.
fn segments(segments: Vec<MessageSegment>) -> Content {
    Content {
        segments,
        command: false,
    }
}

/// A message of the one text `text`.
fn text(text: &str) -> Content {
    segments(vec![say(text)])
}

/// The slash command `text`.
fn command(text: &str) -> Content {
    Content {
        segments: vec![say(text)],
        command: true,
    }
}

/// The paths of `message`'s image segments, in their order.
fn images_of(message: &QueuedMessage) -> Vec<String> {
    message
        .segments
        .iter()
        .filter_map(|segment| match segment {
            MessageSegment::Image { path } => Some(path.clone()),
            _ => None,
        })
        .collect()
}

/// The text `message` is sent as.
fn text_of(message: &QueuedMessage) -> String {
    segments_text(&message.segments)
}

/// `update_queued_message` as a test writes it: `segments` given replace the message's whole.
async fn update(
    state: &Arc<AppState>,
    session: &str,
    id: &str,
    segments: Option<Vec<MessageSegment>>,
    command: Option<bool>,
) -> Result<()> {
    super::update(
        state,
        session,
        id,
        Change {
            base: None,
            segments,
            command,
        },
    )
    .await
    .map(|saved| assert!(saved.is_none()))
}

async fn queue(state: &Arc<AppState>, content: Content, mode: SendMode) -> String {
    create(state, "s", content, Some(mode)).await.unwrap()
}

fn texts(state: &Arc<AppState>) -> Vec<String> {
    state
        .queued_messages("s")
        .unwrap()
        .into_iter()
        .map(|message| text_of(&message))
        .collect()
}

fn message(state: &Arc<AppState>, id: &str) -> QueuedMessage {
    state
        .queued_messages("s")
        .unwrap()
        .into_iter()
        .find(|message| message.id == id)
        .expect("the message is queued")
}

/// Drains the session's delivery queue as a hook that reports `status` does, on the blocking
/// pool, and waits for it: what the composer queue does once the drain is over has been done
/// (or decided against) when this returns, though a hand-over it started is still under way.
async fn flushed(state: &Arc<AppState>, status: SessionStatus) {
    let flushing = state.clone();
    tokio::task::spawn_blocking(move || flushing.flush_outbox("s", status))
        .await
        .unwrap();
}

fn sent(agent: &Agent) -> Vec<String> {
    agent
        .logged()
        .into_iter()
        .filter(|line| line.starts_with("SENT "))
        .collect()
}

/// The last queue broadcast for `s` among `events`.
fn last_messages(
    events: &mut tokio::sync::broadcast::Receiver<Event>,
) -> Option<Vec<QueuedMessage>> {
    let mut last = None;
    while let Ok(event) = events.try_recv() {
        if let Event::SessionMessageQueue { session, messages } = event {
            if session == "s" {
                last = Some(messages);
            }
        }
    }
    last
}

/// The texts of [`last_messages`].
fn last_queue(events: &mut tokio::sync::broadcast::Receiver<Event>) -> Option<Vec<String>> {
    last_messages(events).map(|messages| {
        messages
            .into_iter()
            .map(|message| text_of(&message))
            .collect()
    })
}

/// Adding, editing, moving, changing the mode of and withdrawing queued messages, each change
/// broadcast as the whole queue, for a session with no process.
#[tokio::test]
async fn messages_are_added_edited_moved_re_moded_and_withdrawn_with_each_change_broadcast() {
    let (state, _dir) = bare("composer-manage", SessionStatus::Interrupted);
    let mut events = state.subscribe();
    let a = queue(&state, text("a"), SendMode::Manual).await;
    let b = queue(&state, text("b"), SendMode::WhenIdle).await;
    let c = queue(&state, text("c"), SendMode::Manual).await;
    assert_eq!(last_queue(&mut events).unwrap(), ["a", "b", "c"]);
    assert_eq!(message(&state, &b).mode, QueuedMode::WhenIdle);

    update(&state, "s", &a, Some(vec![say("a2")]), None)
        .await
        .unwrap();
    assert_eq!(last_queue(&mut events).unwrap(), ["a2", "b", "c"]);

    move_to(&state, "s", &c, 0).unwrap();
    assert_eq!(last_queue(&mut events).unwrap(), ["c", "a2", "b"]);
    move_to(&state, "s", &c, 99).unwrap();
    assert_eq!(texts(&state), ["a2", "b", "c"]);

    set_message_mode(&state, "s", &b, QueuedMode::Manual, None).unwrap();
    assert_eq!(message(&state, &b).mode, QueuedMode::Manual);
    let broadcast = last_messages(&mut events).expect("the change is broadcast");
    assert_eq!(
        broadcast
            .iter()
            .map(|message| message.mode)
            .collect::<Vec<_>>(),
        [QueuedMode::Manual; 3]
    );

    withdraw(&state, "s", &a).unwrap();
    assert_eq!(last_queue(&mut events).unwrap(), ["b", "c"]);
    let refused = withdraw(&state, "s", &a).unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_NOT_FOUND);
}

/// Nothing to send, and an archived session, are refused; a full queue is refused at its bound.
#[tokio::test]
async fn blank_messages_archived_sessions_and_a_full_queue_are_refused() {
    let (state, _dir) = bare("composer-refusals", SessionStatus::Interrupted);
    let refused = create(&state, "s", text("  \u{200B} "), None)
        .await
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::FIELD_REQUIRED);
    assert_eq!(param_of(&refused, "field"), "segments");
    for n in 0..crate::state::composer::MAX_QUEUED {
        queue(&state, text(&n.to_string()), SendMode::Manual).await;
    }
    let refused = create(&state, "s", text("one more"), None)
        .await
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::LIMIT_EXCEEDED);
    assert_eq!(param_of(&refused, "limit"), "queued_messages");
    assert_eq!(param_of(&refused, "max"), "100");
    assert_eq!(state.queued_messages("s").unwrap().len(), 100);

    let (state, _dir) = bare("composer-archived", SessionStatus::Archived);
    let refused = create(&state, "s", text("x"), None).await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::SESSION_ARCHIVED);
    let refused = update(&state, "s", "m", Some(vec![say("x")]), None)
        .await
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::SESSION_ARCHIVED);
    let refused = send(&state, "s", "m").await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::SESSION_ARCHIVED);
}

/// A message no queue holds, and a session that does not exist, are refused as such by every
/// request that names one.
#[tokio::test]
async fn unknown_messages_and_sessions_are_refused_as_such() {
    let (state, _dir) = bare("composer-unknown", SessionStatus::Interrupted);
    let refusals = [
        update(&state, "s", "nope", Some(vec![say("x")]), None)
            .await
            .unwrap_err(),
        set_message_mode(&state, "s", "nope", QueuedMode::Manual, None).unwrap_err(),
        move_to(&state, "s", "nope", 0).unwrap_err(),
        withdraw(&state, "s", "nope").unwrap_err(),
        send(&state, "s", "nope").await.unwrap_err(),
    ];
    for refused in refusals {
        assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_NOT_FOUND);
        assert_eq!(param_of(&refused, "message"), "nope");
        assert_eq!(param_of(&refused, "session"), "s");
    }
    let refused = create(&state, "gone", text("x"), None).await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::UNKNOWN_SESSION);
}

/// The session's default mode is stored with it, starts as `now`, and is what a message given no
/// mode is queued in.
#[tokio::test]
async fn the_session_default_mode_is_used_for_a_message_given_none() {
    let (state, _dir) = bare("composer-default-mode", SessionStatus::Interrupted);
    assert_eq!(state.session_record("s").unwrap().send_mode, SendMode::Now);
    let mut events = state.subscribe();
    set_send_mode(&state, "s", SendMode::WhenIdle).unwrap();
    let mut announced = None;
    while let Ok(event) = events.try_recv() {
        if let Event::SessionUpserted { session } = event {
            announced = Some(session.send_mode);
        }
    }
    assert_eq!(announced, Some(SendMode::WhenIdle), "every client is told");
    assert_eq!(
        state.session_record("s").unwrap().send_mode,
        SendMode::WhenIdle
    );
    let id = create(&state, "s", text("x"), None).await.unwrap();
    assert_eq!(message(&state, &id).mode, QueuedMode::WhenIdle);
    let refused = set_send_mode(&state, "gone", SendMode::Manual).unwrap_err();
    assert_eq!(code_of(&refused), error_code::UNKNOWN_SESSION);
}

/// Once the session is idle the first `when_idle` message goes, skipping the manual one before
/// it; the next waits for the next idle, after a turn.
#[tokio::test]
async fn idle_dispatch_sends_one_when_idle_message_per_idle_skipping_manual_ones() {
    let (state, agent, _dir) = running("composer-idle", SessionStatus::Working);
    queue(&state, text("manual"), SendMode::Manual).await;
    queue(&state, text("first"), SendMode::WhenIdle).await;
    queue(&state, text("second"), SendMode::WhenIdle).await;
    // Decided as each was queued: nothing was handed over while the session works.
    assert!(state
        .queued_messages("s")
        .unwrap()
        .iter()
        .all(|message| message.state == QueuedMessageState::Waiting));
    assert_eq!(state.outbox.len("s"), 0);

    set_status(&state, SessionStatus::Idle);
    flushed(&state, SessionStatus::Idle).await;
    until("the first is sent", || sent(&agent) == ["SENT first"]).await;
    until("it leaves the queue", || {
        texts(&state) == ["manual", "second"]
    })
    .await;
    // Another drain of the same idle hands over nothing more, so that one message went per idle.
    flushed(&state, SessionStatus::Idle).await;
    assert_eq!(message_texts_waiting(&state), ["manual", "second"]);
    assert_eq!(sent(&agent), ["SENT first"], "one per idle");

    // A turn, then the next idle.
    set_status(&state, SessionStatus::Working);
    flushed(&state, SessionStatus::Working).await;
    set_status(&state, SessionStatus::Idle);
    flushed(&state, SessionStatus::Idle).await;
    until("the second is sent", || {
        sent(&agent) == ["SENT first", "SENT second"]
    })
    .await;
    until("only the manual one is left", || {
        texts(&state) == ["manual"]
    })
    .await;
    // The manual message is never sent by itself, however many idles come.
    set_status(&state, SessionStatus::Working);
    flushed(&state, SessionStatus::Working).await;
    set_status(&state, SessionStatus::Idle);
    flushed(&state, SessionStatus::Idle).await;
    assert_eq!(message_texts_waiting(&state), ["manual"]);
    assert_eq!(sent(&agent).len(), 2);
}

/// The texts of the queue's messages that are waiting, none being handed over.
fn message_texts_waiting(state: &Arc<AppState>) -> Vec<String> {
    state
        .queued_messages("s")
        .unwrap()
        .into_iter()
        .inspect(|message| assert_eq!(message.state, QueuedMessageState::Waiting))
        .map(|message| text_of(&message))
        .collect()
}

/// A `when_idle` message goes at once to a session that is idle already, paused included.
#[tokio::test]
async fn a_when_idle_message_goes_at_once_to_an_idle_or_paused_session() {
    let (state, agent, _dir) = running("composer-already-idle", SessionStatus::Idle);
    queue(&state, text("now"), SendMode::WhenIdle).await;
    until("it is sent", || sent(&agent) == ["SENT now"]).await;
    until("it leaves the queue", || texts(&state).is_empty()).await;

    let mut record = state.session_record("s").unwrap();
    record.paused = true;
    state.save_session(&record).unwrap();
    set_status(&state, SessionStatus::Working);
    flushed(&state, SessionStatus::Working).await;
    set_status(&state, SessionStatus::Idle);
    queue(&state, text("paused"), SendMode::WhenIdle).await;
    until("it is sent to the paused session", || {
        sent(&agent) == ["SENT now", "SENT paused"]
    })
    .await;
}

/// A session that waits on the user, one whose writes something holds, and one that has a
/// message queued in delivery are not idle for the composer: the message goes once none is true.
#[tokio::test]
async fn a_when_idle_message_waits_for_the_user_a_hold_and_delivery_to_be_done() {
    let (state, agent, _dir) = watched("composer-conditions", SessionStatus::WaitingUser);
    queue(&state, text("patient"), SendMode::WhenIdle).await;
    flushed(&state, SessionStatus::WaitingUser).await;
    assert_eq!(
        message_texts_waiting(&state),
        ["patient"],
        "waiting on the user"
    );

    // Idle again, but delivery's queue is held (a handoff), with a message of another sender
    // in it.
    set_status(&state, SessionStatus::Idle);
    let hold = state.hold_outbox("s");
    state.queue_message("s", "from a peer");
    flushed(&state, SessionStatus::Idle).await;
    assert_eq!(
        message_texts_waiting(&state),
        ["patient"],
        "held and queued"
    );
    assert_eq!(state.outbox.len("s"), 1);
    assert!(sent(&agent).is_empty());

    drop(hold);
    until("both are sent, the peer's first", || {
        sent(&agent) == ["SENT from a peer", "SENT patient"]
    })
    .await;
    until("it leaves the queue", || texts(&state).is_empty()).await;
}

/// A hold released after composer messages were taken out of delivery (withdrawn, transferred)
/// still drains what is left, in order: no ticket left behind stalls it.
#[tokio::test]
async fn a_released_hold_drains_the_rest_after_composer_messages_were_taken_out() {
    let (state, agent, dir) = watched("composer-hold-taken-out", SessionStatus::Idle);
    crate::test_support::insert_project(&state, &dir);
    put_session(
        &state,
        &dir,
        "s",
        crate::protocol::SessionKind::Project,
        true,
    );
    set_status(&state, SessionStatus::Idle);
    put_session(
        &state,
        &dir,
        "t",
        crate::protocol::SessionKind::Project,
        true,
    );
    let hold = state.hold_outbox("s");
    state.queue_message("s", "first");
    let withdrawn = queue(&state, text("withdrawn"), SendMode::Manual).await;
    send(&state, "s", &withdrawn).await.unwrap();
    state.queue_message("s", "second");
    let moved = queue(&state, text("moved"), SendMode::Manual).await;
    send(&state, "s", &moved).await.unwrap();
    state.queue_message("s", "third");
    assert_eq!(state.outbox.len("s"), 5);

    withdraw(&state, "s", &withdrawn).unwrap();
    transfer(&state, "s", &moved, "t").await.unwrap();
    assert_eq!(state.outbox.len("s"), 3);
    drop(hold);
    until("the rest is sent, in order", || {
        sent(&agent) == ["SENT first", "SENT second", "SENT third"]
    })
    .await;
}

/// Send now hands a manual message over at once, whatever its mode, and it leaves the queue.
#[tokio::test]
async fn send_now_hands_a_message_over_at_once() {
    let (state, agent, _dir) = running("composer-send-now", SessionStatus::Working);
    let id = queue(&state, text("now please"), SendMode::Manual).await;
    send(&state, "s", &id).await.unwrap();
    // Answered once delivery has written or queued it: another drain may be writing it still.
    until("it is sent", || sent(&agent) == ["SENT now please"]).await;
    until("it leaves the queue", || texts(&state).is_empty()).await;
}

/// A message handed over to a session with an unanswered question set carries the note of it as
/// its last lines, added as it is handed over and not stored in the queue; none while the set's
/// answers are being delivered, for a command, or for no set.
#[tokio::test]
async fn a_message_handed_over_with_an_unanswered_set_carries_the_note() {
    let (state, agent, _dir) = running("composer-question-note", SessionStatus::Working);
    let id = queue(&state, text("it is 7"), SendMode::Manual).await;
    state
        .store
        .replace_question_set(&crate::test_support::test_question_set("set-7", "s", 1))
        .unwrap();
    assert_eq!(
        text_of(&message(&state, &id)),
        "it is 7",
        "the queue keeps it as typed"
    );
    send(&state, "s", &id).await.unwrap();
    until("it is sent", || sent(&agent).len() == 1).await;
    let line = sent(&agent).remove(0);
    assert!(
        line.starts_with(
            "SENT it is 7\\n\\nOctoboard: your question set set-7 is still unanswered"
        ) && line.ends_with("are kept)."),
        "{line}"
    );

    state.store.mark_question_set_submitting("set-7").unwrap();
    let id = queue(&state, text("while submitting"), SendMode::Manual).await;
    send(&state, "s", &id).await.unwrap();
    until("it is sent", || sent(&agent).len() == 2).await;
    assert_eq!(sent(&agent)[1], "SENT while submitting");
}

/// A message queued in mode `now` goes at once too, its files after its text.
#[tokio::test]
async fn a_message_queued_now_goes_at_once_with_its_files_after_its_text() {
    let (state, agent, _dir) = running("composer-create-now", SessionStatus::Idle);
    let content = segments(vec![
        say("look\n"),
        file("src/main.rs"),
        say(" "),
        file("docs/a b.md"),
    ]);
    queue(&state, content, SendMode::Now).await;
    until("it is sent", || {
        sent(&agent) == ["SENT look\\n\\nsrc/main.rs 'docs/a b.md'"]
    })
    .await;
    until("it leaves the queue", || texts(&state).is_empty()).await;
}

/// A send now refused (the session waits for the user) puts the message back in its place with
/// its mode, the refusal set as its failure; the refusal says it is back in the queue
/// (`queue: "back"`), so the window marks the row and raises no alert.
#[tokio::test]
async fn a_refused_send_now_puts_the_message_back_with_its_failure() {
    let (state, agent, _dir) = running("composer-refused", SessionStatus::WaitingUser);
    let id = queue(&state, text("blocked"), SendMode::Manual).await;
    let refused = send(&state, "s", &id).await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::SESSION_WAITING_FOR_USER);
    assert_eq!(param_of(&refused, "queue"), "back");
    let back = message(&state, &id);
    assert_eq!(back.state, QueuedMessageState::Waiting);
    assert_eq!(back.mode, QueuedMode::Manual);
    let failure = back.failure.expect("a failure");
    assert_eq!(failure.kind, QueuedMessageFailureKind::Refused);
    assert_eq!(failure.code, "session_waiting_for_user");
    assert!(sent(&agent).is_empty());

    // Editing clears the failure.
    update(&state, "s", &id, Some(vec![say("edited")]), None)
        .await
        .unwrap();
    assert_eq!(message(&state, &id).failure, None);
}

/// A message created with mode `now` that is refused stays queued as manual, so that it never
/// goes out later on its own, with the refusal as its failure.
#[tokio::test]
async fn a_message_created_now_and_refused_stays_as_manual_and_never_goes_by_itself() {
    let (state, agent, _dir) = running("composer-create-refused", SessionStatus::WaitingUser);
    let id = queue(&state, text("blocked"), SendMode::Now).await;
    until("the refusal is on the message", || {
        message(&state, &id).failure.is_some()
    })
    .await;
    let back = message(&state, &id);
    assert_eq!(back.mode, QueuedMode::Manual);
    assert_eq!(back.state, QueuedMessageState::Waiting);
    let failure = back.failure.unwrap();
    assert_eq!(failure.kind, QueuedMessageFailureKind::Refused);
    assert_eq!(failure.code, "session_waiting_for_user");

    set_status(&state, SessionStatus::Idle);
    flushed(&state, SessionStatus::Idle).await;
    assert_eq!(message_texts_waiting(&state), ["blocked"]);
    assert!(sent(&agent).is_empty());
}

/// The daemon's own dispatch at an idle leaves a message waiting, as it was, where the refusal
/// may pass; a refusal that will not pass switches it to manual with the refusal. A send now
/// that is refused for good keeps the mode.
#[tokio::test]
async fn a_refused_idle_dispatch_waits_where_it_may_pass_and_goes_manual_where_it_may_not() {
    let (state, agent, _dir) = running("composer-idle-refused", SessionStatus::WaitingUser);
    let id = queue(&state, text("patient"), SendMode::WhenIdle).await;
    let begun = state
        .composer_begin_send("s", &id, How::Idle, false)
        .unwrap();
    let refused = hand_over(&state, "s", begun, How::Idle).await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::SESSION_WAITING_FOR_USER);
    let back = message(&state, &id);
    assert_eq!(back.state, QueuedMessageState::Waiting);
    assert_eq!(back.mode, QueuedMode::WhenIdle, "still to go at an idle");
    assert_eq!(back.failure, None);
    set_status(&state, SessionStatus::Idle);
    assert_eq!(
        state.composer_take_idle("s").map(|message| message.id),
        Some(id.clone()),
        "the next idle sends it, first in the queue"
    );
    state.composer_back("s", &id, None, None);
    set_status(&state, SessionStatus::WaitingUser);

    // A message with nothing to write is refused for good, wherever it was queued from.
    let hollow = QueuedMessage {
        segments: Vec::new(),
        id: "hollow".to_string(),
        ..message(&state, &id)
    };
    state.composer_add("s", hollow, Vec::new()).unwrap();
    let begun = state
        .composer_begin_send("s", "hollow", How::Idle, false)
        .unwrap();
    let refused = hand_over(&state, "s", begun, How::Idle).await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::FIELD_REQUIRED);
    let back = message(&state, "hollow");
    assert_eq!(back.mode, QueuedMode::Manual);
    let failure = back.failure.expect("the refusal");
    assert_eq!(failure.kind, QueuedMessageFailureKind::Refused);
    assert_eq!(failure.code, "field_required");

    set_message_mode(&state, "s", "hollow", QueuedMode::WhenIdle, None).unwrap();
    let refused = send(&state, "s", "hollow").await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::FIELD_REQUIRED);
    assert_eq!(message(&state, "hollow").mode, QueuedMode::WhenIdle);
    assert!(sent(&agent).is_empty());
}

/// Send now on a session with no process resumes it, and hands the message over once the
/// resumed session can take one.
#[tokio::test]
async fn send_now_resumes_a_session_with_no_process_and_sends_once_it_can() {
    let (state, _dir) = bare("composer-resume", SessionStatus::Interrupted);
    let id = queue(&state, text("after resume"), SendMode::WhenIdle).await;
    let agent = agent("s", "yes", "0", "");
    let live = agent.live.clone();
    send_with(&state, "s", &id, |state, session| async move {
        set_status(&state, SessionStatus::Idle);
        state.register_live(live);
        state.spawn_flush_outbox(&session, SessionStatus::Idle);
        Ok(())
    })
    .await
    .unwrap();
    until("it is sent", || sent(&agent) == ["SENT after resume"]).await;
    until("it leaves the queue", || texts(&state).is_empty()).await;
}

/// A send now whose resume fails puts the message back waiting with the failure, its mode kept.
#[tokio::test]
async fn a_send_now_whose_resume_fails_puts_the_message_back_with_the_failure() {
    let (state, _dir) = bare("composer-resume-fails", SessionStatus::Interrupted);
    let id = queue(&state, text("stuck"), SendMode::WhenIdle).await;
    let refused = send_with(&state, "s", &id, |_, _| async {
        Err(anyhow::anyhow!("no account is available"))
    })
    .await
    .unwrap_err();
    assert!(refused.to_string().contains("no account"));
    let back = message(&state, &id);
    assert_eq!(back.state, QueuedMessageState::Waiting);
    assert_eq!(back.mode, QueuedMode::WhenIdle);
    let failure = back.failure.expect("the failure");
    assert_eq!(failure.kind, QueuedMessageFailureKind::Refused);
}

/// A `when_idle` message never resumes a session: it waits while there is no process, and is
/// sent once the session is resumed and idle.
#[tokio::test]
async fn a_when_idle_message_waits_while_the_session_has_no_process_and_goes_once_resumed() {
    let (state, _dir) = bare("composer-no-process", SessionStatus::Interrupted);
    let id = queue(&state, text("later"), SendMode::WhenIdle).await;
    // Decided as it was queued, with no process to look at.
    assert_eq!(message(&state, &id).state, QueuedMessageState::Waiting);
    assert!(state.live_session("s").is_none());

    let agent = agent("s", "yes", "0", "");
    set_status(&state, SessionStatus::Idle);
    state.register_live(agent.live.clone());
    flushed(&state, SessionStatus::Idle).await;
    until("it is sent", || sent(&agent) == ["SENT later"]).await;
    until("it leaves the queue", || texts(&state).is_empty()).await;
}

/// A message delivery wrote and then reported not carried out comes back to its place as manual,
/// marked not delivered; one the agent later reports taking after all leaves the queue again.
#[tokio::test]
async fn a_message_not_carried_out_comes_back_as_manual_and_leaves_again_if_it_ran() {
    let (state, _dir) = bare("composer-not-carried-out", SessionStatus::Interrupted);
    let before = queue(&state, text("before"), SendMode::Manual).await;
    let id = queue(&state, text("lost"), SendMode::WhenIdle).await;
    queue(&state, text("after"), SendMode::Manual).await;
    state
        .composer_begin_send("s", &id, How::Idle, false)
        .unwrap();
    state.composer_note_ticket(&id, 7);
    state.composer_outcome("s", 7, Outcome::Written);
    assert_eq!(texts(&state), ["before", "after"]);

    state.tell_senders_of(
        "s",
        AgentId::TEST,
        SenderNote::NotTaken,
        &[(Some("launch:7".to_string()), "lost".to_string())],
    );
    assert_eq!(texts(&state), ["before", "lost", "after"]);
    let back = message(&state, &id);
    assert_eq!(back.mode, QueuedMode::Manual);
    let failure = back.failure.expect("a failure");
    assert_eq!(failure.kind, QueuedMessageFailureKind::NotDelivered);
    assert_eq!(failure.code, "message_not_taken");

    state.tell_senders_of(
        "s",
        AgentId::TEST,
        SenderNote::RanAfterAll,
        &[(Some("launch:7".to_string()), "lost".to_string())],
    );
    assert_eq!(texts(&state), ["before", "after"]);
    // The message before it was never touched.
    assert_eq!(message(&state, &before).failure, None);
}

/// Each report of delivery that a message was not carried out puts it back as manual with that
/// notice's code, and a message put back is never sent by the daemon's own dispatch; the next
/// message may go in the same idle. Withdrawing the notice (the agent took it after all) takes
/// back a message still as it came back, and leaves one the user changed since.
#[tokio::test]
async fn every_report_of_a_message_not_carried_out_puts_it_back() {
    let (state, _dir) = bare("composer-notes", SessionStatus::Interrupted);
    let notes = [
        (SenderNote::NotTaken, "message_not_taken"),
        (
            SenderNote::MaybeDroppedAtCancel,
            "message_maybe_dropped_at_cancel",
        ),
        (SenderNote::DroppedAtCancel, "message_dropped_at_cancel"),
        (SenderNote::GivenBackUnsent, "message_given_back_unsent"),
        (SenderNote::NotDelivered, "message_not_delivered"),
    ];
    for (n, (note, code)) in notes.into_iter().enumerate() {
        let ticket = 100 + n as u64;
        let logical = vec![(Some(format!("launch:{ticket}")), "text".to_string())];
        let id = queue(&state, text(code), SendMode::WhenIdle).await;
        queue(&state, text("next"), SendMode::WhenIdle).await;
        let taken = state.composer_take_idle("s").expect("goes at the idle");
        assert_eq!(taken.id, id);
        state.composer_note_ticket(&id, ticket);
        state.composer_outcome("s", ticket, Outcome::Written);
        assert!(state.composer_take_idle("s").is_none(), "one per idle");

        state.tell_senders_of("s", AgentId::TEST, note, &logical);
        let back = message(&state, &id);
        assert_eq!(back.state, QueuedMessageState::Waiting, "{code}");
        assert_eq!(back.mode, QueuedMode::Manual, "{code}");
        let failure = back.failure.expect("a failure");
        assert_eq!(failure.kind, QueuedMessageFailureKind::NotDelivered);
        assert_eq!(failure.code, code);
        // The one it returned does not go again; the one behind it may, in the same idle.
        let after = state.composer_take_idle("s").expect("the next may go");
        assert_eq!(text_of(&after), "next");
        state.composer_back("s", &after.id, None, None);
        withdraw(&state, "s", &after.id).unwrap();
        state.composer_idle_over("s");
        assert!(state.composer_take_idle("s").is_none(), "{code}: manual");

        // The agent took it after all: still as it came back, it leaves the queue again.
        state.tell_senders_of("s", AgentId::TEST, SenderNote::RanAfterAll, &logical);
        assert!(texts(&state).is_empty(), "{code}: {:?}", texts(&state));
    }

    // Changed by the user since it came back, it stays.
    let id = queue(&state, text("edited"), SendMode::WhenIdle).await;
    state.composer_take_idle("s").expect("goes");
    state.composer_note_ticket(&id, 200);
    state.composer_outcome("s", 200, Outcome::Written);
    let logical = vec![(Some("launch:200".to_string()), "edited".to_string())];
    state.tell_senders_of("s", AgentId::TEST, SenderNote::NotTaken, &logical);
    update(&state, "s", &id, Some(vec![say("edited again")]), None)
        .await
        .unwrap();
    state.tell_senders_of("s", AgentId::TEST, SenderNote::RanAfterAll, &logical);
    assert_eq!(texts(&state), ["edited again"]);
}

/// A message refused once queued in delivery comes back as manual with that refusal.
#[tokio::test]
async fn a_message_refused_once_queued_comes_back_as_manual() {
    let (state, _dir) = bare("composer-refused-queued", SessionStatus::Interrupted);
    let id = queue(&state, text("refused"), SendMode::WhenIdle).await;
    state
        .composer_begin_send("s", &id, How::Idle, false)
        .unwrap();
    state.composer_note_ticket(&id, 9);
    let failure = crate::state::composer::failure_of_notice(
        "command_not_found",
        Default::default(),
        "no such command",
    );
    state.composer_outcome("s", 9, Outcome::Back(failure));
    let back = message(&state, &id);
    assert_eq!(back.state, QueuedMessageState::Waiting);
    assert_eq!(back.mode, QueuedMode::Manual);
    assert_eq!(back.failure.unwrap().code, "command_not_found");
}

/// A message delivery holds unwritten reads as sending: it cannot be edited, but it can be
/// withdrawn, out of delivery too, the messages of other senders around it staying queued in
/// their order.
#[tokio::test]
async fn a_message_held_by_delivery_cannot_be_edited_and_can_be_withdrawn_alone() {
    let (state, _agent, _dir) = running("composer-held", SessionStatus::Idle);
    let hold = state.hold_outbox("s");
    state.queue_message("s", "before");
    let id = queue(&state, text("held"), SendMode::Manual).await;
    send(&state, "s", &id).await.unwrap();
    state.queue_message("s", "after");
    assert_eq!(message(&state, &id).state, QueuedMessageState::Sending);
    assert_eq!(state.outbox.len("s"), 3);

    let refused = update(&state, "s", &id, Some(vec![say("x")]), None)
        .await
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_SENDING);
    let refused = set_message_mode(&state, "s", &id, QueuedMode::WhenIdle, None).unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_SENDING);

    withdraw(&state, "s", &id).unwrap();
    assert!(texts(&state).is_empty());
    assert_eq!(state.outbox.len("s"), 2);
    // What delivery still holds, read while it is held: the withdrawn message would have gone
    // between the two. Read from the queue, not written by a drain, whose timing this test has
    // no business with.
    assert_eq!(state.take_queued("s"), ["before", "after"]);
    drop(hold);
}

/// A message already taken by delivery to be written cannot be withdrawn: it is refused as
/// being sent, and stays as it was.
#[tokio::test]
async fn a_message_delivery_has_taken_to_write_cannot_be_withdrawn() {
    let (state, _dir) = bare("composer-written", SessionStatus::Interrupted);
    let id = queue(&state, text("going"), SendMode::Manual).await;
    state
        .composer_begin_send("s", &id, How::Now, false)
        .unwrap();
    // Delivery named a ticket for it that its queue no longer holds.
    state.composer_note_ticket(&id, 7);
    let refused = withdraw(&state, "s", &id).unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_SENDING);
    assert_eq!(message(&state, &id).state, QueuedMessageState::Sending);
}

/// What delivery held when the session's process ended goes with it; the message comes back to
/// waiting in its queue.
#[tokio::test]
async fn a_message_delivery_dropped_with_the_process_comes_back_to_waiting() {
    let (state, _agent, _dir) = running("composer-dropped", SessionStatus::Idle);
    let hold = state.hold_outbox("s");
    let id = queue(&state, text("held"), SendMode::Manual).await;
    send(&state, "s", &id).await.unwrap();
    assert_eq!(message(&state, &id).state, QueuedMessageState::Sending);
    state.discard_outbox("s");
    drop(hold);
    state.interrupt_session_record("s").unwrap();
    let back = message(&state, &id);
    assert_eq!(back.state, QueuedMessageState::Waiting);
    assert_eq!(back.failure, None);
}

/// The queue and the default mode survive a daemon restart, a message being handed over coming
/// back waiting.
#[tokio::test]
async fn the_queue_survives_a_restart() {
    let (state, mut dir) = bare("composer-restart", SessionStatus::Interrupted);
    set_send_mode(&state, "s", SendMode::Manual).unwrap();
    let a = queue(&state, text("a"), SendMode::WhenIdle).await;
    queue(&state, text("b"), SendMode::Manual).await;
    state.composer_begin_send("s", &a, How::Now, true).unwrap();

    let again = app_state_again(&mut dir);
    assert_eq!(texts(&again), ["a", "b"]);
    assert_eq!(message(&again, &a).state, QueuedMessageState::Waiting);
    assert_eq!(message(&again, &a).mode, QueuedMode::WhenIdle);
    assert_eq!(
        again.session_record("s").unwrap().send_mode,
        SendMode::Manual
    );
    let snapshot = again.message_queues();
    assert_eq!(snapshot.len(), 1);
    assert_eq!(snapshot[0].messages.len(), 2);
}

/// A planned stop saves what delivery holds for the next daemon, and leaves out the messages
/// of the composer's queue, which stay in it: the next daemon loads them there, waiting.
#[tokio::test]
async fn a_planned_stop_leaves_the_composers_messages_in_the_composer_queue() {
    let (state, _agent, mut dir) = running("composer-planned-stop", SessionStatus::Idle);
    let hold = state.hold_outbox("s");
    state.queue_message("s", "from a peer");
    let id = queue(&state, text("from the composer"), SendMode::Manual).await;
    send(&state, "s", &id).await.unwrap();
    assert_eq!(state.outbox.len("s"), 2);

    let path = dir.join("restart-outbox.json");
    assert_eq!(state.save_restart_outbox(&path), 1);
    let saved = std::fs::read_to_string(&path).unwrap();
    assert!(saved.contains("from a peer"), "{saved}");
    assert!(!saved.contains("from the composer"), "{saved}");
    drop(hold);

    let again = app_state_again(&mut dir);
    assert_eq!(texts(&again), ["from the composer"]);
    assert_eq!(message(&again, &id).state, QueuedMessageState::Waiting);
    assert_eq!(message(&again, &id).failure, None);
}

/// Archiving drops the queue and hands each message's content back in a notice of its own: its
/// text in order, each image and file as its path where it stands.
#[tokio::test]
async fn archiving_drops_the_queue_and_hands_each_message_back() {
    let (state, _dir) = bare("composer-archive", SessionStatus::Interrupted);
    let image = crate::session::pasted_image::save_bytes(&state, "s", b"\x89PNG\r\n\x1a\nimage")
        .unwrap()
        .to_string_lossy()
        .into_owned();
    queue(
        &state,
        segments(vec![
            MessageSegment::Image {
                path: image.clone(),
            },
            say("keep me\n"),
            file("notes.md"),
            say(" "),
            file("docs/b.md"),
        ]),
        SendMode::Manual,
    )
    .await;
    queue(&state, segments(vec![file("only.md")]), SendMode::WhenIdle).await;
    queue(&state, text("third"), SendMode::Manual).await;
    let mut events = state.subscribe();
    state.archive_session_record("s").unwrap();
    let mut handed_back = Vec::new();
    let mut final_queue = None;
    while let Ok(event) = events.try_recv() {
        match event {
            Event::SessionNotice {
                session,
                code,
                params,
                ..
            } if code == notice_code::QUEUED_MESSAGE_DISCARDED => {
                assert_eq!(session, "s");
                handed_back.push(params["detail"].clone());
            }
            Event::SessionMessageQueue { messages, .. } => final_queue = Some(messages),
            _ => {}
        }
    }
    assert_eq!(
        handed_back,
        [
            format!("{image} keep me\nnotes.md docs/b.md"),
            "only.md".to_string(),
            "third".to_string()
        ]
    );
    assert_eq!(
        final_queue,
        Some(Vec::new()),
        "the queue is announced empty"
    );
    assert!(texts(&state).is_empty());
    assert!(state.message_queues().is_empty());
}

/// An image saved for a running session is moved into its composer directory when queued, a
/// session with no process saves straight there, and a withdrawn message's files are removed.
#[tokio::test]
async fn images_are_kept_in_the_composer_directory_and_removed_on_withdrawal() {
    let (state, _agent, _dir) = running("composer-images", SessionStatus::Working);
    let saved = crate::session::pasted_image::save_bytes(&state, "s", b"\x89PNG\r\n\x1a\nimage")
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let id = queue(
        &state,
        segments([pictures(vec![saved.clone()]), vec![say("see")]].concat()),
        SendMode::Manual,
    )
    .await;
    let kept = images_of(&message(&state, &id))[0].clone();
    assert!(
        kept.starts_with(&*state.composer_dir("s").to_string_lossy()),
        "{kept}"
    );
    assert!(!std::path::Path::new(&saved).exists());
    assert!(std::path::Path::new(&kept).is_file());

    let refused = create(
        &state,
        "s",
        segments([pictures(vec!["/etc/passwd".to_string()]), vec![say("no")]].concat()),
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST);
    assert_eq!(param_of(&refused, "field"), "segments");

    withdraw(&state, "s", &id).unwrap();
    assert!(!std::path::Path::new(&kept).exists());

    let (state, _dir) = bare("composer-images-no-process", SessionStatus::Interrupted);
    let saved =
        crate::session::pasted_image::save_bytes(&state, "s", b"\x89PNG\r\n\x1a\nimage").unwrap();
    assert!(saved.starts_with(state.composer_dir("s")));
    // Once the session is deleted its directory goes.
    state.store.delete_session("s").unwrap();
    state.forget_cascaded_sessions(&["s"]);
    assert!(!state.composer_dir("s").exists());
}

/// A queued message takes any number of images, and an image already in the composer directory (a
/// message edited again) keeps its path.
#[tokio::test]
async fn any_number_of_images_a_message_and_a_kept_image_keeps_its_path_when_edited() {
    let (state, _dir) = bare("composer-many-images", SessionStatus::Interrupted);
    let saved: Vec<String> = (0..11)
        .map(|n| {
            let bytes = [b"\x89PNG\r\n\x1a\n".as_slice(), &[n as u8]].concat();
            crate::session::pasted_image::save_bytes(&state, "s", &bytes)
                .unwrap()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    let many = create(
        &state,
        "s",
        segments([pictures(saved.clone()), vec![say("many")]].concat()),
        Some(SendMode::Manual),
    )
    .await
    .unwrap();
    let many = message(&state, &many);
    assert_eq!(images_of(&many).len(), saved.len());
    assert_eq!(text_of(&many), "many");

    let id = create(
        &state,
        "s",
        segments([pictures(saved[..2].to_vec()), vec![say("two")]].concat()),
        Some(SendMode::Manual),
    )
    .await
    .unwrap();
    let kept = images_of(&message(&state, &id));
    assert_eq!(kept, saved[..2]);
    update(
        &state,
        "s",
        &id,
        Some([pictures(kept.clone()), vec![say("edited")]].concat()),
        None,
    )
    .await
    .unwrap();
    update(
        &state,
        "s",
        &id,
        Some([pictures(kept[..1].to_vec()), vec![say("edited")]].concat()),
        None,
    )
    .await
    .unwrap();
    let after = message(&state, &id);
    assert_eq!(images_of(&after), kept[..1]);
    assert_eq!(text_of(&after), "edited");
    assert!(std::path::Path::new(&kept[0]).is_file());
}

/// A message's files are written after its text on a line of their own, set apart from the text by
/// a blank line as any other line under text is (`paragraph_breaks`), bare or, where a path holds
/// a space, in single quotes as a POSIX shell quotes it (a quote inside as `'\''`), joined by
/// spaces; a message of files alone is only that line.
#[tokio::test]
async fn files_are_written_after_the_text_quoted_as_dropped_paths_are() {
    let (state, agent, _dir) = running("composer-files", SessionStatus::Idle);
    let cases: [(Vec<MessageSegment>, &str); 3] = [
        (vec![say("see\n"), file("a.rs")], "SENT see\\n\\na.rs"),
        (
            vec![file("a.rs"), say(" "), file("b c.md")],
            "SENT a.rs 'b c.md'",
        ),
        (
            vec![say("quote\n"), file("it's a.md")],
            "SENT quote\\n\\n'it'\\''s a.md'",
        ),
    ];
    for (n, (given, expected)) in cases.into_iter().enumerate() {
        queue(&state, segments(given), SendMode::Now).await;
        until("it is sent", || sent(&agent).len() == n + 1).await;
        assert_eq!(sent(&agent)[n], expected);
    }
}

/// A message marked as a command is sent as `send_command` sends one; one that also carries
/// images or files is refused as having no text of its own to send.
#[tokio::test]
async fn a_command_message_is_sent_as_a_command_and_takes_no_files() {
    let (state, agent, _dir) = running("composer-command", SessionStatus::Idle);
    let refused = create(
        &state,
        "s",
        Content {
            segments: vec![say("/status\n"), file("a.md")],
            command: true,
        },
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::FIELD_REQUIRED);
    assert_eq!(param_of(&refused, "field"), "segments");

    let refused = create(&state, "s", command("status"), None)
        .await
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST);
    assert!(texts(&state).is_empty());

    let id = queue(&state, command("/status"), SendMode::Manual).await;
    assert!(message(&state, &id).command);
    send(&state, "s", &id).await.unwrap();
    // Answered once delivery has written or queued it: another drain may be writing it still.
    until("the command is sent", || {
        agent.logged() == ["PASTE /status", "SENT /status"]
    })
    .await;
}

/// The files of a message that was sent are kept until the session is deleted, since the agent
/// reads one by its path whenever it gets to it.
#[tokio::test]
async fn the_images_of_a_sent_message_are_kept_until_the_session_is_deleted() {
    let (state, agent, _dir) = running("composer-kept-files", SessionStatus::Idle);
    let image = crate::session::pasted_image::save_bytes(&state, "s", b"\x89PNG\r\n\x1a\nimage")
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let id = queue(
        &state,
        segments([pictures(vec![image]), vec![say("look")]].concat()),
        SendMode::Manual,
    )
    .await;
    let kept = images_of(&message(&state, &id))[0].clone();
    send(&state, "s", &id).await.unwrap();
    until("it is sent and leaves the queue", || {
        sent(&agent).len() == 1 && texts(&state).is_empty()
    })
    .await;
    assert!(std::path::Path::new(&kept).is_file());

    state.store.delete_session("s").unwrap();
    state.forget_cascaded_sessions(&["s"]);
    assert!(!std::path::Path::new(&kept).exists());
    assert!(!state.composer_dir("s").exists());
}

/// Withdrawing removes the files the message holds in the composer directory and nothing else:
/// a path it names outside it (a file given as context) is the user's own.
#[tokio::test]
async fn withdrawing_removes_only_files_in_the_composer_directory() {
    let (state, dir) = bare("composer-withdraw-files", SessionStatus::Interrupted);
    let context = dir.join("context.txt");
    std::fs::write(&context, "mine").unwrap();
    let id = queue(
        &state,
        segments(vec![say("see\n"), file(&context.to_string_lossy())]),
        SendMode::Manual,
    )
    .await;
    withdraw(&state, "s", &id).unwrap();
    assert_eq!(std::fs::read_to_string(&context).unwrap(), "mine");

    // Not even by a path that starts in the directory and climbs out of it.
    let sneaky = format!("{}/../../context.txt", state.composer_dir("s").display());
    std::fs::create_dir_all(state.composer_dir("s")).unwrap();
    let id = queue(
        &state,
        segments(vec![say("sneaky\n"), file(&sneaky)]),
        SendMode::Manual,
    )
    .await;
    withdraw(&state, "s", &id).unwrap();
    assert!(context.exists());
}

/// A message being handed over (begun, no ticket yet) cannot be withdrawn: the hand-over would
/// still write it. One a send now waits to hand over once its resumed session can take it can.
#[tokio::test]
async fn a_message_being_handed_over_cannot_be_withdrawn_but_one_waiting_on_a_resume_can() {
    let (state, _dir) = bare("composer-withdraw-in-flight", SessionStatus::Interrupted);
    let flying = queue(&state, text("in flight"), SendMode::WhenIdle).await;
    let resuming = queue(&state, text("after resume"), SendMode::Manual).await;
    state
        .composer_begin_send("s", &flying, How::Idle, false)
        .unwrap();
    state
        .composer_begin_send("s", &resuming, How::Now, true)
        .unwrap();
    let refused = withdraw(&state, "s", &flying).unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_SENDING);
    withdraw(&state, "s", &resuming).unwrap();
    assert_eq!(texts(&state), ["in flight"]);
    // The ticket delivery gives it later finds it no longer handed over.
    assert!(!state.composer_note_ticket(&resuming, 41));
}

/// A hand-over whose message was withdrawn before delivery queued it takes it back out of
/// delivery, so nothing is written.
#[tokio::test]
async fn a_hand_over_of_a_withdrawn_message_takes_it_back_out_of_delivery() {
    let (state, agent, _dir) = running("composer-note-withdrawn", SessionStatus::Idle);
    let _hold = state.hold_outbox("s");
    let refused = delivery::write_queued_off_runtime(
        &state,
        "s",
        "gone".to_string(),
        None,
        "withdrawn-meanwhile".to_string(),
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_NOT_FOUND);
    assert_eq!(state.outbox.len("s"), 0);
    assert!(sent(&agent).is_empty());
}

/// What delivery reports of a ticket before the composer queue is given it is applied once it
/// is, rather than lost.
#[tokio::test]
async fn an_outcome_reported_before_the_ticket_is_noted_is_applied_when_it_is() {
    let (state, _dir) = bare("composer-early-outcome", SessionStatus::Interrupted);
    let id = queue(&state, text("early"), SendMode::WhenIdle).await;
    state
        .composer_begin_send("s", &id, How::Idle, false)
        .unwrap();
    state.composer_outcome("s", 5, Outcome::Written);
    assert_eq!(texts(&state), ["early"], "nothing placed yet");
    assert!(!state.composer_note_ticket(&id, 5), "placed as it is noted");
    assert!(texts(&state).is_empty());
}

/// A send now whose resume was made, on a session that ends again before it takes the message,
/// comes back refused (`session_not_running`) with its mode kept, whether the session had ended
/// by the time the resume returned or ends later.
#[tokio::test]
async fn a_send_now_whose_resumed_session_ends_comes_back_refused() {
    let (state, _dir) = bare("composer-resume-ended-at-once", SessionStatus::Interrupted);
    let id = queue(&state, text("lost resume"), SendMode::WhenIdle).await;
    send_with(&state, "s", &id, |_, _| async { Ok(()) })
        .await
        .unwrap();
    let back = message(&state, &id);
    assert_eq!(back.state, QueuedMessageState::Waiting);
    assert_eq!(back.mode, QueuedMode::WhenIdle);
    let failure = back.failure.expect("a failure");
    assert_eq!(failure.kind, QueuedMessageFailureKind::Refused);
    assert_eq!(failure.code, "session_not_running");

    let (state, _dir) = bare("composer-resume-ended-later", SessionStatus::Interrupted);
    let id = queue(&state, text("later"), SendMode::Manual).await;
    send_with(&state, "s", &id, |state, _| async move {
        set_status(&state, SessionStatus::Starting);
        Ok(())
    })
    .await
    .unwrap();
    assert_eq!(message(&state, &id).state, QueuedMessageState::Sending);
    state.interrupt_session_record("s").unwrap();
    let back = message(&state, &id);
    assert_eq!(back.state, QueuedMessageState::Waiting);
    assert_eq!(back.failure.unwrap().code, "session_not_running");
}

/// Send now on a session that reads as running but has no process registered (still starting)
/// does not resume it: delivery answers, and the message keeps its mode.
#[tokio::test]
async fn send_now_on_a_session_starting_hands_over_without_resuming() {
    let (state, _dir) = bare("composer-send-starting", SessionStatus::Working);
    let id = queue(&state, text("early bird"), SendMode::WhenIdle).await;
    let refused = send_with(&state, "s", &id, |_, _| async {
        panic!("a session that is not interrupted is not resumed")
    })
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::SESSION_NOT_RUNNING);
    let back = message(&state, &id);
    assert_eq!(back.mode, QueuedMode::WhenIdle);
    assert_eq!(
        back.failure.unwrap().kind,
        QueuedMessageFailureKind::Refused
    );
}

/// A slash command the daemon sent at an idle lets the next `when_idle` message go only once the
/// session still reads idle a settle period after it was written (a command may start a turn
/// whose report comes a moment late, or none at all), or once a turn has shown.
#[tokio::test]
async fn a_command_sent_at_an_idle_lets_the_next_message_go() {
    let (state, _dir) = bare("composer-command-idle", SessionStatus::Interrupted);
    let command = QueuedMessage {
        command: true,
        ..message(
            &state,
            &queue(&state, text("/status"), SendMode::WhenIdle).await,
        )
    };
    // Marked as a command directly: the test provider has no session to check it against.
    state
        .composer_update("s", &command.id, |message| {
            message.command = true;
            Ok(())
        })
        .unwrap();
    queue(&state, text("then this"), SendMode::WhenIdle).await;
    let taken = state.composer_take_idle("s").expect("the command goes");
    assert_eq!(taken.id, command.id);
    tokio::time::pause();
    state.composer_note_ticket(&taken.id, 11);
    state.composer_outcome("s", 11, Outcome::Written);
    assert!(
        state.composer_take_idle("s").is_none(),
        "not at once: a turn the command starts may not have shown yet"
    );
    assert!(!state.composer_could_dispatch("s", true));
    tokio::time::advance(COMMAND_SETTLE).await;
    assert!(state.composer_could_dispatch("s", true));
    assert!(
        !state.composer_could_dispatch("s", false),
        "only while idle"
    );
    let next = state
        .composer_take_idle("s")
        .expect("the next goes once settled");
    assert_eq!(text_of(&next), "then this");
}

/// A slash command sent now holds a waiting `when_idle` message back as one sent at an idle does:
/// the drain that writes it finds the session still idle before any turn it starts has shown.
#[tokio::test]
async fn a_command_sent_now_holds_back_the_next_idle_message() {
    let (state, _dir) = bare("composer-command-now", SessionStatus::Interrupted);
    let id = queue(&state, text("/review"), SendMode::Manual).await;
    state
        .composer_update("s", &id, |message| {
            message.command = true;
            Ok(())
        })
        .unwrap();
    state
        .composer_begin_send("s", &id, How::Now, false)
        .unwrap();
    queue(&state, text("do X"), SendMode::WhenIdle).await;
    tokio::time::pause();
    state.composer_note_ticket(&id, 14);
    state.composer_outcome("s", 14, Outcome::Written);
    assert!(
        state.composer_take_idle("s").is_none(),
        "not into the turn the command may have started"
    );
    assert!(!state.composer_could_dispatch("s", true));
    tokio::time::advance(COMMAND_SETTLE).await;
    assert_eq!(text_of(&state.composer_take_idle("s").unwrap()), "do X");
}

/// A turn showing after a command ends its idle as it ends any other: the next idle may have the
/// next message without waiting out the settle period.
#[tokio::test]
async fn a_turn_after_a_command_lets_the_next_message_go_at_the_next_idle() {
    let (state, _dir) = bare("composer-command-turn", SessionStatus::Interrupted);
    let id = queue(&state, text("/review"), SendMode::WhenIdle).await;
    state
        .composer_update("s", &id, |message| {
            message.command = true;
            Ok(())
        })
        .unwrap();
    queue(&state, text("do X"), SendMode::WhenIdle).await;
    let taken = state.composer_take_idle("s").unwrap();
    state.composer_note_ticket(&taken.id, 12);
    state.composer_outcome("s", 12, Outcome::Written);
    assert!(state.composer_take_idle("s").is_none());
    state.composer_idle_over("s");
    assert_eq!(text_of(&state.composer_take_idle("s").unwrap()), "do X");
}

/// A retry drains a session for the composer queue only where a message could go now: not while
/// it works, not once its idle had its message, and while a send now waits on a resume.
#[tokio::test]
async fn the_composer_queue_asks_a_retry_to_drain_only_where_a_message_could_go() {
    let (state, _dir) = bare("composer-could-dispatch", SessionStatus::Interrupted);
    assert!(!state.composer_could_dispatch("s", true), "nothing queued");
    queue(&state, text("idle one"), SendMode::WhenIdle).await;
    let manual = queue(&state, text("manual"), SendMode::Manual).await;
    assert!(state.composer_could_dispatch("s", true));
    assert!(!state.composer_could_dispatch("s", false), "working");
    let taken = state.composer_take_idle("s").unwrap();
    assert!(
        !state.composer_could_dispatch("s", true),
        "being handed over"
    );
    state.composer_note_ticket(&taken.id, 13);
    state.composer_outcome("s", 13, Outcome::Written);
    queue(&state, text("next"), SendMode::WhenIdle).await;
    assert!(
        !state.composer_could_dispatch("s", true),
        "the idle had its message"
    );
    state
        .composer_begin_send("s", &manual, How::Now, true)
        .unwrap();
    assert!(
        state.composer_could_dispatch("s", false),
        "a send now waits on a resume"
    );
}

/// The files a message's own create moved in are known as its own across a restart, so
/// withdrawing it then still removes them.
#[tokio::test]
async fn a_messages_own_files_are_removed_on_withdrawal_after_a_restart() {
    let (state, _agent, mut dir) = running("composer-owned-restart", SessionStatus::Working);
    let saved = crate::session::pasted_image::save_bytes(&state, "s", b"\x89PNG\r\n\x1a\nown")
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let id = queue(
        &state,
        segments([pictures(vec![saved]), vec![say("mine")]].concat()),
        SendMode::Manual,
    )
    .await;
    let moved = images_of(&message(&state, &id))[0].clone();
    assert!(
        std::path::Path::new(&moved).is_file(),
        "in place as the queue shows it"
    );
    let again = app_state_again(&mut dir);
    withdraw(&again, "s", &id).unwrap();
    assert!(!std::path::Path::new(&moved).exists());
}

/// A create the queue refuses (full) moves its files back where they were.
#[tokio::test]
async fn a_create_the_queue_refuses_moves_its_files_back() {
    let (state, _agent, _dir) = running("composer-full-moves-back", SessionStatus::Working);
    for n in 0..crate::state::composer::MAX_QUEUED {
        queue(&state, text(&n.to_string()), SendMode::Manual).await;
    }
    let saved = crate::session::pasted_image::save_bytes(&state, "s", b"\x89PNG\r\n\x1a\nback")
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let refused = create(
        &state,
        "s",
        segments([pictures(vec![saved.clone()]), vec![say("one too many")]].concat()),
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::LIMIT_EXCEEDED);
    assert!(std::path::Path::new(&saved).is_file(), "moved back");
    let pasted = state.composer_dir("s").join("pasted");
    assert!(
        !pasted.exists() || std::fs::read_dir(&pasted).unwrap().next().is_none(),
        "nothing left in the composer directory"
    );
}

fn edit_from(original: &QueuedMessage, segments: Vec<MessageSegment>) -> Change {
    Change {
        base: Some(crate::protocol::QueuedMessageBase {
            segments: original.segments.clone(),
            command: original.command,
        }),
        segments: Some(segments),
        command: Some(false),
    }
}

fn pasted(state: &AppState, bytes: &[u8]) -> String {
    crate::session::pasted_image::save_bytes(state, "s", bytes)
        .unwrap()
        .to_string_lossy()
        .into_owned()
}

/// A second window may still name an image removed by the first. It needs the conflict even
/// then, and must be able to submit its own new image again after reading the winning edit.
#[tokio::test]
async fn a_stale_edit_conflicts_before_checking_dropped_files_and_can_retry() {
    let (state, _agent, _dir) = running("composer-stale", SessionStatus::Working);
    let old = pasted(&state, b"\x89PNG\r\n\x1a\nold");
    let id = queue(&state, segments(pictures(vec![old])), SendMode::Manual).await;
    let original = message(&state, &id);
    let removed = images_of(&original).remove(0);
    let first = pasted(&state, b"\x89PNG\r\n\x1a\nfirst");
    let second = pasted(&state, b"\x89PNG\r\n\x1a\nsecond");

    let mut winning = pictures(vec![first.clone()]);
    winning.push(say("first"));
    let saved = super::update(&state, "s", &id, edit_from(&original, winning))
        .await
        .unwrap()
        .expect("the saved content becomes the next base");
    let winner = message(&state, &id);
    assert_ne!(images_of(&winner)[0], first);
    assert_eq!(saved.segments, winner.segments);
    assert!(!saved.command);
    assert_eq!(text_of(&winner), "first");
    assert!(!std::path::Path::new(&removed).exists());
    let mut stale = pictures(vec![removed, second.clone()]);
    stale.push(say("second"));
    let refused = super::update(&state, "s", &id, edit_from(&original, stale))
        .await
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::WRITE_CONFLICT);
    assert_eq!(param_of(&refused, "fields"), "segments");
    assert_eq!(message(&state, &id), winner);
    assert_eq!(
        std::fs::read(&images_of(&winner)[0]).unwrap(),
        b"\x89PNG\r\n\x1a\nfirst"
    );

    let mut retry = pictures(vec![second]);
    retry.push(say("second"));
    super::update(&state, "s", &id, edit_from(&winner, retry))
        .await
        .unwrap();
    let after = message(&state, &id);
    assert_eq!(text_of(&after), "second");
    assert_eq!(
        std::fs::read(&images_of(&after)[0]).unwrap(),
        b"\x89PNG\r\n\x1a\nsecond"
    );
}

/// A mode change leaves the editor's base current. A client without a base can still edit it.
#[tokio::test]
async fn editing_preserves_a_new_mode_with_or_without_a_base() {
    let (state, _dir) = bare("composer-mode-edit", SessionStatus::Interrupted);
    let id = queue(&state, text("original"), SendMode::WhenIdle).await;
    let edit = edit_from(&message(&state, &id), vec![say("edited")]);
    set_message_mode(&state, "s", &id, QueuedMode::Manual, None).unwrap();
    super::update(&state, "s", &id, edit).await.unwrap();
    assert_eq!(texts(&state), ["edited"]);
    assert_eq!(message(&state, &id).mode, QueuedMode::Manual);
    update(&state, "s", &id, Some(vec![say("legacy")]), None)
        .await
        .unwrap();
    assert_eq!(texts(&state), ["legacy"]);
    assert_eq!(message(&state, &id).mode, QueuedMode::Manual);
}

#[tokio::test]
async fn only_the_current_saved_content_can_restore_when_idle() {
    let (state, _agent, _dir) = running("composer-restore", SessionStatus::Working);
    let id = queue(&state, text("original"), SendMode::Manual).await;
    let mut edit = edit_from(&message(&state, &id), vec![say("  /review this\u{7} ")]);
    edit.command = Some(true);
    let saved = super::update(&state, "s", &id, edit)
        .await
        .unwrap()
        .unwrap();
    assert!(saved.command);
    assert_eq!(saved.segments, [say("/review this")]);
    assert_eq!(saved.segments, message(&state, &id).segments);

    let other = edit_from(&message(&state, &id), saved.segments.clone());
    let current = super::update(&state, "s", &id, other)
        .await
        .unwrap()
        .unwrap();
    assert!(!current.command);
    let refused =
        set_message_mode(&state, "s", &id, QueuedMode::WhenIdle, Some(&saved)).unwrap_err();
    assert_eq!(code_of(&refused), error_code::WRITE_CONFLICT);
    assert_eq!(param_of(&refused, "fields"), "command");
    assert_eq!(message(&state, &id).mode, QueuedMode::Manual);
    set_message_mode(&state, "s", &id, QueuedMode::WhenIdle, Some(&current)).unwrap();
    assert_eq!(message(&state, &id).mode, QueuedMode::WhenIdle);
}

fn edit_runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .max_blocking_threads(1)
        .build()
        .unwrap()
}

/// Hold the only file worker until the edit has read its base and the competing change has
/// taken effect. The first poll cannot finish preparing files, even on a fast machine.
async fn save_during_change<T>(
    save: impl Future<Output = Result<T>>,
    change: impl FnOnce(),
) -> Result<T> {
    let (release, wait) = tokio::sync::oneshot::channel::<()>();
    let worker = tokio::task::spawn_blocking(move || wait.blocking_recv());
    let mut save = std::pin::pin!(save);
    std::future::poll_fn(|cx| {
        assert!(save.as_mut().poll(cx).is_pending());
        std::task::Poll::Ready(())
    })
    .await;
    change();
    release.send(()).unwrap();
    worker.await.unwrap().unwrap();
    save.await
}

#[test]
fn an_edit_rechecks_the_command_flag_after_file_work_and_restores_its_image() {
    edit_runtime().block_on(async {
        let (state, _agent, _dir) = running("composer-edit-race", SessionStatus::Working);
        let id = queue(&state, text("/status"), SendMode::Manual).await;
        let image = pasted(&state, b"\x89PNG\r\n\x1a\nrace");
        let edit = edit_from(&message(&state, &id), pictures(vec![image.clone()]));
        let refused = save_during_change(super::update(&state, "s", &id, edit), || {
            state
                .composer_update("s", &id, |message| {
                    message.command = true;
                    Ok(())
                })
                .unwrap();
        })
        .await
        .unwrap_err();
        assert_eq!(code_of(&refused), error_code::WRITE_CONFLICT);
        assert_eq!(param_of(&refused, "fields"), "command");
        let winner = message(&state, &id);
        assert!(winner.command);
        assert_eq!(winner.segments, [say("/status")]);
        assert_eq!(std::fs::read(image).unwrap(), b"\x89PNG\r\n\x1a\nrace");
    });
}

#[test]
fn a_missing_image_during_save_reports_a_conflict_only_for_a_stale_base() {
    edit_runtime().block_on(async {
        let (state, _agent, _dir) = running("composer-image-race", SessionStatus::Working);
        for (with_base, changed) in [(true, true), (false, true), (true, false)] {
            let image = pasted(&state, b"\x89PNG\r\n\x1a\nold");
            let id = queue(&state, segments(pictures(vec![image])), SendMode::Manual).await;
            let original = message(&state, &id);
            let mut segments = original.segments.clone();
            segments.push(say("my edit"));
            let mut edit = edit_from(&original, segments);
            if !with_base {
                edit.base = None;
            }
            let removed = images_of(&original);
            let refused = save_during_change(super::update(&state, "s", &id, edit), || {
                if changed {
                    let dropped = state
                        .composer_update_files("s", &id, Vec::new(), |message| {
                            message.segments = vec![say("other edit")];
                            Ok(())
                        })
                        .unwrap();
                    assert_eq!(dropped, removed);
                    state.composer_remove_files("s", &dropped);
                } else {
                    std::fs::remove_file(&removed[0]).unwrap();
                }
                assert!(!std::path::Path::new(&removed[0]).exists());
            })
            .await
            .unwrap_err();
            if with_base && changed {
                assert_eq!(code_of(&refused), error_code::WRITE_CONFLICT);
                assert_eq!(param_of(&refused, "fields"), "segments");
            } else {
                assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST);
                assert_eq!(param_of(&refused, "field"), "segments");
            }
            let after = message(&state, &id);
            if changed {
                assert_eq!(after.segments, [say("other edit")]);
            } else {
                assert_eq!(after, original);
            }
        }
    });
}

/// An edit writes only the fields it gives: one giving only segments keeps the message's command
/// flag.
#[tokio::test]
async fn an_edit_writes_only_the_fields_it_gives() {
    let (state, _dir) = bare("composer-edit-given", SessionStatus::Interrupted);
    let id = queue(&state, text("first text"), SendMode::Manual).await;
    let given = vec![say("first text\n"), file("a.md")];
    update(&state, "s", &id, Some(given.clone()), None)
        .await
        .unwrap();
    let edited = message(&state, &id);
    assert_eq!(edited.segments, given);
    assert!(!edited.command);
}

/// An edit that makes a message a command without giving its text writes the text as a command
/// is sent: trimmed, its control characters taken out.
#[tokio::test]
async fn an_edit_making_a_message_a_command_writes_its_text_normalised() {
    let (state, _agent, _dir) = running("composer-edit-command", SessionStatus::Idle);
    let id = queue(&state, text("  /review this\u{7} "), SendMode::Manual).await;
    update(&state, "s", &id, None, Some(true)).await.unwrap();
    let edited = message(&state, &id);
    assert!(edited.command);
    assert_eq!(text_of(&edited), "/review this");
}

/// A message told as not carried out comes back with the very text of the notice the user is
/// told with.
#[tokio::test]
async fn a_message_not_carried_out_carries_the_notices_own_text() {
    let (state, _dir) = bare("composer-notice-text", SessionStatus::Interrupted);
    let id = queue(&state, text("lost"), SendMode::WhenIdle).await;
    state
        .composer_begin_send("s", &id, How::Idle, false)
        .unwrap();
    state.composer_note_ticket(&id, 31);
    state.composer_outcome("s", 31, Outcome::Written);
    state.tell_senders_of(
        "s",
        AgentId::TEST,
        SenderNote::NotTaken,
        &[(Some("launch:31".to_string()), "lost".to_string())],
    );
    let failure = message(&state, &id).failure.unwrap();
    assert_eq!(
        failure.message,
        crate::messaging::untaken_messages::not_taken_notice(AgentId::TEST, "lost").message
    );
}

/// Holds lifted with nothing in delivery's queue still have the composer queue looked at.
#[tokio::test]
async fn a_pending_flush_with_an_empty_outbox_still_dispatches_the_composer_queue() {
    let (state, agent, _dir) = running("composer-pending-flush", SessionStatus::Working);
    queue(&state, text("waited"), SendMode::WhenIdle).await;
    set_status(&state, SessionStatus::Idle);
    let flushing = state.clone();
    tokio::task::spawn_blocking(move || flushing.flush_pending_outbox("s"))
        .await
        .unwrap();
    until("it is sent", || sent(&agent) == ["SENT waited"]).await;
}

/// A refused create or update moves no file: every image is checked first, and files are moved
/// only once the queue has taken the change.
#[tokio::test]
async fn a_refused_create_or_update_moves_no_file() {
    let (state, _agent, _dir) = running("composer-refused-moves", SessionStatus::Working);
    let save = |n: u8| {
        crate::session::pasted_image::save_bytes(
            &state,
            "s",
            &[b"\x89PNG\r\n\x1a\n".as_slice(), &[n]].concat(),
        )
        .unwrap()
        .to_string_lossy()
        .into_owned()
    };
    let valid = save(1);
    let refused = create(
        &state,
        "s",
        segments(
            [
                pictures(vec![valid.clone(), "/etc/passwd".to_string()]),
                vec![say("mixed")],
            ]
            .concat(),
        ),
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST);
    assert!(
        std::path::Path::new(&valid).is_file(),
        "the valid one stays"
    );

    let id = queue(&state, text("held"), SendMode::Manual).await;
    state.composer_begin_send("s", &id, How::Now, true).unwrap();
    let refused = update(&state, "s", &id, Some(pictures(vec![valid.clone()])), None)
        .await
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_SENDING);
    assert!(std::path::Path::new(&valid).is_file());
    assert!(
        !state.composer_dir("s").join("pasted").exists()
            || std::fs::read_dir(state.composer_dir("s").join("pasted"))
                .unwrap()
                .next()
                .is_none(),
        "no claim is left behind"
    );
}

/// Withdrawing or editing removes only the files the message's own create or update moved in,
/// and none of a message delivery wrote and reported not carried out.
#[tokio::test]
async fn only_a_messages_own_files_are_removed_and_none_of_one_written() {
    let (state, _agent, _dir) = running("composer-own-files", SessionStatus::Working);
    let saved = crate::session::pasted_image::save_bytes(&state, "s", b"\x89PNG\r\n\x1a\nown")
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let first = queue(
        &state,
        segments([pictures(vec![saved]), vec![say("first")]].concat()),
        SendMode::Manual,
    )
    .await;
    let moved = images_of(&message(&state, &first))[0].clone();
    // A second message naming the same file, as a client copying the path would.
    let second = queue(
        &state,
        segments([pictures(vec![moved.clone()]), vec![say("second")]].concat()),
        SendMode::Manual,
    )
    .await;
    withdraw(&state, "s", &second).unwrap();
    assert!(
        std::path::Path::new(&moved).is_file(),
        "not the second's own"
    );

    // Written and reported not carried out: the agent may still read it.
    state
        .composer_begin_send("s", &first, How::Now, false)
        .unwrap();
    state.composer_note_ticket(&first, 21);
    state.composer_not_carried_out(
        "s",
        21,
        crate::state::composer::failure_of_notice("message_not_taken", Default::default(), "x"),
    );
    withdraw(&state, "s", &first).unwrap();
    assert!(std::path::Path::new(&moved).is_file(), "kept for the agent");
}

/// A session `id` of the test provider, `kind` and in project `p1` or none, replacing any record
/// of that id.
fn put_session(
    state: &Arc<AppState>,
    dir: &ScratchDir,
    id: &str,
    kind: crate::protocol::SessionKind,
    project: bool,
) {
    let console = crate::test_support::console(dir);
    if state.store.get_console(&console.id).unwrap().is_none() {
        state.store.insert_console(&console).unwrap();
    }
    let _ = state.store.delete_session(id);
    let mut record = crate::state::test_support::session_record(id, SessionStatus::Interrupted);
    record.agent = AgentId::TEST;
    record.kind = kind;
    record.project_id = project.then(|| "p1".to_string());
    state.store.insert_session(&record).unwrap();
}

/// [`bare`] with `s` and another project session `t` both in project `p1`.
fn two_in_a_project(label: &str) -> (Arc<AppState>, ScratchDir) {
    let (state, dir) = bare(label, SessionStatus::Interrupted);
    crate::test_support::insert_project(&state, &dir);
    put_session(
        &state,
        &dir,
        "s",
        crate::protocol::SessionKind::Project,
        true,
    );
    put_session(
        &state,
        &dir,
        "t",
        crate::protocol::SessionKind::Project,
        true,
    );
    (state, dir)
}

fn queued_in(state: &Arc<AppState>, session: &str) -> Vec<QueuedMessage> {
    state.queued_messages(session).unwrap()
}

/// A transferred message leaves its queue and ends the target's as a new message in the mode it
/// had, waiting with no failure, each queue broadcast; a console session is no target.
#[tokio::test]
async fn a_message_is_transferred_to_the_end_of_another_sessions_queue() {
    let (state, dir) = two_in_a_project("composer-transfer");
    put_session(
        &state,
        &dir,
        "c",
        crate::protocol::SessionKind::Console,
        false,
    );
    let mut events = state.subscribe();
    let kept = queue(&state, text("stays"), SendMode::Manual).await;
    let idle = queue(&state, text("goes"), SendMode::WhenIdle).await;
    let manual = queue(&state, text("goes too"), SendMode::Manual).await;
    create(&state, "t", text("first there"), Some(SendMode::Manual))
        .await
        .unwrap();
    let _ = last_messages(&mut events);

    let new = transfer(&state, "s", &idle, "t").await.unwrap();
    assert_ne!(new, idle);
    assert_eq!(texts(&state), ["stays", "goes too"]);
    let target = queued_in(&state, "t");
    assert_eq!(target.len(), 2);
    assert_eq!(target[1].id, new);
    assert_eq!(text_of(&target[1]), "goes");
    assert_eq!(target[1].mode, QueuedMode::WhenIdle);
    assert_eq!(target[1].state, QueuedMessageState::Waiting);
    assert!(target[1].failure.is_none());
    let mut sessions = Vec::new();
    while let Ok(event) = events.try_recv() {
        if let Event::SessionMessageQueue { session, .. } = event {
            sessions.push(session);
        }
    }
    assert!(sessions.contains(&"s".to_string()) && sessions.contains(&"t".to_string()));

    // Another level is no target: a project session's message goes to no console session.
    let refused = transfer(&state, "s", &manual, "c").await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST);
    assert_eq!(param_of(&refused, "field"), "to");
    assert!(queued_in(&state, "c").is_empty());
    assert_eq!(texts(&state), ["stays", "goes too"]);
    assert_eq!(text_of(&message(&state, &kept)), "stays");
}

/// An image the message holds in the source's composer directory is copied into the target's and
/// owned there, the source's removed; one the source wrote already (back as not delivered) is
/// left to its agent; a path outside the directory is kept as it is and never owned.
#[tokio::test]
async fn a_transferred_messages_files_are_moved_or_copied_by_the_rules() {
    let (state, dir) = two_in_a_project("composer-transfer-files");
    let saved = |bytes: &[u8]| {
        crate::session::pasted_image::save_bytes(&state, "s", bytes)
            .unwrap()
            .to_string_lossy()
            .into_owned()
    };
    let context = dir.join("context.txt");
    std::fs::write(&context, "mine").unwrap();
    let context = context.to_string_lossy().into_owned();
    let image = saved(b"\x89PNG\r\n\x1a\nfirst");
    // As if its own create had moved the image in: the message owns it.
    let owning = |id: &str, image: &str, files: Vec<String>| {
        let message = QueuedMessage {
            id: id.to_string(),
            segments: [
                pictures(vec![image.to_string()]),
                vec![say("see")],
                files
                    .iter()
                    .flat_map(|path| [say("\n"), file(path)])
                    .collect(),
            ]
            .concat(),
            command: false,
            mode: QueuedMode::Manual,
            state: QueuedMessageState::Waiting,
            failure: None,
            created_at: 0,
        };
        state
            .composer_add("s", message, vec![image.to_string()])
            .unwrap();
    };
    let id = "owner".to_string();
    owning(&id, &image, vec![context.clone()]);
    let new = transfer(&state, "s", &id, "t").await.unwrap();
    let moved = queued_in(&state, "t")[0].clone();
    assert_eq!(moved.id, new);
    assert!(images_of(&moved)[0].starts_with(&*state.composer_dir("t").to_string_lossy()));
    assert_eq!(
        std::fs::read(&images_of(&moved)[0]).unwrap(),
        b"\x89PNG\r\n\x1a\nfirst"
    );
    assert!(
        !std::path::Path::new(&image).exists(),
        "removed from the source"
    );
    assert_eq!(moved.segments.last(), Some(&file(&context)));
    // The target owns its copy, not the file named by its own path.
    withdraw(&state, "t", &new).unwrap();
    assert!(!std::path::Path::new(&images_of(&moved)[0]).exists());
    assert!(std::path::Path::new(&context).exists());

    let image = saved(b"\x89PNG\r\n\x1a\nsecond");
    let id = "written".to_string();
    owning(&id, &image, Vec::new());
    let kept = image.clone();
    state
        .composer_begin_send("s", &id, How::Now, false)
        .unwrap();
    state.composer_note_ticket(&id, 31);
    state.composer_not_carried_out(
        "s",
        31,
        crate::state::composer::failure_of_notice("message_not_taken", Default::default(), "x"),
    );
    let back = queued_in(&state, "s")[0].id.clone();
    let new = transfer(&state, "s", &back, "t").await.unwrap();
    let copy = images_of(&queued_in(&state, "t")[0])[0].clone();
    assert!(queued_in(&state, "s").is_empty());
    assert!(
        queued_in(&state, "t")[0].failure.is_none(),
        "the failure is cleared"
    );
    assert_ne!(copy, kept);
    assert!(
        std::path::Path::new(&kept).is_file(),
        "the source's agent may read it"
    );
    assert!(std::path::Path::new(&copy).is_file());
    withdraw(&state, "t", &new).unwrap();
    assert!(!std::path::Path::new(&copy).exists());
    assert!(std::path::Path::new(&kept).is_file());
}

/// A transfer to the session itself, to a session out of its project, to an archived or unknown
/// one, of a message that is not there or is being sent, or to a full queue is refused with
/// nothing changed and nothing left copied.
#[tokio::test]
async fn a_refused_transfer_changes_nothing() {
    let (state, dir) = two_in_a_project("composer-transfer-refused");
    put_session(
        &state,
        &dir,
        "other",
        crate::protocol::SessionKind::Project,
        false,
    );
    put_session(
        &state,
        &dir,
        "gone",
        crate::protocol::SessionKind::Project,
        true,
    );
    let mut record = state.session_record("gone").unwrap();
    record.status = SessionStatus::Archived;
    state.save_session(&record).unwrap();
    let image = crate::session::pasted_image::save_bytes(&state, "s", b"\x89PNG\r\n\x1a\nimage")
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let id = queue(
        &state,
        segments([pictures(vec![image.clone()]), vec![say("stay")]].concat()),
        SendMode::Manual,
    )
    .await;
    let before = queued_in(&state, "s");
    let unchanged = |state: &Arc<AppState>| {
        assert_eq!(queued_in(state, "s"), before);
        assert!(queued_in(state, "t").is_empty());
        assert!(std::path::Path::new(&image).is_file());
        let target = state.composer_dir("t").join("pasted");
        assert!(!target.exists() || std::fs::read_dir(target).unwrap().next().is_none());
    };

    for to in ["s", "other"] {
        let refused = transfer(&state, "s", &id, to).await.unwrap_err();
        assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST, "{to}");
        assert_eq!(param_of(&refused, "field"), "to");
    }
    let refused = transfer(&state, "s", &id, "gone").await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::SESSION_ARCHIVED);
    let refused = transfer(&state, "s", &id, "nobody").await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::UNKNOWN_SESSION);
    let refused = transfer(&state, "s", "missing", "t").await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_NOT_FOUND);
    let refused = transfer(&state, "nobody", &id, "t").await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::UNKNOWN_SESSION);
    {
        let _plain = crate::providers::test_provider::without_message_images();
        let refused = transfer(&state, "s", &id, "t").await.unwrap_err();
        assert_eq!(code_of(&refused), error_code::PROVIDER_UNSUPPORTED);
    }
    unchanged(&state);

    state
        .composer_begin_send("s", &id, How::Idle, false)
        .unwrap();
    let refused = transfer(&state, "s", &id, "t").await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_SENDING);
    state.composer_back("s", &id, None, None);
    unchanged(&state);

    for n in 0..crate::state::composer::MAX_QUEUED {
        create(&state, "t", text(&n.to_string()), Some(SendMode::Manual))
            .await
            .unwrap();
    }
    let refused = transfer(&state, "s", &id, "t").await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::LIMIT_EXCEEDED);
    assert_eq!(param_of(&refused, "limit"), "queued_messages");
    assert_eq!(queued_in(&state, "s"), before);
    assert_eq!(queued_in(&state, "t").len(), 100);
    assert!(std::path::Path::new(&image).is_file());

    // A message of a console session goes to no project session.
    put_session(
        &state,
        &dir,
        "s",
        crate::protocol::SessionKind::Console,
        false,
    );
    let refused = transfer(&state, "s", &id, "other").await.unwrap_err();
    assert_eq!(param_of(&refused, "field"), "to");
}

/// A console session `id` of the console `console-2`, which is stored first.
fn put_session_of_another_console(state: &Arc<AppState>, id: &str) {
    let mut record = crate::state::test_support::session_record(id, SessionStatus::Interrupted);
    record.agent = AgentId::TEST;
    record.kind = crate::protocol::SessionKind::Console;
    record.console_id = "console-2".to_string();
    state.store.insert_session(&record).unwrap();
}

/// A message of an archived session is refused as that, as one for an archived target is.
#[tokio::test]
async fn a_message_of_an_archived_session_is_not_transferred() {
    let (state, _dir) = two_in_a_project("composer-transfer-archived-source");
    let id = queue(&state, text("stay"), SendMode::Manual).await;
    set_status(&state, SessionStatus::Archived);
    let refused = transfer(&state, "s", &id, "t").await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::SESSION_ARCHIVED);
    assert!(queued_in(&state, "t").is_empty());
}

/// A console session's message goes to another console session of its console, to none of
/// another console.
#[tokio::test]
async fn a_console_sessions_message_goes_only_to_console_sessions_of_its_console() {
    let (state, dir) = bare("composer-transfer-console", SessionStatus::Interrupted);
    put_session(
        &state,
        &dir,
        "s",
        crate::protocol::SessionKind::Console,
        false,
    );
    put_session(
        &state,
        &dir,
        "hub",
        crate::protocol::SessionKind::Console,
        false,
    );
    let mut elsewhere = crate::test_support::console(&dir);
    elsewhere.id = "console-2".to_string();
    state.store.insert_console(&elsewhere).unwrap();
    put_session_of_another_console(&state, "far");
    let id = queue(&state, text("hello"), SendMode::Manual).await;

    let refused = transfer(&state, "s", &id, "far").await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST);
    assert_eq!(param_of(&refused, "field"), "to");
    assert!(refused
        .to_string()
        .contains("only to another session of its own level"));
    assert_eq!(texts(&state), ["hello"]);
    assert!(queued_in(&state, "far").is_empty());

    let new = transfer(&state, "s", &id, "hub").await.unwrap();
    assert!(texts(&state).is_empty());
    assert_eq!(queued_in(&state, "hub")[0].id, new);
}

/// A project session of the same project id in another console is out of scope: the console
/// is checked, not only the project.
#[tokio::test]
async fn a_project_sessions_message_goes_to_no_session_of_another_console() {
    let (state, dir) = two_in_a_project("composer-transfer-project-console");
    let mut elsewhere = crate::test_support::console(&dir);
    elsewhere.id = "console-2".to_string();
    state.store.insert_console(&elsewhere).unwrap();
    put_session_of_another_console(&state, "far");
    let mut far = state.session_record("far").unwrap();
    far.kind = crate::protocol::SessionKind::Project;
    far.project_id = Some("p1".to_string());
    state.save_session(&far).unwrap();
    let id = queue(&state, text("stay"), SendMode::Manual).await;
    let refused = transfer(&state, "s", &id, "far").await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST);
    assert_eq!(param_of(&refused, "field"), "to");
    assert!(refused
        .to_string()
        .contains("only to another session of its own level"));
    assert_eq!(texts(&state), ["stay"]);
}

/// The cases in `apps/daemon/testdata/transfer_scope_cases.json` pin the scope rule and the UI's
/// `transferableBetween` to the same table.
#[test]
fn the_transfer_scope_follows_the_shared_cases() {
    #[derive(serde::Deserialize)]
    struct Where {
        kind: String,
        console_id: String,
        project_id: Option<String>,
    }
    #[derive(serde::Deserialize)]
    struct Case {
        name: String,
        from: Where,
        to: Where,
        allowed: bool,
    }
    #[derive(serde::Deserialize)]
    struct Cases {
        cases: Vec<Case>,
    }
    let cases: Cases =
        serde_json::from_str(include_str!("../../../testdata/transfer_scope_cases.json")).unwrap();
    assert!(!cases.cases.is_empty());
    fn place(at: &Where) -> Place<'_> {
        Place {
            kind: match at.kind.as_str() {
                "console" => Some(crate::protocol::SessionKind::Console),
                "project" => Some(crate::protocol::SessionKind::Project),
                "unknown" => None,
                other => panic!("unknown kind word {other}"),
            },
            console: &at.console_id,
            project: at.project_id.as_deref(),
        }
    }
    for case in &cases.cases {
        assert_eq!(
            in_transfer_scope(&place(&case.from), &place(&case.to)),
            case.allowed,
            "{}",
            case.name
        );
    }
}

/// A command message stays a command in the target's queue, with its text.
#[tokio::test]
async fn a_command_message_is_transferred_as_a_command() {
    let (state, _dir) = two_in_a_project("composer-transfer-command");
    let id = queue(&state, command("/status"), SendMode::Manual).await;
    transfer(&state, "s", &id, "t").await.unwrap();
    let moved = &queued_in(&state, "t")[0];
    assert!(moved.command);
    assert_eq!(text_of(moved), "/status");
}

/// A refusal by the target's queue being full, after the files were copied, leaves nothing copied
/// in the target's composer directory.
#[tokio::test]
async fn a_transfer_to_a_full_queue_leaves_no_copy_behind() {
    let (state, _dir) = two_in_a_project("composer-transfer-full");
    let image = crate::session::pasted_image::save_bytes(&state, "s", b"\x89PNG\r\n\x1a\nimage")
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let id = queue(
        &state,
        segments([pictures(vec![image]), vec![say("stay")]].concat()),
        SendMode::Manual,
    )
    .await;
    for n in 0..crate::state::composer::MAX_QUEUED {
        create(&state, "t", text(&n.to_string()), Some(SendMode::Manual))
            .await
            .unwrap();
    }
    let kept = images_of(&queued_in(&state, "s")[0])[0].clone();
    let refused = transfer(&state, "s", &id, "t").await.unwrap_err();
    assert_eq!(code_of(&refused), error_code::LIMIT_EXCEEDED);
    let copies = state.composer_dir("t").join("pasted");
    assert!(!copies.exists() || std::fs::read_dir(copies).unwrap().next().is_none());
    assert!(std::path::Path::new(&kept).is_file());
}

/// Both queues, and the target message's ownership of its copies, survive a restart: withdrawing
/// the transferred message afterwards still removes its copy.
#[tokio::test]
async fn a_transfer_survives_a_restart() {
    let (state, mut dir) = two_in_a_project("composer-transfer-restart");
    let image = crate::session::pasted_image::save_bytes(&state, "s", b"\x89PNG\r\n\x1a\nimage")
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let id = queue(
        &state,
        segments([pictures(vec![image]), vec![say("moves")]].concat()),
        SendMode::Manual,
    )
    .await;
    queue(&state, text("stays"), SendMode::Manual).await;
    let new = transfer(&state, "s", &id, "t").await.unwrap();
    let copy = images_of(&queued_in(&state, "t")[0])[0].clone();

    let again = app_state_again(&mut dir);
    assert_eq!(texts(&again), ["stays"]);
    assert_eq!(queued_in(&again, "t")[0].id, new);
    withdraw(&again, "t", &new).unwrap();
    assert!(!std::path::Path::new(&copy).exists());
}

/// A message held by delivery, unwritten, is taken out of delivery by a transfer as a withdrawal
/// takes it, the messages of other senders around it staying queued; the target gets it waiting.
#[tokio::test]
async fn a_message_held_by_delivery_is_transferred_and_taken_out_of_delivery() {
    let (state, _agent, dir) = running("composer-transfer-held", SessionStatus::Idle);
    crate::test_support::insert_project(&state, &dir);
    put_session(
        &state,
        &dir,
        "s",
        crate::protocol::SessionKind::Project,
        true,
    );
    set_status(&state, SessionStatus::Idle);
    put_session(
        &state,
        &dir,
        "t",
        crate::protocol::SessionKind::Project,
        true,
    );
    let hold = state.hold_outbox("s");
    state.queue_message("s", "before");
    let id = queue(&state, text("held"), SendMode::Manual).await;
    send(&state, "s", &id).await.unwrap();
    state.queue_message("s", "after");
    assert_eq!(state.outbox.len("s"), 3);

    let new = transfer(&state, "s", &id, "t").await.unwrap();
    assert!(texts(&state).is_empty());
    assert_eq!(state.outbox.len("s"), 2);
    let moved = &queued_in(&state, "t")[0];
    assert_eq!(moved.id, new);
    assert_eq!(moved.state, QueuedMessageState::Waiting);
    // What delivery still holds, read while it is held: the other senders' messages in their
    // order, the transferred one gone from between them. Not written by a drain, whose timing
    // this test has no business with.
    assert_eq!(state.take_queued("s"), ["before", "after"]);
    drop(hold);
}

/// A file's path is quoted as the UI's `pastedPath` quotes a dropped one: an empty path, or one
/// with no whitespace, bare.
#[test]
fn paths_are_quoted_as_the_ui_pastes_them() {
    for (path, expected) in [
        ("", ""),
        ("a.rs", "a.rs"),
        ("a b.rs", "'a b.rs'"),
        ("it's x", "'it'\\''s x'"),
        ("tab\there", "'tab\there'"),
        ("it's", "it's"),
    ] {
        assert_eq!(crate::protocol::quoted_path(path), expected, "{path:?}");
    }
}

/// "see <a b.md> now", the mention adding its quoted path, with `image` after it.
fn placed_segments(image: &str) -> Vec<MessageSegment> {
    vec![
        MessageSegment::Text {
            text: "see ".to_string(),
        },
        MessageSegment::Mention {
            mention: crate::protocol::MentionKind::File,
            label: "a b.md".to_string(),
            content: "'docs/a b.md'".to_string(),
        },
        MessageSegment::Text {
            text: " now ".to_string(),
        },
        MessageSegment::Image {
            path: image.to_string(),
        },
        MessageSegment::Text {
            text: " and ".to_string(),
        },
        MessageSegment::File {
            path: "notes.md".to_string(),
        },
    ]
}

/// A message keeps its segments in their order, empty texts dropped and neighbouring texts
/// joined, its image moved into the composer directory where it stood.
#[tokio::test]
async fn a_message_keeps_its_segments_in_order() {
    let (state, _dir) = bare("composer-segments", SessionStatus::Interrupted);
    let image = crate::session::pasted_image::save_bytes(&state, "s", b"\x89PNG\r\n\x1a\nimage")
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let mut given = placed_segments(&image);
    given.insert(
        3,
        MessageSegment::Text {
            text: String::new(),
        },
    );
    given.insert(
        1,
        MessageSegment::Text {
            text: "really ".to_string(),
        },
    );
    let id = queue(&state, segments(given), SendMode::Manual).await;
    let kept = message(&state, &id);
    let moved = images_of(&kept)[0].clone();
    assert!(moved.starts_with(&*state.composer_dir("s").to_string_lossy()));
    let mut expected = placed_segments(&moved);
    expected[0] = MessageSegment::Text {
        text: "see really ".to_string(),
    };
    assert_eq!(kept.segments, expected);
    assert_eq!(text_of(&kept), "see really 'docs/a b.md' now  and notes.md");
}

/// A command keeps one text, its command's, and is refused an image or a file.
#[tokio::test]
async fn a_command_keeps_one_text_and_takes_no_image_or_file() {
    let (state, _dir) = bare("composer-segments-command", SessionStatus::Interrupted);
    let id = queue(
        &state,
        Content {
            segments: vec![
                MessageSegment::Text {
                    text: "  /status".to_string(),
                },
                MessageSegment::Text {
                    text: " ".to_string(),
                },
            ],
            command: true,
        },
        SendMode::Manual,
    )
    .await;
    assert_eq!(
        message(&state, &id).segments,
        crate::protocol::text_segments("/status")
    );
    let refused = create(
        &state,
        "s",
        Content {
            segments: placed_segments("/a.png")[3..].to_vec(),
            command: true,
        },
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::FIELD_REQUIRED);
}

/// An edit given segments replaces the message's whole.
#[tokio::test]
async fn an_edit_replaces_the_segments() {
    let (state, _dir) = bare("composer-segments-edit", SessionStatus::Interrupted);
    let id = queue(&state, text("plain"), SendMode::Manual).await;
    let mut placed = placed_segments("");
    placed.retain(|segment| !matches!(segment, MessageSegment::Image { .. }));
    let placed = crate::protocol::normalised_segments(placed);
    super::update(
        &state,
        "s",
        &id,
        Change {
            base: None,
            segments: Some(placed.clone()),
            command: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(message(&state, &id).segments, placed);
}

/// A message with an image placed in its text is handed to delivery in its order; the stand-in
/// agent's provider keeps no image in place, so the terminal takes the image first, then the text.
#[tokio::test]
async fn a_message_with_an_image_in_its_text_is_delivered_by_its_provider() {
    let (state, agent, _dir) = running("composer-segments-send", SessionStatus::Idle);
    let image = crate::session::pasted_image::save_bytes(&state, "s", b"\x89PNG\r\n\x1a\nimage")
        .unwrap()
        .to_string_lossy()
        .into_owned();
    queue(&state, segments(placed_segments(&image)), SendMode::Now).await;
    until("it is sent", || !sent(&agent).is_empty()).await;
    let logged = agent.logged();
    assert!(
        logged[0].starts_with("PASTE ") && logged[0].ends_with(".png"),
        "{logged:?}"
    );
    assert_eq!(logged[1], "PASTE see 'docs/a b.md' now  and notes.md");
    assert!(sent(&agent)[0].ends_with("]see 'docs/a b.md' now  and notes.md"));
}

/// A transferred message keeps its segments in their order, its image copied where it stood.
#[tokio::test]
async fn a_transferred_message_keeps_its_segments() {
    let (state, _dir) = two_in_a_project("composer-transfer-segments");
    let image = crate::session::pasted_image::save_bytes(&state, "s", b"\x89PNG\r\n\x1a\nimage")
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let id = queue(&state, segments(placed_segments(&image)), SendMode::Manual).await;
    let new = transfer(&state, "s", &id, "t").await.unwrap();
    let target = queued_in(&state, "t");
    assert_eq!(target[0].id, new);
    let copy = images_of(&target[0])[0].clone();
    assert!(std::path::Path::new(&copy).is_file());
    assert_eq!(target[0].segments, placed_segments(&copy));
}

/// A pasted image opens in the file viewer: the chip hands the viewer the image's path as a path
/// link, and `read_path_link` reads it where it was saved (a running session's scratch directory,
/// an interrupted one's composer directory) and sends it as an image.
#[tokio::test]
async fn a_pasted_image_is_read_through_a_path_link_as_an_image() {
    let png = b"\x89PNG\r\n\x1a\nimage";
    let (running_state, _agent, _running_dir) =
        running("composer-image-link-running", SessionStatus::Working);
    let (resting_state, _resting_dir) =
        bare("composer-image-link-resting", SessionStatus::Interrupted);
    for state in [&running_state, &resting_state] {
        let saved = crate::session::pasted_image::save_bytes(state, "s", png).unwrap();
        let path = saved.to_string_lossy().into_owned();
        let read = crate::path_links::read(
            state,
            None,
            &path,
            1 << 20,
            &std::sync::atomic::AtomicBool::new(false),
        )
        .unwrap();
        assert_eq!(read.bytes, png, "{path}");
        let file = crate::browse::content::file_content(read.bytes);
        assert_eq!(file.media_type, Some("image/png"), "{path}");
        assert!(file.data.is_some(), "{path}");
    }
}
