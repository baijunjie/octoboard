# Authorize and revoke private subscriptions

> Goal: bind one authorized daemon to one installation with iOS notification permission at a time.
> Completion criteria: using a fake sender, demonstrate independent enrollment, replacement and revocation
> across two phones and two daemons. Unauthorized operations must produce zero sends and no binding changes.

## Technical design

- [x] Require explicit open or allowlist admission. Bind an expiring, single-use pairing grant to the
  authenticated SSH session's daemon identity, intended installation, Worker origin, topic and environment.
  Require proof of possession from the installation. Under the owner's 2026-12-26 decision, automatically enroll
  on connection with system permission and an exact build-approved service match. A daemon can introduce no
  new address. A copied URL or APNs token alone
  must confer no authority. Reject a changed SSH identity until the owner verifies it again.
- [x] Separate enrollment, send and revocation authority. Authenticate the operation, destination binding,
  body, timestamp and unique request ID together. Atomically consume grants and reject stale or repeated
  requests across isolates. Retries use fresh authentication and retain the logical event ID.
- [x] Resolve recipients from active bindings only. Accept a bounded set of event types and sizes. Fix the
  APNs hosts, topic and alert templates at the service. Reject arbitrary tokens on send, custom text,
  redirects and caller-supplied destinations. Limit traffic before expensive work and by daemon, installation
  and deployment after authentication. Fail closed when authorization state is unavailable.
- [x] Require a Worker secret for the APNs signing key. Use separate, revocable credentials
  for daemon and installation, protected by owner-only storage and iOS Keychain respectively. Keep SSH keys,
  daemon owner keys and session contents off the service. Document rotation and emergency invalidation.
- [x] Store only opaque binding IDs, protected device tokens, environment, topic, generation, expiry and
  necessary authorization and deduplication state. Limit operator access. Document that the Worker can see
  tokens and send alerts, Cloudflare processes requests and Apple sees the payload and destination.
  Exclude tokens, headers, routes, request bodies and APNs device paths from logs, traces and error reports.
  Set deletion deadlines for inactive records and replay markers. Backup retention requires operator approval.

## Implementation plan

- [x] Re-register with APNs at every launch for opted-in installations and take the token from that registration.
  Never write it to the phone's storage, Keychain included, or to a log; name a binding by its opaque ID, also in a
  pending revocation. The service holds the only stored copy. Recheck permission on foreground entry.
  On registration success refresh every relevant binding, replacing the previous generation atomically.
  Reject late updates and stale invalidation responses. Retry registration quietly under the 2026-12-26 decision. Only service degradation shows a warning.
- [x] Keep a subscription through a lost or closed SSH connection. Only revocation or expiry ends it.
- [x] Support per-binding removal from either side and operator revocation for a lost phone or compromised
  daemon. Stop new dispatches on confirmed revocation, invalidate queued work and erase unused tokens.
  Preserve unrelated bindings. Disclose that already submitted alerts may still arrive.
- [x] On offline removal or permission loss, stop local presentation where possible, retain a minimal pending
  revocation, retry when reachable and expire unrenewed grants server-side. Never claim remote removal before
  confirmation or expiry. Require a new eligible connection after removal. Test lost installation credentials locally. Reinstall and restore on signed builds belong to E4.
- [x] Verify wrong origin, topic, environment, swapped recipients, altered body, expired grant, replay,
  concurrent redemption, credential rotation, storage failure and rate exhaustion with isolated fixtures.
  Inspect retained data and sanitized diagnostics after removal.

## Outstanding gates

Checks above refer to local behavior and configuration requirements. A real deployment still needs these checks.

- [ ] E2 and operator: provision and rotate the provider key, measure the limits, restrict administrative access,
  disable sensitive diagnostics and approve processing, backup retention and deletion deadlines.
- [ ] E3: confirm sandbox registration, refresh, permission loss and revocation against the deployed service.
- [ ] E4: exercise reinstall, restore, lost-device removal and credential replacement on distribution builds.
  Exercise the daemon on Windows. Local review covered private-file and reparse-point checks, private replacement
  and the shared HTTPS path. Neither MSVC target was built here. The cross toolchain and SDK were unavailable.

## Local evidence (2026-12-27)

The app tests cover permission before and after connection, revocation on permission loss, restoration on
reconnection, aliases, mismatched services, older daemons and registration failure. There is no per-device
mute or local-only preference. The owner's decision supersedes the earlier per-device prompt.

The Worker tests use an in-memory store and a scripted provider. They exercise two installations and two daemons,
replacement, revocation, replay, budgets, signatures, token invalidation and storage failures. The daemon's
`coordinator::remote_push` tests use a fake transport and a private scratch directory. Absent operator and build settings,
invalid JSON or missing key gives no capability, no pairing request and no ledger. An unredeemed grant cannot
replace an active binding. The app tests use generated control frames, fake registration, temporary keys and
scripted service replies. See [delivery](03-delivery.md) for the separate loopback check. They do not qualify a deployment, a signing profile,
an actual device or operator retention policy.

## Notes for the developer

Reuse saved-device host verification and the existing SSH connection. Keep protocol changes compatible with
peers that lack enrollment support. See `docs/product/who-can-reach-the-daemon.md`,
`docs/product/remote-devices-in-the-ios-app.md`, `docs/standards/protocol-and-contracts.md` and
[Apple's registration guidance](https://developer.apple.com/documentation/usernotifications/registering-your-app-with-apns).
