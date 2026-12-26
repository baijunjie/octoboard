# Push service

A Cloudflare Worker that an operator would run for themselves. It takes a signed announcement from a daemon and submits
a generic alert for it to Apple's push service (APNs), so that a phone hears of an event while the iOS app is suspended.

**It is switched off in code.** `RELEASED` in `src/index.mjs` is `false`, and until it changes the Worker answers every
request with 503 `disabled`, whatever its configuration says: it reads no setting, calls no storage and sends nothing.
It has never run on Cloudflare or spoken to APNs.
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
| `DAEMON_KEYS` | Variable | The public keys of the daemons the operator admits, separated by whitespace. Removing one cuts that daemon off |
| `APNS_ENVIRONMENT`, `APNS_TOPIC`, `APNS_TEAM_ID`, `APNS_KEY_ID` | Variables | One APNs environment and one app per deployment |
| `APNS_KEY` | Secret | Apple's signing key, as the PEM text of the `.p8` file |
| `TOKEN_KEY` | Secret | 32 random bytes in base64url, under which device tokens are stored. After a change each phone sends its token again when the app next starts |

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
For a lost phone, revoke its binding from each paired daemon. If a daemon is compromised, remove its public
key from `DAEMON_KEYS` immediately, then revoke the affected bindings from the phones. Keep unrelated
keys. Replace the private seed in owner-only storage, admit the new public key and pair again. A removed
daemon cannot submit a revocation itself. A request already handed to Apple may still arrive.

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

## Limits

The figures in `src/limits.mjs` are proposals and unmeasured. By a count of the statements, a send writes about ten
rows in all and another request about seven, their later deletion included. The 10,000 requests a day allowed here
besides revocations, at most 5,000 of them sends, would then write about 85,000 of the 100,000 rows a Free account may,
and the rest is left for revocations. What the service refuses still counts as a request to the account, and so does
traffic of other Workers, so a flood from outside can use up the platform's own daily quota for everyone. CPU time per request is unknown until it is measured on Cloudflare.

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
