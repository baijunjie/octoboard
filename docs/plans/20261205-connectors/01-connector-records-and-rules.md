# Connector records, protocol and rules

> Goal: the library stores connectors as a third package kind, with the same on/off switch, assignment rules and
> deletion as skills and plugins, readable and writable over the protocol.
> Completion criteria: daemon tests show a connector created, edited, turned off and on, given rules, listed in
> `extension_list` and deleted; the protocol bindings and schema include the new types; no launch behaviour changes yet.

## Technical design

- [ ] A package kind `connector` beside `skill` and `plugin`, with an origin for connectors created in Octoboard
  (manual entry, JSON import and copy from an account all store the same record).
- [ ] A connector definition of one of two transports:
  - local command: command, arguments, environment, working directory;
  - remote: URL, transport (streamable HTTP or SSE), request headers.
- [ ] Each environment value and header value is either plain text, a `${VAR}` reference to the launch's environment,
  or a reference to a stored secret (the secret itself arrives in
  [03-secrets-in-the-keychain.md](03-secrets-in-the-keychain.md); until then only plain and `${VAR}` values exist).
- [ ] A connector's name follows the MCP server name rule already applied to plugin servers (letters, digits, `-`,
  `_`), is unique among connectors, and is never `octoboard`.
- [ ] Control requests to create and to update a connector's definition; turning it on and off, its rules and deleting
  it go through the existing package requests (`set_extension_enabled`, `set_extension_rules`, `delete_extension`).
- [ ] A connector has no stored versions and no updates; the requests that act on versions refuse it.
- [ ] New packages get the default rule, as an install or import does.

## Implementation plan

- [ ] Extend the library's records and schema for the new kind and its definition, in the unreleased schema version if
  there is one, otherwise as a new migration step.
- [ ] Extend the wire types and `extension_list`, regenerate the bindings and schema.
- [ ] Add the create and update requests as registered library writes, broadcasting `extension_list` before answering.
- [ ] Make the version and update paths refuse a connector with the existing error for an operation a package does not
  support.

## Notes for the developer

- **Reusable capabilities**: the extension library (its records, its write serialisation and registered writes), the
  assignment rules with their revision and `extension_rules` broadcast, the plugin server name check and normalisation
  used for plugin MCP servers.
- **Development notes**: protocol additions follow the contract rules (only grow, bindings and schema regenerated); the
  schema follows the "write only between released versions" rule stated at `SCHEMA_VERSION`.
- **Reference docs**: `docs/product/skills-and-plugins.md`, `apps/daemon/PROTOCOL.md` (the extension library
  requests), `docs/conventions/protocol-and-contracts.md`, `docs/conventions/daemon.md`, `docs/structure/daemon.md`.
