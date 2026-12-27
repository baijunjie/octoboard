# iOS devices

> Goal: Pair once and reach the same saved device over an authenticated direct stream.
> Completion criteria: Simulator fixtures exercise the full device flow and a device archive links the matching Rust core.

## Technical design

- [ ] Add a Direct route to the saved device model alongside SSH, with a stable peer identity and separate
      trust and credentials. Never merge by hostname or display name. Preserve existing SSH devices on upgrade.
- [ ] Use a versioned Rust FFI boundary with explicit buffer ownership, cancellation, error mapping and
      callback lifetimes. Keep secret keys device-only in Keychain. Handle locked and missing keys safely.

## Implementation plan

- [ ] Package matching device and simulator slices reproducibly with Swift Package Manager and XcodeGen.
      Check supported architectures and toolchains, audit transitive licenses, ship notices and compare
      stripped arm64 and thinned archive sizes to the SSH build. Include the new library in release checks.
- [ ] Dispatch existing SSH and new invitations through the same scanner. Show the target and service
      before contact. Compare codes, reject expired or substituted data and save only after approval.
      Keep manual SSH entry and host verification. Never send SSH credentials during a direct attempt.
- [ ] Distinguish offline, blocked or timed out, denied permission, revoked, incompatible and identity
      mismatch. Offer retry or explicit SSH for reachability failures. Stop on trust failures.
      Hide unsupported SSH-only launch, update and loopback actions on a Direct-only route.
- [ ] Handle pairing notices on every connected device. Exercise simultaneous devices, notification
      navigation, app lock, task suspension, network change and foreground recovery. Revalidate or redial,
      resync state and terminal history without replaying user writes. Make no background uptime promise.
      Check VoiceOver, Dynamic Type, iPad and translations.

## Notes for the developer

Reuse OctoboardTransport, OctoboardFeatures device screens and OctoboardSSH sign-in.
See docs/product/remote-devices-in-the-ios-app.md, docs/structure/ios.md and docs/standards/ios-ui.md.
