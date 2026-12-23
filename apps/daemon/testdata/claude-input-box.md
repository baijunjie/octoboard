# Claude Code input box captures

Captured on 2026-10-26 from Claude Code 2.1.310 running interactively in a 120×40 PTY against the real API. Each file
is the visible screen as a terminal emulator rendered it at that moment, trailing spaces removed and the working
directory in the banner shortened.

- `claude_input_restored.txt`: Esc pressed while the model was still thinking: Claude Code put the prompt's text back
  in its input box.
- `claude_input_restored_lines.txt`: the same for a prompt of three lines.
- `claude_input_one_ctrl_u.txt`: that three-line prompt after one Ctrl-U, which cleared its last line and left the
  line empty; the next Ctrl-U removed the empty line.
- `claude_input_cleared.txt`: a restored prompt after Ctrl-U: the input box is empty.
- `claude_input_draft.txt`: the near miss — text typed into the input box while the model was writing, still there
  after the Esc that interrupted the turn.

Raw output, replayed into the daemon's own screen by the tests, captured on 2026-10-26 from Claude Code 2.1.310 in a
120×40 PTY with a real account (the working directory in the banner overwritten with a string of the same length):

- `claude_input_placeholder.bin`: a fresh session at its prompt: the empty box shows the placeholder `❯ Try "write a
  test for <filepath>"`, written faint (SGR 2). It was not seen mid-turn, after a turn, or after an Esc in the same
  session.
- `claude_input_restored.bin`: the same session after its second prompt was cancelled with Esc before any output: the
  prompt is back in the box, written plain.

Raw output captured on 2026-11-02 from Claude Code 2.1.316 in a 120×40 PTY, from a scratch config directory with a
fake API key against a local stand-in endpoint that held the turn open (the working directory in the banner
overwritten with a string of the same length):

- `claude_input_queued.bin`: a one-line message pasted and submitted mid-turn, which Claude Code queued: the empty box
  shows the hint `❯ Press up to edit queued messages`, its first character drawn inverse (the cursor) and the rest
  faint.
- `claude_input_queued_draft.bin`: the near miss — the same session after `draft words` was typed while the message
  was still queued: the text replaces the hint, written plain.

Captured on 2026-11-13 from Claude Code 2.1.322 running interactively in a 120-column PTY against the real API, as the
daemon's parsed screen showed it (trailing spaces removed):

- `claude_input_history.txt`: Up pressed at an idle, empty input box: Claude Code put the last prompt back in the box
  and labelled the rule above it with where in the prompt history it is, `─── History 100/100 ───…`; the rule below is
  plain.

Raw output captured on 2026-12-09 from Claude Code 2.1.340 in a 120×40 PTY, from a scratch config directory with a fake
API key against an unreachable endpoint (the idle box needs no reply), with the session named by `--name` (the working
directory in the banner overwritten with a string of the same length). A session with a name has it drawn into the rule
above the input box: the rule's run of `─`, a space, the name, a space and one more `─` at the right edge, the whole row
filling the 120 columns (a wide character counts two). The name is cut with `…` when it does not fit, and then the run of
`─` is empty and the row starts with exactly one space: ` Report from … (Branch) a… ─`. The rule is drawn in one colour
(256-colour 244) with no faint cells, so blanking faint cells leaves it as it is; the rule below the box stays plain. The
default and the fullscreen TUI (`"tui": "fullscreen"`) draw it the same. `/rename <name>` in a running session produces the same rule
(seen in a throwaway run, not kept). The empty box shows a faint `Try "…"` placeholder, as unnamed sessions do.

- `claude_named_short_empty_2.1.340.bin` / `claude_named_short_draft_2.1.340.bin`: the name `short name`, which fits
  (`─── … ─── short name ─`), at an empty box and after `draft words` was typed.
- `claude_named_long_empty_2.1.340.bin` / `claude_named_long_draft_2.1.340.bin`: a name of more than 120 columns with
  CJK characters in it, cut short.
- `claude_named_long_fullscreen_empty_2.1.340.bin` / `claude_named_long_fullscreen_draft_2.1.340.bin`: the same long name
  in the fullscreen TUI.
- `claude_named_permission_2.1.340.bin`: the near miss — a Bash permission prompt in a named session, captured from a
  local stand-in for the Messages API that answered the prompt `runtouch` with a Bash call (manual permission mode). The
  name is not in a rule above a box there but in the row under the dialog's footer, so no input box is on the screen and
  the dialog is read.
- `claude_named_history_2.1.340.bin`: Up pressed at an idle, empty box of a named session (default TUI, the long name)
  after one prompt: the prompt is back in the box and the History label takes the place of the name in the rule, which
  Claude Code writes faint, so with faint cells blanked it is `───` and a gap of spaces, then the rule. A name and a
  History label were not drawn together.
- `claude_subagent_view_2.1.340.bin` / `claude_named_subagent_view_2.1.340.bin`: the near miss — a background agent's
  view (a `run_in_background` `Agent` call answered by a stand-in Messages API that held the agent's own request open;
  Down twice in the task list, then Enter), in a session without a name and with one. The view keeps the `❯` box, and
  the rule above it carries the agent's name, not the session's, filling the whole width the way a session's name does:
  `──…── Slow probe agent ─`. What tells it from the session's box is the task list below the box's bottom rule, whose
  main row is hollow, `◯ main`, with the agent's row selected (`❯ ⏺ general-purpose  Slow probe agent`). The daemon
  reads no input box off that screen.

The scroll pill of the fullscreen TUI was not captured: that needs a conversation long enough to scroll.

The screens of the dialogs about the account a resumed session belongs to, with no input box on them, are in
`claude-interaction-captures.md`; they are near misses for the box reading.

## Light and dark hints in 2.1.357

Recorded on 2026-12-23 in a 30-row PTY with a scratch home. The scratch path and test key display are redacted.
Replay the raw output at the width listed for each file.

- `claude_light_rgb_suggestion_2.1.357.bin` (112 columns) shows `Once fixed, send a message` after a turn.
  Losing focus repaints the inverse first letter in the same grey as the rest of the hint. Regaining focus restores
  the inverse letter. Typing `sandbox draft` replaces the hint, and Ctrl-A puts the cursor back on the first letter.
  The rest of the draft keeps the default foreground.
- `claude_light_rgb_placeholder_2.1.357.bin` (36 columns), `claude_light_indexed_placeholder_2.1.357.bin`
  (39 columns) and `claude_light_ansi_placeholder_2.1.357.bin` (40 columns) show the initial example prompt in
  RGB (95, 95, 95), palette index 240 and bright black respectively.
- `claude_dark_placeholder_2.1.357.bin` (37 columns) shows a dark theme's faint example prompt (SGR 2).
