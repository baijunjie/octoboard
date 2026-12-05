# OAuth sign-in by Octoboard, with forwarding

> Goal: a remote connector that requires OAuth is signed in to once in Settings, by Octoboard, and every session it is
> given to reaches the server signed in, whatever the agent's own OAuth support.
> Completion criteria: daemon tests against a local OAuth and MCP stand-in show sign-in, token refresh, sign-out and a
> session's request forwarded with the token; the Settings row shows the sign-in state with Sign in and Sign out.

## Technical design

- [ ] A remote connector records whether it signs in with OAuth; Octoboard is the OAuth client (discovery, client
  registration where the server offers it, the browser sign-in, token refresh).
- [ ] One sign-in per connector for the whole application; the tokens are kept in the system keychain as other secrets
  are.
- [ ] A session is given a server that Octoboard forwards to the remote one, adding the token, so the agent itself never
  holds or refreshes it.
- [ ] A connector that is not signed in, or whose refresh failed, is shown so in Settings and its forwarded requests
  fail with a message saying to sign in again.

## Notes for the developer

- **Reusable capabilities**: the keychain storage from
  [03-secrets-in-the-keychain.md](03-secrets-in-the-keychain.md); the daemon's MCP server and its per-session key; the
  Codex OAuth sign-in already run for account MCP servers, as a reference for the browser flow.
- **Reference docs**: `docs/product/account-mcp-servers-and-connectors.md` ("Signing an account in to and out of an MCP
  server"), `docs/product/who-can-reach-the-daemon.md`, the MCP specification's authorization section.

## Open

- Whether the forwarding is an endpoint of Octoboard's own MCP server or a separate local endpoint per connector, and
  how it is reached from a session on a remote host.
- What a server that offers no dynamic client registration needs from the user (a client id entered in Settings, or
  unsupported).
