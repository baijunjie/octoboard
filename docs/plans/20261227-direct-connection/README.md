# Direct connection

Ship with desktop 0.3.0-beta.1 and the first TestFlight build. An authorized owner can enable Direct connection
in Settings → Access and pair a phone, a tablet or another computer without setting up SSH. SSH stays available to
all of them. Direct and SSH are two ways to connect, not a way for phones and a way for computers. Where the other
milestones say phone, read any connecting device. A rendezvous service introduces the endpoints.
The daemon and the device exchange application traffic directly. No TURN, server tunnel or fallback through push.

## Evidence and limits

On 27 December 2026 one iPhone 14 Pro Max and one Mac completed 16 authenticated Quinn echo attempts.
Five on the same Wi-Fi took 348–921 ms (median 494). Five on cellular took 763–1533 ms (median 924,
two IPv6 and three IPv4). Three before/after pairs account for the other six attempts. Reconnecting took
438 ms after cellular to Wi-Fi, 803 ms with both observations labelled cellular and 814 ms after unlocking.
Only one pair confirms a network change. These times end at the echo and exclude the user's wait.
This tested fresh connections, with no evidence for uninterrupted migration, background operation or
production daemon workloads. Earlier user-space simulations failed with strict symmetric mapping and filtering
at both ends and with UDP blocked. Neither condition, corporate networks nor unrelated Wi-Fi was tested
on the phone. Collect broader evidence during development. It is not a prerequisite for starting.

## Authority and existing paths

Direct starts off. Keep Allow remote access (SSH), Allow browser access and Direct independent.
Turning on Direct alone must never create an owner key or open a browser listener. Existing remote
windows show Access read-only and browsers omit it. Make **only Direct** manageable there for an
authenticated owner. Closing SSH or browser access from its own connection could strand its caller.
Changing Direct from either path leaves that path intact. Owners already control sessions that can
run commands as the daemon user. A local-only UI would impede them without containing that authority.

A stolen owner key can now establish durable access that outlives rotation. Treat this as a new risk.
Require confirmation, identify the initiating connection, alert every connected client and provide
independent revocation. Never infer operator identity from display names or a client-supplied role.

## Shortest path and exclusive ownership

Start the shared contract now. Immediately after its fixtures land, start **all five tracks** below
against those fixtures. No track waits for a wider field trial. Paths describe ownership, including
proposed new modules. The contract owner alone revises shared schemas, bindings and fixtures.

1. Shared contracts (closed)
2. [Worker](02-rendezvous.md) — proposed apps/direct-worker/ and its operator kit, independent of push.
3. [Rust core and daemon](03-transport.md) — proposed packages/direct/, Cargo.toml, Cargo.lock, apps/daemon/Cargo.toml and apps/daemon/src/{main.rs,server,state,store,platform} plus daemon packaging.
4. [iOS](04-ios.md) — apps/ios/ including OctoboardKit, project.yml, App/Info.plist, distribution scripts and store assets, excluding generated protocol files.
5. [Desktop and browser](05-access.md) — packages/ui/src/ settings, state consumers, translations and gallery, excluding generated protocol files.
6. [Owner CLI](06-cli.md) — apps/daemon/src/cli/, connection_details.rs under apps/daemon/src/ and CLI documentation.
7. [Integration and beta](07-beta.md) — release owner coordinates checks, shared CI, public docs, privacy and release material. Each track owns its tests and module docs.
8. [Connecting from another computer](08-desktop-client.md) — apps/desktop/src-tauri/src/remote/ and the Remote devices page, after the contracts and the Rust core.

Integrate local Worker and Rust peers first, then daemon authorization with CLI and Access against one
store, then iOS against that daemon. Combine on the same revision before signing. Disagreements return
to the contract owner. Keep incomplete paths unavailable in intermediate builds.

## Settled decisions

| Question | Decision and reason |
| --- | --- |
| One QR for both routes? | Use one scanner. Keep the shareable SSH code unchanged. This release emits null for the optional SSH field of every short-lived Direct invitation. Try Direct first. On desktop, ignore any SSH details in a pairing link. Offer a separately configured SSH route after a reachability failure, service limit or disabled service, always by explicit choice. A protocol generation mismatch can offer an SSH update. Replacing the public SSH code would leak a secret and break old scanners. |
| Can iOS manage pairing? | Show alerts and allow forgetting a local device. Defer management UI and deny delegation over Direct to avoid chains of trusted phones. An SSH phone sharing the same owner credential and ingress as desktop cannot be securely excluded by hiding a button. |
| How is a phone approved? | The computer shows the phone's name and a matching code. The owner approves with one press and types nothing. |
| What survives disabling? | Keep the roster available for offline revocation. Disconnect immediately, cancel invitations and disclose that turning it back on restores unrevoked devices. |
| Official discovery? | Separate Free Worker with configurable self-hosted WSS origin and Cloudflare STUN by default, as tested. Review operator and metadata disclosures before deployment. |
| How to label it? | No Beta label anywhere, by the owner's decision. Explain network limits and manual SSH recovery. Security gates remain mandatory. |
