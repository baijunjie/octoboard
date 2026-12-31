//! What `answer_pending_action` is given for each kind of decision besides its id: the parameters
//! the entry says it accepts, and what becomes of them.

use super::support::{
    actions, ask_questions, gone, id_of, only, permission, prompted, publish, refusal,
    refused_saying, request_task, takes_only, tool,
};
use crate::mcp::dispatch::call as agent_call;
use crate::mcp::test_support::{account, arguments, peer_state, wait_for_request};
use crate::protocol::{
    error_code, AgentId, ChoiceText, InteractionPrompt, Question, QuestionOption, QuestionPrompt,
};
use crate::state::AppState;
use crate::test_support::{output_containing, running, StandIn, PATIENCE};
use serde_json::{json, Value};
use std::sync::Arc;

async fn give(state: &Arc<AppState>, mut arguments: Value, id: &str) -> anyhow::Result<Value> {
    arguments["action_id"] = json!(id);
    tool(state, "answer_pending_action", arguments).await
}

/// Refuses an answer of `parameters` naming `named`, with the action left standing.
async fn refused_by_name(state: &Arc<AppState>, id: &str, parameters: Value, named: &str) {
    let refused = refusal(give(state, parameters.clone(), id).await);
    let message = refused["message"].as_str().unwrap();
    assert!(
        message.contains(&format!("`{named}`")),
        "{parameters}: {message}"
    );
    assert!(
        actions(state)
            .await
            .iter()
            .any(|action| action["action_id"] == id),
        "{parameters}: the action is gone"
    );
}

#[tokio::test]
async fn a_scheduled_task_request_is_answered_by_a_choice_alone() {
    let (state, _dir) = peer_state("external-answer-request");
    let _loose = running(&state, "loose");
    let asking = request_task(&state).await;
    let id = id_of(&only(&state, "session_request").await);

    takes_only(&state, &id, &["choice"], json!({ "choice": "decline" })).await;
    refused_by_name(&state, &id, json!({}), "choice").await;

    give(&state, json!({ "choice": "decline" }), &id)
        .await
        .unwrap();
    assert!(actions(&state).await.is_empty());
    tokio::time::timeout(PATIENCE, asking)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn a_questions_card_is_answered_by_field_name_and_stays_open_when_an_answer_is_wrong() {
    let (state, _dir) = peer_state("external-answer-card");
    let live = running(&state, "mine");
    ask_questions(&state, "set-1", "mine");
    let id = id_of(&only(&state, "questions").await);

    takes_only(
        &state,
        &id,
        &["answers"],
        json!({ "answers": { "q": "b" } }),
    )
    .await;
    refused_by_name(&state, &id, json!({}), "answers").await;
    // A value that is none of the options, a required field left out, and not an object at all.
    let misfit = "the answers do not fit the questions";
    for (answers, said) in [
        (json!({ "q": "zzz" }), misfit),
        (json!({}), misfit),
        (json!(["b"]), "`answers` must be an object"),
    ] {
        refused_saying(give(&state, json!({ "answers": answers }), &id).await, said);
        assert_eq!(id_of(&only(&state, "questions").await), id, "{answers}");
    }

    let done = give(&state, json!({ "answers": { "q": "b" } }), &id)
        .await
        .unwrap();
    assert_eq!(done["status"], "done", "{done}");
    assert_eq!(done["session"]["session"], "mine", "{done}");
    assert!(actions(&state).await.is_empty());
    let told = output_containing(&live, "q: b");
    assert!(told.contains("set-1") && told.contains("q: b"), "{told}");
    gone(give(&state, json!({ "answers": { "q": "a" } }), &id).await);
}

fn which(dismissible: bool) -> InteractionPrompt {
    let option = |label: &str| QuestionOption {
        label: label.to_string(),
        description: None,
    };
    InteractionPrompt::Question(QuestionPrompt {
        questions: vec![Question {
            text: "Which?".to_string(),
            header: None,
            multi_select: false,
            options: vec![option("A"), option("B")],
            free_text: None,
        }],
        dismissible,
    })
}

/// An answer that passed every check and was taken to the screen, which the test provider cannot
/// press for anything but a plain permission choice.
fn reached_the_screen(result: anyhow::Result<Value>) {
    let refused = refusal(result);
    assert_eq!(
        refused["code"],
        error_code::INTERACTION_ANSWER_FAILED.as_str(),
        "{refused}"
    );
    assert!(
        refused["message"]
            .as_str()
            .unwrap()
            .contains("plain choice"),
        "{refused}"
    );
}

/// `mine` at `prompt`, published over the permission prompt its screen shows.
fn asking(state: &Arc<AppState>, prompt: InteractionPrompt) -> StandIn {
    let live = prompted(state, "mine", permission());
    publish(state, &live, "i2", prompt);
    live
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agents_question_is_answered_by_the_options_chosen_or_dismissed() {
    let (state, _dir) = peer_state("external-answer-question");
    let live = asking(&state, which(true));
    let id = id_of(&only(&state, "prompt").await);
    let chosen = json!([{ "selected": [1] }]);

    takes_only(
        &state,
        &id,
        &["answers", "choice"],
        json!({ "answers": chosen }),
    )
    .await;
    refused_by_name(&state, &id, json!({}), "answers").await;
    let both = json!({ "choice": "dismiss", "answers": chosen });
    refused_by_name(&state, &id, both, "answers").await;
    let keyed = json!({ "answers": { "Which?": "B" } });
    refused_by_name(&state, &id, keyed, "answers").await;
    // An option the question does not have, and more answers than it asks.
    for answers in [
        json!([{ "selected": [5] }]),
        json!([{ "selected": [0] }, { "selected": [0] }]),
    ] {
        let refused = refusal(give(&state, json!({ "answers": answers }), &id).await);
        assert_ne!(
            refused["code"],
            error_code::INTERACTION_ANSWER_FAILED.as_str(),
            "{answers}: {refused}"
        );
        assert_eq!(id_of(&only(&state, "prompt").await), id, "{answers}");
    }

    reached_the_screen(give(&state, json!({ "answers": chosen }), &id).await);
    reached_the_screen(give(&state, json!({ "choice": "dismiss" }), &id).await);

    publish(&state, &live, "i3", which(false));
    let id = id_of(&only(&state, "prompt").await);
    takes_only(&state, &id, &["answers"], json!({ "answers": chosen })).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn words_go_only_with_a_permission_choice_that_takes_them() {
    let (state, _dir) = peer_state("external-answer-words");
    let InteractionPrompt::Permission(mut worded) = permission() else {
        unreachable!("a permission prompt");
    };
    worded.choices[1].text = Some(ChoiceText::Optional);
    let _live = asking(&state, InteractionPrompt::Permission(worded));
    let listed = only(&state, "prompt").await;
    let id = id_of(&listed);

    takes_only(&state, &id, &["choice", "text"], json!({ "choice": "1" })).await;
    refused_by_name(&state, &id, json!({ "choice": "1", "text": "no" }), "text").await;
    refused_by_name(&state, &id, json!({ "text": "no" }), "choice").await;

    // With the words the choice is more than the screen can press; without them it would take.
    reached_the_screen(give(&state, json!({ "choice": "2", "text": "not that" }), &id).await);
    let done = give(&state, json!({ "choice": "1" }), &id).await.unwrap();
    assert_eq!(done["status"], "done", "{done}");
    assert!(actions(&state).await.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_permission_prompt_without_words_takes_a_choice_alone() {
    let (state, _dir) = peer_state("external-answer-plain-prompt");
    let _live = prompted(&state, "mine", permission());
    let id = id_of(&only(&state, "prompt").await);

    takes_only(&state, &id, &["choice"], json!({ "choice": "1" })).await;
}

/// Has `starter`, which runs, ask for `tool` about its session `mine`.
async fn ask_to_change(state: &Arc<AppState>, tool_name: &'static str, asked: Value) -> StandIn {
    let starter = running(state, "starter");
    let asking = state.clone();
    tokio::spawn(async move {
        let _ = agent_call(&asking, "starter", tool_name, &arguments(asked)).await;
    });
    wait_for_request(state, "starter").await;
    starter
}

/// The public fields of what `changes` takes on the action.
fn changeable(action: &Value) -> Vec<String> {
    let mut fields: Vec<String> = action["accepts"]["changes"]["fields"]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    fields.sort();
    fields
}

#[tokio::test]
async fn what_the_user_changes_before_approving_a_switch_reaches_the_request() {
    let (state, _dir) = peer_state("external-answer-switch");
    state
        .store
        .insert_account(&account(
            "claude-b",
            AgentId::CLAUDE,
            "claude-b",
            "/tmp/claude-b",
        ))
        .unwrap();
    let _starter = ask_to_change(
        &state,
        "switch_session_account",
        json!({ "session": "mine", "account": "claude-b" }),
    )
    .await;
    let listed = only(&state, "session_request").await;
    let id = id_of(&listed);

    assert_eq!(
        changeable(&listed),
        ["account", "compatibility", "effort", "model"]
    );
    takes_only(
        &state,
        &id,
        &["changes", "choice"],
        json!({ "choice": "decline" }),
    )
    .await;
    let agent = json!({ "choice": "approve", "changes": { "agent": "codex" } });
    refused_by_name(&state, &id, agent, "changes.agent").await;
    let declined = json!({ "choice": "decline", "changes": { "account": "default" } });
    refused_by_name(&state, &id, declined, "changes").await;

    // The account asked for exists, so only the one the user changed it to can be unknown. Nothing
    // is launched for it.
    let changes = json!({ "choice": "approve", "changes": { "account": "no-such-account" } });
    let refused = refusal(give(&state, changes, &id).await);
    assert_eq!(
        refused["code"],
        error_code::UNKNOWN_ACCOUNT.as_str(),
        "{refused}"
    );
}

#[tokio::test]
async fn only_a_handoff_lets_the_user_change_the_agent() {
    let (state, _dir) = peer_state("external-answer-handoff");
    let _starter = ask_to_change(
        &state,
        "handoff_session",
        json!({ "session": "mine", "agent": AgentId::TEST }),
    )
    .await;
    let listed = only(&state, "session_request").await;
    let id = id_of(&listed);

    assert_eq!(
        changeable(&listed),
        ["account", "agent", "compatibility", "effort", "model"]
    );
    takes_only(
        &state,
        &id,
        &["changes", "choice"],
        json!({ "choice": "decline" }),
    )
    .await;

    // The agent the session already runs can be refused only once the change has reached the
    // handoff, and nothing is launched for it.
    let own = state.session_record("mine").unwrap().agent;
    let changes = json!({ "choice": "approve", "changes": { "agent": own } });
    let refused = refusal(give(&state, changes, &id).await);
    assert_eq!(
        refused["code"],
        error_code::HANDOFF_TO_SAME_AGENT.as_str(),
        "{refused}"
    );
}
