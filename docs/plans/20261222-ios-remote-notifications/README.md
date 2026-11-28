# Visible iOS notifications while Octoboard is suspended

A session can start waiting after iOS suspends the app and its SSH connection goes away. A connected client
cannot schedule a local notification for an event it never saw, and the same goes for the outcome of a scheduled
task's run. The goal is a visible alert on each enrolled phone, even when no client is connected. Delivery remains
best effort.

This plan covers push only and does not block the iOS release. Confirmation of the architecture remains open. A relay
for reaching a daemon without SSH is not planned. This proposal makes no change to the current phone build and grants
no permission to deploy.

## What is sent

The first version sends the four events the daemon's own notification settings choose, to enrolled installations only:

| Event | Daemon setting | Default | Tapping opens |
|---|---|---|---|
| A session starts waiting for the user | `notify_session_waiting` | on | that session |
| A scheduled task's run fails | `notify_scheduled_task_failed` | on | that task |
| A run's script ends with its condition not met | `notify_scheduled_task_condition_not_met` | off | that task |
| A run starts its session | `notify_scheduled_task_started` | off | that task |

The setting is read as the event happens, so a later change applies to later events only. The settings choose what
an enrolled installation is sent. They enroll nobody: a subscription always takes explicit consent on that phone for
that daemon.

Without a subscription everything stays as it is: the app announces waiting sessions and failed runs of connected
devices while it runs, whatever these four settings say (`docs/product/notification-settings.md`, “In the iOS app”).

## User experience

- Keep the existing local notifications and system permission entry. Explain the external recipients and the
  limited lock-screen preview before offering remote alerts for a specific saved daemon. Show whether access
  is denied, setup is pending, delivery is enabled, service is degraded or revocation is pending.
- After pairing, leaving the app must require no background connection. An event displays a generic alert for its
  kind, without revealing which session, task, project or device it is about. A session already visible in the
  foreground stays quiet.
- Tapping opens the session or task the event was about after unlock and SSH reconciliation. If the host is
  unreachable, keep the target available for retry. Explain a missing target without opening a different one.
- After a phone has been offline, promise no more than one alert however many events there were: APNs keeps a
  single undelivered notification per app. The state after reconnecting, not the alerts, says what is waiting.
- Let the owner stop delivery for one installation without affecting the others. Disconnecting, whether the
  connection drops or the user ends it, never unsubscribes; only revocation or expiry does. Say so before
  enrollment. Users who decline keep the current experience.

## Boundaries

The remote daemon initiates outbound HTTPS to a private Cloudflare Workers Free deployment. The Worker
submits an alert to Apple Push Notification service (APNs). Only the saved SSH path carries user actions and
live data. The daemon stays on loopback. A push grants no access. This avoids depending on silent wakeups,
a live SSH tunnel or a public daemon endpoint.

Keep the service optional for self-hosters. No shared public sender, embedded project credentials, paid
fallback or assumption that an independently signed app can use another operator's APNs identity.
A private deployment still exposes delivery metadata to Cloudflare and Apple.

## Authorization and evidence

This repository authorizes no external step. Whoever operates a deployment decides for their own accounts, outside the
repository, and that decision covers nobody else. The stages are in [01-feasibility.md](01-feasibility.md),
“Verification stages”.

Local development of every milestone may run beside the external stages, against fakes and with remote delivery off.
Local fakes can show that our own logic is right. They never pass a gate about Cloudflare, Apple or a device. Remote
delivery stays disabled until every gate in 01 and [04-release.md](04-release.md) passes and the owner approves.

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
