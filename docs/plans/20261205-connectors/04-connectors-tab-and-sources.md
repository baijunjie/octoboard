# The Connectors tab and its sources

> Goal: Settings lists, adds, edits and removes connectors in a Connectors tab of the Skills and plugins section, from
> manual entry, a pasted or chosen MCP JSON, or a copy of an account's local MCP server.
> Completion criteria: UI tests cover the tab, the editor and both import paths; gallery scenarios show the tab, the
> editor (local and remote), the JSON import with a refusal, and the copy from an account; the user confirms the screens.

## Technical design

- [ ] The section's tab strip becomes Skills · Plugins · Connectors · Marketplace; the section is renamed to cover
  connectors.
- [ ] A connector row has the same parts as a package row: name, transport and target, the on/off switch, and a menu
  with Edit, Rules and Delete.
- [ ] An editor dialog for a local command (command, arguments, environment, working directory) or a remote server (URL,
  transport, headers), each value marked as plain, `${VAR}` or secret; a secret shows as set, with Replace and Clear.
- [ ] Import from MCP JSON: paste text or choose a file holding `mcpServers` (or a bare server map); every server is
  shown before anything is created, a name already taken or a form a launch cannot give is marked and skipped.
- [ ] Copy from an account: the account's Connectors and MCP dialog offers, on a local MCP server, a copy into the
  library; platform connectors offer none.
- [ ] The Support by agent dialog has a connectors row.

## Implementation plan

- [ ] Add a daemon request that parses MCP JSON into connector definitions without storing them, so the dialog can show
  what would be created, and reuse the create request to store the chosen ones.
- [ ] Add what the account's MCP inventory needs to give a copy its definition, where the inventory does not carry it.
- [ ] Build the tab, rows and editor on the section's existing list, row and dialog parts; then the import dialog; then
  the copy action in the account dialog.
- [ ] Add the copy for every new string to every catalog.

## Notes for the developer

- **Reusable capabilities**: the Skills and plugins section's tab strip, list rows, switch column, Rules dialog and
  Support by agent dialog; the import dialog's folder and file choosing; the account MCP inventory and its dialog.
- **Development notes**: follow the UI standard for Settings view switches and dialog states; gallery work goes through
  the gallery skill.
- **Reference docs**: `docs/product/skills-and-plugins-settings.md`, `docs/product/account-mcp-servers-and-connectors.md`,
  `docs/conventions/ui-standard.md`, `docs/conventions/ui-accessibility.md`, `docs/conventions/i18n-in-code.md`,
  `docs/structure/ui.md`.
