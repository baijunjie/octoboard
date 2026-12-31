# Workers Builds rollout

See [Deployment and monitoring](deployment.md) for the hosted layout, release checks and Healthchecks.io alerts.

Connect and verify [Push](../apps/push-worker/README.md#production-with-workers-builds) first. Only then start [Direct](../apps/direct-worker/README.md#production-with-workers-builds). Use the settings and probes in each package's README.

## Connect one Worker

1. Protect `main` and confirm it contains the reviewed code and configuration. Freeze pushes during setup. Confirm the latest uploaded version is the one serving traffic. Stop if they differ or you cannot verify both. Follow the package's preflight and record the active version and runtime restrictions privately.
2. In Workers & Pages select the intended Worker → Settings → Builds → Connect → GitHub. Restrict GitHub access to this repository. Use a separate [build token](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/#api-token) per Worker. Limit it to the intended account, Workers Scripts edit and required read access. Review the broad defaults and remove unrelated KV, R2 and route permissions. Keep credentials and runtime controls out of Git and build variables.
3. Check **both** Worker name and root directory against the package before saving. Name validation alone cannot prevent a wrong root from running the other package's commands. Set the package build command and its documented include paths. Clear excludes. Use these [shared settings](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/).

   | Setting | Value |
   | --- | --- |
   | Production branch | `main`, automatic builds enabled |
   | Preview Builds | Off for all non-production branches |
   | [Build variables](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/) | `NODE_VERSION=24.22.1`, `SKIP_DEPENDENCY_INSTALL=1` |
   | Deploy command | `npx --yes wrangler@4.137.0 deploy --config wrangler.jsonc` |

4. [Existing Workers](https://developers.cloudflare.com/workers/ci-cd/builds/#connect-an-existing-worker) normally build on the next push. New imports can deploy immediately. Defer any offered build until controls and paths are set. Check history. During the freeze allow only one small reviewed commit **inside this Worker's directory** to trigger the first build. Lift the freeze fully only after step 5 passes. Never use an empty push. [Path filters](https://developers.cloudflare.com/workers/ci-cd/builds/build-watch-paths/) cover nested files and README edits. Empty pushes, 3,000+ files or 20+ commits bypass filtering. Shared lock or contract changes alone do not trigger builds.
5. Require passing tests before deployment. Match the build SHA and version to the active deployment. Check bindings, namespace, domain, controls and secret names, then run the package probe. Wrangler's overwrite warning can misleadingly show preserved dashboard variables as removed. The diff can expose identifiers. Keep build logs private and investigate any unexpected change.

## Runtime controls and rollback

Both configs use [`keep_vars`](https://developers.cloudflare.com/workers/wrangler/configuration/#source-of-truth) and omit routes with `workers_dev: false` so domains stay dashboard-managed. [Deploy preserves secrets](https://developers.cloudflare.com/workers/wrangler/commands/workers/#deploy). Omitted variables inherit from the [most recently uploaded version](https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/), which may differ from the serving version. In Settings → Variables and Secrets **deploy every edit immediately**. Check both the latest upload and active version before resuming builds.

1. Freeze pushes, cancel running and queued builds, then deploy `off` or `drain` in the dashboard. Recheck the mode once all builds have stopped. Check schema, migration, binding and secret compatibility. Never rewind SQLite.
2. Normally revert the code on `main` and let Workers Builds deploy the reviewed revert. Keep the service restricted through verification.
3. Only if Builds cannot run, pause automatic builds and block traffic before using Deployments → Rollback. Reapply and deploy current switches and restrictions immediately. After every variable change verify that the serving version still contains the recovered code. Keep traffic blocked until the code, mode and probe all check out. Fix or revert `main` before resuming Builds. The next matching push publishes `main` again.

## Deploy changes from main with Coolify

[Coolify](../.github/workflows/coolify.yml) is opt-in. It compares the two commits at the ends of a push to `main` using Git, including deletions and both sides of renames. It runs one build and sends one authenticated deploy request per affected, enabled resource. The private signer, enrollment registry and verification bridge are outside this workflow. Cloudflare Workers Builds remain independent.

### Set up one resource

1. Create a separate [Git-based Docker Compose application](https://coolify.io/docs/applications/builds/docker-compose) per target on the intended server. Use the repository's `main` branch and BuildKit. Set **Base Directory** to `/packages/worker-runtime/coolify` and **Docker Compose Location** to the file in the table. Its build context reaches the repository root. Leave the Coolify domain fields empty.
2. Select **Manual deployments only** under **Advanced → Deployment → Auto deploy**. Disable previews and remove duplicate push hooks. The authenticated [deploy API](https://coolify.io/docs/core/automation/deploy-webhooks) remains available. Give the server read access to the repository. Keep application credentials out of build arguments.
3. Configure the selected resource, then perform the first isolated deployment from Coolify with admissions disabled. Confirm the expected Git revision, network, mounted files, permissions and resource limits. Drain the former writer before replacing it. Keep the same state volume and use a single replica with no rolling overlap.
4. Create a GitHub environment named `coolify-<target>` restricted to `main`. Give each environment its own `COOLIFY_UUID` variable containing just that application's UUID and a `COOLIFY_TOKEN` secret with deploy-only permissions. Set `COOLIFY_ORIGIN` to the trusted HTTPS dashboard origin without a path or trailing slash. It can be a repository variable if shared. Enable the API and confirm it is reachable from the runner. Do not grant the workflow SSH, DNS, signing or general Coolify write access.
5. Set the repository variable `COOLIFY_TARGETS` last. For a VPS-only MCP trial use `relay,ingress`. For a Workers relay behind a VPS ingress use `ingress` alone. Add `direct` or `push` only when the corresponding Coolify resource is ready for independent updates. An absent or empty list disables the workflow. A misspelled target fails selection.

| Target | Compose location | Required configuration |
| --- | --- | --- |
| `ingress` | [/ingress.yaml](../packages/worker-runtime/coolify/ingress.yaml) | `RELAY_ZONE`, `RELAY_ORIGIN` and only `ingress.key` in the credential directory |
| `relay` | [/relay.yaml](../packages/worker-runtime/coolify/relay.yaml) | The same two public relay settings as build arguments, `RELAY_PORT` and [relay runtime credentials](mcp-relay.md#controlled-setup) |
| `direct` | [/direct.yaml](../packages/worker-runtime/coolify/direct.yaml) | `DIRECT_PORT` and [Direct settings](../apps/direct-worker/README.md) |
| `push` | [/push.yaml](../packages/worker-runtime/coolify/push.yaml) | `PUSH_PORT` and [Push settings](../apps/push-worker/README.md) |

**Credential directories.** Before loading a recipe, provision `/srv/octoboard/<target>/credentials` on the deployment server for that target. For example, the relay reads its own `key.pem` and `chain.pem` from `/srv/octoboard/relay/credentials`. Give UID 65532 read access to the files and search access to the directory. Each recipe mounts its directory read-only at `/run/credentials` and disables automatic directory creation. Keep the host path literal. Coolify rejects variable substitutions in the source of these long-form bind mounts. For an existing installation, provision the new location before switching revisions and verify the effective host path in Persistent Storage before deploying. Keep the previous location available for rollback.

**Ingress.** Verify the Traefik Docker provider, `coolify` network and `https` entry point on TCP 443 before using the supplied labels. The [TCP router](https://doc.traefik.io/traefik/v3.6/reference/routing-configuration/tcp/routing/router/) matches one 32-character hexadecimal label below the literal device zone and [passes through TLS](https://doc.traefik.io/traefik/v3.6/reference/routing-configuration/tcp/tls/) to port 9443 inside Docker. Verify that existing sites and other names keep their prior routes. Point the device wildcard DNS directly at that ingress. Keep the wildcard private key on the isolated signer. The ingress verifies WSS with Node's default trusted CAs and reads a separately mounted ingress key.

**Workers.** Keep each port free and publish it directly to preserve the socket peer used for admission limits. Check firewall rules for [published Docker ports](https://coolify.io/docs/core/infrastructure/servers/firewall). Each Worker needs its own `key.pem` and `chain.pem` in its credential directory. Leave `TRANSFER_SITE` and `TRANSFER_KEY` unset for a new single site. Empty strings are invalid. Provision both values together before a transfer. For example, `RELAY_PORT=8443` needs a matching `RELAY_ORIGIN=wss://relay.example.test:8443`, including the port, in both resources and the managed profiles. `RELAY_ZONE=devices.example.test` is a plain DNS suffix. Keep public names stable. Direct and Push need a source-preserving path from their configured public origins to their selected ports before a move. An arbitrary published port does not change the client's URL. A healthy container only confirms that its socket accepts connections.

### Deployment selection and recovery

- Service source, VPS bindings, Wrangler configuration and a service's Compose file select that service. MCP ingress changes select the ingress. The shared MCP wire protocol selects both MCP resources. Worker packaging, shared runtime and state transfer edits select all enabled Workers. The selector follows the relevant pnpm lockfile snapshots, including transitive build dependencies. Tests, documentation, UI-only changes and unrelated lockfile updates select no deployment.
- The runner builds each selected Compose service with disposable configuration. A failed build blocks its trigger. The deploy request targets a single UUID and succeeds only if Coolify acknowledges that resource. Coolify fetches its configured branch at deployment time. A newer push may advance `main` after the runner build. Check **Deployment Logs** for the actual commit and result, then verify the service from outside the host. A queued job does not prove readiness.
- Missing comparison history, such as a force push with an unreachable base, fails selection. Inspect the commits and deploy the affected resources manually after verifying them. A configuration or certificate change outside Git also needs an explicit redeploy. Re-run a failed request only after checking the queue to avoid duplicating an accepted deployment.
- Before a move or rollback remove the target from `COOLIFY_TARGETS`, cancel its pending runs and check the Coolify queue. Restore a compatible build against the current state. If ownership moved, use the [state transfer procedure](#state-transfer). Keep the other services in place.

## Portable service packages

The CLI packages one service per invocation. Use a frozen workspace install. Run from the repository root with
`direct`, `push`, [MCP `relay`](mcp-relay.md) or the disposable `fixture`. Choose `amd64` or `arm64` for the target Linux host. Without the last
argument it skips the binary download, so the directory can be checked with Wrangler alone.

```sh
pnpm --filter @octoboard/worker-runtime package-service fixture arm64
```

Use the printed directory as `PACKAGE`. Each invocation creates a new directory and leaves earlier builds untouched.
The Linux binary comes from the npm registry at the pinned workspace version. Its SHA-512 must match the lockfile
before extraction. The service's public Wrangler configuration supplies the compatibility date, variables, SQLite
classes and rate rules. The generated Wrangler package and Docker image both use the same `worker.mjs`. The container
loads its additional bindings by name from `deployment/vps.json` in the service source.

| Capability | Cloudflare | Linux Docker |
| --- | --- | --- |
| HTTPS and WSS | Managed edge | Direct TLS socket with the service's mounted key and chain |
| Source for rate limits | Edge-provided `CF-Connecting-IP` | Socket peer, with forwarding headers removed and the source replaced |
| Durable state, alarms, WebSocket hibernation | Managed Durable Objects | Named SQLite objects on a dedicated persistent volume |
| Coarse limits | Native per-location binding | One SQLite object per rule per deployment, with a fixed window starting at first use |
| Outbound HTTPS | Worker fetch | Public-network fetch from workerd. Check actual provider connectivity separately. |
| Secrets and mode | Runtime controls in the dashboard | Only the selected service's environment bindings at start |

Keep each deployment's certificate directory, secrets, state volume, process and resource budget separate. Missing
mode keeps the service off. Use the service's documented drain rules. An application drain still allows some writes.
Never run two writers against one volume. Keep the same service and class names and current state when replacing a
compatible image. A file copy between providers cannot transfer ownership of a live service.

### Local comparison

Use a temporary trusted test CA and a certificate valid for `127.0.0.1`. Point `TLS` at an absolute, private directory
with `key.pem` and `chain.pem` readable by container user 65532. Supply a disposable `PROBE_KEY` outside the build
directory and use a fresh state directory for `LOCAL_STATE`. In separate terminals, run a local Worker and a container
built for the Docker host's architecture. These commands publish only loopback ports. Use a fresh volume and container
name per independent instance.

```sh
wrangler deploy --dry-run --config "$PACKAGE/wrangler.jsonc"
wrangler dev --local --config "$PACKAGE/wrangler.jsonc" --ip 127.0.0.1 --port 8787 \
  --persist-to "$LOCAL_STATE" --local-protocol https --https-key-path "$TLS/key.pem" \
  --https-cert-path "$TLS/chain.pem" --var PROBE_MODE:on --var "PROBE_KEY:$PROBE_KEY"
```

```sh
docker build --network=none -t octoboard-probe:local "$PACKAGE"
docker run --rm --name octoboard-probe --read-only --cap-drop ALL --security-opt=no-new-privileges \
  --cpus 1 --memory 256m --mount "type=bind,src=$TLS,dst=/run/credentials,readonly" \
  -v octoboard-probe-state:/state -p 127.0.0.1:8443:8443 -e PROBE_MODE=on -e PROBE_KEY \
  octoboard-probe:local -s 'https=*:8443'
```

- Use a client that verifies the chain and supplies `Authorization: Bearer <PROBE_KEY>`. Compare `POST /write` and
  `GET /status`. Wait for the alarm count to advance. Reopen each service against its own state and check both counts.
- Open WSS on `/socket`, send a text message, then leave it idle for eviction. The first message after reactivation
  reports `woke: true` and the original release from the socket attachment.
- On a fresh source, three consecutive `GET /limit` requests give 204, 204 and 429. Vary the forwarding headers on
  Docker and confirm they cannot split one peer's bucket. Wrangler local development permits synthetic source headers.
  Only the actual managed edge can establish how public requests are attributed there.
- Replace one instance with a compatible build with a different public `RELEASE`. Confirm `drain` still serves
  `/status` and refuses `/write`, `off` refuses both, and a missing key refuses admission. Restore the earlier build
  using the current state. Check the other instance and its independent credential throughout.
- For a native restart drill, launch the executable from the workerd package's default export directly. Wait
  for the server to exit before reopening its SQLite directory. Stopping only the CLI wrapper can leave the
  server running.
- Stop the test processes and discard only disposable state and test credentials. Never deploy the fixture under a
  service name, route or namespace used for real traffic.

### State transfer

Use only with services that guard every write, including alarms, with the same durable ownership record. The
transfer library has no public HTTP route. Only a trusted operator should be able to invoke the controller. Keep
a distinct random 32-byte transfer key per service and deployment pair. Provision it privately at both sites, along
with compatible service keys. Keep the deployment name and record schema identical, with opposite site and peer
names. Never put credentials, packet bytes or business records in logs or diagnostics.

Provision one active source and one standby once, retaining their storage across restarts. Establish the original
writer independently before provisioning. The protocol assumes both sites and the operator are trusted, each site
has one durable store and neither store can be rewound. Stop if either record is missing or its history is unclear.
Never bootstrap a second writer or replace a store with an old backup.

1. Call `prepare` on standby. Pass its encrypted ticket to `drain` on the source. Keep the transfer ID. End live
   sessions and settle in-flight work according to the service's rules. Only explicitly allowed writes can continue.
2. Call `freeze` with the ID on the source. Pass its encrypted snapshot to `stage` at the destination. Verify the
   destination is staged and still refuses writes. The import checks complete section coverage, service invariants
   and the exact contents read back in one transaction. A failed import leaves the source fenced.
3. Call `decide` with the ID and `activate` at the destination. Pass the receipt to `finish` on the source. Route
   the unchanged service origin to the active site, reconnect and run a harmless probe. Check late arrivals at the
   former site, which must remain read-only even if routing has not converged.
4. Before activation, abort with `decide` and `cancel` on the destination. Pass its receipt to `finish` on the
   source and return the acknowledgement to `confirmCancel` at the destination. Verify active and standby roles.
   After activation, reverse the entire handoff with a fresh ticket and the latest state, even if a probe failed.

On a lost reply, inspect both durable phases, then retry the same step with the same ID or packet. A repeated
decision returns a new receipt for the same outcome. Never infer a cancellation from a timeout. Loss of a peer
can keep the service unavailable. The transfer holds one complete snapshot in memory. Rehearse with representative
data under both sites' request, transaction and memory limits before freezing a live writer.

### Direct handoff

Keep `DIRECT_ORIGIN`, `DIRECT_RATE_KEY`, `DIRECT_DAILY` and the runtime mode identical across the move. The signed
origin and rate key identify the deployment. Retain the original settings and storage even on the standby. Set
`TRANSFER_SITE` to `cloud` or `vps` and provision `TRANSFER_KEY` as 64 lowercase hex characters from 32 random bytes
independent of the rate key. Set both bindings together before connecting a new site to any traffic. Existing
single-site Workers can operate without these bindings until enrollment. Once enrolled, removing them blocks admission.
Only roll back to builds enforcing ownership.

Use a trusted private binding to `Rendezvous` named `v1`. Invoke `transfer(command, value)` over object RPC. Do not
publish an HTTP adapter. The operations above use the role for `provision`, a packet for `drain`, `stage`, `finish`
and `confirmCancel`, and the ID for `freeze`, `activate` or `cancel`. The last two commands choose the decision.
`prepare` and `status` take no value. Keep this binding inaccessible to clients and to other services.

Transfer drain immediately closes registrations and rejects both roles. An ordinary `DIRECT_MODE=drain` still allows
clients to find existing hosts. Only the transfer operation freezes accounting. Preserve the exact object-side source
and room limits across sites. The coarse edge buckets at each location are independent. The first registration on
the new writer uses fresh proofs and the existing pairing.

For a local drill use the [Direct peer probe](../packages/direct/README.md#manual-check-with-the-local-worker)
with `--handoff`. Route a single test origin to the first runtime, complete the transfer at the first prompt and
switch new connections to the second runtime. Enter `resume`. Reverse the move at the next prompt, then enter
`resume` again. Check the probe completes both its original QUIC stream exchanges and its fresh reconnections.

### Push handoff

Use the same private commands on the `PushStateObject` named `deployment`. Use Push's own transfer key, separate
from Direct and from `TOKEN_KEY`. Keep the signed HTTPS origin, APNs environment, topic, team, signing identity,
token key, daemon admission, block list, registration switch and daily limits identical. Provision them separately
on each side. Use `PUSH_MODE=on` at both sites for a move, with the destination provisioned as standby behind a
closed route. Keep emergency shutdown and keyless `PUSH_MODE=drain` available independently. Do not reopen a
disabled sender to perform a move.

1. Check the writer and standby first. Drain through the private binding. Test status and revocation on the source.
   No new enrollment, refresh or delivery should be admitted. A pending provider request prevents freezing.
2. Wait for active submissions to finish and retry the freeze. After a process interruption, unresolved claims
   become permanently unknown for their retention period. They still consume the reservation. Never submit a
   replacement for an event with an unknown outcome.
3. Import privately. The receiver checks each stored token against the separately provisioned key, its binding
   and its digest. Protect snapshots as credentials. They carry sealed device tokens, the cached APNs bearer
   token inside the transfer encryption and signing-key fingerprints. Keep the signing key outside the transfer.
4. After activation verify status, expiry, generation and the last revocation. An existing provider halt remains
   in force. Use a fresh authorized test occurrence for a provider probe only in an isolated environment.
   Confirm the former sender refuses even a status request. Reverse the handoff using current state.

Moving provider dispatch into the object keeps a live send visible to the transfer controller. Include the time
spent awaiting APNs in object duration measurements. Rehearse a missing provider reply, token replacement, a
saturated daily budget and a provider halt in both directions with the scripted provider before external tests.

### MCP relay handoff

Move one WSS origin at a time. Use the [relay setup](mcp-relay.md#controlled-setup) and keep the signer, registry, device keys, daemon profiles and application grants in place. Never transfer Direct or Push state as part of this move.

Move the private `Relay` object named `v1` and the WSS origin used by ingress, verification
bridge and computers. Keep the public TCP ingress on the VPS with DNS-only device names.
Cloudflare Workers can host the WSS relay behind that ingress. They cannot replace the TCP
ingress in this deployment.

1. Give both sites the same origin, zone, trusted WSS identity, admission policy and [transfer budgets](mcp-costs.md#controls). Use the same service version on both sites. The handoff checks the budget along with the other controls. Keep the two service secrets identical across sites. Protect the runtime `TRANSFER_KEY` separately. Use 32 random bytes encoded as 64 lowercase hex digits, unique to this deployment pair. Set `TRANSFER_SITE` to `cloud` or `vps`. Both transfer bindings may be absent on a single site before enrollment. Removing them on an enrolled object leaves it closed. Never change the object name or discard the database to recover access.
2. Use the private object binding for `transfer(command, value)` with the [state transfer](#state-transfer) sequence. Provision the sole active site and standby only once. Check both phases and stop configuration changes. Keep admission closed to the standby. Do not expose an operator route on the public listener.
3. Drain before changing traffic. This closes both ends of all streams, including verification, pending registrations and long waits. A disconnect can lose a response to a completed operation. Check the outcome on the daemon before submitting any replacement. Freeze and stage only the usage windows and configuration fingerprint. The receiver compares both directional totals to the counts by device. Payloads, grants and open connections never enter the snapshot. Coarse edge admission buckets stay local.
4. Before activation, cancel a failed import with the full acknowledgement sequence. After activation, finish the original handoff and move the existing route to the active site. A late connection to the previous site must fail. Wait for authenticated reconnection. Check two original client configurations, current revocations and new usage. No desktop setting should change. If a probe fails after activation, reverse the handoff using a new ticket and the latest snapshot. Never simply point traffic back at old storage.

For a controlled drill, use two disposable daemon homes and two independent stores. Pace authenticated requests across the entire run. Reconnecting or approving a different profile on the same daemon preserves its rolling minute budget, including initialization and discovery. Start a revision wait and withhold the result of a harmless write before draining. Check the write once on the daemon after each move. Verify that unique plaintext test markers are absent on both forwarding legs, in diagnostics and in persistent storage. Check a still-open Direct registration and a Push binding throughout.

### Deployment boundaries

Keep the existing package-local Workers Builds flow for the managed services. Its public entry points are independent
of the VPS adapters. In the portable workflow, changes to shared packaging or VPS code require rebuilding each affected
image. Shared runtime changes select checks for Direct, Push and the MCP relay. A service-local change selects its own checks and the
shared integration tests. Version, probe and roll back each artifact independently.

Use the Docker socket only for ordinary HTTPS and WSS. Keep private endpoints unexposed. A TLS passthrough route
requires a separate raw TCP entry point and must never point at this terminating socket. A proxy or container network
that hides the real peer can collapse all clients into one limit bucket. Verify source preservation from distinct
networks before opening access. Never repair attribution by trusting a client header. Do not use a desktop port
forward as evidence of public source preservation. Do not expose Wrangler's local development server.

The VPS limiter keeps up to 65,536 active buckets per rule and refuses new keys at capacity. It retains digests for
the active window and expires idle entries by alarm. Treat these as local admission limits. Keep the service's exact
replay and daily budget checks in force. Confirm quotas and provider connectivity in the intended environment before
cutover. Credentials that contain newlines, such as the APNs key, must retain the exact original value. Keep access
to Docker inspection and service environment data restricted to trusted operators.
