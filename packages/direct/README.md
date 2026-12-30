# Octoboard Direct

The daemon and desktop application use `octoboard-direct` as a Rust path dependency. Both roles run on Tokio with I/O and time enabled. `Computer` is the target and `Client` is the connecting device. Either desktop can be the client. The application-facing [client and bridge interfaces](../../contracts/direct/v1/bridge.md) require a separate decision and current daemon authorization.

## Trust boundary

For service-assisted introductions, the injected network supplies local STUN servers and a mailbox. The core derives the attempt binding and verifies admission, freshness, envelope signatures, pair MACs, pinned identities and proofs. Discovery and path selection share a 12-second deadline that includes system sleep. An internal STUN server may use a private address or a low port. Public peer candidates must satisfy the global unicast and port checks regardless of the STUN source.

The store loads a local Ed25519 PKCS#8 v2 identity with its public key and a trusted peer pin for reconnect. Missing pins fail closed. Never populate a trusted pin from an unverified introduction.

The identity proofs bind the ordered offers, including fresh challenges, temporary certificate hashes and direct candidates. The endpoints finish the proof exchange before sending UDP probes. The computer keeps its registration across attempts. Each public path reuses one socket for STUN, signed probes and mutual TLS. A computer behind the same public IPv4 address can offer an encrypted private endpoint for the [single-hop LAN path](../../contracts/direct/v1/README.md#optional-single-hop-lan-path). The LAN socket is separate and starts 100 ms ahead of public paths when available. Each path verifies at most 16 probes and admits at most four handshakes. A remote close or an invalid probe cannot establish an identity mismatch. A local TLS verification failure is reported only if all paths fail. Only the client selects a path. There is no relay or retry of application writes.

## Local introductions

[`src/offline/`](src/offline/) owns DNS-SD discovery and the TLS mailbox for
[local reconnects](../../contracts/direct/v1/README.md#local-introduction-for-saved-grants). The adapters are
[`desktop.rs`](src/offline/desktop.rs) for daemon and desktop mDNS and [`ios.rs`](src/offline/ios.rs) for iOS
Bonjour. [`lan.rs`](src/lan.rs) owns subnet checks and the single-hop UDP path shared with service-assisted
introductions.

- `Network::local_discovery` enables the local path for the standard `Rendezvous` network.
- `offline::Listener::bind` publishes the computer's service and opens its local TLS listener.
- `offline::Listener::accept` returns a room and its mailbox to the daemon for dispatch to the live grant.

## Native endpoints

Construct `DirectClient::new(store, network)` with an `Arc<dyn ClientStore>` and an `Arc<dyn Network>`. Use `Rendezvous::default()` for system-verified WSS and the local Cloudflare STUN policy. Offline `Client::inspect` records the scan deadline. After user confirmation give the exact same link to `pair` in a `SecretLink`. The store must check the existing target pin and durably spend the signed invitation digest before networking. Keep that digest through the supplied expiry, even for failed attempts. The in-process guard supplements this store.

A provisional client exposes the comparison code and a single wait for approval. Only the target can approve. The target creates a `computer::Registration` with `invite` or restores a protected `ComputerGrant` with `reconnect`. Keep the registration across attempts for replay tracking. Its `Authority` checks current permissions before path selection and commits the exact approved grant or a conditional update before the target sends its decision. Reserve the first client stream for that decision. Only after approval or a verified resume may the client open the other fifteen streams.

Each target has independent client identity and admission keys. Store the complete protected key record, including `grant_hash`. For reconnect, compare the exact previous grant and commit any version increase atomically before exposing a session. A missing or superseded grant must never be recreated. Wrap `Session::open` with `octoboard_direct::forward` at the HTTP or WebSocket boundary. Use `write_bounded` for individual writes. Both enforce a 12-second limit without progress. Read and write halves are independent. Use shutdown for FIN and reset for an aborted exchange.

An authenticated revoked decision closes the session and prevents further opens and dials for that grant in this process. Persist revocation in the wrapper. An offline device may see only an unreachable computer. A missing room, service refusal and an unauthenticated close cannot establish revocation. The process shares monotonic retry deadlines by origin and computer. Disabled responses apply across the origin. A daily limit starts at one target and applies across the origin after a second target corroborates it. Cap the remote pause at 25 hours. Honor the longer of service and local backoff and stop retrying a replaced registration until a deliberate network change or wake.

## Authorization and lifetime

If a reconnect write can outlive its caller, implement `Authority::committed_client_max` from the live grant under the commit lock. The next signed offer refreshes only the version floor. Keep the registration across mailbox changes so consumed attempts stay consumed. A cancelled writer that has yet to take that lock must abort.

Register the lifetime token against the grant **before** starting a dial. The client checks cancellation before SELECT. The computer rechecks authority before ACCEPT and again before committing the grant. To revoke, fence the grant and cancel every registered token, including attempts still in discovery, before waiting for durable deletion. Register and revoke under the same synchronization policy. Recheck permission at every application operation.

The daemon serializes registration across rooms. Allow at most five upgrades per ten seconds per source, including the pairing room. Consult `Network::retry_in` before restoration. When another registration replaces a room, wait for an explicit network transition or wake before restoring it. Existing application connections run independently.

The computer can open only the selection stream. It advertises zero client stream credit until it verifies SELECT and rechecks authorization. Keep the connection alive while using its streams. The client opens each bidirectional stream and the computer accepts it on the first write or FIN. A write reports the number of bytes accepted. Advance by that count. Use `finish` for a clean half-close. Resetting or dropping an unfinished writer aborts that direction. Use `stop` to abort a read. Cancellation or dropping the connection closes all streams. Redial with fresh proofs after interruption.

The caller must wipe the borrowed PKCS#8 input after loading an identity, including on error. The core wipes its decoded key pair, long-term signing key and temporary certificate DER key buffers on drop. The TLS provider's internal signing state and compiler-generated copies cannot be guaranteed to be erased.

The daemon applies `public_log_target` before events reach either log sink. Desktop integrations that install a subscriber must apply this filter independently of any verbose logging setting. Their fields can contain peer addresses. Keep identities, invitations, pins, candidates, proofs and channel contents out of logs.

## Local checks

From the repository root, run `pnpm test:rust -j 4 -p octoboard-direct --locked`. Tests use ephemeral identities, loopback STUN and in-memory signaling. Loopback candidates are accepted only in the unit test build. No daemon, user credentials or public service are needed.

### Manual check with the local Worker

Start the [local Worker](../../apps/direct-worker/README.md) on loopback with a fresh state directory and a test certificate for `direct.test`. In another terminal run the following command with that listener's port and the absolute path to the issuing test root in DER format.

```sh
pnpm --filter @octoboard/direct probe:worker wss://direct.test:8443 /absolute/path/to/test-root.der
```

Append `--lan` to test the [single-hop path](../../contracts/direct/v1/README.md#optional-single-hop-lan-path).
The two test STUN servers then advertise separate sinks. Pairing, reconnect and stream traffic can only succeed
through the encrypted local endpoint. Only this test build allows loopback as the LAN interface.

Append `--handoff` to rehearse a move and its return with the same local test origin. At each prompt, complete the rendezvous handoff, switch new connections to the active target and enter `resume`. The probe exchanges stream data on the existing QUIC connection and reconnects with the saved pairing after each switch. See `docs/worker-builds.md`, “Direct handoff”, for the target setup and transfer procedure.

The standalone runner maps only `direct.test` to loopback. It verifies the certificate name, chain and dates, waits out the initial quarantine, pairs two ephemeral peers, reconnects and checks stream data. It exits unsuccessfully on missing arguments or a failed check. Stop the Worker after the run. The runner uses a separate Rust test target without the unit test harness. Its extra trust and loopback candidates are unavailable in the product library, including builds with all features enabled.

## iOS archives

On macOS with Xcode and the pinned Rust toolchain, run from the repository root.

```sh
pnpm --filter @octoboard/direct targets:ios
pnpm --filter @octoboard/direct build:ios
```

The first command installs the three Rust standard library targets for this toolchain. The second reads the deployment target from `apps/ios/project.yml`, builds with the locked dependency graph and the `direct-ios` profile, strips debug and local symbols, combines only the simulator slices and verifies their architectures. It writes the following under `target/direct-ios/`.

- `OctoboardDirect.xcframework` contains `liboctoboard_direct.a` for arm64 iOS and arm64 plus x86_64 Simulator. Link statically without embedding. Archive size includes code the final link can discard.
- `licenses.tsv` lists the union of the three targets' normal dependencies by name, version and declared license expression, excluding build tools and procedural macros. `licenses.json` includes the license texts collected by the shared notices generator.

Each slice includes the `OctoboardDirect` Clang module from `include/octoboard_direct.h`. Packaging compares every exported `od_v1_*` name to this header. Swift owns durable replay protection, saved-pin checks and protected Keychain storage. Before calling pair, spend the digest atomically. Copy the terminal result before returning from the callback. Persist the grant and key record together before exposing a new or upgraded session. Close and release any unclaimed result. Follow the ownership rules in [bridge.md](../../contracts/direct/v1/bridge.md). The iOS profile keeps unwinding enabled so the bridge can catch panics at each ABI boundary and report an internal error. Do not enable Direct in a client from the archive alone.
