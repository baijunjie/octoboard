import Foundation
import OctoboardTestSupport
import Testing

@testable import OctoboardTransport

/// The loopback ports of a machine reached over the managed link.
@Suite(.timeLimit(.minutes(1))) struct LoopbackLinkTests {
  /// A limit of the link's own for a step, set apart so that the sleeps it bounds are told from the other waits.
  private static let commandTimeout: Duration = .seconds(3600)

  enum Shell: CaseIterable {
    case posix, cmd, powerShell

    var probeOutput: String {
      switch self {
      case .posix: "%OS% \n"
      case .cmd: "Windows_NT $env:OS\n"
      case .powerShell: "%OS%\nWindows_NT\n"
      }
    }
  }

  private struct Machine {
    let link: ManagedDaemonLink
    let host: ScriptedHost
    let earlyClose: ManualTime
    let limits: ManualTime
  }

  private func machine(
    _ shell: Shell, loopback: @escaping @Sendable (LoopbackHost, Int) async throws -> any LoopbackChannel
  ) throws -> Machine {
    var device = Device(name: "Studio", user: "me", host: "studio.local", port: 22)
    device.fingerprint = "SHA256:host"
    device.authentication = .deviceKey
    let keys = MemoryKeys()
    try keys.save(Data(repeating: 1, count: 32), for: device.id)
    let host = ScriptedHost(
      fingerprint: "SHA256:host",
      answer: {
        $0 == RemoteShell.probe ? CommandResult(status: 0, stdout: shell.probeOutput, stderr: "") : address()
      },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello]) })
    host.loopback = loopback
    let (time, earlyClose, limits) = (ManualTime(), ManualTime(), ManualTime())
    var environment = ManagedDaemonLink.Environment(
      connector: ScriptedConnector { _, _ in host }, keys: keys, keyMaker: FakeKeyMaker(), prompter: ScriptedPrompter(),
      deviceName: "Test Phone", appName: "Octoboard", deviceChanged: { _, _ in })
    environment.commandTimeout = Self.commandTimeout
    environment.sleep = { duration in
      switch duration {
      case ManagedDaemonLink.windowsEarlyClose: await earlyClose.sleep(duration)
      case Self.commandTimeout: await limits.sleep(duration)
      default: await time.sleep(duration)
      }
    }
    return Machine(
      link: ManagedDaemonLink(device: device, environment: environment), host: host, earlyClose: earlyClose,
      limits: limits)
  }

  private func connected(
    _ shell: Shell, loopback: @escaping @Sendable (LoopbackHost, Int) async throws -> any LoopbackChannel
  ) async throws -> Machine {
    let machine = try machine(shell, loopback: loopback)
    machine.link.connect()
    _ = try await reach(machine.link, isConnected)
    return machine
  }

  @Test func aLinkThatIsNotConnectedReachesNothing() async throws {
    let machine = try machine(.posix) { _, _ in FakeLoopback() }
    let link = machine.link
    await #expect(throws: LoopbackFailure.disconnected) { try await link.probeLoopback(.ipv4, port: 3000) }
    await #expect(throws: LoopbackFailure.disconnected) { _ = try await link.openLoopback(.ipv4, port: 3000) }
    link.connect()
    _ = try await reach(link, isConnected)
    link.disconnect()
    _ = try await reach(link) { $0 == .disconnected }
    await #expect(throws: LoopbackFailure.disconnected) { try await link.probeLoopback(.ipv4, port: 3000) }
    await #expect(throws: LoopbackFailure.disconnected) { _ = try await link.openLoopback(.ipv4, port: 3000) }
  }

  @Test func onAPosixHostAChannelThatOpensIsAListeningPort() async throws {
    // It ends at once, which means nothing only where the host is Windows.
    let channel = FakeLoopback.ended()
    let machine = try await connected(.posix) { host, port in
      guard host == .ipv6, port == 3000 else { throw LoopbackFailure.nothingListening }
      return channel
    }
    try await machine.link.probeLoopback(.ipv6, port: 3000)
    #expect(channel.isClosed)
    machine.link.disconnect()
  }

  @Test(arguments: [Shell.cmd, .powerShell])
  func onAWindowsHostAChannelClosedWithNothingSentIsNothingListening(shell: Shell) async throws {
    let machine = try await connected(shell) { _, _ in FakeLoopback.ended() }
    await #expect(throws: LoopbackFailure.nothingListening) {
      try await machine.link.probeLoopback(.ipv4, port: 3000)
    }
    machine.link.disconnect()
  }

  @Test(arguments: [Shell.cmd, .powerShell])
  func onAWindowsHostAChannelLeftOpenIsAListeningPort(shell: Shell) async throws {
    let channel = FakeLoopback()
    let machine = try await connected(shell) { _, _ in channel }
    async let probe: Void = machine.link.probeLoopback(.ipv4, port: 3000)
    await machine.earlyClose.fireNext()
    try await probe
    #expect(channel.isClosed)
    machine.link.disconnect()
  }

  @Test func onAWindowsHostAChannelThatSendsIsAListeningPort() async throws {
    let channel = FakeLoopback.greeting("SSH-2.0")
    let machine = try await connected(.cmd) { _, _ in channel }
    try await machine.link.probeLoopback(.ipv4, port: 22)
    #expect(channel.isClosed)
    machine.link.disconnect()
  }

  @Test(arguments: [LoopbackFailure.nothingListening, .forwardingRefused, .failed(detail: "as the host said")])
  func theHostsOwnFailureIsTold(failure: LoopbackFailure) async throws {
    let machine = try await connected(.posix) { _, _ in throw failure }
    await #expect(throws: failure) { try await machine.link.probeLoopback(.ipv4, port: 3000) }
    await #expect(throws: failure) { _ = try await machine.link.openLoopback(.ipv4, port: 3000) }
    machine.link.disconnect()
  }

  @Test func aHostThatNeverAnswersTheOpeningFailsAtTheLinksLimit() async throws {
    let gate = Gate()
    let late = FakeLoopback()
    let machine = try await connected(.posix) { _, _ in
      await gate.wait()
      return late
    }
    let link = machine.link
    let opening = Task { () -> LoopbackFailure? in
      do {
        _ = try await link.openLoopback(.ipv4, port: 3000)
        return nil
      } catch {
        return error as? LoopbackFailure
      }
    }
    await eventually { gate.isWaiting }
    await machine.limits.fireNext()
    let failure = await opening.value
    guard case .failed? = failure else {
      Issue.record("\(String(describing: failure))")
      return
    }
    // A channel that opens after all is not left open.
    gate.open()
    await eventually { late.isClosed }
    link.disconnect()
  }

  /// The link may hold its connection dead while the host still calls itself connected.
  @Test(arguments: [false, true])
  func anOpeningThatFailsOnceTheLinkGaveTheConnectionUpIsDisconnected(timesOut: Bool) async throws {
    let answer = Gate()
    let reconnection = Gate()
    let machine = try await connected(.posix) { _, _ in
      await answer.wait()
      throw URLError(.timedOut)
    }
    let link = machine.link
    let opening = Task { () -> LoopbackFailure? in
      do {
        _ = try await link.openLoopback(.ipv4, port: 3000)
        return nil
      } catch {
        return error as? LoopbackFailure
      }
    }
    await eventually { answer.isWaiting && machine.limits.sleeping == 1 }
    // The next connection attempt is held, so the link does not get back to connected.
    machine.host.gate = { _ in await reconnection.wait() }
    try #require(machine.host.opened.last).drop()
    _ = try await reach(link) { !isConnected($0) }
    #expect(await machine.host.isConnected)
    if timesOut { await machine.limits.fireNext() } else { answer.open() }
    #expect(await opening.value == .disconnected)
    answer.open()
    link.disconnect()
    reconnection.open()
  }

  /// A Windows host confirms a channel to where nothing listens and closes it. Only the probe watches for that, so a
  /// forward does not follow a server that moved (`docs/product/web-pages-on-a-device-in-the-ios-app.md`, "While a page
  /// is open").
  @Test func onAWindowsHostAForwardKeepsToTheFamilyThatAnsweredFirst() async throws {
    let moved = Flag()
    let followed = Flag()
    let machine = try await connected(.cmd) { host, _ in
      switch (host, moved.value) {
      case (.ipv4, false): return FakeLoopback()
      case (.ipv4, true): return FakeLoopback.ended()
      case (.ipv6, false): throw LoopbackFailure.nothingListening
      case (.ipv6, true):
        followed.set()
        return FakeLoopback()
      }
    }
    let forward = LoopbackForward(
      link: machine.link, target: LoopbackTarget(hosts: [.ipv4, .ipv6], port: freeLoopbackPort()))
    async let started = forward.start()
    await machine.earlyClose.fireNext()
    let port = try await started
    moved.set()
    let client = try await LoopbackClient.connect(port)
    try await client.send(Data("hi".utf8))
    #expect(await client.readToEnd().isEmpty)
    #expect(!followed.value)
    client.close()
    await forward.stop()
    machine.link.disconnect()
  }
}
