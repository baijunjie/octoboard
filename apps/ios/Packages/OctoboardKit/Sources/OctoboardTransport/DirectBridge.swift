import Foundation

#if os(iOS)
  import OctoboardDirect
#else
  import DirectHeaders
#endif

/// Keeping the ABI table injectable lets the simulator exercise completion before submission returns.
struct DirectABI: Sendable {
  static let chunkSize = 65_536
  typealias Context = UnsafeMutableRawPointer?
  typealias Start = @convention(c) (od_bytes, od_bytes, Context, od_callback?) -> UInt64
  typealias Open = @convention(c) (UInt64, Context, od_callback?) -> UInt64
  typealias Action = @convention(c) (UInt64) -> Void
  let version: @convention(c) () -> UInt32
  let inspect: @convention(c) (od_bytes, Context, od_callback?) -> UInt64
  let pair: Start
  let wait: Open
  let reopen: @convention(c) (od_bytes, Context, od_callback?) -> UInt64
  let reconnect: Start
  let open: Open
  let read: @convention(c) (UInt64, UInt32, Context, od_callback?) -> UInt64
  let write: @convention(c) (UInt64, od_bytes, Context, od_callback?) -> UInt64
  let finish: Open
  let cancel: Action
  let close: Action
  let release: Action

  #if os(iOS)
    static let live = Self(
      version: od_v1_version, inspect: od_v1_inspect, pair: od_v1_pair,
      wait: od_v1_wait_approval, reopen: od_v1_reopen, reconnect: od_v1_reconnect, open: od_v1_open, read: od_v1_read,
      write: od_v1_write, finish: od_v1_finish, cancel: od_v1_cancel, close: od_v1_close, release: od_v1_release)
  #endif
}

private final class OwnedHandle: Sendable {
  let abi: DirectABI
  let id: UInt64
  init(_ abi: DirectABI, _ id: UInt64) { self.abi = abi; self.id = id }
  func close() { abi.close(id) }
  deinit { close(); abi.release(id) }
}

private struct Reply: Sendable {
  let handle: OwnedHandle?
  let bytes: Data
  func owned() throws -> OwnedHandle {
    guard let handle else { throw DirectFailure.internalError }
    return handle
  }
}

private final class Submission: @unchecked Sendable {
  let abi: DirectABI
  private let lock = NSLock()
  private var operation: UInt64 = 0
  private var cancelled = false
  private let continuation: CheckedContinuation<Reply, any Error>
  init(_ abi: DirectABI, _ continuation: CheckedContinuation<Reply, any Error>) {
    self.abi = abi
    self.continuation = continuation
  }

  // Retaining the submission until both callback and cancellation handler are done keeps cancel
  // from using a released operation, even if completion races the submitting function's return.
  deinit { if operation != 0 { abi.release(operation) } }

  func cancel() {
    let id = lock.withLock {
      cancelled = true; return operation
    }
    if id != 0 { abi.cancel(id) }
  }

  func submit(_ start: (UnsafeMutableRawPointer, od_callback) -> UInt64) {
    let pointer = Unmanaged.passRetained(self).toOpaque()
    let id = start(pointer) { context, event, error, result, bytes in
      guard event == 2, let context else { return }
      let call = Unmanaged<Submission>.fromOpaque(context).takeRetainedValue()
      let handle = result == 0 ? nil : OwnedHandle(call.abi, result)
      guard error == 0 else { call.continuation.resume(throwing: DirectFailure(abi: error)); return }
      guard (0...DirectABI.chunkSize).contains(bytes.len), bytes.ptr != nil || bytes.len == 0 else {
        call.continuation.resume(throwing: DirectFailure.invalid)
        return
      }
      let data = bytes.ptr.map { Data(bytes: $0, count: bytes.len) } ?? Data()
      call.continuation.resume(returning: Reply(handle: handle, bytes: data))
    }
    guard id != 0 else {
      Unmanaged<Submission>.fromOpaque(pointer).release()
      continuation.resume(throwing: DirectFailure.internalError)
      return
    }
    if lock.withLock({
      operation = id; return cancelled
    }) {
      abi.cancel(id)
    }
  }
}

private final class PendingCall: @unchecked Sendable {
  private let lock = NSLock()
  private var submission: Submission?
  private var cancelled = false
  func run(_ abi: DirectABI, _ start: (UnsafeMutableRawPointer, od_callback) -> UInt64) async throws -> Reply {
    guard abi.version() == 1 else { throw DirectFailure.incompatible }
    let reply = try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        let call = Submission(abi, continuation)
        if lock.withLock({
          submission = call; return cancelled
        }) {
          continuation.resume(throwing: CancellationError())
        } else {
          call.submit(start)
        }
      }
    } onCancel: {
      let call = self.lock.withLock {
        self.cancelled = true; return self.submission
      }
      call?.cancel()
    }
    try Task.checkCancellation()
    return reply
  }
}

private extension Data {
  func span(_ body: (od_bytes) -> UInt64) -> UInt64 {
    withUnsafeBytes { buffer in
      body(od_bytes(ptr: buffer.bindMemory(to: UInt8.self).baseAddress, len: buffer.count))
    }
  }
}

private enum Wire {
  struct Keys: Codable { let identity: String, admission: String, grantHash: String }
  struct Approval: Decodable { let grant: DirectGrant, keys: Keys }
  struct Profile: Encodable { let name: String, kind: String }

  static func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
    let decoder = JSONDecoder()
    decoder.keyDecodingStrategy = .convertFromSnakeCase
    decoder.dataDecodingStrategy = .custom { try Data(direct: $0.singleValueContainer().decode(String.self)) }
    guard data.count <= 3072, let decoded = try? decoder.decode(type, from: data) else { throw DirectFailure.invalid }
    return decoded
  }

  static func encode<T: Encodable>(_ value: T) throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    encoder.keyEncodingStrategy = .convertToSnakeCase
    encoder.dataEncodingStrategy = .custom { data, encoder in
      var container = encoder.singleValueContainer()
      try container.encode(data.directString)
    }
    let bytes = try encoder.encode(value)
    guard bytes.count <= 1024 else { throw DirectFailure.invalid }
    return bytes
  }
}

public struct DirectBridge: DirectClient {
  let abi: DirectABI
  let store: any DirectKeyStore

  public static var available: DirectBridge? {
    #if os(iOS)
      DirectBridge(abi: .live, store: DirectKeychain.shared)
    #else
      nil
    #endif
  }

  public func inspect(_ uri: String) async throws -> DirectTarget {
    guard uri.utf8.count <= DirectInvitation.maxBytes else { throw DirectFailure.invalid }
    let reply = try await PendingCall().run(abi) { ctx, cb in Data(uri.utf8).span { abi.inspect($0, ctx, cb) } }
    return try Wire.decode(DirectTarget.self, reply.bytes)
  }

  public func pair(_ uri: String, name: String, kind: DirectDeviceKind) async throws -> any DirectProvisional {
    guard uri.utf8.count <= DirectInvitation.maxBytes else { throw DirectFailure.invalid }
    let profile = try Wire.encode(Wire.Profile(name: name, kind: kind.rawValue))
    let reply = try await PendingCall().run(abi) { ctx, cb in
      Data(uri.utf8).span { link in profile.span { abi.pair(link, $0, ctx, cb) } }
    }
    guard reply.bytes.count == 6, reply.bytes.allSatisfy({ (48...57).contains($0) }) else {
      throw DirectFailure.invalid
    }
    return try ApprovalWait(handle: reply.owned(), code: String(decoding: reply.bytes, as: UTF8.self), store: store)
  }

  public func reconnect(_ grant: DirectGrant, manualRetry: Bool = false) async throws -> any DirectSession {
    let current = try store.current(grant)
    guard grant.matches(current), current.valid else { throw DirectFailure.mismatch }
    var keys = try store.load(for: current)
    defer { keys.resetBytes(in: keys.startIndex..<keys.endIndex) }
    guard (1...1024).contains(keys.count) else { throw DirectFailure.keyUnavailable }
    let data = try Wire.encode(current)
    let trust = SessionTrust(store: store, grant: current)
    if manualRetry {
      let reopened = try await trust.perform {
        try await PendingCall().run(abi) { ctx, cb in
          data.span { abi.reopen($0, ctx, cb) }
        }
      }
      guard reopened.handle == nil, reopened.bytes.isEmpty else { throw DirectFailure.invalid }
      try Task.checkCancellation()
      guard try store.current(grant) == current else { throw DirectFailure.keyUnavailable }
    }
    let reply = try await trust.perform {
      try await PendingCall().run(abi) { ctx, cb in
        data.span { pin in keys.span { abi.reconnect(pin, $0, ctx, cb) } }
      }
    }
    let handle = try reply.owned()
    if !reply.bytes.isEmpty {
      let update = try Wire.decode(Wire.Approval.self, reply.bytes)
      guard current.matches(update.grant) else { throw DirectFailure.mismatch }
      try store.replace(current, with: update.grant, keys: Wire.encode(update.keys))
    } else if try store.current(grant) != current {
      throw DirectFailure.keyUnavailable
    }
    try Task.checkCancellation()
    return BridgeSession(handle, trust: trust)
  }
}

private final class ApprovalWait: DirectProvisional {
  let handle: OwnedHandle
  let code: String
  let store: any DirectKeyStore
  init(handle: OwnedHandle, code: String, store: any DirectKeyStore) {
    self.handle = handle
    self.code = code
    self.store = store
  }
  func cancel() { handle.close() }
  func waitForApproval() async throws -> (DirectGrant, any DirectSession) {
    let reply = try await PendingCall().run(handle.abi) { handle.abi.wait(handle.id, $0, $1) }
    let approval = try Wire.decode(Wire.Approval.self, reply.bytes)
    try Task.checkCancellation()
    let session = try BridgeSession(reply.owned(), trust: SessionTrust(store: store, grant: approval.grant))
    try store.save(Wire.encode(approval.keys), for: approval.grant)
    return (approval.grant, session)
  }
}

private struct SessionTrust: Sendable {
  let store: any DirectKeyStore
  let grant: DirectGrant

  func perform<T>(_ operation: () async throws -> T) async throws -> T {
    do { return try await operation() } catch DirectFailure.revoked {
      do { try store.revoke(grant) } catch {
        // A locked Keychain can reject the marker. Preserve the authenticated result while retrying.
        Task.detached {
          for attempt in 0..<5 {
            try? await Task.sleep(for: Backoff.delay(afterFailures: attempt))
            if (try? store.revoke(grant)) != nil { return }
          }
        }
      }
      throw DirectFailure.revoked
    }
  }
}

private final class BridgeSession: DirectSession {
  let handle: OwnedHandle
  let trust: SessionTrust
  init(_ handle: OwnedHandle, trust: SessionTrust) { self.handle = handle; self.trust = trust }
  func close() async { handle.close() }
  func open() async throws -> any DirectStream {
    let reply = try await trust.perform {
      try await PendingCall().run(handle.abi) { handle.abi.open(handle.id, $0, $1) }
    }
    return try BridgeChannel(reply.owned(), trust: trust)
  }
}

/// A cancelled native read may already have consumed bytes. Never resume a partial frame.
actor DirectReader {
  private let read: @Sendable () async throws -> Data
  private let close: @Sendable () -> Void
  private var reading = false
  private var ended = false

  init(read: @escaping @Sendable () async throws -> Data, close: @escaping @Sendable () -> Void) {
    self.read = read
    self.close = close
  }

  func next() async throws -> Data? {
    guard !ended else { return nil }
    guard !reading else { ended = true; close(); throw DirectFailure.closed }
    reading = true
    defer { reading = false }
    do {
      try Task.checkCancellation()
      let data = try await read()
      try Task.checkCancellation()
      guard !ended, !data.isEmpty else { ended = true; return nil }
      return data
    } catch {
      if !ended { ended = true; close() }
      throw error
    }
  }
}

private actor BridgeChannel: DirectStream {
  let handle: OwnedHandle
  let incoming: AsyncThrowingStream<Data, any Error>
  let trust: SessionTrust
  private var writing = false
  private var waiting: [CheckedContinuation<Void, Never>] = []
  init(_ handle: OwnedHandle, trust: SessionTrust) {
    self.handle = handle
    self.trust = trust
    let reader = DirectReader(
      read: {
        try await trust.perform {
          try await PendingCall().run(handle.abi) { handle.abi.read(handle.id, UInt32(DirectABI.chunkSize), $0, $1) }
            .bytes
        }
      }, close: { handle.close() })
    incoming = AsyncThrowingStream(unfolding: { try await reader.next() })
  }
  func close() async { handle.close() }
  func finishWriting() async throws {
    let handle = handle
    _ = try await trust.perform { @Sendable in
      try await PendingCall().run(handle.abi) { handle.abi.finish(handle.id, $0, $1) }
    }
  }

  func write(_ data: Data) async throws {
    // A pong must not interleave with a frame that spans several native writes.
    if writing {
      guard waiting.count < 16 else { handle.close(); throw DirectFailure.limit }
      await withCheckedContinuation { waiting.append($0) }
    }
    writing = true
    defer {
      if waiting.isEmpty { writing = false } else { waiting.removeFirst().resume() }
    }
    try Task.checkCancellation()
    do {
      for start in stride(from: data.startIndex, to: data.endIndex, by: DirectABI.chunkSize) {
        let chunk = data[start..<min(data.endIndex, start + DirectABI.chunkSize)]
        let handle = handle
        _ = try await trust.perform { @Sendable in
          try await PendingCall().run(handle.abi) { ctx, cb in
            chunk.span { handle.abi.write(handle.id, $0, ctx, cb) }
          }
        }
      }
    } catch {
      handle.close()
      throw error
    }
  }
}
