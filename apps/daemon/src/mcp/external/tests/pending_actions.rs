//! The list of what waits on the user (`list_pending_actions`), answering from it
//! (`answer_pending_action`), and what the session reads tell of it.

use super::support::{
    actions, answer, ask_questions, choice_ids, gone, id_of, not_offered, one_of, only, pending,
    permission, prompted, publish, refused_saying, request_task, tool, waiting, woken, PROMPTLY,
};
use super::{call, initialize, issue, request, rpc, set_enabled, settings, tool_value};
use crate::mcp::dispatch::call as agent_call;
use crate::mcp::external::confirmations::LIFETIME;
use crate::mcp::external::pending::migration_effect;
use crate::mcp::test_support::{
    arguments, hub_session, peer_state, project_session, wait_for_request, workspace,
};
use crate::protocol::{
    InteractionPrompt, Question, QuestionPrompt, RequestBody, SessionKind, Workspace,
};
use crate::session_tools::catalogue::tool_by_name;
use crate::state::AppState;
use crate::test_support::{app_state, insert_project_with_id, running, PATIENCE};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::time::{Duration, Instant};

#[tokio::test]
async fn a_session_request_is_listed_and_approved_once() {
    let (state, _dir) = peer_state("external-pending-request");
    // An approval is carried out only for a caller that is still running.
    let _loose = running(&state, "loose");
    let asking = request_task(&state).await;

    let listed = only(&state, "session_request").await;
    assert_eq!(listed["session"], "loose");
    assert_eq!(choice_ids(&listed), ["approve", "decline"]);
    let id = id_of(&listed);
    not_offered(answer(&state, &id, "trust_project").await, "trust_project");
    assert!(state.store.list_scheduled_tasks().unwrap().is_empty());

    let (first, second) = tokio::join!(
        answer(&state, &id, "approve"),
        answer(&state, &id, "approve")
    );
    let done = one_of([first, second]);
    // Approving a request that starts no session has nothing more to tell.
    assert_eq!(done, json!({ "status": "done" }));
    assert_eq!(state.store.list_scheduled_tasks().unwrap().len(), 1);
    assert!(actions(&state).await.is_empty());
    gone(answer(&state, &id, "decline").await);
    tokio::time::timeout(PATIENCE, asking)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn a_declined_session_request_is_gone_and_changes_nothing() {
    let (state, _dir) = peer_state("external-pending-declined");
    let asking = request_task(&state).await;
    let id = id_of(&only(&state, "session_request").await);

    let declined = answer(&state, &id, "decline").await.unwrap();
    assert_eq!(declined, json!({ "status": "done" }));

    assert!(actions(&state).await.is_empty());
    gone(answer(&state, &id, "approve").await);
    assert!(state.store.list_scheduled_tasks().unwrap().is_empty());
    tokio::time::timeout(PATIENCE, asking)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn a_question_set_is_listed_with_what_it_takes_and_a_replaced_one_is_gone() {
    let (state, _dir) = peer_state("external-pending-questions");
    ask_questions(&state, "set-1", "mine");

    let listed = only(&state, "questions").await;
    assert_eq!(listed["session"], "mine");
    assert!(listed["accepts"]["answers"].is_string());
    assert_eq!(listed["details"]["question_set"], "set-1");
    assert_eq!(listed["choices"], json!([]));
    let first = id_of(&listed);
    refused_saying(
        answer(&state, &first, "approve").await,
        "`choice` is not taken by this action",
    );
    assert_eq!(id_of(&only(&state, "questions").await), first);

    ask_questions(&state, "set-2", "mine");
    assert_ne!(id_of(&only(&state, "questions").await), first);
    gone(answer(&state, &first, "approve").await);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_permission_prompt_is_pressed_once_and_an_earlier_prompts_id_is_refused() {
    let (state, _dir) = peer_state("external-pending-prompt");
    let live = prompted(&state, "mine", permission());
    let listed = only(&state, "prompt").await;
    assert_eq!(listed["session"], "mine");
    assert_eq!(choice_ids(&listed), ["1", "2"]);
    let earlier = id_of(&listed);

    publish(&state, &live, "i2", permission());
    let current = id_of(&only(&state, "prompt").await);
    assert_ne!(current, earlier);
    gone(answer(&state, &earlier, "1").await);
    not_offered(answer(&state, &current, "3").await, "3");
    assert_eq!(id_of(&only(&state, "prompt").await), current);

    let done = answer(&state, &current, "1").await.unwrap();
    assert_eq!(done["status"], "done");
    assert!(crate::session::wait::wait_for(PATIENCE, || live
        .screen_text()
        .contains("INPUT> after 1")));
    gone(answer(&state, &current, "1").await);
    assert!(actions(&state).await.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_question_prompt_offers_dismissal_only_where_it_can_be_dismissed() {
    let (state, _dir) = peer_state("external-pending-question-prompt");
    let question = |dismissible| {
        InteractionPrompt::Question(QuestionPrompt {
            questions: vec![Question {
                text: "Which?".to_string(),
                header: None,
                multi_select: false,
                options: Vec::new(),
                free_text: None,
            }],
            dismissible,
        })
    };
    let live = prompted(&state, "mine", question(false));
    let listed = only(&state, "prompt").await;
    assert_eq!(listed["choices"], json!([]));
    assert!(listed["accepts"]["answers"].is_string());
    assert!(listed["accepts"]["choice"].is_null());
    refused_saying(
        answer(&state, &id_of(&listed), "dismiss").await,
        "`choice` is not taken by this action",
    );

    publish(&state, &live, "i2", question(true));
    assert_eq!(choice_ids(&only(&state, "prompt").await), ["dismiss"]);
}

#[tokio::test]
async fn an_unknown_id_is_refused_and_nothing_is_done() {
    let (state, _dir) = peer_state("external-pending-unknown");
    for id in [
        "nonsense",
        "session_request:none",
        "folder_trust:mine:abc",
        "prompt:mine:i1",
        "questions:none",
        "device_dialog:none",
        "confirmation:none",
    ] {
        for choice in ["approve", "confirm", "dismiss"] {
            gone(answer(&state, id, choice).await);
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_waiting_read_wakes_for_a_new_entry_of_each_kind_and_times_out_otherwise() {
    let (state, _dir) = peer_state("external-pending-wait");
    let first = pending(&state).await;
    assert_eq!(first["actions"], json!([]));
    assert_eq!(first["timed_out"], false);

    let started = Instant::now();
    let same = tool(
        &state,
        "list_pending_actions",
        json!({ "since": first["revision"], "timeout_seconds": 7 }),
    )
    .await
    .unwrap();
    assert_eq!(same["timed_out"], true);
    assert_eq!(same["revision"], first["revision"]);
    assert_eq!(started.elapsed().as_secs(), 7);

    // A stale revision is answered at once.
    let started = Instant::now();
    let stale = tool(
        &state,
        "list_pending_actions",
        json!({ "since": "not-a-revision", "timeout_seconds": 60 }),
    )
    .await
    .unwrap();
    assert_eq!(stale["timed_out"], false);
    assert_eq!(started.elapsed().as_secs(), 0);

    let mut revision = first["revision"].clone();
    for kind in ["questions", "confirmation"] {
        let waiter = waiting(&state, &revision);
        crate::test_support::clock::tasks_idle().await;
        let started = Instant::now();
        match kind {
            "questions" => ask_questions(&state, "set-1", "mine"),
            _ => {
                let asked = tool(&state, "release_session", json!({ "session": "mine" }))
                    .await
                    .unwrap();
                assert_eq!(asked["status"], "confirmation_required");
            }
        }
        let woke = woken(waiter).await;
        assert!(started.elapsed() < PROMPTLY, "{kind}: woken");
        assert_eq!(woke["timed_out"], false, "{kind}");
        assert_ne!(woke["revision"], revision, "{kind}");
        assert!(
            woke["actions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|action| action["kind"] == kind),
            "{kind}: {woke}"
        );
        revision = woke["revision"].clone();
    }

    let waiter = waiting(&state, &revision);
    crate::test_support::clock::tasks_idle().await;
    let started = Instant::now();
    state.store.withdraw_question_set("mine").unwrap();
    state.publish_session_by_id("mine");
    let woke = woken(waiter).await;
    assert!(started.elapsed() < PROMPTLY, "woken by a vanished entry");
    assert_ne!(woke["revision"], revision);
}

#[tokio::test]
async fn the_session_reads_carry_what_waits_and_the_agents_own_reads_do_not() {
    let (state, _dir) = peer_state("external-pending-reads");
    ask_questions(&state, "set-1", "mine");
    let asking = request_task(&state).await;
    let ids: Vec<Value> = actions(&state)
        .await
        .iter()
        .map(|action| action["action_id"].clone())
        .collect();
    assert_eq!(ids.len(), 2);

    for (session, kind) in [("mine", "questions"), ("loose", "session_request")] {
        let read = tool(&state, "get_session", json!({ "session": session }))
            .await
            .unwrap();
        let waiting = read["pending_actions"].as_array().unwrap();
        assert_eq!(waiting.len(), 1, "{session}: {read}");
        assert_eq!(waiting[0]["kind"], kind);
        assert!(ids.contains(&waiting[0]["action_id"]));
        assert_eq!(read["all_pending_actions"], 2);
    }
    let list = tool(&state, "list_sessions", json!({})).await.unwrap();
    assert_eq!(list["all_pending_actions"], 2);
    for entry in list["sessions"].as_array().unwrap() {
        let expected = usize::from(entry["session"] == "mine" || entry["session"] == "loose");
        assert_eq!(
            entry["pending_actions"].as_array().unwrap().len(),
            expected,
            "{entry}"
        );
    }

    let listed = agent_call(&state, "starter", "list_sessions", &arguments(json!({})))
        .await
        .unwrap();
    let got = agent_call(
        &state,
        "starter",
        "get_session",
        &arguments(json!({ "session": "mine" })),
    )
    .await
    .unwrap();
    for read in [listed.to_string(), got.to_string()] {
        assert!(!read.contains("pending_actions"), "{read}");
    }
    for name in ["list_pending_actions", "answer_pending_action"] {
        for kind in [SessionKind::Hub, SessionKind::Project] {
            for worker in [false, true] {
                assert!(tool_by_name(kind, worker, name).is_none(), "{name}");
            }
        }
        let refused = agent_call(&state, "starter", name, &arguments(json!({})))
            .await
            .expect_err(name)
            .to_string();
        assert!(
            refused.contains("is not a tool this session can call"),
            "{refused}"
        );
    }
    let id = ids[0].as_str().unwrap();
    not_offered(answer(&state, id, "none").await, "none");
    asking.abort();
}

/// A `get_session` wait ends as soon as the session has something new to decide.
#[tokio::test(start_paused = true)]
async fn a_pending_action_appearing_wakes_a_waiting_get_session() {
    let (state, _dir) = peer_state("external-pending-get-session-wait");
    for (kind, session) in [("questions", "mine"), ("confirmation", "of-a")] {
        let before = tool(&state, "get_session", json!({ "session": session }))
            .await
            .unwrap();
        let waiter = {
            let (state, since) = (state.clone(), before["revision"].clone());
            tokio::spawn(async move {
                tool(
                    &state,
                    "get_session",
                    json!({ "session": session, "since": since, "timeout_seconds": 20 }),
                )
                .await
                .unwrap()
            })
        };
        crate::test_support::clock::tasks_idle().await;
        let started = Instant::now();
        match kind {
            "questions" => ask_questions(&state, "set-1", session),
            _ => {
                let asked = tool(&state, "release_session", json!({ "session": session }))
                    .await
                    .unwrap();
                assert_eq!(asked["status"], "confirmation_required");
            }
        }
        let read = woken(waiter).await;
        assert_eq!(read["pending_actions"][0]["kind"], kind, "{read}");
        assert_eq!(read["timed_out"], false, "{kind}");
        assert!(
            started.elapsed() < PROMPTLY,
            "{kind}: the read waited out its whole timeout"
        );
    }
}

/// Waits for `session` to differ from what `get_session` shows now, for up to `timeout` seconds.
async fn waiting_session(
    state: &Arc<AppState>,
    session: &'static str,
    timeout: u64,
) -> tokio::task::JoinHandle<Value> {
    let before = tool(state, "get_session", json!({ "session": session }))
        .await
        .unwrap();
    let (state, since) = (state.clone(), before["revision"].clone());
    tokio::spawn(async move {
        let arguments = json!({ "session": session, "since": since, "timeout_seconds": timeout });
        tool(&state, "get_session", arguments).await.unwrap()
    })
}

/// Asks for `session` to be released, which waits for a confirmation.
async fn ask_release(state: &Arc<AppState>, session: &str) -> String {
    let asked = tool(state, "release_session", json!({ "session": session }))
        .await
        .unwrap();
    assert_eq!(asked["status"], "confirmation_required", "{asked}");
    id_of(&asked["action"])
}

#[tokio::test(start_paused = true)]
async fn a_confirmation_that_goes_wakes_the_waits_on_the_list_and_on_its_session() {
    for end in ["answered", "dropped", "expired"] {
        let (state, _dir) = peer_state(&format!("external-pending-gone-{end}"));
        let id = ask_release(&state, "of-a").await;
        if end == "expired" {
            tokio::time::advance(LIFETIME - Duration::from_secs(5)).await;
        }
        let listed = pending(&state).await;
        let list_waiter = waiting(&state, &listed["revision"]);
        let session_waiter = waiting_session(&state, "of-a", 60).await;
        crate::test_support::clock::tasks_idle().await;
        let started = Instant::now();
        match end {
            "answered" => {
                answer(&state, &id, "cancel").await.unwrap();
            }
            "dropped" => {
                settings(&state, RequestBody::DisableExternalMcpInternet).await;
            }
            _ => {}
        }

        let list = woken(list_waiter).await;
        assert!(
            list["actions"].as_array().unwrap().is_empty(),
            "{end}: {list}"
        );
        assert_eq!(list["timed_out"], false, "{end}");
        let read = woken(session_waiter).await;
        assert!(read["pending_actions"][0].is_null(), "{end}: {read}");
        assert_eq!(read["timed_out"], false, "{end}");
        assert!(
            started.elapsed() < PROMPTLY,
            "{end}: woken at the reads' own deadline"
        );
        if end == "expired" {
            // Not before the confirmation's time was up.
            assert!(started.elapsed() >= Duration::from_secs(4), "expired early");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn another_sessions_confirmations_do_not_end_a_get_session_wait() {
    let (state, _dir) = peer_state("external-pending-unaffected");
    ask_release(&state, "of-a").await;
    tokio::time::advance(LIFETIME - Duration::from_secs(5)).await;
    let waiter = waiting_session(&state, "mine", 20).await;
    crate::test_support::clock::tasks_idle().await;
    let started = Instant::now();

    // The first one expires, then another is added and answered.
    tokio::time::sleep(Duration::from_secs(10)).await;
    assert!(actions(&state).await.is_empty());
    assert!(!waiter.is_finished(), "ended by another session's expiry");
    let id = ask_release(&state, "of-a").await;
    crate::test_support::clock::tasks_idle().await;
    assert!(
        !waiter.is_finished(),
        "ended by another session's new confirmation"
    );
    answer(&state, &id, "cancel").await.unwrap();
    crate::test_support::clock::tasks_idle().await;
    assert!(!waiter.is_finished(), "ended by another session's answer");

    let read = woken(waiter).await;
    assert_eq!(read["timed_out"], true, "{read}");
    assert!(started.elapsed() >= Duration::from_secs(19), "ended early");
}

#[tokio::test(start_paused = true)]
async fn a_prompt_that_appears_or_changes_wakes_a_waiting_get_session() {
    let (state, _dir) = peer_state("external-pending-prompt-wait");
    let live = prompted(&state, "mine", permission());
    for (change, interaction) in [("changed", "i2"), ("appeared", "i3")] {
        if change == "appeared" {
            live.interaction.publish(None);
            state.publish_session_by_id("mine");
        }
        let waiter = waiting_session(&state, "mine", 60).await;
        crate::test_support::clock::tasks_idle().await;
        let started = Instant::now();
        publish(&state, &live, interaction, permission());

        let read = woken(waiter).await;
        assert_eq!(
            read["pending_actions"][0]["action_id"],
            format!("prompt:mine:{interaction}"),
            "{change}: {read}"
        );
        assert_eq!(read["timed_out"], false, "{change}");
        assert!(started.elapsed() < PROMPTLY, "{change}");
    }
}

#[tokio::test]
async fn a_deletion_that_takes_a_decision_along_wakes_the_waits_on_it() {
    for (case, deletion) in [
        (
            "project",
            json!({ "type": "delete_project", "project": "project-1" }),
        ),
        (
            "workspace",
            json!({ "type": "delete_workspace", "workspace": "workspace-1" }),
        ),
    ] {
        let (state, dir) = app_state(&format!("external-pending-deleted-{case}"));
        let workdir = dir.join("workdir");
        let path = dir.join("project-1");
        std::fs::create_dir_all(&workdir).unwrap();
        std::fs::create_dir_all(&path).unwrap();
        state
            .store
            .insert_workspace(&Workspace {
                workdir: workdir.to_string_lossy().into_owned(),
                ..workspace()
            })
            .unwrap();
        insert_project_with_id(&state, "project-1", &path);
        state
            .store
            .insert_session(&project_session("held", "workspace-1", None))
            .unwrap();
        ask_questions(&state, "set-1", "held");
        let listed = pending(&state).await;
        assert_eq!(listed["actions"].as_array().unwrap().len(), 1, "{case}");
        let list = waiting(&state, &listed["revision"]);
        let session = waiting_on(&state, "held").await;
        // Both waits have read what there is and are parked.
        crate::test_support::clock::runtime_settled().await;

        let request = serde_json::from_value(deletion).unwrap();
        crate::coordinator::handle(&state, None, request)
            .await
            .unwrap();

        // `woken` gives up before the waits' own deadline, so a return is a wake.
        let list = woken(list).await;
        assert_eq!(list["actions"], json!([]), "{case}: {list}");
        assert_eq!(list["timed_out"], false, "{case}");
        // The session went with what was deleted, which its wait is told as any read of it.
        let read = tokio::time::timeout(PATIENCE, session)
            .await
            .unwrap_or_else(|_| panic!("{case}: the session's wait never ended"))
            .unwrap();
        let refused = read.expect_err("the session is gone").to_string();
        assert!(refused.contains("unknown_session"), "{case}: {refused}");
    }
}

/// [`waiting_session`] for a session whose wait may end in an error.
async fn waiting_on(
    state: &Arc<AppState>,
    session: &'static str,
) -> tokio::task::JoinHandle<anyhow::Result<Value>> {
    let before = tool(state, "get_session", json!({ "session": session }))
        .await
        .unwrap();
    let (state, since) = (state.clone(), before["revision"].clone());
    tokio::spawn(async move {
        let arguments = json!({ "session": session, "since": since, "timeout_seconds": 60 });
        tool(&state, "get_session", arguments).await
    })
}

#[tokio::test]
async fn any_token_answers_a_confirmation_another_asked_for() {
    let (state, _dir) = peer_state("external-pending-other-token");
    let port = set_enabled(&state, true).await.port();
    let (_, asker) = issue(&state, "Asker").await;
    let (_, answerer) = issue(&state, "Answerer").await;
    initialize(port, &asker).await;
    initialize(port, &answerer).await;

    let asked = tool_value(
        call(
            port,
            &asker,
            "release_session",
            json!({ "session": "mine" }),
        )
        .await,
    );
    assert_eq!(asked["status"], "confirmation_required", "{asked}");
    let arguments = json!({ "action_id": asked["action"]["action_id"], "choice": "confirm" });
    let done = tool_value(call(port, &answerer, "answer_pending_action", arguments).await);
    assert_eq!(done["status"], "done", "{done}");
    assert_eq!(state.session_record("mine").unwrap().bound_to, None);
    set_enabled(&state, false).await;
}

#[tokio::test]
async fn a_connector_is_pointed_to_the_list_and_answers_from_it_over_http() {
    let (state, _dir) = peer_state("external-pending-http");
    let _live = running(&state, "mine");
    let port = set_enabled(&state, true).await.port();
    let (_, token) = issue(&state, "Connector").await;
    let hello = rpc(
        port,
        &token,
        request(
            "initialize",
            json!({
                "protocolVersion": super::MCP_VERSION,
                "capabilities": {},
                "clientInfo": { "name": "test connector", "version": "1" },
            }),
        ),
    )
    .await
    .result();
    assert!(
        hello["instructions"]
            .as_str()
            .unwrap()
            .contains("list_pending_actions"),
        "{hello}"
    );
    initialize(port, &token).await;
    let tools = rpc(port, &token, request("tools/list", json!({})))
        .await
        .result();
    for name in ["list_pending_actions", "answer_pending_action"] {
        assert!(
            tools["tools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|tool| tool["name"] == name),
            "{name}"
        );
    }

    let asked = tool_value(
        call(
            port,
            &token,
            "release_session",
            json!({ "session": "mine" }),
        )
        .await,
    );
    assert_eq!(asked["status"], "confirmation_required");
    assert_eq!(asked["executed"], false);
    assert_eq!(
        state.session_record("mine").unwrap().bound_to.as_deref(),
        Some("starter")
    );
    let listed = tool_value(call(port, &token, "list_pending_actions", json!({})).await);
    assert_eq!(
        listed["actions"][0]["action_id"],
        asked["action"]["action_id"]
    );
    let arguments = json!({ "action_id": asked["action"]["action_id"], "choice": "confirm" });
    let done = tool_value(call(port, &token, "answer_pending_action", arguments.clone()).await);
    assert_eq!(done["status"], "done", "{done}");
    assert_eq!(state.session_record("mine").unwrap().bound_to, None);
    let again = call(port, &token, "answer_pending_action", arguments).await;
    assert_eq!(again["isError"], true, "{again}");
    set_enabled(&state, false).await;
}

#[tokio::test]
async fn a_project_migration_is_listed_with_what_it_does_and_answered_only_once() {
    let (state, dir) = app_state("external-pending-migration");
    state.store.insert_workspace(&workspace()).unwrap();
    let source = dir.join("source");
    std::fs::create_dir(&source).unwrap();
    std::fs::write(source.join("keep.txt"), "preserve").unwrap();
    insert_project_with_id(&state, "project-1", &source);
    let project = state.store.require_project("project-1").unwrap();
    let destination = dir.join("destination");
    state.store.insert_session(&hub_session("a")).unwrap();
    let _live = running(&state, "a");

    for choice in ["decline", "approve"] {
        let asking = {
            let state = state.clone();
            let input = arguments(json!({ "project": project.id, "path": destination }));
            tokio::spawn(async move { agent_call(&state, "a", "migrate_project", &input).await })
        };
        wait_for_request(&state, "a").await;

        let listed = only(&state, "session_request").await;
        assert_eq!(listed["session"], "a");
        assert_eq!(listed["details"]["action"], "migrate_project");
        assert_eq!(listed["details"]["project"], project.id);
        assert_eq!(
            listed["details"]["migration"],
            json!({ "source": project.path, "destination": destination, "check": "missing" })
        );
        assert!(
            listed["effect"]
                .as_str()
                .is_some_and(|effect| effect.starts_with("Moves the project's files")),
            "{listed}"
        );
        assert!(!destination.try_exists().unwrap());

        let id = id_of(&listed);
        answer(&state, &id, choice).await.unwrap();
        let result = asking.await.unwrap();
        gone(answer(&state, &id, "approve").await);
        assert!(actions(&state).await.is_empty());
        if choice == "approve" {
            assert_eq!(
                result.unwrap()["path"],
                destination.to_string_lossy().as_ref()
            );
            assert!(!source.try_exists().unwrap());
            assert_eq!(
                std::fs::read_to_string(destination.join("keep.txt")).unwrap(),
                "preserve"
            );
        } else {
            assert!(result.unwrap_err().to_string().contains("user refused"));
            assert!(source.is_dir());
            assert_eq!(
                state.store.require_project(&project.id).unwrap().path,
                project.path
            );
        }
    }
}

/// What approving a migration does, by what the check found at its destination.
#[test]
fn each_migration_check_says_whether_files_move_or_only_the_path_changes() {
    let moves = "Moves the project's files";
    let copies = "moves migration.source to the system Trash";
    let relinks = "Only the stored path changes";
    let verify = "Check with the user that it is this project before approving";
    for (check, says) in [
        ("missing", &[moves][..]),
        ("empty", &[moves]),
        ("copy", &[copies]),
        ("copy_empty", &[copies]),
        ("same", &[relinks]),
        ("matched", &[relinks]),
        ("different", &[relinks, verify]),
        ("unknown", &[relinks, verify]),
    ] {
        let effect = migration_effect(check);
        for said in [moves, copies, relinks, verify] {
            assert_eq!(
                effect.contains(said),
                says.contains(&said),
                "{check} and `{said}`: {effect}"
            );
        }
    }
}
