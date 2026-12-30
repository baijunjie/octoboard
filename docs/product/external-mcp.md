# External MCP access

An app with an access token acts as the user across all workspaces. It can read conversations,
give instructions, answer approval requests and change settings. Every token grants the same tools.
Only give tokens to apps you trust. Issuing a separate token for each app lets you revoke one app's
access independently.

## Access tokens

In the desktop application's main window, open **Settings** → **Access** → **MCP**. Access starts
off. Turning it on asks for confirmation. Turning it off stops new calls immediately and keeps
all tokens. Before turning it back on, revoke any tokens whose holders should no longer have access.

The operating system chooses a local port on first startup. Octoboard keeps the switch and port
across restarts. If the saved port cannot be opened, the switch stays on and the panel shows an
error with no address to copy. Use **Change port** to restore service or free the saved port and
retry. Octoboard never changes ports automatically.

Once a port has been assigned, **MCP port** shows its number even while access is off. **Change
port** accepts a whole number from 1 to 65535. Stop clients that use the old address before saving.
If the new port is unavailable, the change fails with `external_mcp_port_unavailable`. The saved
port and any service running there stay intact.

- With access on, a successful change disconnects clients at the old address and immediately
  serves the new one. Update the URL in each client before reconnecting. Existing tokens stay valid.
- With access off, Octoboard checks that the port is available and saves it without enabling access
  or reserving the port for later.
- If the daemon omits `configured_port`, the panel has no port editor. To retry an unavailable
  port on an older daemon, free it and turn access off and back on.

You can manage tokens even while the service is off.

- **Issue token** suggests the first unused numbered name, starting with **Token 1** in English.
  You can edit it before issuing. Names must have 1 to 100 characters after trimming.
- The new token is masked. Reveal or copy it before closing the dialog. Octoboard cannot show
  it again. While an address is available, you can also copy a complete configuration containing
  the token. The separate copy button beside the service address copies only the URL.
- The table shows each token's name, creation time and last use, newest token first. Last use
  starts at **Never** and updates at most once a minute.
- **Rename** changes only the name. If someone has revoked the token, the rename fails with
  `external_mcp_token_revoked` and the panel reloads the list.
- **Revoke** asks first. Confirming invalidates that token for every app using it. To replace a
  lost token, revoke it and issue a new one.

A failed list read offers a retry. Reconnecting clears pending edits and confirmations and waits
for fresh data. A new token already displayed remains available until its dialog closes.

## Managing access from the command line

Run these commands on the host where the daemon is running, as the same operating system user.
An SSH shell works. The commands read the local launch key and share the switch, port and tokens
with Settings. Changes take effect without a confirmation prompt. The session's stdio bridge
(`octoboardd mcp --session …`) takes separate arguments that cannot be combined with these commands.

| Command | Result |
| --- | --- |
| `octoboardd mcp on` | Enables access for all unrevoked tokens and shows the loopback URL. |
| `octoboardd mcp status` | Shows the loopback URL when listening or reports that access is off. |
| `octoboardd mcp off` | Stops new calls and keeps the tokens. |
| `octoboardd mcp token create <name>` | Prints the secret once, alone on one line of standard output. The warning goes to standard error. |
| `octoboardd mcp token list` | Prints each full ID, a tab and the quoted, escaped name, or reports an empty list. Secrets are never listed. |
| `octoboardd mcp token revoke <id>` | Revokes the token by its full ID from the list. An unknown ID fails. |

Use a private terminal to create tokens. If a reply is lost, check the status and token list before
retrying. Revoke any token whose secret you lost.

Exit status is 0 on success, including a status check when access is off, 3 when the daemon is
not running, 2 for command syntax errors and 1 for other failures. Management fails during cleanup,
when the launch key is unavailable or when the daemon lacks support. If access is enabled but the
listener cannot open its port, `on` and `status` fail with the port number when known. Free the
port and run `octoboardd mcp on` again.

## Connecting an app

Turn access on before issuing a token to use **Copy MCP config**. Paste the JSON only
into a trusted app that accepts `mcpServers` with HTTP headers. For example, a configuration
with the secret replaced by a placeholder looks like this.

```json
{
  "mcpServers": {
    "octoboard-user": {
      "type": "http",
      "url": "http://127.0.0.1:49237/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

For manual setup, use the exact URL shown in Settings or by `octoboardd mcp status`. Send one
`Authorization: Bearer <token>` header on each request. The service uses stateless MCP
Streamable HTTP with JSON responses on its own IPv4 loopback port. A missing, invalid,
duplicated or revoked credential gets HTTP 401.
A query string or an unacceptable `Host` or `Origin` gets HTTP 403. The browser key and the tokens
issued to Octoboard sessions do not grant access here.

The address is local to the network namespace running Octoboard. An isolated virtual machine on
the same computer has its own loopback address. When Octoboard releases the port, another program
in the same network namespace could take it and receive the token from a connector that retries
automatically. If untrusted programs can run there, pause those connectors before stopping the
service. Revoke a token if it may have been exposed.

After initialization, `tools/list` gives the available tools and their input schemas. A successful
`tools/call` returns JSON in a text content block. A tool failure sets `isError`. Check the result
before repeating a write. An accepted write can finish after a disconnection, revocation or shutdown
of MCP access.

## Session tools

1. Find a workspace with `list_workspaces`, including one with no projects. Use `list_projects`
   for all projects or filter by `workspace`. Use `list_agents` to find agents and accounts.
2. Call `open_session` with `{"workspace_id":"W","task":"Review the release plan"}` to start a hub
   session. Add `"project_id":"P"` for a project session. To bind it to another session, specify
   `bound_to`. The tool waits for launch and returns `session_opened` with `session.id` or reports
   the launch failure.
3. Call `send_message` with `{"session":"S","text":"Check the release notes"}`. The session receives
   a user message. The connector has no session identity, parent or reporting relationship.
4. Find sessions across workspaces with `list_sessions` and `list_archived_sessions`. Supply a
   session ID to `get_session` or `read_session_history`. There is no caller-relative `yours`
   filter or ownership flag. The record includes the status the user sees, `pending_question_set`
   and `interaction`. Use `list_pages` to read the session's reports, oldest first.
5. To wait for progress, repeat `get_session` with `{"session":"S","since":"R","timeout_seconds":20}`,
   substituting the previous `revision` for `R`. See "Session records" in
   `docs/product/what-every-session-reads.md`.
6. Use `get_question_set` and `submit_question_set` for a Questions card, `answer_interaction`
   for an interactive prompt and `list_session_requests` and `answer_session_request` for approvals.
   Use the current question set, interaction or request ID when answering.

## Settings and other user actions

`get_workspace` includes `hub_session_prompt`. The workspace's `accounts` maps each agent to an
account ID or `null` for the default. A project's `accounts` uses `{"kind":"inherit"}`,
`{"kind":"default"}` or `{"kind":"account","id":"…"}` per agent. These values can be used in updates.
Omitting `account` on `open_session` allows inheritance. On `open_session` and `switch_session_account`,
`null` or `"default"` selects the default account. For `list_agent_models`, omit `account` or
pass `"default"` to use it.

Use `versions` from `get_workspace` or `get_project`, or `settings.versions` from `get_settings`,
to supply `base_versions` when updating fields. A stale field can produce `write_conflict`.
See "The version check" in `docs/product/concurrent-edits.md`.

Tools also cover session controls, workspace and project creation and removal, scheduled tasks,
memory, extensions and connectors. `list_project_changes`, `list_project_branches` and `read_project_diff`
require an explicit `project` ID. Only the operations listed by the service are available. Access
administration is unavailable. Actions that require a session identity, such as reporting to a
parent or asking the user a question, belong to Octoboard's internal session tools.
