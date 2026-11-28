import Foundation
import OctoboardTestSupport
import Testing

@testable import OctoboardClient

@MainActor
@Suite(.timeLimit(.minutes(1))) struct RemoteSubscriptionsTests {
  private let phone = RemotePhone()

  // MARK: - Consent and life of a subscription

  @Test func nothingIsRegisteredOrSentUntilADeviceIsTurnedOn() async {
    await phone.connect()
    let subscriptions = phone.launch()
    subscriptions.becameActive(allowed: true)
    subscriptions.connected("mac")
    await settle()
    #expect(subscriptions.offer(for: "mac") == approvedService)
    #expect(subscriptions.status(of: "mac") == .off)
    #expect(!subscriptions.delivers("mac"))
    #expect(phone.isSilent)
    #expect(phone.registrar.registrations == 0)
    #expect(phone.host.paired.isEmpty)
  }

  @Test func turningOnEnrollsAndCountsOnceTheDaemonTookTheReport() async throws {
    await phone.connect()
    let subscriptions = phone.launch()
    #expect(await subscriptions.turnOn("mac"))
    #expect(subscriptions.status(of: "mac") == .on)
    #expect(subscriptions.delivers("mac"))
    #expect(subscriptions.device(of: "binding-1") == "mac")
    #expect(phone.relay.calls == [.enroll("binding-1")])
    #expect(phone.host.reports.map(\.generation) == [1])
    let key = try #require(try phone.keys.load())
    #expect(phone.host.paired == [SignedRelay.publicKey(of: key)])
  }

  @Test func disconnectingKeepsTheSubscription() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.turnOn("mac")
    phone.client.stop()
    phone.reachable = false
    subscriptions.becameActive(allowed: true)
    await settle()
    #expect(subscriptions.status(of: "mac") == .on)
    #expect(!phone.relay.calls.contains(.revoke("binding-1")))
  }

  @Test func turningOffStopsAtOnceAndIsRetriedUntilConfirmed() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.turnOn("mac")
    phone.relay.revokeFailure = .unanswered
    subscriptions.turnOff("mac")
    #expect(!subscriptions.delivers("mac"))
    #expect(subscriptions.device(of: "binding-1") == nil)
    #expect(subscriptions.status(of: "mac") == .turningOff)
    await eventually { self.phone.host.unbound == ["binding-1"] }
    #expect(subscriptions.status(of: "mac") == .turningOff)

    phone.relay.revokeFailure = nil
    subscriptions.becameActive(allowed: true)
    await eventually { subscriptions.status(of: "mac") == .off }
    #expect(subscriptions.records.isEmpty)
  }

  @Test func anEnrollmentWithoutAnAnswerIsRevokedRatherThanLeftBehind() async {
    await phone.connect()
    phone.relay.enrollFailure = .unanswered
    let subscriptions = phone.launch()
    #expect(await !subscriptions.turnOn("mac"))
    #expect(!subscriptions.delivers("mac"))
    await eventually { subscriptions.records.isEmpty }
    #expect(phone.relay.calls == [.enroll("binding-1"), .revoke("binding-1")])
  }

  @Test func anEnrollmentTheDaemonNeverHeardOfIsRevoked() async {
    await phone.connect()
    phone.host.state = nil
    let subscriptions = phone.launch()
    #expect(await !subscriptions.turnOn("mac"))
    #expect(!subscriptions.delivers("mac"))
    await eventually { subscriptions.records.isEmpty }
    #expect(phone.relay.calls == [.enroll("binding-1"), .revoke("binding-1")])
  }

  @Test func turningOffWhilePairingEnrollsNothing() async {
    await phone.connect()
    let subscriptions = phone.launch()
    phone.host.whilePairing = { subscriptions.turnOff("mac") }
    #expect(await !subscriptions.turnOn("mac"))
    #expect(phone.relay.calls.isEmpty)
    #expect(subscriptions.status(of: "mac") == .off)
  }

  @Test func losingPermissionEndsEverySubscriptionForGood() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.turnOn("mac")
    subscriptions.becameActive(allowed: false)
    await eventually { subscriptions.records.isEmpty }
    #expect(phone.relay.calls.last == .revoke("binding-1"))
    subscriptions.becameActive(allowed: true)
    await settle()
    #expect(subscriptions.status(of: "mac") == .off)
  }

  @Test func forgettingADeviceRevokesWithoutWaitingForItsDaemon() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.turnOn("mac")
    phone.reachable = false
    subscriptions.forget("mac")
    await eventually { subscriptions.records.isEmpty }
    #expect(phone.relay.calls.last == .revoke("binding-1"))
    #expect(phone.host.unbound.isEmpty)
  }

  // MARK: - Tokens and generations

  @Test func eachLaunchRegistersAndRefreshesAgain() async {
    await phone.connect()
    _ = await phone.launch().turnOn("mac")
    phone.relay.generation = 2
    let next = phone.launch()
    next.becameActive(allowed: true)
    await eventually { self.phone.host.reports.map(\.generation) == [1, 2] }
    #expect(phone.relay.calls.last == .refresh("binding-1", 1))
    #expect(phone.registrar.registrations == 2)
    #expect(next.status(of: "mac") == .on)
  }

  @Test func aStaleGenerationIsLookedUpOnce() async {
    await phone.connect()
    _ = await phone.launch().turnOn("mac")
    phone.relay.generation = 5
    phone.relay.refreshFailures = [.staleGeneration]
    let next = phone.launch()
    next.becameActive(allowed: true)
    await eventually { self.phone.host.reports.last?.generation == 5 }
    #expect(
      phone.relay.calls.suffix(3) == [.refresh("binding-1", 1), .status("binding-1"), .refresh("binding-1", 5)])
  }

  @Test func aBindingThatEndedAtTheServiceTakesANewConsent() async {
    await phone.connect()
    _ = await phone.launch().turnOn("mac")
    phone.relay.refreshFailures = [.expired]
    let next = phone.launch()
    next.becameActive(allowed: true)
    await eventually { next.records.isEmpty }
    #expect(next.status(of: "mac") == .off)
  }

  @Test func aDaemonThatNeedsATokenIsGivenANewGeneration() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.turnOn("mac")
    phone.date += 120
    phone.host.state = .needsToken
    subscriptions.connected("mac")
    await eventually { self.phone.relay.calls.last == .refresh("binding-1", 1) }
    await settle()
    // Still not satisfied right after a refresh: it waits for the next occasion instead of asking without end.
    #expect(phone.relay.calls.count == 2)
    #expect(subscriptions.status(of: "mac") == .degraded)
    #expect(subscriptions.delivers("mac"))
  }

  @Test func aBindingTheDaemonLostGivesLocalNotificationsBack() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.turnOn("mac")
    phone.host.state = .unknown
    subscriptions.connected("mac")
    await eventually { !subscriptions.delivers("mac") }
    await eventually { subscriptions.records.isEmpty }
    #expect(phone.relay.calls.last == .revoke("binding-1"))
  }

  @Test func aStateThisBuildDoesNotKnowRevokesNothing() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.turnOn("mac")
    phone.host.state = .unrecognized
    subscriptions.connected("mac")
    await eventually { subscriptions.status(of: "mac") == .degraded }
    #expect(subscriptions.delivers("mac"))
    #expect(!phone.relay.calls.contains(.revoke("binding-1")))
  }

  @Test func recordsRestoredOnAnotherPhoneAreDropped() async throws {
    await phone.connect()
    _ = await phone.launch().turnOn("mac")
    try phone.keys.delete()
    let calls = phone.relay.calls
    let next = phone.launch()
    next.becameActive(allowed: true)
    await eventually { next.records.isEmpty }
    #expect(phone.relay.calls == calls)
  }

  @Test func theTokenIsNeitherStoredNorPrinted() async throws {
    await phone.connect()
    _ = await phone.launch().turnOn("mac")
    let token = try #require(phone.registrar.token)
    let stored = try #require(phone.storage.data(forKey: "remoteNotifications"))
    let text = String(decoding: stored, as: UTF8.self)
    #expect(!text.contains(token.hex) && !text.contains(token.bytes.base64EncodedString()))
    for printed in [
      "\(token)", String(reflecting: token), String(describing: Mirror(reflecting: token).children.map(\.value)),
    ] {
      #expect(!printed.contains(token.hex) && !printed.contains("7, 7"))
    }
  }

  // MARK: - Approved services

  @Test(arguments: [
    RemoteCapability(origin: "https://evil.example.test", topic: approvedService.topic, environment: .sandbox),
    RemoteCapability(origin: "https://push.example.test/", topic: approvedService.topic, environment: .sandbox),
    RemoteCapability(origin: "https://push.example.test:8443", topic: approvedService.topic, environment: .sandbox),
    RemoteCapability(origin: "http://push.example.test", topic: approvedService.topic, environment: .sandbox),
    RemoteCapability(origin: "https://PUSH.example.test", topic: approvedService.topic, environment: .sandbox),
    RemoteCapability(origin: approvedService.origin, topic: "dev.example.other", environment: .sandbox),
    RemoteCapability(origin: approvedService.origin, topic: approvedService.topic, environment: .production),
  ])
  func aServiceTheAppDoesNotApproveIsNeitherOfferedNorAsked(named: RemoteCapability) async {
    await phone.connect()
    phone.host.capability = named
    let subscriptions = phone.launch()
    #expect(subscriptions.offer(for: "mac") == nil)
    #expect(await !subscriptions.turnOn("mac"))
    #expect(phone.isSilent)
    #expect(phone.host.paired.isEmpty)
    #expect(phone.registrar.registrations == 0)
  }

  @Test func aGrantForAnotherServiceIsRefused() async {
    await phone.connect()
    let subscriptions = phone.launch()
    phone.host.whilePairing = { self.phone.host.capability?.origin = "https://evil.example.test" }
    #expect(await !subscriptions.turnOn("mac"))
    #expect(phone.relay.calls.isEmpty)
    #expect(!phone.origins.contains("https://evil.example.test"))
  }

  @Test(arguments: [true, false])
  func withNothingConfiguredARecordStaysAndNothingIsAsked(services: Bool) async {
    await phone.connect()
    _ = await phone.launch().turnOn("mac")
    let (calls, origins) = (phone.relay.calls, phone.origins)
    let (registrations, reports) = (phone.registrar.registrations, phone.host.reports.count)
    let off = services ? phone.launch(approved: []) : phone.subscriptions(nil)
    off.becameActive(allowed: true)
    off.connected("mac")
    #expect(await !off.turnOn("mac"))
    #expect(off.offer(for: "mac") == nil)
    #expect(off.status(of: "mac") == .off)
    #expect(!off.delivers("mac"))
    #expect(off.device(of: "binding-1") == nil)
    off.forget("mac")
    await settle()
    #expect(phone.relay.calls == calls && phone.origins == origins)
    #expect(phone.registrar.registrations == registrations && phone.host.reports.count == reports)
    #expect(phone.host.unbound.isEmpty)
    // What was turned off meanwhile is revoked once the service is there again.
    let next = phone.launch()
    next.becameActive(allowed: true)
    await eventually { next.records.isEmpty }
    #expect(phone.relay.calls.last == .revoke("binding-1"))
  }

  @Test func aRecordOfAServiceNoLongerApprovedIsAskedNothing() async {
    await phone.connect()
    _ = await phone.launch().turnOn("mac")
    let (calls, origins) = (phone.relay.calls, phone.origins)
    let other = RemoteCapability(
      origin: "https://new.example.test", topic: approvedService.topic, environment: .sandbox)
    let next = phone.launch(approved: [other])
    #expect(!next.delivers("mac"))
    #expect(next.status(of: "mac") == .off)
    #expect(next.device(of: "binding-1") == nil)
    next.becameActive(allowed: true)
    // Only the daemon is told, over its own connection.
    await eventually { self.phone.host.unbound == ["binding-1"] }
    await eventually { next.records.isEmpty }
    #expect(phone.relay.calls == calls && phone.origins == origins)
  }

  @Test func aDaemonThatMovesToAnotherServiceEndsTheSubscription() async {
    await phone.connect()
    let other = RemoteCapability(
      origin: "https://new.example.test", topic: approvedService.topic, environment: .sandbox)
    let subscriptions = phone.launch(approved: [approvedService, other])
    _ = await subscriptions.turnOn("mac")
    phone.host.capability = other
    subscriptions.connected("mac")
    #expect(!subscriptions.delivers("mac"))
    await eventually { subscriptions.records.isEmpty }
    #expect(phone.relay.calls.last == .revoke("binding-1"))
    // The token never followed the daemon to the new service: that takes a consent of its own.
    #expect(Set(phone.origins) == [approvedService.origin])
    #expect(subscriptions.offer(for: "mac") == other)
  }

  /// The snapshot after a reconnect announces its own waits before the client counts as connected.
  @Test func aSnapshotWithoutTheServiceGivesLocalNotificationsBackAtOnce() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.turnOn("mac")
    var seen: [Bool] = []
    let observer = phone.client.addObserver { [phone] event in
      guard case .snapshot = event else { return }
      phone.host.capability = nil
      seen.append(phone.client.isConnected)
      seen.append(subscriptions.delivers("mac"))
    }
    defer { phone.client.removeObserver(observer) }
    phone.link.dropCurrent()
    await eventually { !seen.isEmpty }
    #expect(seen.prefix(2) == [false, false])
  }

  @Test func aDaemonWithoutTheServiceIsNotRefreshedForEver() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.turnOn("mac")
    phone.host.capability = nil
    phone.relay.revokeFailure = .unanswered
    for _ in 0..<3 {
      phone.date += 2 * 86_400
      subscriptions.becameActive(allowed: true)
      await settle()
    }
    #expect(!phone.relay.calls.contains { if case .refresh = $0 { true } else { false } })
    #expect(!subscriptions.delivers("mac"))
    phone.relay.revokeFailure = nil
    subscriptions.becameActive(allowed: true)
    await eventually { subscriptions.records.isEmpty }
  }

  @Test func aDeviceThatIsMerelyNotConnectedStaysSubscribedAndRefreshed() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.turnOn("mac")
    // Without a client there is no snapshot, and so nothing said about the service.
    phone.reachable = false
    phone.host.capability = nil
    phone.date += 2 * 86_400
    subscriptions.becameActive(allowed: true)
    await eventually { self.phone.relay.calls.last == .refresh("binding-1", 1) }
    #expect(subscriptions.delivers("mac"))
  }

  @Test func aDaemonThatNoLongerSupportsItIsNotAskedForIt() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.turnOn("mac")
    let reports = phone.host.reports.count
    phone.host.capability = nil
    subscriptions.connected("mac")
    #expect(!subscriptions.delivers("mac"))
    await eventually { subscriptions.records.isEmpty }
    #expect(phone.host.unbound.isEmpty && phone.host.reports.count == reports)
  }

  /// Lets work that should not happen show itself.
  private func settle() async { for _ in 0..<200 { await Task.yield() } }
}
