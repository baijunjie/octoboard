# Visible iOS notifications while Octoboard is suspended

A session can start waiting after iOS suspends the app and its SSH connection goes away. A connected client
cannot schedule a local notification for an event it never saw, and the same goes for the outcome of a scheduled
task's run. The goal is a visible alert on each enrolled phone, even when no client is connected. Delivery remains
best effort.

The 0.3.0 desktop beta and TestFlight companion target open registration. Registration requires a signed
pair and installation enrollment. No operator key list is required for the official service. Self-hosted
deployments can require one. Both clients default off. Delivery remains subject to qualification and
separate release authorization. See [TestFlight settings](../../ios-testflight.md) and the
[Worker limits and unmeasured capacity estimate](../../../apps/push-worker/README.md#limits).

## What is sent

The first version sends the four events the daemon's own notification settings choose, to enrolled installations only:

| Event | Daemon setting | Default | Tapping opens |
|---|---|---|---|
| A session starts waiting for the user | `notify_session_waiting` | on | that session |
| A scheduled task's run fails | `notify_scheduled_task_failed` | on | that task |
| A run's script ends with its condition not met | `notify_scheduled_task_condition_not_met` | off | that task |
| A run starts its session | `notify_scheduled_task_started` | off | that task |

The setting is read as the event happens, so a later change applies to later events only. The settings choose what
an enrolled installation is sent. They cannot authorize enrollment.

**Owner decision, 2026-12-26.** Follow iOS notification permission. A connected daemon must name the exact
origin, topic and environment approved by the build. The app enrolls automatically when permission allows.
This removes the choice to mute just one computer on the phone or to keep only local alerts. Push grants no
access to a computer. The owner subsequently approved the production Worker deployment. Client rollout remains gated.

Without a subscription everything stays as it is: the app announces waiting sessions and failed runs of connected
devices while it runs, whatever these four settings say (`docs/product/notification-settings.md`, “In the iOS app”).

## User experience

- Only Settings > General > Notifications can ask for notification permission. Keep Language and Notifications
  together. Show one short footer naming affected computers only while permission allows and delivery is impaired.
  Keep the explanation of recipients and data in the product and operator documentation.
- After pairing, leaving the app must require no background connection. An event displays a generic alert for its
  kind, without revealing which session, task, project or device it is about. A session already visible in the
  foreground stays quiet.
- Tapping opens the session or task the event was about after unlock and SSH reconciliation. If the host is
  unreachable, keep the target available for retry. Explain a missing target without opening a different one.
- After a phone has been offline, promise no more than one alert however many events there were: APNs keeps a
  single undelivered notification per app. The state after reconnecting, not the alerts, says what is waiting.
- Turning off system notifications revokes every binding on that installation. Retry offline revocations.
  Permission restoration allows enrollment on each computer's next connection. Disconnecting preserves it.

## Boundaries

The remote daemon initiates outbound HTTPS to a Cloudflare Workers Free deployment. The Worker
submits an alert to Apple Push Notification service (APNs). Only the saved SSH path carries user actions and
live data. The daemon stays on loopback. A push grants no access. This avoids depending on silent wakeups,
a live SSH tunnel or a public daemon endpoint.

Keep the service optional for self-hosters. No shared public sender, embedded project credentials, paid
fallback or assumption that an independently signed app can use another operator's APNs identity.
A deployment exposes delivery metadata to Cloudflare and Apple.

## Authorization and evidence

This repository authorizes no external step. Whoever operates a deployment decides for their own accounts, outside the
repository, and that decision covers nobody else. The stages are in [01-feasibility.md](01-feasibility.md),
“Verification stages”.

Local development of every milestone may run beside the external stages, against fakes and with remote delivery off.
Local fakes can show that our own logic is right. They never pass a gate about Cloudflare, Apple or a device. Public client
rollout waits until every gate in 01 and [04-release.md](04-release.md) passes and the owner approves.

## Milestones

1. [Prove transport, signing and cost feasibility](01-feasibility.md)
2. [Authorize and revoke private subscriptions](02-subscriptions.md)
3. [Deliver notification events and reconcile on iOS](03-delivery.md)
4. [Qualify the release and rehearse rollback](04-release.md)

## Open

- Before each stage, confirm the operator and what that stage uses: the test Cloudflare account and that it is on the
  Free plan, then the sandbox key and Apple signing team, then the distribution environments.
- Before any real event or device token leaves a machine, confirm who may administer enrollment and whether the
  proposed external processing and retention are acceptable.
- Approve the state store, expiry and retry budgets, capacity reserve and acceptable loss versus duplicate risk
  from the evidence in [01-feasibility.md](01-feasibility.md). If the route fails, return for a new decision.
