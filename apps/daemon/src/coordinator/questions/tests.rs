use super::*;
use crate::coordinator::handle;
use crate::coordinator::test_support::{console, console_workdir_in};
use crate::protocol::{AgentId, RequestBody, SessionKind, SessionStatus};
use crate::test_support::{bare_session, code_of, output_containing, test_question_set};

/// A console session `owner` of agent `agent` that has the unanswered set `set`, running as a
/// stand-in when `running`.
fn asked_state(
    name: &str,
    agent: AgentId,
    running: bool,
) -> (
    Arc<AppState>,
    crate::test_support::ScratchDir,
    crate::test_support::StandIn,
) {
    let (state, dir) = crate::test_support::app_state(name);
    let workdir = console_workdir_in(&dir);
    state
        .store
        .insert_console(&console(AgentId::CLAUDE, &workdir))
        .unwrap();
    let mut session = bare_session("owner", SessionKind::Console);
    session.agent = agent;
    state.store.insert_session(&session).unwrap();
    let live = crate::test_support::idle_stand_in_of("owner", agent);
    if running {
        state.register_live(live.clone());
        crate::session::spawn_reader_thread(live.clone(), 8 * 1024);
    }
    state
        .store
        .replace_question_set(&test_question_set("set", "owner", 1))
        .unwrap();
    (state, dir, live)
}

fn answers() -> serde_json::Value {
    serde_json::json!({ "q": "a", "q_note": "Because" })
}

/// The ids of the pending set of each upsert of `owner` received so far.
fn pending_ids(
    events: &mut tokio::sync::broadcast::Receiver<Event>,
) -> Vec<Option<(String, Option<SessionStatus>, SessionStatus)>> {
    let mut seen = Vec::new();
    while let Ok(event) = events.try_recv() {
        if let Event::SessionUpserted { session } = event {
            if session.id == "owner" {
                seen.push(
                    session
                        .pending_question_set
                        .map(|pending| (pending.id, pending.status_beneath, session.status)),
                );
            }
        }
    }
    seen
}

/// Asking stores the set under a new id and publishes the session with it, which is what shows the
/// hand; asking again replaces the set, names the one it replaced and leaves the other session's
/// own alone.
#[tokio::test]
async fn asking_publishes_the_session_and_asking_again_replaces_the_set() {
    let (state, _dir, _live) = asked_state("ask-replaces", AgentId::CLAUDE, false);
    state
        .store
        .insert_session(&bare_session("other", SessionKind::Console))
        .unwrap();
    let content = test_question_set("x", "owner", 0).content;
    let mut events = state.subscribe();

    let first = ask(&state, "owner", content.clone(), Default::default()).unwrap();
    assert_eq!(first.replaced.as_deref(), Some("set"));
    let second = ask(&state, "owner", content.clone(), Default::default()).unwrap();
    assert_eq!(second.replaced.as_deref(), Some(first.id.as_str()));
    ask(&state, "other", content, Default::default()).unwrap();

    let published = pending_ids(&mut events);
    assert_eq!(published.len(), 2);
    assert_eq!(published[0].as_ref().unwrap().0, first.id);
    assert_eq!(published[1].as_ref().unwrap().0, second.id);
    assert_eq!(state.pending_question_set_id("owner"), Some(second.id));
    assert!(state.store.question_set("set").unwrap().is_none());
}

/// An archived session cannot ask, in words.
#[tokio::test]
async fn an_archived_session_cannot_ask() {
    let (state, _dir, _live) = asked_state("ask-archived", AgentId::CLAUDE, false);
    state.store.archive_session("owner", 9, None).unwrap();
    let error = ask(
        &state,
        "owner",
        test_question_set("x", "owner", 0).content,
        Default::default(),
    )
    .err()
    .expect("archived");
    assert!(error.to_string().contains("archived"), "{error}");
}

/// The card's read answers the set a session has, or none, and a session that is not there is
/// unknown.
#[tokio::test]
async fn the_read_answers_the_set_or_none() {
    let (state, _dir, _live) = asked_state("read-set", AgentId::CLAUDE, false);
    state
        .store
        .insert_session(&bare_session("quiet", SessionKind::Console))
        .unwrap();
    let ask_for = |session: &str| {
        handle(
            &state,
            Some("r1".to_string()),
            RequestBody::GetQuestionSet {
                session: session.to_string(),
            },
        )
    };
    match ask_for("owner").await.unwrap() {
        Some(Event::QuestionSet {
            id,
            session,
            question_set,
        }) => {
            assert_eq!(id.as_deref(), Some("r1"));
            assert_eq!(session, "owner");
            assert_eq!(question_set.unwrap().id, "set");
        }
        other => panic!("{other:?}"),
    }
    assert!(matches!(
        ask_for("quiet").await.unwrap(),
        Some(Event::QuestionSet {
            question_set: None,
            ..
        })
    ));
    let refused = ask_for("nobody").await.expect_err("no such session");
    assert_eq!(code_of(&refused), error_code::UNKNOWN_SESSION);
}

/// A submission writes one message, headed by the set's id and holding the answers as lines, into
/// the session that asked, deletes the set and publishes the session without it; a second one is
/// refused as an unknown set and writes nothing.
#[tokio::test]
async fn an_answered_set_is_delivered_once_and_withdrawn() {
    let (state, _dir, live) = asked_state("answer-once", AgentId::CLAUDE, true);
    let mut events = state.subscribe();

    submit_question_set(&state, "set", answers(), Default::default())
        .await
        .unwrap();

    let heard = output_containing(&live, "q_note: Because");
    assert!(
        heard.contains("Questions card answers — question set set"),
        "{heard}"
    );
    assert!(heard.contains("q: a"), "{heard}");
    assert!(state.store.question_set("set").unwrap().is_none());
    assert_eq!(pending_ids(&mut events), [None]);
    let writes = live.input_writes();

    let refused = submit_question_set(&state, "set", answers(), Default::default())
        .await
        .expect_err("answered already");
    assert_eq!(code_of(&refused), error_code::UNKNOWN_QUESTION_SET);
    assert_eq!(live.input_writes(), writes);
}

/// Answers that are not the set's fields, or break its rules, are refused before the set is marked:
/// nothing is written or published, and a right answer still goes.
#[tokio::test]
async fn answers_that_do_not_fit_the_questions_are_refused_unmarked() {
    let (state, _dir, live) = asked_state("answer-invalid", AgentId::CLAUDE, true);
    let mut events = state.subscribe();
    for data in [
        serde_json::json!({}),
        serde_json::json!({ "q": "zzz" }),
        serde_json::json!({ "q": "__other__" }),
        serde_json::json!({ "q": "a", "q_answer": "hidden" }),
        serde_json::json!({ "nope": "x" }),
        serde_json::json!(["a"]),
    ] {
        let refused = submit_question_set(&state, "set", data.clone(), Default::default())
            .await
            .expect_err(&data.to_string());
        assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST, "{data}");
    }
    assert_eq!(live.input_writes(), 0);
    assert!(pending_ids(&mut events).is_empty());
    submit_question_set(&state, "set", answers(), Default::default())
        .await
        .expect("a valid one still goes");
}

/// A set that is not there is unknown, and one whose answers are being delivered refuses another
/// submission without touching it.
#[tokio::test]
async fn an_unknown_set_and_one_being_delivered_are_refused() {
    let (state, _dir, live) = asked_state("answer-refusals", AgentId::CLAUDE, true);
    let refused = submit_question_set(&state, "nope", answers(), Default::default())
        .await
        .expect_err("unknown");
    assert_eq!(code_of(&refused), error_code::UNKNOWN_QUESTION_SET);

    state.store.mark_question_set_submitting("set").unwrap();
    let refused = submit_question_set(&state, "set", answers(), Default::default())
        .await
        .expect_err("being delivered");
    assert_eq!(
        code_of(&refused),
        error_code::QUESTION_SET_ALREADY_SUBMITTED
    );
    assert_eq!(live.input_writes(), 0);
    assert!(state.store.question_set("set").unwrap().is_some());
}

/// Of several answers racing for one set exactly one is delivered, and every other is refused.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_answers_deliver_one_message() {
    const RACERS: usize = 4;
    let (state, _dir, live) = asked_state("answer-race", AgentId::CLAUDE, true);
    let start = Arc::new(tokio::sync::Barrier::new(RACERS));
    let racers: Vec<_> = (0..RACERS)
        .map(|n| {
            let (state, start) = (state.clone(), start.clone());
            tokio::spawn(async move {
                start.wait().await;
                submit_question_set(
                    &state,
                    "set",
                    serde_json::json!({ "q": "a", "q_note": format!("racer{n}") }),
                    Default::default(),
                )
                .await
            })
        })
        .collect();
    let mut results = Vec::new();
    for racer in racers {
        results.push(racer.await.unwrap());
    }
    let (delivered, refused): (Vec<_>, Vec<_>) = results.iter().partition(|result| result.is_ok());
    assert_eq!(
        (delivered.len(), refused.len()),
        (1, RACERS - 1),
        "{results:?}"
    );
    for refusal in refused {
        let code = code_of(refusal.as_ref().unwrap_err());
        assert!(
            code == error_code::QUESTION_SET_ALREADY_SUBMITTED
                || code == error_code::UNKNOWN_QUESTION_SET,
            "{code:?}"
        );
    }
    let heard = output_containing(&live, "q_note: racer");
    assert_eq!(
        heard.matches("Questions card answers").count(),
        1,
        "{heard}"
    );
}

/// A delivery that certainly failed (the session is not running) keeps the set, takes the mark off
/// and publishes nothing, so the user can answer again once the session runs.
#[tokio::test]
async fn a_certain_failure_keeps_the_set_for_another_try() {
    let (state, _dir, live) = asked_state("answer-retry", AgentId::CLAUDE, false);
    let mut events = state.subscribe();

    let refused = submit_question_set(&state, "set", answers(), Default::default())
        .await
        .expect_err("the session is not running");
    assert_eq!(code_of(&refused), error_code::SESSION_NOT_RUNNING);
    assert!(state.store.question_set("set").unwrap().is_some());
    assert!(pending_ids(&mut events).is_empty());

    state.register_live(live.clone());
    crate::session::spawn_reader_thread(live.clone(), 8 * 1024);
    submit_question_set(&state, "set", answers(), Default::default())
        .await
        .expect("a retry");
    output_containing(&live, "q_note: Because");
    assert!(state.store.question_set("set").unwrap().is_none());
}

/// A delivery whose acceptance is unconfirmed may have been written: the set is deleted, the
/// session published without it and the error returned, since asking again would risk a repeat.
#[tokio::test]
async fn an_unconfirmed_acceptance_deletes_the_set() {
    let (state, _dir, live) = asked_state("answer-uncertain", AgentId::CODEX, false);
    let (transport, _server) = crate::adapter::codex::transport::transport_losing_an_add(|text| {
        assert!(text.contains("q_note: Because"), "{text}")
    });
    let live = live.with_transport(Arc::new(transport));
    state.register_live(live.clone());
    let mut events = state.subscribe();

    let unconfirmed = submit_question_set(&state, "set", answers(), Default::default())
        .await
        .expect_err("the queue did not confirm");
    assert_eq!(
        code_of(&unconfirmed),
        error_code::MESSAGE_ACCEPTANCE_UNCONFIRMED
    );
    assert!(state.store.question_set("set").unwrap().is_none());
    assert_eq!(pending_ids(&mut events), [None]);
}

/// A set replaced while its answers are on their way is simply gone by then: the answered one's
/// deletion finds nothing, and the new set stays, with the hand still up.
#[tokio::test]
async fn a_set_replaced_during_a_delivery_stays_replaced() {
    let (state, _dir, _live) = asked_state("answer-replaced", AgentId::CLAUDE, false);
    let old = state.store.question_set("set").unwrap().unwrap();
    let asked = ask(&state, "owner", old.content.clone(), Default::default()).unwrap();
    let mut events = state.subscribe();

    answered(&state, &old);

    assert_eq!(state.pending_question_set_id("owner"), Some(asked.id));
    assert!(pending_ids(&mut events).is_empty());
}

/// An archive withdraws the unanswered set and publishes the session without it.
#[tokio::test]
async fn an_archive_withdraws_the_set() {
    let (state, _dir, _live) = asked_state("withdraw", AgentId::CLAUDE, false);
    let mut events = state.subscribe();
    crate::coordinator::lifecycle::archive_record(&state, "owner").unwrap();
    assert!(state.store.question_set("set").unwrap().is_none());
    assert_eq!(state.pending_question_set_id("owner"), None);
    let published: Vec<_> = std::iter::from_fn(|| events.try_recv().ok())
        .filter_map(|event| match event {
            Event::SessionUpserted { session } if session.id == "owner" => Some(session),
            _ => None,
        })
        .collect();
    assert!(!published.is_empty());
    assert!(published
        .iter()
        .all(|session| session.pending_question_set.is_none()));
}

/// Asking again names the set it superseded on the session's wire record, once, and not where the
/// old set's answers were being delivered.
#[tokio::test]
async fn asking_again_records_the_superseded_set_unless_it_was_submitting() {
    let (state, _dir, _live) = asked_state("ask-supersedes", AgentId::CLAUDE, false);
    let content = test_question_set("x", "owner", 0).content;
    let supersedes = |state: &Arc<AppState>| {
        state
            .wire_session(state.session_record("owner").unwrap())
            .pending_question_set
            .unwrap()
            .supersedes
    };
    assert_eq!(supersedes(&state), None, "the first set supersedes nothing");

    ask(&state, "owner", content.clone(), Default::default()).unwrap();
    assert_eq!(supersedes(&state).as_deref(), Some("set"));

    let marked = state.pending_question_set_id("owner").unwrap();
    state.store.mark_question_set_submitting(&marked).unwrap();
    ask(&state, "owner", content, Default::default()).unwrap();
    assert_eq!(supersedes(&state), None);
}

/// The agent's withdrawal takes the unanswered set and publishes the session without it; it leaves
/// a set whose answers are being delivered, and says when there is none.
#[tokio::test]
async fn withdrawing_takes_the_set_unless_it_is_submitting() {
    let (state, _dir, _live) = asked_state("withdraw-pending", AgentId::CLAUDE, false);
    state.store.mark_question_set_submitting("set").unwrap();
    assert!(matches!(
        withdraw_pending(&state, "owner").unwrap(),
        crate::store::QuestionSetWithdrawn::Submitting(id) if id == "set"
    ));
    assert!(state.store.question_set("set").unwrap().is_some());

    state.store.release_question_set("set").unwrap();
    let mut events = state.subscribe();
    assert!(matches!(
        withdraw_pending(&state, "owner").unwrap(),
        crate::store::QuestionSetWithdrawn::Withdrawn(id) if id == "set"
    ));
    assert_eq!(state.pending_question_set_id("owner"), None);
    assert_eq!(pending_ids(&mut events), vec![None]);
    assert!(matches!(
        withdraw_pending(&state, "owner").unwrap(),
        crate::store::QuestionSetWithdrawn::None
    ));
}

/// What the daemon settles at start: the marks go, and the set of an archived session goes.
#[tokio::test]
async fn settling_at_start_drops_marks_and_orphans() {
    let (state, _dir, _live) = asked_state("settle", AgentId::CLAUDE, false);
    state.store.mark_question_set_submitting("set").unwrap();
    state
        .store
        .insert_session(&bare_session("gone", SessionKind::Console))
        .unwrap();
    state
        .store
        .replace_question_set(&test_question_set("orphan", "gone", 1))
        .unwrap();
    let mut gone = state.session_record("gone").unwrap();
    gone.status = SessionStatus::Archived;
    state.store.update_session(&gone).unwrap();

    settle_at_start(&state).unwrap();

    assert_eq!(
        state.store.mark_question_set_submitting("set").unwrap(),
        crate::store::QuestionSetMark::Marked
    );
    assert!(state.store.question_set("orphan").unwrap().is_none());
}

/// A session `s` of the test provider, running an agent of its own, with the set `set` asked: the
/// answers of a set can carry images to it.
#[cfg(unix)]
fn rich_state(
    name: &str,
    running: bool,
) -> (
    Arc<AppState>,
    crate::test_support::composer_agent::Agent,
    crate::test_support::ScratchDir,
) {
    let (state, dir) = crate::test_support::app_state(name);
    crate::state::test_support::insert_record(&state, &dir, "s", SessionStatus::Idle);
    let mut record = state.session_record("s").unwrap();
    record.agent = AgentId::TEST;
    state.save_session(&record).unwrap();
    let agent = crate::test_support::composer_agent::agent("s", "yes", "0", "");
    if running {
        state.register_live(agent.live.clone());
    }
    state
        .store
        .replace_question_set(&test_question_set("set", "s", 1))
        .unwrap();
    (state, agent, dir)
}

#[cfg(unix)]
fn saved_image(state: &Arc<AppState>) -> String {
    crate::session::pasted_image::save_bytes(state, "s", b"\x89PNG\r\n\x1a\nrest of the image")
        .unwrap()
        .to_string_lossy()
        .into_owned()
}

#[cfg(unix)]
fn text_of(text: &str) -> MessageSegment {
    MessageSegment::Text {
        text: text.to_string(),
    }
}

#[cfg(unix)]
fn image_of(path: &str) -> MessageSegment {
    MessageSegment::Image {
        path: path.to_string(),
    }
}

#[cfg(unix)]
fn given(field: &str, segments: Vec<MessageSegment>) -> BTreeMap<String, Vec<MessageSegment>> {
    [(field.to_string(), segments)].into()
}

/// What is refused of the segments is refused before the set is marked, naming `segments`, and the
/// set stays answerable, with nothing written and every file where it was.
#[cfg(unix)]
#[tokio::test]
async fn refused_segments_leave_the_set_answerable() {
    let (state, agent, _dir) = rich_state("segments-refused", true);
    let image = saved_image(&state);
    let own = |segments| submit_question_set(&state, "set", answers(), segments);
    let unreadable = |refused: &anyhow::Error| {
        assert_eq!(code_of(refused), error_code::UNREADABLE_REQUEST);
        assert_eq!(crate::test_support::param_of(refused, "field"), "segments");
    };

    unreadable(&own(given("q", vec![text_of("x")])).await.unwrap_err());
    unreadable(&own(given("nope", vec![text_of("x")])).await.unwrap_err());
    unreadable(
        &own(given("q_note", vec![image_of("/etc/passwd")]))
            .await
            .unwrap_err(),
    );
    // The same file named twice.
    unreadable(
        &own(given("q_note", vec![image_of(&image), image_of(&image)]))
            .await
            .unwrap_err(),
    );
    // A blank answer, where the choice is Other, is no answer.
    let blank = submit_question_set(
        &state,
        "set",
        serde_json::json!({ "q": "__other__" }),
        given("q_answer", vec![text_of("  \n ")]),
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&blank), error_code::UNREADABLE_REQUEST);

    assert!(std::path::Path::new(&image).is_file(), "{image}");
    assert!(state.store.question_set("set").unwrap().is_some());
    assert!(agent.logged().is_empty());
    submit_question_set(&state, "set", answers(), Default::default())
        .await
        .expect("still answerable");
}

/// Images for a provider that takes none are refused as a message's are.
#[cfg(unix)]
#[tokio::test]
async fn images_are_refused_for_a_provider_that_takes_none() {
    let (state, agent, _dir) = rich_state("segments-no-images", true);
    let image = saved_image(&state);
    let _plain = crate::providers::test_provider::without_message_images();
    let refused = submit_question_set(
        &state,
        "set",
        answers(),
        given("q_note", vec![image_of(&image)]),
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::PROVIDER_UNSUPPORTED);
    assert!(agent.logged().is_empty());
    assert!(state.store.question_set("set").unwrap().is_some());
}

/// An answer of one attachment alone is an answer: where the choice is Other, a written answer that
/// is one image stands. The image is moved into the composer directory, the agent is given it as
/// an image in its place among the text, and the set is used up.
#[cfg(unix)]
#[tokio::test]
async fn an_attachment_alone_answers_and_is_moved_and_written_as_an_image() {
    let (state, agent, _dir) = rich_state("segments-image", true);
    let image = saved_image(&state);

    submit_question_set(
        &state,
        "set",
        serde_json::json!({ "q": "__other__" }),
        given("q_answer", vec![image_of(&image)]),
    )
    .await
    .unwrap();

    let moved = state
        .composer_dir("s")
        .join(crate::session::pasted_image::DIRECTORY);
    assert!(!std::path::Path::new(&image).exists());
    let kept: Vec<_> = std::fs::read_dir(&moved).unwrap().collect();
    assert_eq!(kept.len(), 1);
    let moved_path = kept[0].as_ref().unwrap().path();
    let logged = agent.logged();
    assert!(
        logged.contains(&format!("PASTE {}", moved_path.display())),
        "{logged:?}"
    );
    let header = logged
        .iter()
        .find(|line| line.starts_with("PASTE Questions card answers"))
        .unwrap_or_else(|| panic!("{logged:?}"));
    assert!(header.contains("question set set"), "{header}");
    assert!(state.store.question_set("set").unwrap().is_none());
}

/// Answers take any number of images: eleven in one written answer, given while the session is
/// blocked, are queued rather than refused for being many, with each image moved into the composer
/// directory, and the set is used up. Nothing is written to the agent.
#[cfg(unix)]
#[tokio::test]
async fn any_number_of_images_in_an_answer_are_queued_while_the_session_is_blocked() {
    let (state, agent, _dir) = rich_state("segments-many-images", true);
    let many: Vec<MessageSegment> = (0..11).map(|_| image_of(&saved_image(&state))).collect();
    let mut record = state.session_record("s").unwrap();
    record.status = SessionStatus::WaitingUser;
    state.save_session(&record).unwrap();

    submit_question_set(&state, "set", answers(), given("q_note", many))
        .await
        .expect("queued, not refused");

    assert!(state.store.question_set("set").unwrap().is_none());
    assert_eq!(state.queued_count("s"), 1);
    assert!(agent.logged().is_empty(), "{:?}", agent.logged());
    let moved = state
        .composer_dir("s")
        .join(crate::session::pasted_image::DIRECTORY);
    assert_eq!(std::fs::read_dir(moved).unwrap().count(), 11);
}

/// Formatted text with a file in it is written as one message: the file as its path, the blocks
/// of the answer spaced as a composer message's are, and the other fields as a plain line.
#[cfg(unix)]
#[tokio::test]
async fn a_written_answer_is_written_as_a_composer_message_is() {
    let (state, agent, _dir) = rich_state("segments-text", true);
    submit_question_set(
        &state,
        "set",
        serde_json::json!({ "q": "a" }),
        given(
            "q_note",
            vec![
                text_of("first line\nsecond line see "),
                MessageSegment::File {
                    path: "/some/place/a file.md".to_string(),
                },
            ],
        ),
    )
    .await
    .unwrap();
    let heard = agent.logged().join("\n");
    // The stand-in's log writes a line break as `\n`.
    assert!(
        heard.contains("q: a\\nq_note: first line\\n\\nsecond line see '/some/place/a file.md'"),
        "{heard}"
    );
    assert!(heard.contains("'/some/place/a file.md'"), "{heard}");
}

/// A delivery that certainly failed moves the files back where they were, takes the mark off and
/// keeps the set, so the same answers can be sent again; one that goes through keeps them moved.
#[cfg(unix)]
#[tokio::test]
async fn a_certain_failure_moves_the_files_back_and_a_second_submit_moves_nothing() {
    let (state, _agent, _dir) = rich_state("segments-retry", true);
    let image = saved_image(&state);
    // The process is gone as far as delivery goes, while the image is still where it was saved.
    let mut record = state.session_record("s").unwrap();
    record.status = SessionStatus::Interrupted;
    state.save_session(&record).unwrap();
    let answers_with_image = || given("q_note", vec![image_of(&image)]);

    let refused = submit_question_set(&state, "set", answers(), answers_with_image())
        .await
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::SESSION_NOT_RUNNING);
    assert!(std::path::Path::new(&image).is_file(), "moved back");
    let kept = state
        .composer_dir("s")
        .join(crate::session::pasted_image::DIRECTORY);
    assert!(std::fs::read_dir(&kept).map_or(true, |mut dir| dir.next().is_none()));

    // While it is being delivered, a second submission is refused and moves nothing.
    state.store.mark_question_set_submitting("set").unwrap();
    let refused = submit_question_set(&state, "set", answers(), answers_with_image())
        .await
        .unwrap_err();
    assert_eq!(
        code_of(&refused),
        error_code::QUESTION_SET_ALREADY_SUBMITTED
    );
    assert!(std::path::Path::new(&image).is_file());
    // Refused as submitted whatever it carries, not as unreadable.
    let refused = submit_question_set(&state, "set", answers(), given("nope", vec![text_of("x")]))
        .await
        .unwrap_err();
    assert_eq!(
        code_of(&refused),
        error_code::QUESTION_SET_ALREADY_SUBMITTED
    );
    state.store.release_question_set("set").unwrap();

    record.status = SessionStatus::Idle;
    state.save_session(&record).unwrap();
    submit_question_set(&state, "set", answers(), answers_with_image())
        .await
        .expect("a retry");
    assert!(!std::path::Path::new(&image).exists());
}

/// Answers with an image given while the session is blocked are queued, not refused, and the set
/// is used up; nothing is written until the session can take them, and the queued answers survive
/// a planned stop as text naming the image by its path in the composer directory.
#[cfg(unix)]
#[tokio::test]
async fn answers_with_an_image_are_queued_while_the_session_is_blocked_and_carried_as_text() {
    let (state, agent, _dir) = rich_state("segments-blocked", true);
    let image = saved_image(&state);
    let mut record = state.session_record("s").unwrap();
    record.status = SessionStatus::WaitingUser;
    state.save_session(&record).unwrap();

    submit_question_set(
        &state,
        "set",
        serde_json::json!({ "q": "__other__" }),
        given("q_answer", vec![image_of(&image)]),
    )
    .await
    .expect("queued, not refused");

    assert!(state.store.question_set("set").unwrap().is_none());
    assert_eq!(state.queued_count("s"), 1);
    assert!(agent.logged().is_empty(), "{:?}", agent.logged());
    let moved = std::fs::read_dir(
        state
            .composer_dir("s")
            .join(crate::session::pasted_image::DIRECTORY),
    )
    .unwrap()
    .next()
    .expect("the image is in the composer directory")
    .unwrap()
    .path();

    let sealed = state.outbox.seal(std::time::Duration::ZERO);
    let carried: Vec<&str> = sealed
        .iter()
        .flat_map(|(_, queue)| queue.iter().map(|(_, text, _)| text.as_str()))
        .collect();
    assert_eq!(carried.len(), 1, "{carried:?}");
    assert!(carried[0].contains("question set set"), "{carried:?}");
    assert!(
        carried[0].contains(&moved.display().to_string()),
        "{carried:?}"
    );
}

/// A set whose second question holds several fields, in a section: a required text of at most 5
/// characters, a number from 1 to 3, and a text area of at most 3 characters.
#[cfg(unix)]
fn fields_set(id: &str, session_id: &str) -> QuestionSet {
    let mut set = test_question_set(id, session_id, 1);
    let mut body = serde_json::to_value(&set.content.body).unwrap();
    let submit = body.as_array_mut().unwrap().pop().unwrap();
    body.as_array_mut().unwrap().extend([
        serde_json::json!({ "type": "section", "heading": "Release", "children": [
            { "type": "text", "name": "version", "label": "Version", "required": true, "max_length": 5 },
            { "type": "number", "name": "count", "label": "Count", "min": 1, "max": 3 },
            { "type": "textarea", "name": "notes", "label": "Notes", "max_length": 3 },
        ] }),
        submit,
    ]);
    set.content = PageContent::parse(&serde_json::json!({ "body": body })).unwrap();
    set
}

/// Every shown field of a question of several fields is checked against its field before the set
/// is marked, a text area's length counting its text alone; the answers that fit are delivered in
/// the set's order, whatever order they were sent in.
#[cfg(unix)]
#[tokio::test]
async fn every_field_is_checked_and_the_answers_read_in_the_set_order() {
    let (state, agent, _dir) = rich_state("fields-checked", true);
    state
        .store
        .replace_question_set(&fields_set("fields", "s"))
        .unwrap();
    for data in [
        serde_json::json!({ "q": "a" }),
        serde_json::json!({ "q": "a", "version": "  " }),
        serde_json::json!({ "q": "a", "version": "1.2.3.4" }),
        serde_json::json!({ "q": "a", "version": 12 }),
        serde_json::json!({ "q": "a", "version": "1.2", "count": 4 }),
        serde_json::json!({ "q": "a", "version": "1.2", "count": "2" }),
        serde_json::json!({ "q": "a", "version": "1.2", "notes": "abcd" }),
    ] {
        let refused = submit_question_set(&state, "fields", data.clone(), Default::default())
            .await
            .expect_err(&data.to_string());
        assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST, "{data}");
    }
    assert!(agent.logged().is_empty());
    let image = saved_image(&state);
    submit_question_set(
        &state,
        "fields",
        serde_json::json!({ "notes": "x", "count": 2, "version": "1.2", "q": "b" }),
        given("notes", vec![text_of("abc"), image_of(&image)]),
    )
    .await
    .unwrap();
    let heard = agent.logged().join("\n");
    assert!(
        heard.contains("q: b\\nversion: 1.2\\ncount: 2\\nnotes: abc"),
        "{heard}"
    );
}

/// A set whose second question is skipped unless `q` is `b`, and holds a toggle, a text only shown
/// while it is on, and a text with a pattern.
#[cfg(unix)]
fn conditional_set(id: &str, session_id: &str) -> QuestionSet {
    let mut set = test_question_set(id, session_id, 1);
    let mut body = serde_json::to_value(&set.content.body).unwrap();
    let submit = body.as_array_mut().unwrap().pop().unwrap();
    body.as_array_mut().unwrap().extend([
        serde_json::json!({ "type": "section", "heading": "Release",
            "visible_when": { "field": "q", "equals": "b" }, "children": [
            { "type": "text", "name": "version", "label": "Version", "pattern": "^\\d+$" },
            { "type": "toggle", "name": "notify", "label": "Notify" },
            { "type": "text", "name": "channel", "label": "Channel",
              "visible_when": { "field": "notify", "equals": true } },
        ] }),
        submit,
    ]);
    set.content = PageContent::parse(&serde_json::json!({ "body": body })).unwrap();
    set
}

/// A value for a hidden field or for a skipped question is refused as unreadable before the set is
/// marked, so that the set stays answerable and nothing is written; the same values are delivered
/// once their field is shown, and a text's pattern is not the daemon's to test.
#[cfg(unix)]
#[tokio::test]
async fn a_value_for_a_hidden_field_or_a_skipped_question_is_refused_not_delivered() {
    let (state, agent, _dir) = rich_state("hidden-refused", true);
    state
        .store
        .replace_question_set(&conditional_set("cond", "s"))
        .unwrap();
    for data in [
        serde_json::json!({ "q": "a", "version": "12" }),
        serde_json::json!({ "q": "a", "notify": true }),
        serde_json::json!({ "q": "b", "channel": "stable" }),
        serde_json::json!({ "q": "b", "notify": false, "channel": "stable" }),
    ] {
        let refused = submit_question_set(&state, "cond", data.clone(), Default::default())
            .await
            .expect_err(&data.to_string());
        assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST, "{data}");
        assert!(
            format!("{refused:#}").contains("hidden"),
            "{data}: {refused:#}"
        );
    }
    assert!(agent.logged().is_empty());
    assert!(state.store.question_set("cond").unwrap().is_some());

    // Skipping needs no value for what it skips; showing it takes the values it asks for.
    submit_question_set(
        &state,
        "cond",
        serde_json::json!({ "q": "b", "version": "not a number", "notify": true, "channel": "stable" }),
        Default::default(),
    )
    .await
    .unwrap();
    let heard = agent.logged().join("\n");
    assert!(
        heard.contains("q: b\\nversion: not a number\\nnotify: true\\nchannel: stable"),
        "{heard}"
    );
}

/// A skipped question's answers are not required: the set is delivered with only what is shown.
#[cfg(unix)]
#[tokio::test]
async fn a_skipped_question_is_delivered_without_its_fields() {
    let (state, agent, _dir) = rich_state("skipped-delivered", true);
    state
        .store
        .replace_question_set(&conditional_set("cond", "s"))
        .unwrap();
    submit_question_set(
        &state,
        "cond",
        serde_json::json!({ "q": "a" }),
        Default::default(),
    )
    .await
    .unwrap();
    let heard = agent.logged().join("\n");
    assert!(heard.contains("q: a"), "{heard}");
    assert!(!heard.contains("version"), "{heard}");
    assert!(!heard.contains("notify"), "{heard}");
}
