import Foundation
import OctoboardProtocol
import OctoboardTestSupport
import OctoboardTransport
import Synchronization
import Testing

@testable import OctoboardClient

/// A `ScriptedLink` a test can hold the probe of, and can tell when a follower of its states has handled them.
private final class PagesLink: DaemonLink, Sendable {
  let scripted = ScriptedLink(deviceID: "d")
  var deviceID: Device.ID { scripted.deviceID }
  private let gate = Mutex<AsyncStream<Never>?>(nil)
  private let probes = Mutex(0)
  private let seen = Mutex<[LinkState]>([])

  /// The probes that reached the link.
  var probing: Int { probes.withLock { $0 } }
  /// The states a follower has taken and come back for the next after.
  var handled: [LinkState] { seen.withLock { $0 } }

  /// Makes the next probe wait until the returned continuation is finished.
  func holdProbe() -> AsyncStream<Never>.Continuation {
    let (stream, continuation) = AsyncStream.makeStream(of: Never.self)
    gate.withLock { $0 = stream }
    return continuation
  }

  var state: LinkState { get async { await scripted.state } }

  func states() -> AsyncStream<LinkState> {
    nonisolated(unsafe) var states = scripted.states().makeAsyncIterator()
    nonisolated(unsafe) var last: LinkState?
    return AsyncStream(unfolding: {
      if let last { self.seen.withLock { $0.append(last) } }
      last = await states.next()
      return last
    })
  }

  func controlConnections() -> AsyncStream<any ControlConnection> { scripted.controlConnections() }
  func connect() { scripted.connect() }
  func disconnect() { scripted.disconnect() }

  func openTerminal(_ target: String, query: [URLQueryItem]) async throws -> any TerminalConnection {
    try await scripted.openTerminal(target, query: query)
  }

  func probeLoopback(_ host: LoopbackHost, port: Int) async throws {
    let held = gate.withLock { gate in
      defer { gate = nil }
      return gate
    }
    probes.withLock { $0 += 1 }
    if let held { for await _ in held {} }
    try await scripted.probeLoopback(host, port: port)
  }

  func openLoopback(_ host: LoopbackHost, port: Int) async throws -> any LoopbackChannel {
    try scripted.openLoopback(host, port: port)
  }
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct LoopbackPagesTests {
  private let link = PagesLink()
  private let client: DeviceClient
  private let pages = LoopbackPages()
  private let words = RequestSentence.Words(shared: { key, _ in key }, app: { key, _ in key })

  init() {
    client = DeviceClient(id: "d", name: "Studio", link: link, errors: ErrorCenter())
    link.connect()
    link.scripted.setLoopback { _, _ in
      ScriptedLoopback { data, channel in channel.deliver(Data("device:".utf8) + data) }
    }
  }

  private func address(_ port: Int, host: String = "localhost", path: String = "/") throws -> LoopbackAddress {
    let url = try #require(URL(string: "http://\(host):\(port)\(path)"))
    return try #require(LoopbackAddress(url))
  }

  /// Opens a page of a port that is free here, and returns the port of this phone it is reached at.
  private func openPage() async throws -> Int {
    await pages.open(try address(freeLoopbackPort()), on: client)
    return try #require(pages.page?.url.port)
  }

  private func reaches(_ port: Int) async throws {
    let browser = try await LoopbackClient.connect(port)
    defer { browser.close() }
    try await browser.send(Data("hi".utf8))
    #expect(await browser.read(atLeast: 9) == Data("device:hi".utf8))
  }

  @Test func anOpenedPageIsReachedThroughTheDevice() async throws {
    let remote = freeLoopbackPort()
    await pages.open(try address(remote, host: "0.0.0.0", path: "/a?b=1"), on: client)
    let page = try #require(pages.page)
    let port = try #require(page.url.port)
    #expect(page.url.absoluteString == "http://localhost:\(port)/a?b=1")
    #expect(!pages.isOpening)
    #expect(pages.failure == nil)
    try await reaches(port)
    pages.close()
  }

  @Test(arguments: [LoopbackFailure.nothingListening, .forwardingRefused, .failed(detail: "no")])
  func aPortThatCannotBeReachedIsSaidAndNothingOpens(failure: LoopbackFailure) async throws {
    link.scripted.setLoopback { _, _ in throw failure }
    await pages.open(try address(3000), on: client)
    #expect(pages.page == nil)
    #expect(!pages.isOpening)
    #expect(pages.failure == .init(reason: .unreachable(failure), closedPage: false, device: "Studio", port: 3000))
    #expect(pages.failedClient === client)
    pages.acknowledgeFailure()
    #expect(pages.failure == nil)
    #expect(pages.failedClient == nil)
  }

  @Test func aPageAskedForWhileOneIsOnScreenIsLeftOut() async throws {
    let port = try await openPage()
    let page = pages.page
    await pages.open(try address(freeLoopbackPort(), path: "/other"), on: client)
    #expect(pages.page == page)
    #expect(pages.failure == nil)
    try await reaches(port)
    pages.close()
  }

  @Test func aPageAskedForWhileOneIsOnItsWayIsLeftOut() async throws {
    let release = link.holdProbe()
    let first = try address(freeLoopbackPort(), host: "127.0.0.1", path: "/first")
    let opening = Task { await pages.open(first, on: client) }
    await eventually { link.probing == 1 }
    #expect(pages.isOpening)
    await pages.open(try address(freeLoopbackPort(), host: "127.0.0.1", path: "/second"), on: client)
    #expect(link.probing == 1)
    #expect(pages.page == nil)
    release.finish()
    await opening.value
    #expect(pages.page?.url.path == "/first")
    #expect(!pages.isOpening)
    pages.close()
  }

  @Test(arguments: [false, true])
  func aPageClosedWhileOnItsWayLeavesNothingBehind(unreachable: Bool) async throws {
    let abandoned = freeLoopbackPort()
    link.scripted.setLoopback { _, port in
      if unreachable && port == abandoned { throw LoopbackFailure.nothingListening }
      return ScriptedLoopback { data, channel in channel.deliver(Data("device:".utf8) + data) }
    }
    let releaseFirst = link.holdProbe()
    let asked = try address(abandoned, host: "127.0.0.1", path: "/first")
    let first = Task { await pages.open(asked, on: client) }
    await eventually { link.probing == 1 }
    pages.close()
    #expect(!pages.isOpening)

    // Another is asked for while the abandoned one's port is still being tried.
    let releaseSecond = link.holdProbe()
    let next = try address(freeLoopbackPort(), host: "127.0.0.1", path: "/second")
    let second = Task { await pages.open(next, on: client) }
    await eventually { link.probing == 2 }
    releaseFirst.finish()
    await first.value
    #expect(pages.isOpening)
    #expect(pages.page == nil)
    #expect(pages.failure == nil)
    await eventually { !(await takesConnections(abandoned)) }

    releaseSecond.finish()
    await second.value
    #expect(!pages.isOpening)
    #expect(pages.page?.url.path == "/second")
    #expect(pages.failure == nil)
    try await reaches(try #require(pages.page?.url.port))
    pages.close()
  }

  @Test(arguments: [false, true])
  func authorizationOpensThePageAndFinishesOnlyItsRun(browserReturns: Bool) async throws {
    let (client, link) = await connectedDaemon { request, connection in
      connection.deliver(ProtocolFixtures.ack(id: request.id))
    }
    defer { client.stop() }
    let port = freeLoopbackPort()
    let url = "https://example.com/authorize?state=chosen"
    let run = ControlOutput.Event.ConnectorSignInStarted(
      extension: "kit", server: "docs", authorizationUrl: url, run: 7,
      callback: .init(scheme: "http", host: "127.0.0.1", port: port, path: "/callback"),
      confirmBrowserOpen: true)

    await pages.authorize(run, on: client, name: "Docs", words: words)
    let page = try #require(pages.page)
    let connection = try #require(link.current)
    let confirm = ControlInput.RequestBody.confirmConnectorSignInOpen(
      .init(extension: "kit", server: "docs", run: 7))
    #expect(!connection.sent.contains { $0.body == confirm })
    pages.browserPresented(page.id)
    await eventually { connection.sent.contains { $0.body == confirm } }
    #expect(pages.page?.url.absoluteString == url)
    #expect(await takesConnections(port))
    let cancel = ControlInput.RequestBody.cancelConnectorSignIn(.init(extension: "kit", server: "docs", run: 7))
    if browserReturns {
      let browser = try await LoopbackClient.connect(port)
      defer { browser.close() }
      let host = "127.0.0.1:\(port)"
      let path = "/callback?code=approved&state=chosen"
      try await browser.send(Data("GET \(path) HTTP/1.1\r\nHost: \(host)\r\n\r\n".utf8))
      let submit = ControlInput.RequestBody.submitConnectorSignInCallback(
        .init(extension: "kit", server: "docs", address: "http://\(host)\(path)"))
      await eventually { connection.sent.contains { $0.body == submit } }
      connection.deliver(.connectorSignInEnded(.init(extension: "kit", server: "docs", run: 7, outcome: .succeeded)))
      await eventually { pages.page == nil }
      #expect(!connection.sent.contains { $0.body == cancel })
    } else {
      pages.close()
      #expect(pages.page == nil)
      await eventually { connection.sent.contains { $0.body == cancel } }
    }
    await eventually { !(await takesConnections(port)) }
  }

  @Test(arguments: [7, 8])
  func reconnectChecksTheWaitingRunBeforeClosingAuthorization(waitingRun: Int) async throws {
    let package = ControlOutput.ExtensionPackage(
      id: "docs", kind: .connector, origin: .created, name: "Docs", skills: [],
      autoUpdate: false, enabled: true, createdAt: 0, currentVersion: "", versions: [],
      connectorSignIn: .init(state: .signedOut, waitingRun: waitingRun))
    let (client, link) = await connectedDaemon { request, connection in
      if request.body == .listExtensions {
        connection.deliver(.extensionList(.init(id: request.id, extensions: [package])))
      } else {
        connection.deliver(ProtocolFixtures.ack(id: request.id))
      }
    }
    defer { client.stop() }
    let port = freeLoopbackPort()
    let run = ControlOutput.Event.ConnectorSignInStarted(
      extension: "docs", authorizationUrl: "https://example.com/authorize?state=chosen", run: 7,
      callback: .init(scheme: "http", host: "127.0.0.1", port: port, path: "/callback"),
      confirmBrowserOpen: true)
    await pages.authorize(run, on: client, name: "Docs", words: words)
    let page = try #require(pages.page)
    let original = try #require(link.current)
    var acknowledged: Set<String> = []
    var extensionListID: String?
    let observer = client.addObserver { event in
      switch event {
      case .ack(let ack):
        if let id = ack.id { acknowledged.insert(id) }
      case .extensionList(let list):
        extensionListID = list.id
      default: break
      }
    }
    defer { client.removeObserver(observer) }

    let confirm = ControlInput.RequestBody.confirmConnectorSignInOpen(.init(extension: "docs", run: 7))
    pages.browserPresented(page.id)
    // The original connection stays up until the app has received the browser's confirmation reply.
    await eventually {
      guard let id = original.sent.first(where: { $0.body == confirm })?.id else { return false }
      return acknowledged.contains(id)
    }
    try Task.checkCancellation()

    link.dropCurrent()
    await eventually {
      guard let current = link.current, current !== original,
        let id = current.sent.first(where: { $0.body == .listExtensions })?.id
      else { return false }
      return id == extensionListID
    }
    try Task.checkCancellation()
    let reconnected = try #require(link.current)

    if waitingRun == run.run {
      try #require(pages.page == page)
      let browser = try await LoopbackClient.connect(port)
      defer { browser.close() }
      let host = "127.0.0.1:\(port)"
      let path = "/callback?code=approved&state=chosen"
      try await browser.send(Data("GET \(path) HTTP/1.1\r\nHost: \(host)\r\n\r\n".utf8))
      let submit = ControlInput.RequestBody.submitConnectorSignInCallback(
        .init(extension: "docs", address: "http://\(host)\(path)"))
      await eventually {
        guard let id = reconnected.sent.first(where: { $0.body == submit })?.id else { return false }
        return acknowledged.contains(id)
      }
      #expect(pages.page == page)
      pages.close()
    } else {
      await eventually { pages.page == nil }
    }
    await eventually { !(await takesConnections(port)) }
    if waitingRun != run.run {
      #expect(!reconnected.sent.contains { $0.body.tag == "cancel_connector_sign_in" })
    }
  }

  @Test func theUserClosingThePageLetsThePortGoAndSaysNothing() async throws {
    let port = try await openPage()
    pages.close()
    #expect(pages.page == nil)
    await eventually { !(await takesConnections(port)) }
    #expect(pages.failure == nil)
  }

  @Test(arguments: [false, true])
  func aLinkThatEndsClosesThePageAndSaysSo(givesUp: Bool) async throws {
    let remote = freeLoopbackPort()
    await pages.open(try address(remote), on: client)
    let port = try #require(pages.page?.url.port)
    if givesUp {
      link.scripted.failNextAttempts([
        .generationMismatch(daemon: DaemonVersion(daemonVersion: "9", generation: 9), appGeneration: 1)
      ])
      link.scripted.dropCurrent()
    } else {
      link.disconnect()
    }
    await eventually { pages.page == nil }
    #expect(
      pages.failure == .init(reason: .unreachable(.disconnected), closedPage: true, device: "Studio", port: remote))
    #expect(pages.failedClient === client)
    await eventually { !(await takesConnections(port)) }
  }

  @Test func nothingOfAnEarlierPageIsSaidAboutALaterOne() async throws {
    _ = try await openPage()
    pages.close()
    let remote = freeLoopbackPort()
    await pages.open(try address(remote), on: client)
    let page = try #require(pages.page)
    #expect(pages.failure == nil)
    link.disconnect()
    await eventually { pages.page == nil }
    #expect(pages.failure?.port == remote)
    pages.acknowledgeFailure()
    // The link is back: the next page is served, with nothing left to say.
    link.connect()
    let port = try await openPage()
    #expect(pages.page != page)
    #expect(pages.failure == nil)
    try await reaches(port)
    pages.close()
    #expect(pages.failure == nil)
  }

  @Test func aLinkThatIsOnlyReconnectingLeavesThePage() async throws {
    let port = try await openPage()
    let page = pages.page
    link.scripted.failNextAttempts([.endpointUnreachable(detail: "gone for a moment")])
    link.scripted.dropCurrent()
    // The page's follower has taken the whole reconnection, the wait to retry included, up to being connected again.
    await eventually {
      let handled = link.handled
      guard case .connected = handled.last else { return false }
      return handled.contains { if case .waitingToRetry = $0 { true } else { false } }
    }
    #expect(pages.page == page)
    try await reaches(port)
    #expect(pages.failure == nil)
    pages.close()
  }

  @Test func backFromTheBackgroundThePageIsServedAtTheSamePort() async throws {
    let port = try await openPage()
    let page = pages.page
    await pages.returnedToForeground()
    #expect(pages.page == page)
    #expect(pages.failure == nil)
    try await reaches(port)
    pages.close()
  }

  @Test func comingBackTwiceAtOnceKeepsThePage() async throws {
    let port = try await openPage()
    let page = pages.page
    for _ in 0..<20 {
      async let first: Void = pages.returnedToForeground()
      async let second: Void = pages.returnedToForeground()
      _ = await (first, second)
    }
    #expect(pages.page == page)
    #expect(pages.failure == nil)
    try await reaches(port)
    pages.close()
  }

  @Test func aPortAnotherProgramHasTakenEndsThePage() async throws {
    let remote = freeLoopbackPort()
    await pages.open(try address(remote), on: client)
    let port = try #require(pages.page?.url.port)
    var other: PortHolder?
    // Again where the page had the port back before the other program could take it.
    while pages.page != nil {
      other = await grabbingPort(port) { await pages.returnedToForeground() }
    }
    #expect(other != nil)
    #expect(pages.failure == .init(reason: .portTaken, closedPage: true, device: "Studio", port: remote))
    #expect(pages.failedClient === client)
    withExtendedLifetime(other) {}
  }
}
