# Authenticated transport and daemon

> Goal: Give both platforms the same authenticated direct byte streams.
> Completion criteria: Peers authenticate with signaling offline after discovery. Daemon permission, migration and revocation suites pass.

## Technical design

- [ ] Specify a versioned invitation with a computer-generated high-entropy secret, computer identity pin,
      service origin, independent room handle and short expiry. Keep the secret off the service, including URLs.
      Authenticate both roles, identity keys, fresh challenges, origin, candidates and transport fingerprints
      together. Require proof of possession and initiator confirmation of the same phone before granting access.
- [ ] Bind single use to a single pending exchange. Test racing scans, expiry, rejection, cancellation, restart,
      replay and secret disclosure. A copied image must never bypass owner approval. Compare a matching code on
      both screens. Use persistent mutual pins on reconnect. Never silently replace a trusted key.
- [ ] Use Quinn, rustls TLS 1.3 and maintained signing, randomness and certificate libraries. Verify both pins
      and signatures during handshake. Disable early application writes. Recheck current authorization on every
      connection and invalidate resumptions on revocation. Keep identity keys distinct from SSH and push keys.

## Implementation plan

- [ ] Define shared Rust peer, cancellation and bounded stream lifetimes, with injectable signaling and key storage.
      Check pinned toolchain, Tokio features, crypto backend, dependency licenses and reproducible builds.
- [ ] Race validated IPv4 and IPv6 paths. Reuse each UDP socket for STUN, coordinated probes and QUIC.
      Bound candidate scope, count, retries, time and amplification. Reject unrelated targets and relay paths.
- [ ] Test tampering, forged service replies, stale credentials, wrong-role and wrong-key peers, changed addresses,
      blocked UDP, cancellation and backpressure. Verify no plaintext or application frames at rendezvous.

- [ ] Persist host enablement, origin and roster through the daemon store under the
      [shared contract](../../../apps/daemon/PROTOCOL.md#direct-connection). Protect long-term keys with platform storage or owner-only
      files on headless hosts. Fail closed on missing keys, wrong ownership or corrupt state. Keep
      invitation state ephemeral. Test concurrent approval, late completion and restart.
- [ ] Apply the caller matrix to every entry point. Carry control, terminal and required HTTP streams
      through the existing dispatcher with per-device authority. Authenticate before dispatch. Bound work,
      keep network waits outside state locks and drain tasks on shutdown. Keep provider logic out.
- [ ] On revocation close all that device's streams, block new requests and invalidate pending handshakes
      without stopping sessions or other devices. On disable close all Direct channels and registration.
      Test offline revocation, re-enable, owner-key rotation and independent SSH/browser lifetimes.
- [ ] Qualify macOS, Windows and Linux server builds. Test local network consent on macOS, inbound UDP
      firewall prompts on macOS and Windows, deny/retry, IPv6-only and restricted server egress.
      Never silently change firewall rules. Validate service startup without a logged-in GUI.

## Notes for the developer

Shared Rust transport owns peer fixtures. Keep daemon state and Swift UI outside it.
See docs/standards/daemon.md, docs/standards/provider-neutral-core.md, docs/standards/daemon-processes-and-io.md and docs/standards/tests.md.
