import Foundation
import OctoboardProtocol
import OctoboardTransport
import Synchronization
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// The standard heartbeat under a clock the test drives. It checks every ping interval, pings at each check and closes
/// a connection at the first check that finds it silent for the silence timeout.
private func heartbeat(_ time: ManualTime) -> HeartbeatPolicy {
  HeartbeatPolicy(
    pingInterval: HeartbeatPolicy.standard.pingInterval, silenceTimeout: HeartbeatPolicy.standard.silenceTimeout,
    sleep: { await time.sleep($0) }, now: { time.now })
}

/// How many checks of the standard heartbeat a silent connection lasts: the one that finds it silent for the timeout.
private let checksToSilence = Int(HeartbeatPolicy.standard.silenceTimeout / HeartbeatPolicy.standard.pingInterval)

/// A link whose every connection starts with the snapshot `snapshot` returns at that moment and answers pings when
/// `answersPings`.
private func link(answersPings: Bool = true, snapshot: @escaping @Sendable () -> String) -> ScriptedLink {
  ScriptedLink(deviceID: "d") { connection in
    connection.deliver(snapshot())
    if answersPings {
      connection.setOnSend { request, connection in
        if request.body == .ping { connection.deliver(F.ack(id: nil)) }
      }
    }
  }
}

private let oneSession = F.snapshot(
  workspaces: [F.workspace(id: "c1", name: "Work")], sessions: [F.session(id: "s1", workspace: "c1", title: "One")])

private let pin = ControlInput.RequestBody.setSessionPinned(.init(session: "s1", pinned: true))

/// A link whose states and connections the test hands on one by one, in the order it chooses.
private final class OrderedLink: DaemonLink {
  let deviceID = Device.ID(rawValue: "d")
  private let stateStream = AsyncStream.makeStream(of: LinkState.self)
  private let connectionStream = AsyncStream.makeStream(of: (any ControlConnection).self)

  var state: LinkState { get async { .disconnected } }
  func states() -> AsyncStream<LinkState> { stateStream.stream }
  func controlConnections() -> AsyncStream<any ControlConnection> { connectionStream.stream }
  func connect() {}
  func disconnect() {}
  func openTerminal(_ target: String, query: [URLQueryItem]) async throws -> any TerminalConnection {
    throw LinkFailure.failed(detail: "No terminals.")
  }
  func probeLoopback(_ host: LoopbackHost, port: Int) async throws {
    throw LinkFailure.failed(detail: "No ports.")
  }
  func openLoopback(_ host: LoopbackHost, port: Int) async throws -> any LoopbackChannel {
    throw LinkFailure.failed(detail: "No ports.")
  }

  func tell(_ state: LinkState) { stateStream.continuation.yield(state) }

  /// Hands on a connection to a daemon of `version`, its snapshot on the way.
  func open(_ version: DaemonVersion) -> ScriptedConnection {
    let connection = ScriptedConnection(daemon: version) { _ in }
    connection.deliver(oneSession)
    connectionStream.continuation.yield(connection)
    return connection
  }
}

private func daemon(_ version: String) -> DaemonVersion {
  DaemonVersion(daemonVersion: version, generation: ProtocolGeneration.current)
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct DeviceClientTests {
  @Test func aSnapshotAheadOfTheLinksStateIsConnectedWithTheDaemonsVersion() async {
    let link = OrderedLink()
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    _ = link.open(daemon("0.2.1"))
    await eventually { client.state == .connected }
    #expect(client.daemon == daemon("0.2.1"))
    #expect(client.offersSourceInspection)
    client.stop()
  }

  @Test func theLinksStateAheadOfTheSnapshotIsNotYetConnected() async {
    let link = OrderedLink()
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    link.tell(.connected(daemon("0.2.1")))
    await eventually { client.state == .connecting }
    _ = link.open(daemon("0.2.1"))
    await eventually { client.state == .connected }
    #expect(client.daemon == daemon("0.2.1"))
    client.stop()
  }

  @Test func aReconnectionTakesTheNewDaemonsVersionWhileTheLinksStatesTrail() async {
    let link = OrderedLink()
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    link.tell(.connected(daemon("0.2.1")))
    let first = link.open(daemon("0.2.1"))
    await eventually { client.state == .connected }
    await first.close()
    await eventually { client.state != .connected }
    _ = link.open(daemon("0.2.0"))
    await eventually { client.state == .connected }
    #expect(client.daemon == daemon("0.2.0"))
    #expect(!client.offersSourceInspection)

    // The first connection's state, handed on late, does not bring its version back.
    link.tell(.connected(daemon("0.2.1")))
    link.tell(.waitingToRetry(.unreachable(detail: "down"), retryAt: .distantFuture))
    await eventually { client.state != .connected }
    #expect(client.daemon == daemon("0.2.0"))
    client.stop()
  }

  @Test func connectsAndFollowsDeltas() async throws {
    let link = link { oneSession }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    await eventually { client.state == .connected }
    #expect(client.store.sessions.keys.sorted() == ["s1"])
    #expect(client.daemon?.daemonVersion == "0.1.0")

    link.current?.deliver(F.sessionUpserted(F.session(id: "s2", workspace: "c1", title: "Two", status: "working")))
    await eventually { client.store.sessions["s2"] != nil }
    client.stop()
    await eventually { client.state == .idle }
  }

  @Test func aRequestIsAnsweredByTheReplyCarryingItsID() async throws {
    let link = link { oneSession }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    await eventually { client.state == .connected }
    link.current?.setOnSend { request, connection in
      guard let id = request.id else { return }
      connection.deliver(F.ack(id: "unrelated"))
      connection.deliver(F.ack(id: id))
    }
    let reply = try await client.request(pin)
    guard case .ack = reply else {
      Issue.record("not an ack: \(reply)")
      return
    }
    client.stop()
  }

  @Test func aRefusedRequestThrowsTheDaemonsError() async throws {
    let link = link { oneSession }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    await eventually { client.state == .connected }
    link.current?.setOnSend { request, connection in
      guard let id = request.id else { return }
      connection.deliver(F.error(id: id, code: "session_not_found", message: "No such session.", params: ["id": "s1"]))
    }
    let expected = DaemonError(code: "session_not_found", params: ["id": "s1"], message: "No such session.")
    await #expect(throws: RequestError.daemon(expected)) {
      _ = try await client.request(pin)
    }
    client.stop()
  }

  @Test func aRequestWithNoConnectionIsRefusedAtOnce() async throws {
    let client = DeviceClient(id: "d", name: "Mac", link: link { oneSession }, errors: ErrorCenter())
    await #expect(throws: RequestError.notConnected) {
      _ = try await client.request(pin)
    }
  }

  @Test func aBroadcastErrorGoesToTheErrorCenter() async throws {
    let link = link { oneSession }
    let errors = ErrorCenter()
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: errors, heartbeat: .idle)
    client.start()
    await eventually { client.state == .connected }
    link.current?.deliver(F.error(id: nil, code: "internal_error", message: "Boom"))
    await eventually { errors.current != nil }
    #expect(errors.current?.error.code == "internal_error")
    #expect(errors.current?.device == "Mac")
    errors.dismissCurrent()
    #expect(errors.current == nil)
    client.stop()
  }

  @Test func aRequestInFlightWhenTheConnectionDropsFailsAndIsNotResent() async throws {
    let link = link { oneSession }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    await eventually { client.state == .connected }
    let first = try #require(link.current)
    first.setOnSend { request, connection in
      if request.id != nil { connection.end(.unreachable(detail: "Network lost")) }
    }
    await #expect(throws: RequestError.connectionLost) {
      _ = try await client.request(pin)
    }
    await eventually { link.connections.count == 2 && client.state == .connected }
    #expect(link.connections[1].sent.allSatisfy { $0.id == nil })
    client.stop()
  }

  @Test func reconnectingReplacesTheStateWithTheFreshSnapshot() async throws {
    let replaced = F.snapshot(
      workspaces: [F.workspace(id: "c2", name: "Other")],
      sessions: [F.session(id: "s9", workspace: "c2", title: "Nine")])
    let count = Mutex(0)
    let link = link {
      count.withLock { value in
        defer { value += 1 }
        return value == 0 ? oneSession : replaced
      }
    }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    await eventually { client.state == .connected }
    let oldConnection = try #require(client.snapshotConnection)
    link.failNextAttempts([.unreachable(detail: "Host down")])
    link.dropCurrent(.unreachable(detail: "Network lost"))
    // While the link waits to retry, the last state stays in the store under a reconnecting state.
    await eventually {
      if case .reconnecting = client.state { return client.store.sessions["s1"] != nil }
      return client.store.sessions["s9"] != nil
    }
    await eventually { client.state == .connected && client.store.sessions["s9"] != nil }
    let newConnection = try #require(client.snapshotConnection)
    #expect(oldConnection != newConnection)
    #expect(client.store.sessions["s1"] == nil)
    #expect(client.store.workspaces.keys.sorted() == ["c2"])
    client.stop()
    #expect(client.snapshotConnection == nil)
  }

  @Test func aSilentConnectionIsClosedAndTheLinkReconnects() async throws {
    let time = ManualTime()
    let link = link(answersPings: false) { oneSession }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: heartbeat(time))
    client.start()
    await eventually { client.state == .connected }
    let first = try #require(link.current)
    // It pings at the first check, and closes the connection at the check that finds the silence long enough.
    await time.fireNext()
    await eventually { first.sent.contains { $0.body == .ping } }
    for _ in 2..<checksToSilence { await time.fireNext() }
    #expect(!first.isClosed)
    await time.fireNext()
    await eventually { first.isClosed }
    await eventually { link.connections.count >= 2 }
    client.stop()
  }

  @Test func aConnectionThatKeepsAnsweringPingsStaysOpen() async throws {
    let time = ManualTime()
    let ticks = Mutex(0)
    let link = ScriptedLink(deviceID: "d") { connection in
      connection.deliver(oneSession)
      connection.setOnSend { request, connection in
        guard request.body == .ping else { return }
        // The answer, then a session that says it was heard: events are taken in order.
        let tick = ticks.withLock { value -> Int in
          value += 1
          return value
        }
        connection.deliver(F.ack(id: nil))
        connection.deliver(F.sessionUpserted(F.session(id: "tick-\(tick)", workspace: "c1", title: "Tick")))
      }
    }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: heartbeat(time))
    client.start()
    await eventually { client.state == .connected }
    let first = try #require(link.current)
    // Past the checks a silent connection lasts; each ping is answered before the next check.
    for tick in 1...(checksToSilence + 2) {
      await time.fireNext()
      await eventually { client.store.sessions["tick-\(tick)"] != nil }
    }
    #expect(link.connections.count == 1)
    #expect(!first.isClosed)
    #expect(client.state == .connected)
    client.stop()
  }

  @Test func aDirectOpenKeepsItsLastFailureWithoutOfferingFallbackBeforeItStops() async {
    let link = OrderedLink()
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    let failure = LinkFailure.direct(.offline)
    let problem = ConnectionProblem.link(failure)
    var outcomes: [ConnectionProblem?] = []
    client.onConnectionOutcome = { outcomes.append($0) }
    client.start()
    defer { client.stop() }

    link.tell(.waitingToRetry(failure, retryAt: .distantFuture))
    await eventually { client.state == .reconnecting(problem) }
    #expect(client.state == .reconnecting(problem))
    #expect(outcomes.isEmpty)
    #expect(client.directFailure == nil)

    link.tell(.stopped(failure))
    await eventually { client.state == .disconnected(problem) }
    #expect(outcomes == [problem])
    #expect(client.directFailure?.offersSSH == true)
  }

  @Test func aStoppedLinkIsDisconnectedUntilRetried() async throws {
    let link = ScriptedLink(deviceID: "d")
    link.failNextAttempts([.authenticationFailed(detail: "Permission denied")])
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    await eventually { client.state == .disconnected(.link(.authenticationFailed(detail: "Permission denied"))) }
    client.retry()
    await eventually { client.state == .connecting }
    #expect(!client.state.offersRetry)
    let connection = try #require(link.current)
    connection.deliver(oneSession)
    await eventually { client.state == .connected }
    client.stop()
  }

  @Test(arguments: [ProtocolGeneration.current - 1, ProtocolGeneration.current + 1])
  func aDaemonOfAnotherGenerationIsIncompatible(generation: Int) async throws {
    let link = link { oneSession }
    let daemon = DaemonVersion(daemonVersion: "9.0.0", generation: generation)
    link.failNextAttempts([.generationMismatch(daemon: daemon, appGeneration: ProtocolGeneration.current)])
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    await eventually {
      client.state == .incompatible(daemonGeneration: generation, daemonVersion: "9.0.0")
    }
    // The link stopped on the refusal, and the client asked it for nothing more when it learned so.
    #expect(link.attempts == 1)
    #expect(!client.store.hasSnapshot)
  }

  @Test func eachDeviceKeepsItsOwnState() async throws {
    let devices = ConnectedDevices()
    let a = devices.add(id: "a", name: "A", link: link { oneSession }, heartbeat: .idle)
    let b = devices.add(
      id: "b", name: "B", link: link { F.snapshot(workspaces: [F.workspace(id: "cb", name: "B's")]) }, heartbeat: .idle)
    await eventually { a.state == .connected && b.state == .connected }
    #expect(a.store.workspaces.keys.sorted() == ["c1"])
    #expect(b.store.workspaces.keys.sorted() == ["cb"])
    devices.selectedID = "b"
    #expect(devices.selected === b)
    devices.remove(id: "b")
    #expect(devices.selectedID == nil)
    #expect(a.state == .connected)
    a.stop()
  }
  @Test func removingADeviceLetsGoOfWhatWasMadeForItsClient() async {
    let devices = ConnectedDevices()
    let a = devices.add(id: "a", name: "A", link: link { oneSession }, heartbeat: .idle)
    let b = devices.add(id: "b", name: "B", link: link { oneSession }, heartbeat: .idle)
    let terminals = DeviceTerminals.of(b)
    let kept = DeviceTerminals.of(a)
    #expect(DeviceTerminals.of(b) === terminals)
    devices.remove(id: "b")
    // Asked again (only a test still holds the client), each is made afresh: nothing was kept for it.
    #expect(DeviceTerminals.of(b) !== terminals)
    #expect(DeviceTerminals.of(a) === kept)
    a.stop()
  }

  @Test func aDeletedWorkspaceOrProjectTakesWhatIsHeldForItsSessions() async throws {
    let link = link {
      F.snapshot(
        workspaces: [F.workspace(id: "c1", name: "Work"), F.workspace(id: "c2", name: "Home")],
        projects: [
          F.project(id: "p1", workspace: "c1", name: "api"), F.project(id: "p2", workspace: "c2", name: "web"),
        ],
        sessions: [
          F.session(id: "s1", workspace: "c1", project: "p1", title: "", status: "waiting_user"),
          F.session(id: "s2", workspace: "c1", title: ""),
          F.session(id: "s3", workspace: "c2", project: "p2", title: "", status: "waiting_user"),
        ])
    }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    let deleted = Mutex<[String]>([])
    client.addObserver { event in
      if case .sessionDeleted(let gone) = event { deleted.withLock { $0.append(gone.session) } }
    }
    client.start()
    await eventually { client.state == .connected }
    for session in ["s1", "s3"] {
      link.current?.deliver(
        F.frame([
          "type": "trust_prompt", "session": session, "agent": "claude", "project": session == "s1" ? "p1" : "p2",
          "path": "/home/dev/api", "trust_dir": NSNull(),
        ]))
      link.current?.deliver(
        .pageCreated(
          .init(
            page: ControlOutput.Page(
              id: "page-\(session)", sessionId: session, content: .init(body: [.unrecognized("x")]), submission: nil,
              submissionRevision: 0, createdAt: 0))))
    }
    await eventually { client.prompts.trustPrompts.count == 2 && client.reports.offers("s3") }

    link.current?.deliver(F.workspaceDeleted("c1"))
    await eventually { deleted.withLock { $0 } == ["s1", "s2"] }
    #expect(client.prompts.trustPrompts.map(\.session) == ["s3"])
    #expect(!client.reports.offers("s1"))
    #expect(client.reports.offers("s3"))

    link.current?.deliver(F.projectDeleted("p2"))
    await eventually { deleted.withLock { $0 } == ["s1", "s2", "s3"] }
    #expect(client.prompts.trustPrompts.isEmpty)
    #expect(!client.reports.offers("s3"))
    client.stop()
  }
}

extension DeviceClientTests {
  @Test func pairingNoticesIncludeUnselectedComputersWithoutNavigating() async {
    let devices = ConnectedDevices()
    let first = OrderedLink()
    let second = OrderedLink()
    devices.add(id: "a", name: "Studio", link: first, heartbeat: .idle)
    devices.add(id: "b", name: "Laptop", link: second, heartbeat: .idle)
    defer { devices.remove(id: "a"); devices.remove(id: "b") }
    devices.selectedID = "a"
    let event =
      #"{"type":"direct_device_paired","device":{"device":"test","name":"Phone","kind":"phone","paired_at":1,"connected":true,"source":{"channel":"local"}}}"#
    second.open(daemon("0.2.1")).deliver(event)
    await eventually { devices.pairings.first?.computer == "Laptop" }
    first.open(daemon("0.2.1")).deliver(event)
    await eventually { devices.pairings.count == 2 }
    #expect(devices.pairings.map(\.peer) == ["Phone", "Phone"])
    devices.remove(id: "b")
    let replacement = OrderedLink()
    devices.add(id: "b", name: "Replacement", link: replacement, heartbeat: .idle)
    replacement.open(daemon("0.2.1")).deliver(event)
    await eventually { devices.pairings.count == 3 }
    #expect(devices.pairings.last?.computer == "Replacement")
    #expect(devices.selectedID == "a")
  }
}
