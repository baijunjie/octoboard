# Features added on main since the plan

> Goal: the app keeps offering every feature the daemon provides to a client after `main` gained new ones while the
> app was being built (from 2026-11-20 on).
> Completion criteria: each item below works in the app as it does in the desktop app, within the app's own rules
> (host-side actions hidden, no branching on which agent it is); the app builds against `main` and its tests pass.

## Technical design

- [x] **Scheduled tasks**: the tasks page (list, create, edit, enable, delete, run now, run history), approving the
      changes an agent asks for, and the setting that approves them without asking.
- [x] **Shared memory**: a console's or project's memory (read, save, delete), the setting that turns it on, an
      agent's own memory where its provider has one, and which agent wrote an entry.
- [x] **Sign-in questions and account capabilities**: questions an agent asks during sign-in, answered from the app
      (secret text included); account management and sign-in entries following the providers' `owned_accounts` and
      `login_flow`; the CLI's npm package and credit-period quota windows.
- [x] **Opening with an account last read as signed out**, as the daemon now allows for opens the user starts.
- [x] **The new providers** (Pi, Qwen Code, GitHub Copilot CLI, Antigravity CLI, OpenCode) checked against the
      desktop app through the generic code.
- [x] **Standing notices** on a session's banner, dismissible, after the terminal-first degradation.
- [x] **The composer queue**: each session's queue of unsent messages shared by every client, listed with the
      composer (edit, reorder, send now, withdraw, each message's mode, why one came back), the session's send mode,
      sending onto the queue by it, and a composer, attachments included, for an interrupted session.
- [x] **Terminal and viewer details**: paths in terminal output linking to any host path, quoting the terminal's
      selection into the composer, GitHub-style diffs, live images over the read budget.

## Notes for the developer

- **Development notes**: the app was first ported to `main`'s protocol and UI changes (the access settings, the new
  session and Change model dialogs, the removed MCP inventory reason). Each group above is developed on its own branch
  from `ios-app` alongside milestone 13's second phase. Added at the user's request.
- **Left out**: opening a session in the agent's own application (a host-side action), and the browser-access command
  line and macOS command-line install rows (desktop only).
- **Reference**: the desktop UI in `packages/ui/` and the product docs in `docs/product/`.
