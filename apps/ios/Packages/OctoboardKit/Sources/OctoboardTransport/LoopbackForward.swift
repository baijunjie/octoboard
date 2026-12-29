import Foundation
import Network

/// Where on a device's machine a forward leads.
public struct LoopbackTarget: Equatable, Sendable {
  /// The loopback addresses its connections may go to, in the order they are tried.
  public var hosts: [LoopbackHost]
  public var port: Int

  public init(hosts: [LoopbackHost], port: Int) {
    self.hosts = hosts
    self.port = port
  }
}

/// A port of a device's own loopback reached through a loopback port of this phone, as the desktop application's remote
/// window forwards one (`apps/desktop/src-tauri/src/remote/forward.rs`): every connection made to the port here is
/// carried over the device's link. It listens on `127.0.0.1` and `::1` alone, and leads nowhere but to the device's own
/// loopback.
///
/// A dropped link leaves the forward in place: a connection made meanwhile waits a while for the link to be back.
public actor LoopbackForward {
  /// What came of listening again.
  public enum Relistening: Equatable, Sendable {
    case listening
    /// Another program on this phone has the port.
    case portTaken
    case failed(detail: String)
  }

  /// How a forward waits, shortened by its tests.
  public struct Patience: Sendable {
    /// How long a connection made while the link is down waits for it to be back.
    /// Longer than the link takes to give up a connection that died in the background and to sign in again.
    public var reconnection: Duration = .seconds(60)
    /// The pause between two tries meanwhile.
    public var pause: Duration = .milliseconds(500)

    public init() {}
  }

  private let link: any DaemonLink
  private let target: LoopbackTarget
  private let patience: Patience
  /// The address that answered last, tried first.
  private var answered: LoopbackHost?
  private var listeners: LoopbackListeners?
  private var carrying: [UUID: Task<Void, Never>] = [:]
  private var relistening: Task<Relistening, Never>?
  private var stopped = false

  public init(link: any DaemonLink, target: LoopbackTarget, patience: Patience = Patience()) {
    self.link = link
    self.target = target
    self.patience = patience
  }

  /// Tries the device's port once, then listens here: the port listened on, which is the device's own number where that
  /// is free on this phone and one the system gives otherwise.
  public func start() async throws(LoopbackFailure) -> Int {
    answered = try await probe()
    let bound: LoopbackListeners
    do {
      bound = try await LoopbackListeners.bind(preferring: target.port, accept: accept)
    } catch {
      throw .failed(detail: "cannot listen on a loopback port: \(error)")
    }
    guard !stopped else {
      await bound.close()
      throw .failed(detail: "the forward was stopped while it was opened")
    }
    listeners = bound
    return bound.port
  }

  /// Listens again at the same port. The system may take a suspended app's listening sockets away without a word, so
  /// this is done each time the app is back from the background. Asked for again meanwhile, it is done once.
  public func listenAgain() async -> Relistening {
    if let relistening { return await relistening.value }
    let task = Task { await relisten() }
    relistening = task
    defer { relistening = nil }
    return await task.value
  }

  private func relisten() async -> Relistening {
    guard !stopped, let old = listeners else { return .failed(detail: "the forward does not listen") }
    listeners = nil
    await old.close()
    do {
      let bound = try await LoopbackListeners.bind(exactly: old.port, accept: accept)
      guard !stopped else {
        await bound.close()
        return .failed(detail: "the forward was stopped")
      }
      listeners = bound
      return .listening
    } catch NWError.posix(.EADDRINUSE) {
      return .portTaken
    } catch {
      return .failed(detail: "cannot listen on port \(old.port) again: \(error)")
    }
  }

  /// Lets the port go and cuts the connections passing through it.
  public func stop() async {
    stopped = true
    for task in carrying.values { task.cancel() }
    carrying = [:]
    let old = listeners
    listeners = nil
    await old?.close()
  }

  /// The first of the target's addresses found to have something listening on the port. All are tried at once; where none
  /// answers, a failure other than nothing listening is told before that.
  private func probe() async throws(LoopbackFailure) -> LoopbackHost {
    let (link, target) = (link, target)
    let result = await withTaskGroup(of: (LoopbackHost, LoopbackFailure?).self) { group in
      for host in target.hosts {
        group.addTask {
          do {
            try await link.probeLoopback(host, port: target.port)
            return (host, nil)
          } catch {
            return (host, LoopbackFailure(error))
          }
        }
      }
      var failure = LoopbackFailure.nothingListening
      for await (host, failed) in group {
        guard let failed else {
          group.cancelAll()
          return Result<LoopbackHost, LoopbackFailure>.success(host)
        }
        if failed != .nothingListening { failure = failed }
      }
      return .failure(failure)
    }
    return try result.get()
  }

  private nonisolated var accept: @Sendable (LocalConnection) -> Void {
    { [weak self] connection in
      Task {
        guard let self else { return connection.close() }
        await self.carry(connection)
      }
    }
  }

  private func carry(_ local: LocalConnection) {
    guard !stopped else { return local.close() }
    let id = UUID()
    carrying[id] = Task {
      if let channel = await self.open() {
        await Self.pump(local, channel)
      } else {
        local.close()
      }
      self.carrying[id] = nil
    }
  }

  /// A connection to the device's port, at the address that answered last, then at the others where nothing listens
  /// there. While the link is down it is tried again until the link is back, has given up or `patience` has run out.
  private func open() async -> (any LoopbackChannel)? {
    let deadline = ContinuousClock.now + patience.reconnection
    while !Task.isCancelled {
      let first = answered
      let hosts = target.hosts.filter { $0 == first } + target.hosts.filter { $0 != first }
      var down = false
      for host in hosts {
        do {
          let channel = try await link.openLoopback(host, port: target.port)
          answered = host
          return channel
        } catch {
          switch LoopbackFailure(error) {
          case .nothingListening: continue
          case .disconnected: down = true
          case .forwardingRefused, .directUnsupported, .failed: return nil
          }
        }
        break
      }
      guard down, ContinuousClock.now < deadline else { return nil }
      switch await link.loopbackState {
      case .disconnected, .stopped: return nil
      case .connecting, .connected, .waitingToRetry: break
      }
      try? await Task.sleep(for: patience.pause)
    }
    return nil
  }

  /// Carries bytes both ways until both sides have finished, either fails, or the task is cancelled. Each piece is
  /// written before the next is read, so the slower side sets the pace.
  static func pump(_ local: any LoopbackChannel, _ remote: any LoopbackChannel) async {
    await withTaskCancellationHandler {
      await withTaskGroup(of: Bool.self) { group in
        group.addTask { await copy(from: local, to: remote) }
        group.addTask { await copy(from: remote, to: local) }
        for await finished in group where !finished {
          await local.close()
          await remote.close()
        }
      }
    } onCancel: {
      Task {
        await local.close()
        await remote.close()
      }
    }
    await local.close()
    await remote.close()
  }

  /// False when either side failed.
  private static func copy(from source: any LoopbackChannel, to destination: any LoopbackChannel) async -> Bool {
    do {
      while let data = try await source.read() { try await destination.write(data) }
      try await destination.finishWriting()
      return true
    } catch {
      return false
    }
  }
}

extension LoopbackFailure {
  /// `error` as a failure to reach a loopback port.
  init(_ error: any Error) {
    self = (error as? LoopbackFailure) ?? .failed(detail: String(describing: error))
  }
}
