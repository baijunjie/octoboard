> Severity: Moderate

# A Claude Code question on a short terminal is not published

## Symptom

A Claude Code `AskUserQuestion` dialog drawn on a terminal shorter than the dialog (a phone's, about 36 columns by 14
rows or fewer) is not published as an interaction, so clients show no question card and only the terminal can answer
it.

## Reproduction steps

1. Run Claude Code 2.1.332 in a pseudoterminal of 36 columns and 14 rows, with a stand-in for the Messages API that
   answers the first prompt with an `AskUserQuestion` call: one single-select question of two options, each with a
   description ("Which colour do you prefer?", header `Colour`, options `Red` / `The red one` and `Blue` /
   `The blue one`). Record the raw output until the question is up.
2. Replay the output into the daemon's terminal snapshot at 36x14 (`TerminalSnapshot::new(14, 36)`), take the screen
   with faint cells blanked (`visible_text_undimmed`), and read it with the Claude provider's prompt reader
   (`ClaudeInteractions::read`) given the call as the turn's call.
3. The screen shows the question with its solid top rule gone, the chip row `☐ Colour` its top row; the reading is
   `Unknown`.
4. Repeat at 36x12: the chip row is gone too, `↑ 1 more line` is drawn under `Chat about this` above the footer, and
   the reading is `Unknown` again.

At 36x15, 36x16 and 36x40 the same steps read the question. The end-to-end run, a session started through a daemon
with a client taking its terminal over at that size and the session's `interaction` looked at, was not done.

## Expected vs. actual

- Expected: the question is published and its card offers the options, as for any `AskUserQuestion`
  (`docs/product/pending-interactions.md`, "Claude Code").
- Actual: the screen is read as neither a prompt nor the input box, and nothing is published.

## Environment

- Claude Code 2.1.332, auto mode, scratch home with a local stand-in for the Messages API that scripts the question.
- Octoboard daemon's prompt reader at main commit 1fe964ccd (questions read as there); measured by replaying captures,
  not end to end through a running daemon.
- Terminal sizes 36x14 and 36x12 (read `Unknown`), 36x15, 36x16 and 36x40 (read as the question).

## Scope of impact

Clients answering Claude Code questions on a small terminal, above all the iOS app in the conversation view. Workaround:
answer in the terminal, or make the terminal taller.

## Leads

- Verified: replaying the captured output of each size into the daemon's terminal snapshot and the Claude provider's
  prompt reader gives `Unknown` at 36x14 and 36x12 and a question reading at 36x15, 36x16 and 36x40.
- Verified: at 36x14 no cut mark is drawn; the solid rule above the chip row is simply off the screen. At 36x12 the
  dialog is cut like a permission prompt (`docs/agent-cli-reference.md`, "Permission prompts, questions and the slash
  popup on screen"), the mark sitting below `Chat about this`.
- Inferred: the reader finds a question by a solid rule with the chip row under it, which neither screen has.
- Inferred: the iOS app's conversation view on an iPhone in portrait with the keyboard up gives the terminal about that
  size.

## Acceptance criteria

- [ ] At 36x14 the question is published, and answering an option from its card answers it.
- [ ] At 36x12, with the chip row left out, the question is published, or reads as a prompt that is up and cannot be
      published, never as an unknown screen.
- [ ] Questions on a terminal tall enough for the whole dialog are published as before.
