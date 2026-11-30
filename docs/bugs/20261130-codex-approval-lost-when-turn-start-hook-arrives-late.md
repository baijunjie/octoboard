> Severity: Moderate

# A Codex approval is not published when the turn's start arrives after its call

## Symptom

A Codex session waits on a command or patch approval (`waiting_user`) with no `interaction`, intermittently, when the
model answers with the tool call at once.

## Reproduction steps

1. Run `octoboardd` from a scratch home (its own `HOME`, port and data directory) whose Codex configuration
   (`$HOME/.codex/config.toml`) selects a local stand-in for the Responses API (`model_provider` with a `base_url` on
   `127.0.0.1`, `wire_api = "responses"`, a fake API key in `auth.json`) and sets `sandbox_mode = "read-only"`, so that
   an edit inside the project asks.
2. Make the stand-in answer the first request of every turn **at once** with an `apply_patch` custom tool call adding a
   file (`*** Add File: narrow3.txt`), and the request carrying the call's output with a short message.
3. Add a project and open a Codex session in it with no task; once it is idle, send it any message
   (`send_message`).
4. Read the session's record when it turns `waiting_user`, and again 15 seconds later.
5. Repeat steps 3–4 several times.

Seen in about half the runs (2 of 4 at 36 columns, 2 of 4 at 120 columns):
the record stays `waiting_user` with no `interaction`. With the stand-in delaying every answer by 1.5 seconds, 8 runs
of 8 (4 at each width) published the approval.

## Expected vs. actual

- Expected: the session is `waiting_user` with the approval as its `interaction`, with its three choices
  (`docs/product/pending-interactions.md`, "Codex": "Command and patch approvals").
- Actual: the session is `waiting_user` with no `interaction`, and stays so; the approval can be answered only in the
  terminal.

## Environment

- Codex CLI 0.167.1, macOS 26, the daemon of `main` from commit eaa68ea4e on (the commit that reads Codex approvals a
  narrow terminal wraps); the terminal's width does not matter, the runs at 36 and at 120 columns failing alike.
- Octoboard's launch of Codex (private app server, `--remote` terminal, hooks injected), against a local stand-in model.

## Scope of impact

Codex sessions whose approval follows the turn's start closely: the prompt gets no card in any client. Workaround:
answer it in the session's terminal. How often a real model's turn triggers it is unknown (inferred below).

## Leads

- Verified (code): Codex's hooks are injected as `async=true` commands (the session's launch arguments), so their
  arrival order at the daemon is not guaranteed.
- Verified (code): a `UserPromptSubmit` hook makes `apps/daemon/src/hooks/apply.rs` call
  `live.interaction.turn_started()` (the block that keeps "the calls a prompt can be matched to"), which clears every
  kept call (`InteractionState::turn_started` in `apps/daemon/src/session/interaction/mod.rs`), whichever turn it
  belongs to.
- Verified (code): a program status of `working` with no turn open does the same
  (`apps/daemon/src/session/program_status.rs`, the `ReportedState::Working` branch that starts a turn).
- Verified (code): with no kept call the Codex reader reads the approval as `Up`, and the watch stops when the session
  waits with no call to match (`Watch::look`, end, in `apps/daemon/src/session/interaction/watch.rs`); for an
  `apply_patch` or command call Codex's `PreToolUse` raises no status (`apps/daemon/src/adapter/codex/hooks.rs`), so no
  later hook starts the watch again.
- Inferred: in the failing runs the turn's `UserPromptSubmit` (or the `working` status) landed after the call's
  `PreToolUse` and cleared it; hook arrival order was not recorded.
- Inferred: a real model takes long enough before a tool call that this is rarer than with the instant stand-in; not
  measured.

## Acceptance criteria

- [ ] With the instant stand-in above, every one of at least 8 runs publishes the approval as an interaction with its
      three choices, and answering it applies the patch.
- [ ] A turn-start report that arrives after the turn's call does not leave a waiting session without its published
      approval, whichever of the hook and the program status reports it.
