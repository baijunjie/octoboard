//! How Claude Code's hook events are read.
//!
//! `Stop` and `StopFailure` are mutually exclusive, so both mean "turn over"; a `Stop` carrying a
//! `background_tasks` with a task that is not standing means held on background work, not finished
//! (one listing only passive watchers, such as an artifact's live updates, is a turn end). That is
//! an idle session with those tasks running (see [`HookInterpreter::background_tasks_change`]),
//! not a working one: `idle_prompt` fires 60 s after such a `Stop` for a shell, monitor or MCP
//! task, and only an agent task suppresses it, so a session read as working would flip to idle at
//! an arbitrary moment. `Notification` carries the state in `notification_type`, of which
//! `idle_prompt` is the only one worth mapping: its `permission_prompt` does fire, but a fixed six
//! seconds after the `PermissionRequest` that already raised the hand, so it says nothing new. The
//! one exception is a subagent's prompt, whose `PermissionRequest` is the subagent's while the
//! notification names none (2.1.358): that hand is raised from the screen, at once and only while
//! the prompt is up (`crate::adapter::claude::screen`), so the notification stays unmapped.
//! `idle_prompt` is no use as a general backstop either, being armed by `Stop`: a turn that fires
//! no `Stop` never produces one. The session's hooks also receive every subagent's events, at any
//! depth, each carrying an `agent_id`; none of them changes the session's status (see
//! [`HookInterpreter::is_subagent`]), but a named subagent's `SubagentStart` and `SubagentStop`
//! keep the task list current while the session is idle, because a `SubagentStop` carries the
//! session-wide registry and a subagent woken by its own background work runs with no `Stop` of
//! the session's.
//!
//! A post event says only that its own call ended, and one message's calls overlap: a background
//! `Agent` call held by auto mode's safety check can end while an `AskUserQuestion` from the same
//! message waits on the user. So a hand raised for a call stays up until that call ends, which
//! takes the calls told apart ([`HookInterpreter::tool_call_change`]).
//!
//! A user interrupt produces no event at all, and declining a permission prompt or its
//! `AskUserQuestion` is silent in exactly the same way. Neither is left as a gap: a working session
//! would read as working until its next `UserPromptSubmit`, and a waiting one would keep its raised
//! hand with nothing to lower it, so both are recovered from the agent's own transcript, by the
//! record watch asked for after an event (`crate::adapter::claude::transcript_watch`).

use serde_json::Value;

use crate::hooks::{
    any_field_set, text_field, BackgroundTasksChange, CallShape, HookInterpreter, RecordWatch,
    ToolCallChange, TurnEnd, TurnOutcome,
};
use crate::protocol::{AgentId, BackgroundTask, SessionStatus};

pub(super) struct ClaudeHooks;

/// The ids of every `<task-id>…</task-id>` in a prompt.
fn task_ids(prompt: &str) -> Vec<String> {
    prompt
        .split("<task-id>")
        .skip(1)
        .filter_map(|rest| rest.split_once("</task-id>"))
        .map(|(id, _)| id.trim().to_string())
        .filter(|id| !id.is_empty())
        .collect()
}

impl HookInterpreter for ClaudeHooks {
    /// Claude Code runs no hook before its trust screen is answered.
    fn past_startup(&self, _event: &str, _payload: &Value) -> bool {
        true
    }

    fn starts_conversation(&self, event: &str, _payload: &Value) -> bool {
        event == "UserPromptSubmit"
    }

    fn edit_targets(&self, payload: &Value) -> (Vec<String>, Option<std::path::PathBuf>) {
        let cwd = payload
            .get("cwd")
            .and_then(Value::as_str)
            .map(std::path::PathBuf::from);
        let input = payload.get("tool_input");
        let Some(input) = input else {
            return (Vec::new(), cwd);
        };
        let paths = ["file_path", "notebook_path"]
            .into_iter()
            .filter_map(|key| input.get(key)?.as_str())
            .filter(|path| !path.is_empty())
            .map(str::to_owned)
            .collect();
        (paths, cwd)
    }

    fn deny_edit(&self, reason: &str) -> Option<Value> {
        Some(serde_json::json!({"hookSpecificOutput": {
            "hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason
        }}))
    }

    /// Claude Code runs no hook before its trust confirmation has been answered, and
    /// `SessionStart` is the one a launch or a resume with no prompt sends.
    fn announces_session_start(&self, event: &str, _payload: &Value) -> bool {
        event == "SessionStart"
    }

    fn status(&self, event: &str, payload: &Value) -> Option<SessionStatus> {
        match event {
            "SessionStart" => Some(SessionStatus::Idle),
            "UserPromptSubmit" | "PostToolUse" | "PostToolUseFailure" | "PostToolBatch" => {
                Some(SessionStatus::Working)
            }
            // The tool name is in the payload rather than the event: Claude Code's own
            // ask-the-user tool is a question waiting on a person, every other tool is work.
            "PreToolUse" => {
                if AgentId::CLAUDE
                    .descriptor()
                    .is_ask_question_tool(payload.get("tool_name").and_then(Value::as_str))
                {
                    Some(SessionStatus::WaitingUser)
                } else {
                    Some(SessionStatus::Working)
                }
            }
            "PermissionRequest" => Some(SessionStatus::WaitingUser),
            "Notification" => match payload.get("notification_type").and_then(Value::as_str) {
                Some("idle_prompt") => Some(SessionStatus::Idle),
                _ => None,
            },
            // Idle even when held on background work: the tasks are tracked beside the status.
            "Stop" | "StopFailure" => Some(SessionStatus::Idle),
            _ => None,
        }
    }

    /// Its `prompt_id`, stable for the whole turn.
    fn turn_key(&self, payload: &Value) -> Option<String> {
        let key = payload.get("prompt_id").and_then(Value::as_str)?;
        (!key.is_empty()).then(|| key.to_string())
    }

    /// Octoboard writes every message as a paste, and Claude Code (2.1.295) hands a long one over
    /// as `<pasted_content id="…">` and the text on the lines after it.
    fn submitted_prompt<'a>(&self, payload: &'a Value) -> Option<&'a str> {
        Some(crate::text::without_paste_wrapper(
            payload.get("prompt")?.as_str()?,
        ))
    }

    /// Claude Code posts `UserPromptSubmit` for a message written mid-turn as it queues it.
    /// On 2.1.339, two writes sent back to back can give one hook with both messages joined
    /// by a line break. See `apps/daemon/testdata/claude-hook-captures.md`.
    fn reports_prompt_when_queued(&self) -> bool {
        true
    }

    /// A background task's or subagent's completion, which Claude Code reports to the session as a
    /// prompt of its own: one opening a `<task-notification>`, or a subagent's final report handed
    /// back as an `<agent-message from="…">` block marked `[Subagent hand-back]` (2.1.322, for a
    /// background subagent as well as one resumed with `SendMessage`). A message from another
    /// Claude session comes in the same block without the marker, and is new work, not a
    /// completion.
    fn is_completion_notice(&self, prompt: &str) -> bool {
        prompt.contains("<task-notification>")
            || (prompt.contains("<agent-message from=") && prompt.contains("[Subagent hand-back]"))
    }

    /// A completion notice, or any other `<agent-message from="…">` block: a message another
    /// Claude session sent, which is new work but was not typed into the input box (the hook
    /// schema of 2.1.317 lists peer messages among the prompts that fire `UserPromptSubmit`; not
    /// measured).
    fn is_self_sent(&self, prompt: &str) -> bool {
        self.is_completion_notice(prompt) || prompt.contains("<agent-message from=")
    }

    fn agent_session_id(&self, payload: &Value) -> Option<String> {
        crate::hooks::agent_session_id(payload)
    }

    /// Any non-empty `agent_id` marks a subagent too, at any depth: the internal helper agent that
    /// summarises a subagent's progress carries an `agent_id` but no `agent_type`, and its tool
    /// events would otherwise read as the session's own work.
    fn is_subagent(&self, payload: &Value) -> bool {
        any_field_set(
            payload,
            &["subagentType", "subagent_type", "agent_type", "agent_id"],
        )
    }

    // No `turn_cancelled`: Claude Code emits nothing at all when the user interrupts. The turn
    // stays open until the next `UserPromptSubmit` re-arms it, which is stale rather than wrong;
    // the status is recovered from the transcript instead.

    /// A `SessionStart` that begins a fresh conversation (`source` `startup`, or `clear` after
    /// `/clear`) is a normal outcome: a fresh conversation has no stopped turn. One that carries
    /// the conversation on (`resume`, `compact`) ends no turn, so a session resumed after its last
    /// turn was cut short comes back paused. The interrupt and declined prompts fire no event;
    /// those are recovered from the transcript.
    fn turn_outcome(&self, event: &str, payload: &Value) -> Option<TurnOutcome> {
        match event {
            "StopFailure" => Some(TurnOutcome::Abnormal),
            "Stop" => Some(TurnOutcome::Normal),
            "SessionStart"
                if matches!(
                    payload.get("source").and_then(Value::as_str),
                    Some("startup" | "clear")
                ) =>
            {
                Some(TurnOutcome::Normal)
            }
            _ => None,
        }
    }

    fn turn_end(&self, event: &str, payload: &Value) -> Option<TurnEnd> {
        match event {
            // A `background_tasks` with a task that is not standing means held on work still
            // running, so the turn is not over and synthesising here would report an unfinished
            // turn as a result. A list of only passive watchers (an artifact's live updates,
            // which Claude Code arms by itself, standing from the parse) holds nothing: nobody
            // waits on them.
            "Stop" if has_background_work(payload) => None,
            "Stop" => Some(TurnEnd {
                last_assistant_message: text_field(payload, "last_assistant_message"),
                failed: false,
                backstop: false,
            }),
            "StopFailure" => Some(TurnEnd {
                last_assistant_message: text_field(payload, "last_assistant_message"),
                failed: true,
                backstop: false,
            }),
            _ => None,
        }
    }

    fn background_tasks_change(
        &self,
        event: &str,
        payload: &Value,
    ) -> Option<BackgroundTasksChange> {
        if self.is_subagent(payload) {
            // Only a named subagent counts: the internal helper agents fire these events too, with
            // no `agent_type`, and are not work the session has left running.
            let id = text_field(payload, "agent_id")?;
            text_field(payload, "agent_type")?;
            return match event {
                "SubagentStart" => Some(BackgroundTasksChange::SubagentStarted(id)),
                "SubagentStop" => Some(BackgroundTasksChange::SubagentStopped {
                    tasks: background_tasks(payload),
                    id,
                }),
                _ => None,
            };
        }
        match event {
            "Stop" => Some(BackgroundTasksChange::Replace(background_tasks(payload))),
            "StopFailure" => Some(BackgroundTasksChange::Replace(Vec::new())),
            "UserPromptSubmit" => {
                // A subagent's hand-back names no task: the turn's `Stop` corrects the list.
                let prompt = self.submitted_prompt(payload)?;
                let ids = task_ids(prompt);
                (self.is_completion_notice(prompt) && !ids.is_empty())
                    .then_some(BackgroundTasksChange::Finished(ids))
            }
            _ => None,
        }
    }

    /// `PreToolUse` and the two post events name their call by `tool_use_id`; `PermissionRequest`
    /// does not (2.1.274 and 2.1.319), so its call is told by its tool and input. One message's
    /// calls overlap: in auto mode (2.1.319) a call the safety check holds, an `Agent` say, is let
    /// through only once the rest of the message has streamed, so its `PostToolUse` can come while
    /// an `AskUserQuestion` from the same message waits on the user. A batch's end, a prompt and a
    /// turn's end leave no call open.
    fn tool_call_change<'a>(&self, event: &str, payload: &'a Value) -> Option<ToolCallChange<'a>> {
        let call = || CallShape {
            tool: payload.get("tool_name").and_then(Value::as_str),
            input: payload.get("tool_input"),
        };
        let id = || payload.get("tool_use_id").and_then(Value::as_str);
        match event {
            "PreToolUse" => {
                let call = call();
                let waits_on_user = AgentId::CLAUDE.descriptor().is_ask_question_tool(call.tool);
                Some(ToolCallChange::Started {
                    id: id(),
                    call,
                    waits_on_user,
                })
            }
            "PermissionRequest" => Some(ToolCallChange::WaitsOnUser(call())),
            "PostToolUse" | "PostToolUseFailure" => Some(ToolCallChange::Ended { id: id() }),
            "PostToolBatch" | "UserPromptSubmit" | "Stop" | "StopFailure" | "SessionStart" => {
                Some(ToolCallChange::AllEnded)
            }
            _ => None,
        }
    }

    fn watch_reads_previous_status(&self) -> bool {
        true
    }

    /// A move into `WaitingUser` arms the rejection watch. A move into `Working` arms the interrupt
    /// watch: a new prompt always, its caller having just retired the previous turn's watch, and
    /// any other event that finds the agent not already working, such as the hand coming down on
    /// an answered prompt. An event reporting more of the same work arms nothing, since arming
    /// again would only retire a watch that is already reading. The interrupt watch is given the
    /// event's `prompt_id`, the `promptId` Claude Code stamps on every user entry of the turn, its
    /// interrupt included.
    fn record_watch<'a>(
        &self,
        event: &str,
        payload: &'a Value,
        previous: Option<SessionStatus>,
        status: SessionStatus,
    ) -> Option<RecordWatch<'a>> {
        let transcript = payload.get("transcript_path").and_then(Value::as_str);
        match status {
            SessionStatus::WaitingUser => Some(RecordWatch::Decline { record: transcript }),
            SessionStatus::Working
                if self.starts_conversation(event, payload)
                    || previous != Some(SessionStatus::Working) =>
            {
                Some(RecordWatch::Interrupt {
                    record: transcript,
                    turn_id: payload
                        .get("prompt_id")
                        .and_then(Value::as_str)
                        .filter(|id| !id.is_empty()),
                })
            }
            _ => None,
        }
    }
}

/// The background tasks a `Stop` or `SubagentStop` lists; an entry without an id is not one.
fn background_tasks(payload: &Value) -> Vec<BackgroundTask> {
    payload
        .get("background_tasks")
        .and_then(Value::as_array)
        .map(|tasks| tasks.iter().filter_map(background_task).collect())
        .unwrap_or_default()
}

fn background_task(entry: &Value) -> Option<BackgroundTask> {
    let kind = text_field(entry, "type");
    let command = text_field(entry, "command");
    // A monitor with no command, server or tool is one Claude Code arms by itself (the live
    // updates of a published artifact, measured on 2.1.332): nobody waits on it. A monitor the
    // Monitor tool starts carries its command, and is the wait the agent asked for.
    let passive_watcher = kind.as_deref() == Some("monitor")
        && command.is_none()
        && text_field(entry, "server").is_none()
        && text_field(entry, "tool").is_none();
    Some(BackgroundTask {
        id: text_field(entry, "id")?,
        kind,
        description: text_field(entry, "description"),
        command,
        standing: passive_watcher,
    })
}

/// What the shell Claude Code runs a background command in carries in its command line:
/// `/bin/zsh -c source <snapshot> ... && eval '<command>' < /dev/null && pwd -P >| <file>`, with the
/// command single-quoted and a `'` inside it written `'"'"'` (measured on 2.1.332). That shell is
/// a direct child of the agent, and the command's own processes are its children.
pub(super) fn task_process_marker(command: &str) -> String {
    format!("eval '{}'", command.replace('\'', "'\"'\"'"))
}

/// Whether a `Stop` holds the turn on background work: it lists a task that is not standing as
/// parsed ([`HookInterpreter::background_tasks_change`] records the whole list). Only a passive
/// watcher is standing at the parse; the daemon's look for a listening port never ends a turn.
fn has_background_work(payload: &Value) -> bool {
    background_tasks(payload).iter().any(|task| !task.standing)
}
