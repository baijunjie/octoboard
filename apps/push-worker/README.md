# Push service

A Cloudflare Worker for the official service or a self-hosted deployment. It takes a signed announcement from a daemon and submits
a generic alert for it to Apple's push service (APNs), so that a phone hears of an event while the iOS app is suspended.

**Production deployment approved, pending operator rollout.** The approved service is
`https://push.octoboard.dev` on Cloudflare Free with open registration, 100 alerts per computer
and per installation and 2,000 submission attempts globally per UTC day. `RELEASED=true` allows
configuration to select the mode. The template stays off. Missing or invalid required settings
give 503 `disabled` without storage or delivery. Production and physical-device delivery remain unverified.

The Worker itself has no dependencies or package manifest. The operator kit includes a disabled deployment template. `contracts/push/v1-vectors.json` holds the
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

## Production deployment kit

This is a runbook for an authorized operator. No step runs from CI. The owner approved the official deployment above.
The operator controls activation separately from client release.
The deployment package consists of `src/`, `deployment/` and this README. Use the repository's
Node version (Node 26), Bash and a trusted Wrangler 4.137.0 installation on PATH. Use a clean
terminal with tracing, session recording, debug logging and automatic environment loading disabled.
Keep the account, domain, private configuration, credentials and release backups outside the checkout.

1. Copy the package from the approved revision to a new operator-only directory outside Git. Work
   from there. Copy `deployment/wrangler.json.example` to `wrangler.json`. Keep the configuration
   strict JSON. Inspect `wrangler whoami` and select the intended account in the operator's environment.
   Use a dedicated production Worker name and an unused rate limiter namespace ID. Keep them stable.
   The binding allows 60 requests per key per minute at each location. Keep the SQLite migration
   history and object class intact. Never share this namespace with development or a probe.
2. Fill in the lowercase HTTPS `PUSH_ORIGIN` without a path, port or trailing slash. Set `routes` to
   one custom domain entry with `pattern` equal to the hostname alone and `custom_domain` set to
   `true`. Confirm ownership and check that the domain is unused. Set `APNS_TOPIC` to the signed iOS
   bundle ID, `APNS_TEAM_ID` and `APNS_KEY_ID` to the ten-character production identifiers.
   Compare the origin, topic and production environment with both release builds.
3. Keep `PUSH_MODE=off` and `REGISTRATION=off`. Inspect a local bundle with
   `wrangler deploy --dry-run --config wrangler.json`. Only with separate deployment approval,
   run `wrangler deploy --config wrangler.json`. Check the resulting version and bindings, disable
   request logs and traces, then run `node deployment/check.mjs off`. Keep a private copy of the
   approved code, config and version ID for each change.
4. Generate a random 32-byte storage key once in a secret manager and retain its unpadded base64url
   encoding. Keep a recoverable backup separate from the APNs signing key. Run
   `bash deployment/input-secrets.sh` personally. Check the account, type the Worker name and enter
   the local signing key path and storage key at the hidden prompts. The script checks the local
   off setting, P-256 key and token encoding, then supplies both secrets to Wrangler over stdin.
   This operation can publish a new version. Verify the **live** service is off first. On failure,
   check the account and secret names before retrying. Never paste secrets into commands or logs.
5. After checking the disabled version, set `PUSH_MODE=drain`, deploy the approved build using the command above
   and run `node deployment/check.mjs drain`. For official service set `PUSH_MODE=on`,
   `DAEMON_ADMISSION=open`, `REGISTRATION=on`, `APNS_ENVIRONMENT=production`, both daily send
   settings to the string `100` and `BLOCKED_KEYS` to the current block list. Omit `DAEMON_KEYS`.
   Deploy and run `node deployment/check.mjs on`. Confirm the serving version and review CPU, storage,
   request budgets and rejection rates before releasing the clients.

The checks sign with ephemeral keys and refuse redirects. Off expects both pair and status disabled.
Drain expects pair disabled and an unknown binding on status. On consumes one pairing grant and
queries and revokes it while pending. An interrupted grant expires after ten minutes. These checks
never enroll, supply a token or send. They cannot validate APNs credentials, token encryption or
delivery. A disabled reply alone cannot distinguish intentional shutdown from bad configuration.
Inspect deployment settings separately. Repeat the CPU and storage measurements in **Limits** on
the final candidate before rollout.

### Stop and roll back

- To freeze new registrations only, set `REGISTRATION=off` and deploy. Existing sends and
  revocations continue. To stop sending, deploy `PUSH_MODE=drain` and run the drain check.
  For a full stop deploy `PUSH_MODE=off` and run the off check. Revocations cannot progress
  while off. Requests already submitted to Apple cannot be recalled.
- Keep sending disabled during recovery. Compare the previous approved code and settings with the
  live database schema, migration tags, secrets, block list and binding names. If compatible,
  redeploy that code with the current restrictions and `PUSH_MODE=drain`, check it, then re-enable
  only after approval. If incompatible, stay stopped and roll forward with a compatible fix.
  Never delete the object, rewind its data, reuse a compromised secret or undo a revocation.
  Verify the final mode, record the recovered version and monitor counters.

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

### Local measurements and capacity estimate

The final service ran in workerd 2026-09-21 under a macOS network sandbox with real Web Crypto,
SQLite and RPC, scripted APNs and a fake edge limiter. Open registration and both 100-alert limits
were active. The counters below use SQL cursors on the object, excluding initialization, inspection,
alarms and cleanup. A write statement may change several rows and indexes.

| Operation | SQL statements | Statements writing rows | Cursor rows written |
|---|---:|---:|---:|
| Pair | 7 | 4 | 9 |
| Enroll | 12 | 4 | 9 |
| Status | 6 | 2 | 4 |
| First accepted send including provider signing | 17 | 8 | 16 |
| Next accepted send on a new binding | 16 | 7 | 15 |
| Rejected 101st send | 9 | 2 | 4 |

An enrollment costs three HTTPS requests, three object calls and 22 immediate row writes.
An accepted send costs one HTTPS request, two object calls and one APNs request. Batching counter
and daily reservation operations cut a warm send from 30 SQL statements to 16 with the same 15 rows.
The provider fingerprint is reused within an object. The last 98 accepted sends wrote 1,470 rows.

Five paired runs of the offline check with `CHECK_COUNT=2` and `CHECK_COUNT=100` took
0.07–0.11 s and 0.18–0.36 s of whole-process CPU (user plus system) respectively. Median paired
difference was 0.22 s for 98 additional sends and one refusal, roughly 2.2 ms per additional send
including the test client, instrumentation and fake provider. These local figures cannot predict
hosted CPU percentiles or billing. Repeat online before client rollout.

**Unmeasured capacity estimate.** Free budgets from the feasibility plan are 100,000 Worker requests,
100,000 object requests, 100,000 rows written and 5 million rows read per day.
Allow about 45 writes per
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
- Wrangler 4.137.0 accepted the disabled template in an offline dry run. Its `secret bulk` command
  reads JSON from stdin when no file is supplied. The Node check needs no Wrangler login.
  Neither an actual secret upload nor a live service check was performed.

It says nothing about Cloudflare's network, HTTP/2 to APNs, Apple's answers, hosted CPU time or quotas.
