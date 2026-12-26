# Deliver notification events and reconcile on iOS

> Goal: give each enrolled installation one opportunity to see each event its daemon's settings choose, and open what
> the event was about.
> Completion criteria: scripted event, connection and provider traces pass the cases below with no cross-device
> routing, replay of earlier events or duplicate banners in the controlled cases. Document ambiguous outcomes.

## Technical design

- [x] Cover the four events of [README.md](README.md), “What is sent”. Read the daemon setting once, as the event
  happens; an event it leaves out is never sent later, and turning it off afterwards does not withdraw one.
- [x] Emit a wait once, when the status the daemon publishes to clients enters waiting for the user, whether or
  not a client is connected. The stored status is not enough: an unanswered question set raises the hand only in
  what clients are shown, which is also what the iOS app's local notifications follow. Use the same status to
  recheck a wait.
- [x] Emit a run's event once, as the daemon records the run, by its outcome.
- [x] Assign a stable opaque ID to each occurrence: a later wait or another run gets a new one. Snapshot load,
  reconnect, restart, enrollment and permission restoration must never synthesize a fresh event.
- [x] Use a visible APNs alert with the matching topic, environment and a short expiry. Carry only the event's
  kind, its generic localized message and opaque identifiers for the binding and occurrence. The daemon resolves
  the occurrence to its session or task after reconnect, and keeps that mapping for a bounded time that outlasts
  the alert. Exclude names, paths, prompts, output, failure reasons, credentials and commands. Leave badge counts
  to the app's connected-device state.
- [x] Give each binding and occurrence one presentation path. For example, reserve remote delivery for enrolled
  bindings and use the foreground delegate to suppress the currently visible session. For an enrolled binding a
  setting that is off means no alert by either path. Keep local delivery exactly as it is for unenrolled hosts and
  unsupported peers. Agree on the path before sending, including during enrollment and disablement. A live socket
  alone cannot establish that iOS is active.
- [x] Share the occurrence ID across local observation, remote submission, retry and tap handling. Persist a
  bounded deduplication window covering expiry and retries. Coalesce repeat submissions for the same occurrence.
  A collapse ID cannot retract a visible alert. Never depend on suspended app code to suppress duplicates.

## Implementation plan

- [x] Decouple the bounded outbound queue from daemon state changes. Before every attempt recheck the binding
  generation, revocation, expiry and budget, and for a wait that it still stands. Discard resolved, superseded and
  stale work. Keep one recipient's failure isolated from the others.
- [x] Treat APNs success as acceptance only. On 410, retire only the affected token generation after checking
  the invalidation time. Quarantine invalid tokens or topic mismatches. Halt on provider authentication
  or configuration errors until corrected. Never loop on malformed requests.
- [x] Delay rate-limited sends with bounded backoff and jitter. Wait at least 15 minutes for APNs 5xx retries,
  dropping events that expire first. Distinguish definite pre-send failure from a timeout after submission.
  Treat an unknown outcome as potentially delivered and suppress blind resends and parallel local fallback.
  Schedule retries where they outlive the request: a Worker gets at most 30 seconds after it has answered.
- [x] Reserve capacity for revocation. On sustained failure, quota pressure or a hard limit, stop remote
  attempts, bound diagnostics and expose degraded status. Keep enrolled bindings remote-only during degradation. Resume on recovery without draining stale alerts. No polling from a suspended app.
- [x] Never read a missing alert as a missing wait. APNs keeps one undelivered notification per app, across all
  bindings, so several events while the phone is offline may surface as one alert or none. Reconcile from the
  snapshot after reconnecting and do not resend for the others.
- [x] On tap, defer through App Lock, validate the binding, select the saved device, respect SSH prompts and wait
  for a fresh snapshot. Open by the event's kind: a wait its session, a run its scheduled task. Resolve only the
  original target. Handle answered, archived, deleted, expired and removed targets safely. Ignore malformed routes
  and repeated taps. Never run an action from a payload.
- [x] Replay both event arrival orders, foreground transitions, a disconnect during handoff, a daemon restart,
  duplicate requests, two successive waits, two runs of one task, a setting changed around an event and each
  failure class with a fake clock and provider.

## Outstanding gates

- [ ] E2 and operator: confirm provider behavior, quotas, reserves and retry budgets with the deployed runtime.
- [ ] E3 and E4: observe sandbox and distribution delivery separately, including lock, suspension, termination,
  missed alerts, actual taps, revocation and restart. Service acceptance alone gives no evidence of display.
- [ ] Owner: approve the loss tradeoff before release. Any local fallback during degradation requires an agreed
  change of ownership for future events. The current contract keeps remote ownership until removal or expiry.

## Local evidence (2026-12-27)

The daemon's paused-clock tests exercise published waits (including unanswered questions), runs by outcome,
settings changes, stale attempts, replay, expiry, retries, pauses and restart. The iOS tests use a scripted
control link to exercise tap routing, lock and reconnect, local presentation and foreground suppression.
The Worker tests use a fake provider. These suites make no calls to APNs.

The owner's 2026-12-26 decision keeps local delivery during automatic enrollment, including silent registration
failures. After the daemon confirms activation, alternate addresses of the same verified SSH account share
remote delivery. iOS permission controls all computers together. There is no local-only option.

A single localized warning identifies all affected computers in General. Status reads on that page update
the warning without renewing a binding. The app tests cover the warning, permission loss and recovery.

The current contract keeps enrolled devices remote-only through degradation, accepting possible loss. An ambiguous
submission gets no local replacement. A missing reply can be retried with the same occurrence because the service
deduplicates it. The service's explicit `unknown` ends the attempt. The daemon freezes the recipients before publishing the event.
The shared [vector](../../../contracts/push/ownership.json) covers the tag used to recognize that assignment.
The app tests replay both orders across relaunch, an early foreground arrival, a late pre-activation frame,
an interrupted report and an offline wait seen again after revocation. The daemon tests cover successive waits,
separate runs of one task, broadcast overflow and a restart with the same wait.

### Loopback run

A dedicated Debug simulator connected through the acceptance SSH server to an isolated daemon.
The simulator used the app's push model with a synthetic registration callback. The daemon and
phone used HTTPS with a temporary CA restricted to the test build and simulator. The Worker module
ran in Node with a scratch store, temporary keys and a scripted provider. The harness forwarded
the provider payload unchanged through `simctl push`. The service accepted a failed run and a wait
in separate trials. Tapping their banners opened the expected task and session. The complete rerun
used three distinct sessions. Background and terminated alerts each opened the correct session.
The third appeared on the locked simulator with SSH down. Turning off Allow Notifications in iOS
revoked the binding. A fourth wait and a daemon restart left the count at three submissions.
These observations do not establish APNs acceptance or delivery.

## Notes for the developer

Reuse the daemon's published session status (`docs/product/session-statuses.md`,
`docs/product/questions-card.md`) and the iOS SystemNotifications delegate, waiting and run sinks, badge
calculation and navigation. Local notification request identifiers are generated per delivery and cannot
identify a wait across transports. See `docs/product/notification-settings.md`, `docs/structure/ios.md` and
[Apple's APNs response guidance](https://developer.apple.com/documentation/usernotifications/handling-notification-responses-from-apns).
