# Integration and beta release

> Goal: Ship Direct with desktop 0.3.0-beta.1 and the first TestFlight build.
> Completion criteria: Record passing gates on one release candidate, owner approvals and any coverage gaps.

## Required before beta

- [ ] Exercise the [caller matrix](../../../apps/daemon/PROTOCOL.md#caller-matrix) and
      [compatibility fixtures](../../../contracts/direct/v1/) against real endpoints. Recheck desktop
      release tags before shipping. If protocol 9, database 15 or configuration 6 has shipped, apply
      the released-version rules before changing it. Upgrade a 0.2.9
      database and configuration, verify existing devices and sessions, fresh install, default off and
      generation mismatch. Keep all old SSH and browser use cases passing.
- [ ] Block shipment on missing mutual identity proof, single-use expiry, replay resistance, explicit
      approval, authorization checks, revocation, abuse limits or metadata protection. Exercise a hostile
      service, copied QR, simultaneous claims, key replacement, replay after restart, active streams during
      revoke, quota exhaustion and emergency shutdown. Prove no relay and continued traffic after signaling loss.
- [ ] Obtain owner review of Access, browser and mobile screens before finalizing UI. Use fake QR data.
      Obtain separate approval before cloud deployment, account changes, signing, installation on named
      hardware, TestFlight upload and release. Confirm free-tier limits, owner controls and rollback.
- [ ] During development exercise a real paired daemon on Wi-Fi and cellular, terminal input/output,
      file transfer, switch and lock recovery. Record route, address family, phase, elapsed time and error
      without addresses or identifiers. Test denied permissions, blocked UDP and strict NAT in isolation.
      Report failures and demonstrate explicit SSH recovery. Broader sampling can continue after beta.
- [ ] Update website privacy policy, in-app disclosures, App Store Connect privacy answers and review
      notes for peer addresses, public STUN, rendezvous metadata, device identifiers, purpose, recipients,
      retention and self-hosting. Disclose that the operator reads signed offers and can link reconnections
      to the same computer by its persistent public key, even across rooms. Verify provider logs and actual collection before making privacy claims.
      Update localized iOS local network and camera purpose strings, review privacy manifests, encryption
      disclosures, desktop permissions, open-source notices and distribution checks.
- [ ] Update architecture, protocol, access and trust rules, device and CLI help, platform guides,
      troubleshooting, release notes and TestFlight instructions. Recommend replacing the multi-device
      “Connect with SSH” screenshot with a real localized build showing both choices. Keep SSH-specific
      imagery only when scoped to SSH. Never publish a usable invitation.
- [ ] Record release baselines and recovery steps. Rehearse service disablement and separate device
      revocation, preserve unrelated push and SSH operations and avoid downgrading migrated stores.

## After beta

- [ ] Expand coverage across carriers, unrelated Wi-Fi, authorized corporate networks, real symmetric NAT,
      IPv6-only and NAT64. Track success and timing by network, without extrapolating from the pilot.
- [ ] Optimize battery use, idle wakeups, reconnect latency and binary size after measuring the baseline.

## Notes for the developer

Use the release workflow and operator runbooks. See docs/ios-testflight.md,
docs/product/website-privacy.md and docs/standards/tests.md.
