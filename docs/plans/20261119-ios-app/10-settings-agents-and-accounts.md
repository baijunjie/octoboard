# Settings, agents and accounts

> Goal: the app offers the daemon's settings, its agents and accounts, and the settings a client holds itself.
> Completion criteria: each section below reads and changes the same values the desktop window's Settings shows for the
> same daemon; a session that starts waiting on the user on any connected device while the app runs raises a
> notification that opens that device and session; with the lock on, opening the app or bringing it back asks for
> biometrics or the passcode. Unit tests cover the client-held settings' storage and the notification rule.

## Technical design

- [x] **Daemon settings**: the sections a remote client can use — General, Git, Agent behavior, Trusted folders,
      Permissions, Cleanup, Updates (the daemon's own), Remote access, About — with search.
- [x] **Agents and accounts**: added agents, accounts and the default account, account details and settings, logging
      an account in, removing one, per-agent settings and tags, agent CLI versions and updates, and an account's
      connectors and MCP servers.
- [x] **Quotas**: the account usage panel, quota states, starting a usage window and Codex usage limit resets.
- [x] **Processes overview**: the running processes counted per project and console session, with the jump to each
      one's Processes panel.
- [x] **Configuration**: export to a file saved or shared from the phone, and import from a picked file with its
      review and result.
- [x] **Client-held settings**, kept on the phone per app, not per device: appearance, Markdown style, terminal font
      size and sorting.
- [x] **Notifications**: a local notification and the app's badge when a session starts waiting on the user on any
      connected device, naming the device, following the notification setting each client holds. Tapping it shows that
      device and session. Nothing arrives while the app is suspended.
- [x] **App lock**: a client-held switch, off by default; when on, opening the app or bringing it back from the
      background asks for Face ID, Touch ID or the device passcode before anything is shown.
- [x] **Left out**: settings that belong to a desktop shell (launch at login, the menu bar icon, background run,
      keyboard shortcuts, macOS privacy permissions) and every action that opens something on the daemon's machine.

## Implementation plan

- [x] Settings are grouped native forms; a switch saves as the product docs say for the same switch.
- [x] A login flow that needs a browser opens it on the phone when the agent's flow allows a browser on another
      device; a flow that does not is shown as the desktop window shows a step it cannot carry out.

## Notes for the developer

- **Reusable capabilities**: the store and request layer; the terminal view, for login steps that run in a terminal.
- **Development notes**: which settings each provider declares comes from the daemon; the app renders what is declared
  and holds no per-agent list.
- **Reference docs**: the "Agents, accounts and quotas" group of `docs/README.md`; `docs/product/settings.md`,
  `docs/product/general-settings.md`, `docs/product/git-settings.md`, `docs/product/agent-behavior-settings.md`,
  `docs/product/notification-settings.md`, `docs/product/update-settings.md`,
  `docs/product/server-form-updates.md`, `docs/product/remote-access-settings.md`,
  `docs/product/settings-in-a-configuration.md` ("The settings a client holds"),
  `docs/product/configuration-export-and-import.md`, `docs/product/session-statuses.md` ("The raised hand"),
  `docs/product/processes-on-the-rail.md`, `docs/product/account-quota-panel.md`;
  `docs/conventions/provider-neutral-core.md`.
