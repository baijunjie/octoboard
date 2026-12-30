# MCP device authority

The registry library holds the authoritative hostname, key and generation for each enrolled device. The isolated signer process uses that registry to authorize TLS handshake signatures for enrolled hostnames. The operator and verifier have separate handles to the same SQLite registry. Keep both handles and the database within the trusted authority boundary. The relay can route by the public binding while the device terminates the client TLS connection. The bridge and signer read the same private registry.

- [`src/management.rs`](src/management.rs) owns `Operator`. Use `create` for explicit provisioning and `open` for an existing database. Approve a specific key with `approve_enrollment` or `approve_replacement`, check its proof with `complete` and withdraw a binding with `revoke`.
- [`src/lib.rs`](src/lib.rs) owns `Verifier`. Open the existing registry and use `begin` for one tunnel or TLS authorization. Call `register_tunnel` or `authorize_tls` to consume the challenge and check the current binding.
- [`src/store.rs`](src/store.rs) owns SQLite initialization and active-binding lookup. The operator's `create` requires a new file. Both uses of `open` require an existing database in the original hostname zone.
- The local `octoboard-mcp-authority enroll` command in [`src/main.rs`](src/main.rs) approves the operator-supplied device public key. It keeps the pending approval in the process until a device proof arrives on stdin, then returns the public binding.

Keep the pending approval or request on the same server task and with the same handle until completion. Only its nonce crosses the wire. Each challenge expires and applies to the exact operation and payload. The verifier checks the active key and generation again inside the transaction that serializes with replacement and revocation. A TLS signing callback must be bounded and synchronous. Release its result after authorization returns successfully.

Use a trusted private directory for the database and its SQLite files. Restrict file permissions and inherited ACLs to trusted authority operators and processes. Move the registry offline by stopping its users, closing all connections and fencing the source. Move the latest authoritative database and reopen it in the same zone at the destination. Keep a single active copy. Old snapshots can lose revocations and retired keys. Replacement preserves the hostname and increments its generation. Retired and revoked keys remain recorded so enrollment cannot reuse them.

## TLS signer

- [`src/main.rs`](src/main.rs) contains the local registry provisioning, certificate check, renewal status and signing process entry points. The signing listener controls exchange admission and reports aggregate exchange counts and timing during the renewal check.
- [`src/tls/mod.rs`](src/tls/mod.rs) serves one bounded signing exchange over its own TLS channel. [`src/tls/transcript.rs`](src/tls/transcript.rs) checks the expected hostname, one-flight TLS profile and exact active certificate chain before the proof challenge.
- [`src/tls/identity.rs`](src/tls/identity.rs) validates and rotates the wildcard identity using the configured issuer roots. The channel and wildcard keys are separate and stay on the signer.
- [`deployment/renew.sh`](deployment/renew.sh) creates a local key and CSR, runs the configured issuer adapter and checks the candidate before replacing the active PEM. The adjacent systemd units schedule renewal. The issuer adapter receives the CSR.

The signer computes the transcript digest itself. The wildcard key signs only the server CertificateVerify for a verified transcript, with a matching challenge and an active device. It refuses raw digest requests, stale credentials and a proof for a superseded certificate. Established TLS sessions keep their traffic secrets on the device and continue without the signer.

## Verification bridge

[`src/bridge.rs`](src/bridge.rs) opens an outbound WSS link to the relay. The `bridge` entry point in [`src/main.rs`](src/main.rs) loads the registry, relay trust anchors and bridge credential. Enrollment and signing stay in their local components.

Each device proof binds to a fresh connection nonce and its pending registration. The bridge verifies the current binding after proof completion and again before allowing a stream. Directory notifications trigger reconciliation against SQLite. A definitive replacement or revocation retires the affected tunnel and its streams. A storage or watcher error drops the bridge link instead of reporting a permanent refusal. The relay drops dependent tunnels, which register again after the bridge recovers.

## Local build and checks

`pnpm --filter @octoboard/mcp-authority build` builds the process through the shared heavy-step guard. Renewal uses a POSIX shell, OpenSSL and an issuer adapter on the signer host. See `docs/mcp-signer.md` for operating instructions.

Run `pnpm test:rust --locked -p octoboard-mcp-authority` from the repository root. Its registry, loopback TLS and bridge suites exercise approval and replacement, revocation, transcript and certificate validation, channel verification, and storage failure handling.
