# Connectors in the extension library

## Problem

Sessions get MCP servers today in three ways, none of which lets the user give one MCP server to the sessions of every
agent from inside Octoboard:

- **Platform connectors** (claude.ai connectors, ChatGPT Apps) belong to the vendor's platform account and are connected
  on the vendor's side. Octoboard only reads them (the Connectors and MCP dialog).
- **An account's own local MCP servers** live in that agent account's configuration. Octoboard reads them, and signs a
  Codex account in to an OAuth server.
- **A plugin's MCP servers** come with a plugin of the extension library and are injected per launch by its rules, but
  only as part of a plugin, and the Settings rows do not show them.

## Plan outline

Add a third kind of library package, the **connector**: one standalone MCP server, defined once in Octoboard and given
to the sessions its assignment rules select, through the per-launch MCP configuration every agent takes.

- A connector is a local command (command, arguments, environment, working directory) or a remote server (URL and
  request headers).
- It comes from manual entry, from a pasted or chosen MCP JSON (`mcpServers`, one or several servers at once), or as a
  copy of a local MCP server an account already has (from that account's MCP inventory).
- Its secrets are kept in the system keychain, the database holding only a reference; a value may also be a `${VAR}`
  reference to the launch's environment.
- It reuses the library's machinery: turning it on and off, the assignment rules and their revision, deletion, the
  console session's tools and their approval.
- Settings shows it as a fourth tab of the Skills and plugins section, and a plugin's row lists the MCP servers it brings,
  each of which can be turned off on its own.
- A remote server that signs in with OAuth is signed in to once for the whole application, by Octoboard itself, which
  holds the token and forwards the session's traffic.
- Platform connectors are out of scope: they belong to the vendor's account and Octoboard has no way to change them.

## Key design decisions

- **The application's settings win over the user's global configuration at run time.** "Not modifying the user's
  configuration" means never writing their configuration files; it does not mean a launch may not override them. A
  session started by Octoboard follows Octoboard's settings first. For servers of one name the order is: connector,
  then plugin server, then the account's own server. This reverses the current rule for plugin servers (the account's
  own server of the same name currently wins), and the change applies to plugin servers as well.
- **Secrets in the system keychain, with `${VAR}` references allowed.** The user can enter a token in Settings without
  it landing in `octoboard.db` in plain text; a value can still come from the environment for users who manage secrets
  there.
- **One OAuth sign-in per connector for the whole application,** not one per agent account: the user signs in once in
  Settings and every session the connector is given to uses that token. This follows from the application's settings
  coming first, and needs no per-account sign-in state.
- **Octoboard is the OAuth client and forwards the traffic,** so every agent gets a signed-in server the same way,
  whatever its own OAuth support.
- **A fourth tab in Skills and plugins** (Skills · Plugins · Connectors · Marketplace), so the rules, switches and
  per-agent support dialogs are shared rather than reached across sections.
- **The console session's tools cover connectors,** their writes asking the user as the other library writes do (and
  following the same auto-approve switch). A secret's value is never returned by a tool, only whether it is set.

## Milestones

1. [Connector records, protocol and rules](01-connector-records-and-rules.md)
2. [Giving connectors to launches, and the precedence of servers](02-launch-injection-and-precedence.md)
3. [Connector secrets in the system keychain](03-secrets-in-the-keychain.md)
4. [The Connectors tab and its sources](04-connectors-tab-and-sources.md)
5. [A plugin's MCP servers listed and turned off one by one](05-plugin-servers-one-by-one.md)
6. [Connector tools for the console session](06-console-session-tools.md)
7. [OAuth sign-in by Octoboard, with forwarding](07-oauth-sign-in-and-forwarding.md)

## Open

- Whether a connector is carried by a configuration export (`docs/product/settings-in-a-configuration.md`), and what
  happens to its keychain secrets then.
- Whether marketplaces can offer standalone MCP servers; the marketplace formats seen so far have no such entries.
- The shape of the OAuth forwarding (see the open points in
  [07-oauth-sign-in-and-forwarding.md](07-oauth-sign-in-and-forwarding.md)).
