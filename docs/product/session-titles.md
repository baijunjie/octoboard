# Session titles

A session keeps its **default name** from when it opened (see "The session dialog" in
`docs/product/opening-sessions.md`). Its editable **created name** is the custom name supplied at opening or the
default if none was supplied. An optional **task title** says what the agent is working on. Octoboard takes it
from what the agent records or sends to its terminal, falling back to the user's first prompt when neither names
the task.

## Displayed names

Session navigation shows **name prefix｜task title｜default name**, with a fullwidth vertical bar and no spaces
between consecutive parts. The default name always comes last. The created name appears as a prefix only when
it differs from the default. The task title loses surrounding whitespace and is omitted if empty or equal to either
name after trimming. Each part keeps its own reading direction when the names contain different writing systems.

For example, a session named **Release** with the default **API session** first appears as **Release｜API session**.
When the agent titles its task **Check logs**, the row reads **Release｜Check logs｜API session**. Without a custom
name it would read **Check logs｜API session**.

This displayed name is used in sidebar rows, archived-session menus, focus-mode cards, archive rows and switch
chips, the archive view and the selected session's breadcrumb. Session-owner labels, session action labels,
the archive, account-switch and delete confirmations, and the confirmation of another session's request to start a
session (see "The confirmation dialog" in `docs/product/session-requests.md`) identify the session by the same name,
and so does the responsible-session badge in the Git mode's branch selector while the session it names still exists
(see "The responsible-session badge" in `docs/product/branch-responsible-session.md`), and the owner link in an
archived session's history (see "The owner the session reports to" in `docs/product/session-history.md`).
Names in these surfaces' accessible labels and full-name tooltips follow the visible name.

**Rename** edits only the name prefix. The default name and the agent's task title stay in place. For a session
with no separately saved default, its existing name serves as the default and stays at the end after a rename.
See "Renaming a session" in `docs/product/sessions.md` for availability.

## Session heading on iPhone and iPad

The session title stays on one line. If it overflows, the text fades at each edge with more to read. Drag the
title horizontally to read the rest. The status icon stays in place. Three seconds after scrolling stops, the
title returns to the start.

## Where the task title comes from

The task title is the first of these that says something:

1. **The title the agent's own records name the conversation with**: a name the user gave it in the agent, or a task title the agent generated and saved.
2. **The task in the agent's terminal title**, with the agent's decorations taken off: status glyphs and spinners,
   activity and approval markers, the agent's own name, and the project's name where the agent adds it. A terminal
   title that is only decoration, such as a startup placeholder, says nothing.
3. **The user's first prompt**, for Claude Code and Codex: its first line that is not a markdown heading, on one line
   and cut to about 80 characters with an ellipsis.

An automatic account switch keeps the session's task title even when the switch notice is the first prompt after
the agent resumes. Octoboard ignores text beginning with `Message from Octoboard:` in all three sources, including
titles already saved with the session. If a saved title contains only such a notice, the next available source
supplies the task title. If none remains, the session appears without a task title.

For an agent whose record is a tree (see "What the history lists" in `docs/product/session-history.md`), the titles its
records give are read from the conversation's current branch only: a title named on what the user went back on does
not count.

The instructions that open a handoff do not count as a prompt title, including one already saved with the session.
The receiving agent's own task title appears only once it names the conversation or puts a task in its terminal
title. See "What the receiving session takes over" in `docs/product/handing-off-sessions.md` for the name it starts with.

For Claude Code the first prompt is the first message in the conversation's transcript that the user sent: plain text
as typed, or a slash command sent as a prompt, which reads as typed, `/name args`. Lines Claude Code adds itself are not
prompts: a skill's body, notes about commands run locally, compaction summaries and tool results. Neither are
messages that did not come from the user, such as a background task's completion notice or a message from another
session, nor local commands such as `/clear`, shell input and command output, nor any other message whose text opens
with `<`.

Codex sessions launched by Octoboard usually fall to the third source: Codex does not name a conversation while an
MCP server is supplied to it the way Octoboard has to supply one. A Claude Code conversation that opens with a slash
command falls to it too, since Claude Code generates no title for one and keeps its placeholder terminal title. A
Claude Code or Codex session started with a brief shows the brief's first line until its agent names the conversation
or puts the task in its terminal title. An agent Octoboard does not know shows its terminal title as sent.

## Following an agent's title

Title changes are followed for every running session, including a session whose terminal is not selected or open
in any client, and each reads the same wherever it is shown. Connected clients receive the changes, but only when
the task title changes: an agent that turns a spinner or switches a status glyph in its terminal title causes no
change. The last terminal title and the titles from the agent's records are saved with the session and survive
archiving, interruption, reconnecting and restarting Octoboard. A record title is read from the agent's records
while the session runs and once more after it ends, so a session that has ended, or whose agent clears its terminal
title on exit, keeps the title the records gave it. Resuming or reopening keeps the title until the agent sends
another; an empty terminal title, or one containing only whitespace without control characters, no longer counts as
one. The session then shows the title from its records or omits the task title when the records give none.

The terminal title comes from OSC 0 or OSC 2 with a BEL or ST terminator. Octoboard accepts valid UTF-8 titles of at
most 4096 bytes without control characters. Other terminal strings and malformed or oversized titles leave the
saved title unchanged. On Windows, a title the console host sets of its own accord is not the agent's and is passed
over too: the path of an executable (`C:\…\codex.exe`), alone or after the one-word label of an elevated workspace
(`Administrator: C:\…\powershell.exe`, in the system's language). In a terminal running on the system's own workspace
host, a title set before the program has drawn anything on the terminal's screen is passed over as well, whoever set
it, since the console host may set one of its own as it starts; so the title an agent sets as it starts, before its
first drawing, is not followed there, while one it sets once something has been drawn is. Title observation does not remove or change the
output shown in the terminal.

## Leading activity glyphs

Agents animate glyphs at the start of their terminal title to show what they are doing. A run of the following
characters at the very start of a title, together with the whitespace after it, is not part of the title Octoboard
follows: braille patterns (U+2800–U+28FF, the usual terminal spinners ⠋⠙⠹…), the half-filled circles ◐◓◑◒
(U+25D0–U+25D3) and U+25F0–U+25F7, the stars and asterisks U+2722–U+2727 and U+2729–U+273D (among them ✳ ✶ ✻ ✽ ✦),
the raised hand ✋ (U+270B), the timer ⏲ (U+23F2), and · • ● ○ ◉ ◎ ◆ ◇. The run is left out only when the title goes on
after whitespace or ends there: a title that starts with such a character followed directly by text keeps it, and such
characters further into the title are kept.

So the saved title, and every place that shows it, never carries these glyphs; a title that only changes its glyph is
not a change, and one that is nothing but such glyphs clears the terminal title as an empty one does. The glyph is not
lost for the session's status, though: the agent's provider is handed the glyph a title starts with, and reads from it
what the agent is doing where that agent's titles say so (see "What the statuses are derived from" in
`docs/product/session-statuses.md`).
