# Qualify the release and rehearse rollback

> Goal: qualify the approved deployment and decide when clients can ship.
> Completion criteria: record build, daemon and Worker versions, environment, expected and observed results,
> sanitized evidence and owner approval. Any failed gate keeps remote delivery disabled.

Every gate that names a phone, APNs or the deployed Worker belongs to stage E4 of
[01-feasibility.md](01-feasibility.md) and needs its own authorization. Record it in the form given there. A result
from a local fake or a simulated notification is recorded as local and leaves the gate open.

## Implementation plan

- [x] Add desktop release configuration, private automatic identities, explicit Worker admission
  modes and local quota tests. Default builds and the deployment template remain off.
- [x] Owner approved the open Free deployment at `https://push.octoboard.dev`, with 100 alerts per
  computer and installation and 2,000 attempts globally per UTC day. Enable explicit Worker modes.
  Record [local workerd costs](../../../apps/push-worker/README.md#local-measurements-and-capacity-estimate).
- [ ] Operator deploys, supplies secrets, checks off, drain and on, and verifies production routing.
- [ ] Measure the estimates in the Worker README with representative load and confirm registration,
  blocking, pause, UTC rollover and revocation against an authorized deployment.

- [ ] With separate authorization, test a physical phone in sandbox and again with the intended distribution
  build and production APNs identity. Lock and suspend the app, let SSH lapse, trigger a new wait with no
  connected client and observe a visible alert. Record acceptance and on-device presentation separately.
  Repeat with poor connectivity, Focus and permission denial. Document delayed or suppressed delivery. Apple's
  delivery log covers only the development environment, so production presentation is observed on the phone.
- [ ] For each of the four events, verify delivery with its daemon setting on and none with it off, that changing the
  setting affects later events only, and that tapping opens the matching session or task.
- [ ] Start several waits while the phone is offline, then bring it back. Record how many alerts appear, and
  require only the full current state once the app reconnects. An alert missing for one of the waits is not a failure.
- [ ] Verify foreground suppression for the visible session, one banner for another wait, background transition,
  cold launch from a tap, locked app, unavailable SSH, changed host key, deleted target and stale alert.
  Confirm that reconnect restores current state and badge without a burst of old alerts.
- [ ] Pair two phones to one daemon and one phone to two daemons. Reuse a session identifier across hosts.
  Verify exact routing, token replacement during an in-flight failure, offline removal, eventual expiry,
  reinstall and revocation of only one pairing. Verify no new sends after confirmed revocation,
  and that disconnecting, by the user or the network, leaves the subscription sending.
- [ ] Compare disabled, unsupported and mixed-version configurations to local-only behavior. Include waiting
  alerts, failed scheduled runs, silent started and skipped runs, system settings and badge clearing. Verify that a
  self-hosted installation with no Worker configured makes no push-service requests.
- [ ] Simulate exhausted account and storage quotas, replay floods and provider outages without consuming
  live quotas. Check bounded retries, recovery, unaffected SSH and daemon responsiveness. Inspect logs for
  sensitive values. Recheck the Free-only cost model and measured CPU with the final security checks enabled.
- [ ] Before opt-in rollout, document operator setup, limits, data deletion, key rotation and incident response.
  Rehearse disabling sends, stopping enrollment, revoking bindings and keys, purging retained records and
  returning to local notifications without requiring a new phone build. Verify outstanding alerts are harmless.
- [ ] Review the results with the owner. Block release on unresolved trust, billing, transport, privacy,
  duplicate delivery or routing failures. Require separate approval for expansion or client distribution.

## Notes for the developer

Use the existing iOS notification UI tests as the local baseline. A simulated notification exercises navigation
only. The suspended-device gate requires the entire provider path. See `docs/product/notification-settings.md`
and `docs/product/remote-devices-in-the-ios-app.md`.
