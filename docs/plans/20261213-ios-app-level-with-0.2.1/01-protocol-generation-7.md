# 01 Protocol generation 7

> Goal: the app speaks generation 7, connects to every daemon released since 0.2.0-beta.2, and loses nothing that
> worked on generation 6.
> Completion criteria: `test:scripts`, `test:packages` and the app's tests pass; `generate` runs clean; the Demo
> daemon and the fixtures are generation 7; the app connects to a 0.2.1 daemon.

## Technical design

- [ ] Protocol baseline: desktop-v0.2.0-beta.2's released control and terminal output schemas and `release.json`. Under
  `later/`: 0.2.0-beta.3, 0.2.0-beta.4, 0.2.0 and 0.2.1. Regenerate the bindings. `Session.status_changed_at` comes
  out optional.
- [ ] Released daemon default for `status_changed_at`. When it is absent, a session is ordered by what the client saw,
  as the desktop's `?? 0` does.
- [ ] `ExtensionRule.console_ids` replaces `console_id` in the rule model, the rule lines and the rule edit. The
  Rules sheet offers every console or chosen consoles (several). A deleted console stays shown, ticked, until it is
  unticked. Save is held with "Choose at least one console." while none is chosen. Rule lines list several consoles
  with the renamed separator key.
- [ ] Moves onto a used-up account: Switch, Handoff and request approvals no longer refuse the account; they keep the
  used-up note beside it. Drop the keys `quota.accountUsedUp` and `quota.accountUsedUp.resets`.
- [ ] Shared strings follow the desktop's catalog:
  - configuration export's Select all, Deselect all and counts move to `common.selectAll`, `common.deselectAll`,
    `common.selectedOf` and `common.selectedFraction`;
  - the section's search entry moves off `settings.section.extensions.menu`;
  - `settings.extensions.import.pathDescription` gets its new arguments;
  - the library row's Update is dropped; Versions keeps Update now;
  - the connector editor's `kindsNote` is dropped;
  - `settings.extensions.rule.agents.separator` is renamed `settings.extensions.rule.separator`.
- [ ] Fixtures, the Demo daemon and the tests move to generation 7: `hello`, `session-upserted` with
  `status_changed_at`, a released snapshot from the generation's first release, and rule cases with `console_ids`.
- [ ] The session order parity harness calls the desktop's new `compareSessions` signature. The existing cases still
  hold; status-entry cases are added in milestone 02.

## Handoff

- When this milestone closes, update the generation named in
  `docs/plans/20261206-ios-app-level-with-0.1.0/07-final-confirmation.md` to 7.

## Notes for the developer

- **Reusable capabilities**: the bindings generator and its release baseline, the released-daemon defaults, the shared
  strings generator and its key list, and the Demo daemon.
- **Development notes**: the generator needs no change. Swift that breaks is limited to the rule model, the rule edit,
  and the tests and fixtures that name `console_id`. Strings that come in through the `settings.extensions.*` pattern
  fail at run time, not at generation, so check every use of a renamed or removed key.
- **Reference docs**: `docs/structure/ios.md` ("Wire types", "Strings", "Skills, plugins and connectors"),
  `docs/product/skills-and-plugins-settings.md` ("The Rules dialog"), `docs/product/skills-and-plugins.md`
  ("Assignment rules"), `docs/product/account-quotas.md`, `docs/product/switching-session-accounts.md`,
  `docs/product/handing-off-sessions.md`, `docs/conventions/protocol-and-contracts.md`.
