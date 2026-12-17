use crate::platform::term::Input;

#[test]
fn a_submit_retry_waits_for_a_dialog_without_resetting_its_deadline() {
    let live = crate::test_support::fake_live_session(
        "unsent-dialog",
        crate::protocol::AgentId::CLAUDE,
        120,
        40,
        "sleep 30",
    );
    live.mark_unsent(0);
    *live.unsent.at.lock().unwrap() = Some((
        0,
        std::time::Instant::now() - crate::messaging::outbox::DRAFT_WAIT,
    ));
    live.on_output(
        b"\x1b[2J\x1b[1;1HResume this conversation?\r\nEnter to confirm - Esc to dismiss",
    );
    let before = live.input_writes();
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::NotYet
    );
    assert!(live.unsent_waiting());
    assert_eq!(live.input_writes(), before);
    draw_box(&live, "");
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::Pressed
    );
    assert!(!live.unsent_waiting());
}

/// Claude Code's screen with `text` in its input box, drawn as a whole frame.
fn draw_box(live: &crate::session::LiveSession, text: &str) {
    let rule = "\u{2500}".repeat(60);
    live.on_output(format!("\x1b[2J\x1b[30;1H{rule}\r\n\u{276f} {text}\r\n{rule}").as_bytes());
    live.settle_input();
}

/// A Claude Code session whose message "peer" went in and was left unsent, its draft grace
/// spent so that the submit key may be retried.
fn unsent_session(name: &str) -> crate::test_support::StandIn {
    unsent_session_of(name, crate::protocol::AgentId::CLAUDE)
}

/// [`unsent_session`] for a session of `agent`.
fn unsent_session_of(name: &str, agent: crate::protocol::AgentId) -> crate::test_support::StandIn {
    let live =
        crate::test_support::fake_live_session(name, agent, 120, 40, "sleep 30").with_composer();
    draw_box(&live, "");
    live.write_message_input(&[Input::Text("peer".into())], "peer", false)
        .unwrap();
    live.mark_unsent(0);
    *live.unsent.at.lock().unwrap() = Some((
        0,
        std::time::Instant::now() - crate::messaging::outbox::DRAFT_WAIT,
    ));
    live
}

/// A retried submit key that did not take leaves the message in the box: once the press has
/// had its while with no prompt reported since, a box still holding exactly the message makes
/// it a draft the next message stashes or clears, never one it waits on and goes in joined to,
/// and a later report of it finds it by its text. Not before that while, not once a prompt has
/// been reported, and not where the box no longer holds it.
#[test]
fn a_retried_submit_key_that_did_not_take_leaves_the_message_as_a_draft() {
    let pressed = |name: &str| {
        let live = unsent_session(name);
        draw_box(&live, "peer");
        assert_eq!(
            live.retry_unsent_submit(|| true).unwrap(),
            super::SubmitRetry::Pressed
        );
        live
    };
    let age = |live: &crate::session::LiveSession| {
        let mut pressed = live.unsent.pressed.lock().unwrap();
        let pressed = pressed.as_mut().expect("the press is noted");
        pressed.at = std::time::Instant::now() - crate::messaging::outbox::DRAFT_WAIT;
    };

    let live = pressed("pressed-left");
    assert!(
        !live.settle_pressed_retry(),
        "the Enter has not had its while"
    );
    age(&live);
    assert!(live.settle_pressed_retry());
    {
        let draft = live.draft.lock().unwrap();
        assert!(draft.typed_since_message(), "what the box holds is a draft");
        assert!(!live.holds_only_the_message_written_last("peer", &draft));
    }
    assert!(!live.settle_pressed_retry(), "once");
    let report = live.note_prompt_sent(Some("peer"));
    assert!(report.withdraw_unsent_notice.is_none());
    assert_eq!(
        report
            .ran_after_all
            .iter()
            .map(|(told, _, text)| (*told, text.as_str()))
            .collect::<Vec<_>>(),
        [(crate::session::ToldLost::Unsent, "peer")],
        "found by its text"
    );

    // A prompt reported since the press, whatever it read.
    let live = pressed("pressed-prompt-since");
    age(&live);
    live.note_prompt_sent(Some("an earlier prompt, reported late"));
    assert!(!live.settle_pressed_retry());
    assert!(!live.draft.lock().unwrap().typed_since_message());

    // The box emptied: the Enter took.
    let live = pressed("pressed-taken");
    age(&live);
    draw_box(&live, "");
    assert!(!live.settle_pressed_retry());
}

/// A box that holds more than the message after a retried submit key is the user's to deal with,
/// not the message left as a draft: nothing is taken as left in it, and the press stays noted for
/// a report of its text.
#[test]
fn a_retried_submit_key_is_not_taken_as_left_where_the_box_holds_other_text() {
    for shown in ["peer and more typed since", "other"] {
        let live = unsent_session("pressed-other-text");
        draw_box(&live, "peer");
        assert_eq!(
            live.retry_unsent_submit(|| true).unwrap(),
            super::SubmitRetry::Pressed
        );
        live.unsent.pressed.lock().unwrap().as_mut().unwrap().at =
            std::time::Instant::now() - crate::messaging::outbox::DRAFT_WAIT;
        draw_box(&live, shown);
        assert!(!live.settle_pressed_retry(), "{shown}");
        assert!(live.unsent.pressed.lock().unwrap().is_some(), "{shown}");
        assert!(!live.draft.lock().unwrap().typed_since_message(), "{shown}");
    }
}

/// The notice of a message whose retry is given up says it is back in its composer queue only
/// while the queue still holds that row as it was put back: not where the user withdrew or edited
/// it meanwhile, nor for a message sent directly while a composer's message the user was never
/// told of is still noted as left unsent, which keeps its alert.
#[tokio::test(flavor = "multi_thread")]
async fn a_given_up_retry_says_back_in_the_queue_only_while_its_row_stands() {
    use crate::protocol::{QueuedMessage, QueuedMessageState, QueuedMode};
    use crate::state::composer::How;

    // "stale": the composer's message was noted as left unsent, but the user was never told so
    // (`notice_unsent` returned early), and the message given up on is one sent directly.
    for way in ["standing", "withdrawn", "edited", "stale"] {
        let id = format!("retry-bound-row-{way}");
        let (state, dir) = crate::test_support::app_state(&id);
        state
            .store
            .insert_console(&crate::test_support::console(&dir))
            .unwrap();
        state
            .store
            .insert_session(&crate::test_support::bare_session(
                &id,
                crate::protocol::SessionKind::Project,
            ))
            .unwrap();
        let live = crate::test_support::fake_live_session(
            &id,
            crate::protocol::AgentId::CLAUDE,
            120,
            40,
            "sleep 30",
        )
        .with_composer();
        state.register_live(live.clone());
        state
            .composer_add(
                &id,
                QueuedMessage {
                    id: "m".to_string(),
                    segments: crate::protocol::text_segments("peer"),
                    command: false,
                    mode: QueuedMode::WhenIdle,
                    state: QueuedMessageState::Waiting,
                    failure: None,
                    created_at: 1,
                },
                Vec::new(),
            )
            .unwrap();
        state
            .composer_begin_send(&id, "m", How::Now, false)
            .unwrap();
        state.composer_note_ticket("m", 1);
        assert!(state.composer_not_carried_out(
            &id,
            1,
            crate::state::composer::failure_of_notice(
                "message_not_sent",
                Default::default(),
                "not sent"
            ),
        ));
        state.composer_note_unsent(&id, 1);
        match way {
            "withdrawn" => state
                .composer_withdraw(&id, "m", |_| true)
                .map(|_| ())
                .unwrap(),
            "edited" => state
                .composer_update(&id, "m", |message| {
                    message.segments = crate::protocol::text_segments("peer, edited");
                    Ok(())
                })
                .unwrap(),
            _ => {}
        }
        let mut events = state.subscribe();
        draw_box(&live, "");
        live.write_message_input(&[Input::Text("peer".into())], "peer", false)
            .unwrap();
        live.mark_unsent(0);
        live.notice_unsent(if way == "stale" { 2 } else { 1 }, || {});
        *live.unsent.at.lock().unwrap() =
            Some((0, std::time::Instant::now() - super::UNSENT_RETRY_BOUND));
        draw_box(&live, "peer and something else");
        live.schedule_unsent_submit_retry();
        let params = tokio::time::timeout(crate::test_support::PATIENCE, async {
            loop {
                if let crate::protocol::Event::SessionNotice { code, params, .. } =
                    events.recv().await.expect("the event stream ended")
                {
                    if code == crate::protocol::notice_code::MESSAGE_NOT_SENT {
                        break params;
                    }
                }
            }
        })
        .await
        .expect("no notice that the retry ended");
        assert_eq!(
            params.get("queue").map(String::as_str),
            (way == "standing").then_some("back"),
            "{way}"
        );
        assert_eq!(params.get("submit_retry"), None, "{way}");
        assert_eq!(
            state.composer_forget_unsent(&id, 1),
            way == "stale",
            "{way}: only another message's note is left standing"
        );
    }
}

/// A prompt reported after a retried submit key is the message only where it reads as its text:
/// that Enter may not have taken, and the user may have cleared the box and sent a prompt of
/// their own. Then the message's notice stands, and a later report of it finds it by its text,
/// never by the count.
#[test]
fn a_prompt_after_a_retried_submit_key_is_the_message_only_by_its_text() {
    let pressed = |name: &str| {
        let live = unsent_session(name);
        live.notice_unsent(1, || {});
        draw_box(&live, "peer");
        assert_eq!(
            live.retry_unsent_submit(|| true).unwrap(),
            super::SubmitRetry::Pressed
        );
        live
    };

    let live = pressed("pressed-sent");
    let report = live.note_prompt_sent(Some("peer"));
    assert_eq!(report.withdraw_unsent_notice, Some(1), "the Enter sent it");
    assert!(report.unsent_by_text.is_none());

    let live = pressed("pressed-other");
    let report = live.note_prompt_sent(Some("a prompt of the user's own"));
    assert!(
        report.withdraw_unsent_notice.is_none(),
        "another prompt is not the message"
    );
    assert_eq!(report.unsent_by_text, Some(1));
    assert!(report.ran_after_all.is_empty());
    let later = live.note_prompt_sent(Some("peer"));
    assert!(later.withdraw_unsent_notice.is_none());
    assert_eq!(
        later
            .ran_after_all
            .iter()
            .map(|(told, _, text)| (*told, text.as_str()))
            .collect::<Vec<_>>(),
        [(crate::session::ToldLost::Unsent, "peer")],
        "found by its text"
    );

    let live = pressed("pressed-untold");
    let report = live.note_prompt_sent(None);
    assert!(
        report.withdraw_unsent_notice.is_none(),
        "a prompt with no text tells nothing"
    );
    assert_eq!(report.unsent_by_text, Some(1));
}

/// A reader of Claude Code's input box whose provider declares that an empty box after an
/// unconfirmed write means the message went elsewhere, for the test-only provider.
struct EmptyBoxElsewhere;

impl crate::session::screen::ScreenReader for EmptyBoxElsewhere {
    fn input_box_screen(&self) -> crate::session::screen::ScreenText {
        claude_reader().input_box_screen()
    }
    fn input_box_rows(&self, screen: &str) -> Option<Vec<String>> {
        claude_reader().input_box_rows(screen)
    }
    fn input_placeholder(&self, row: &str) -> bool {
        claude_reader().input_placeholder(row)
    }
    fn empty_box_means_write_went_elsewhere(&self) -> bool {
        true
    }
}

static EMPTY_BOX_ELSEWHERE: EmptyBoxElsewhere = EmptyBoxElsewhere;

fn claude_reader() -> &'static dyn crate::session::screen::ScreenReader {
    crate::adapter::provider(crate::protocol::AgentId::CLAUDE).screen()
}

/// Where the provider declares that an empty box after an unconfirmed write means the message
/// went elsewhere, an empty box gets no Enter: the message is not there to send, and the key
/// would act on whatever took it. The message itself alone still gets it.
#[test]
fn a_submit_retry_presses_no_enter_into_an_empty_box_where_declared() {
    let _reader = crate::test_support::test_provider::declaring_screen(&EMPTY_BOX_ELSEWHERE);
    let live = unsent_session_of("unsent-empty-declared", crate::protocol::AgentId::TEST);
    draw_box(&live, "");
    let before = live.input_writes();
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::NotYet
    );
    assert_eq!(live.input_writes(), before, "no Enter into an empty box");
    draw_box(&live, "peer");
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::Pressed
    );
}

/// A write goes elsewhere only where the provider declares an empty box to mean so and the box
/// reads empty off a whole frame: an undeclared provider's empty box, a declared one's box
/// that holds text, and one that cannot be read (a dialog drawn over it) tell nothing.
#[test]
fn a_write_went_elsewhere_only_where_declared_and_the_box_reads_empty() {
    let undeclared = unsent_session("elsewhere-undeclared");
    draw_box(&undeclared, "");
    assert!(!undeclared.write_went_elsewhere());

    let _reader = crate::test_support::test_provider::declaring_screen(&EMPTY_BOX_ELSEWHERE);
    let live = unsent_session_of("elsewhere-declared", crate::protocol::AgentId::TEST);
    draw_box(&live, "");
    assert!(live.write_went_elsewhere());
    draw_box(&live, "peer");
    assert!(!live.write_went_elsewhere());
    live.on_output(b"\x1b[2J\x1b[Ha dialog drawn over the whole box");
    live.settle_input();
    assert!(!live.write_went_elsewhere(), "a box not read tells nothing");
}

/// The submit key retried for a message left unsent never sends the user's text with it: keys
/// typed since the message went in end the retry, what the message left in the box becoming a
/// draft that holds the queue no longer; a box that shows more than the message puts the retry
/// off; a box that shows the message alone, as itself or as the placeholder of a long paste,
/// gets it.
#[test]
fn a_submit_retry_never_sends_the_users_text_with_the_message() {
    let live = unsent_session("unsent-typed");
    live.write_terminal_input(b" and more").unwrap();
    draw_box(&live, "peer and more");
    let before = live.input_writes();
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::LeftInBox(None)
    );
    assert_eq!(live.input_writes(), before, "no Enter");
    assert!(
        !live.unsent_waiting(),
        "the message holds the queue no longer"
    );
    draw_box(&live, "peer");
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::NotYet,
        "not retried later either"
    );
    assert_eq!(live.input_writes(), before);

    let live = unsent_session("unsent-more");
    draw_box(&live, "peer and something else");
    let before = live.input_writes();
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::NotYet
    );
    assert_eq!(live.input_writes(), before);
    assert!(live.unsent_waiting(), "put off, not given up");
    draw_box(&live, "pe er");
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::Pressed,
        "the message alone, wrapped"
    );
    assert_eq!(live.input_writes(), before + 1);

    let live = unsent_session("unsent-placeholder");
    draw_box(&live, "[Pasted text #1 +24 lines]");
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::Pressed
    );
    let live = unsent_session("unsent-placeholder-and-text");
    draw_box(&live, "[Pasted text #1 +24 lines] and more]");
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::NotYet
    );
}

/// The submit key is retried only on a box read off a whole frame: one that cannot be read, or
/// that shows nothing off a frame still being drawn, may hide what the Enter would send, so
/// the retry is put off to the next look and the message keeps holding the queue.
#[test]
fn a_submit_retry_waits_for_a_box_it_can_read_off_a_whole_frame() {
    let live = unsent_session("unsent-unreadable");
    live.on_output(b"\x1b[2J\x1b[Ha screen with no input box on it");
    live.settle_input();
    let before = live.input_writes();
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::NotYet
    );
    assert_eq!(live.input_writes(), before, "no Enter into a box not read");
    assert!(live.unsent_waiting(), "put off, not given up");
    draw_box(&live, "");
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::Pressed
    );

    let live = unsent_session("unsent-torn");
    // Empty, but inside an open synchronized update: the frame may hide the user's text.
    let rule = "\u{2500}".repeat(60);
    live.on_output(format!("\x1b[?2026h\x1b[2J\x1b[30;1H{rule}\r\n\u{276f} \r\n{rule}").as_bytes());
    live.settle_input();
    let before = live.input_writes();
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::NotYet
    );
    assert_eq!(live.input_writes(), before, "no Enter off a torn frame");
    live.on_output(b"\x1b[?2026l");
    live.settle_input();
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::Pressed
    );
}

/// What a box may hold for the submit key to be retried on it: nothing, the message itself
/// however the box wraps it, or the one placeholder Claude Code shows for a long paste; never
/// anything beside it, nor a placeholder that is only part of the text.
#[test]
fn only_the_message_itself_leaves_a_box_for_the_submit_retry() {
    let live = crate::test_support::fake_live_session(
        "box-alone",
        crate::protocol::AgentId::CLAUDE,
        120,
        40,
        "sleep 30",
    );
    let alone = |text: &str, message: Option<&str>| live.holds_only_the_message(text, message);
    assert!(alone("", Some("peer")));
    assert!(alone("  \n ", None));
    assert!(alone("peer", Some("peer")));
    assert!(alone(
        "a long\nmessage\n wrapped",
        Some("a long message  wrapped")
    ));
    assert!(alone("[Pasted text #3]", Some("peer")));
    assert!(alone(" [Pasted text #12 +24 lines] ", Some("peer")));
    assert!(
        !alone("远程的菜单栏图标中", Some("peer")),
        "the user's own text"
    );
    assert!(!alone("peer 远程的菜单栏图标中", Some("peer")));
    assert!(
        !alone("peer", None),
        "no message is known to be the one in the box"
    );
    assert!(!alone("[Pasted text #1 +24 lines] more", Some("peer")));
    assert!(!alone("more [Pasted text #1]", Some("peer")));
    assert!(!alone("[Pasted text #1] [Pasted text #2]", Some("peer")));
    for odd in [
        "[Pasted text #]",
        "[Pasted text #a]",
        "[Pasted text #1 +]",
        "[Pasted text #1 +x lines]",
        "[Pasted text #1 +2 line]",
        "[Pasted text #1 +2 lines",
        "[pasted text #1]",
    ] {
        assert!(!alone(odd, Some("peer")), "{odd}");
    }
}

#[test]
fn an_unconfirmed_submit_gets_one_bounded_enter_retry_without_repeating_text() {
    let live = crate::test_support::fake_live_session(
        "unsent-bounded",
        crate::protocol::AgentId::CLAUDE,
        120,
        40,
        "sleep 30",
    );
    live.mark_unsent(0);
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::NotYet
    );
    *live.unsent.at.lock().unwrap() = Some((
        0,
        std::time::Instant::now() - crate::messaging::outbox::DRAFT_WAIT,
    ));
    draw_box(&live, "");
    let before = live.input_writes();
    assert_eq!(
        live.retry_unsent_submit(|| false).unwrap(),
        super::SubmitRetry::NotYet
    );
    assert!(live.unsent_waiting());
    assert_eq!(live.input_writes(), before);
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::Pressed
    );
    assert_eq!(live.input_writes(), before + 1);
    assert!(!live.unsent_waiting());
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::NotYet
    );
    assert_eq!(live.input_writes(), before + 1);

    live.mark_unsent(0);
    *live.unsent.at.lock().unwrap() = Some((
        0,
        std::time::Instant::now() - crate::messaging::outbox::DRAFT_WAIT,
    ));
    live.note_prompt_sent(None);
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::NotYet
    );
    assert_eq!(live.input_writes(), before + 1);
}

/// The submit key retried for a message left unsent leaves native stashing as it was: the retry
/// is no reason to stop using the agent's stash for later drafts.
#[test]
fn a_submit_retry_leaves_native_stashing_on() {
    let live = unsent_session("unsent-stash");
    live.enable_native_stash(true);
    draw_box(&live, "");
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::Pressed
    );
    assert!(live.native_stash.load(std::sync::atomic::Ordering::Acquire));
}

/// A box that shows more than the message puts the retry off only for [`super::UNSENT_RETRY_BOUND`]:
/// past it the retry ends with no Enter, what the message left in the box is a draft that holds
/// the queue no longer, a report of the message sent later is found by its text, and the retry
/// is never scheduled again.
#[test]
fn a_submit_retry_ends_once_the_box_has_shown_more_than_the_message_for_the_bound() {
    let started = |age: std::time::Duration| std::time::Instant::now() - age;
    let set_started = |live: &crate::test_support::StandIn, age| {
        *live.unsent.at.lock().unwrap() = Some((0, started(age)));
    };

    // Within the bound the retry is only put off.
    let live = unsent_session("unsent-within-bound");
    set_started(&live, super::UNSENT_RETRY_BOUND / 2);
    draw_box(&live, "peer and something else");
    let before = live.input_writes();
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::NotYet
    );
    assert!(live.unsent_waiting(), "put off, not given up");
    assert_eq!(live.input_writes(), before);

    // Past it the retry ends, whether the box shows more or cannot be read off a whole frame.
    for (name, box_text) in [("more", Some("peer and something else")), ("torn", None)] {
        let live = unsent_session(&format!("unsent-past-bound-{name}"));
        set_started(&live, super::UNSENT_RETRY_BOUND);
        match box_text {
            Some(text) => draw_box(&live, text),
            None => {
                live.on_output(b"\x1b[2J\x1b[Ha screen with no input box on it");
                live.settle_input();
            }
        }
        let before = live.input_writes();
        assert_eq!(
            live.retry_unsent_submit(|| true).unwrap(),
            super::SubmitRetry::LeftInBox(None),
            "{name}"
        );
        assert_eq!(live.input_writes(), before, "{name}: no Enter");
        assert!(
            !live.unsent_waiting(),
            "{name}: the message holds the queue no longer"
        );
        assert!(
            live.draft.lock().unwrap().typed_since_message(),
            "{name}: what it left is a draft"
        );
        live.schedule_unsent_submit_retry();
        assert!(
            !live
                .unsent
                .retry_scheduled
                .load(std::sync::atomic::Ordering::Acquire),
            "{name}: no further retry is scheduled"
        );
        let mut told = false;
        live.notice_unsent(1, || told = true);
        assert!(!told, "{name}: no notice of a retry to come");
        let report = live.note_prompt_sent(Some("peer"));
        assert!(
            report.withdraw_unsent_notice.is_none(),
            "{name}: the count no longer tells it apart"
        );
        assert_eq!(
            report
                .ran_after_all
                .iter()
                .map(|(told, _, text)| (*told, text.as_str()))
                .collect::<Vec<_>>(),
            [(crate::session::ToldLost::Unsent, "peer")],
            "{name}: a report of it is found by its text"
        );
    }

    // A box that shows the message alone is never past the bound: its Enter is pressed.
    let live = unsent_session("unsent-alone-past-bound");
    set_started(&live, super::UNSENT_RETRY_BOUND * 2);
    draw_box(&live, "peer");
    let before = live.input_writes();
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::Pressed
    );
    assert_eq!(live.input_writes(), before + 1);
}

/// A retry that ends on the bound tells the user as one ended by typing does: a
/// `message_not_sent` notice with no retry in it, and the message holds the queue no longer.
#[tokio::test(flavor = "multi_thread")]
async fn a_retry_ended_by_the_bound_is_announced_without_a_retry() {
    let id = "retry-bound";
    let (state, dir) = crate::test_support::app_state(id);
    state
        .store
        .insert_console(&crate::test_support::console(&dir))
        .unwrap();
    state
        .store
        .insert_session(&crate::test_support::bare_session(
            id,
            crate::protocol::SessionKind::Project,
        ))
        .unwrap();
    let live = crate::test_support::fake_live_session(
        id,
        crate::protocol::AgentId::CLAUDE,
        120,
        40,
        "sleep 30",
    )
    .with_composer();
    state.register_live(live.clone());
    let mut events = state.subscribe();
    draw_box(&live, "");
    live.write_message_input(&[Input::Text("peer".into())], "peer", false)
        .unwrap();
    live.mark_unsent(0);
    *live.unsent.at.lock().unwrap() =
        Some((0, std::time::Instant::now() - super::UNSENT_RETRY_BOUND));
    draw_box(&live, "peer and something else");
    let before = live.input_writes();
    live.schedule_unsent_submit_retry();
    let params = tokio::time::timeout(crate::test_support::PATIENCE, async {
        loop {
            if let crate::protocol::Event::SessionNotice { code, params, .. } =
                events.recv().await.expect("the event stream ended")
            {
                if code == crate::protocol::notice_code::MESSAGE_NOT_SENT {
                    break params;
                }
            }
        }
    })
    .await
    .expect("no notice that the retry ended");
    assert_eq!(params.get("submit_retry"), None);
    assert_eq!(params.get("queue"), None, "no composer queue took it back");
    assert_eq!(live.input_writes(), before, "no Enter");
    assert!(!live.unsent_waiting());
}

/// A message the write left in its input box whole, its submit key pressed or held back, holds
/// nothing: it is not marked unsent, no retry presses the key, what it left is a draft to the
/// next message, and a report of it sent later is found by its text, under the id it was
/// written as. One left in part is never found so: a prompt from the box carries only the part.
#[test]
fn a_message_left_in_the_box_by_its_write_holds_nothing_and_is_found_by_its_text() {
    let live = crate::test_support::fake_live_session(
        "left-in-box",
        crate::protocol::AgentId::CODEX,
        120,
        40,
        "sleep 30",
    );
    live.note_left_in_box(Some("launch:1".into()), "peer", true);
    assert!(!live.unsent_waiting());
    let before = live.input_writes();
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::NotYet
    );
    live.schedule_unsent_submit_retry();
    assert!(!live
        .unsent
        .retry_scheduled
        .load(std::sync::atomic::Ordering::Acquire));
    assert_eq!(live.input_writes(), before);
    assert!(live.draft.lock().unwrap().typed_since_message());
    assert_eq!(
        live.note_prompt_sent(Some("peer")).ran_after_all,
        [(
            crate::session::ToldLost::Unsent,
            Some("launch:1".to_string()),
            "peer".to_string()
        )]
    );

    let live = crate::test_support::fake_live_session(
        "left-in-part",
        crate::protocol::AgentId::CODEX,
        120,
        40,
        "sleep 30",
    );
    live.note_left_in_box(Some("launch:1".into()), "peer", false);
    assert!(live.draft.lock().unwrap().typed_since_message());
    assert!(live.note_prompt_sent(Some("peer")).ran_after_all.is_empty());
}

/// A prompt reported after its message was marked unsent, as a first hook started cold reports
/// it, ends the hold on the queue and leaves the submit key unpressed.
#[test]
fn a_late_report_of_the_prompt_ends_the_unsent_hold_without_a_retry() {
    let live = crate::test_support::fake_live_session(
        "unsent-late",
        crate::protocol::AgentId::CLAUDE,
        120,
        40,
        "sleep 30",
    );
    live.mark_unsent(0);
    assert!(live.unsent_waiting());
    live.note_prompt_sent(Some("late"));
    assert!(!live.unsent_waiting());
    let before = live.input_writes();
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::NotYet
    );
    assert_eq!(live.input_writes(), before);
}

/// A submit-key retry whose write fails is told as a notice about the session, not as an error.
#[tokio::test(flavor = "multi_thread")]
async fn a_failed_submit_retry_is_announced_as_a_notice_about_the_session() {
    let (state, dir) = crate::test_support::app_state("submit-retry-failed");
    state
        .store
        .insert_console(&crate::test_support::console(&dir))
        .unwrap();
    state
        .store
        .insert_session(&crate::test_support::bare_session(
            "submit-retry-failed",
            crate::protocol::SessionKind::Project,
        ))
        .unwrap();
    #[cfg(unix)]
    let live = crate::test_support::fake_live_session(
        "submit-retry-failed",
        crate::protocol::AgentId::CLAUDE,
        120,
        40,
        "trap '' HUP; echo ready; exec sleep 30",
    );
    // On Windows the console's close is what a hang-up is, which ends a process once the host's
    // grace is over; this one holds on past it.
    #[cfg(windows)]
    let live = crate::test_support::fake_live_session_running(
        "submit-retry-failed",
        crate::protocol::AgentId::CLAUDE,
        120,
        40,
        &crate::test_support::fixture::Steps::new()
            .hold_on_close()
            .say("ready")
            .sleep(30)
            .program("hold-on-close"),
    );
    // The stand-in announces itself only once it ignores SIGHUP, so hanging up cannot end it.
    crate::terminal::pty::spawn_reader_thread((*live).clone(), 8 * 1024);
    let ready = crate::test_support::output_containing(&live, "ready");
    assert!(ready.contains("ready"), "{ready}");
    state.register_live(live.clone());
    let mut events = state.subscribe();
    // The box shows nothing beside the message, so the retry is due.
    draw_box(&live, "");
    live.hang_up();
    live.mark_unsent(0);
    *live.unsent.at.lock().unwrap() = Some((
        0,
        std::time::Instant::now() - crate::messaging::outbox::DRAFT_WAIT,
    ));
    live.schedule_unsent_submit_retry();
    let notice = tokio::time::timeout(crate::test_support::PATIENCE, async {
        loop {
            match events.recv().await.expect("the event stream ended") {
                crate::protocol::Event::SessionNotice {
                    session,
                    code,
                    params,
                    ..
                } => break (session, code, params),
                crate::protocol::Event::Error { code, .. } => panic!("an error event {code}"),
                _ => {}
            }
        }
    })
    .await
    .expect("no notice about the failed retry");
    assert_eq!(notice.0, "submit-retry-failed");
    assert_eq!(notice.1, crate::protocol::notice_code::SUBMIT_RETRY_FAILED);
    assert_eq!(
        notice.2.get("agent").map(String::as_str),
        Some("Claude Code")
    );
    assert!(!notice.2.get("detail").expect("a detail").is_empty());
}

/// A retry the user's typing ends tells the user again, as a notice with no retry in it: the
/// message now waits in the box for them, and the notice that promised a retry is no longer
/// true.
#[tokio::test(flavor = "multi_thread")]
async fn a_retry_ended_by_typing_is_announced_without_a_retry() {
    let id = "retry-ended";
    let (state, dir) = crate::test_support::app_state(id);
    state
        .store
        .insert_console(&crate::test_support::console(&dir))
        .unwrap();
    state
        .store
        .insert_session(&crate::test_support::bare_session(
            id,
            crate::protocol::SessionKind::Project,
        ))
        .unwrap();
    let live = crate::test_support::fake_live_session(
        id,
        crate::protocol::AgentId::CLAUDE,
        120,
        40,
        "sleep 30",
    )
    .with_composer();
    state.register_live(live.clone());
    let mut events = state.subscribe();
    draw_box(&live, "");
    live.write_message_input(&[Input::Text("peer".into())], "peer", false)
        .unwrap();
    live.mark_unsent(0);
    *live.unsent.at.lock().unwrap() = Some((
        0,
        std::time::Instant::now() - crate::messaging::outbox::DRAFT_WAIT,
    ));
    live.write_terminal_input(b" and more").unwrap();
    draw_box(&live, "peer and more");
    let before = live.input_writes();
    live.schedule_unsent_submit_retry();
    let params = tokio::time::timeout(crate::test_support::PATIENCE, async {
        loop {
            if let crate::protocol::Event::SessionNotice { code, params, .. } =
                events.recv().await.expect("the event stream ended")
            {
                if code == crate::protocol::notice_code::MESSAGE_NOT_SENT {
                    break params;
                }
            }
        }
    })
    .await
    .expect("no notice that the retry ended");
    assert_eq!(params.get("submit_retry"), None);
    assert_eq!(params.get("queue"), None, "no composer queue took it back");
    assert_eq!(live.input_writes(), before, "no Enter");
    assert!(!live.unsent_waiting());
}

/// A message left unsent holds later messages while its submit key may still be retried, and no
/// longer once the retry has given up, because the user typed after it: what it left is a draft
/// then, and a new message marked unsent has a hold of its own.
#[test]
fn a_message_left_unsent_holds_later_ones_only_while_its_retry_is_due() {
    let live = unsent_session("unsent-hold");
    assert!(live.unsent_waiting(), "the retry is still to come");

    live.write_terminal_input(b" and more").unwrap();
    draw_box(&live, "peer and more");
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::LeftInBox(None),
        "the retry ends"
    );
    assert!(!live.unsent_waiting(), "the hold is over");

    live.mark_unsent(0);
    assert!(live.unsent_waiting());
}

/// A registered session `name` whose queue holds two composer rows, "m1" (ticket 1) and "m2"
/// (ticket 2), each written and put back as not sent, the first noted as the one the session left
/// unsent. The state and the session come back.
fn two_unsent_rows(
    name: &str,
) -> (
    std::sync::Arc<crate::state::AppState>,
    crate::test_support::StandIn,
    crate::test_support::ScratchDir,
) {
    use crate::protocol::{QueuedMessage, QueuedMessageState, QueuedMode};
    use crate::state::composer::How;

    let (state, dir) = crate::test_support::app_state(name);
    state
        .store
        .insert_console(&crate::test_support::console(&dir))
        .unwrap();
    state
        .store
        .insert_session(&crate::test_support::bare_session(
            name,
            crate::protocol::SessionKind::Project,
        ))
        .unwrap();
    let live = unsent_session(name);
    state.register_live(live.clone());
    for (row, ticket) in [("m1", 1), ("m2", 2)] {
        state
            .composer_add(
                name,
                QueuedMessage {
                    id: row.to_string(),
                    segments: crate::protocol::text_segments(row),
                    command: false,
                    mode: QueuedMode::WhenIdle,
                    state: QueuedMessageState::Waiting,
                    failure: None,
                    created_at: 1,
                },
                Vec::new(),
            )
            .unwrap();
        state
            .composer_begin_send(name, row, How::Now, false)
            .unwrap();
        state.composer_note_ticket(row, ticket);
        assert!(state.composer_not_carried_out(
            name,
            ticket,
            crate::state::composer::failure_of_notice(
                "message_not_sent",
                Default::default(),
                "not sent"
            ),
        ));
    }
    state.composer_note_unsent(name, 1);
    (state, live, dir)
}

/// A message marked unsent while an earlier composer message's retried press is unresolved takes
/// over what a prompt counted next means: the earlier one is found by its text only, its queue
/// forgets it as the one left unsent, and its row stays as not delivered whatever prompt follows;
/// the later message's own note, made once it is marked, stands, so a prompt counted for it takes
/// its row out.
#[tokio::test(flavor = "multi_thread")]
async fn a_later_unsent_message_keeps_its_own_note_and_takes_none_of_the_earlier() {
    let name = "unsent-later-note";
    let (state, live, _dir) = two_unsent_rows(name);
    live.notice_unsent(1, || {});
    draw_box(&live, "peer");
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::Pressed
    );

    // The outbox marks the later message before it tells its queue (`ComposerLeft::Unsent`).
    live.mark_unsent(live.prompts_sent());
    assert!(
        live.unsent.pressed.lock().unwrap().is_none(),
        "the earlier press is no longer waited on"
    );
    assert!(
        !state.composer_forget_unsent(name, 1),
        "its queue forgot the earlier one"
    );
    state.composer_note_unsent(name, 2);
    live.notice_unsent(2, || {});

    state.note_prompt_sent(&live, Some("the later message"));
    let rows: Vec<_> = state
        .queued_messages(name)
        .unwrap()
        .into_iter()
        .map(|message| (message.id, message.failure.is_some()))
        .collect();
    assert_eq!(
        rows,
        [("m1".to_string(), true)],
        "the later message's row left as sent; the earlier one stays as not delivered"
    );
    // A report of the earlier one's text finds it.
    let report = live.note_prompt_sent(Some("peer"));
    assert!(report.withdraw_unsent_notice.is_none());
    assert_eq!(
        report
            .ran_after_all
            .iter()
            .map(|(told, _, text)| (*told, text.as_str()))
            .collect::<Vec<_>>(),
        [(crate::session::ToldLost::Unsent, "peer")],
    );
}

/// A message left in the box by a retried press that did not take is no longer told sent by a
/// prompt reported next, whatever it reads as: its row stays as not delivered and its notice is not
/// withdrawn, and a report of its own text finds it.
#[tokio::test(flavor = "multi_thread")]
async fn a_message_left_by_a_press_that_did_not_take_is_not_told_sent_by_a_later_prompt() {
    let name = "unsent-left-then-prompt";
    let (state, live, _dir) = two_unsent_rows(name);
    live.notice_unsent(1, || {});
    draw_box(&live, "peer");
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::Pressed
    );
    live.unsent.pressed.lock().unwrap().as_mut().unwrap().at =
        std::time::Instant::now() - crate::messaging::outbox::DRAFT_WAIT;
    assert!(live.settle_pressed_retry());
    assert!(
        live.unsent.notice.lock().unwrap().is_none(),
        "the notice goes with the press"
    );

    state.note_prompt_sent(&live, Some("a prompt of the user's own"));
    let rows: Vec<_> = state
        .queued_messages(name)
        .unwrap()
        .into_iter()
        .map(|message| (message.id, message.failure.is_some()))
        .collect();
    assert_eq!(rows, [("m1".to_string(), true), ("m2".to_string(), true)]);
    let report = live.note_prompt_sent(Some("peer"));
    assert_eq!(
        report
            .ran_after_all
            .iter()
            .map(|(told, _, text)| (*told, text.as_str()))
            .collect::<Vec<_>>(),
        [(crate::session::ToldLost::Unsent, "peer")],
    );
}

/// A retry ended with the message left in the box takes the notice of it with the mark: a prompt
/// reported next withdraws nothing, and tells the message only by its text.
#[test]
fn a_retry_that_leaves_the_message_in_the_box_takes_its_notice_with_it() {
    let live = unsent_session("unsent-left-takes-notice");
    live.notice_unsent(1, || {});
    assert!(live.unsent.notice.lock().unwrap().is_some());
    *live.unsent.at.lock().unwrap() =
        Some((0, std::time::Instant::now() - super::UNSENT_RETRY_BOUND));
    draw_box(&live, "peer and something else");
    assert_eq!(
        live.retry_unsent_submit(|| true).unwrap(),
        super::SubmitRetry::LeftInBox(Some(1))
    );
    assert!(live.unsent.notice.lock().unwrap().is_none());
    let report = live.note_prompt_sent(Some("something unrelated"));
    assert!(report.withdraw_unsent_notice.is_none());
    assert!(report.ran_after_all.is_empty());
}

/// A prompt that withdraws the `message_not_sent` notice takes out only the row of the message
/// that notice was raised for: where the queue's note of the message left unsent was replaced by
/// another's meanwhile, no row leaves, through the whole path a reported prompt takes. Where it is
/// still the notice's own message, its row, and only its row, leaves.
#[tokio::test(flavor = "multi_thread")]
async fn a_prompt_withdrawing_the_notice_takes_out_only_the_row_the_notice_was_for() {
    for (name, replaced) in [("replaced", true), ("own", false)] {
        let session = format!("unsent-withdraw-own-{name}");
        let (state, live, _dir) = two_unsent_rows(&session);
        let mut events = state.subscribe();
        // The notice is raised for the message of ticket 1, whose row "m1" the queue noted.
        live.notice_unsent(1, || {});
        if replaced {
            // Another message's outcome is noted before the prompt is reported.
            state.composer_note_unsent(&session, 2);
        }

        state.note_prompt_sent(&live, Some("a prompt"));
        let withdrawn = std::iter::from_fn(|| events.try_recv().ok()).any(|event| {
            matches!(
                event,
                crate::protocol::Event::SessionNoticeWithdrawn { code, .. }
                    if code == crate::protocol::notice_code::MESSAGE_NOT_SENT
            )
        });
        assert!(withdrawn, "{name}: the notice is withdrawn");
        let rows: Vec<_> = state
            .queued_messages(&session)
            .unwrap()
            .into_iter()
            .map(|message| message.id)
            .collect();
        let expected: &[&str] = if replaced { &["m1", "m2"] } else { &["m2"] };
        assert_eq!(rows, expected, "{name}");
    }
}

/// What forgets the composer's note of a message left unsent (the mark of a later message, a
/// retried press that did not take, a prompt that reads as another's) forgets the note of the
/// message the user was told of only: where another message's note stands in its place, or the
/// user was told of none, that note stays, so its row is still taken out for its own message.
#[tokio::test(flavor = "multi_thread")]
async fn only_the_note_of_the_message_told_of_is_forgotten() {
    for way in ["marked", "settled", "by text"] {
        for told in [true, false] {
            // A prompt counted for no notice tells nothing of any message: nothing is forgotten
            // whatever the note, so there is nothing for this pair to show.
            if way == "by text" && !told {
                continue;
            }
            let name = format!("unsent-forget-own-{}-{told}", way.replace(' ', "-"));
            let (state, live, _dir) = two_unsent_rows(&name);
            if told {
                live.notice_unsent(1, || {});
            }
            draw_box(&live, "peer");
            assert_eq!(
                live.retry_unsent_submit(|| true).unwrap(),
                super::SubmitRetry::Pressed,
                "{way}"
            );
            // The note of the message the notice was for (1) is the one forgotten, whatever stands
            // in the queue's: here another message's (2), or none of the told one's at all.
            let standing = if told { 2 } else { 1 };
            if told {
                state.composer_note_unsent(&name, 2);
            }
            match way {
                "marked" => live.mark_unsent(live.prompts_sent()),
                "settled" => {
                    live.unsent.pressed.lock().unwrap().as_mut().unwrap().at =
                        std::time::Instant::now() - crate::messaging::outbox::DRAFT_WAIT;
                    assert!(live.settle_pressed_retry(), "{way}");
                }
                _ => {
                    // Counted, and not read as the message.
                    state.note_prompt_sent(&live, Some("a prompt of the user's own"));
                }
            }
            assert!(
                state.composer_forget_unsent(&name, standing),
                "{way}, told {told}: the note of ticket {standing} stands"
            );
        }
    }
}
