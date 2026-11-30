> Severity: Moderate

# A Codex patch approval inside the project is not published as a pending interaction

## Symptom

Codex's `Would you like to make the following edits?` approval for an `apply_patch` inside the project's own directory
was never published as `Session.interaction`, so no client showed a card for it and the session could only be answered
in its conversation view.

## Reproduction steps

1. Start a daemon of this branch with Codex 0.167.1 signed in, add a project whose directory sits under `/tmp` on
   macOS (where `/tmp` links to `/private/tmp`), and start a Codex session in it with default approvals.
2. Take the session's terminal over from a phone-width client (about 36 columns), so the prompt wraps.
3. Send: `Create a file named codex.txt containing the word hi using apply_patch, then run ls. Keep it brief.`
4. When Codex shows `Would you like to make the following edits?` with `Destination:` naming the file under
   `/private/tmp/...`, read the session's record (`list_sessions`, or any client's message view).

Seen once, in the iOS app's end-to-end check; not yet repeated at another width or outside `/tmp`.

## Expected vs. actual

- Expected: the session is `waiting_user` with an `interaction` whose permission choices are `Yes, proceed`,
  `Yes, and don't ask again for these files` and `No, and tell Codex what to do differently`
  (`docs/product/pending-interactions.md`, "Codex": "Command and patch approvals").
- Actual: the session is `waiting_user` with no `interaction`; the iOS composer says the agent waits for an answer in
  the conversation view, which it shows only when the record carries no interaction (the desktop window reads the same
  field).

## Environment

- Codex CLI 0.167.1, macOS 26 host, daemon built from the `ios-app` branch.
- The project's directory was under `/tmp`; the prompt's `Destination:` showed the resolved `/private/tmp/...` path,
  wrapped across rows.
- The session's terminal was taken over at phone width.

## Scope of impact

Every client: a Codex patch approval that is not published cannot be answered from a card, only in the conversation
view. Workaround: answer it in the conversation view.

## Leads

- Verified: the iOS app shows a card for any published permission with choices (`InteractionForm.kind` in
  `apps/ios/Packages/OctoboardKit/Sources/OctoboardClient/Conversation/InteractionCard.swift`), and the composer's
  note appeared, so the record carried no interaction.
- Verified: the Codex reader matches a patch approval to its call by comparing the screen's `Destination:` with the
  paths in the `apply_patch` call's patch, accepting only a path that is the destination's tail from a separator on
  (`What::Patch` in `Approval::is_about`, `apps/daemon/src/adapter/codex/interaction.rs`). The captured case
  (`testdata/codex_interaction_patch.bin`) is a relative path outside the workspace.
- Inferred: a patch naming the file by an absolute path through `/tmp` (as the model may write from the working
  directory it is given) does not match a destination Codex shows resolved through `/private/tmp`, since the remaining
  head (`/private`) does not end in a separator.
- Inferred, not ruled out: the phone-width layout (wrapped `Destination:` and option rows) reads differently from the
  captures, which were taken at desktop width.

## Acceptance criteria

- [ ] In the reproduction above, the session's record carries the patch approval as an interaction with its three
      choices, and answering it from a card applies the patch.
- [ ] The same holds for a project directory reached through a symbolic link and for a patch naming its file by an
      absolute path.
- [ ] The same holds when the terminal is taken over at phone width.

## Findings from the second end-to-end check (ios-app e9b49a8a4)

- Reproduced: project added as `/private/tmp/ios-e2e-agents/project` (the resolved path, not through `/tmp`), Codex
  0.167.1, the session's terminal taken over at phone width (conversation view opened first, about 36 columns). The
  model's patch named the file by a relative path (`*** Add File: codex.txt`, session `cwd` `/private/tmp/...`), and
  the screen's `Destination:` showed `/private/tmp/ios-e2e-agents/project/co` / `dex.txt`, wrapped mid-name across two
  rows. No interaction was published (the composer showed "The agent is waiting for your answer in the conversation
  view"); answering with Enter in the conversation view applied the patch.
- So the `/tmp` versus `/private/tmp` lead does not explain this occurrence: the patch path was relative and is the
  destination's tail from a separator on. The remaining lead is the phone-width layout: the destination wrapped inside
  the file name, so a reader that joins or matches rows by line would see `.../project/co` and `dex.txt`.
- Wide-terminal comparison not achieved: in a session never taken over by the phone (message view only), the model
  wrote the patch with an absolute path (`*** Add File: /private/tmp/ios-e2e-agents/project/wide.txt`) and Codex
  applied it with no approval prompt at all; a second attempt asking for a relative path could not be completed (the
  iOS message view froze while the prompt was being typed). Still unverified: whether a wide-terminal
  relative-path patch approval is published.

## Findings from the third end-to-end check (ios-app 8d1189cbc): width is the cause

- Wide terminal: a Codex session opened from the iOS app and only ever shown in the message view (its terminal never
  taken over by the phone) got `*** Add File: wide2.txt` (relative path). The approval **was published**: the message
  view showed the "Permission needed" card with the destination `/private/tmp/ios-e2e-agents/project/wide2.txt` and
  `Yes, proceed`; answering from the card applied the patch (`wide2.txt` created).
- Narrow terminal, same daemon, same project, same kind of patch (`*** Add File: narrow3.txt`), but with the
  conversation view opened first so the phone took the terminal over (about 36 columns): `Destination:` wrapped inside
  the file name (`.../project/na` / `rrow3.txt`), and **no interaction was published** (the composer said the agent
  waits in the conversation view). Answered with Escape from the key row.
- So the `/tmp` lead is ruled out for this repro (the project path was `/private/tmp/...` throughout and the patch path
  relative), and the phone-width wrap of the `Destination:` line is the trigger: the reader needs to join the wrapped
  destination rows before matching the patch path.
