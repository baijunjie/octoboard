import Foundation
import Observation
import OctoboardProtocol

/// A workspace's or a project place's memory as the daemon holds it, kept current while `follow` runs: ported from the
/// desktop window's `useMemory`. The daemon sends no memory in its `snapshot`, so the index is asked for at the start
/// and after every `snapshot`, and kept by the changes it broadcasts, whoever made them; a change broadcast while the
/// index is being asked for is put over the reply. An entry's content is read when it is opened (`read`), and a content
/// held of an entry a listing finds changed is read again.
@MainActor
@Observable
public final class MemoryModel {
  public enum Status: Equatable, Sendable { case loading, ready, failed }

  public let target: MemoryTarget
  public private(set) var memory = HeldMemory()
  public private(set) var status = Status.loading
  /// Why the first listing could not be had, while `status` is `failed`.
  public private(set) var failure: DaemonError?

  @ObservationIgnored private var during: [MemoryChange] = []
  @ObservationIgnored private var listing = false

  public init(target: MemoryTarget) {
    self.target = target
  }

  /// Follows the memory until the calling task is cancelled.
  public func follow(_ client: DeviceClient) async {
    let token = client.addObserver { [weak self] event in self?.take(event, client: client) }
    defer { client.removeObserver(token) }
    await list(client)
    while !Task.isCancelled {
      try? await Task.sleep(for: .seconds(3_600))
    }
  }

  /// Asks for the index again, as after a failure.
  public func list(_ client: DeviceClient) async {
    listing = true
    during = []
    defer { listing = false }
    do {
      guard case .memoryList(let listed) = try await client.request(target.list) else { return }
      memory = memory.listing(listed.memories, during: during)
      during = []
      failure = nil
      status = .ready
      for id in memory.staleContents { _ = try? await read(id, client: client, fresh: true) }
    } catch RequestError.daemon(let error) {
      failure = error
      if status != .ready { status = .failed }
    } catch {
      if status != .ready { status = .failed }
    }
  }

  /// The entry `id` with its content: what is held when it is of the version the index has, else (or with `fresh`)
  /// read from the daemon.
  @discardableResult
  public func read(_ id: String, client: DeviceClient, fresh: Bool = false) async throws(RequestError)
    -> ControlOutput.MemoryEntry?
  {
    if !fresh, let held = memory.contents[id], memory.index.first(where: { $0.id == id })?.version == held.version {
      return held
    }
    guard case .memoryContent(let content) = try await client.request(target.read(id)) else { return nil }
    memory = memory.reading(content.entry)
    return content.entry
  }

  /// Takes one event of the device's daemon.
  func take(_ event: ControlOutput.Event, client: DeviceClient) {
    if case .snapshot = event {
      Task { await list(client) }
      return
    }
    guard let change = MemoryChange(event, for: target) else { return }
    if listing { during.append(change) }
    memory = memory.applying(change)
  }
}

/// The places whose memory no project is at any more (what removing their projects left behind), kept current while
/// `follow` runs: ported from the desktop window's `useOrphanedMemory`. Asked for at the start and after every
/// `snapshot`, and replaced by each broadcast of the set; a broadcast that arrives while a listing is out is newer than
/// that reply, which is then dropped.
@MainActor
@Observable
public final class OrphanedMemoryModel {
  public private(set) var places: [ControlOutput.OrphanedMemory] = []
  public private(set) var status = MemoryModel.Status.loading
  public private(set) var failure: DaemonError?

  @ObservationIgnored private var broadcasts = 0

  public init() {}

  public func follow(_ client: DeviceClient) async {
    let token = client.addObserver { [weak self] event in self?.take(event, client: client) }
    defer { client.removeObserver(token) }
    await list(client)
    while !Task.isCancelled {
      try? await Task.sleep(for: .seconds(3_600))
    }
  }

  public func list(_ client: DeviceClient) async {
    let seen = broadcasts
    do {
      guard case .orphanedMemoryList(let listed) = try await client.request(.listOrphanedMemories) else { return }
      guard broadcasts == seen else { return }
      places = listed.places
      failure = nil
      status = .ready
    } catch RequestError.daemon(let error) {
      failure = error
      if status != .ready { status = .failed }
    } catch {
      if status != .ready { status = .failed }
    }
  }

  func take(_ event: ControlOutput.Event, client: DeviceClient) {
    switch event {
    case .snapshot:
      Task { await list(client) }
    case .orphanedMemoryList(let listed) where listed.id == nil:
      broadcasts += 1
      places = listed.places
      failure = nil
      status = .ready
    default:
      break
    }
  }
}
