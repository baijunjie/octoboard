# External MCP access

An app with an access token acts as the user across all workspaces. It can read conversations,
give instructions, answer what waits for the user and change settings. Every token grants the same tools.
Give each trusted app its own token so you can revoke its access independently.
An app token works at the loopback address. You can also allow it at one approved
internet address. Both addresses can be used at the same time.

## Access tokens

In the main desktop window, open **Settings** → **Access** → **MCP**. The switches,
addresses and **Access tokens** table are on the same page.

Turning on **Allow MCP access** or **Internet access** asks for confirmation. Both
dialogs warn that anyone who connects with a token permitted at that address can read
all sessions, give instructions and change settings as you. They remind you that tokens
last until you revoke them, then explain what happens when you enable access.
**Allow** turns on the selected switch. **Cancel** leaves it off.

- **Allow MCP access** starts off. Turning it on enables local access. With no tokens, the
  dialog recommends giving tokens only to trusted apps. If tokens already exist, they
  regain local access. Revoke any you no longer use before proceeding. Turning the switch
  off disconnects local and internet clients, clears internet approval and keeps all
  tokens and their permissions. Turning it back on restores only local access.
- **Local access** lets you copy the loopback address and change the port once assigned.
- **Internet access** controls the managed tunnel. The row shows the connection status
  and one address. When connected, you can copy the HTTPS address. Otherwise the row
  shows the server origin when available. Older daemons without internet support omit
  this row. See "Managing internet access" below.

The operating system chooses a local port on first startup. Octoboard keeps the switch and port
across restarts. If the saved port cannot be opened, the switch stays on and the panel shows an
error with no local address to copy. Use **Change port** to restore service or free the saved port and
retry. Octoboard never changes ports automatically.

When the local address is unavailable, the row shows the saved port if one exists. **Change
port** accepts a whole number from 1 to 65535. Stop clients that use the old address before saving.
If the new port is unavailable, the change fails with `external_mcp_port_unavailable`. The saved
port and any service running there stay intact.

- With access on, a successful change disconnects clients at the old address and immediately
  serves the new one. Update the URL in each client before reconnecting. Existing tokens stay valid.
- With access off, Octoboard checks that the port is available and saves it without enabling access
  or reserving the port for later.
- If the daemon omits `configured_port`, the panel has no port editor. To retry an unavailable
  port on an older daemon, free it and turn access off and back on.

Under **Access tokens**, you can choose **Issue token** even when MCP access is off.
Octoboard suggests the first unused numbered name, starting with **Token 1** in English.
Names must have 1 to 100 characters after trimming. Use a name that identifies the app.

**Issue token** defaults to local access. When the approved tunnel is connected and
there is no signing failure or status error, the dialog offers **Allow internet access**.
With the switch off, the dialog explains how turning it on lets the app connect over
the internet. With it on, the dialog confirms that the same token works at both addresses.
For an existing token, turn on the switch in its row and give the app the HTTPS address.
Its secret stays the same and cannot be displayed again.

If the selected destination becomes unavailable, the dialog keeps the name and blocks
issuance for that destination until the same service, profile and address are available
again. Turn off the switch to issue a local token instead.

Check the address on the settings page. The naming and result dialogs omit the URL.
Reveal or copy the masked token before closing the result dialog. Octoboard cannot show
it again. See "Connecting an app" below for copying the complete configuration.

The table lists each token once, newest first, with its name, creation time and last use.
Both addresses share a single last-use time, initially **Never**, updated at most once a
minute. If no profile is installed and no token has internet permission, the **Access
scope** column shows local access for every token.

- **Other profile** marks a permission for a profile other than the one shown under
  **Internet access**. The token still works locally. You can rename or revoke it
  even if its profile is gone.
- Turn off the switch in an app's row to withdraw just its TLS permission. This works
  even if the tunnel is off or the profile has been removed. It ends pending internet
  waits for this token and preserves local access.
- **Rename** changes only the name. If someone has revoked the token, the rename fails with
  `external_mcp_token_revoked` and the panel reloads the list.
- **Revoke** asks for confirmation. Revoking an app token invalidates it at both addresses
  and ends its pending waits there with HTTP 401. Other tokens remain valid.
  **Revoke a lost or exposed token immediately** and issue a replacement if needed.

A failed status read offers a retry. Reconnecting to the daemon clears pending edits and
confirmations and waits for fresh data. A late reply from the previous connection cannot
open a token dialog.

## Managing access from the command line

Run these commands on the host where the daemon is running, as the same operating system user.
An SSH shell works. The commands authenticate locally using the launch key. The commands below
share the main switch, port and app tokens with Settings. Changes take effect without a
confirmation prompt. Use Settings to approve the tunnel and change each app's internet
permission. The session's stdio bridge
(`octoboardd mcp --session …`) takes separate arguments that cannot be combined with these commands.

| Command | Result |
| --- | --- |
| `octoboardd mcp on` | Enables local access for all unrevoked app tokens and shows the loopback URL. |
| `octoboardd mcp status` | Shows the loopback URL when listening or reports that access is off. |
| `octoboardd mcp off` | Stops local and internet access, clears internet approval and keeps the tokens. |
| `octoboardd mcp token create <name>` | Creates a loopback-only app token and prints its secret once, alone on one line of standard output. The warning goes to standard error. |
| `octoboardd mcp token list` | Lists app tokens, including those with TLS permission. Each line has the full ID, a tab and the quoted, escaped name. The list omits secrets and permissions. |
| `octoboardd mcp token revoke <id>` | Revokes the listed app token at both addresses. An unknown ID fails. |

Use a private terminal to create tokens. If a reply is lost, check the status and token list before
retrying. Revoke any token whose secret you lost.

Exit status is 0 on success, including a status check when access is off, 3 when the daemon is
not running, 2 for command syntax errors and 1 for other failures. Management fails during cleanup,
when the launch key is unavailable or when the daemon lacks support. If access is enabled but the
listener cannot open its port, `on` and `status` fail with the port number when known. Free the
port and run `octoboardd mcp on` again.

### Provisioning a computer

Administrators use `octoboardd mcp device` on the computer with its daemon running. Installing a
profile writes it to disk. It grants no access by itself and leaves any live tunnel in place.
Use a trusted channel independent of the relay to exchange enrollment data and obtain
the expected relay origin and profile fingerprint. Keep the private key on the computer.

| Command | Result |
| --- | --- |
| `octoboardd mcp device prepare` | Prints the 32-byte public key as a JSON array. Creates an identity only in an empty private directory. Repeating the command returns the same key. If the key is damaged or missing alongside any existing files, stop and arrange recovery. |
| `octoboardd mcp device prove <zone>` | Reads the authority's 32-byte challenge as a JSON array from standard input and prints a 64-byte proof as a JSON array. Use the exact enrollment domain and return the proof within the authority's 30-second approval window. |
| `octoboardd mcp device install secure` | Reads the trusted profile with the approved device binding from standard input and installs it for TLS passthrough. |

The install command checks the profile against the device identity, refuses to overwrite an
inaccessible profile and prints the device label to standard output and the profile fingerprint
to standard error. At installation, compare the profile's relay origin and the printed
fingerprint with the expected values. Administrators can also check both through the local
control connection. After a profile reload, check `internet.relay` and `internet.audience`,
or the corresponding fields in `internet.replacement` if a different profile is still
running. See "Local management requests" below.

## Connecting an app

Each available MCP address appears in its own box on the settings page. Its copy button
copies the full URL alone, even when the address wraps. **Copy MCP config** is available
only in the issuance result. It pairs the secret with the local URL by default, or with the
selected HTTPS URL for internet access. The original address must still be usable.
The panel checks that the issued token ID remains listed when the daemon supplies one.
Internet configurations always require a matching token ID, relay and profile.
A status error, disconnection, signing failure or revocation can remove the action.
Octoboard never substitutes another endpoint.

You can still copy the token itself until you close the result dialog, even if the desktop
loses its connection to the daemon. Once a new daemon snapshot replaces the one used for
issuance, that dialog can no longer copy the complete configuration, even at the same URL.

Paste the JSON only into a trusted app that accepts `mcpServers` with HTTP headers. Here is a
local configuration with the secret replaced by a placeholder.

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

For a local connection, use the exact URL shown in Settings or by `octoboardd mcp status`.
For internet access, give the app the exact URL and token for the approved profile. Send one
`Authorization: Bearer <token>` header on each request. All routes use stateless MCP Streamable
HTTP with JSON responses. Even on a reused connection, a missing, invalid, duplicated, revoked
or wrong-destination credential at a working endpoint gets HTTP 401. The browser key and the
tokens issued to Octoboard sessions do not grant access here.

Adding a query string to the endpoint or sending an unacceptable `Host` or `Origin` gets
HTTP 403. **Revoke and replace any token sent to the wrong service.** A service that
terminates HTTPS can read the token even if it rejects the request.

Loopback identifies the listener. It cannot establish where the app is running. An SSH reverse
tunnel or another independent forward can deliver requests from another computer to that
listener. The same token, `Host` and `Origin` checks apply. Neither the managed internet switch
nor the app's internet permission controls such a forward.

The IPv4 loopback address is local to the network namespace running Octoboard. An isolated virtual machine on
the same computer has its own loopback address. When Octoboard releases the port, another program
in the same network namespace could take it and receive the token from a connector that retries
automatically. If untrusted programs can run there, pause those connectors before stopping the
service. Revoke a token if it may have been exposed.

After initialization, `tools/list` gives the available tools and their input schemas. A successful
`tools/call` returns JSON in a text content block (see "Parameters, results and errors" below). Check
the result before repeating a write. An accepted write can finish after a disconnection, revocation or shutdown
of MCP access.

## Managing internet access

Internet access starts off. The administrator supplies the relay and its trust settings.
**Internet access** opens one outbound tunnel alongside the local listener. The tunnel
requires TLS passthrough. Every request and response crosses the relay encrypted between
the app and this computer. The relay sees connection details but cannot read the token,
requests or results. If the app cannot establish TLS with this computer, the connection
closes. Octoboard never falls back to another service.

1. If setup is required, ask your administrator to install a profile on this computer, then
   choose **Reload profiles**. This action is available only while internet access is off.
2. Turn on **Allow MCP access**, then **Internet access**. After the warnings described
   in "Access tokens" above, the dialog explains that tokens already approved for this
   profile regain internet access. If none have permission, it says you can grant
   internet access to individual tokens after enabling the tunnel.
3. Choose **Allow** to proceed. To keep a token from regaining internet access, choose
   **Cancel** and turn off **Internet access** in its **Access tokens** row before
   trying again. The token keeps local access.
4. Wait for **Connected**. Copy the HTTPS address and grant access to the apps you trust
   under **Access tokens**. Enabling the tunnel issues no tokens and leaves loopback-only
   tokens unchanged.
5. Turn off **Internet access** to stop the managed tunnel. This clears approval and keeps
   all tokens and permissions. Local access stays on. Changing the local port leaves the
   tunnel alone.

### Internet request limits

All apps using the managed internet address share one allowance per daemon. It accepts up to
eight authenticated requests at once and 60 in any rolling minute, including discovery and
waits. Cancelling a wait frees its slot when the wait ends. The request still
counts toward the minute limit. Reconnecting or changing the internet service keeps the
same allowance. Requests to the loopback listener do not count, even through a separate forward.

At either limit the daemon returns HTTP 429 before running the requested tool. Wait for a
pending request to finish or an earlier request to leave the one-minute window before retrying.
The relay also limits bandwidth, daily traffic per device and monthly traffic across the service.
It can close the affected stream even while Settings shows **Connected**. An app may receive
a partial response or no HTTP response.
Check whether a change took effect before repeating an interrupted write.

### Changing the relay

The operator can move the service to another server while keeping the same public address,
device registration and trust settings. The move closes active connections and interrupts
pending calls. The computer reconnects automatically. Users keep their app configurations
and tokens. Settings offers no relay or hosting provider selector. Only the active server
accepts new connections. If a reply is lost, check the outcome before repeating a write.

The relay records how many bytes it accepts in each direction under an
opaque device label. It keeps counts for each device's most recent active day and the month,
using UTC. The first traffic in a new month replaces the previous month's counts. These
counts follow the service during a move. The transfer excludes tokens, requests and results.

Installing a different trust profile leaves a running tunnel on its approved profile.
On restart, Octoboard restores the tunnel only if the main switch is on and the installed
profile matches the saved approval. A changed profile stays off. Once the administrator
has verified the new profile (see "Provisioning a computer" above), turn off internet
access if needed, reload profiles and turn internet access on again. Permissions never
transfer automatically.

To grant access to a new profile, turn off each app's old permission before allowing
the new one. Update the address in the app. Revoke unused tokens to prevent access if
someone approves the old profile again.

Cancelling approval leaves the installed file in place. The dialog blocks confirmation if
the main switch turns off, internet access is already enabled, or the server origin or
fingerprint changes or becomes unavailable. If the daemon detects a different profile
when you confirm, it rejects the request. Ask the administrator to verify the installed
profile and reload it before trying again.

### Connection status and recovery

The panel checks status with the local daemon every two seconds while visible. These checks
do not contact the relay or signer. A connected tunnel means the computer has registered.
It does not guarantee that a new client can connect.

- If setup is missing or invalid, ask the administrator to check the profile and device key,
  then reload profiles. A failed setup does not disable local access.
- During connection or reconnection, wait for the address. The computer retries a lost
  connection automatically. Reconnecting never replays a call. Disconnecting ends an active
  wait.
- If the relay refused registration, ask the administrator to verify this device. If another
  connection took over, check which computer should be registered. Use **Retry** for the
  approved profile once the problem is resolved. Retry cannot restore a withdrawn approval.
- If the active profile is missing or invalid on disk, ask the administrator to restore it
  before restarting. The running tunnel can still use its approved settings.
- If TLS signing failed, established connections can continue. The address remains available
  to copy. You cannot grant new TLS permissions or copy a complete configuration
  for this route. Once the signer recovers, reconnect from the app. A successful signing attempt
  clears the warning.

### Local management requests

Only the local control connection with launch authority can manage profiles and tokens.
The private `get_external_mcp` reply lists all app tokens in `tokens`. An optional `audience`
on a token identifies its TLS passthrough profile. `internet.tokens` repeats the subset
with this permission, including old profiles. Both entries have the same ID, name and use
history. When the daemon omits `internet`, the desktop omits the tunnel switch.
The daemon ignores stored approvals and grants for audiences beginning with `compat:`.
These grants appear in neither list and cannot authorize requests at either address.

Only issuance returns `secret` and, on daemons that supply it, `issued_token_id`.
An app secret begins with `obmcp_` followed by 32 random bytes in lowercase hexadecimal.

The desktop switch sends `enable_managed_external_mcp` with the `audience` from when
the confirmation dialog opened.
The daemon rereads the installed profile and requires an exact match with
`internet.audience`. A missing or mismatched profile or an already active tunnel fails
with `external_mcp_profile_changed`. The request cannot replace or retry a live tunnel.

- `refresh_external_mcp_profiles` rereads the installed profile. A running tunnel keeps
  its live `relay` and `audience`. A changed destination appears in `replacement` with
  its own `relay` and `audience`. A missing or invalid file sets `profile_unavailable`
  while the tunnel is running.
- Operators can use `enable_external_mcp_internet` with the installed profile's exact
  `audience` to approve a replacement or retry the same tunnel. This request also
  rereads the profile and returns `external_mcp_profile_changed` for a missing or
  mismatched profile. With a matching profile and the main switch off, both approval
  requests fail with `external_mcp_disabled`.
- `retry_external_mcp_internet` takes the current `audience` and wakes only the matching
  approved tunnel. It leaves the saved approval unchanged. Retrying the old profile after
  switching profiles or turning access off fails with `external_mcp_profile_changed`.
- `issue_external_mcp_token` takes `name` and creates a loopback-only app token.
  `issue_external_mcp_internet_token` takes `name` and `audience` and issues a single
  app token with both permissions. The audience must match the running tunnel or,
  if there is none, the loaded profile. A missing or mismatched target fails with
  `external_mcp_profile_changed`. Issuing a token leaves both switches unchanged.
- `set_external_mcp_token_internet` takes `token_id`, `audience` and `enabled`. Setting
  `true` requires a loopback-only token and the active, approved TLS passthrough profile.
  Setting `false` requires the token's exact existing TLS audience, even if the profile
  is offline or removed. A stale ID, mismatched audience or incompatible current
  permission returns `external_mcp_profile_changed`. Success preserves
  the secret and returns no copy of it.
- Use `rename_external_mcp_token` or `revoke_external_mcp_token` by ID even for an old
  profile. `disable_external_mcp_internet` stops the tunnel and clears its approval.

If a profile read is already in progress or the read times out after three seconds, the
refresh or approval request fails with `external_mcp_profile_changed`. The failed request
leaves the cached profile unchanged. Wait for the read to finish, then reload profiles.

A missing profile gives `setup_required`. A damaged profile or an inaccessible or mismatched
key gives `invalid_configuration`. A configured tunnel starts `disabled`. During `connecting`,
`reconnecting`, `replaced` or `refused` there is no address.
Only `online` supplies `address` and `signing_failed`. The latter reports failure of the latest
signing attempt separately from tunnel registration.

## Secure internet access

Use `internet.address`, of the form `https://<enrolled-hostname>/mcp`. The app and daemon establish
TLS with each other. The relay sees the hostname, timing and traffic volume. A separate signer holds
the wildcard certificate's private key. Each new TLS connection needs the signer. Revoking the
computer's secure registration disconnects its secure tunnel.

The secure route accepts up to eight simultaneous streams per computer. Use HTTP/1.1 over TLS
1.3 with X25519, AES-128-GCM and ECDSA P-256. Send the enrolled hostname as SNI. The request
target must be exactly `/mcp`. Send a single matching `Host` and either omit `Origin` or send
the matching HTTPS origin. Both allow an explicit port 443. The daemon allows 15 seconds for
request headers and 30 seconds to upload the body. A body timeout returns HTTP 408 and closes
the connection. This deadline does not limit a tool's own wait.

## Parameters, results and errors

Tools name an object the same way in parameters and results: `workspace`, `project`, `session`, `owner` (the session
another one reports to), `conversation` (the agent's own ID of a conversation), `task` (a scheduled task), `extension`,
`marketplace` and `memory`. Each parameter in `tools/list` says what it is and what leaving it out means.

- **A read** returns what it read.
- **A change** returns `status` `done` with the object it made or changed, described as the matching read describes it.
  `add_project` returns `projects`, a list. A removal returns the removed object's ID, for example
  `{"status":"done","project":"P"}`. `set_session_model` adds its `outcome`: `unchanged`, `recorded` for the next
  resume, or `restarted`.
- **A call that needs confirming** returns `status` `confirmation_required` and has done nothing (see "Calls that ask
  for confirmation first" in `docs/product/external-mcp-pending-actions.md`).
- **A failure** sets `isError`. Its text is `{"error":{"code":"…","message":"…","params":{…}}}`, where `code` and
  `params` are left out when the failure has none. An unknown tool, an unknown parameter and a missing required one are
  refused this way, with the message naming it.

Credentials in URLs are masked in Git remotes, package and marketplace sources, command lines of processes and
background tasks in confirmations, the text of device dialogs, and errors. The call a permission prompt asks about is
given as the agent wrote it, since the user has to see what they approve.

## Session tools

1. Call `list_pending_actions` first, and again whenever work seems held up. It lists everything that waits for the
   user, and `answer_pending_action` answers it (see `docs/product/external-mcp-pending-actions.md`).
2. Find a workspace with `list_workspaces`, including one with no projects. Use `list_projects`
   for all projects or filter by `workspace`. Use `list_agents` to find agents and accounts.
3. Call `open_session` with `{"workspace":"W","prompt":"Review the release plan"}` to start a hub
   session. Add `"project":"P"` for a project session. To bind it to another session, specify
   `owner`. The tool waits for launch and returns the session, whose ID is `session.session`, or reports
   the launch failure.
4. Call `send_message` with `{"session":"S","text":"Check the release notes"}`. The session receives
   a user message. The connector has no session identity, parent or reporting relationship.
5. Find sessions across workspaces with `list_sessions` and `list_archived_sessions`. Supply a
   session ID to `get_session` or `read_session_history`. There is no caller-relative `yours`
   filter or ownership flag. The record includes the status the user sees, and those of `get_session` and
   `list_sessions` the session's `pending_actions`. Use `list_pages` to read the session's reports, oldest first.
6. To wait for progress, repeat `get_session` with `{"session":"S","since":"R","timeout_seconds":20}`,
   substituting the previous `revision` for `R`. See "Session records" in
   `docs/product/what-every-session-reads.md`.

An app can answer a hub session's request to migrate a project's directory but cannot start a migration, and
`update_project` takes no directory (see "Requesting a migration from a hub session" in
`docs/product/migrating-projects.md`).

## Settings and other user actions

`get_workspace` includes `hub_session_prompt`. The workspace's `accounts` maps each agent to an
account ID or `null` for the default. A project's `accounts` uses `{"kind":"inherit"}`,
`{"kind":"default"}` or `{"kind":"account","id":"…"}` per agent. These values can be used in updates.
Omitting `account` on `open_session` allows inheritance, while `switch_session_account` requires it. On
`open_session`, `switch_session_account` and `handoff_session`, `null` or `"default"` selects the
default account. For `list_agent_models`, omit `account` or pass `"default"` to use it.

Use `versions` from `get_workspace` or `get_project`, or `settings.versions` from `get_settings`,
to supply `base_versions` when updating fields. A stale field can produce `write_conflict`.
See "The version check" in `docs/product/concurrent-edits.md`.

Tools also cover session controls, workspace and project creation and removal, scheduled tasks,
memory, extensions and connectors. `list_project_changes`, `list_project_branches` and `read_project_diff`
require an explicit `project` ID. Only the operations listed by the service are available. Access
administration is unavailable. Actions that require a session identity, such as reporting to a
parent or asking the user a question, belong to Octoboard's internal session tools.
