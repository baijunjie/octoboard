# Deploying and monitoring Octoboard services

Use this guide to find the running services, deploy a change from `main`, or investigate a missing
[Healthchecks.io heartbeat](#healthchecksio). It covers the hosted services used by the desktop and mobile apps.
[Desktop releases](../apps/desktop/scripts/README.md#releasing-by-tag) have a separate workflow.

## Where each service runs

| Component | Deployment | Entry point or unit | Where to check a change |
| --- | --- | --- | --- |
| Direct rendezvous | Cloudflare Workers | `wss://direct.octoboard.dev/v1` | Workers & Pages → `octoboard-direct` → Deployments |
| Push | Cloudflare Workers | `https://push.octoboard.dev` | Workers & Pages → `octoboard-push` → Deployments |
| MCP TCP ingress | Coolify on the VPS | TCP 443 through Traefik to port 9443 inside Docker | Coolify → Octoboard → production → ingress application → Deployment Logs |
| MCP WebSocket relay | Coolify on the VPS | WSS on TCP 8443 | Same environment → relay application → Deployment Logs |
| MCP signer and verification bridge | VPS host, outside the application containers | `octoboard-mcp-signer.service` and `octoboard-mcp-bridge.service` | Host systemd journal |
| Health checks for all four endpoints | VPS host | `octoboard-health@<name>.timer` | Host systemd journal and Healthchecks.io → Octoboard |

This table describes the hosted layout. Verify the active origin, revision and state owner before changing a
deployment. Keep host addresses, dashboard identifiers, credentials and notification recipients in private
operator configuration. Update this guide when the placement, triggers or checks change.

## Deploy or update a service

### Direct and Push on Workers

1. Use the existing Worker and SQLite Durable Object namespace for each service. Verify the domain, current
   deployment, namespace, runtime controls and secret **names** before connecting a build. Keep the existing
   rate key, block lists, registration controls, device token encryption key and APNs credentials in place.
2. Follow the [Workers Builds checklist](worker-builds.md#connect-one-worker) for each Worker. The production
   branch is `main`. Set each root and its watch paths from the package instructions for
   [Push](../apps/push-worker/README.md#production-with-workers-builds) and
   [Direct](../apps/direct-worker/README.md#production-with-workers-builds). Each watches its service directory
   and the shared transfer code. Confirm a build actually ran for shared changes outside those paths.
3. Compare the build commit with the active deployment and check the bindings and controls again.
   From the corresponding package directory, use `pnpm operator check on` for an enabled Direct service or
   `node deployment/check.mjs on` for Push with registration already open. The Push operator probe creates
   and revokes a temporary grant. Keep registration closed if disabled. For other modes use the package's
   matching probe. Exercise real pairing or delivery separately with controlled devices.

### MCP on the VPS

1. Provision the [signer and registry](mcp-signer.md#private-configuration) under a restricted account.
   Keep the wildcard key, channel key and device registry outside application mounts and build credentials.
   Run the signer and a single [verification bridge](mcp-relay.md#controlled-setup) against the same live
   registry. A host administrator can access both when they share a VPS. Manage these units independently
   of the Coolify workflow.
2. Configure two Git-backed Compose applications using branch `main` and base directory
   `/packages/worker-runtime/coolify`. Use [relay.yaml](../packages/worker-runtime/coolify/relay.yaml)
   and [ingress.yaml](../packages/worker-runtime/coolify/ingress.yaml) separately. Set up dedicated
   read-only credential mounts and persistent relay state following the [resource checklist](worker-builds.md#set-up-one-resource).
   Keep one writer. Confirm credentials, state and routing with admissions closed before enabling traffic.
3. Set the same `RELAY_ZONE` and `RELAY_ORIGIN` on both resources. Publish the relay's container port 8443
   on `RELAY_PORT`. The public port must match the WSS origin used by ingress, bridge and device profiles.
   Route wildcard device names directly to the VPS with DNS-only records. Traefik passes the original TLS
   stream to ingress. Each enrolled computer terminates TLS. Route the signer's own hostname separately.
4. Use manual deployments in Coolify so the [GitHub workflow](../.github/workflows/coolify.yml) controls
   automatic deployments. Configure `COOLIFY_ORIGIN` and the main-only environments `coolify-relay` and
   `coolify-ingress`, each with its own `COOLIFY_UUID` and deploy-only `COOLIFY_TOKEN`. Set
   `COOLIFY_TARGETS=relay,ingress` after verifying each resource. Revoking a deploy token stops new triggers
   for its resource. Running containers keep their separate runtime credentials.
5. On a push to `main`, inspect **Actions → Coolify → changes**. The workflow builds and triggers only
   [affected enabled targets](worker-builds.md#deployment-selection-and-recovery). A docs-only push should
   skip deployment. Check the actual serving commit and health in Coolify after the queued deployment.
   Changes to host units, certificates or the monitoring script need separate operator action.
6. Verify a fresh connection from outside the VPS with an enrolled test device. Check certificate trust,
   MCP discovery, a read and revocation using the [client checks](mcp-relay.md#client-verification).
   For host maintenance, check both authority units and follow the [certificate renewal procedure](mcp-signer.md#renewal-and-recovery).
   Monitor expiry separately for the relay, wildcard and signing channel. Heartbeats do not renew certificates.

## Healthchecks.io

Go to **Healthchecks.io → Octoboard → Checks**. In **Integrations**, check that the verified email integration
is ready to deliver, covers all four checks and has both down and recovery notifications enabled.

Each systemd timer starts a separate one-shot service about once a minute. It sends an empty HTTPS GET to its
own private ping URL only after a successful probe. A failed probe or a failed delivery leaves the heartbeat
missing. With **Period 1 minute** and **Grace Time 4 minutes**, a check goes down about five minutes after
its last success. A new check needs its first signal. See [check states](https://healthchecks.io/docs/)
and the [ping API](https://healthchecks.io/docs/http_api/).

| Check | Timer instance | Expected result |
| --- | --- | --- |
| Direct | `direct` | Plain HTTPS GET to `/v1` without a WebSocket upgrade returns HTTP 400 and JSON `{"v":1,"error":"invalid"}`. |
| Push | `push` | HTTPS GET to the POST-only `/v1/pair` returns HTTP 405 and JSON `{"error":"method_not_allowed"}`. |
| MCP Ingress 443 | `ingress` | Ingress and Traefik are healthy, the passthrough labels and wildcard DNS match, the signer runs, the wildcard certificate is unexpired and the signing channel completes verified TLS on 443. |
| MCP Relay 8443 | `relay` | Relay is healthy, an ordinary HTTPS GET to `/` returns HTTP 400 with `Cache-Control: no-store`, and the active verification bridge has an established connection to port 8443. |

The expected refusals exercise each handler without opening a session, creating a pairing or sending a push.
The two Worker probes together cost about 2,880 HTTP requests per day at this interval. They check TLS,
routing and the response contract. Direct in drain can still pass. Push in drain rejects pairing and fails this
check. Neither probe confirms storage availability, peer connectivity or APNs delivery. A local MCP check can
pass while an inbound firewall blocks clients. Use the service-specific checks above for end-to-end verification.

The ingress probe closes the signing channel after verifying TLS. It supplies no device proof and exercises
no signing operation. The [signer counters](mcp-signer.md#private-configuration) count this incomplete exchange
as `failed`, normally about once per minute. Compare the timer timestamps with changes in that counter.
Investigate additional failures and capacity refusals separately.

### Find a failure

Open **Coolify → Servers → localhost → Terminal** or SSH to the monitoring host. Run these commands on
the host as an authorized administrator. The application terminal and Coolify Scheduled Tasks do not manage
the timers. Compose health checks only test local sockets.

```sh
systemctl list-timers --all 'octoboard-health*'
systemctl cat octoboard-health@direct.timer octoboard-health@direct.service
journalctl -u 'octoboard-health@*' --since '15 minutes ago' --no-pager
/usr/local/sbin/octoboard-health direct --probe
```

Replace `direct` with the affected instance. `--probe` performs the checks without sending a heartbeat.
The timer runs `--send`. A successful run logs `ok --send`. A one-shot service can be inactive between checks.

- **All four stop together.** Check VPS power, outbound connectivity, DNS, the timers and the Healthchecks.io
  delivery path first. Direct and Push can keep serving on Cloudflare during a VPS outage.
- **One check stops.** Look for `Failed at` in its journal. Compare the named stage with the table. If a probe
  passes but delivery fails, check outbound HTTPS and the matching private ping configuration. Never paste
  ping URLs, IDs or secret files into logs, issues or chat.
- **Recent pings but no expected mail.** Check the incident history, the assigned integration and its delivery
  status. A brief interruption within the grace period can recover without a down notification.

### Restore monitoring on another host

The monitor is installed separately on the VPS. A repository checkout or a Coolify redeploy alone cannot
restore it. Preserve the following files in a protected operator backup before replacing the host.

| Host path | Contents |
| --- | --- |
| `/usr/local/sbin/octoboard-health` | Root-owned executable probe script, mode 0700 |
| `/etc/systemd/system/octoboard-health@.service` and `octoboard-health@.timer` in the same directory | Service and timer templates |
| `/etc/octoboard-health/checks` | Private `ingress` and `relay` ping IDs |
| `/etc/octoboard-health/workers` | Private `direct` and `push` ping IDs |

1. Restore the script and units from the trusted host or backup. Check Python 3.12, systemd, Docker CLI,
   OpenSSL, `ss` and the system CA store. Review the configured container names, IP, DNS, TLS names,
   certificate paths, service names, router labels, origins and ports against the new deployment.
2. Keep `/etc/octoboard-health` root-only (0700) and both files root-owned (0600). Each file has two lines,
   one instance name and its private UUID per line, separated by whitespace. If replacing checks, create
   separate checks with the settings above, assign the verified integration and store the IDs privately.
3. Run `systemctl daemon-reload`, then run `--probe` for all four instances. Resolve failures before switching.
   Stop and disable the old timers at cutover. Two senders sharing one check can conceal a failed replacement.
4. On the new host run the following commands. Confirm that each timer is enabled, at least two successive
   runs succeed in the journal and each Last Ping advances on the dashboard.

```sh
systemctl enable --now octoboard-health@direct.timer octoboard-health@push.timer \
  octoboard-health@ingress.timer octoboard-health@relay.timer
systemctl list-timers --all 'octoboard-health*'
```

## Moving or rolling back a service

Preserve current storage, restrictions and secrets during a code rollback. Verify the active revision,
runtime controls and service probe before resuming automation.

- **Cloudflare Workers.** Pause automatic builds, cancel pending builds and follow the
  [Workers rollback procedure](worker-builds.md#runtime-controls-and-rollback). Check that the rollback
  preserved all current restrictions before restoring traffic.
- **Coolify.** Remove the affected target from `COOLIFY_TARGETS`, cancel pending GitHub Actions runs for it
  and inspect the Coolify deployment queue. Follow the
  [Coolify recovery procedure](worker-builds.md#deployment-selection-and-recovery) to deploy a compatible
  revision against the current state. Restore the target only after verifying the deployed revision.

For a move between Workers and VPS, use the service's state handoff for [Direct](worker-builds.md#direct-handoff),
[Push](worker-builds.md#push-handoff) or [MCP relay](worker-builds.md#mcp-relay-handoff). Keep the public
origins stable, fence the previous writer and preserve revocations. After activation, reverse a move with a new
handoff from the current writer. Routing traffic back to stale storage can restore revoked access.

The WSS relay can move to Workers while the TCP ingress stays on the VPS. Adapt host-specific checks to the
new placement before cutover. Preserve the latest authoritative [signer registry](mcp-signer.md#private-configuration)
and its keys independently. A fresh registry cannot recover enrolled identities or their revocations.
