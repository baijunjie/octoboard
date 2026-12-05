# Connector tools for the console session

> Goal: the console session can list connectors and create, edit and delete them through its MCP tools, each write
> asking the user unless automatic approval is on.
> Completion criteria: daemon tests show the reads, each write's approval request and its outcome, the refusals before
> the user is asked, and that no tool returns a secret's value; the confirmation dialog shows a connector request.

## Technical design

- [ ] The library's read tools include connectors, a secret shown as set or not set.
- [ ] Write tools to create a connector (from a definition or from MCP JSON) and to update one; turning on and off,
  rules and deletion use the existing package tools.
- [ ] A secret can be set through a tool only as a `${VAR}` reference, never as a value passed through the
  conversation.
- [ ] Each write is a session request of its own action, approved as the other library writes are, following the same
  automatic approval switch.
- [ ] The extensions guide tool describes connectors.

## Implementation plan

- [ ] Add the tools to the console session's catalogue and the protocol's tool table.
- [ ] Add the request actions and what the confirmation dialog shows for them.

## Notes for the developer

- **Reusable capabilities**: the extension library tools, their guide tool, the session request approval flow and the
  automatic approval switch for skill and plugin changes.
- **Reference docs**: `docs/product/skill-and-plugin-tools.md`, `docs/product/session-requests.md`,
  `apps/daemon/PROTOCOL.md` (the extension tools paragraph and each role's tool table).
