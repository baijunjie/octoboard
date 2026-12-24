//! `send_waiting_message`: the user ends the wait of the message that waits on the input box. The
//! message then goes in as it does once its time has run out, the draft handed back the same way;
//! no other hold gives way, and no other message goes with it.

use std::sync::atomic::Ordering;

use super::*;
use crate::protocol::SessionStatus;
use crate::session::swap::RecoveryPhase;
use crate::session::waiting_notices::Unsettled;

const LIST_OVER_THE_BOX: &[u8] = b"\x1b[2J\x1b[H  a list of earlier prompts";

const CODEX_DIALOG: &[u8] = b"\x1b[2J\x1b[HMeet Codex Next\r\n\xe2\x80\xba 1. Try new model\r\n  2. Use existing model\r\nenter/esc confirm\r\n";
const CLAUDE_DIALOG: &[u8] = b"\x1b[2J\x1b[H  Resume this conversation?\r\n  \xe2\x9d\xaf 1. Resume\r\n    2. Start a new conversation\r\n  Enter to confirm \xc2\xb7 Esc to resume\r\n";

/// Queues `text` and has a write of it, past its grace, refused on the box long enough ago for
/// clients to be told of it; the queue itself has not tried it, so its grace has not begun.
/// Its identity.
fn queue_waiting(fixture: &Fixture, text: &str) -> String {
    let live = fixture.live();
    let ticket = fixture.state.queue_message("s", text).unwrap();
    let id = format!("{}:{ticket}", live.launch_id);
    let framed = crate::session::term::frame_message(live.agent, text);
    live.forget_waits_on_input();
    let refusal = live
        .write_message_input_as(&id, &framed, text, true)
        .unwrap_err();
    assert_eq!(refusal.written, 0);
    live.age_box_wait(TOLD);
    live.settle_waits_on_input(&fixture.state);
    assert_eq!(told(fixture), Some(id.clone()));
    id
}

/// Hides the input box of a session with nothing typed but a history key, as a list does.
pub(super) fn hide_box(live: &LiveSession, agent: AgentId) {
    live.on_output(&draw(agent, &[]));
    live.settle_input();
    live.write_terminal_input(b"\x1b[A").unwrap();
    live.on_output(LIST_OVER_THE_BOX);
    live.settle_input();
}

/// Has the session's standing `draft_save_unconfirmed` stand, as after a stash key the agent did
/// not confirm.
fn leave_stash_unconfirmed(live: &LiveSession) {
    let at = live.prompts_sent();
    live.swap.lock().unwrap().stash_unsettled = Some((at, Unsettled::Save));
    live.settle_draft_notices();
}

/// Longer than a wait lasts before clients are told of it.
pub(super) const TOLD: Duration = Duration::from_secs(2);

/// The message clients are told waits on the box.
pub(super) fn told(fixture: &Fixture) -> Option<String> {
    fixture.state.told_waiting("s")
}

/// Writes the queue out, which the box refuses, twice, the first long enough ago for clients to
/// be told of the wait.
fn refuse_until_told(fixture: &Fixture) {
    fixture.state.flush_outbox("s", SessionStatus::Idle);
    assert_eq!(told(fixture), None, "not told of at once");
    fixture.live().age_box_wait(TOLD);
    fixture.state.flush_outbox("s", SessionStatus::Idle);
}

/// How many times `text` was written into the session.
pub(super) fn written(fixture: &Fixture, text: &str) -> usize {
    let keys = fixture.keys();
    keys.windows(text.len())
        .filter(|window| *window == text.as_bytes())
        .count()
}

/// The message goes in at once, though neither its grace nor its wait has run out, as the box
/// stands and told as such, and the notice goes. The next message is not written with it, and the
/// same request again neither writes the message twice nor reaches the next one.
#[tokio::test(flavor = "multi_thread")]
async fn the_message_that_waits_goes_in_at_once_alone_and_once() {
    let fixture = Fixture::new("send-now-once", AgentId::CLAUDE);
    let mut events = fixture.state.subscribe();
    hide_box(&fixture.live(), AgentId::CLAUDE);
    let id = queue_waiting(&fixture, "peer");
    fixture.state.queue_message("s", "later").unwrap();

    fixture.state.send_waiting_message("s", &id).unwrap();
    assert_eq!(written(&fixture, "peer"), 1);
    assert_eq!(sent_with_draft(&mut events).len(), 1);

    // A key that may bring text in hides the box from the next message too.
    hide_box(&fixture.live(), AgentId::CLAUDE);
    let before = written(&fixture, "later");
    for _ in 0..2 {
        fixture.state.send_waiting_message("s", &id).unwrap();
    }
    assert_eq!(written(&fixture, "peer"), 1, "never twice");
    assert_eq!(written(&fixture, "later"), before, "nor the next one");
}

/// Left alone, the message keeps waiting, and a request for a message that is not the one told of
/// changes nothing.
#[tokio::test(flavor = "multi_thread")]
async fn a_message_nobody_sends_now_keeps_waiting() {
    let fixture = Fixture::new("send-now-other", AgentId::CLAUDE);
    hide_box(&fixture.live(), AgentId::CLAUDE);
    let id = queue_waiting(&fixture, "peer");
    fixture.state.send_waiting_message("s", "launch:0").unwrap();
    fixture.state.flush_outbox("s", SessionStatus::Idle);
    assert_eq!(written(&fixture, "peer"), 0);
    assert!(!fixture.live().box_wait_skipped(&id));
    assert!(fixture.state.send_waiting_message("gone", &id).is_err());
}

/// Requests made at once, as from several windows, write the message once and the next one not
/// at all.
#[tokio::test(flavor = "multi_thread")]
async fn requests_made_at_once_write_the_message_once() {
    let fixture = Fixture::new("send-now-many", AgentId::CLAUDE);
    hide_box(&fixture.live(), AgentId::CLAUDE);
    let id = queue_waiting(&fixture, "peer");
    let start = std::sync::Barrier::new(4);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                start.wait();
                fixture.state.send_waiting_message("s", &id).unwrap();
            });
        }
    });
    assert_eq!(written(&fixture, "peer"), 1);
    assert_eq!(fixture.state.queued_count("s"), 0);
}

/// A message withdrawn as the user presses is not written, and what they ended is not the wait of
/// the message behind it.
#[tokio::test(flavor = "multi_thread")]
async fn a_message_withdrawn_meanwhile_is_not_written_nor_the_next_in_its_place() {
    let fixture = Fixture::new("send-now-withdrawn", AgentId::CLAUDE);
    hide_box(&fixture.live(), AgentId::CLAUDE);
    let ticket = fixture.state.queue_message("s", "peer").unwrap();
    let id = format!("{}:{ticket}", fixture.live().launch_id);
    let framed = crate::session::term::frame_message(AgentId::CLAUDE, "peer");
    fixture
        .live()
        .write_message_input_as(&id, &framed, "peer", true)
        .unwrap_err();
    fixture.live().age_box_wait(TOLD);
    fixture.live().settle_waits_on_input(&fixture.state);
    fixture.state.outbox.forget("s");
    fixture.state.queue_message("s", "later").unwrap();

    fixture.state.send_waiting_message("s", &id).unwrap();
    assert_eq!(written(&fixture, "peer"), 0);
    assert_eq!(written(&fixture, "later"), 0);
}

/// A draft that can be cleared is cleared before the message and handed back, never sent with it:
/// ending the wait takes the same way as its running out.
#[tokio::test(flavor = "multi_thread")]
async fn a_draft_is_still_cleared_first_and_handed_back() {
    let fixture = Fixture::new("send-now-clears", AgentId::CLAUDE);
    let live = fixture.live();
    fixture.type_draft(AgentId::CLAUDE, &["my draft"]);
    leave_stash_unconfirmed(&live);
    let ticket = fixture.state.queue_message("s", "peer").unwrap();
    let id = format!("{}:{ticket}", live.launch_id);
    // Within its grace, the message waits for the draft to go.
    refuse_until_told(&fixture);
    assert_eq!(told(&fixture), Some(id.clone()));
    assert_eq!(written(&fixture, "peer"), 0);

    let mut events = fixture.state.subscribe();
    let screen = answer_presses(live.clone(), vec![draw(AgentId::CLAUDE, &[])]);
    fixture.state.send_waiting_message("s", &id).unwrap();
    screen.join().unwrap();
    let keys = fixture.keys();
    let press = keys.iter().position(|&key| key == CTRL_U).expect("cleared");
    assert!(keys[press..].windows(4).any(|window| window == b"peer"));
    assert_eq!(
        discarded(&mut events),
        [("Claude Code".to_string(), "my draft".to_string())]
    );
}

/// What the box reads off a frame not yet drawn whole over a draft, and whether a key that may have
/// brought other text in was typed after it.
fn torn_readings() -> [(&'static str, Vec<u8>, bool); 4] {
    [
        ("shown", draw(AgentId::CLAUDE, &["my draft"]), false),
        ("empty", draw(AgentId::CLAUDE, &[]), false),
        ("unread", LIST_OVER_THE_BOX.to_vec(), false),
        ("maybe-hidden", LIST_OVER_THE_BOX.to_vec(), true),
    ]
}

/// Queues a message a draft in the box holds, and asks for it to be sent now while the box is read
/// off a frame not yet drawn whole, as one of [`torn_readings`]. Its identity.
fn send_now_over_a_torn_frame(fixture: &Fixture, screen: &[u8], unknown_key: bool) -> String {
    let live = fixture.live();
    fixture.type_draft(AgentId::CLAUDE, &["my draft"]);
    if unknown_key {
        live.write_terminal_input(b"\x1b[A").unwrap();
        live.on_output(&draw(AgentId::CLAUDE, &["my draft"]));
        live.settle_input();
    }
    leave_stash_unconfirmed(&live);
    let ticket = fixture.state.queue_message("s", "peer").unwrap();
    let id = format!("{}:{ticket}", live.launch_id);
    refuse_until_told(fixture);
    assert_eq!(told(fixture), Some(id.clone()));

    live.on_output(screen);
    without_waiting_for_a_whole_frame(|| {
        tear(&live);
        fixture.state.send_waiting_message("s", &id).unwrap();
    });
    assert!(!fixture.keys().contains(&CTRL_U), "no press");
    assert_eq!(written(fixture, "peer"), 0, "the frame may yet be whole");
    assert_eq!(told(fixture), Some(id.clone()));
    id
}

fn without_waiting_for_a_whole_frame(act: impl FnOnce()) {
    let wait = &crate::session::draft_hold::WHOLE_FRAME_WAIT_OVERRIDE;
    wait.with(|wait| wait.set(Some(Duration::ZERO)));
    act();
    wait.with(|wait| wait.set(None));
}

/// Moves the run of refusals for a frame not drawn whole that `live`'s ended wait keeps back, its
/// first refusal by `first` and its latest by `last`.
fn age_torn_run(live: &LiveSession, first: Duration, last: Duration) {
    let mut skipped = live.box_wait_skipped.lock().unwrap();
    let (since, latest) = skipped
        .as_mut()
        .and_then(|wait| wait.torn_run.as_mut())
        .expect("the short wait began");
    *since = since.checked_sub(first).expect("a clock that reaches back");
    *latest = latest.checked_sub(last).expect("a clock that reaches back");
}

/// Asked for while the frame is not yet drawn whole, the message waits for a whole one, and the
/// draft is then cleared and handed back rather than sent with it, also where the torn frame shows
/// no box at all.
#[tokio::test(flavor = "multi_thread")]
async fn a_draft_on_a_torn_frame_is_cleared_once_the_frame_is_whole() {
    for (name, screen, unknown_key) in torn_readings() {
        let fixture = Fixture::new(&format!("send-now-whole-{name}"), AgentId::CLAUDE);
        let live = fixture.live();
        send_now_over_a_torn_frame(&fixture, &screen, unknown_key);
        let mut events = fixture.state.subscribe();
        live.on_output(&draw(AgentId::CLAUDE, &["my draft"]));
        live.on_output(b"\x1b[?2026l");
        live.settle_input();
        let presses = answer_presses(live.clone(), vec![draw(AgentId::CLAUDE, &[])]);
        fixture.state.flush_outbox("s", SessionStatus::Idle);
        presses.join().unwrap();
        let keys = fixture.keys();
        let press = keys.iter().position(|&key| key == CTRL_U).expect("cleared");
        assert!(keys[press..].windows(4).any(|window| window == b"peer"));
        assert_eq!(written(&fixture, "peer"), 1, "{name}");
        let mut handed_back = Vec::new();
        while let Ok(event) = events.try_recv() {
            if let Event::SessionNotice { code, params, .. } = event {
                if let Some(detail) = params.get("detail") {
                    handed_back.push((code.as_str().to_string(), detail.clone()));
                }
            }
        }
        assert_eq!(
            handed_back,
            [("draft_discarded".to_string(), "my draft".to_string())],
            "{name}: cleared, not sent with the message"
        );
    }
}

/// A frame that never comes whole holds the message for the short wait alone, whatever it reads;
/// asking again meanwhile does not start that wait afresh.
#[tokio::test(flavor = "multi_thread")]
async fn a_frame_that_stays_torn_holds_the_message_for_the_short_wait_alone() {
    for (name, screen, unknown_key) in torn_readings() {
        let fixture = Fixture::new(&format!("send-now-torn-{name}"), AgentId::CLAUDE);
        let live = fixture.live();
        let id = send_now_over_a_torn_frame(&fixture, &screen, unknown_key);
        let mut events = fixture.state.subscribe();
        age_torn_run(
            &live,
            crate::session::draft_hold::TORN_FRAME_WAIT,
            Duration::ZERO,
        );
        without_waiting_for_a_whole_frame(|| {
            tear(&live);
            fixture.state.send_waiting_message("s", &id).unwrap();
        });
        assert_eq!(written(&fixture, "peer"), 1, "{name}");
        assert!(!fixture.keys().contains(&CTRL_U), "{name}");
        assert_eq!(sent_with_draft(&mut events).len(), 1, "{name}");
    }
}

/// The short wait is measured over retries that follow each other: after something else held the
/// message for a while, a frame not drawn whole starts it afresh.
#[tokio::test(flavor = "multi_thread")]
async fn the_short_wait_starts_afresh_after_another_hold() {
    use crate::session::draft_hold::{TORN_FRAME_WAIT, TORN_RUN_GAP};
    let fixture = Fixture::new("send-now-torn-gap", AgentId::CLAUDE);
    let live = fixture.live();
    let screen = draw(AgentId::CLAUDE, &["my draft"]);
    send_now_over_a_torn_frame(&fixture, &screen, false);
    let retry = || {
        without_waiting_for_a_whole_frame(|| {
            tear(&live);
            fixture.state.flush_outbox("s", SessionStatus::Idle);
        });
    };
    age_torn_run(&live, TORN_FRAME_WAIT + TORN_RUN_GAP, TORN_RUN_GAP);
    retry();
    assert_eq!(written(&fixture, "peer"), 0, "a wait of its own");
    age_torn_run(&live, TORN_FRAME_WAIT, Duration::ZERO);
    retry();
    assert_eq!(written(&fixture, "peer"), 1);
}

/// A request that comes once the message is written, before the agent reports it, is not one for
/// the message put back by a dialog that discarded it: that one waits on the box again.
#[tokio::test(flavor = "multi_thread")]
async fn a_request_made_after_the_write_is_not_for_the_message_a_dialog_gave_back() {
    let fixture = Fixture::new("send-now-discarded", AgentId::CLAUDE);
    let live = fixture.live();
    *fixture.state.send_wait.lock().unwrap() = Some(Duration::ZERO);
    hide_box(&live, AgentId::CLAUDE);
    let id = queue_waiting(&fixture, "peer");
    let asked = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (state, screen, again, done) = (
        fixture.state.clone(),
        live.clone(),
        id.clone(),
        asked.clone(),
    );
    crate::messaging::write_queue::on_next_send_wait(move || {
        state.send_waiting_message("s", &again).unwrap();
        assert!(!screen.box_wait_skipped(&again), "it waits no longer");
        // As one that read the wait just before the write ended it does.
        screen.skip_box_wait(&again);
        done.store(true, Ordering::Release);
        screen.on_output(CLAUDE_DIALOG);
    });
    fixture.state.send_waiting_message("s", &id).unwrap();
    assert!(asked.load(Ordering::Acquire), "asked during the write");
    assert_eq!(written(&fixture, "peer"), 1);
    assert_eq!(fixture.state.queued_count("s"), 1, "given back");
    assert!(!live.box_wait_skipped(&id));

    hide_box(&live, AgentId::CLAUDE);
    fixture.state.flush_outbox("s", SessionStatus::Idle);
    assert_eq!(written(&fixture, "peer"), 1, "it waits on the box again");
}

/// A draft no key can clear goes in with the message, handed back in `message_sent_with_draft`.
#[tokio::test(flavor = "multi_thread")]
async fn a_draft_that_cannot_be_cleared_goes_in_with_the_message_and_is_handed_back() {
    let fixture = Fixture::new("send-now-stuck", AgentId::CLAUDE);
    let live = fixture.live();
    fixture.type_draft(AgentId::CLAUDE, &["my draft"]);
    leave_stash_unconfirmed(&live);
    PRESS_OVERRIDE.with(|shown| shown.set(Some(Duration::from_millis(50))));
    let id = queue_waiting(&fixture, "peer");
    let mut events = fixture.state.subscribe();
    fixture.state.send_waiting_message("s", &id).unwrap();
    PRESS_OVERRIDE.with(|shown| shown.set(None));
    assert_eq!(written(&fixture, "peer"), 1);
    let sent = sent_with_draft(&mut events);
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!(sent[0]["detail"], "my draft");
}

/// What else holds the message still holds it once its wait on the box is ended: a wait for the
/// user, a dialog on the screen, a folder-trust confirmation, a paused queue, a usage limit, a draft
/// being stashed or put back, an archived terminal; no message is told of as waiting on the box
/// meanwhile, so none offers it.
/// Where the hold can end, the message then goes in without waiting on the box again.
#[tokio::test(flavor = "multi_thread")]
async fn no_other_hold_gives_way() {
    for hold in [
        "action", "dialog", "trust", "paused", "limit", "swap", "frozen",
    ] {
        let fixture = Fixture::new(&format!("send-now-{hold}"), AgentId::CODEX);
        let live = fixture.live();
        hide_box(&live, AgentId::CODEX);
        let id = queue_waiting(&fixture, "peer");
        let mut pause = None;
        match hold {
            "action" => assert!(live.observe_action_title(Some("[ ! ] Action Required"))),
            "dialog" => {
                live.on_output(CODEX_DIALOG);
                assert!(live.look_for_dialog().current.is_some());
            }
            "trust" => {
                live.trust.stand_at_screen();
                assert!(live.trust.holds_writes());
            }
            "paused" => pause = Some(fixture.state.pause_outbox("s")),
            "limit" => {
                let judgement = live.usage_limit.begin_judging(0);
                live.usage_limit.judged(judgement, true);
                assert!(live.usage_limit.holds());
            }
            "swap" => live.swap.lock().unwrap().enter(RecoveryPhase::Stashed),
            _ => live.pty.freeze_output(),
        }
        fixture.state.send_waiting_message("s", &id).unwrap();
        assert_eq!(fixture.state.queued_count("s"), 1, "{hold}");
        // A pause lasts a moment, after which the queue is drained again: the wait told stays told.
        let still = (hold == "paused").then(|| id.clone());
        assert_eq!(told(&fixture), still, "{hold}");
        // These two refuse the marker a reading of the input is told by; there the queue still
        // holding the message says it was not written.
        if !matches!(hold, "swap" | "frozen") {
            assert_eq!(written(&fixture, "peer"), 0, "{hold}");
        }

        match hold {
            "action" => assert!(live.observe_action_title(Some("codex"))),
            "dialog" => {
                live.on_output(LIST_OVER_THE_BOX);
                live.settle_input();
            }
            "trust" => live.trust.end_watch(),
            "paused" => drop(pause.take()),
            "limit" => assert!(live.usage_limit.release_armed_at(0)),
            "swap" => live.swap.lock().unwrap().leave(),
            _ => continue,
        }
        fixture.state.flush_outbox("s", SessionStatus::Idle);
        assert_eq!(written(&fixture, "peer"), 1, "{hold}");
    }
}

/// A hold on the session's input outlasts the end of the message's wait on the box as it would
/// without it: held for long already, it still keeps the message for the message's own bound.
#[tokio::test(flavor = "multi_thread")]
async fn a_long_hold_on_the_input_keeps_a_message_sent_now_for_its_own_wait() {
    let fixture = Fixture::new("send-now-long-hold", AgentId::CLAUDE);
    let live = fixture.live();
    live.on_output(&draw(AgentId::CLAUDE, &["frag"]));
    live.settle_input();
    live.hold_input_since(
        RecoveryPhase::Fragmented,
        crate::session::draft_clear::UNCLEARABLE_DRAFT_WAIT,
    );
    let framed = crate::session::term::frame_message(AgentId::CLAUDE, "peer");
    live.skip_box_wait("launch:1");
    let refused = live
        .write_message_input_as("launch:1", &framed, "peer", true)
        .unwrap_err();
    assert_eq!(refused.written, 0);
    live.skip_box_wait("launch:1");
    assert!(live
        .write_message_input_as("launch:1", &framed, "peer", true)
        .is_err());
}
