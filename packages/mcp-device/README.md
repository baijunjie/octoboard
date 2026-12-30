# MCP device identity

The computer owns its Ed25519 device key. This crate defines the public `Binding` record and the shared proof format used by the computer and the private authority. Enrollment, replacement, tunnel registration and TLS authorization each have a distinct `Purpose`.

- [`src/key.rs`](src/key.rs) holds `DeviceKey`. Use `create` to establish an identity and `open` to recover that same identity on restart. `from_private_seed` loads the same identity when the caller, such as the daemon, reads the seed through its private credential storage. Callers receive the public key and proofs through `public_key` and `prove`.
- [`src/lib.rs`](src/lib.rs) defines the binding, shared enrollment zone validation and purpose-specific statements. `Purpose::verifies` checks possession of the key for that statement. The [authority](../../apps/mcp-authority/README.md) decides whether operations under a secure binding are authorized.

Choose the purpose from the local operation and bind the proof to its challenge and payload. A tunnel registration proof covers its connection identifier. A TLS authorization proof covers the digest of the exact handshake transcript computed locally by both sides.

Keep the key file in a trusted private directory. On Windows, restrict the directory's inherited ACL to the device account. Unix key opening requires a regular owner-only file and refuses a symlink at the key path. Creation preserves an existing file. A missing, unreadable or damaged key needs an explicit recovery decision.

## Outbound device tunnel

- [`src/relay.rs`](src/relay.rs) holds the authenticated WSS transport used by the device and the authority bridge. It owns origin validation, protocol pings and bounded writes.
- [`src/tunnel.rs`](src/tunnel.rs) owns device registration, reconnect status and multiplexing. `Tunnel::new` uses the device binding. `Tunnel::run` delivers admitted byte streams to the local caller, which hands them to the TLS endpoint with the same binding.

Use the local wake signal to replace the current exchange. A replacement or a refused registration waits for that signal. A lost link enters backoff and starts again with an empty stream set. Each stream has independent credit and cancellation. The relay and device test the same records in [`testdata/relay_cases.json`](testdata/relay_cases.json).

## Routed TLS endpoint

- [`src/tls/mod.rs`](src/tls/mod.rs) owns `Endpoint`. It accepts an already routed byte stream for the device binding and authenticates the signer using a separately configured name and trust store. `Endpoint::signing_failed` reports the last completed signing attempt for that endpoint to the daemon's status handler.
- [`src/channel.rs`](src/channel.rs) defines the device-to-signer exchange with bounded frames and one deadline. The stream remains at the device after the handshake.
- [`src/tls/capture.rs`](src/tls/capture.rs) records the exact first-flight transcript at rustls's hash boundary and forwards hash operations to ring. The pin to rustls 0.23.46 keeps the transcript snapshot and the signing callback in the same synchronous handshake step. Keep both inside the bounded worker and rerun the authority's loopback suite when changing the pin.

The endpoint accepts TLS 1.3 with X25519 and AES-128-GCM/SHA-256. The certificate signature uses ECDSA P-256/SHA-256, and HTTP/1.1 is the only ALPN it negotiates. It refuses a mismatched or missing hostname, incompatible ALPN and a handshake without an authorized signature on the first flight. The profile excludes HelloRetryRequest, session resumption and early data.

Run `pnpm test:rust --locked -p octoboard-mcp-device` from the repository root. Its tests cover key persistence, permissions, proof separation, WSS framing and stream lifecycle. The authority's loopback TLS suite exercises `Endpoint` with a test trust chain and the private signer.
