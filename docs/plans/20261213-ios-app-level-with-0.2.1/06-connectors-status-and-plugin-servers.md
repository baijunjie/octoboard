# 06 Connection status and plugins' MCP servers on Connectors

> Goal: the Connectors tab offers what the remote desktop window's does: connection status and tests, plugins' MCP
> servers with their editor, and the agent's request to change one.
> Completion criteria: every item below works against the Demo daemon and is covered by the app's tests; "In the iOS
> app" in `docs/product/skills-and-plugins-settings.md` lists only differences that remain.

## Technical design

- [ ] Each connector row carries one status badge and an "N tools" badge. The badge opens details:
  - Test connection (`test_connector`) and the latest test;
  - the overrides that hide the connector;
  - missing variables;
  - why a sign-in expired, including an address that changed.
- [ ] The library is listed again when the section opens, when the app returns to the foreground, and on a new
  snapshot.
- [ ] A "From plugins" group on Connectors lists plugins' MCP servers:
  - each with its switch, Configure and Plugin rules;
  - each with its sign-in state, Cancel and Sign out carrying `server`;
  - `connector_sign_in_ended.server` updates the server's own sign-in.
  The rows under the plugin on the Plugins list go.
- [ ] Each tab offers only its own Add.
- [ ] The plugin server editor: Variables, Env or Headers, and Sign-in. It saves with `update_plugin_server` and
  `base_revision`, offers Reload when the server changed elsewhere, and handles `plugin_server_changed`.
- [ ] The agent's `update_plugin_server` session request is offered with its sentence and what the call carries.

## Notes for the developer

- **Reusable capabilities**: the extension library model, the connector editor and its secrets handling, the
  connector sign-in state, and the extension session requests.
- **Development notes**: sign-in is shown, never started, in the app (README, "Key design decisions").
- **Reference docs**: `docs/product/skills-and-plugins-settings.md` ("The Connectors tab", "The status badge", "A
  plugin's MCP servers", "Connection and override marks", "The plugin server editor"),
  `docs/product/skills-and-plugins.md` ("Configuring a plugin's MCP server", "Testing a connection", "MCP servers of
  one name"), `docs/product/session-requests.md`.
