//! The composer queue's state as delivery and the coordinator drive it: where a message goes
//! back to, what a late report does to it, and what the daemon's own dispatch may take.

use std::sync::Arc;

use super::*;
use crate::protocol::SessionStatus;
use crate::state::test_support::insert_record;
use crate::test_support::{app_state, code_of, ScratchDir};

fn state_with_session(label: &str) -> (Arc<AppState>, ScratchDir) {
    let (state, dir) = app_state(label);
    insert_record(&state, &dir, "s", SessionStatus::Interrupted);
    (state, dir)
}

fn message(id: &str, mode: QueuedMode) -> QueuedMessage {
    QueuedMessage {
        id: id.to_string(),
        segments: crate::protocol::text_segments(id),
        command: false,
        mode,
        state: QueuedMessageState::Waiting,
        failure: None,
        created_at: 1,
        wait: None,
    }
}

fn add(state: &AppState, ids: &[&str], mode: QueuedMode) {
    for id in ids {
        state
            .composer_add("s", message(id, mode), Vec::new())
            .unwrap();
    }
}

fn ids(state: &AppState) -> Vec<String> {
    state
        .queued_messages("s")
        .unwrap()
        .into_iter()
        .map(|message| message.id)
        .collect()
}

fn lost() -> QueuedMessageFailure {
    failure_of_notice("message_not_taken", Default::default(), "not taken")
}

/// Hands `id` over as an idle dispatch and has delivery write it under `ticket`.
fn written(state: &AppState, id: &str, ticket: u64) {
    state
        .composer_begin_send("s", id, How::Idle, false)
        .unwrap();
    state.composer_note_ticket(id, ticket);
    state.composer_outcome("s", ticket, Outcome::Written);
}

/// A message written from the queue and reported not carried out comes back to its place among
/// the messages that were next to it: after the one that was before it, else before the one
/// after it, else where it stood; and it comes back once, whatever is reported again.
#[test]
fn a_message_not_carried_out_goes_back_next_to_where_it_stood() {
    let (state, _dir) = state_with_session("composer-state-place");
    add(&state, &["a", "b", "c", "d"], QueuedMode::Manual);
    state
        .composer_update("s", "b", |m| {
            m.mode = QueuedMode::WhenIdle;
            Ok(())
        })
        .unwrap();
    written(&state, "b", 1);
    assert_eq!(ids(&state), ["a", "c", "d"]);
    state.composer_withdraw("s", "c", |_| true).unwrap();
    state.composer_move("s", "d", 0).unwrap();
    // `a` was before it and is still there.
    state.composer_returned_late("s", 1, Some(lost()));
    state.composer_returned_late("s", 1, Some(lost()));
    assert_eq!(ids(&state), ["d", "a", "b"]);

    // With the message before it gone, it goes before the one that was after it.
    let (state, _dir) = state_with_session("composer-state-place-after");
    add(&state, &["a", "b", "c"], QueuedMode::Manual);
    state
        .composer_update("s", "b", |m| {
            m.mode = QueuedMode::WhenIdle;
            Ok(())
        })
        .unwrap();
    written(&state, "b", 2);
    state.composer_withdraw("s", "a", |_| true).unwrap();
    state.composer_returned_late("s", 2, Some(lost()));
    assert_eq!(ids(&state), ["b", "c"]);

    // With both gone, where it stood, as far as the queue reaches.
    let (state, _dir) = state_with_session("composer-state-place-alone");
    add(&state, &["a", "b", "c"], QueuedMode::Manual);
    written(&state, "c", 3);
    state.composer_withdraw("s", "b", |_| true).unwrap();
    state.composer_withdraw("s", "a", |_| true).unwrap();
    state.composer_returned_late("s", 3, Some(lost()));
    assert_eq!(ids(&state), ["c"]);
}

/// The daemon's own dispatch takes the first waiting `when_idle` message, one per idle; one that
/// went back from delivery is manual and is never taken again, while the message behind it may
/// go in the same idle.
#[test]
fn the_idle_dispatch_takes_one_message_per_idle_and_never_a_returned_one() {
    let (state, _dir) = state_with_session("composer-state-dispatch");
    add(&state, &["manual"], QueuedMode::Manual);
    add(&state, &["first", "second", "third"], QueuedMode::WhenIdle);

    let taken = state.composer_take_idle("s").expect("the first one");
    assert_eq!(taken.id, "first");
    assert_eq!(taken.state, QueuedMessageState::Sending);
    assert!(state.composer_take_idle("s").is_none(), "one at a time");
    state.composer_note_ticket("first", 1);
    state.composer_outcome("s", 1, Outcome::Written);
    assert!(state.composer_take_idle("s").is_none(), "one per idle");

    // Reported not carried out in the same idle: the next may go, the returned one may not.
    state.composer_returned_late("s", 1, Some(lost()));
    let returned = state
        .queued_messages("s")
        .unwrap()
        .into_iter()
        .find(|message| message.id == "first")
        .unwrap();
    assert_eq!(returned.mode, QueuedMode::Manual);
    assert_eq!(returned.state, QueuedMessageState::Waiting);
    assert_eq!(state.composer_take_idle("s").unwrap().id, "second");
    state.composer_back("s", "second", None, None);

    // A new idle: still the second, never a manual message.
    state.composer_idle_over("s");
    assert_eq!(state.composer_take_idle("s").unwrap().id, "second");
    state.composer_note_ticket("second", 2);
    state.composer_outcome("s", 2, Outcome::Written);
    state.composer_idle_over("s");
    assert_eq!(state.composer_take_idle("s").unwrap().id, "third");
    state.composer_note_ticket("third", 3);
    state.composer_outcome("s", 3, Outcome::Written);
    state.composer_idle_over("s");
    assert!(
        state.composer_take_idle("s").is_none(),
        "only manual ones are left"
    );
    assert!(!state.composer_has_work("s"));
    assert_eq!(ids(&state), ["manual", "first"]);
}

#[test]
fn a_mode_change_before_idle_dispatch_wins_but_one_after_the_claim_is_refused() {
    let (state, _dir) = state_with_session("composer-state-idle-mode");
    add(&state, &["first", "next"], QueuedMode::WhenIdle);
    let make_manual = |id: &str| {
        state.composer_update("s", id, |message| {
            message.mode = QueuedMode::Manual;
            Ok(())
        })
    };

    assert!(state.composer_could_dispatch("s", true));
    make_manual("first").unwrap();
    let taken = state.composer_take_idle("s").unwrap();
    assert_eq!(taken.id, "next");
    assert_eq!(
        code_of(&make_manual("next").unwrap_err()),
        error_code::QUEUED_MESSAGE_SENDING
    );
    assert_eq!(
        state.queued_messages("s").unwrap(),
        [message("first", QueuedMode::Manual), taken]
    );

    state.composer_note_ticket("next", 1);
    state.composer_outcome("s", 1, Outcome::Written);
    let now = state
        .composer_begin_send("s", "first", How::Now, false)
        .unwrap();
    assert_eq!(now.mode, QueuedMode::Manual);
    assert_eq!(now.state, QueuedMessageState::Sending);
}

#[test]
fn a_failed_idle_claim_leaves_the_same_message_available_in_the_same_idle() {
    let (state, dir) = state_with_session("composer-state-idle-retry");
    add(&state, &["first", "next"], QueuedMode::WhenIdle);
    let waiting = state.queued_messages("s").unwrap();
    let connection = rusqlite::Connection::open(dir.join("octoboard.db")).unwrap();
    connection
        .execute_batch(
            "CREATE TRIGGER refuse_queue BEFORE INSERT ON queued_messages
             BEGIN SELECT RAISE(ABORT, 'refused'); END;",
        )
        .unwrap();
    assert!(state.composer_take_idle("s").is_none());
    assert_eq!(state.queued_messages("s").unwrap(), waiting);
    assert_eq!(state.store.load_queued_messages().unwrap()["s"], waiting);

    connection
        .execute_batch("DROP TRIGGER refuse_queue;")
        .unwrap();
    assert!(state.composer_could_dispatch("s", true));
    assert_eq!(state.composer_take_idle("s").unwrap().id, "first");
}

#[test]
fn a_late_add_cannot_recreate_an_archived_or_deleted_sessions_queue() {
    let (state, _dir) = state_with_session("composer-state-late-add");
    add(&state, &["old"], QueuedMode::Manual);
    let pending = message("late", QueuedMode::WhenIdle);
    let check_refusal = |expected| {
        let refused = state
            .composer_add("s", pending.clone(), Vec::new())
            .unwrap_err();
        assert_eq!(code_of(&refused), expected);
        assert!(state.queued_messages("s").unwrap().is_empty());
        assert!(!state
            .store
            .load_queued_messages()
            .unwrap()
            .contains_key("s"));
    };

    let mut session = state.session_record("s").unwrap();
    session.status = SessionStatus::Archived;
    state.save_session(&session).unwrap();
    state.composer_discard("s");
    check_refusal(error_code::SESSION_ARCHIVED);

    state.store.delete_session("s").unwrap();
    state.composer_forget("s");
    check_refusal(error_code::UNKNOWN_SESSION);
}

/// A report that the agent took the message after all takes back a message still as it came
/// back, and leaves one the user has changed since; a report of a ticket that is no queued
/// message's changes nothing.
#[test]
fn a_late_report_that_it_ran_takes_back_only_an_unchanged_message() {
    let (state, _dir) = state_with_session("composer-state-ran");
    add(&state, &["a", "b"], QueuedMode::WhenIdle);
    written(&state, "a", 1);
    state.composer_returned_late("s", 1, Some(lost()));
    assert_eq!(ids(&state), ["a", "b"]);
    state.composer_returned_late("s", 1, None);
    assert_eq!(ids(&state), ["b"], "unchanged, it leaves");
    state.composer_returned_late("s", 1, None);
    assert_eq!(ids(&state), ["b"]);

    state.composer_idle_over("s");
    written(&state, "b", 2);
    state.composer_returned_late("s", 2, Some(lost()));
    state
        .composer_update("s", "b", |m| {
            m.segments = crate::protocol::text_segments("changed");
            Ok(())
        })
        .unwrap();
    state.composer_returned_late("s", 2, None);
    assert_eq!(ids(&state), ["b"], "changed, it stays");

    // Nothing for tickets that no message owns.
    state.composer_outcome("s", 99, Outcome::Written);
    state.composer_outcome("s", 99, Outcome::Back(lost()));
    state.composer_returned_late("s", 99, Some(lost()));
    assert_eq!(ids(&state), ["b"]);
}

/// What delivery held and then lost is put back to waiting, with no failure; what it still
/// holds, and what only waits for a resumed session, is left.
#[test]
fn a_reconcile_puts_back_what_delivery_no_longer_holds() {
    let (state, _dir) = state_with_session("composer-state-reconcile");
    add(&state, &["held", "lost", "resuming"], QueuedMode::Manual);
    for (id, ticket) in [("held", 1), ("lost", 2)] {
        state.composer_begin_send("s", id, How::Now, false).unwrap();
        state.composer_note_ticket(id, ticket);
    }
    state
        .composer_begin_send("s", "resuming", How::Now, true)
        .unwrap();
    state.composer_reconcile("s", |ticket| ticket == 1);
    let by_id = |id: &str| {
        state
            .queued_messages("s")
            .unwrap()
            .into_iter()
            .find(|message| message.id == id)
            .unwrap()
    };
    assert_eq!(by_id("held").state, QueuedMessageState::Sending);
    assert_eq!(by_id("lost").state, QueuedMessageState::Waiting);
    assert_eq!(by_id("lost").failure, None);
    assert_eq!(by_id("resuming").state, QueuedMessageState::Sending);
    assert!(state.composer_has_work("s"), "the resume is waited for");
    let taken = state.composer_take_after_resume("s");
    assert_eq!(taken.len(), 1);
    assert_eq!(taken[0].id, "resuming");
    assert!(!state.composer_has_work("s"));
}

/// A message being handed over cannot be changed, moved aside as waiting, or begun again; one
/// refused is told so by its code and the ids it names.
#[test]
fn a_message_being_handed_over_is_refused_every_change() {
    let (state, _dir) = state_with_session("composer-state-sending");
    add(&state, &["a"], QueuedMode::Manual);
    state
        .composer_begin_send("s", "a", How::Now, false)
        .unwrap();
    let refused = state
        .composer_begin_send("s", "a", How::Now, false)
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_SENDING);
    let refused = state.composer_update("s", "a", |_| Ok(())).unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_SENDING);
    let refused = state.composer_move("s", "nope", 0).unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_NOT_FOUND);
    let refused = state
        .composer_begin_send("other", "a", How::Now, false)
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_NOT_FOUND);
}

/// Each change is broadcast as the whole queue, one that changes nothing is not, and the
/// session's queue that has emptied is broadcast empty.
#[test]
fn every_change_to_a_queue_is_broadcast_whole() {
    let (state, _dir) = state_with_session("composer-state-broadcast");
    let mut events = state.subscribe();
    let mut seen = || {
        let mut queues = Vec::new();
        while let Ok(event) = events.try_recv() {
            if let Event::SessionMessageQueue { session, messages } = event {
                assert_eq!(session, "s");
                queues.push(messages.into_iter().map(|m| m.id).collect::<Vec<_>>());
            }
        }
        queues
    };
    add(&state, &["a", "b"], QueuedMode::Manual);
    assert_eq!(seen(), [vec!["a"], vec!["a", "b"]]);
    state.composer_move("s", "b", 0).unwrap();
    assert_eq!(seen(), [vec!["b", "a"]]);
    state.composer_move("s", "b", 0).unwrap();
    assert!(seen().is_empty(), "nothing changed, nothing broadcast");
    state.composer_withdraw("s", "b", |_| true).unwrap();
    state.composer_withdraw("s", "a", |_| true).unwrap();
    assert_eq!(seen(), [vec!["a"], Vec::<&str>::new()]);
}

/// What an archive hands back for a message is its text in order, each image as its path where
/// it stands and each file as it is written.
#[test]
fn what_an_archive_hands_back_is_the_message_in_order_with_its_paths() {
    use crate::protocol::MessageSegment;
    let text = |text: &str| MessageSegment::Text {
        text: text.to_string(),
    };
    let with = |segments: Vec<MessageSegment>| QueuedMessage {
        segments,
        ..message("m", QueuedMode::Manual)
    };
    assert_eq!(content_of(&with(vec![text("t")])), "t");
    assert_eq!(
        content_of(&with(vec![
            text("see "),
            MessageSegment::Image {
                path: "/i.png".to_string()
            },
            text(" and "),
            MessageSegment::File {
                path: "my f".to_string()
            },
        ])),
        "see /i.png and 'my f'"
    );
}

/// A stored message the store leaves out at load, its segments unreadable, keeps its row and the
/// files its own create moved in across a write of its session's queue: a build that reads it may
/// load it again.
#[test]
fn a_message_left_out_at_load_keeps_its_row_and_files_across_a_write() {
    let (state, _dir) = state_with_session("composer-state-left-out");
    let pasted = state.composer_dir("s").join("pasted");
    std::fs::create_dir_all(&pasted).unwrap();
    let file = |name: &str| {
        let path = pasted.join(name);
        std::fs::write(&path, "x").unwrap();
        path.to_string_lossy().into_owned()
    };
    let (spoilt, kept) = (file("paste-1.png"), file("paste-2.png"));
    let owned = HashMap::from([
        ("a".to_string(), vec![spoilt.clone()]),
        ("b".to_string(), vec![kept.clone()]),
    ]);
    let with_image = |id: &str, path: &str| QueuedMessage {
        segments: vec![crate::protocol::MessageSegment::Image {
            path: path.to_string(),
        }],
        ..message(id, QueuedMode::Manual)
    };
    state
        .store
        .replace_queued_messages_owning(
            "s",
            &[with_image("a", &spoilt), with_image("b", &kept)],
            &owned,
        )
        .unwrap();
    state.store.spoil_queued_segments("a").unwrap();
    assert_eq!(ids(&state), ["b"]);
    let (_, removable) = state.composer_withdraw("s", "b", |_| true).unwrap();
    assert_eq!(removable, [kept]);
    add(&state, &["c"], QueuedMode::Manual);
    assert_eq!(ids(&state), ["c"]);
    assert!(Path::new(&spoilt).exists());
    let stored = state.store.load_queued_owned().unwrap();
    assert_eq!(
        stored
            .get("a")
            .map(|(session, paths)| (session.as_str(), paths.as_slice())),
        Some(("s", &[spoilt][..]))
    );
}

/// Discarding an archived session's queue drops the rows the store left out at load as well, a
/// queue of none of this build's messages included.
#[test]
fn discarding_a_queue_drops_the_rows_left_out_at_load() {
    let (state, _dir) = state_with_session("composer-state-discard-left-out");
    let owned = HashMap::from([(
        "a".to_string(),
        vec!["/composer/s/pasted/a.png".to_string()],
    )]);
    state
        .store
        .replace_queued_messages_owning("s", &[message("a", QueuedMode::Manual)], &owned)
        .unwrap();
    state.store.spoil_queued_segments("a").unwrap();
    assert!(ids(&state).is_empty());
    assert!(state.store.load_queued_owned().unwrap().contains_key("a"));
    state.composer_discard("s");
    assert!(state.store.load_queued_owned().unwrap().is_empty());
}

/// A session's queue and what is held for it go with the session, files and all.
#[test]
fn forgetting_a_session_drops_its_queue_and_its_directory() {
    let (state, _dir) = state_with_session("composer-state-forget");
    add(&state, &["a"], QueuedMode::Manual);
    let directory = state.composer_dir("s");
    std::fs::create_dir_all(directory.join("pasted")).unwrap();
    std::fs::write(directory.join("pasted/paste-1.png"), "x").unwrap();
    state.composer_forget("s");
    assert!(ids(&state).is_empty());
    assert!(!directory.exists());
    // A session that never had a directory is forgotten all the same.
    state.composer_forget("s");
}

fn ids_of(state: &AppState, session: &str) -> Vec<String> {
    state
        .queued_messages(session)
        .unwrap()
        .into_iter()
        .map(|message| message.id)
        .collect()
}

/// A transfer takes the message off its queue and puts the new one at the end of the target's, in
/// the mode the message has now, both queues stored and broadcast whole, the new message owning
/// the copies it names and the source's own files answered for removal.
#[test]
fn a_transfer_moves_the_message_to_the_end_of_the_target_queue_storing_and_broadcasting_both() {
    let (state, dir) = state_with_session("composer-state-transfer");
    insert_record(&state, &dir, "t", SessionStatus::Interrupted);
    let owned = "/composer/s/pasted/a.png".to_string();
    let mut with_image = message("a", QueuedMode::Manual);
    with_image.segments = vec![crate::protocol::MessageSegment::Image {
        path: owned.clone(),
    }];
    state
        .composer_add("s", with_image, vec![owned.clone()])
        .unwrap();
    add(&state, &["b"], QueuedMode::Manual);
    state
        .composer_add("t", message("there", QueuedMode::Manual), Vec::new())
        .unwrap();
    let read = state
        .queued_messages("s")
        .unwrap()
        .into_iter()
        .find(|message| message.id == "a")
        .unwrap();
    // The mode changed after the read is the mode the copy takes.
    state
        .composer_update("s", "a", |m| {
            m.mode = QueuedMode::WhenIdle;
            Ok(())
        })
        .unwrap();
    let mut events = state.subscribe();
    let copy = "/composer/t/pasted/a.png".to_string();
    let mut sent = message("new", QueuedMode::Manual);
    sent.segments = vec![crate::protocol::MessageSegment::Image { path: copy.clone() }];

    let removable = state
        .composer_transfer("s", &read, "t", sent, vec![copy.clone()], |_| true)
        .unwrap();
    assert_eq!(removable, std::slice::from_ref(&owned));
    assert_eq!(ids(&state), ["b"]);
    assert_eq!(ids_of(&state, "t"), ["there", "new"]);
    assert_eq!(
        state.queued_messages("t").unwrap()[1].mode,
        QueuedMode::WhenIdle
    );

    let mut broadcast = std::collections::HashMap::new();
    while let Ok(event) = events.try_recv() {
        if let Event::SessionMessageQueue { session, messages } = event {
            broadcast.insert(
                session,
                messages.into_iter().map(|m| m.id).collect::<Vec<_>>(),
            );
        }
    }
    assert_eq!(broadcast["s"], ["b"]);
    assert_eq!(broadcast["t"], ["there", "new"]);

    let stored = state.store.load_queued_messages().unwrap();
    let stored_ids = |session: &str| {
        stored
            .get(session)
            .map(|queue| queue.iter().map(|m| m.id.clone()).collect::<Vec<_>>())
            .unwrap_or_default()
    };
    assert_eq!(stored_ids("s"), ["b"]);
    assert_eq!(stored_ids("t"), ["there", "new"]);

    // The target's message owns its copy: withdrawing it there answers the copy for removal.
    let (_, removable) = state.composer_withdraw("t", "new", |_| true).unwrap();
    assert_eq!(removable, [copy]);
}

/// A message whose content changed since the caller read it is refused as not found, and a
/// message being handed over as sending; nothing is changed for either.
#[test]
fn a_transfer_of_a_changed_or_sending_message_is_refused_and_changes_nothing() {
    let (state, dir) = state_with_session("composer-state-transfer-refused");
    insert_record(&state, &dir, "t", SessionStatus::Interrupted);
    add(&state, &["a", "b"], QueuedMode::Manual);
    let read = state.queued_messages("s").unwrap()[0].clone();
    state
        .composer_update("s", "a", |m| {
            m.segments = crate::protocol::text_segments("edited");
            Ok(())
        })
        .unwrap();
    let refused = state
        .composer_transfer(
            "s",
            &read,
            "t",
            message("new", QueuedMode::Manual),
            Vec::new(),
            |_| true,
        )
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_NOT_FOUND);
    assert_eq!(ids(&state), ["a", "b"]);
    assert!(ids_of(&state, "t").is_empty());

    let read = state.queued_messages("s").unwrap()[1].clone();
    state
        .composer_begin_send("s", "b", How::Idle, false)
        .unwrap();
    let refused = state
        .composer_transfer(
            "s",
            &read,
            "t",
            message("new", QueuedMode::Manual),
            Vec::new(),
            |_| true,
        )
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_SENDING);
    assert_eq!(ids(&state), ["a", "b"]);
    assert!(ids_of(&state, "t").is_empty());

    let gone = message("gone", QueuedMode::Manual);
    let refused = state
        .composer_transfer(
            "s",
            &gone,
            "t",
            message("new", QueuedMode::Manual),
            Vec::new(),
            |_| true,
        )
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::QUEUED_MESSAGE_NOT_FOUND);
}

/// A full target queue refuses the transfer: nothing moves, and the message keeps owning its
/// files, which a later withdrawal still answers.
#[test]
fn a_transfer_to_a_full_queue_is_refused_and_the_message_keeps_its_files() {
    let (state, dir) = state_with_session("composer-state-transfer-full");
    insert_record(&state, &dir, "t", SessionStatus::Interrupted);
    let owned = "/composer/s/pasted/a.png".to_string();
    let mut with_image = message("a", QueuedMode::Manual);
    with_image.segments = vec![crate::protocol::MessageSegment::Image {
        path: owned.clone(),
    }];
    state
        .composer_add("s", with_image.clone(), vec![owned.clone()])
        .unwrap();
    for n in 0..MAX_QUEUED {
        state
            .composer_add(
                "t",
                message(&format!("t{n}"), QueuedMode::Manual),
                Vec::new(),
            )
            .unwrap();
    }
    let refused = state
        .composer_transfer(
            "s",
            &with_image,
            "t",
            message("new", QueuedMode::Manual),
            Vec::new(),
            |_| true,
        )
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::LIMIT_EXCEEDED);
    assert_eq!(ids(&state), ["a"]);
    assert_eq!(ids_of(&state, "t").len(), MAX_QUEUED);
    let (_, removable) = state.composer_withdraw("s", "a", |_| true).unwrap();
    assert_eq!(removable, [owned]);
}

/// Either session archived or deleted after the caller looked refuses the swap where it happens,
/// with nothing changed in either queue.
#[test]
fn a_transfer_checks_both_sessions_again_where_it_swaps() {
    let (state, dir) = state_with_session("composer-state-transfer-recheck");
    insert_record(&state, &dir, "t", SessionStatus::Interrupted);
    add(&state, &["a"], QueuedMode::Manual);
    let read = state.queued_messages("s").unwrap()[0].clone();
    let transfer = |state: &AppState| {
        state
            .composer_transfer(
                "s",
                &read,
                "t",
                message("new", QueuedMode::Manual),
                Vec::new(),
                |_| true,
            )
            .unwrap_err()
    };
    let mut target = state.session_record("t").unwrap();
    target.status = SessionStatus::Archived;
    state.save_session(&target).unwrap();
    assert_eq!(code_of(&transfer(&state)), error_code::SESSION_ARCHIVED);
    target.status = SessionStatus::Interrupted;
    state.save_session(&target).unwrap();

    state.store.delete_session("t").unwrap();
    assert_eq!(code_of(&transfer(&state)), error_code::UNKNOWN_SESSION);
    assert_eq!(ids(&state), ["a"]);
    assert!(ids_of(&state, "t").is_empty());

    // A source archived meanwhile is refused as that, whatever its queue held.
    insert_record(&state, &dir, "t", SessionStatus::Interrupted);
    let mut source = state.session_record("s").unwrap();
    source.status = SessionStatus::Archived;
    state.save_session(&source).unwrap();
    assert_eq!(code_of(&transfer(&state)), error_code::SESSION_ARCHIVED);
}

/// A message delivery reported not carried out comes back to a queue that filled up meanwhile,
/// past its bound: its row is the only place a window says it did not go, so it is never
/// dropped, and a notice of it says it is back in the queue.
#[test]
fn a_message_not_carried_out_comes_back_to_a_full_queue() {
    let (state, _dir) = state_with_session("composer-state-back-full");
    add(&state, &["sent"], QueuedMode::Manual);
    written(&state, "sent", 7);
    let others: Vec<String> = (0..MAX_QUEUED).map(|n| format!("m{n}")).collect();
    let others: Vec<&str> = others.iter().map(String::as_str).collect();
    add(&state, &others, QueuedMode::Manual);
    assert!(state.composer_owns_ticket(7));
    state.composer_logical_not_carried_out(
        "s",
        "launch:7",
        Some(&crate::protocol::Notice::new(
            crate::protocol::notice_code::MESSAGE_NOT_TAKEN,
            "not taken",
            &[],
        )),
    );
    let queue = state.queued_messages("s").unwrap();
    assert_eq!(queue.len(), MAX_QUEUED + 1);
    let back = queue
        .iter()
        .find(|message| message.id == "sent")
        .expect("put back");
    assert_eq!(back.failure.as_ref().unwrap().code, "message_not_taken");
    assert!(state.composer_marked("s", "sent"));
    assert!(!state.composer_marked("s", "m0"));
}

/// Only a message delivery took from a composer queue is the composer's: another sender's is
/// not.
#[test]
fn only_a_composer_ticket_is_owned() {
    let (state, _dir) = state_with_session("composer-state-owns");
    add(&state, &["a"], QueuedMode::Manual);
    written(&state, "a", 3);
    assert!(state.composer_owns_ticket(3));
    assert!(!state.composer_owns_ticket(4));
}

/// A refusal told of a message delivery wrote and queued again (it left the queue as written)
/// puts it back as one not carried out, with the refusal as its failure.
#[test]
fn a_refusal_of_a_message_written_already_puts_it_back() {
    let (state, _dir) = state_with_session("composer-state-refused-again");
    add(&state, &["a"], QueuedMode::WhenIdle);
    written(&state, "a", 5);
    assert!(ids(&state).is_empty());
    let refused = QueuedMessageFailure {
        kind: crate::protocol::QueuedMessageFailureKind::Refused,
        ..failure_of_notice("message_refused", Default::default(), "refused")
    };
    state.composer_outcome("s", 5, Outcome::Back(refused));
    let queue = state.queued_messages("s").unwrap();
    assert_eq!(queue.len(), 1);
    assert_eq!(queue[0].mode, QueuedMode::Manual);
    let failure = queue[0].failure.as_ref().expect("a failure");
    assert_eq!(failure.code, "message_refused");
    assert_eq!(
        failure.kind,
        crate::protocol::QueuedMessageFailureKind::Refused
    );
}

/// What the queue says of a message told of as not carried out is whether its row was marked back
/// by that very report, which a notice of it repeats (`Notice::back_in_queue`): a row put back
/// once is not put back a second time, nor is one the queue does not know, nor one kept for a
/// ticket it has not been given yet (placed only once it is, after its notice went out unmarked);
/// a report that the message ran after all marks nothing.
#[test]
fn the_queue_says_a_message_is_back_only_where_a_report_marked_its_row() {
    let (state, _dir) = state_with_session("composer-state-says-back");
    let refused = || QueuedMessageFailure {
        kind: crate::protocol::QueuedMessageFailureKind::Refused,
        ..failure_of_notice("message_refused", Default::default(), "refused")
    };

    // Refused as it was handed over: the row is marked back once.
    add(&state, &["a"], QueuedMode::WhenIdle);
    state
        .composer_begin_send("s", "a", How::Idle, false)
        .unwrap();
    state.composer_note_ticket("a", 1);
    assert!(state.composer_outcome("s", 1, Outcome::Back(refused())));
    assert!(state.composer_marked("s", "a"));
    assert!(
        !state.composer_outcome("s", 1, Outcome::Back(refused())),
        "already back"
    );

    // Written, it leaves the queue and marks nothing; refused after it was written, the report
    // marks the row once.
    add(&state, &["b"], QueuedMode::WhenIdle);
    state
        .composer_begin_send("s", "b", How::Idle, false)
        .unwrap();
    state.composer_note_ticket("b", 2);
    assert!(!state.composer_outcome("s", 2, Outcome::Written));
    assert!(!state.composer_marked("s", "b"));
    assert!(state.composer_outcome("s", 2, Outcome::Back(refused())));
    assert!(state.composer_marked("s", "b"));
    assert!(
        !state.composer_outcome("s", 2, Outcome::Back(refused())),
        "already back"
    );
    assert!(!state.composer_returned_late("s", 2, Some(lost())), "again");

    // A ticket the queue has never been given is kept for it, and marks nothing yet.
    assert!(!state.composer_outcome("s", 9, Outcome::Back(refused())));
    assert!(!state.composer_not_carried_out("s", 9, lost()));

    // Not carried out after being written: marked once.
    add(&state, &["c"], QueuedMode::WhenIdle);
    written(&state, "c", 3);
    assert!(state.composer_not_carried_out("s", 3, lost()));
    assert!(state.composer_marked("s", "c"));
    assert!(!state.composer_not_carried_out("s", 3, lost()), "again");

    // A report that it ran after all takes the row out and marks nothing.
    add(&state, &["d"], QueuedMode::WhenIdle);
    written(&state, "d", 4);
    assert!(state.composer_not_carried_out("s", 4, lost()));
    assert!(!state.composer_returned_late("s", 4, None));
    assert!(!ids(&state).contains(&"d".to_string()));
}

/// The same said for a message told of by the identity it was written under: only a composer's
/// message that is marked back says so. One that is no composer's, one with no identity that
/// parses, and one the agent reported taking after all say nothing of the kind.
#[test]
fn a_message_told_of_by_its_identity_is_back_only_where_a_composers_row_was_marked() {
    let (state, _dir) = state_with_session("composer-state-says-back-logical");
    let notice = crate::protocol::Notice::new(
        crate::protocol::notice_code::MESSAGE_NOT_TAKEN,
        "not taken",
        &[],
    );
    add(&state, &["a", "b"], QueuedMode::WhenIdle);
    written(&state, "a", 1);
    written(&state, "b", 2);

    assert!(
        !state.composer_logical_not_carried_out("s", "launch:77", Some(&notice)),
        "not a composer's ticket"
    );
    assert!(
        !state.composer_logical_not_carried_out("s", "not a logical id", Some(&notice)),
        "no ticket in it"
    );
    assert!(!state.composer_marked("s", "a"));
    assert!(state.composer_logical_not_carried_out("s", "launch:1", Some(&notice)));
    assert!(state.composer_marked("s", "a"));
    assert!(
        !state.composer_logical_not_carried_out("s", "launch:1", Some(&notice)),
        "already back"
    );
    assert!(
        !state.composer_logical_not_carried_out("s", "launch:2", None),
        "ran after all"
    );
    assert!(!state.composer_marked("s", "b"));
}

/// A message the agent left unsent is said to be back in the queue (`composer_forget_unsent`)
/// only once its row was marked back by the report; a ticket whose row was never put back, or
/// none noted at all, says no.
#[test]
fn a_message_left_unsent_is_said_to_be_back_only_where_its_row_is() {
    let (state, _dir) = state_with_session("composer-state-unsent-back");
    assert!(!state.composer_forget_unsent("s", 1), "none noted");

    add(&state, &["a"], QueuedMode::WhenIdle);
    written(&state, "a", 1);
    state.composer_note_unsent("s", 1);
    assert!(
        !state.composer_forget_unsent("s", 1),
        "written, and not put back"
    );

    add(&state, &["b"], QueuedMode::WhenIdle);
    written(&state, "b", 2);
    assert!(state.composer_not_carried_out("s", 2, lost()));
    state.composer_note_unsent("s", 2);
    assert!(
        !state.composer_forget_unsent("s", 1),
        "not another message's: its note stands"
    );
    assert!(state.composer_forget_unsent("s", 2));
    assert!(!state.composer_forget_unsent("s", 2), "once");

    // A ticket the queue does not know says no.
    state.composer_note_unsent("s", 40);
    assert!(!state.composer_forget_unsent("s", 40));
}

/// A prompt that tells a message left unsent sent takes out of the queue only that message's row:
/// where the session noted another one as left unsent since, neither row leaves for it.
#[test]
fn a_message_told_sent_after_all_takes_out_only_its_own_row() {
    let (state, _dir) = state_with_session("composer-state-unsent-sent-own");
    add(&state, &["a", "b"], QueuedMode::WhenIdle);
    written(&state, "a", 1);
    assert!(state.composer_not_carried_out("s", 1, lost()));
    state.composer_note_unsent("s", 1);
    written(&state, "b", 2);
    assert!(state.composer_not_carried_out("s", 2, lost()));
    // Another message's outcome lands between the session's decision for "a" and the call.
    state.composer_note_unsent("s", 2);
    let rows = |state: &AppState| -> Vec<String> {
        state
            .queued_messages("s")
            .unwrap()
            .into_iter()
            .map(|message| message.id)
            .collect()
    };

    state.composer_unsent_sent("s", 1);
    assert_eq!(rows(&state), ["a", "b"], "neither row leaves");
    state.composer_unsent_sent("s", 2);
    assert_eq!(rows(&state), ["a"], "the one noted leaves");
    state.composer_unsent_sent("s", 2);
    assert_eq!(rows(&state), ["a"], "once");
}

/// A message left unsent is said to be back in the queue only while the queue still holds its row
/// as it was put back: not once the user withdrew it or edited it.
#[test]
fn a_message_left_unsent_is_not_said_to_be_back_once_its_row_is_gone_or_changed() {
    for way in ["standing", "withdrawn", "edited"] {
        let (state, _dir) = state_with_session(&format!("composer-state-unsent-{way}"));
        add(&state, &["a"], QueuedMode::WhenIdle);
        written(&state, "a", 1);
        assert!(state.composer_not_carried_out("s", 1, lost()));
        state.composer_note_unsent("s", 1);
        match way {
            "withdrawn" => {
                state.composer_withdraw("s", "a", |_| true).unwrap();
            }
            "edited" => state
                .composer_update("s", "a", |message| {
                    message.segments = crate::protocol::text_segments("changed");
                    Ok(())
                })
                .unwrap(),
            _ => {}
        }
        assert_eq!(
            state.composer_forget_unsent("s", 1),
            way == "standing",
            "{way}"
        );
    }
}

/// A message of the composer queue that delivery queued again under a new ticket is told sent
/// after all under that ticket as under the one it was first written with: the row of the message
/// the session noted as left unsent leaves, through the followed chain.
#[test]
fn a_message_queued_again_is_told_sent_after_all_by_its_new_ticket() {
    let (state, _dir) = state_with_session("composer-state-unsent-sent-again");
    add(&state, &["a", "b"], QueuedMode::WhenIdle);
    let first = state.outbox.push("s", "a").unwrap();
    state.outbox.mark_composer(first);
    state.outbox.note_latest("s", first, "a", false, false);
    state
        .composer_begin_send("s", "a", How::Idle, false)
        .unwrap();
    state.composer_note_ticket("a", first);
    state.composer_outcome("s", first, Outcome::Written);
    assert!(state.outbox.redeliver("s", &format!("launch:{first}")));
    let again = (first + 1..first + 64)
        .find(|ticket| state.outbox.is_queued("s", *ticket))
        .expect("queued again under a new ticket");
    assert!(state.composer_not_carried_out("s", again, lost()));
    state.composer_note_unsent("s", again);

    // Another message's ticket is not this one's.
    state.composer_unsent_sent("s", first + 1000);
    assert!(ids(&state).contains(&"a".to_string()), "still back");
    state.composer_unsent_sent("s", again);
    assert_eq!(ids(&state), ["b"]);
}
