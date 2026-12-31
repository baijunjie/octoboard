# Operating the MCP reverse tunnel

See [Deployment and monitoring](deployment.md) for the VPS layout, Coolify triggers and host health checks.

This service connects a TLS client to an enrolled computer without opening a listener on its LAN. It supports
controlled tests of the daemon with a standard MCP client. The daemon's existing loopback listener stays separate. Do not publish an internet
endpoint on the strength of a local transport test.

Turning on the managed tunnel leaves existing loopback-only tokens unchanged. Allow internet
access separately for each app that should use the TLS passthrough address. An independent forward such as an SSH reverse tunnel can
still carry requests to the loopback listener, even with managed internet access off. The daemon
cannot infer the original client's location from that listener. Revoke any exposed grant immediately
and stop unwanted forwards separately.

## Client verification

| Client and authentication | What the local checks established |
| --- | --- |
| rmcp 3.5.1, Streamable HTTP, bearer header | Initialized, listed 77 tools in the fixture and called `list_workspaces` through TLS passthrough with a local test CA and an approved app token. |
| HTTP/1.1 probe with the appropriate bearer header | Exercised two device identities, connection reuse, a controlled write, a revision wait, cancellation and revocation during relay moves. |
| Desktop settings in Chromium and WebKit | Exercised consent, configuration copying, service failure and recovery against isolated local daemons. |
| Remote third-party agents and clients that require OAuth | No public client verified. The managed endpoints expect the bearer header on each request. Do not assume OAuth or support for a particular configuration format. |

Use a separate test domain and the platform trust store for external verification. Check the exact
client version, transport, authentication, TLS profile and any proxy in front of it. Repeat discovery,
a read, a reversible write, a wait, cancellation and revocation from outside the LAN. Treat unsupported
client and network combinations as unavailable. Never relax certificate checks for a public test.

## Secure placement and trust

| Process | Configuration and access |
| --- | --- |
| TCP ingress | Owns the public TCP socket. Reads the first TLS handshake for the enrolled hostname and forwards the original bytes over WSS. Holds only the ingress credential. |
| Relay | Runs the same Worker bundle on workerd or Workers. Holds the two service credentials. Routes opaque records between a per-client socket and a shared outbound device socket. |
| Verification bridge | Runs inside the private authority boundary. Initiates one outbound WSS connection and watches the local registry. Rechecks authorization before admitting each stream. |
| Computer | Initiates one authenticated tunnel. Owns its device identity and terminates client TLS locally. Configure its signer independently. |
| [Signer](mcp-signer.md) | Authorizes each fresh external handshake using the private registry and wildcard key. It receives no application records. |

Use separate hostnames for the public TCP socket, the relay WSS listener and the signer's authenticated channel.
An external hostname has exactly one opaque 32-character label under the configured secure zone. Point these names
at the TCP ingress without any intermediary that terminates HTTPS. The relay listener needs an ordinary server
certificate for its own name. Its certificate never authenticates the public device names.

Keep the registry, enrollment approvals, wildcard keys, certificate issuance and DNS administration inaccessible
to the relay and its deployment account. The two WSS service credentials protect admission at an honest relay.
A compromised relay can block, delay or redirect traffic and observe names, sizes and timing. Final TLS hostname
and signer checks still run on the computer and client. Protect the bridge as an authority component with access
to the local registry. Give it no wildcard key or provisioning credentials.

## Controlled setup

1. Provision the [authority](mcp-signer.md#private-configuration) and enroll controlled computers. Use a local
   filesystem with change notifications. Keep all registry users on the same live copy and stop them before moving it.
2. Set `RELAY_ORIGIN` to a canonical `wss://` origin with a DNS name and no trailing slash. Set `RELAY_ZONE` to
   the authority zone. Use the same two public values throughout the deployment. Build the
   [portable service](worker-builds.md#portable-service-packages) with `relay`. The Worker package covers the
   relay only. Keep a separate TCP ingress for TLS passthrough in either placement.
3. Generate two independent 32-byte random values encoded as lowercase hexadecimal. Supply `INGRESS_KEY` and
   `AUTHORITY_KEY` through the relay's protected runtime environment. Enable `RELAY_MODE=on` only in the
   isolated test environment. Missing configuration or matching keys prevent admission.
4. Put the authority credential in `DIRECTORY/authority.key` and the relay's PEM trust anchors in
   `DIRECTORY/relay-ca.pem`. Restrict access to the bridge account. Start
   `octoboard-mcp-authority bridge DIRECTORY ZONE WSS_ORIGIN`. Use the same registry path as the signer.
   The bridge does not load the signing keys. Start only one bridge per relay.
5. Give the ingress its credential via `INGRESS_KEY_FILE` and, for private CAs, the trust bundle via
   `RELAY_CA_FILE`. Provide `RELAY_ORIGIN`, `RELAY_ZONE`, `INGRESS_ADDRESS` and `INGRESS_PORT`. Run
   `pnpm --filter @octoboard/mcp-relay ingress` with a frozen workspace installation. Bind to `127.0.0.1`
   on an unused high port in local tests. The ingress accepts no client-selected upstream address.
6. Install the daemon profile below. Give the client the test CA and use its intended device hostname as SNI
   even when connecting over loopback. The [device tunnel](../packages/mcp-device/README.md) carries the encrypted
   HTTP connection all the way to the shared MCP handler.

## Daemon profile

Use a disposable home for each test daemon. Start the daemon and run the following commands as its
user. The commands check the running daemon's local launch authority. The administrator must authenticate
the computer and the operator independently. Exchange the public key, challenge, proof and returned profile
through that trusted channel. Never hand the relay enrollment privileges or a copy of the device key.

1. Run `octoboardd mcp device prepare` on the computer. Save the public JSON array. The command creates a
   device identity only in an empty private directory. Further runs return the same public key. Stop and
   investigate if the existing identity cannot be read.
2. On the authority, verify the public key and the right to enroll. Run
   `octoboard-mcp-authority enroll DIRECTORY ZONE 'PUBLIC_KEY_JSON'` with the exact array as one argument.
   It prints a one-time JSON nonce on one line and waits for one proof. Keep this process running.
3. On the computer, pass the nonce on standard input to `octoboardd mcp device prove ZONE` and end the input.
   Send the resulting JSON array back to the authority's standard input on one line. Complete this exchange
   within 30 seconds. An invalid or expired proof requires a new approval. If the result is lost, reconcile
   the registry before retrying. A successful enrollment prints the public binding.
4. Assemble the secure profile below. Run `octoboardd mcp device install secure < profile.json` on the
   computer. Check the printed device label against the approved hostname. The command validates the
   device identity and atomically installs the profile. It does not start a tunnel. Give the user the
   profile fingerprint printed on standard error over the same trusted channel.

Under `~/.octoboard/mcp` keep an owner-only directory with two
owner-only regular files. On Unix use 0700 for the directory and 0600 for each file. On Windows restrict access
with the account's private ACL. On macOS use a private directory and files without extended ACLs.
The daemon refuses extended entries, including inherited ones. Keep the enrolled 32-byte binary seed in `device.key` on that computer. Supply
`secure.json` from trusted local configuration with these JSON fields.

| Field | Value |
| --- | --- |
| `binding` | The approved public binding returned by the private enrollment authority for this key |
| `relay`, `relay_ca` | Canonical WSS origin and its PEM trust bundle |
| `signer`, `signer_name`, `signer_ca` | Independent IP address with port, TLS server name and PEM trust bundle for the signing channel |

The daemon reads the profile at startup and never recreates a missing key. At installation, verify
the configured relay origin and the fingerprint printed by the installer through the trusted channel.
For an existing installation, compare the loaded profile's `internet.relay` and `internet.audience`
on the private control connection described below while internet access is off. Stop if either differs.

On the local desktop, open Settings → Access → MCP. With internet access off, reload the profile if
needed and check the relay origin shown in the settings row. The confirmation explains which tokens
regain access and what their holders can do. It does not identify a client from a token name.
Approval still applies only to the profile loaded when the confirmation opened.

There is one internet access switch. Administrators choose the placement. For an ordinary move keep the
public origin, service names, device binding, signer endpoint and trust bundles stable. Move service state
and redirect the existing name at the operator boundary. Devices reconnect without a user action. Do not
distribute new profiles or issue new tokens for this move. If the trust configuration itself must change,
plan a new approval and review access for each app. Installing a new file leaves the live tunnel on its approved profile.
On restart a changed profile stays off. Cancelling approval leaves the installed file in place.

For the equivalent [local control requests](../apps/daemon/PROTOCOL.md#connecting-and-calling-tools),
send `refresh_external_mcp_profiles` after installation. On the private
[launch connection](../apps/daemon/PROTOCOL.md#connecting-and-calling-tools), read `get_external_mcp`.
Enable the main switch and approve the exact `internet.audience` with `enable_managed_external_mcp`. The daemon refuses a competing approval or changed destination.
Under **Access tokens**, turn on **Internet access** for an existing app or
select **Allow internet access** when issuing its token. The local and secure addresses accept the
same token. Update the app's server address. The secret is available only at issuance.

Use `set_external_mcp_token_internet` with the token ID, exact audience and `enabled` to change
a single app's permission. To issue a new token for both addresses use `issue_external_mcp_internet_token`
with that audience and the application name. Withdrawing permission leaves local access intact.
Revoke an exposed token to invalidate both paths. Give each app its own token.
A changed binding, address or trust bundle requires new consent. Withdraw any previous TLS permission
before granting access at a different destination. A move behind the same configured identities preserves
the existing permissions.

For each device, use an unmodified client to initialize, list tools and call `list_workspaces`. Check
a mismatched host and a loopback-only credential on a reused connection. Revoke one internet grant and retry on
that connection. Verify another application still succeeds. Check that disabling just the tunnel preserves
local access and that switching the entire service off and on leaves the tunnel disabled.

To stop the tunnel without losing loopback access, use `disable_external_mcp_internet`.
If no valid TLS profile is installed, leave internet access off. App tokens granted access
through a previous TLS profile still work locally until revoked.

Tokens issued exclusively for the removed HTTPS relay are rejected at both addresses. If a
computer used that service, shut down the old deployment and its active connections before
upgrading. Enroll the computer for TLS passthrough separately. Do not send app credentials
to an old URL.

## Moving the service

Follow the [MCP relay handoff](worker-builds.md#mcp-relay-handoff). The administrator redirects one existing origin. Leave the secure TCP ingress in front of either WSS deployment. Never run the previous placement as an automatic fallback.

The relay stores UTC usage counters under opaque device labels. It counts accepted DATA bytes separately toward the computer and toward the client. These are the inner TLS bytes. Per-device counters cover the last active day and the current accounting month. On the first charge of a new month, the service checks and replaces the previous month's counters. They exclude the outer WebSocket and network overhead. On a missing or inconsistent usage record, stop the move and investigate the authoritative store. Never clear it to pass a check.

Check the [relay budgets and measurements](mcp-costs.md) before enabling a placement. Keep
the daily and monthly limits identical on both sites during a move.

## Operation and recovery

A replacement takes over only after proving possession of the registered key. Closing the old socket cannot
retire its successor. A refused or superseded device waits for a local wake or deliberate restart. Other losses
trigger randomized reconnect delays capped at one minute. An offline client connection fails. No previous stream
or queued message is restored. Check the outcome of an interrupted operation before retrying it.

Revoke the device at the registry. The bridge observes changes and removes affected tunnels. New connections also require
a fresh registry check, independent of filesystem notifications. Verify both that a held connection closes and
that a new one fails. Stopping the bridge disconnects its dependent tunnels when the relay observes the close.
For immediate shutdown, stop the TCP ingress and close active sockets. Disable relay admission and stop the
bridge before rotating credentials. Update the corresponding peer and relay together, start the bridge and
ingress again and verify two distinct device routes. Preserve the registry and its revocations throughout.

Check independent port forwarding with a disposable daemon and test grant. Call `list_workspaces`
directly and through a TCP forward bound to a second loopback port. Both should succeed. Revoke
the grant once. Both paths should now return HTTP 401. A disallowed Host fails the header check
with HTTP 403 regardless of the grant.

For a rehearsal run the relay package tests and the two Rust suites described in the module READMEs. Repeat
with the real packaged workerd, disposable credentials and test CA on loopback. Interleave independent TLS
streams for two computers. Stall one reader and replace its computer. Stop and restart workerd, try a connection
while it is offline and verify only new connections succeed after recovery. Revoke one computer while both are
busy. Check logs and the relay's storage for injected markers without recording any production traffic.
