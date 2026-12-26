# Push service

A Cloudflare Worker for the official service or a self-hosted deployment. It takes a signed announcement from a daemon and submits
a generic alert for it to Apple's push service (APNs), so that a phone hears of an event while the iOS app is suspended.

**It is switched off in code.** `RELEASED` in `src/index.mjs` is `false`, and until it changes the Worker answers every
request with 503 `disabled`, whatever its configuration says: it reads no setting, calls no storage and sends nothing.
The isolated signing and simulator probes used separate code. They did not release this Worker.
TODO(gates 01 and 04 of `docs/plans/20261222-ios-remote-notifications` pass and the owner approves): describe setup here.

It has no dependencies, no `package.json` and no deployment configuration. `contracts/push/v1-vectors.json` holds the
signing vectors shared with the daemon and the iOS app.
TODO(the plan `docs/plans/20261222-ios-remote-notifications` closes): name the lasting home of the wire contract, which
is the plan's `contract.md` until then.

## Layout

| File | Holds |
|---|---|
| `src/index.mjs` | The Worker's entry, the `RELEASED` switch and the Durable Object with its purge alarm |
| `src/service.mjs` | The six operations, the order of the checks and the error statuses |
| `src/config.mjs` | The configuration: anything missing or malformed keeps the service off |
| `src/request.mjs`, `src/fields.mjs` | Signatures, timestamps and the body size; the fields each operation takes |
| `src/state.mjs` | Bindings, claimed occurrences, used nonces, budgets and the provider token, in SQLite |
| `src/apns.mjs` | Apple's provider token, the alert and what each of APNs' answers means |
| `src/device-token.mjs` | Encryption of the stored device tokens |
| `src/limits.mjs` | Every lifetime and budget |
| `test/` | Tests against an in-memory stand-in for the runtime and a scripted APNs |
| `runtime-check/` | A manual check in the real runtime, offline (see “Checking in the Workers runtime”) |

Cryptography is the platform's Web Crypto throughout: Ed25519 for requests, ES256 for Apple, AES-GCM for device tokens.

## What it needs

`PUSH_MODE` is `on`, `drain` (only revoking and asking for a status, with none of Apple's settings) or absent, which is
off. A setting that is missing or malformed is named in the log, without its value, and keeps the service off.

| Setting | Kind | Content |
|---|---|---|
| `PUSH_STATE` | Durable Object binding | The class `PushStateObject`, backed by SQLite |
| `RATE_LIMITER` | Rate limiting binding | A coarse limit per address before a signature is checked |
| `PUSH_ORIGIN` | Variable | The service's own `https://` origin, which every signature covers |
| `DAEMON_ADMISSION` | Variable | Required. Use `open` for the official deployment or `allowlist` for private service |
| `DAEMON_KEYS` | Variable | Required for `allowlist` only. Whitespace-separated daemon public keys. Omit in open mode |
| `BLOCKED_KEYS` | Optional variable | Whitespace-separated daemon or installation public keys. A block takes precedence. Revocation stays available |
| `REGISTRATION` | Optional variable | `on` by default. Set `off` to stop pairing and activation while keeping existing deliveries, renewals and revocations |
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

## Rotation and emergency removal

Restrict deployments and secrets to the operator. Disable request logging, traces and error-body collection.
For a lost phone, revoke its binding from each paired daemon. If a daemon is compromised, add its public
key to `BLOCKED_KEYS` immediately, then revoke the affected bindings from the phones. Keep unrelated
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

**Unmeasured estimate.** Based on the Free quotas recorded in the feasibility plan (100,000 Worker
requests, 100,000 Durable Object requests, 100,000 rows written and 5 million rows read per day).
A new registration takes three HTTPS requests and three object calls (pair, enroll, signed status).
With one row per counter upsert, pair writes 4 counters, nonce, binding, two index entries and a
freshness marker (9). Enrollment writes 4 counters, nonce, binding and up to 5 index changes (11).
Status writes 3 counters and nonce (4). About 24 rows immediately. One accepted send is one HTTPS
request, two object calls and one APNs request. It writes 2–3 request counters, nonce, 2–3 attempt
counters, 3 reservations and 3 settlements, occurrence and result (13–15). Allow about 45 writes per
registration and 25 per send including later cleanup and counter churn. At 250 registrations and
2,000 sends that is roughly 61,250 writes, 2,750 Worker requests and 4,750 object requests. At full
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
brings one, under `node_modules/@cloudflare/workerd-darwin-arm64/bin/workerd`), of 2026-10-01 or later:

```sh
node apps/push-worker/runtime-check/run.mjs <path to the workerd binary>
```

- It runs `workerd test`, with no socket declared and keys made for the run. Its storage is a temporary directory, the
  only place the sandbox lets it write, removed at the end: workerd has no SQL API for storage in memory.
- Outbound requests can only reach the scripted APNs: `internet` is that Worker, and the configuration has no network
  service. The system's sandbox also denies the process every network operation, which the script proves before it
  starts workerd.
- It imports the service with the switch on. `RELEASED` in `src/index.mjs` stays as it is, and one of the checks holds
  the shipped entry to being off.

It says nothing about Cloudflare's network, HTTP/2 to APNs, Apple's answers, CPU time or quotas.
