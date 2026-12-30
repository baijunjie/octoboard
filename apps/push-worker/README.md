# Push service

A Cloudflare Worker for the official service or a self-hosted deployment. It takes a signed announcement from a daemon and submits
a generic alert for it to Apple's push service (APNs), so that a phone hears of an event while the iOS app is suspended.

The official service is
`https://push.octoboard.dev` on Cloudflare Free with open registration, 100 alerts per computer
and per installation and 2,000 submission attempts globally per UTC day. `RELEASED=true` allows
configuration to select the mode. The runtime mode defaults to off. Missing or invalid required settings
give 503 `disabled` without storage or delivery. Test physical-device delivery separately from the service probe.

The Worker uses the shared state transfer library and has no npm dependencies or package manifest of its own. The public configuration leaves managed deployment controls in Cloudflare.
The [push contract](../../contracts/push/contract.md) defines the wire protocol. The [signing vectors](../../contracts/push/v1-vectors.json)
are shared with the daemon and the iOS app.

## Layout

| File | Holds |
|---|---|
| `src/index.mjs` | The Worker's entry, the `RELEASED` switch and the Durable Object that owns provider dispatch, its purge alarm and private transfer RPC |
| `src/service.mjs` | The six HTTP operations, their admission checks and response statuses, and the object's APNs send sequence |
| `src/config.mjs` | The configuration: anything missing or malformed keeps the service off |
| `src/request.mjs`, `src/fields.mjs` | Signatures, timestamps and the body size; the fields each operation takes |
| `src/state.mjs` | Bindings, claimed occurrences, used nonces, budgets and the provider token, in SQLite |
| `src/transfer.mjs` | Push snapshot sections and validation, plus final settlement before freezing ownership |
| `src/apns.mjs` | Apple's provider token, the alert and what each of APNs' answers means |
| `src/device-token.mjs` | Encryption of the stored device tokens |
| `src/limits.mjs` | Every lifetime and budget |
| `test/` | Tests against an in-memory stand-in for the runtime and a scripted APNs |
| `runtime-check/` | A manual check in the real runtime, offline (see “Checking in the Workers runtime”) |

Cryptography is the platform's Web Crypto throughout: Ed25519 for requests, ES256 for Apple, AES-GCM for device tokens.

## What it needs

`PUSH_MODE` is `on`, `drain` (only revoking and asking for a status, with none of Apple's settings) or `off`.
An absent mode keeps the service off. A setting that is missing or malformed is named in the log, without its value, and keeps the service off.

| Setting | Kind | Content |
|---|---|---|
| `PUSH_STATE` | Durable Object binding | The class `PushStateObject`, backed by SQLite |
| `RATE_LIMITER` | Rate limiting binding | A coarse limit per address before a signature is checked |
| `PUSH_ORIGIN` | Variable | The service's own `https://` origin, which every signature covers |
| `DAEMON_ADMISSION` | Variable | Required. Use `open` for the official deployment or `allowlist` for private service |
| `DAEMON_KEYS` | Variable | Required for `allowlist` only. Whitespace-separated daemon public keys. Omit in open mode |
| `BLOCKED_KEYS` | Required variable | Use `none` or whitespace-separated daemon or installation public keys. A block takes precedence. Revocation stays available |
| `REGISTRATION` | Required variable | Explicitly select `on` to accept registrations. Set `off` to stop pairing and activation while keeping existing deliveries, renewals and revocations |
| `DAEMON_DAILY_SENDS`, `PHONE_DAILY_SENDS` | Optional variables | Positive decimal counts up to six digits, each 100 by default. Change at the Worker only |
| `APNS_ENVIRONMENT`, `APNS_TOPIC`, `APNS_TEAM_ID`, `APNS_KEY_ID` | Variables | One APNs environment and one app per deployment |
| `APNS_KEY` | Secret | Apple's signing key, as the PEM text of the `.p8` file |
| `TOKEN_KEY` | Secret | 32 random bytes in base64url, under which device tokens are stored. After a change each phone sends its token again when the app next starts |

Open registration uses the signed pair request. It makes no separate admission request. The service
requires the intended installation to sign enrollment before any send. Signature checks establish key
possession only. Without App Attest a custom client can generate many identities, rotate IP addresses,
and try a leaked token with its own keys. Keep alerts generic. Block compromised keys, pause registration
during abuse and use drain mode to stop sending. Review daily counters before reopening. Keep request
and body logging off. Changing the token secret also changes the keyed token and address digests.

## Rules it keeps

- **One submission.** An occurrence is claimed in the store before APNs is contacted. Only a refusal that certainly came
  from APNs clears the claim. No answer, or one without APNs' `apns-id`, counts as possibly delivered and is `unknown`
  for good. The Worker queues and retries nothing.
- **An alert can be lost, never doubled.** A Worker that vanishes between the claim and APNs leaves the occurrence
  `unknown`, though nothing was sent.
- **Failing closed.** A store, limiter or signature check that fails refuses the request.
- **A refused provider identity or topic halts all sending.** Changing any of the APNs settings ends the halt at once.
  With none changed, one alert an hour goes out as a probe, and only an accepted one ends it, so a repair on Apple's
  side is noticed and a lasting fault costs one refused request an hour.
- **Revoking keeps a share of its own.** It counts against no budget that sends or other requests use, the coarse limit
  per address included, and has a limit of its own.
- **A refused device token is erased.** The phone's next refresh gets a new generation, even with the same token.
- **Nothing sensitive is logged.** Paths and errors carry no binding, token or key. The operator's Worker,
  Cloudflare and Apple can see the event type, timing and destination device identifier. The Worker receives
  the device token and submits a generic alert to Apple through APNs. Neither the request nor the alert
  contains device, project, session or task names, prompts, output or other session or task content.

## State transfer

[`src/transfer.mjs`](src/transfer.mjs) adapts Push storage to the [shared state transfer library](../../packages/worker-runtime/README.md#state-transfer). It checks that the sites have matching controls, validates the accounting and checks imported device tokens against the local token key and their binding and digest. `PushStateObject` exposes transfer commands through its private object binding. It tracks APNs dispatch until settlement. A freeze refuses while a submission is live and preserves the claims of interrupted submissions as unknown.

The [transfer tests](test/transfer.test.mjs) exercise a move and its return with a scripted provider. See `docs/worker-builds.md`, “Push handoff”, for the operator flow.

## Production with Workers Builds

After connecting the repository, reopen **Settings → Builds** and verify both **Include paths** in the table below. Setting the root directory alone leaves the default `*` filter in place.
Check the dedicated build token under **My Profile → API Tokens** before the first push. Keep Workers Scripts
edit access on the intended account and the required read permissions only. Check the actual permission list
even if the dashboard created the token automatically.

Start the [shared checklist and rollback procedure](../../docs/worker-builds.md) with the existing `octoboard-push`. Before connection verify `push.octoboard.dev`, the `PUSH_STATE` namespace ID, class `PushStateObject`, SQLite migration `v1` and rate namespace 20261. Stop on any mismatch. Never recreate the Worker or object. Preserve `PUSH_MODE`, `REGISTRATION`, `BLOCKED_KEYS`, `APNS_TEAM_ID`, `APNS_KEY_ID` and runtime secrets `APNS_KEY` and `TOKEN_KEY`.

| Setting | Value |
| --- | --- |
| Root directory | `apps/push-worker` |
| Include | `apps/push-worker/*`, `packages/worker-runtime/transfer/*` |
| Build command | `node --test test/*.test.mjs` |

1. **Keep the existing block list through rollout.** The previous code rejects `none` as an invalid key and disables the service. Keep an explicit empty string for an empty list until the new version is serving and verified. Missing settings disable the new service.
2. **Probe.** From here run `node deployment/check.mjs <mode>`. Off and drain both reject pairing. Only drain allows status. The on probe needs registration enabled and revokes a temporary pending grant without enrolling or sending. Never reopen registration for a probe. Confirm the active settings separately.
3. **Retire the old deployment folder after verification.** Remove its deployment capability and revoke any dedicated obsolete deployment credentials. Its configuration lacks `keep_vars` and an accidental deployment could reopen service and clear the block list. Keep runtime secrets intact.
4. **Migrate an empty list only after verification.** Deploy `BLOCKED_KEYS=none` immediately if there are no blocks. The empty string remains valid. Replace `none` with actual keys when blocking. Before rolling back to old code, restore and deploy the empty string if the value is `none`. Never discard actual blocks.

In an emergency cancel running and queued builds first. Deploy `REGISTRATION=off` to freeze pairing and activation, `PUSH_MODE=drain` to stop delivery while allowing revocations, or `PUSH_MODE=off` to stop all operations. Verify the active version and probe. Recheck the mode and registration setting after all builds finish. Apple may still deliver accepted requests.

## Rotation and emergency removal

Restrict deployments and secrets to the operator. Disable request logging, traces and error-body collection.
For a lost phone, revoke its binding from each paired daemon. If a daemon is compromised, replace `none` or extend the existing list in
`BLOCKED_KEYS` with its public key and deploy immediately, then revoke the affected bindings from the phones. Keep unrelated
keys. Replace the private seed in owner-only storage, update any allowlist and pair again. Blocked
keys can still revoke their bindings. A request already handed to Apple may still arrive.

For a compromised provider key, stop sending, invalidate the old key at Apple, replace the signing secret
and key ID together and verify the new identity in isolation before resuming. In drain mode, leave the
store and revocation path available. Rotating `TOKEN_KEY` requires fresh registrations. Never restore an
old snapshot into a live sender without reconciling revocations and submission claims.
The operator must agree on backup deletion deadlines and verify provider retention separately before use.

## Retention

| Record | Kept |
|---|---|
| Device token | Until the binding is revoked or expires (30 days after its last refresh; the purge follows within the hour) |
| Ended binding, without its token | 30 days |
| Pairing nobody used | 10 minutes, then until the next hourly purge |
| Occurrence ID and its outcome | 24 hours after the alert expires |
| Nonce | While its timestamp is acceptable, then until the next purge |
| Apple's provider token | 40 minutes of use, then until the next purge. APNs refuses one that is replaced too often, so it has to outlive a restart of the object |
| Daily usage by public key and keyed device token digest | Through the UTC day and next hourly purge |
| Daily keyed source-address digest, other counters and new-binding markers | At most 24 hours plus hourly cleanup |

## Limits

Daily windows reset at 00:00 UTC. There are 16 grants per source address and 250 globally per day,
10 live grants or bindings per daemon and 10 active bindings per installation and per device token.
An installation key and a keyed token digest each enforce the phone cap across computers. A computer
uses one allowance across all its phones. Re-pairing and revocation preserve usage. A certain refusal
refunds the user counters. Unknown outcomes hold a slot. The service separately limits attempts to
2,000 a day and non-pair, non-revoke requests to 4,000. Bindings under 24 hours old can use at most
500 attempts and 1,200 of those requests. Revocations have 500 requests per day and 120 per signer
per hour. The per-address limiter uses separate buckets for pairing, enrollment and revocation.

### Local measurements and capacity estimate

The single-site baseline ran in workerd 2026-10-01 under a macOS sandbox that denied network access. The check used real Web Crypto, SQLite and RPC, scripted APNs and a fake edge limiter. Open registration and both 100-alert limits were active. The counters below use SQL cursors on the object, excluding initialization, inspection, alarms and cleanup. A write statement may change several rows and indexes.

| Operation | SQL statements | Statements writing rows | Cursor rows written |
|---|---:|---:|---:|
| Pair | 7 | 4 | 9 |
| Enroll | 12 | 4 | 9 |
| Status | 6 | 2 | 4 |
| First accepted send including provider signing | 18 | 8 | 16 |
| Next accepted send on a new binding | 17 | 7 | 15 |
| Following 98 accepted sends, combined | 1,666 | 686 | 1,470 |
| Rejected 101st send | 9 | 2 | 4 |

An enrollment costs three HTTPS requests, three object calls and 22 immediate row writes. An accepted send costs one HTTPS request, one object call and one APNs request. The object holds the claim, calls APNs and settles the outcome within that call. Include the wait for APNs in object duration measurements.

Five paired runs of the offline check with `CHECK_COUNT=2` and `CHECK_COUNT=100` used 0.09–0.11 s and 0.22–0.26 s of whole-process CPU (user plus system), respectively. The median paired difference was 0.14 s for 98 additional sends and one refusal, roughly 1.4 ms per additional send including the test client, instrumentation and scripted provider. Measure hosted CPU percentiles and billing separately.

**Unmeasured capacity estimate.** The feasibility probes assumed daily Free budgets of 100,000 Worker requests,
100,000 object requests, 100,000 rows written and 5 million rows read per day.
Allow about 45 writes per
registration and 25 per send including later cleanup and counter churn. At 250 registrations and
2,000 sends that is roughly 61,250 writes, 2,750 Worker requests and 2,750 object requests. At full
personal usage the send ceiling supports 20 computers sending 100 alerts each, with at most five
such daily allowances in the new-binding pool. This is a sizing example. Refresh, retries, failures,
revocation, alarms, provider signing, indexes, scans, platform billing of replacements and other
traffic consume additional quota. The earlier probe measured about 6 ms CPU at P99 against 10 ms. Recheck CPU at P99, storage operations and billing on the final code with open enrollment and both daily limits before rollout.
Rejected traffic can still exhaust platform quotas. Program limits cannot guarantee availability.

## Tests

```sh
node --test "apps/push-worker/test/*.test.mjs"
```

They need nothing but Node, use keys made for the run and open no connection. They show that the service's own logic holds, and
nothing about Cloudflare, Apple or a device.

## Checking in the Workers runtime

The Node tests replace Cloudflare's runtime with a stand-in. `runtime-check/` runs the same modules in workerd, the
open-source runtime, to check what a stand-in cannot: Web Crypto, calls to the Durable Object, its SQLite storage, its
alarm and concurrent requests. It is run by hand on macOS, with a workerd binary already on the machine (Wrangler
brings one, under `node_modules/@cloudflare/workerd-darwin-arm64/bin/workerd`), of 2026-09-21 or later:

```sh
node apps/push-worker/runtime-check/run.mjs <path to the workerd binary>
```

- It runs `workerd test`, with no socket declared and keys made for the run. Its storage is a temporary directory, the
  only place the sandbox lets it write, removed at the end: workerd has no SQL API for storage in memory.
- Outbound requests can only reach the scripted APNs: `internet` is that Worker, and the configuration has no network
  service. The system's sandbox also denies the process every network operation, which the script proves before it
  starts workerd.
- It exercises the shipped entry in off and on modes. Set `CHECK_COUNT=2` for the short CPU baseline.

It says nothing about Cloudflare's network, HTTP/2 to APNs, Apple's answers, hosted CPU time or quotas.
