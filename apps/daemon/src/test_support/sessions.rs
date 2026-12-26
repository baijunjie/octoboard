//! Session, Codex rollout and page records for tests of what is stored about a session, the tool
//! calls the hooks report for one, and a hook event applied as the hook route applies it.

use std::path::{Path, PathBuf};

use super::move_modification_time_back;
use crate::protocol::{
    AgentId, Component, Markdown, Origin, Page, PageContent, QuestionSet, Role, Session,
    SessionKind, SessionStatus,
};

pub(crate) fn project_session(id: &str, agent: AgentId, status: SessionStatus) -> Session {
    Session {
        agent,
        project_id: Some("project-1".to_string()),
        kind: SessionKind::Project,
        status,
        ..bare_session(id, SessionKind::Project)
    }
}

pub(crate) fn bare_session(id: &str, kind: SessionKind) -> Session {
    Session {
        compatibility: Default::default(),
        id: id.to_string(),
        agent: AgentId::CLAUDE,
        agent_session_id: None,
        workspace_id: "workspace-1".to_string(),
        project_id: None,
        host_id: crate::store::LOCAL_HOST_ID.to_string(),
        kind,
        origin: Origin::User,
        title: "Session".to_string(),
        status: SessionStatus::Idle,
        terminal_title: None,
        default_title: None,
        record_titles: Default::default(),
        record_roots: Vec::new(),
        background_tasks: Vec::new(),
        switching_account: false,
        at_usage_limit: false,
        paused: false,
        prompt_on_launch: false,
        screen_inexact: false,
        holder_link: None,
        interaction: None,
        pending_question_set: None,
        push_observation: None,
        standing_notices: Vec::new(),
        default_effort: None,
        role: Role::Coordinator,
        context: None,
        observed_model: None,
        observed_effort: None,
        model: None,
        effort: None,
        has_conversation: false,
        bound_to: None,
        colour: None,
        ordinal: None,
        account_id: None,
        config_dir: None,
        pinned: false,
        locked: false,
        send_mode: Default::default(),
        started_at: 0,
        status_changed_at: 0,
        ended_at: None,
    }
}

pub(crate) fn hub_session(id: &str, status: SessionStatus) -> Session {
    Session {
        title: id.to_string(),
        status,
        ..bare_session(id, SessionKind::Hub)
    }
}

/// The rollout files of a Codex thread that had a turn reverted twice, laid out the way Codex
/// writes them under a home's `sessions/`: the first rollout and two later history segments, each
/// continuing the one before (`history_base`), in dated directories of their own.
pub(crate) struct CodexChain {
    pub first: PathBuf,
    pub middle: PathBuf,
    pub head: PathBuf,
}

impl CodexChain {
    /// The segment ids the middle and head files are named with.
    pub const MIDDLE_ID: &'static str = "019a0000-0000-7000-8000-0000000000a1";
    pub const HEAD_ID: &'static str = "019a0000-0000-7000-8000-0000000000a2";

    /// The three files, first rollout first.
    pub fn all(&self) -> [PathBuf; 3] {
        [self.first.clone(), self.middle.clone(), self.head.clone()]
    }
}

/// Writes the chain of thread `thread` into `home`, compressed the way Codex does an old rollout
/// when `compressed`. Each file holds a prompt of its own (`first prompt`, `middle prompt`, `head
/// prompt`) and the thread's context size as of its end (100, 200, 300 tokens). Each file but the
/// head goes on past the point the next continues from, with a prompt (`reverted turn A`,
/// `reverted turn B`) that is not part of the conversation as it stands. The head is backdated,
/// so a reader that took the file written last would pick another one.
pub(crate) fn codex_chain(home: &Path, thread: &str, compressed: bool) -> CodexChain {
    let suffix = if compressed { ".jsonl.zst" } else { ".jsonl" };
    let path = |day: &str, time: &str, name: &str| {
        home.join("sessions")
            .join("2026")
            .join("10")
            .join(day)
            .join(format!("rollout-2026-10-{day}T{time}-{name}{suffix}"))
    };
    let chain = CodexChain {
        first: path("01", "00-00-00", thread),
        middle: path(
            "02",
            "00-00-00",
            &format!("{thread}_{}", CodexChain::MIDDLE_ID),
        ),
        head: path(
            "03",
            "00-00-00",
            &format!("{thread}_{}", CodexChain::HEAD_ID),
        ),
    };
    // Each segment continues the file before it from just after that file's prompt line.
    let rollout = |base: Option<(&str, usize)>, prompt: &str, later: &str, total: u64| {
        let base = base.map_or(serde_json::Value::Null, |(id, cut)| {
            serde_json::json!({"thread_id": id, "end_ordinal_exclusive": 2, "end_byte_offset": cut})
        });
        let lines = [
            serde_json::json!({"type":"session_meta","payload":{"id":thread,
                "history_mode":"paginated","history_base":base}}),
            serde_json::json!({"type":"event_msg","payload":{"type":"user_message",
                "message":prompt,"images":[],"local_images":[],"text_elements":[]}}),
            serde_json::json!({"type":"event_msg","payload":{"type":"user_message",
                "message":later,"images":[],"local_images":[],"text_elements":[]}}),
            serde_json::json!({"type":"event_msg","payload":{"type":"token_count","info":{
                "total_token_usage":{"input_tokens":total,"cached_input_tokens":0,
                    "output_tokens":0,"reasoning_output_tokens":0,"total_tokens":total},
                "last_token_usage":{"input_tokens":total,"cached_input_tokens":0,
                    "output_tokens":0,"reasoning_output_tokens":0,"total_tokens":total}}}}),
        ];
        lines.map(|line| line.to_string() + "\n")
    };
    let cut = |lines: &[String; 4]| lines[0].len() + lines[1].len();
    let first = rollout(None, "first prompt", "reverted turn A", 100);
    let middle = rollout(
        Some((thread, cut(&first))),
        "middle prompt",
        "reverted turn B",
        200,
    );
    let head = rollout(
        Some((CodexChain::MIDDLE_ID, cut(&middle))),
        "head prompt",
        "last turn",
        300,
    );
    let files = [
        (&chain.first, first.concat()),
        (&chain.middle, middle.concat()),
        (&chain.head, head.concat()),
    ];
    for (file, content) in files {
        std::fs::create_dir_all(file.parent().expect("a rollout has a directory"))
            .expect("the dated directory is creatable");
        let bytes = if compressed {
            zstd::encode_all(content.as_bytes(), 0).expect("the rollout compresses")
        } else {
            content.into_bytes()
        };
        std::fs::write(file, bytes).expect("the rollout is writable");
    }
    // Writing an earlier segment again (as a resume that decompressed it would) moves its
    // modification time past the head's.
    move_modification_time_back(&chain.head);
    chain
}

/// A page of the report panel pushed by `session_id` at `created_at`.
pub(crate) fn test_page(id: &str, session_id: &str, created_at: i64) -> Page {
    Page {
        id: id.to_string(),
        session_id: session_id.to_string(),
        content: test_page_content("page"),
        submission: None,
        content_revision: 0,
        submission_revision: 0,
        created_at,
    }
}

/// An unanswered question set of one question, `q`, with two presets, as `ask_questions` stores it.
pub(crate) fn test_question_set(id: &str, session_id: &str, created_at: i64) -> QuestionSet {
    QuestionSet {
        id: id.to_string(),
        session_id: session_id.to_string(),
        content: PageContent::parse(&serde_json::json!({
            "body": [
                { "type": "radio", "name": "q", "label": "Which?", "required": true,
                  "options": [
                      { "value": "a", "label": "A", "description": "First", "recommended": true },
                      { "value": "b", "label": "B", "description": "Second" },
                      { "value": "__other__", "other": true },
                  ] },
                { "type": "textarea", "name": "q_note", "label": "Why?", "rows": 2 },
                { "type": "textarea", "name": "q_answer", "label": "Which?", "required": true,
                  "rows": 2, "visible_when": { "field": "q", "equals": "__other__" } },
                { "type": "submit" },
            ],
        }))
        .expect("a valid question set"),
        images: Default::default(),
        created_at,
    }
}

/// The content of a page of one Markdown component reading `text`.
pub(crate) fn test_page_content(text: &str) -> PageContent {
    PageContent {
        title: None,
        body: vec![Component::Markdown {
            component: Markdown {
                image_sources: None,
                text: text.to_string(),
                visible_when: None,
            },
        }],
    }
}

/// Has the hooks report session `session`'s tool call `id` started, as a computer-use MCP tool's
/// `PreToolUse` does.
pub(crate) fn tool_call_started(state: &crate::state::AppState, session: &str, id: &str) {
    state.apply_tool_call_change(
        session,
        crate::hooks::ToolCallChange::Started {
            id: Some(id),
            call: crate::hooks::CallShape {
                tool: Some("mcp__computer-use__request_access"),
                input: None,
            },
            waits_on_user: false,
        },
    );
}

/// Has the hooks report session `session`'s tool call `id` ended.
pub(crate) fn tool_call_ended(state: &crate::state::AppState, session: &str, id: &str) {
    state.apply_tool_call_change(
        session,
        crate::hooks::ToolCallChange::Ended { id: Some(id) },
    );
}

/// Applies hook `event` of session `session` the way the hook route applies it, queued and then
/// drained, and returns once it is applied: the route answers before the event is applied, on a
/// blocking task of its own, so a test posting there would have to wait the queue out
/// (`HookQueues::settled`) before reading what the event changes. The session's queue must be
/// empty, so that this call's drain is the only one.
pub(crate) fn hook_applied(
    state: &std::sync::Arc<crate::state::AppState>,
    session: &str,
    event: impl Into<crate::hooks::queue::QueuedHook>,
) {
    assert_eq!(
        state.hook_queues.push(session, event),
        crate::hooks::queue::Push::StartWorker,
        "another event of the session is queued"
    );
    crate::hooks::apply::drain_hook_queue(state, session);
}
