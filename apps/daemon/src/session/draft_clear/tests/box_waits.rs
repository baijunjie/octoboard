//! What clients are told of the messages that wait on the input box: each stays on the session's
//! list, on its composer row or as a held message, from the moment it is sent until it is written.

use super::send_now::{hide_box, told, written, TOLD};
use super::*;
use crate::protocol::{
    text_segments, BoxWait, BoxWaitReason, HeldMessage, HeldSource, QueuedMessage,
    QueuedMessageState, RequestBody, SendMode, SessionStatus,
};

impl Fixture {
    /// Has a write count as sent without the agent's report of the prompt, which no agent runs
    /// here to give: unreported, it would put the message's row back as not sent.
    fn take_writes_as_sent(&self) {
        *self.state.send_wait.lock().unwrap() = None;
    }
}

/// `create_queued_message`; its id.
async fn create(
    state: &Arc<crate::state::AppState>,
    session: &str,
    text: &str,
    mode: SendMode,
) -> anyhow::Result<String> {
    let body = RequestBody::CreateQueuedMessage {
        session: session.to_string(),
        segments: text_segments(text),
        command: false,
        mode: Some(mode),
    };
    match crate::coordinator::handle(state, None, body).await? {
        Some(Event::QueuedMessageCreated { message, .. }) => Ok(message),
        other => panic!("{other:?}"),
    }
}

/// `send_queued_message`.
async fn send_now(
    state: &Arc<crate::state::AppState>,
    session: &str,
    message: &str,
) -> anyhow::Result<()> {
    let body = RequestBody::SendQueuedMessage {
        session: session.to_string(),
        message: message.to_string(),
    };
    crate::coordinator::handle(state, None, body)
        .await
        .map(drop)
}

/// The session's held messages, as a client that connects now is sent them.
fn held(fixture: &Fixture) -> Vec<HeldMessage> {
    let mut all = fixture.state.held_messages();
    assert!(all.len() <= 1);
    all.pop().map_or_else(Vec::new, |held| held.messages)
}

/// The session's composer queue, as a client that connects now is sent it.
fn rows(fixture: &Fixture) -> Vec<QueuedMessage> {
    let mut all = fixture.state.message_queues();
    all.pop().map_or_else(Vec::new, |queue| queue.messages)
}

/// Has a drain refused on the box, as long ago as a wait lasts before it is told, and again.
fn wait_until_told(fixture: &Fixture) {
    let live = fixture.live();
    flush_until(fixture, || live.waits_on_input().since.is_some());
    live.age_box_wait(TOLD);
    flush_until(fixture, || fixture.state.told_waiting("s").is_some());
}

/// Flushes the session's queue, again while `done` does not hold: a flush that meets the drain
/// started as a message was queued leaves the queue to that one.
fn flush_until(fixture: &Fixture, done: impl Fn() -> bool) {
    let deadline = Instant::now() + PATIENCE;
    loop {
        fixture.state.flush_outbox("s", SessionStatus::Idle);
        if done() {
            return;
        }
        assert!(Instant::now() < deadline, "no wait on the box");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn draft(fixture: &Fixture) {
    fixture.type_draft(AgentId::CLAUDE, &["my draft"]);
}

fn empty(fixture: &Fixture) {
    let live = fixture.live();
    live.write_terminal_input(b"\x15").unwrap();
    live.on_output(&draw(AgentId::CLAUDE, &[]));
    live.settle_input();
}

async fn until(what: &str, done: impl Fn() -> bool) {
    for _ in 0..500 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("never: {what}");
}

/// Whether `text` has arrived in the session's input. Unlike [`written`] it writes nothing itself,
/// so it may be asked while a message is being written, which a marker would land in.
fn arrived(fixture: &Fixture, text: &str) -> bool {
    String::from_utf8_lossy(&std::fs::read(&fixture.keys).unwrap_or_default()).contains(text)
}

/// The rows the events tell of, one list for each, from the first that has any.
fn row_lists(events: &mut tokio::sync::broadcast::Receiver<Event>) -> Vec<Vec<QueuedMessage>> {
    std::iter::from_fn(|| events.try_recv().ok())
        .filter_map(|event| match event {
            Event::SessionMessageQueue { messages, .. } => Some(messages),
            _ => None,
        })
        .collect()
}

/// Sends `text` from the composer in `mode` while a draft is in the box, and follows it to its
/// write: its row is there in every state between, says what it waits on and until when, and
/// goes only once the message is written.
async fn stays_listed(name: &str, mode: SendMode) {
    let fixture = Fixture::new(name, AgentId::CLAUDE);
    fixture.take_writes_as_sent();
    draft(&fixture);
    let mut events = fixture.state.subscribe();
    let id = create(&fixture.state, "s", "hello", mode).await.unwrap();
    until("handed over", || fixture.state.queued_count("s") == 1).await;
    until("the first drain over", || {
        !fixture.state.outbox.is_draining("s")
    })
    .await;
    assert_eq!(rows(&fixture)[0].wait, None, "a short wait is not told");
    wait_until_told(&fixture);
    let row = rows(&fixture).remove(0);
    assert_eq!((&row.id, row.state), (&id, QueuedMessageState::Sending));
    let wait = row.wait.expect("the wait is told");
    assert_eq!((wait.reason, wait.place), (BoxWaitReason::Text, 0));
    let within = wait.within_ms.expect("a bound");
    assert!((1..=33_000).contains(&within), "{within}");
    assert!(held(&fixture).is_empty(), "told on its row alone");

    empty(&fixture);
    fixture.state.flush_outbox("s", SessionStatus::Idle);
    assert_eq!(written(&fixture, "hello"), 1);
    assert!(rows(&fixture).is_empty());

    let lists = row_lists(&mut events);
    let gone = lists.iter().position(Vec::is_empty).expect("it left");
    assert_eq!(gone, lists.len() - 1, "listed until it was written");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_sent_at_once_is_listed_until_it_is_written() {
    stays_listed("box-wait-now", SendMode::Now).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_sent_at_an_idle_is_listed_until_it_is_written() {
    stays_listed("box-wait-idle", SendMode::WhenIdle).await;
}

/// Send now on a row behind another ends the waits of both and of no later one. The first goes in
/// before it; where that is withdrawn instead, the box still hidden, the row itself goes in with
/// no wait of its own, and the one after it waits on.
#[tokio::test(flavor = "multi_thread")]
async fn send_now_on_a_row_behind_another_ends_both_waits() {
    for withdrawn in [false, true] {
        let fixture = Fixture::new(&format!("box-wait-row-{withdrawn}"), AgentId::CLAUDE);
        fixture.take_writes_as_sent();
        let state = &fixture.state;
        hide_box(&fixture.live(), AgentId::CLAUDE);
        let mut ids = Vec::new();
        for text in ["first", "second", "third"] {
            let before = ids.len();
            ids.push(create(state, "s", text, SendMode::Now).await.unwrap());
            until("handed over", || state.queued_count("s") == before + 1).await;
        }
        until("no drain", || !state.outbox.is_draining("s")).await;
        // Past the grace, which hides the box from the write.
        state.outbox.age_grace("s", Duration::from_secs(4));
        wait_until_told(&fixture);
        let waits = || -> Vec<_> {
            rows(&fixture)
                .into_iter()
                .map(|row| row.wait.map(|wait| (wait.reason, wait.place)))
                .collect()
        };
        assert_eq!(
            waits(),
            [
                Some((BoxWaitReason::Unreadable, 0)),
                Some((BoxWaitReason::Behind, 1)),
                Some((BoxWaitReason::Behind, 2))
            ]
        );

        // A pause of the queue holds the write, and the rows say already that they are on their way.
        let pause = state.pause_outbox("s");
        send_now(state, "s", &ids[1]).await.unwrap();
        assert_eq!(
            waits(),
            [
                Some((BoxWaitReason::Sending, 0)),
                Some((BoxWaitReason::Sending, 1)),
                Some((BoxWaitReason::Behind, 2))
            ]
        );
        if withdrawn {
            let body = RequestBody::WithdrawQueuedMessage {
                session: "s".to_string(),
                message: ids[0].clone(),
            };
            crate::coordinator::handle(state, None, body).await.unwrap();
        }
        drop(pause);
        let sent = if withdrawn { "second" } else { "first" };
        let flushing = state.clone();
        tokio::task::spawn_blocking(move || flushing.flush_outbox("s", SessionStatus::Idle));
        until("written", || arrived(&fixture, sent)).await;
        let other = if withdrawn { "first" } else { "second" };
        assert!(!arrived(&fixture, other), "{sent} goes in before it");
        assert!(!arrived(&fixture, "third"));
        if !withdrawn {
            // The agent takes the first and draws its box empty again. A write that reads the box
            // as it is being drawn is refused, to be tried again by a later flush.
            until("the second written", || {
                fixture.live().on_output(&draw(AgentId::CLAUDE, &[]));
                fixture.live().settle_input();
                state.spawn_flush_outbox("s", SessionStatus::Idle);
                arrived(&fixture, "second")
            })
            .await;
        }
    }
}

/// A message on no queue that the user sent is listed as the user's, with its whole text, even
/// where it begins as another session's message does.
#[tokio::test(flavor = "multi_thread")]
async fn a_message_of_the_user_that_begins_like_a_report_is_listed_as_the_users() {
    let fixture = Fixture::new("box-wait-user-header", AgentId::CLAUDE);
    fixture.take_writes_as_sent();
    draft(&fixture);
    let state = &fixture.state;
    let text = format!(
        "{}the project session `w` (\"Worker\"):\n\n> done",
        crate::messaging::texts::REPORT_OPENING
    );
    assert!(crate::messaging::texts::header_sender(&text).is_some());
    let sending = tokio::spawn({
        let (state, text) = (state.clone(), text.clone());
        async move {
            crate::messaging::delivery::write_users_message_off_runtime(&state, "s", text).await
        }
    });
    until("queued", || state.queued_count("s") == 1).await;
    until("no drain", || !state.outbox.is_draining("s")).await;
    wait_until_told(&fixture);

    let list = held(&fixture);
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].source, HeldSource::User);
    assert_eq!(list[0].text, text);
    sending.await.unwrap().unwrap();
}

/// The messages on no queue are listed with who wrote them, in the order they are written in
/// among the queue's own, each with its whole text; one written leaves the list, and all of them go once
/// something else holds the queue.
#[tokio::test(flavor = "multi_thread")]
async fn messages_on_no_queue_are_listed_in_their_order_with_their_sender() {
    let fixture = Fixture::new("box-wait-held", AgentId::CLAUDE);
    fixture.take_writes_as_sent();
    draft(&fixture);
    let state = &fixture.state;
    let body = format!("{}\n\n  - then this", "do ".repeat(300));
    let instruction = format!(
        "Instruction from your parent session, x. It directs your work: carry it out.\n\n{body}"
    );
    let ticket = state.queue_message("s", &instruction).unwrap();
    state.outbox.note_sender(ticket, "boss");
    create(state, "s", "mine", SendMode::Now).await.unwrap();
    until("handed over", || state.queued_count("s") == 2).await;
    state
        .queue_message("s", "Message from Octoboard: a child is idle")
        .unwrap();
    state.queue_message("s", "typed elsewhere").unwrap();
    until("no drain", || !state.outbox.is_draining("s")).await;
    wait_until_told(&fixture);

    let list = held(&fixture);
    let sources: Vec<_> = list.iter().map(|held| held.source.clone()).collect();
    assert_eq!(
        sources,
        [
            HeldSource::Session {
                session: "boss".to_string()
            },
            HeldSource::Octoboard,
            HeldSource::User
        ]
    );
    let places: Vec<_> = list.iter().map(|held| held.wait.place).collect();
    assert_eq!(places, [0, 2, 3]);
    assert_eq!(rows(&fixture)[0].wait.as_ref().unwrap().place, 1);
    assert_eq!(list[0].text, body, "whole, without the header");
    assert_eq!(list[0].wait.reason, BoxWaitReason::Text);
    assert!(list[1..].iter().all(|held| matches!(
        held.wait,
        BoxWait {
            reason: BoxWaitReason::Behind,
            within_ms: None,
            ..
        }
    )));

    state.box_wait_written("s", ticket);
    let list = held(&fixture);
    assert_eq!(list.len(), 3, "it stays until its outcome is known");
    assert_eq!(
        (list[0].wait.reason, list[0].wait.place),
        (BoxWaitReason::Sending, 0)
    );
    assert_eq!(told(&fixture), None, "with nothing more to end");
    state.box_wait_over("s", ticket);
    assert_eq!(held(&fixture).len(), 2, "that one alone goes");
    assert_eq!(rows(&fixture)[0].wait.as_ref().unwrap().place, 0);
    state.flush_outbox("s", SessionStatus::WaitingUser);
    assert!(held(&fixture).is_empty(), "held for something else");
    assert_eq!(rows(&fixture)[0].wait, None);
    assert_eq!(rows(&fixture).len(), 1, "the row stays");
}

/// A held message is told whole, however long, and so not again while its wait stays as it is: not
/// at each try to write it.
#[tokio::test(flavor = "multi_thread")]
async fn a_long_held_message_is_told_once_while_its_wait_does_not_change() {
    let fixture = Fixture::new("box-wait-long", AgentId::CLAUDE);
    draft(&fixture);
    let text = "line\n".repeat(20_000) + "end";
    fixture.state.queue_message("s", &text).unwrap();
    until("no drain", || !fixture.state.outbox.is_draining("s")).await;
    let mut events = fixture.state.subscribe();
    wait_until_told(&fixture);
    for _ in 0..20 {
        fixture.state.flush_outbox("s", SessionStatus::Idle);
    }
    let told: Vec<_> = std::iter::from_fn(|| events.try_recv().ok())
        .filter_map(|event| match event {
            Event::SessionHeldMessages { messages, .. } => Some(messages),
            _ => None,
        })
        .collect();
    assert_eq!(told.len(), 1);
    assert_eq!(told[0][0].text, text);
}

/// A row whose message goes in keeps its place, as on its way in, until what became of it is
/// known, and never falls back among the messages that wait for something else.
#[tokio::test(flavor = "multi_thread")]
async fn a_row_being_written_keeps_its_place_until_its_outcome() {
    let fixture = Fixture::new("box-wait-place", AgentId::CLAUDE);
    draft(&fixture);
    let state = &fixture.state;
    let id = create(state, "s", "mine", SendMode::Now).await.unwrap();
    until("handed over", || state.queued_count("s") == 1).await;
    state.queue_message("s", "after it").unwrap();
    until("no drain", || !state.outbox.is_draining("s")).await;
    wait_until_told(&fixture);
    let mut events = state.subscribe();
    empty(&fixture);
    state.flush_outbox("s", SessionStatus::Idle);
    let lists = row_lists(&mut events);
    let waits: Vec<_> = lists
        .iter()
        .map(|rows| {
            let row = rows.iter().find(|row| row.id == id)?;
            (row.state == QueuedMessageState::Sending)
                .then(|| row.wait.as_ref().map(|wait| wait.reason))
        })
        .collect();
    let placed = waits
        .iter()
        .position(Option::is_none)
        .expect("its outcome is told");
    assert!(
        waits[..placed]
            .iter()
            .all(|wait| *wait == Some(Some(BoxWaitReason::Sending))),
        "{waits:?}"
    );
    assert!(placed > 0, "{waits:?}");
}

/// A flush that finds the queue paused for a moment, or its first message with another drain,
/// says nothing of the waits told: they stay, and Send now still ends the first.
#[tokio::test(flavor = "multi_thread")]
async fn a_told_wait_outlasts_a_short_pause_of_the_queue() {
    let fixture = Fixture::new("box-wait-pause", AgentId::CLAUDE);
    draft(&fixture);
    let state = &fixture.state;
    let ticket = state.queue_message("s", "peer").unwrap();
    wait_until_told(&fixture);
    let pause = state.pause_outbox("s");
    state.flush_outbox("s", SessionStatus::Idle);
    assert_eq!(held(&fixture).len(), 1);
    let id = format!("{}:{ticket}", fixture.live().launch_id);
    assert_eq!(told(&fixture), Some(id));
    drop(pause);
}

/// A wait shorter than a screen takes to be drawn is not told, so nothing flickers, and one
/// that is told ends with the session's process.
#[tokio::test(flavor = "multi_thread")]
async fn a_short_wait_is_not_told_and_a_told_one_ends_with_the_process() {
    let fixture = Fixture::new("box-wait-short", AgentId::CLAUDE);
    draft(&fixture);
    let mut events = fixture.state.subscribe();
    fixture.state.queue_message("s", "peer").unwrap();
    for _ in 0..3 {
        fixture.state.flush_outbox("s", SessionStatus::Idle);
    }
    assert!(held(&fixture).is_empty());
    assert!(std::iter::from_fn(|| events.try_recv().ok())
        .all(|event| !matches!(event, Event::SessionHeldMessages { .. })));
    wait_until_told(&fixture);
    assert_eq!(held(&fixture).len(), 1);
    fixture.state.after_live_removed("s", true);
    assert!(held(&fixture).is_empty());
}

#[test]
fn a_wait_travels_in_the_documented_shape() {
    let wait = |reason, within_ms| BoxWait {
        reason,
        place: 1,
        within_ms,
    };
    assert_eq!(
        serde_json::to_value(wait(BoxWaitReason::Text, Some(5))).unwrap(),
        serde_json::json!({"reason": "text", "place": 1, "within_ms": 5})
    );
    assert_eq!(
        serde_json::to_value(wait(BoxWaitReason::Behind, None)).unwrap(),
        serde_json::json!({"reason": "behind", "place": 1})
    );
}

/// Two of the app's messages and then one of the user's, `mine`, all told of as waiting on a box
/// that cannot be read, in the order they go in.
async fn app_and_user_messages_waiting(fixture: &Fixture) -> String {
    fixture.take_writes_as_sent();
    let state = &fixture.state;
    hide_box(&fixture.live(), AgentId::CLAUDE);
    state.queue_message("s", "one of ours").unwrap();
    state.queue_message("s", "two of ours").unwrap();
    let mine = create(state, "s", "mine", SendMode::Now).await.unwrap();
    until("handed over", || state.queued_count("s") == 3).await;
    until("no drain", || !state.outbox.is_draining("s")).await;
    state.outbox.age_grace("s", Duration::from_secs(4));
    wait_until_told(fixture);
    mine
}

/// The waits a client that connects now is told of, those of the held messages first.
fn waits(fixture: &Fixture) -> Vec<(BoxWaitReason, u32)> {
    let held = held(fixture).into_iter().map(|held| held.wait);
    let rows = rows(fixture).into_iter().filter_map(|row| row.wait);
    held.chain(rows)
        .map(|wait| (wait.reason, wait.place))
        .collect()
}

/// While the account's usage limit holds the queue, only what goes past it is told of as waiting
/// on the box, though it was queued last; the others are told of again once the limit is over.
#[tokio::test(flavor = "multi_thread")]
async fn a_usage_limit_leaves_only_what_goes_past_it_waiting_on_the_box() {
    let fixture = Fixture::new("box-wait-limit", AgentId::CLAUDE);
    app_and_user_messages_waiting(&fixture).await;
    let all = [
        (BoxWaitReason::Unreadable, 0),
        (BoxWaitReason::Behind, 1),
        (BoxWaitReason::Behind, 2),
    ];
    assert_eq!(waits(&fixture), all);

    let limit = &fixture.live().usage_limit;
    let judgement = limit.begin_judging(1);
    limit.judged(judgement, true);
    wait_until_told(&fixture);
    assert_eq!(waits(&fixture), [(BoxWaitReason::Unreadable, 0)]);
    assert!(rows(&fixture)[0].wait.is_some(), "the user's own alone");

    assert!(limit.release_armed_at(1));
    wait_until_told(&fixture);
    // The user's, whose turn came meanwhile, stays the next to go in.
    assert_eq!(waits(&fixture), [all[1], all[2], all[0]]);
}

/// Sending now under the usage limit writes what goes past it and ends no wait of what the limit
/// holds, though that was queued before it: it waits on the box as any once the limit is over.
#[tokio::test(flavor = "multi_thread")]
async fn sending_now_under_a_usage_limit_ends_no_wait_of_what_the_limit_holds() {
    let fixture = Fixture::new("box-wait-limit-sent", AgentId::CLAUDE);
    let mine = app_and_user_messages_waiting(&fixture).await;
    let (state, live) = (&fixture.state, fixture.live());
    let ours: Vec<_> = held(&fixture).into_iter().map(|held| held.id).collect();
    assert_eq!(ours.len(), 2);
    let judgement = live.usage_limit.begin_judging(1);
    live.usage_limit.judged(judgement, true);
    wait_until_told(&fixture);

    send_now(state, "s", &mine).await.unwrap();
    until("mine written", || arrived(&fixture, "mine")).await;
    until("no drain", || !state.outbox.is_draining("s")).await;
    assert_eq!(written(&fixture, "of ours"), 0);
    state.flush_outbox("s", SessionStatus::Idle);
    assert_eq!(
        waits(&fixture),
        [],
        "the limit holds the others, not the box"
    );
    assert!(live.waits_on_input().released.is_empty());
    assert!(ours.iter().all(|id| !live.box_wait_skipped(id)));
}

/// A message of another session whose sender is not on record is told of under the session its
/// header names, and under none where it names none, never as the app's own; either way without
/// the header and the marks its body is quoted with.
#[tokio::test(flavor = "multi_thread")]
async fn a_message_with_no_sender_on_record_is_not_taken_for_the_apps_own() {
    let fixture = Fixture::new("box-wait-sender", AgentId::CLAUDE);
    draft(&fixture);
    let state = &fixture.state;
    for named in ["the project session `child` (\"Fix\")", "somebody"] {
        state
            .queue_message(
                "s",
                &format!("Report from your child session, {named}\nStatus: done\n\n> All green"),
            )
            .unwrap();
    }
    wait_until_told(&fixture);
    let told: Vec<_> = held(&fixture)
        .into_iter()
        .map(|held| (held.source, held.text))
        .collect();
    let session = "child".to_string();
    let text = || "All green".to_string();
    assert_eq!(
        told,
        [
            (HeldSource::Session { session }, text()),
            (HeldSource::Unknown, text())
        ]
    );
}
