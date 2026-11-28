import Foundation
import OctoboardTestSupport
import Testing

@testable import OctoboardTransport

/// A link whose loopback ports and state a test sets.
private final class PortsLink: DaemonLink, @unchecked Sendable {
  let deviceID = Device.ID(rawValue: "d")
  private let lock = NSLock()
  private var answer: @Sendable (LoopbackHost) throws -> FakeLoopback = { _ in FakeLoopback() }
  private var current = LinkState.connected(DaemonVersion(daemonVersion: "0.1.0", generation: 1))
  private var asked = 0
  private var made: [FakeLoopback] = []

  func set(_ answer: @escaping @Sendable (LoopbackHost) throws -> FakeLoopback) {
    lock.withLock { self.answer = answer }
  }
  func set(state: LinkState) { lock.withLock { current = state } }
  /// How many connections were asked for, the probes included.
  var attempts: Int { lock.withLock { asked } }
  var channels: [FakeLoopback] { lock.withLock { made } }

  var state: LinkState { get async { lock.withLock { current } } }
  func states() -> AsyncStream<LinkState> { AsyncStream { $0.finish() } }
  func controlConnections() -> AsyncStream<any ControlConnection> { AsyncStream { $0.finish() } }
  func connect() {}
  func disconnect() {}
  func openTerminal(_ target: String, query: [URLQueryItem]) async throws -> any TerminalConnection {
    throw LoopbackFailure.failed(detail: "no terminals")
  }

  func probeLoopback(_ host: LoopbackHost, port: Int) async throws {
    await (try await openLoopback(host, port: port)).close()
  }

  func openLoopback(_ host: LoopbackHost, port: Int) async throws -> any LoopbackChannel {
    let answer = lock.withLock {
      asked += 1
      return self.answer
    }
    let channel = try answer(host)
    lock.withLock { made.append(channel) }
    return channel
  }
}

/// Answers each family with its greeting; nil for nothing listening.
private func families(ipv4: String?, ipv6: String?) -> @Sendable (LoopbackHost) throws -> FakeLoopback {
  { host in
    guard let greeting = host == .ipv4 ? ipv4 : ipv6 else { throw LoopbackFailure.nothingListening }
    return .greeting(greeting)
  }
}

@Suite(.timeLimit(.minutes(1))) struct LoopbackForwardTests {
  private let link = PortsLink()

  private func forward(
    port: Int = freeLoopbackPort(), patience: LoopbackForward.Patience = .init()
  ) -> LoopbackForward {
    LoopbackForward(link: link, target: LoopbackTarget(hosts: [.ipv4, .ipv6], port: port), patience: patience)
  }

  private func patience(_ reconnection: Duration) -> LoopbackForward.Patience {
    var patience = LoopbackForward.Patience()
    patience.reconnection = reconnection
    patience.pause = .milliseconds(1)
    return patience
  }

  private func echoes(_ port: Int, host: String = "127.0.0.1") async throws {
    let client = try await LoopbackClient.connect(port, host: host)
    defer { client.close() }
    try await client.send(Data("ping".utf8))
    #expect(await client.read(atLeast: 4) == Data("ping".utf8))
  }

  private func greeted(_ port: Int, by greeting: String) async throws {
    let client = try await LoopbackClient.connect(port)
    defer { client.close() }
    #expect(await client.read(atLeast: greeting.utf8.count) == Data(greeting.utf8))
  }

  // MARK: Opening

  @Test func nothingIsListenedOnHereWhereNothingAnswersThere() async throws {
    link.set(families(ipv4: nil, ipv6: nil))
    let port = freeLoopbackPort()
    let forward = forward(port: port)
    await #expect(throws: LoopbackFailure.nothingListening) { _ = try await forward.start() }
    #expect(!(await takesConnections(port)))
    #expect(!(await takesConnections(port, host: "::1")))
  }

  @Test(arguments: [LoopbackHost.ipv4, .ipv6])
  func aFailureOtherThanNothingListeningIsTheOneTold(failing: LoopbackHost) async throws {
    link.set { host in
      throw host == failing ? LoopbackFailure.forwardingRefused : LoopbackFailure.nothingListening
    }
    let forward = forward()
    await #expect(throws: LoopbackFailure.forwardingRefused) { _ = try await forward.start() }
  }

  @Test(arguments: [LoopbackHost.ipv4, .ipv6])
  func aServerOnOneFamilyAloneIsFoundAndReached(listening: LoopbackHost) async throws {
    link.set { host in
      guard host == listening else { throw LoopbackFailure.nothingListening }
      return .greeting(host.rawValue)
    }
    let forward = forward()
    let port = try await forward.start()
    try await greeted(port, by: listening.rawValue)
    await forward.stop()
  }

  @Test func thePortHasTheDevicesNumberWhereThatIsFreeHere() async throws {
    // Another program may take the port between finding it free and listening on it.
    var matched = false
    for _ in 0..<5 where !matched {
      let free = freeLoopbackPort()
      let forward = forward(port: free)
      matched = try await forward.start() == free
      await forward.stop()
    }
    #expect(matched)
  }

  @Test(arguments: ["127.0.0.1", "::1"])
  func anotherPortIsTakenWhereSomethingHereListensAtTheNumber(address: String) async throws {
    let other = try #require(PortHolder(address))
    let forward = forward(port: other.port)
    let port = try await forward.start()
    #expect(port != other.port)
    try await echoes(port)
    await forward.stop()
    withExtendedLifetime(other) {}
  }

  @Test func onlyTheLoopbackAddressesAreListenedOn() async throws {
    let forward = forward()
    let port = try await forward.start()
    try await echoes(port)
    try await echoes(port, host: "::1")
    // A listener on every interface would leave none of these to be bound.
    for address in interfaceAddresses() { #expect(canBind(address, port: port), "\(address)") }
    await forward.stop()
  }

  // MARK: Carrying

  @Test func moreThanOneReadHoldsIsCarriedIntactBothWays() async throws {
    let forward = forward()
    let port = try await forward.start()
    let client = try await LoopbackClient.connect(port)
    let sent = Data((0..<(3 << 20)).map { UInt8(truncatingIfNeeded: $0 &* 31 &+ ($0 >> 11)) })
    async let writing: Void = client.send(sent)
    let back = await client.read(atLeast: sent.count)
    try await writing
    #expect(back == sent)
    client.close()
    await forward.stop()
  }

  @Test func aClientThatFinishedSendingStillGetsTheWholeAnswer() async throws {
    let answer = Data(repeating: 0x61, count: 1 << 20)
    // The device answers only once it is told the request is complete.
    link.set { _ in
      FakeLoopback(
        onWrite: { _, _ in },
        onEnd: { channel in
          channel.deliver(Data("got \(channel.received.count);".utf8))
          channel.deliver(answer)
          channel.finish()
        })
    }
    let forward = forward()
    let port = try await forward.start()
    let client = try await LoopbackClient.connect(port)
    try await client.send(Data("request".utf8))
    try await client.finishSending()
    #expect(await client.readToEnd() == Data("got 7;".utf8) + answer)
    client.close()
    await forward.stop()
  }

  @Test func theOtherFamilyIsTriedOnceTheOneThatAnsweredStops() async throws {
    link.set(families(ipv4: "four", ipv6: nil))
    let forward = forward()
    let port = try await forward.start()
    try await greeted(port, by: "four")
    link.set(families(ipv4: nil, ipv6: "six"))
    try await greeted(port, by: "six")
    link.set(families(ipv4: "four", ipv6: nil))
    try await greeted(port, by: "four")
    await forward.stop()
  }

  // MARK: While the link is down

  @Test func aConnectionMadeWhileTheLinkIsDownWaitsForIt() async throws {
    let forward = forward(patience: patience(.seconds(3600)))
    let port = try await forward.start()
    link.set { _ in throw LoopbackFailure.disconnected }
    link.set(state: .connecting)
    let before = link.attempts
    let client = try await LoopbackClient.connect(port)
    try await client.send(Data("held".utf8))
    // Tried more than once over both families, so it is waiting rather than given up.
    await eventually { link.attempts >= before + 6 }
    link.set { _ in FakeLoopback() }
    #expect(await client.read(atLeast: 4) == Data("held".utf8))
    client.close()
    await forward.stop()
  }

  @Test func aConnectionIsClosedWhenPatienceRunsOut() async throws {
    let forward = forward(patience: patience(.milliseconds(20)))
    let port = try await forward.start()
    link.set { _ in throw LoopbackFailure.disconnected }
    link.set(state: .connecting)
    let client = try await LoopbackClient.connect(port)
    #expect(await client.readToEnd().isEmpty)
    client.close()
    await forward.stop()
  }

  @Test(arguments: [LinkState.disconnected, .stopped(.endpointUnreachable(detail: "gone"))])
  func aConnectionIsClosedOnceTheLinkHasGivenUp(state: LinkState) async throws {
    let forward = forward(patience: patience(.seconds(3600)))
    let port = try await forward.start()
    link.set { _ in throw LoopbackFailure.disconnected }
    link.set(state: state)
    let client = try await LoopbackClient.connect(port)
    #expect(await client.readToEnd().isEmpty)
    client.close()
    await forward.stop()
  }

  // MARK: Stopping and listening again

  @Test func stoppingLetsThePortGoAndCutsWhatPassesThroughIt() async throws {
    link.set { _ in .greeting("hello") }
    let forward = forward()
    let port = try await forward.start()
    let probed = link.channels.count
    let client = try await LoopbackClient.connect(port)
    #expect(await client.read(atLeast: 5) == Data("hello".utf8))
    await forward.stop()
    #expect(await client.readToEnd().isEmpty)
    await eventually { link.channels.dropFirst(probed).allSatisfy(\.isClosed) }
    #expect(!(await takesConnections(port)))
    #expect(!(await takesConnections(port, host: "::1")))
    client.close()
  }

  @Test func listeningAgainKeepsThePortAndServesIt() async throws {
    let forward = forward()
    let port = try await forward.start()
    #expect(await forward.listenAgain() == .listening)
    try await echoes(port)
    try await echoes(port, host: "::1")
    await forward.stop()
    #expect(await forward.listenAgain() != .listening)
    #expect(!(await takesConnections(port)))
  }

  @Test func askedToListenAgainTwiceAtOnceItAnswersBothThatItListens() async throws {
    let forward = forward()
    let port = try await forward.start()
    for _ in 0..<20 {
      async let first = forward.listenAgain()
      async let second = forward.listenAgain()
      let answers = await [first, second]
      #expect(answers == [.listening, .listening])
    }
    try await echoes(port)
    await forward.stop()
  }

  @Test func stoppedWhileListeningAgainNoPortStaysBound() async throws {
    for _ in 0..<20 {
      let forward = forward()
      let port = try await forward.start()
      async let relistened = forward.listenAgain()
      await forward.stop()
      _ = await relistened
      #expect(!(await takesConnections(port)))
      #expect(!(await takesConnections(port, host: "::1")))
    }
  }

  @Test func aPortAnotherProgramHasTakenIsNotListenedOnAgain() async throws {
    let forward = forward()
    let port = try await forward.start()
    var outcome = LoopbackForward.Relistening.listening
    var other: PortHolder?
    // Again where the forward had the port back before the other program could take it.
    while outcome == .listening {
      other = await grabbingPort(port) { outcome = await forward.listenAgain() }
    }
    #expect(other != nil)
    #expect(outcome == .portTaken)
    #expect(!(await takesConnections(port, host: "::1")))
    await forward.stop()
    withExtendedLifetime(other) {}
  }
}
