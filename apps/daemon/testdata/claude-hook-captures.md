# Claude Code hook captures

`claude_hooks_question_beside_late_call.jsonl` was captured on 2026-11-10 from Claude Code 2.1.319 running
interactively in a PTY, in auto mode (`permissions.defaultMode: "auto"`), against a local stand-in for the Messages API
with HTTP hooks posting to the same stand-in. The stand-in answered the prompt with one assistant message holding two
tool calls, a background `Agent` and then, two seconds later, an `AskUserQuestion`, and gave the auto-mode safety check
its verdict three seconds after asking. Each line is the JSON body of one hook post, in the order received.

The `Agent` call's safety check was only asked for once the whole message had streamed, so its `PostToolUse` came
while the question was already up: `PreToolUse` `Agent`, `PreToolUse` `AskUserQuestion`, `PermissionRequest`
`AskUserQuestion` (with no `tool_use_id`), `SubagentStart`, then the `Agent`'s `PostToolUse` about 3 s after the
question's dialog appeared. The question was answered about 28 s later; its `PostToolUse`, the `PostToolBatch`, the
background agent's `<task-notification>` prompt and the turn's `Stop` follow.

The `SessionStart` line is left out. `session_id`, `transcript_path`, `cwd` and `agent_transcript_path` are removed,
and the scratch directory in the paths left inside prompts and tool results is replaced with `/tmp/claude-probe/`.
Every other field is as Claude Code sent it.

`claude_queued_joined_prompt_2.1.339.json` is the `queue-operation` `enqueue` entry Claude Code 2.1.339 wrote into a
session's transcript on macOS on 2026-12-09, when Octoboard wrote three queued messages into the session back to back
while a turn ran: two reminders and, between them, a report long enough for Claude Code to take as a long paste.
Claude Code recorded two queued prompts 25 ms apart; this is the first, the first reminder and the report run
together, the reminder's Enter taken as a line break. Its `content` keeps the entry's structure as recorded: the
reminder on one row, an empty row, then the report inside `<pasted_content id="ca8e">` and `</pasted_content id="ca8e">`
on rows of their own, with no line break after the closing tag. The session and project names and ids are replaced,
and each row of the report's own text is replaced by a placeholder row that keeps its leading `> `, `- `, list number
or letter. The reminder keeps Octoboard's wording. The incident capture contains the transcript entry alone.

A separate macOS PTY probe used Claude Code 2.1.339 with a local Messages API stand-in that held a streaming reply open.
Eight messages submitted during that reply each posted a `UserPromptSubmit` with the running turn's `prompt_id`.
The local HTTP hook arrived 1.2 to 3.1 ms after Enter in those eight samples. Submitting a short line and a separate
24-line paste together produced a hook prompt containing the short line, four line breaks, and the long paste framed
by matching `<pasted_content id="bc68">` and `</pasted_content id="bc68">` tags on their own rows.

In a timing sweep during another held reply, two consecutive bracketed-paste-and-Enter writes with no delay between
them produced one combined hook prompt. One pair at each of 1, 5, 10, 25, and 50 ms of delay, and both pairs that sent
the second write after receiving the first hook, produced two separate prompts. These delays are between PTY writes.
The 25 ms in the incident is between transcript entries, after Claude Code had already joined the first two writes.
In a follow-up with 24 pairs alternating between those two extremes, Claude Code joined 8 of 12 zero-delay pairs.
All 12 pairs that waited for the first hook produced two prompts. Every hook in the follow-up carried the same
running turn's `prompt_id`.
