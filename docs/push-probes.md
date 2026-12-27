# APNs probe results

These measurements cover temporary Workers and an iOS simulator. They establish transport and
sandbox behavior for the versions tested. They do not establish production delivery to a phone
or the capacity of the deployed service. See [service limits](../apps/push-worker/README.md#limits)
and [distribution checks](ios-testflight.md).

## E1 transport on 2026-12-26 (UTC)

The operator confirmed Workers Free and deployed one private probe at about 13:41 with compatibility date
`2026-10-01`. The Cron Trigger was configured at 13:41:18 and first fired about five minutes later. It invoked
the request handler through a loopback service binding, then ran its own pair and set a Durable Object alarm.
Each handler sent an unsigned alert to the all-zero device token on each host. Persistent claims limited each
pair to one run. Each host received three requests, with no reset or retry.

| Gate and stage | When and with what | Expected and observed | Correlation | Result |
|---|---|---|---|---|
| E1 transport | 13:46:37 · request · api.sandbox.push.apple.com | 403 `MissingProviderToken` as expected | `B434CB63` | Pass (n=1) |
| E1 transport | 13:46:38 · request · api.push.apple.com | 403 `MissingProviderToken` as expected | `229B7DFF` | Pass (n=1) |
| E1 transport | 13:46:38 · scheduled · api.sandbox.push.apple.com | 403 `MissingProviderToken` as expected | `C29065EB` | Pass (n=1) |
| E1 transport | 13:46:39 · scheduled · api.push.apple.com | 403 `MissingProviderToken` as expected | `45545DB0` | Pass (n=1) |
| E1 transport | 13:46:44 · alarm · api.sandbox.push.apple.com | 403 `MissingProviderToken` as expected | `D743EFFF` | Pass (n=1) |
| E1 transport | 13:46:45 · alarm · api.push.apple.com | 403 `MissingProviderToken` as expected | `09C63E5C` | Pass (n=1) |

All six APNs responses included an `apns-id` (first eight characters above). This supports HTTP/2 reachability
under Apple's connection requirements. The Worker could not directly observe protocol negotiation or connection
reuse. Public ingress, concurrency and a cold versus warm comparison were outside this single run. All seven
platform invocations reported `ok`. Integer `cpuTime` readings of 0–2 ms give no E2 CPU evidence.

At 13:47 the retirement deployment cleared the trigger and reported `Deleted: ProbeGate`. The operator then
deleted the Worker. The API returned 10007 (missing Worker) and the dashboard listed neither Worker nor
Durable Object namespace.

## E2 signing on 2026-12-26 (UTC)

The Worker had no route, compatibility date `2026-09-28` and a one-minute Cron Trigger that a Durable Object allowed to
act once per stage. All requests went to `api.sandbox.push.apple.com` with the all-zero device token. One coordinator
issued each JWT and two Workers shared it. Two sandbox keys, A and B, were limited to the app's topic. Nine requests
were sent in total, with no reset or retry.

| Gate and stage | When and with what | Expected and observed | Correlation | Result |
|---|---|---|---|---|
| E2 baseline and signing | 15:03 · scheduled · key A | One 403 `MissingProviderToken`, then two 400 `BadDeviceToken` | Lost with the live log | Pass (n=3), from the stored state |
| E2 renewal | 15:44 · JWT over 40 minutes old, key A | 400 `BadDeviceToken` as expected | `D399CD17`, `9CDC768F` | Pass (n=2) |
| E2 rotation | 16:25 · from key A to key B | 400 `BadDeviceToken` as expected | `5980A36C`, `3BDAACD0` | Pass (n=2) |
| E2 after revocation | 16:28–16:31 · key A revoked at Apple and deleted from the Worker, same JWT of key B | 400 `BadDeviceToken` as expected | `47262CFA`, `CB8F4AD7` | Pass (n=2) |

- The live log dropped part of the first stage. The coordinator only advances after every answer matched, and it had
  advanced with a count of three, so the stage passed although its `apns-id`s are gone. Later stages stored their
  redacted outcomes, which also showed that state and secrets survive a redeployment.
- No `UnrelatedKeyIdInToken`, `InvalidProviderToken` or `TooManyProviderTokenUpdates` appeared. Whether the platform
  reused a connection across the rotation could not be observed. Requests signed with the revoked key were not tried.
- CPU: the platform's P99 over the 168 invocations was 5.8 ms, against a limit of 10 ms. The largest reading in the
  live log was 2 ms, but that log was incomplete. The slowest invocations included generating test keys, which the
  service never does. Per-phase readings were whole milliseconds, nearly all 0, from three to six samples each.

## E3 sandbox delivery on 2026-12-26 (UTC)

The real Worker modules, with the switch opened by a wrapper and submissions capped at 30, ran on Workers Free for one
admitted daemon key. An iOS 26.5 simulator used the development entitlement and a device token from Apple. A
disposable daemon reached the Worker through a local HTTPS forwarder. APNs accepted all seven submissions, and all
seven alerts appeared, with no duplicates. Times start when the forwarder sent the request.

| Gate and stage | With what | Observed | Result |
|---|---|---|---|
| E3 background | App in the background | Banner within 1.2 s in the run that was timed; the tap opened the right session | Pass (n=2) |
| E3 terminated | App terminated | Banner within 1.2 s in the run that was timed; the tap opened the right session | Pass (n=2) |
| E3 locked | Simulator locked, SSH down | On the lock screen after 0.2 s | Pass (n=1) |
| E3 burst | Locked, two events 0.9 s apart | Both shown, after 0.7 s and 0.6 s | Pass (n=2) |
| E3 permission off | Notifications turned off in iOS | Binding revoked; no send for a new event or after a daemon restart | Pass (n=2) |

Not tested: a physical phone, a long time offline, several phones, a restart with a live binding, Windows, a cold
versus reused connection, and the later open admission and per-user limits. The P99 CPU time over both stages was
6.2 ms.

Afterwards both temporary Workers, their secrets and Durable Object namespaces were deleted. The API returned 10007 for
each and the dashboard listed no namespace of theirs.
