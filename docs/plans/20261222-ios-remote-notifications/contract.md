# Contract between the daemon, the push service and the iOS app

> Version 1, a draft for local implementation against fakes. Nothing here is enabled, deployed or carried by the
> daemon's released protocol. Every figure marked “proposed” still needs the owner's approval.

Shared test vectors: `contracts/push/v1-vectors.json`. Each side checks its own code against them.

## Events

The daemon detects events, whether or not a client is connected. An **occurrence** is one event, with an opaque random
ID that never changes across retries, recipients or a daemon restart.

| `kind` | Starts when | Daemon switch, read as it happens |
|---|---|---|
| `waiting` | The status the daemon publishes for a session enters `waiting_user`, an unanswered question set included | `notify_session_waiting` |
| `run_failed` | A scheduled task's run is recorded as failed | `notify_scheduled_task_failed` |
| `run_condition_not_met` | A run is recorded as condition not met | `notify_scheduled_task_condition_not_met` |
| `run_started` | A run is recorded as started | `notify_scheduled_task_started` |

- Turning a switch on or off later neither creates nor withdraws an occurrence.
- A wait that ends and starts again is a new occurrence. A daemon start, a snapshot, a reconnect or an enrollment
  creates none: whatever is waiting at that moment is the baseline.
- Recipients are the bindings active at the moment of the occurrence.
- Closing the SSH connection changes no binding.

## Identities and signatures

- The daemon and each app installation hold an Ed25519 key pair of their own. The service learns public keys
  at signed pairing. The official service accepts any unblocked daemon. Private deployments may require
  a configured public key. The installation separately proves possession before any delivery.
- Binary values are base64url without padding. Times on the wire are Unix seconds. An occurrence ID is 16 to 64
  characters of `A-Z a-z 0-9 _ -`; the daemon uses a UUID. The service chooses a binding ID.
- `origin` is the service's scheme, host and any non-default port, in lowercase with no trailing slash. HTTPS only. No
  side follows a redirect.

Every request is a `POST` with a JSON body of at most 4096 bytes and four headers: `Octoboard-Key` (the public key),
`Octoboard-Timestamp`, `Octoboard-Nonce` (16 random bytes) and `Octoboard-Signature`. The signature covers six lines
joined by `\n` with none at the end:

```text
octoboard-push-v1
<origin>
<path>
<timestamp>
<nonce>
<SHA-256 of the body's exact bytes>
```

The service refuses a timestamp more than 300 seconds off and a nonce it has seen. A retry signs a fresh nonce and
timestamp and keeps the occurrence ID. Unknown body fields are refused, so nothing private can be added unnoticed.

## Service operations

| Path | Signed by | Body | Answer (200) |
|---|---|---|---|
| `/v1/pair` | daemon | `installation` (public key), `topic`, `environment` (`sandbox` or `production`) | `binding`, `grant_expires_at`, optional `capabilities` |
| `/v1/enroll` | installation | `binding`, `device_token` | `binding`, `generation` (1), `expires_at` |
| `/v1/refresh` | installation | `binding`, `generation`, `device_token` | `binding`, `generation`, `expires_at` |
| `/v1/send` | daemon | `binding`, `occurrence`, `kind`, `expires_at` (at most an hour ahead) | `result`, see below |
| `/v1/revoke` | either | `binding` | `state` (`revoked` or `expired`), `at` |
| `/v1/status` | either | `binding` | `state` (`pending`, `active`, `revoked`, `expired`), `generation`, `needs_token`, `expires_at` |

1. Over SSH the app gives the daemon its installation public key. The daemon calls `/v1/pair` and hands back `origin`,
   `topic`, `environment`, `binding` and `grant_expires_at`. A grant lives 10 minutes (proposed) and works only for that
   installation's key.
2. The app calls `/v1/enroll`. The service revokes an earlier binding of the same daemon and installation in the same
   step. Repeating the call with the same token gives the same answer.
3. The app reports the answer to the daemon over SSH. Only then does the daemon treat the binding as active.

- **Generation.** The service alone assigns it, and it counts device tokens: a refresh with another token adds one, the
  same token only renews the expiry, unless APNs refused it, when it adds one too. An outdated `generation` with another
  token answers 409 `stale_generation`. The app and the daemon keep the highest one they were told. The daemon does not
  send it, so a refresh the daemon has not heard of never costs an alert.
- **Expiry.** A binding expires 30 days after its last refresh (proposed).
- **Revocation is final** for a binding ID and idempotent. 404 `unknown_binding` also means nothing can be delivered to
  it any more, so both sides count it as confirmed. No answer means not confirmed. Enrolling again yields a new ID.
- **`/v1/send` is idempotent on (`binding`, `occurrence`)** until `expires_at` at least, across isolates. That is what
  makes a retry by the daemon after a lost answer safe. The service queues and retries nothing. A repeat before
  `retry_after` is answered `retry` again with what is left of it. Where the service cannot tell whether an earlier
  attempt reached APNs, it answers `unknown`: an alert may be lost, never doubled. Only an answer of APNs that carries
  an `apns-id` counts as a refusal.
- **Other limits.** `retry_after` of a 429 can reach 24 hours, past the life of the alert. `expires_at` more than an
  hour and 300 seconds ahead is `malformed`, one already past is `dropped`. A refresh of a pending binding is
  `unknown_binding`. Pairing and revocation have separate daily limits.
- **When APNs refuses the service's own key or topic**, that attempt is answered `retry` with 3600 seconds, and the
  following ones 503 `unavailable` with what is left of the hour. Each hour the service lets one ordinary `/v1/send`
  through as a probe, and sends again once APNs accepts one or its operator changes the APNs settings. The daemon makes
  no probes of its own; its pause ends by itself, so later events serve as them.
- **Revocations have a limit of their own**, so sending cannot use it up. Past it the answer is 429 with `retry_after`
  of at most 86400, which is not a confirmation: the daemon asks again then. The hosting platform's own request limit
  still covers them.

### What the daemon does with an answer of `/v1/send`

| Answer | The daemon |
|---|---|
| `accepted` (by APNs, which is not delivery) | is done |
| `unknown` (possibly delivered) | is done; never resent, no local substitute |
| `retry` with `retry_after` (certainly not submitted; at least 900 after an APNs 5xx) | retries the same occurrence |
| `dropped` with `reason` | drops this delivery |
| `inactive`, `reason` `pending` | drops this delivery |
| `inactive`, `reason` `token_invalid`, `generation` | pauses the binding until the app reports a higher generation; ignores the answer when it already knows one |
| `inactive`, `reason` `revoked` or `expired`; 404 `unknown_binding`; 410 | retires the binding |
| 429 `rate_limited` | drops queued alerts for the binding and resumes with new events after `retry_after` |
| 401 `stale_timestamp`, 409 `replayed`, 503 `unavailable`, no answer, an answer it cannot read | retries, signed anew by its clock as it is then |
| 403 `installation_blocked` | ends the affected binding only |
| 401 `unauthorized`, 403 `daemon_not_authorized`, 503 `disabled`, a redirect | halts all sending and drops what is queued, until a phone is paired successfully or the daemon restarts |
| Any other 4xx | drops this delivery |

### Open admission, quotas and compatibility

The official relay admits a signed daemon on `/v1/pair` without an extra probe. Operators can pause
registration, block a public key or choose a private allowlist. Revocation remains available. The
pair response reserves `capabilities` (an array of strings, currently empty). Missing means empty.
Ignore unknown answer fields and capabilities. A future relay can advertise `app_attest_v2` and
a future daemon and phone can negotiate a v2 enrollment with a challenge and proof. Continue v1
for old clients while supported, never put new fields in strict v1 requests, and refuse unsupported
versions explicitly if proof becomes mandatory. There is no attestation today. A signature alone
cannot prove genuine software, ownership of an APNs token or unique hardware. Attackers can change
keys and addresses, submit a stolen token or exhaust shared capacity. See the Worker README for
binding, IP, deployment, new-user and revocation budgets and the estimated Free capacity.

Each daemon and each installation defaults to 100 alerts per UTC day, across bindings. A keyed digest
also bounds reuse of one token. In the occurrence transaction reserve one slot for each subject.
Refund on definite non-delivery, retain on acceptance or uncertainty, and never charge a duplicate
claim. A refusal after UTC rollover cannot refund the new day. Pairing and revocation never reset a
subject. Deployment attempt limits count even definite refusals. Pending reservations can briefly
return `rate_limited` before settlement. Only an active binding can submit.

The last accepted or uncertain submission reaching a user limit carries `scope` and `reset_at`.
Further submissions receive 429 `daily_limit`, the same fields and `retry_after`. Reset is midnight
UTC in Unix seconds. Scope `daemon` or `deployment` pauses every binding of this daemon. Scope
`phone` or `new` pauses the affected binding. Other daemons learn the limit on their next request.
Discard queued deliveries in scope and suppress further submissions until reset, including across a
restart. Send no catch-up. A short 429 pauses that binding for its retry delay. A blocked installation
ends only its own binding. Registration throttling stays local with no warning and respects the
requested delay. A daemon persists its pairing cooldown and returns `push_binding_unavailable` with
`retry_after` seconds. Neither startup nor snapshot needs a relay request.

### Daemon limits (proposed)

An alert expires 1 hour after its occurrence. At most 6 attempts, from 5 seconds doubling to 5 minutes, plus up to 50 %
jitter, never sooner than `retry_after`. At most 64 deliveries wait for each binding, the newest refused beyond that.
Before every attempt the daemon checks again that the wait is still the same one, the binding active and the alert not
expired. Revocations have a queue of their own that nothing below stops, retried from 5 seconds doubling to an hour and
never sooner than `retry_after`.

- **Pause.** Failures within 30 seconds of a first one are one round, so that one outage counts once however many phones
  it hits. Five failed rounds in a row, with no answer to any phone in between, pause sending for 15 minutes. What is
  queued stays queued and new occurrences join it; afterwards what is still current and not expired goes out. If the
  first round after a pause fails too, sending pauses again.
- **Expiry.** From the expiry the daemon was last told, it sends a binding nothing, drops what is queued for it and
  answers `expired`. Since the app may have refreshed it at the service without reaching the daemon, a later report
  with an expiry still ahead makes it `active` again, for what happens from then on: nothing from the time between is
  sent. An app that refreshes therefore reports it as soon as it can.
- **Places.** The daemon holds at most 16 bindings, those over or being revoked aside. One past its expiry holds no
  place: a new pairing takes that of the one longest past it, and after 30 days past it a binding is forgotten. The app
  is then answered `unknown` and enrolls again.
- **Revoking after the expiry.** The service may have renewed a binding the daemon holds to be expired, so it is revoked
  there like any other. A revocation is never dropped for a place, and is given up only 30 days after the expiry or
  after it was asked for, whichever is later. For one answered `unknown`, the app revokes at the service itself.

After a restart, a wait counts as the one from before only if the session is shown waiting from the start, or if a wait
that was only ever read off the terminal's screen is read there again within 2 minutes with no other status seen in
between. A wait an agent reports, or a new question set, is always a new occurrence, and so is any wait after the
session was seen to leave one. Bindings, waits, occurrences and unconfirmed revocations are kept in a private file of
their own, which holds bindings and service cooldowns across restarts. A file that is damaged, unreadable or of a version the daemon
does not know is left untouched and keeps remote notifications off: the capability is absent until the file is mended or
moved away, or a daemon that reads it runs.

## What APNs carries

```json
{
  "aps": { "alert": { "loc-key": "remote_notification.waiting" }, "sound": "default" },
  "octoboard": { "v": 1, "binding": "…", "occurrence": "…", "kind": "waiting" }
}
```

`loc-key` is `remote_notification.` and the kind; the app holds the text. Headers: `apns-push-type: alert`,
`apns-priority: 10`, `apns-expiration` from `expires_at`, `apns-collapse-id` the occurrence. No badge,
no session or task ID, no device name, title or path.

## Between the app and the daemon, over SSH

Generation 9 exposes the optional capability as `snapshot.push_service` and five control requests.
See [Push bindings](../../../apps/daemon/PROTOCOL.md#push-bindings) for the wire contract. SSH times are in
milliseconds. The snapshot supplies the service details for a pairing. A first report must match the signed
service status before the daemon activates the binding. Resolution names the session or task, never a command.

| Operation | Takes | Gives |
|---|---|---|
| capability | | `origin`, `topic`, `environment`, or absent. **Absent means unsupported**: an older daemon, or one not configured |
| pair | installation public key | `origin`, `topic`, `environment`, `binding`, `grant_expires_at` |
| report, after an enrollment or a refresh | `binding`, `generation`, `expires_at` | the binding's state; a lower generation changes nothing, and nothing revives a binding that is over |
| unbind | `binding` | the revocation's state |
| status | `binding` | the binding's state, and whether sending is `ready`, `degraded` or `halted` |
| resolve | `binding`, `occurrence` | see below |

To the daemon a binding is `pending` (paired, not reported back), `active`, `needs_token`, `revoking` (asked for, not
confirmed by the service), `revoked` (confirmed) or `expired` (past the expiry the daemon knows, which a report of a
refresh can undo, or over at the service, which nothing undoes). An app that revokes at the service itself still tells
the daemon, which stops at once in either case.

**resolve** answers for an occurrence sent to that binding, kept for 24 hours (proposed):

| Answer | Meaning |
|---|---|
| `current` with a session or a task | The target exists, and a wait is still the same wait |
| `over` with the same target | The target exists, but that wait has ended |
| `gone` | The session was archived or deleted, or the task deleted |
| `unknown` | Never known to this binding, or no longer kept |

## Enrollment policy on the phone

The owner's decision on 2026-12-26 replaces per-device consent. Only the Notifications row under General
requests iOS permission. Connecting never prompts. With permission, a connection automatically enrolls if the
snapshot matches a build-approved HTTPS origin, topic and environment exactly. A daemon cannot add a service.
Push grants no SSH or daemon access. There is no per-computer mute or local-only mode on the phone.

The owner chose a single warning in General, below the group containing Language and Notifications. List the
affected computers together only while delivery is degraded and notification permission allows it. Clear the
warning on recovery. There is no explanatory text in any other state. The product and operator documentation
describe what the service and Apple receive.

The app keeps local delivery until a positive active reply. A failed enrollment is quiet, with up to five
retries after 5, 10, 20, 40 and 80 seconds (proposed). Alternate addresses with the same pinned SSH host
key and login share a binding. A tap stays tied to the enrolled device. Closing a connection preserves
enrollment. Forgetting a device, moving it or changing its service revokes that binding. Permission loss
revokes every binding, including offline ones, with unfinished revocations retried on foreground entry
or connection. After permission returns, each device can enroll on its next connection.

## Presentation on the phone

A quota pause is the exception to remote-only delivery. The daemon broadcasts `push_binding`
without a request ID with optional `limited_until` (Unix milliseconds), also read on status and
report replies. During that interval a connected app uses local notifications and the existing
warning row. A phone that has not heard the pause yet can miss an event. It never replays it.
The daemon omits paused bindings from new ownership tags. Existing observations keep their original tags.

One path per event and device, chosen by its binding at publication, never by whether the app is in the foreground or connected:

- **A device with an active binding outside a quota pause is announced remotely only, for all four kinds.** The app raises no local
  notification for it, so the daemon's switches decide everything and nothing shows twice as the app moves between
  foreground and background. While sending is degraded or halted, an event goes unannounced rather than switching paths.
- **In the foreground the app suppresses one thing**: a `waiting` alert for the session on screen, which it learns by
  `resolve` with the alert's own binding. An alert it cannot resolve in time is presented.
- **A device with no active binding**, or whose daemon has no capability, keeps the local notifications it has today.

An alert is data, not a command:

- `binding` selects the saved device it was enrolled for, and nothing else in the payload names one. A binding this
  installation does not hold as active is ignored, on arrival and on a tap.
- Arrival never navigates, connects or changes the selected device. Only the user's tap does, after the app lock, and
  only to that binding's device.
- `occurrence` is resolved by that device alone. It is never tried on another device or under another binding, and the
  daemon answers `unknown` for a pair it did not send.

An enrollment whose answer was lost, or that the app could not report to the daemon, does not count as active: the app
revokes it and retries until confirmed, and the daemon forgets a pending binding once its grant is a day past expiry.

## Presentation across SSH and APNs

The daemon records the [control observation](../../../apps/daemon/PROTOCOL.md#push-bindings) and the
remote recipients in the same ledger update. An alert that reaches the foreground during the initial
report waits for that binding's confirmation. A failed report or revoked binding cannot authorize a tap.
The phone keeps the latest 1,024 presentation and tap receipts for up to 24 hours, scoped to a saved
device and its verified aliases through a digest of the SSH host fingerprint and login. A presentation permits one later tap. A tap blocks later presentation.
To recognize a wait already delivered during suspension, the phone also remembers up to 128 retired
binding IDs with their service and device for one maximum binding term. These have no routing authority.
The app ignores expired entries and prunes them on write. System display while suspended depends on
the daemon's assignment and the Worker's durable claim. The phone cannot retract an accepted alert.
