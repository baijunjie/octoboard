# Prove transport, signing and cost feasibility

> Goal: decide whether a private Worker on Free can submit visible alerts safely.
> Completion criteria: a reproducible, redacted evidence record with a pass or stop for every gate below.
> Only a full pass and owner confirmation of the trust model allow remote delivery to be enabled anywhere.
> Isolated local development does not wait for it.

## Status

E1 passed on Workers Free on 2026-12-26. All six probes received the expected APNs refusal.
E2–E4 remain untested. Signing, cost and delivery are still open and remote delivery remains disabled.

## Verification stages

Each external stage needs authorization from the owner of the accounts it uses, and the operator, account and material
identified beforehand. Use only a test account and test keys known to belong to this project, never production
credentials or an account found signed in by chance. If either cannot be identified, do not deploy. Stop at the first
failure and return for a decision.

Local development of the later milestones may run in parallel. Keep it against fakes, off by default and with no
service address built in, so that a build of it contacts nothing.

| Stage | Needs | Can show | Cannot show |
|---|---|---|---|
| Local | Nothing external. Throwaway keys, synthetic identifiers, loopback only | JWT encoding, error classification, retry, replay and routing logic | Anything about Cloudflare, Apple or a device |
| E1: transport | A Free Cloudflare account. No Apple key, device token or device | Whether a deployed Worker gets an answer from APNs | Signing, delivery |
| E2: signing and cost | E1, and a sandbox-only Apple key. No real device token | That APNs accepts the JWT, token coordination, CPU | Delivery |
| E3: sandbox delivery | E2, a push-enabled App ID, a signed probe build and a test phone | An alert on a suspended phone | Production behavior |
| E4: production | All of this milestone, the finished feature, a production key and a distribution build | The gates of [04-release.md](04-release.md) | |

## Implementation plan

- [ ] Before each stage, obtain its authorization. Confirm the account's plan before E1: the same usage that fails
  with an error on Free is billed on Paid. Before E3, verify push capability, provisioning, the signed APS
  environment, topic and matching Apple team. Account for any Apple membership requirement separately from Worker
  usage. Stop if new spending would be required.
- [x] **E1.** From a temporary deployed Worker with fixed destinations and no secrets, send an alert request with no
  `authorization` header and an all-zero device token to the APNs sandbox and production hosts. Send it from every
  kind of handler the design would use: request, scheduled and Durable Object alarm. Expect APNs' own answer, a 403
  `MissingProviderToken` with an `apns-id`. Send at most 20 requests per host, because APNs may block a provider that
  reconnects repeatedly, and delete the Worker afterwards. Stop on a rejected fetch, protocol fallback, blocked
  egress or an answer that is not from APNs in any handler the design needs.
- [ ] **E2.** Prove Apple key import and ES256 signing with P-256 and SHA-256 in the deployed runtime. Verify JWT
  encoding, key ID, team issuer and clock against APNs: with the token still all zeros, the refusal must move from the
  provider token to the device token. Exercise concurrent isolates, cold starts and reused connections. Show how one
  coordinator keeps refresh within Apple's 20–60 minute window without relying on one isolate's memory.
- [ ] **E2.** Rotate and revoke the key. APNs ties a connection to the team and key of its first request and asks
  providers to close connections after a revocation, while a Worker has no documented control over the outbound
  connection. Record whether a connection reused by the platform causes `UnrelatedKeyIdInToken`,
  `InvalidProviderToken` or `TooManyProviderTokenUpdates`. Stop if rotation cannot be made reliable.
- [ ] **E2.** Measure CPU for enrollment, request authentication, replay checks, atomic storage, cold key import, JWT
  renewal, APNs submission and error handling. A deployed Worker cannot time its own phases, because its clocks
  advance only after I/O, and Workers Logs round CPU time down to whole milliseconds. Give each phase an entry of its
  own, read the invocation's CPU time from the platform and use production profiling where whole milliseconds are too
  coarse. Record sample size, median, p95, maximum and resource errors for cold, warm and burst traffic. Require
  headroom below 10 ms per invocation even on the expensive paths. Local timings are not evidence. Stop on overruns or
  unmeasurable risk.
- [ ] Recheck Free limits at evaluation and budget against each of them separately. Count other Workers, enrollment,
  refresh, revocation, events multiplied by recipients and attempts, invalid traffic and storage operations. Model
  peak fan-out and quota reset. Verify atomic replay protection, revocation and token coordination fit a Free-only store
  with hard stops. Reject any dependency that can silently incur usage charges.
- [ ] **E3.** With SSH down and the phone locked and suspended, submit one alert and observe it on the lock screen.
  Record APNs' acceptance and the on-device presentation separately. Repeat on cold and reused connections. Use a
  probe build kept off the release branch.
- [ ] Record each result in the form below, including failures and remaining uncertainty. On success, obtain
  confirmation and document the push trust boundary and operating cost in `docs/architecture.md` before enabling
  delivery. Keep SSH and local delivery available on every stop.

## Evidence record

One row per gate and stage. Write “not tested” rather than leaving a gate out, and never enter a local result against
an external stage.

| Field | Content |
|---|---|
| Gate and stage | The item above, and Local or E1–E4 |
| When and with what | UTC time, compatibility date, handler, APNs host, cold or reused |
| Expected and observed | Status and `reason`, or the error's kind when no answer came |
| Correlation | `apns-id`, shortened |
| Result | Pass, stop or not tested, with the sample size and what remains uncertain |

Leave out device tokens, JWTs, key and team IDs, account names, Worker URLs and device identifiers.

### E1 transport on 2026-12-26 (UTC)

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

## Notes for the developer

Documentation read on 2026-12-24; check it again at each stage.

- **HTTP/2 evidence is deployment-specific.** Apple requires it. Cloudflare's [Fetch API](https://developers.cloudflare.com/workers/runtime-apis/fetch/)
  does not say what a Worker negotiates. In [workerd issue 4841](https://github.com/cloudflare/workerd/issues/4841) a
  maintainer says that workerd has no HTTP/2 and that production “apparently” upgrades in Cloudflare's proxy. The
  issue's author reports that a deployed Worker reached APNs, while another user reported on 2026-12-01 that fetch
  from a deployed scheduled handler was rejected with no status. Local `wrangler dev` therefore cannot stand in for E1.
- **No documented fallback inside a Worker.** [`node:http2`](https://developers.cloudflare.com/workers/runtime-apis/nodejs/)
  is a non-functional stub, and the [TCP socket](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/)
  options include no protocol negotiation.
- **Free limits.** [Workers](https://developers.cloudflare.com/workers/platform/limits/): 100,000 requests a day across
  the account, 10 ms CPU, 50 external and 1,000 internal subrequests per invocation, six connections awaiting headers.
  [SQLite Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/): 100,000 requests,
  100,000 rows written, 5 million rows read and 13,000 GB-s a day, 5 GB stored. Deletes, index entries and alarms count
  as rows written, so writes may run out before requests.
- **Unsuitable for a hard guarantee.** [Workers KV](https://developers.cloudflare.com/kv/platform/pricing/) allows 1,000
  writes a day on Free. The [rate limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
  is approximate and counts per location.
- **Measuring.** [Performance and timers](https://developers.cloudflare.com/workers/runtime-apis/performance/) and
  [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/).
- **Apple.** [Connection](https://developer.apple.com/documentation/usernotifications/establishing-a-connection-to-apns),
  [requests](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns) and
  [provider authentication](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns).
- A local fake's answers come from Apple's documentation. Hold them to the redacted E1 and E2 records before a
  repository test relies on them (`docs/standards/tests.md`, “What a test asserts”).
- See `docs/architecture.md`, “How another machine gets in”.
