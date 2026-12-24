# Claude Code prompt and composer captures

Captured on 2026-11-20 from Claude Code 2.1.328 running interactively in a 120x40 PTY, from a throwaway home in manual
permission mode (`permissions.defaultMode: "default"`) against a local stand-in for the Messages API that scripted each
tool call. Each file is the raw output from the launch on; a state is the screen after replaying a prefix of it into the
daemon's own screen (`TerminalSnapshot::new(40, 120)`, read with `visible_text_undimmed`). The tests slice the files at
the offsets below.
The probe directory's machine-local path is rewritten in every file to `/private/tmp/probe-dir/...`, segment by
segment at the same length, so the byte offsets and the screen columns are those of the capture.

## `claude_interaction_prompts.bin` (280041 bytes)

Permission prompts and `AskUserQuestion` questions. Offsets are the end of the state.

| offset | state |
|---|---|
| 17860 | Bash `touch` prompt: Yes / always allow access to the directory / switch to auto mode / No; footer `Esc to cancel · Tab to amend` |
| 18172 | the same after Down: highlight on row 2, footer without `Tab to amend` |
| 18622 | after three Downs: highlight on the last row `No`, footer with `Tab to amend` |
| 18750 | Tab on the last row: its text field is open (empty, reads `No,`), footer without Tab |
| 19282 | text pasted into that field (`No, typed-part pasted-part`) |
| 22796 | the declined prompt gone: the input box and mode line back |
| 60801 / 60872 | Tab on the Yes row: field open (`Yes,`), then with text |
| 107289 / 107860 | Write prompt (`Create file`), then with the `No` field open |
| 127132 | Edit prompt (`Edit file`) |
| 142424 / 148490 | WebFetch prompt (`Fetch`; no footer, no amend), then with the highlight on row 3 |
| 166285 | Bash prompt whose second row is a rule field, `don't ask again for: python3 *` |
| 183796 / 184101 | the same for `curl *`, then with the rule edited to `curl -s` |
| 207990 | `AskUserQuestion`, one single-select question (`☐ Colour`, `Type something.`, `Chat about this`) |
| 226190 / 226406 | the `Type something.` row focused (empty, reads `3.`), then with text pasted |
| 241708 | after Esc: `Declined to answer Claude's questions`, box back |
| 244837 / 244953 | one multi-select (`←  ☐ Fruits  ✔ Submit  →`, `[ ]` boxes, unnumbered `Submit`), then digit 1 pressed |
| 245551 / 245628 | text typed in its last row (checks it), then Down onto the `Submit` row |
| 246464 / 250003 | `Review your answers` (`1. Submit answers` / `2. Cancel`), then submitted, box back |
| 252986 | three questions, first tab; chips `←  ☐ Colour  ☐ Fruits  ☐ Size  ✔ Submit  →` |
| 255523 | Submit tab reached with nothing answered: `⚠ Some questions are unanswered` |
| 259382 / 260347 | second tab (multi-select, `Next` row, chip `☒ Colour`), third tab |
| 261654 / 265336 | review of three answers, then submitted, box back |

What the plain text shows that the raw rendering hides: the placeholder of an open field is faint, so an empty
`No, and tell Claude what to do differently` field reads `No,` and the focused empty `Type something.` row reads `3.`.

## `claude_interaction_composer.bin` (116051 bytes)

The composer. Offsets are the end of the state.

| offset | state |
|---|---|
| 17922 | `/help` pasted: the completion popup above the box, `/help` highlighted |
| 24127 | `/he` pasted: popup with `/help` highlighted (Enter ran `/help`) |
| 31947 | `/help` typed: popup with `/help` highlighted |
| 37584 | `/probecmd foo bar` pasted: no popup (a space ends it) |
| 44794 | `/probec` pasted: popup with the one custom command `/probecmd` |
| 69410 | `/probe` pasted: popup with `/probecmd` highlighted (Enter ran `/probecmd`, not `/probe`) |
| 73351 | the same after the custom command loaded: `/probe` highlighted above `/probecmd` |
| 116051 | `compare [Image #8] and [Image #9]` in the box, two pasted image paths |

## `claude_interaction_rule_2.1.332_<cols>x<rows>.bin`

Captured on 2026-11-30 from Claude Code 2.1.332, the same way but in auto mode (`permissions.defaultMode: "auto"`)
with an ask rule for `ls` in the project's `.claude/settings.local.json` (`{"permissions": {"ask": ["Bash(ls:*)"]}}`),
the stand-in answering `run ls` with a Bash call of `ls` described as `List files in current directory`. Each file was
captured in a PTY of the size its name gives and is replayed into a `TerminalSnapshot` of that size. The probe
directory is `/private/tmp/pr-2332x`, left as it was. Each file ends with the prompt up.

| file | bytes | state |
|---|---|---|
| `…_120x40.bin` | 6109 | the whole prompt: solid rule, `Bash command`, the description, `ls` between dashed rules, then `Rule Bash(ls:*) from project local settings overrides auto mode.` and `/permissions to let auto mode decide` above `Do you want to proceed?`, `1. Yes` / `2. No` |
| `…_36x14.bin` | 3926 | the same cut at the top: the solid rule and the title left out, `↑ 2 more lines` above the footer, both dashed rules drawn |
| `…_36x12.bin` | 4451 | cut further: `↑ 4 more lines`, the first dashed rule left out too, `ls` the screen's top row |

## `claude_interaction_question_2.1.332_<cols>x<rows>.bin`

Captured on 2026-11-30 (`…_36x13.bin` on 2026-12-01) from Claude Code 2.1.332 in auto mode (`permissions.defaultMode:
"auto"`), from a throwaway home with a fake API key, the stand-in answering the prompt `askcolour` with one
`AskUserQuestion` call: the single-select question `Which colour do you prefer?`, header `Colour`, options `Red` (`The
red one`) and `Blue` (`The blue one`). Each file was captured in a PTY of the size its name gives and is replayed into a
`TerminalSnapshot` of that size. The probe directory is `/private/tmp/probe-q`, left as it was. Each file ends with the
question up.

| file | bytes | state |
|---|---|---|
| `…_120x40.bin` | 4544 | the whole dialog under the transcript: solid rule, `☐ Colour`, the question, `1. Red` / `2. Blue` with their descriptions, `3. Type something.`, a rule, `4. Chat about this`, the footer `Enter to select · ↑/↓ to navigate · Esc to cancel` |
| `…_36x15.bin` | 3011 | the whole dialog filling the screen, its solid rule the top row and the footer wrapped onto two rows |
| `…_36x14.bin` | 2826 | the same with the solid rule left out and no mark drawn: `☐ Colour` is the top row |
| `…_36x13.bin` | 2752 | the same, with the options cut down too: `❯ 1. Red` and `↓ 2. Blue`, with no `Type something` row, and still no mark |
| `…_36x12.bin` | 3484 | cut further: the chip row left out too, `↑ 1 more line` under `4. Chat about this`, and the options cut down as at 36x13 |

## Dialogs about the account a resumed session belongs to

Raw output captured on 2026-12-09 from Claude Code 2.1.340 in a 120×40 PTY, with two fake accounts against a local
stand-in endpoint (`example.invalid` addresses; the working directory in the banner overwritten with a string of the
same length). A conversation started under one account was resumed under another, which raises the dialog about whose
the session is:

- `claude_account_owner_dialog_2.1.340.bin`: "This session belongs to another account", Exit focused, the other account
  unnamed (`Started as    another account`).
- `claude_account_owner_dialog_known_2.1.340.bin`: the same where the logged-in account knows the old one: the account
  is named and the extra row `Continue, and don't ask again for A → B` is there.
- `claude_account_copy_confirm_2.1.340.bin`: "Copy this session to …?" after choosing "Copy … and continue", with
  "Continue" and "Go Back" (focused).
- `claude_account_copy_continue_2.1.340.bin`: Continue chosen: the fork shows "Copied to …" and the input box is back,
  empty, under a rule naming the fork `say ping (Branch)`.

No input box is on the screen while either dialog is up.

## `claude_*_2.1.358_<cols>x<rows>.bin`

Captured on 2026-12-24 from Claude Code 2.1.358 in manual permission mode, from a throwaway home against a local stand-in
for the Messages API. The project defines a `test-writer` agent, which the scripted session starts in the background.
Offsets are the end of the state.

| file | offset | state |
|---|---|---|
| `claude_subagent_permission_2.1.358_120x40.bin` | 7309 | the subagent's Bash prompt, `Bash command · from the test-writer agent`, the session's turn over |
| | 7386 | the same after Down: highlight on `No` |
| `claude_subagent_permission_2.1.358_40x40.bin` | 6905 | the same prompt, its title in two columns side by side |
| | end | approved: the input box back |
| `claude_subagent_permission_2.1.358_60x12.bin` | end | the same prompt cut at the top, its title left out (`↑ 5 more lines`) |
| `claude_subagent_permission_2.1.358_60x5.bin` | end | the same cut down to its question, `❯ 1. Yes`, `↑ 11 more lines` and the footer |
| `claude_subagent_permission_in_view_2.1.358_120x40.bin` | end | the same prompt come up while the subagent's view was open: the view's `◯ main` row is gone |
| `claude_subagent_permission_edit_2.1.358_120x40.bin` | end | the subagent's Edit prompt for `/private/tmp/sub-probe/edit/w/existing.txt` |
| `claude_subagent_permission_edit_2.1.358_60x10.bin` | end | the subagent's Edit prompt cut at the top: the title is left out, the question still names `existing.txt` |
| `claude_subagent_permission_foreground_2.1.358_60x12.bin` | end | its Edit prompt cut above the title with every option drawn, under `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`, the subagent in the foreground: the footer offers no stop of background agents |
| `claude_permission_2.1.358_120x40.bin` | 5386 | the session's own Bash `touch` prompt, footer `tab to amend · esc to cancel` |
| | 5672 | the same after Down: footer `esc to cancel` |
| `claude_permission_fetch_2.1.358_120x40.bin` | end | the session's own WebFetch prompt, footer `enter to confirm · esc to cancel` |
| `claude_permission_amend_2.1.358_120x40.bin` | 4783 | the session's own Bash prompt |
| | 4985 | Tab on its Yes row: the text field open, footer `esc to cancel` |
| `claude_agent_list_2.1.358_120x40.bin` | 7211 | a background agent running, the input box focused |
| | 7495 / 7729 | the agent list focused on its main row (`↑/↓ to select`), then on the agent's (`enter to view · x to stop`) |
| | 10161 | the agent's view |

## `claude_interaction_question_*2.1.358_<cols>x<rows>.bin`

`AskUserQuestion` on Claude Code 2.1.358 in manual mode, against a scripted local model endpoint: the single-select
`Which colour do you prefer?` (`Colour`: `Red`, `Blue`), the multi-select `Which fruits do you like?` (`Fruits`: `Apple`,
`Pear`, `Plum`), and both followed by the single-select `Which size fits?` (`Size`: `Small`, `Large`).

| File | Offset | State |
|---|---|---|
| `claude_interaction_question_2.1.358_120x40.bin` | 3966 | the single-select question as first drawn |
| | 4045 | highlight on `2. Blue` |
| | 4243 | highlight on `3. Type something else` |
| | 4295 | `pasted text` pasted in that row |
| `claude_interaction_question_2.1.358_36x12.bin` | end | the same cut down: `↓ 2. Blue`, `+1 more option` |
| `claude_interaction_question_multi_2.1.358_120x40.bin` | 4514 | the multi-select question as first drawn |
| | 4569, 4624 | `1` then `3` pressed, their boxes checked |
| | 5006 | highlight on `4. [ ] Type something else` |
| | 5087 | `pasted text` pasted there, its box checked |
| | 5220 | highlight on `Submit` |
| `claude_interaction_question_several_2.1.358_120x40.bin` | 4335 | three questions, the first page |
| | 5934 | `1` pressed: the second page, `Colour ✔` in the title row |
| | 6040, 6095 | `1` then `3` pressed there |
| | 6646 | highlight on `Next` |
| | 7099 | Enter: the third page |
| | 7418 | `2` pressed: the review, every question answered |
| `claude_interaction_question_several_2.1.358_36x14.bin` | 3171 | the first page, its title row wrapped |
| | 3893 | `1` pressed: the second page, its options cut down |
| `claude_interaction_question_unanswered_2.1.358_120x40.bin` | end | the review with only `Size` answered |
| `claude_interaction_question_draft_2.1.358_120x40.bin` | 7961 | the single-select question above an input box holding `half a message` |
| | 8227 | the draft just cleared: `You can answer in a moment` |
| | end | the question in place of the box |
| `claude_interaction_question_draft_2.1.358_60x8.bin` | end | over the draft `2`, the title left out: `↑ 5 more lines · +2 more options` |
| `claude_named_question_2.1.358_120x40.bin` | end | over a draft in a session started with `--name probe`, the name in the rule above the box |
| `claude_interaction_question_wrapped_2.1.358_40x24.bin` | end | a long question over six rows, a faint `│` before each |
| `claude_interaction_question_list_2.1.358_120x40.bin` | end | a question that holds a numbered list |
| `claude_interaction_question_headers_2.1.358_120x40.bin` | 3385 | two questions with long headers, cut short in the title |
| | end | `1` pressed: the second page |

## `claude_*permission_draft_2.1.358_<cols>x<rows>.bin`

Permission prompts that came up over the draft `half a message` on the same version and endpoint.

| File | Offset | State |
|---|---|---|
| `claude_permission_draft_2.1.358_120x40.bin` | 9722 | the session's own Bash prompt above the input box |
| | 10037 | the draft just cleared |
| | end | the prompt in place of the box |
| `claude_subagent_permission_draft_2.1.358_120x40.bin` | 10512 | a background subagent's, the session idle |
| | 10794 | the draft just cleared |
| | end | the prompt in place of the box |
| `claude_named_subagent_permission_2.1.358_120x40.bin` | end | the same in a session started with `--name probe`, the name in the rule above the box |
| `claude_subagent_permission_draft_2.1.358_60x14.bin` | end | the same cut down below its command: `↓ 11 more lines` |
