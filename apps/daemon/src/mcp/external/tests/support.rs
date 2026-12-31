//! What the tests of the pending decisions share: tool calls made through the external tools'
//! entry point, reads of the list, and what puts a decision on it.

use crate::mcp::dispatch::call as agent_call;
use crate::mcp::external::tools;
use crate::mcp::test_support::{arguments, wait_for_request, with_status};
use crate::protocol::{
    ChoiceEffect, InteractionPrompt, PendingInteraction, PermissionChoice, PermissionPrompt,
    SessionStatus,
};
use crate::session::interaction::{CallSeen, Published};
use crate::state::AppState;
use crate::test_support::{fake_live_session, test_question_set, StandIn, PATIENCE};
use anyhow::Result;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

pub(super) async fn tool(state: &Arc<AppState>, name: &str, arguments: Value) -> Result<Value> {
    tools::call(state, name, arguments.as_object().unwrap().clone()).await
}

pub(super) async fn pending(state: &Arc<AppState>) -> Value {
    tool(state, "list_pending_actions", json!({}))
        .await
        .unwrap()
}

pub(super) async fn actions(state: &Arc<AppState>) -> Vec<Value> {
    pending(state).await["actions"].as_array().unwrap().clone()
}

/// How long a wake-up may take of a paused clock. Far below every wait asked for here, so that a
/// read which only returned at its own deadline does not count as woken.
pub(super) const PROMPTLY: Duration = Duration::from_secs(10);

/// The answer that took effect of two given to one decision; the other was refused.
pub(super) fn one_of(results: [Result<Value>; 2]) -> Value {
    assert_eq!(
        results.iter().filter(|result| result.is_ok()).count(),
        1,
        "{results:?}"
    );
    results.into_iter().flatten().next().unwrap()
}

/// The one pending decision of `kind`.
pub(super) async fn only(state: &Arc<AppState>, kind: &str) -> Value {
    let mut found: Vec<Value> = actions(state)
        .await
        .into_iter()
        .filter(|action| action["kind"] == kind)
        .collect();
    assert_eq!(found.len(), 1, "one {kind}: {found:?}");
    found.remove(0)
}

pub(super) fn id_of(action: &Value) -> String {
    action["action_id"].as_str().unwrap().to_owned()
}

pub(super) fn choice_ids(action: &Value) -> Vec<String> {
    action["choices"]
        .as_array()
        .unwrap()
        .iter()
        .map(|choice| choice["id"].as_str().unwrap().to_owned())
        .collect()
}

pub(super) async fn answer(state: &Arc<AppState>, id: &str, choice: &str) -> Result<Value> {
    tool(
        state,
        "answer_pending_action",
        json!({ "action_id": id, "choice": choice }),
    )
    .await
}

/// A list read that waits past `since` for up to a minute, begun on a task of its own.
pub(super) fn waiting(state: &Arc<AppState>, since: &Value) -> tokio::task::JoinHandle<Value> {
    let (state, since) = (state.clone(), since.clone());
    tokio::spawn(async move {
        tool(
            &state,
            "list_pending_actions",
            json!({ "since": since, "timeout_seconds": 60 }),
        )
        .await
        .unwrap()
    })
}

pub(super) async fn woken(waiter: tokio::task::JoinHandle<Value>) -> Value {
    tokio::time::timeout(PATIENCE, waiter)
        .await
        .expect("the waiting read returned")
        .unwrap()
}

/// The `error` of a refused call.
pub(super) fn refusal(result: Result<Value>) -> Value {
    let refused = result.expect_err("refused").to_string();
    let refused: Value = serde_json::from_str(&refused).unwrap_or_else(|_| panic!("{refused}"));
    refused["error"].clone()
}

/// Checks that an answer was refused for an action no longer pending.
pub(super) fn gone(result: Result<Value>) {
    refused_saying(
        result,
        "This answer did nothing: the action is no longer pending",
    );
}

/// Checks that an answer was refused for the choice `choice`, which its action does not offer.
pub(super) fn not_offered(result: Result<Value>, choice: &str) {
    refused_saying(
        result,
        &format!("`{choice}` is not a choice of this action"),
    );
}

/// Checks that a call was refused with a message holding `said`.
pub(super) fn refused_saying(result: Result<Value>, said: &str) {
    let refused = refusal(result);
    let message = refused["message"].as_str().unwrap_or_default();
    assert!(message.contains(said), "{refused}");
}

/// Checks that the action `id` takes exactly the parameters `accepts`, and that each other one is
/// refused by name with the action left standing. `valid` is an answer the action would take.
pub(super) async fn takes_only(state: &Arc<AppState>, id: &str, accepts: &[&str], valid: Value) {
    let listed = actions(state).await;
    let action = listed
        .iter()
        .find(|action| action["action_id"] == id)
        .unwrap_or_else(|| panic!("{id} is not listed: {listed:?}"));
    let mut taken: Vec<&str> = action["accepts"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    taken.sort_unstable();
    let mut expected = accepts.to_vec();
    expected.sort_unstable();
    assert_eq!(taken, expected, "{id}");

    for (name, value) in [
        ("choice", json!("approve")),
        ("answers", json!([{ "selected": [0] }])),
        ("text", json!("words")),
        ("changes", json!({ "model": "other" })),
    ] {
        if accepts.contains(&name) {
            continue;
        }
        let mut arguments = valid.clone();
        arguments["action_id"] = json!(id);
        arguments[name] = value;
        let refused = refusal(tool(state, "answer_pending_action", arguments).await);
        let message = refused["message"].as_str().unwrap();
        assert!(
            message.contains(&format!("`{name}`")),
            "{id} {name}: {message}"
        );
        assert!(
            actions(state)
                .await
                .iter()
                .any(|action| action["action_id"] == id),
            "{id} {name}: the action is gone"
        );
    }
}

/// A session request of `loose` that only creates a scheduled task when approved, so that no
/// test launches an agent. The handle ends with what the asking call was answered.
pub(super) async fn request_task(state: &Arc<AppState>) -> tokio::task::JoinHandle<bool> {
    let asking = state.clone();
    let call = tokio::spawn(async move {
        agent_call(
            &asking,
            "loose",
            "create_scheduled_task",
            &arguments(json!({ "prompt": "nightly check", "schedule": { "kind": "manual" } })),
        )
        .await
        .is_ok()
    });
    wait_for_request(state, "loose").await;
    call
}

/// Has `session` ask the question set `set_id`, in place of any it has.
pub(super) fn ask_questions(state: &Arc<AppState>, set_id: &str, session: &str) {
    let set = test_question_set(set_id, session, 1);
    state.store.replace_question_set(&set).unwrap();
    state.publish_session_by_id(session);
}

/// A session waiting at the prompt `interaction`, whose program waits for one key.
pub(super) fn prompted(state: &Arc<AppState>, session: &str, prompt: InteractionPrompt) -> StandIn {
    with_status(state, session, SessionStatus::WaitingUser);
    let mut record = state.session_record(session).unwrap();
    record.agent = crate::protocol::AgentId::TEST;
    state.save_session(&record).unwrap();
    let live = fake_live_session(
        session,
        crate::protocol::AgentId::TEST,
        80,
        24,
        "printf 'PROMPT Bash ls\\r\\n'; IFS= read -r -n 1 key; \
         printf '\\033[2J\\033[HINPUT> after %s\\r\\n' \"$key\"; sleep 30",
    );
    crate::session::spawn_reader_thread(live.clone(), 8 * 1024);
    state.register_live(live.clone());
    publish(state, &live, "i1", prompt);
    assert!(crate::session::wait::wait_for(PATIENCE, || live
        .screen_text()
        .contains("PROMPT Bash ls")));
    live
}

/// Publishes `prompt` as the one `live` waits at, under the sighting `id`.
pub(super) fn publish(state: &Arc<AppState>, live: &StandIn, id: &str, prompt: InteractionPrompt) {
    let call = CallSeen::new(
        Some("call-1".to_string()),
        "Bash",
        &json!({"command": "ls"}),
    );
    live.interaction
        .call_started(call.clone(), state.turn_closes(&live.id));
    live.interaction.publish(Some(Published {
        interaction: PendingInteraction {
            id: id.to_string(),
            call_id: Some("call-1".to_string()),
            prompt,
        },
        call,
        writes: live.input_writes(),
    }));
    state.publish_session_by_id(&live.id);
}

/// A permission prompt of two plain choices, `1` and `2`.
pub(super) fn permission() -> InteractionPrompt {
    let choice = |id: &str, effect| PermissionChoice {
        id: id.to_string(),
        label: format!("Choice {id}"),
        effect,
        text: None,
    };
    InteractionPrompt::Permission(PermissionPrompt {
        tool: "Bash".to_string(),
        category: None,
        title: None,
        detail: None,
        input: json!({"command": "ls"}),
        input_truncated: false,
        choices: vec![
            choice("1", ChoiceEffect::Allow),
            choice("2", ChoiceEffect::Deny),
        ],
    })
}
