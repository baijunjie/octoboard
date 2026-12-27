# Connecting from another computer

> Goal: Let the macOS and Windows applications reach a paired computer directly, as the iOS app does.
> Completion criteria: Two isolated daemons pair and work in a remote window with no SSH configured on either side.

## Technical design

- [ ] Treat the connecting side as a client device, never as a phone. Record its kind (phone, tablet, computer or
      unknown) as self-reported display data. Trust, approval, rights and revocation are the same for every kind.
- [ ] Add a Direct route to saved remote devices beside SSH. Reuse the shared Rust core and the existing local
      loopback path of remote windows. Keep identity keys in platform storage, apart from SSH credentials.
- [ ] Pair by pasting the short-lived pairing link the target computer shows beside its QR. Never log it, save it or
      pass it in process arguments. Compare the matching code on both computers and approve on the target.

## Implementation plan

- [ ] Extend adding a remote device with both ways, Direct first and SSH as the alternative. Keep every SSH path and
      saved device unchanged. Let one saved device hold both routes, so a device saved over SSH can gain Direct without
      being added again. With both, try Direct first and offer SSH in one press when the computer cannot be reached.
      Also offer SSH when the service is limited or disabled. Never offer it to get past a trust failure.
      Ignore SSH details inside the invitation. A paired device can be renamed or given SSH details later.
      Check the protocol generation before opening a window. Offer an explicit SSH update for a paired
      computer running an older generation when SSH is configured. Keep a disconnected window open
      and retry with capped backoff until the connection returns or access ends.
- [ ] Cover reconnect, sleep and wake, revocation, identity mismatch, blocked UDP and an explicit switch to SSH.
      Hide launch, update and SSH-only actions on a Direct-only device.
- [ ] Test on macOS and Windows, including the firewall prompt, and between a desktop and a headless Linux host.

## Notes for the developer

Owns apps/desktop/src-tauri/src/remote/ and the Remote devices page in packages/ui/src/. Starts once the shared
contracts and the Rust core have landed. See docs/product/remote-daemons.md, docs/product/remote-devices-page.md,
docs/product/signing-in-to-remote-daemons.md and docs/standards/desktop-shell.md.
