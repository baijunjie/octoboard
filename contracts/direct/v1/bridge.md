# Direct v1 client interfaces

The daemon, desktop and iOS use the same peer protocol in [Direct v1](README.md). The management operations in the [daemon protocol](../../../apps/daemon/PROTOCOL.md#direct-connection) run on the target's authorized connection, never through a client bridge.

## Rust

The daemon and Tauri use `packages/direct` natively. The transport types are shared. In these signatures `BoxFuture<'a,T>` is a pinned, Send future with lifetime 'a and output T. Result uses the typed transport error. Neither the byte transport nor a successful TLS handshake grants application access.

The target creates a `computer::Registration` with `invite` or `reconnect` and calls `register(network, cancel)` and `accept`. Use one registration per room. The target's `Authority` checks the current grant at selection and again at commit. A pending `Comparison` can only finish with an explicit owner decision, cancellation or expiry. Only `ComputerSession` accepts application streams. An authenticated decision can carry a typed `CloseReason`.

The core owns admission, offer, MAC and proof verification on both paths. The injected `Network` supplies the WSS mailbox and local STUN policy. The computer mailbox reports support for the [encrypted LAN endpoint](README.md#optional-single-hop-lan-path) through `Mailbox::supports_lan()` only on an explicit `Direct-LAN: 1` upgrade response. The default is false. Key and candidate selection belong to the endpoints. A local continuous monotonic clock bounds each dial to 12 seconds including suspend. Keep a remote timestamp separate from that deadline.

The application-facing Rust surface for Tauri and the iOS bridge is the following. `ClientResult<T>` carries the failures below. The client owns its injected key store, signaling factory and STUN policy. `Session` wraps the selected connection after the decision, retaining the decision stream for closure. Test doubles implement the same traits. No desktop client needs a Swift runtime or C interface.

```rust
pub struct Target { pub name: String, pub origin: String, pub computer: [u8; 32], pub expires_at: i64, pub ssh: Option<String> }
pub struct Profile { pub name: String, pub kind: DeviceKind }
pub enum DeviceKind { Phone, Tablet, Computer, Unknown }
pub struct Grant {
    pub origin: String, pub computer: [u8; 32], pub device: [u8; 32], pub room: [u8; 32],
    pub version: u16, pub computer_max: u16, pub client_max: u16,
}
pub trait Client: Send + Sync {
    fn inspect(&self, uri: &str) -> ClientResult<Target>;
    fn pair(&self, uri: SecretLink, profile: Profile, cancel: CancellationToken)
        -> BoxFuture<'_, ClientResult<Box<dyn Provisional>>>;
    fn reconnect(&self, grant: Grant, cancel: CancellationToken) -> BoxFuture<'_, ClientResult<Box<dyn Session>>>;
}
pub trait Provisional: Send {
    fn code(&self) -> [u8; 6];
    fn wait_for_approval(self: Box<Self>, cancel: CancellationToken)
        -> BoxFuture<'static, ClientResult<(Grant, Box<dyn Session>)>>;
}
pub trait ClientStream: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin {
    fn reset(&mut self);
}
pub trait Session: Send + Sync {
    fn open(&self) -> BoxFuture<'_, ClientResult<Box<dyn ClientStream>>>;
    fn close(&self);
}
```

`SecretLink` owns the exact inspected string with redacted Debug and zeroization on drop. `inspect` is offline. Require the user's confirmation of the inspected target before pair, repeat validation on use, and check any saved pin. The client stream adapter maps write shutdown to FIN and read EOF to a clean end. Return a provisional handle with six ASCII digits only after the committed acknowledgment. Dropping it cancels the attempt. Only verified approval and successful persistence promote it to a session. Explicit approval is a target operation, never a callback result. Tauri keeps links and keys outside saved UI state and passes only authorized application bytes through its guarded remote-window loopback path. No generic TCP destination parameter exists. Loopback credentials, if any, terminate locally and must be stripped before the Direct stream.

At each Rust HTTP or socket boundary wrap the raw client stream once with `octoboard_direct::forward`. The daemon wraps incoming application streams at accept. For a single whole write use `write_bounded`. The adapter and `od_v1_write` reset the stream if the write makes no progress for 12 seconds. Each successful prefix restarts the limit. A completed read delivers its bytes even if cancellation races with completion.

## Retry policy

The Rust transport shares one monotonic retry deadline per target computer and service origin across calls, including separate `od_v1_*` operations. All rooms of a computer share the same jittered backoff. Honor HTTP `Retry-After` up to 25 hours. An explicit reopen or manual retry may clear the remote delay with `Network::reopened`. The local backoff remains in force. A disabled response blocks the whole origin for at least one hour. A daily limit reaching UTC midnight applies to the target first. A second distinct target reporting that daily limit at the same origin pauses the entire origin until reset. Before the deadline return the applicable existing availability error without network I/O or extra callback bytes. This state lasts for the process lifetime. Swift and desktop callers also bound their own attempts and back off when a target is offline. Never retry pairing automatically.

An authenticated `revoked` decision records the grant as revoked in the current process. Subsequent opens and reconnects return `Revoked` (ABI 10) without dialing. Persist that outcome in the wrapper so a restart cannot offer an SSH fallback for the revoked grant. Neither a transport close nor an HTTP refusal proves revocation. A device revoked while offline can learn the reason only if it reaches an authenticated computer. Otherwise report that the connection could not be established.

## Swift

Use the existing `OctoboardTransport.ByteChannel` contract for exactly one HTTP or WebSocket connection. The Swift wrapper supplies storage backed by device-only Keychain items. A test can supply a memory store and a fake session.

```swift
struct DirectTarget: Sendable {
  let name: String, origin: String, computer: Data, expiresAt: Int64, ssh: String?
}
struct DirectGrant: Sendable {
  let origin: String, computer: Data, device: Data, room: Data
  let version: UInt16, computerMax: UInt16, clientMax: UInt16
}
enum DirectDeviceKind: String, Sendable { case phone, tablet, computer, unknown }
protocol DirectClient: Sendable {
  func inspect(_ uri: String) async throws -> DirectTarget
  func pair(_ uri: String, name: String, kind: DirectDeviceKind) async throws -> any DirectProvisional
  // Only an explicit user retry passes true. All automatic attempts pass false.
  func reconnect(_ grant: DirectGrant, manualRetry: Bool) async throws -> any DirectSession
}
protocol DirectProvisional: AnyObject, Sendable {
  var code: String { get }
  func waitForApproval() async throws -> (DirectGrant, any DirectSession)
  func cancel()
}
protocol DirectSession: AnyObject, Sendable {
  func open() async throws -> any ByteChannel
  func close() async
}
protocol DirectKeyStore: Sendable {
  func load(for grant: DirectGrant) throws -> Data
  func save(_ keys: Data, for grant: DirectGrant) throws
  func delete(for grant: DirectGrant) throws
}
```

Each open yields an independent channel. Pull reads on demand with bounded buffering. A full queue suspends the producer or closes the stream, never drops or reorders a byte. Complete partial writes before returning. EOF finishes incoming normally. Map reset, failure and task cancellation to a thrown error. Closing, forgetting, locking or cancelling during a dial cancels pending calls and releases their handles. Never silently redial a write.

## C ABI for the Swift adapter

The binary exports exactly versioned symbol names. Check version 1 before any call. The first argument of the completion is the caller's context. A handle of zero always means absent. The process owns a single runtime. No exception or panic crosses the ABI.

```c
#include <stddef.h>
#include <stdint.h>
typedef uint64_t od_handle;
typedef struct { const uint8_t *ptr; size_t len; } od_bytes;
typedef void (*od_callback)(void *ctx, uint32_t event, uint32_t error, od_handle result, od_bytes bytes);
uint32_t od_v1_version(void);
od_handle od_v1_inspect(od_bytes uri, void *ctx, od_callback cb);
od_handle od_v1_pair(od_bytes uri, od_bytes profile, void *ctx, od_callback cb);
od_handle od_v1_wait_approval(od_handle provisional, void *ctx, od_callback cb);
od_handle od_v1_reopen(od_bytes grant, void *ctx, od_callback cb);
od_handle od_v1_reconnect(od_bytes grant, od_bytes keys, void *ctx, od_callback cb);
od_handle od_v1_open(od_handle session, void *ctx, od_callback cb);
od_handle od_v1_read(od_handle stream, uint32_t limit, void *ctx, od_callback cb);
od_handle od_v1_write(od_handle stream, od_bytes bytes, void *ctx, od_callback cb);
od_handle od_v1_finish(od_handle stream, void *ctx, od_callback cb);
void od_v1_cancel(od_handle operation);
void od_v1_close(od_handle provisional_session_or_stream);
void od_v1_release(od_handle handle);
```

- Input spans are borrowed only until return. Copy synchronously. Null is valid only at length zero. A submitting function returns a nonzero operation handle on acceptance, zero on invalid arguments or resource exhaustion with **no** callback. Keep context retained before calling. Callbacks may begin concurrently with return, never inline on the calling stack. Serialize per operation. Copy callback spans before returning, never free them. No callback after the terminal callback returns. Release context once at terminal completion or synchronous refusal. Zeroize secret copies. A handle carries a generation and type, so a stale handle cannot designate new work.
- Event 1 is reserved. Event 2 is the single terminal callback, including cancellation. A nonzero error has no result and empty bytes. Inspect returns UTF-8 JSON target with `name,origin,computer,expires_at,ssh`. Pair takes J(profile) and returns a provisional handle with six ASCII digits after committed. Only wait_approval may consume that provisional state, once. Even then the caller must release the handle. Wait returns a session handle and J({grant,keys}) only after authenticated approval. A cancelled or abandoned wait closes the attempt. Open rejects any provisional handle. Reconnect returns a session and no bytes for an unchanged grant. On a [signed version increase](README.md#version-negotiation) use the existing J({grant,keys}) result with updated maxima, selected version and recomputed grant_hash. The wrapper must atomically replace the still-live protected grant and keys before exposing the session. The Rust client performs the same update through its injected store.
- On a manual retry of a saved computer, submit `od_v1_reopen` with J(grant) and wait for success before reconnecting. It calls `Network::reopened` for that origin and computer. It returns zero result and empty bytes, makes no network request and does not clear local backoff or revocation. Automatic attempts must never call it.
- Grant is J({origin,computer,device,room,version,computer_max,client_max}) with base64url binary fields. Keys is J({identity,admission,grant_hash}). Both persistent keys are base64url of DER Ed25519 [PKCS#8 v2 with public key](https://docs.rs/ring/latest/ring/signature/struct.Ed25519KeyPair.html#method.generate_pkcs8) as generated by ring. No raw seed or PKCS#8 v1 for long-term keys. Only the one-use invitation admission seed uses the 32 raw bytes. grant_hash is base64url(H(F("grant", grant))). The protected store holds this entire Keys record, including the hash binding the computer pin and grant. Reconnect takes J(grant) and J(keys) as separate spans. Verify the digest, both embedded public keys and the identity-derived device ID before use. Neither private key enters UI or signaling. Save atomically on approval before exposing a session. On storage failure close and report keyUnavailable. Cap URI at 2048 bytes, profile, grant and keys at 1024 each and metadata results at 3072.
- Open returns one stream handle. Read limit and write input are 1–65536 bytes. A read completes with nonempty raw bytes or empty bytes at clean EOF. Write succeeds only after accepting the whole span in order. Finish sends FIN, preserving reads. At most one pending read and one pending write or finish per stream. No write after finish. Per connection at most 16 pending opens and 16 streams including reserved streams. Keep at most 4 simultaneous dials per process. No unbounded callback queue.
- Cancel and close are thread-safe, nonblocking and idempotent. Operation cancellation races to a single terminal outcome. A cancelled write resets its stream because a prefix may have been sent. Dropping an unclaimed successful result closes and releases it. Closing a session wakes its children. Release every operation after completion and every owned provisional, stream and session once after close. Release consumes the caller's reference, in-flight work holds its own through callback return. Never wait on the callback queue while closing.
- Error values are 0 success, 1 invalid, 2 incompatible, 3 offline, 4 unreachable or timed out, 5 local permission denied, 6 keyUnavailable, 7 mismatch (only the local verification failures defined in the [outcome table](README.md#outcomes)), 8 expired, 9 rejected, 10 revoked, 11 cancelled, 12 closed, 13 limit, 14 disabled, 15 internal. Unknown values stop with internal. Only 3 and 4 offer an explicit SSH alternative. Never infer revocation from an unsigned service response or give a timeout a specific NAT diagnosis.
