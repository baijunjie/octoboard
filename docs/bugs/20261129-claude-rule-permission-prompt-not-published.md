> Severity: Moderate

# A Claude Code permission prompt that names an ask rule is not published

## Symptom

A Claude Code Bash permission prompt that carries the line "Rule Bash(ls:*) from project local settings overrides auto
mode." is not published as an interaction, so clients show no permission card and only the terminal can answer it.

## Reproduction steps

1. In a project, write `.claude/settings.local.json` with an ask rule for `ls`:
   `{"permissions": {"ask": ["Bash(ls:*)"]}}`.
2. Start a Claude Code session in that project from Octoboard, in Claude Code's default auto permission mode.
3. Open the session in the iOS app and switch to the conversation view, so the phone takes the terminal over (about 36
   columns on an iPhone in portrait).
4. Ask the agent to run `ls`.
5. The terminal shows the prompt: "Bash command / List files in current directory / ls / Rule Bash(ls:*) from project
   local settings overrides auto mode. / /permissions to let auto mode decide / Do you want to proceed? / 1. Yes / 2.
   No / Esc to cancel · Tab to amend".
6. Look at the composer and the message view.

Seen on two of three end-to-end runs (the second and third); on the first run the same rule produced a card.

## Expected vs. actual

- Expected: the prompt is published as a permission interaction, and the message view shows its card with Yes and No,
  as for any other Claude Code permission prompt (`docs/product/pending-interactions.md`, "Claude Code").
- Actual: no interaction is published; the iOS composer shows "The agent is waiting for your answer in the conversation
  view." and the prompt can only be answered in the terminal.

## Environment

- Octoboard daemon built from branch `ios-app` (at 8d1189cbc), run under a scratch home; iOS app from the same branch on
  an iOS 26 simulator, connected over SSH.
- Claude Code version: Unknown (the one installed on the test machine on 2026-11-29).
- Terminal width: taken over by the phone, about 36 columns. Whether the prompt is published at desktop width:
  Unknown.

## Scope of impact

Any client (desktop and iOS) answering Claude Code sessions whose project has ask rules in auto mode: the permission
card is missing. Workaround: answer the prompt in the conversation view (terminal).

## Leads

- Verified: the prompt text above, from the terminal at about 36 columns; answering "2. No" in the terminal worked.
- Inferred: the rule lines ("Rule ... overrides auto mode." and "/permissions to let auto mode decide") between the
  command and "Do you want to proceed?" are not expected by the Claude provider's prompt reader, so it does not
  recognise the prompt.
- Inferred: width may matter, as in `docs/bugs/20261129-codex-patch-approval-not-published.md` (TODO): the first run,
  where a card appeared, may have had a wider terminal; the rule line wraps at phone width.

## Acceptance criteria

- [ ] With the steps above, the prompt is published and its card appears in the message view; answering Yes or No from
      the card answers the prompt.
- [ ] The same holds with the terminal at desktop width.
- [ ] Permission prompts without a rule line are still published as before.
