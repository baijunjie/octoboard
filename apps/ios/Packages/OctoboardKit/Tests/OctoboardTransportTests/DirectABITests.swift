import Foundation
import OctoboardTestSupport
import Testing

@testable import OctoboardTransport

#if os(iOS)
  import OctoboardDirect
#else
  import DirectHeaders
#endif

private let primary = DirectGrant(
  origin: "wss://direct.example.org", computer: Data(repeating: 1, count: 32),
  device: Data(repeating: 2, count: 32), room: Data(repeating: 3, count: 32), version: 1, computerMax: 1, clientMax: 1)

/// C function pointers cannot capture a test instance. Only this serialized suite uses the table.
private final class Calls: @unchecked Sendable, DirectKeyStore {
  static let shared = Calls()
  let lock = NSLock()
  struct State {
    var pending: (() -> Void)?
    var cancels: [UInt64] = []
    var releases: [UInt64] = []
    var chunks: [Int] = []
    var finishedStreams: [UInt64] = []
    var grant = primary
    var revoked = false
    var failedMarker = false
    var hold = false
    var reopenError: UInt32 = 0
    var reopened: [Data] = []
    var dialed: [Data] = []
  }
  private var state = State()
  func change<T>(_ body: (inout State) -> T) -> T { lock.withLock { body(&state) } }
  func prune(keeping: Set<Data>) throws {}
  func load(for grant: DirectGrant) throws -> Data { Data([1]) }
  func save(_ keys: Data, for grant: DirectGrant) throws { Issue.record("Unexpected new grant") }
  func delete(for grant: DirectGrant) throws {}
  func current(_ grant: DirectGrant) throws -> DirectGrant { change { $0.grant } }
  func revoke(_ grant: DirectGrant) throws {
    if change({ state in
      if !state.failedMarker { state.failedMarker = true; return false }
      state.revoked = true
      return true
    }) == false {
      throw DirectFailure.keyUnavailable
    }
  }
  func replace(_ previous: DirectGrant, with grant: DirectGrant, keys: Data) throws {
    #expect(previous == primary)
    #expect(!keys.isEmpty)
    change { $0.grant = grant }
  }

  static let table = DirectABI(
    version: { 1 }, inspect: { _, _, _ in 0 }, pair: { _, _, _, _ in 0 }, wait: { _, _, _ in 0 },
    reopen: { grant, ctx, cb in
      let error = Calls.shared.change { state in
        state.reopened.append(grant.ptr.map { Data(bytes: $0, count: grant.len) } ?? Data())
        return state.reopenError
      }
      cb?(ctx, 2, error, 0, od_bytes())
      return 5
    },
    reconnect: { grant, _, ctx, cb in
      Calls.shared.change { $0.dialed.append(grant.ptr.map { Data(bytes: $0, count: grant.len) } ?? Data()) }
      let complete = {
        let value = """
          {"grant":{"origin":"wss://direct.example.org","computer":"\(primary.computer.directString)","device":"\(primary.device.directString)","room":"\(primary.room.directString)","version":1,"computer_max":2,"client_max":1},"keys":{"identity":"a","admission":"b","grant_hash":"c"}}
          """
        Data(value.utf8).withUnsafeBytes { raw in
          cb?(ctx, 2, 0, 100, od_bytes(ptr: raw.bindMemory(to: UInt8.self).baseAddress, len: raw.count))
        }
      }
      if Calls.shared.change({ $0.hold }) { Calls.shared.change { $0.pending = complete } } else { complete() }
      return 1
    },
    open: { _, ctx, cb in
      cb?(ctx, 2, 0, 101, od_bytes()); return 2
    },
    read: { _, _, ctx, cb in
      cb?(ctx, 2, 10, 0, od_bytes()); return 3
    },
    write: { _, bytes, ctx, cb in
      Calls.shared.change { $0.chunks.append(bytes.len) }
      cb?(ctx, 2, 0, 0, od_bytes())
      return 4
    },
    finish: { stream, ctx, cb in
      Calls.shared.change { $0.finishedStreams.append(stream) }
      cb?(ctx, 2, 0, 0, od_bytes())
      return 6
    },
    cancel: { id in Calls.shared.change { $0.cancels.append(id) } },
    close: { _ in },
    release: { id in Calls.shared.change { $0.releases.append(id) } })
}

@Suite(.serialized, .timeLimit(.minutes(1))) struct DirectABITests {
  private let calls = Calls.shared
  private let bridge = DirectBridge(abi: Calls.table, store: Calls.shared)

  @Test func onlyManualRetriesReopenWithTheSameGrantAndReleaseTheOperation() async throws {
    calls.change { $0 = Calls.State() }
    let session = try await bridge.reconnect(primary, manualRetry: true)
    let state = calls.change { $0 }
    #expect(state.reopened.count == 1)
    #expect(state.reopened == state.dialed)
    #expect(state.releases.filter { $0 == 5 }.count == 1)
    await session.close()
  }

  @Test func aRefusedReopenDoesNotDial() async {
    calls.change {
      $0 = Calls.State()
      $0.reopenError = DirectFailure.offline.rawValue
    }
    await #expect(throws: DirectFailure.offline) {
      _ = try await bridge.reconnect(primary, manualRetry: true)
    }
    #expect(calls.change { $0.dialed.isEmpty })
    #expect(calls.change { $0.releases == [5] })
  }

  @Test func synchronousCompletionUpgradesBeforePublishingAndRevocationSurvivesMarkerFailure() async throws {
    calls.change { $0 = Calls.State() }
    let session = try await bridge.reconnect(primary)
    #expect(calls.change { $0.reopened.isEmpty })
    #expect(calls.change { $0.grant.computerMax } == 2)
    let channel = try await session.open()
    try await channel.write(Data(repeating: 7, count: DirectABI.chunkSize * 2 + 1))
    #expect(calls.change { $0.chunks } == [DirectABI.chunkSize, DirectABI.chunkSize, 1])
    try await channel.finishWriting()
    #expect(calls.change { $0.finishedStreams } == [101])
    #expect(calls.change { $0.releases.filter { $0 == 6 }.count } == 1)
    await #expect(throws: DirectFailure.revoked) {
      for try await _ in channel.incoming { Issue.record("Unexpected bytes") }
    }
    await eventually { calls.change { $0.revoked } }
    #expect(calls.change { $0.revoked })
    await session.close()
  }

  @Test(arguments: [true, false]) func cancellationReleasesLateResults(before: Bool) async throws {
    calls.change {
      $0 = Calls.State(); $0.hold = true
    }
    let task = Task {
      if before { withUnsafeCurrentTask { $0?.cancel() } }
      _ = try await bridge.reconnect(primary)
    }
    if !before {
      await eventually { calls.change { $0.pending != nil } }
      task.cancel()
      let complete = calls.change { state in
        defer { state.pending = nil }; return state.pending
      }
      complete?()
    }
    await #expect(throws: CancellationError.self) { try await task.value }
    #expect(calls.change { $0.cancels } == (before ? [] : [1]))
    #expect(calls.change { $0.releases.filter { $0 == 100 || $0 == 1 }.sorted() } == (before ? [] : [1, 100]))
  }
}
