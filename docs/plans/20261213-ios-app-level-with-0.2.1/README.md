# iOS app level with the desktop client at 0.2.1

## Problem

`main` moved the protocol to generation 7 in 0.2.0-beta.2 and has carried it through 0.2.1. The iOS app speaks
generation 6, so every daemon released since 0.2.0-beta.2 refuses it at `hello`. Its protocol baseline is still
0.2.0-beta.1, and some shared strings it reads are gone from the desktop's catalog. In the same range the desktop
window connected to a remote daemon gained:

- assignment rules that name several consoles;
- connection tests, a status badge and plugins' MCP servers on the Connectors tab;
- importing skills from repositories;
- sessions ordered by when they entered their status, and console avatars badged with a session count;
- the `@` picker listing sessions first and offering the folder walked into;
- the composer drawing leading marks as typed, plus new Backspace and Quote caret rules;
- standing notices showing their summary;
- moves onto accounts whose quota is used up, which are no longer refused;
- a reordered scheduled task form.

## Plan outline

A foundation milestone brings the app to generation 7 so it connects to current daemons and nothing regresses. It
lands on `ios-app` first. The feature milestones then build on it independently, each on a branch of its own from
`ios-app`. Only the plugin server editor waits for the Connectors tab, and importing from repositories waits for it
in one shared file.

## Key design decisions

- **The app's features align, in principle, with the desktop window connected to a remote daemon** (carried over from
  the 0.1.0 alignment). What the desktop offers only on its own host stays out: the zip archive dialog, starting an
  OAuth sign-in, and the native folder dialog. A folder is chosen through the daemon's directory listing. (user)
- **Generation 7 sets the baseline at its first release, 0.2.0-beta.2.** The releases after it (0.2.0-beta.3,
  0.2.0-beta.4, 0.2.0, 0.2.1) go under `later/`. A field that a daemon of the generation may leave out is decoded as
  optional, and the app supplies the released daemons' default.
- **The Rules editor takes several consoles in the foundation milestone, not later.** An editor for one console would
  collapse a rule naming several consoles when it is saved.
- **Moving onto a used-up account is allowed in the foundation milestone.** This follows the desktop: Switch, Handoff
  and request approvals keep the used-up note beside the account but no longer refuse it. The strings the old refusal
  used are gone, so it cannot wait.
- **Importing from repositories falls back by daemon version.** A generation 7 daemon older than 0.2.1 has no
  `inspect_extension_source`, so the app checks `hello`'s daemon version and keeps the one-step path import for those
  daemons. This follows the rule in `docs/structure/ios.md` for features a daemon of the same generation may lack.
  The desktop has no such fallback. (user)
- **The scheduled task form follows the desktop's new order**: the prompt, then Archive automatically, then Advanced at
  the end. (user)
- **Branches follow the umbrella plan**: each milestone is developed on its own branch from `ios-app` and merged back
  into it (`docs/plans/20261119-ios-app/README.md`, "Branches", TODO).

## Milestones

1. 01 Protocol generation 7 (closed)
2. 02 Session order and console badges (closed)
3. 03 The @ picker's order and the folder itself (closed)
4. [04 The composer's leading marks, Backspace and Quote caret](04-composer-marks-backspace-and-quote-caret.md)
5. 05 Standing notice summaries and the scheduled task form (closed)
6. [06 Connection status and plugins' MCP servers on Connectors](06-connectors-status-and-plugin-servers.md)
7. [07 Importing from repositories](07-import-from-repositories.md)
8. [07a Failures the app has no words for](07a-uncatalogued-failures.md)
9. [07b Recovery guidance and the prefilled issue report](07b-recovery-guidance-and-issue-report.md)
10. [Final confirmation](08-final-confirmation.md)

Milestones 02–07 depend on 01. Milestones 02, 03, 04, 05 and 06 can be developed in parallel. Milestone 07 shares the
Extensions section's tab actions with 06, so it starts once 06 is merged. Milestones 03 and 04 both edit "In the iOS
app" in `docs/product/message-composer.md`; the second to merge reconciles that section. Milestone 07a depends only
on 01 and can be developed in parallel with the others. (user)

Milestone 07b builds on the failure wording of 07a and starts once it is merged. (user)
