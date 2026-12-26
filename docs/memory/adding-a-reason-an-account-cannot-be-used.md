# Adding a reason an account cannot be used

## Where each place that picks or accepts an account checks it

The rule, a new reason checked at every place that picks or accepts an account in the same change, is
P4 in `docs/standards/principles.md`. The places, by file:

- Daemon refusals: `refuse_unless_account_usable` in `apps/daemon/src/coordinator/accounts.rs`, whose `AccountGate`
  says which reasons each operation refuses. The full gate applies to scheduled runs and automatic quota recovery.
  Explicit account switches (`switch_session_account_if` in `apps/daemon/src/coordinator/account_switch.rs`), handoffs
  (`check_open` in `apps/daemon/src/coordinator/open.rs`) and new sessions opened by agents refuse disabled or
  signed-out accounts. New sessions opened by the user refuse disabled accounts. A handoff whose account the user
  still picks (`check_handoff_open_asking`) uses the disabled-only check before approval. A new reason decides which
  gates refuse it. If the refusal has a new error code, the UI classifies that code too.
  Saving a scheduled task (`check_saved_open`) uses the disabled-only check for an account the task names. A task that
  names none is saved whatever state the accounts are in (`AccountGate::Unchecked`): a new reason never refuses there,
  and one checked beside the gate, as a sharing change is in `settled_account`, skips that gate explicitly.
- Daemon choices made without asking: the account of a session that names none (`automatic_open_choice` in
  `apps/daemon/src/accounts/choice/automatic.rs`), which passes over an unusable account whether `auto_select_account`
  is on or off, and also settles a session one session starts for another. It goes by `cannot_open` in
  `apps/daemon/src/accounts/choice/standing.rs`, where a new reason becomes a `CannotOpen` variant judged by
  `blocked_by` ahead of the quota. Decide whether the choice may still fall back to it when no account is usable, as it
  does to a used-up one (`used_up_alone`). The MCP tool descriptions and schemas
  (`apps/daemon/src/session_tools/catalogue/`) and `apps/daemon/PROTOCOL.md` describe the choice.
- The refusal when that choice finds no account (`no_usable_account`), which gives a `cause` for each account passed
  over: the variant's arm in `no_usable_account` (`apps/daemon/src/accounts/choice/refusals.rs`), and the causes listed
  at `NO_USABLE_ACCOUNT` in `apps/daemon/src/protocol/codes.rs` and in `apps/daemon/PROTOCOL.md`; in the UI
  `UNUSABLE_ACCOUNT_CAUSES` (`packages/ui/src/errors/causes.ts`), its phrase in
  `packages/ui/src/errors/unusableAccounts.ts` and that `error.unusableAccount.*` message in every catalog of
  `packages/ui/src/i18n/messages/`, which the iOS app shares; on iOS `UnusableAccount.Cause`
  (`apps/ios/Packages/OctoboardKit/Sources/OctoboardClient/UnusableAccounts.swift`). Nothing fails when a client misses
  the cause: it only says the account cannot be used.
- What agents are told before they pick: `list_agents`'s `can_open` and `cannot_open_reason` (`agent_accounts` in
  `apps/daemon/src/mcp/tools/agents.rs`), which word each `CannotOpen` the choice module reports, except a turned-off or
  removed account, which it leaves out (a new variant is a new arm there), and the list of reasons in its
  description (`apps/daemon/src/session_tools/catalogue/reads.rs`). `can_open` judges the choice for a
  session that names no account. Explicit choices can still use an exhausted account.
- Daemon work that spends an account: starting usage windows automatically (`AccountQuotas::kick_allowed` in
  `apps/daemon/src/accounts/quotas/poll.rs`, which both the kick itself and the due mark an on-demand refresh leaves for
  the poller consult).
- UI rules in `packages/ui/src/accounts/`: the choice groups, `isUsable` and `isOnlyUsedUp` (`choiceEntries.ts`),
  `avoidUnavailableAccount` and `settledInitialChoice` (`openingChoice.ts`) and the switch-menu entries
  (`switchEntries.ts`). `isUsable` is what a choice prefers, not what a new session may open on.
  The iOS app has its own copy of these rules (`AccountChoices.swift` and `AccountSwitching.swift` in
  `apps/ios/Packages/OctoboardKit/Sources/OctoboardClient/Sessions/`). Add the reason to the cases that hold the
  daemon's, the UI's and the iOS app's choice of a first account together,
  `apps/daemon/testdata/opening_account_cases.json`, as a new field on an account (like `changing_sharing`) that all
  three runners read and set up: `account_choice_tests.rs`, `openingAccountCases.test.ts` and
  `OpeningAccountCasesTests.swift`. A runner silently ignores a field it does not know.
- UI pickers and flows that use those rules: the new-session and handoff dialogs (both use
  `useLaunchChoice` and `accountOption`), quick create (`packages/ui/src/dialogs/openSessionRequest.ts`), the
  switch-account dialog and menu, switch and handoff approvals (`SessionRequestForms.tsx`), and the default-account
  pickers of the workspace dialog (`WorkspaceAccountsField.tsx`) and the project dialog. Each picker marks the account as
  its product doc says. In an action menu, use `note` to display status on a selectable item. `reason` disables it.
- The gallery's fixture daemon, in each domain module under `packages/ui/src/fixtures/` that answers a request the
  new reason refuses (`fixtureAccounts.ts`, `fixtureSessions.ts` and the like), so the gallery shows it being refused.

## Re-measure a reading in scratch homes before it refuses work

A reading that only labelled a state (a quota probe's reply, say) and is to become a reason an account cannot be used is
re-measured first against every sign-in kind the agent supports. Gate only on a reply that tells the kinds apart, and
count a reply that matches no measured marker as unknown, not as the refusing reason: an API-key or custom-provider
account answers a quota probe like a signed-out one and still works. Measure in scratch homes holding each kind of
sign-in the agent supports: fake keys and fake credential files cover most of them, with no real login. Gate on the
agent's own account state rather than its quota: a refused or empty quota request is what API-key, cloud-provider and
custom-provider accounts answer too. What each agent answered, and what could not be measured, is in
`docs/agent-cli-reference.md`, "Signing in a config directory without a terminal" (its paragraph "Before a login, on the
quota path").
