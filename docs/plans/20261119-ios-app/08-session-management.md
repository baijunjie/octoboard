# Session management

> Goal: everything a client can do to sessions, projects and consoles from the sidebar and its dialogs works in the
> app.
> Completion criteria: each item below can be carried out against a real daemon and its result matches what the desktop
> window shows for the same daemon; unit tests cover the forms' validation and the mapping of each request's errors.

## Technical design

- [x] **Opening a session**: the dialog with agent, account, model and reasoning effort, the compatibility switches and
      the other launch settings a session holds.
- [x] **Session actions**: rename, pin, lock, archive (with its process choices), resume, delete, hand off to another
      agent, switch account, change model or effort, change parent, and resume a conversation by its session ID.
- [x] **Stopped sessions**: an interrupted or archived session's Resume or Reopen card, its saved terminal preview and
      the read-only history of an archived session.
- [x] **Prompts addressed to the user**: folder trust prompts, session requests and requests to resume a conversation,
      answered from the app.
- [x] **Projects**: add, edit, tag, remove; the branch badge and git status; pull, push, switch branch and restore
      changes.
- [x] **Consoles**: create, edit and delete, with their agents, avatar and instructions.
- [x] **Archive view**: the full archive of a project, console session or console.
- [x] **Focus mode**: one project's or one console session's view in place of the sidebar.
- [x] **Hidden actions**: every action that opens something on the daemon's machine (the system terminal, the agent's
      own app, a file manager, a default application) is not offered.

## Implementation plan

- [x] Dialogs are native sheets and forms; confirmation wording, default focus and which button confirms follow the
      product docs for the same dialog.
- [x] Forms that edit a record follow a change made elsewhere as the concurrent-edits rules say.

## Notes for the developer

- **Reusable capabilities**: the store and request layer of the app; the UI's dialogs are the reference for fields,
  validation and error mapping.
- **Development notes**: which providers, models and efforts exist comes from the daemon's snapshot; the app never
  holds agent knowledge of its own and never branches on which agent it is, beyond what the daemon declares.
- **Reference docs**: the "Sessions", "Orchestration and agent tools" and "Projects, consoles and git" groups of
  `docs/README.md`, in particular `docs/product/opening-sessions.md`,
  `docs/product/archiving-and-resuming-sessions.md`, `docs/product/session-history.md`,
  `docs/product/handing-off-sessions.md`, `docs/product/switching-session-accounts.md`,
  `docs/product/folder-trust.md`, `docs/product/session-requests.md`, `docs/product/projects.md`,
  `docs/product/project-git-actions.md`, `docs/product/consoles.md`, `docs/product/archive-view.md`,
  `docs/product/focus-mode.md`, `docs/product/dialogs.md`, `docs/product/concurrent-edits.md`;
  `docs/conventions/provider-neutral-core.md`.
