import Foundation
import OctoboardProtocol
import OctoboardTestSupport
import Testing

@testable import OctoboardClient

@MainActor
@Suite(.timeLimit(.minutes(1))) struct RemoteSubscriptionsTests {
  private let phone = RemotePhone()

  // MARK: - Permission and life of a subscription

  @Test func aDailyLimitRestoresLocalDeliveryWithoutReplacingTheBinding() async {
    await phone.connect()
    let subscriptions = phone.launch()
    #expect(await subscriptions.connectWithPermission("mac"))
    let reset = phone.date.addingTimeInterval(600)
    phone.link.current?.deliver(
      ProtocolFixtures.frame([
        "type": "push_binding", "state": "active", "binding": "binding-1", "sending": "ready",
        "limited_until": Int(reset.timeIntervalSince1970 * 1000),
      ]))
    await eventually { !subscriptions.suppressesLocal("mac") }
    #expect(subscriptions.isDegraded("mac"))
    #expect(!phone.launch().suppressesLocal("mac"))
    subscriptions.connected("mac")
    await subscriptions.syncing?.value
    #expect(phone.host.paired.count == 1)
    phone.date = reset
    #expect(subscriptions.suppressesLocal("mac"))
    #expect(!subscriptions.isDegraded("mac"))
  }

  @Test func registrationBackoffKeepsLocalAlertsWithoutASettingsFailure() async {
    await phone.connect()
    let subscriptions = phone.launch()
    phone.relay.enrollFailure = .unavailable(retryAfter: 3600)
    #expect(await !subscriptions.connectWithPermission("mac"))
    subscriptions.connected("mac")
    await subscriptions.syncing?.value
    #expect(phone.host.paired.count == 1)
    #expect(!subscriptions.suppressesLocal("mac"))
    #expect(!subscriptions.isDegraded("mac"))
    subscriptions.forget("mac")
  }

  @Test func noRequestWhileSystemPermissionIsUndecided() async {
    await phone.connect()
    let subscriptions = phone.launch()
    subscriptions.connected("mac")
    subscriptions.becameActive(allowed: false)
    await settle()
    #expect(subscriptions.offer(for: "mac") == approvedService)
    #expect(!subscriptions.delivers("mac"))
    #expect(phone.isSilent)
    #expect(phone.registrar.registrations == 0)
    #expect(phone.host.paired.isEmpty)
  }

  @Test func aSnapshotBeforeTheFirstPermissionReadWaitsForIt() async {
    await phone.connect()
    let subscriptions = phone.launch()
    subscriptions.connected("mac")
    await settle()
    #expect(phone.isSilent && phone.registrar.registrations == 0)
    subscriptions.becameActive(allowed: true)
    await eventually { subscriptions.delivers("mac") }
  }

  @Test func anOlderDaemonNeverTriggersRegistration() async {
    await phone.connect()
    phone.host.capability = nil
    let subscriptions = phone.launch()
    #expect(await !subscriptions.connectWithPermission("mac"))
    #expect(phone.isSilent && phone.registrar.registrations == 0 && phone.host.paired.isEmpty)
  }

  @Test func twoAddressesOfTheSameVerifiedAccountShareOneDeliveryPath() async {
    await phone.connect()
    let alias = RemotePhone()
    await alias.connect()
    let subscriptions = RemoteSubscriptions(
      services: phone.services(), storage: phone.storage, now: { self.phone.date }, sameAccount: { _, _ in true }
    ) { id in id == "mac" ? self.phone.client : alias.client }
    subscriptions.becameActive(allowed: true)
    subscriptions.connected("mac")
    subscriptions.connected("mac-lan")
    #expect(!subscriptions.suppressesLocal("mac") && subscriptions.suppressesLocal("mac-lan"))
    await subscriptions.syncing?.value
    #expect(subscriptions.delivers("mac") && subscriptions.delivers("mac-lan"))
    #expect(phone.host.paired.count == 1)
    #expect(phone.relay.calls == [.enroll("binding-1")])
    phone.client.stop()
    var observations: [Bool] = []
    let observer = alias.client.addObserver { event in
      guard case .snapshot = event else { return }
      observations.append(subscriptions.delivers("mac-lan"))
    }
    defer { alias.client.removeObserver(observer) }
    alias.link.dropCurrent()
    await eventually { !observations.isEmpty && alias.client.isConnected }
    #expect(observations.first == true)
    subscriptions.connected("mac-lan")
    phone.relay.generation = 2
    subscriptions.received(PushToken(Data(repeating: 9, count: 32)))
    await eventually { self.phone.host.reports.last?.generation == 2 }
    subscriptions.becameActive(allowed: false)
    await eventually { self.phone.host.unbound == ["binding-1"] }
  }

  @Test func aReconnectingAliasDoesNotRepeatTheOnlineAddressLocalAlert() async {
    await phone.connect()
    let alias = RemotePhone()
    await alias.connect()
    phone.registrar.token = nil
    let subscriptions = RemoteSubscriptions(
      services: phone.services(), storage: phone.storage, now: { self.phone.date }, sameAccount: { _, _ in true }
    ) { id in id == "mac" ? self.phone.client : alias.client }
    #expect(await !subscriptions.connectWithPermission("mac"))
    #expect(await !subscriptions.connectWithPermission("mac-lan"))
    var suppressed: [Bool] = []
    let observer = phone.client.addObserver { event in
      guard case .snapshot = event else { return }
      suppressed.append(subscriptions.suppressesLocal("mac-lan"))
      suppressed.append(subscriptions.suppressesLocal("mac"))
    }
    defer { phone.client.removeObserver(observer) }
    phone.link.dropCurrent()
    await eventually { !suppressed.isEmpty && self.phone.client.isConnected }
    #expect(suppressed == [false, true])
    subscriptions.connected("mac")
    #expect(!subscriptions.suppressesLocal("mac-lan") && subscriptions.suppressesLocal("mac"))
  }

  @Test func aSuccessfulAliasClearsAnEarlierRegistrationWarning() async {
    await phone.connect()
    let alias = RemotePhone()
    await alias.connect()
    let subscriptions = RemoteSubscriptions(
      services: phone.services(), storage: phone.storage, now: { self.phone.date }, sameAccount: { _, _ in true }
    ) { id in id == "mac" ? self.phone.client : alias.client }
    phone.registrar.token = nil
    #expect(await !subscriptions.connectWithPermission("mac"))
    #expect(subscriptions.isDegraded("mac"))
    phone.registrar.token = PushToken(Data(repeating: 5, count: 32))
    #expect(await subscriptions.connectWithPermission("mac-lan"))
    #expect(!subscriptions.isDegraded("mac") && !subscriptions.isDegraded("mac-lan"))
    #expect(subscriptions.delivers("mac"))
  }

  @Test func permissionReturningDuringPairingCannotRestartTheOldAttempt() async {
    await phone.connect()
    let subscriptions = RemoteSubscriptions(
      services: phone.services(), storage: phone.storage, now: { self.phone.date }, sleep: { _ in await Task.yield() }
    ) { _ in self.phone.client }
    phone.host.whilePairing = {
      subscriptions.becameActive(allowed: false)
      subscriptions.becameActive(allowed: true)
    }
    #expect(await !subscriptions.connectWithPermission("mac"))
    await settle()
    #expect(phone.host.paired.count == 1 && phone.relay.calls.isEmpty)
  }

  @Test func permissionLossDuringGenerationLookupStopsTheRetry() async {
    await phone.connect()
    let subscriptions = phone.launch()
    #expect(await subscriptions.connectWithPermission("mac"))
    phone.relay.refreshFailures = [.staleGeneration]
    phone.relay.whileChecking = { subscriptions.becameActive(allowed: false) }
    subscriptions.received(PushToken(Data(repeating: 9, count: 32)))
    await eventually { subscriptions.records.isEmpty }
    #expect(phone.relay.calls.suffix(2) == [.status("binding-1"), .revoke("binding-1")])
  }

  @Test func replacementDuringEnrollmentIsReportedImmediately() async {
    await phone.connect()
    let subscriptions = phone.launch()
    phone.relay.whileEnrolling = { subscriptions.received(PushToken(Data(repeating: 9, count: 32))) }
    #expect(await subscriptions.connectWithPermission("mac"))
    #expect(phone.relay.calls == [.enroll("binding-1"), .refresh("binding-1", 1)])
  }

  @Test func registrationFailureKeepsLocalDeliveryAndLimitsRetries() async {
    await phone.connect()
    phone.registrar.token = nil
    let subscriptions = RemoteSubscriptions(
      services: phone.services(), storage: phone.storage, now: { self.phone.date }, sleep: { _ in await Task.yield() }
    ) { _ in self.phone.client }
    subscriptions.becameActive(allowed: true)
    subscriptions.connected("mac")
    await eventually { self.phone.registrar.registrations == 6 }
    await settle()
    #expect(phone.registrar.registrations == 6 && phone.isSilent)
    #expect(!subscriptions.delivers("mac") && subscriptions.isDegraded("mac"))
    phone.registrar.token = PushToken(Data(repeating: 11, count: 32))
    subscriptions.connected("mac")
    await eventually { subscriptions.delivers("mac") }
    #expect(!subscriptions.isDegraded("mac"))
  }

  @Test func aConnectionEnrollsAndCountsOnceTheDaemonTookTheReport() async throws {
    await phone.connect()
    let subscriptions = phone.launch()
    #expect(await subscriptions.connectWithPermission("mac"))
    #expect(subscriptions.delivers("mac"))
    #expect(subscriptions.delivers("mac"))
    #expect(subscriptions.device(of: "binding-1") == "mac")
    #expect(phone.relay.calls == [.enroll("binding-1")])
    #expect(phone.host.reports.map(\.generation) == [1])
    let key = try #require(try phone.keys.load())
    #expect(phone.host.paired == [SignedRelay.publicKey(of: key)])
  }

  @Test func aReplacementTokenRefreshesAndStatusReadsDoNotReportItAgain() async {
    await phone.connect()
    let subscriptions = phone.launch()
    #expect(await subscriptions.connectWithPermission("mac"))
    #expect(!subscriptions.isDegraded("mac"))
    phone.relay.generation = 2
    subscriptions.received(PushToken(Data(repeating: 8, count: 32)))
    await subscriptions.syncing?.value
    await subscriptions.checkStatus()
    #expect(!subscriptions.isDegraded("mac"))
    phone.host.state = .active(ready: false)
    await subscriptions.checkStatus()
    #expect(subscriptions.isDegraded("mac"))
    phone.host.state = .active(ready: true)
    await subscriptions.checkStatus()
    #expect(!subscriptions.isDegraded("mac"))
    #expect(phone.host.reports.count == 2)
    #expect(phone.relay.calls == [.enroll("binding-1"), .refresh("binding-1", 1)])
  }

  @Test func twoInstallationsAndTwoDaemonsKeepSeparateRecipients() async {
    let other = RemotePhone()
    await phone.connect()
    await other.connect()
    other.host.grants = ["other-installation"]
    let second = other.launch()
    let first = RemoteSubscriptions(services: phone.services(), storage: phone.storage, now: { self.phone.date }) {
      id in id == "mac" ? self.phone.client : other.client
    }
    #expect(await first.connectWithPermission("mac"))
    #expect(await first.connectWithPermission("server"))
    #expect(await second.connectWithPermission("mac"))
    #expect(second.device(of: "binding-1") == nil)
    #expect(first.device(of: "other-installation") == nil)
    phone.relay.generation = 2
    first.received(PushToken(Data(repeating: 12, count: 32)))
    await eventually { self.phone.host.reports.filter { $0.generation == 2 }.count == 2 }
    #expect(phone.relay.calls.contains(.refresh("binding-1", 1)))
    #expect(phone.relay.calls.contains(.refresh("binding-2", 1)))
    first.forget("mac")
    await eventually { self.phone.relay.calls.contains(.revoke("binding-1")) }
    #expect(first.device(of: "binding-2") == "server")
    #expect(second.device(of: "other-installation") == "mac")
    #expect(other.relay.calls == [.enroll("other-installation")])
  }

  @Test func expiryImmediatelyStopsRoutingEvenBeforeForegroundSync() async {
    await phone.connect()
    let subscriptions = phone.launch()
    #expect(await subscriptions.connectWithPermission("mac"))
    phone.date = phone.relay.expiresAt
    #expect(subscriptions.device(of: "binding-1") == nil)
    #expect(!subscriptions.delivers("mac"))
  }

  @Test func disconnectingKeepsTheSubscription() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.connectWithPermission("mac")
    phone.client.stop()
    phone.reachable = false
    subscriptions.becameActive(allowed: true)
    await settle()
    #expect(subscriptions.delivers("mac"))
    #expect(!phone.relay.calls.contains(.revoke("binding-1")))
  }

  @Test func turningOffStopsAtOnceAndIsRetriedUntilConfirmed() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.connectWithPermission("mac")
    phone.relay.revokeFailure = .unanswered
    subscriptions.becameActive(allowed: false)
    #expect(!subscriptions.delivers("mac"))
    #expect(subscriptions.device(of: "binding-1") == nil)
    #expect(subscriptions.records.first?.phase == .revoking)
    await eventually { self.phone.host.unbound == ["binding-1"] }
    #expect(subscriptions.records.first?.phase == .revoking)

    phone.relay.revokeFailure = nil
    subscriptions.becameActive(allowed: true)
    await eventually { subscriptions.records.isEmpty }
  }

  @Test func anEnrollmentWithoutAnAnswerIsRevokedRatherThanLeftBehind() async {
    await phone.connect()
    phone.relay.enrollFailure = .unanswered
    let subscriptions = phone.launch()
    #expect(await !subscriptions.connectWithPermission("mac"))
    #expect(!subscriptions.delivers("mac"))
    await eventually { subscriptions.records.isEmpty }
    #expect(phone.relay.calls == [.enroll("binding-1"), .revoke("binding-1")])
  }

  @Test func anEnrollmentTheDaemonNeverHeardOfIsRevoked() async {
    await phone.connect()
    phone.host.state = nil
    let subscriptions = phone.launch()
    #expect(await !subscriptions.connectWithPermission("mac"))
    #expect(!subscriptions.delivers("mac"))
    await eventually { subscriptions.records.isEmpty }
    #expect(phone.relay.calls == [.enroll("binding-1"), .revoke("binding-1")])
  }

  @Test func turningOffWhilePairingEnrollsNothing() async {
    await phone.connect()
    let subscriptions = phone.launch()
    phone.host.whilePairing = { subscriptions.becameActive(allowed: false) }
    #expect(await !subscriptions.connectWithPermission("mac"))
    #expect(phone.relay.calls.isEmpty)
    #expect(!subscriptions.delivers("mac"))
  }

  @Test func restoredPermissionWaitsForTheNextConnection() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.connectWithPermission("mac")
    subscriptions.becameActive(allowed: false)
    await eventually { subscriptions.records.isEmpty }
    #expect(phone.relay.calls.last == .revoke("binding-1"))
    subscriptions.becameActive(allowed: true)
    await settle()
    #expect(!subscriptions.delivers("mac"))
    subscriptions.connected("mac")
    await eventually { subscriptions.delivers("mac") }
    #expect(phone.relay.calls.last == .enroll("binding-2"))
  }

  @Test func forgettingADeviceRevokesWithoutWaitingForItsDaemon() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.connectWithPermission("mac")
    phone.reachable = false
    subscriptions.forget("mac")
    await eventually { subscriptions.records.isEmpty }
    #expect(phone.relay.calls.last == .revoke("binding-1"))
    #expect(phone.host.unbound.isEmpty)
  }

  // MARK: - Tokens and generations

  @Test func eachLaunchRegistersAndRefreshesAgain() async {
    await phone.connect()
    _ = await phone.launch().connectWithPermission("mac")
    phone.relay.generation = 2
    let next = phone.launch()
    next.becameActive(allowed: true)
    await eventually { self.phone.host.reports.map(\.generation) == [1, 2] }
    #expect(phone.relay.calls.last == .refresh("binding-1", 1))
    #expect(phone.registrar.registrations == 2)
    #expect(next.delivers("mac"))
  }

  @Test func aStaleGenerationIsLookedUpOnce() async {
    await phone.connect()
    _ = await phone.launch().connectWithPermission("mac")
    phone.relay.generation = 5
    phone.relay.refreshFailures = [.staleGeneration]
    let next = phone.launch()
    next.becameActive(allowed: true)
    await eventually { self.phone.host.reports.last?.generation == 5 }
    #expect(
      phone.relay.calls.suffix(3) == [.refresh("binding-1", 1), .status("binding-1"), .refresh("binding-1", 5)])
  }

  @Test func aBindingThatEndedAtTheServiceIsDropped() async {
    await phone.connect()
    _ = await phone.launch().connectWithPermission("mac")
    phone.relay.refreshFailures = [.expired]
    let next = phone.launch()
    next.becameActive(allowed: true)
    await eventually { next.records.isEmpty }
    #expect(!next.delivers("mac"))
  }

  @Test func aDaemonThatNeedsATokenIsGivenANewGeneration() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.connectWithPermission("mac")
    phone.date += 120
    phone.host.state = .needsToken
    subscriptions.connected("mac")
    await eventually { self.phone.relay.calls.last == .refresh("binding-1", 1) }
    await settle()
    // Still not satisfied right after a refresh: it waits for the next occasion instead of asking without end.
    #expect(phone.relay.calls.count == 2)
    #expect(subscriptions.isDegraded("mac"))
    #expect(subscriptions.delivers("mac"))
  }

  @Test func aBindingTheDaemonLostGivesLocalNotificationsBack() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.connectWithPermission("mac")
    phone.host.state = .unknown
    subscriptions.connected("mac")
    await eventually { !subscriptions.delivers("mac") }
    await eventually { subscriptions.records.isEmpty }
    #expect(phone.relay.calls.last == .revoke("binding-1"))
  }

  @Test func aStateThisBuildDoesNotKnowRevokesNothing() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.connectWithPermission("mac")
    phone.host.state = .unrecognized
    subscriptions.connected("mac")
    await eventually { subscriptions.isDegraded("mac") }
    #expect(subscriptions.delivers("mac"))
    #expect(!phone.relay.calls.contains(.revoke("binding-1")))
  }

  @Test func recordsRestoredOnAnotherPhoneAreDropped() async throws {
    await phone.connect()
    _ = await phone.launch().connectWithPermission("mac")
    try phone.keys.delete()
    let calls = phone.relay.calls
    let next = phone.launch()
    next.becameActive(allowed: true)
    await eventually { next.records.isEmpty }
    #expect(phone.relay.calls == calls)
  }

  @Test func theTokenIsNeitherStoredNorPrinted() async throws {
    await phone.connect()
    _ = await phone.launch().connectWithPermission("mac")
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
    #expect(await !subscriptions.connectWithPermission("mac"))
    #expect(phone.isSilent)
    #expect(phone.host.paired.isEmpty)
    #expect(phone.registrar.registrations == 0)
  }

  @Test func aGrantForAnotherServiceIsRefused() async {
    await phone.connect()
    let subscriptions = phone.launch()
    phone.host.whilePairing = { self.phone.host.capability?.origin = "https://evil.example.test" }
    #expect(await !subscriptions.connectWithPermission("mac"))
    #expect(phone.relay.calls.isEmpty)
    #expect(!phone.origins.contains("https://evil.example.test"))
  }

  @Test(arguments: [true, false])
  func withNothingConfiguredARecordStaysAndNothingIsAsked(services: Bool) async {
    await phone.connect()
    _ = await phone.launch().connectWithPermission("mac")
    let (calls, origins) = (phone.relay.calls, phone.origins)
    let (registrations, reports) = (phone.registrar.registrations, phone.host.reports.count)
    let off = services ? phone.launch(approved: []) : phone.subscriptions(nil)
    off.becameActive(allowed: true)
    off.connected("mac")
    #expect(await !off.connectWithPermission("mac"))
    #expect(off.offer(for: "mac") == nil)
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
    _ = await phone.launch().connectWithPermission("mac")
    let (calls, origins) = (phone.relay.calls, phone.origins)
    let other = RemoteCapability(
      origin: "https://new.example.test", topic: approvedService.topic, environment: .sandbox)
    let next = phone.launch(approved: [other])
    #expect(!next.delivers("mac"))
    #expect(!next.delivers("mac"))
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
    _ = await subscriptions.connectWithPermission("mac")
    phone.host.capability = other
    subscriptions.connected("mac")
    #expect(!subscriptions.delivers("mac"))
    await eventually { subscriptions.device(of: "binding-2") == "mac" }
    #expect(phone.relay.calls.suffix(2) == [.revoke("binding-1"), .enroll("binding-2")])
    #expect(Set(phone.origins) == [approvedService.origin, other.origin])
    #expect(subscriptions.offer(for: "mac") == other)
  }

  /// The snapshot after a reconnect announces its own waits before the client counts as connected.
  @Test func aSnapshotWithoutTheServiceGivesLocalNotificationsBackAtOnce() async {
    await phone.connect()
    let subscriptions = phone.launch()
    _ = await subscriptions.connectWithPermission("mac")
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
    _ = await subscriptions.connectWithPermission("mac")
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
    _ = await subscriptions.connectWithPermission("mac")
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
    _ = await subscriptions.connectWithPermission("mac")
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

extension RemoteSubscriptionsTests {
  @Test(arguments: [false, true])
  func bothArrivalOrdersSurviveForegroundAndRelaunch(remoteFirst: Bool) async {
    await phone.connect()
    let subscriptions = phone.launch()
    let alert = remoteAlert()
    let observation = ControlOutput.PushObservation(occurrence: alert.occurrence, tags: [])
    if !remoteFirst {
      #expect(subscriptions.presentsLocally("mac", observation: observation))
      #expect(!subscriptions.presentsLocally("mac", observation: observation))
    }
    #expect(await subscriptions.connectWithPermission("mac"))
    #expect(await subscriptions.presentsRemotely(alert) == remoteFirst)
    subscriptions.becameActive(allowed: true)
    #expect(!subscriptions.presentsLocally("mac", observation: observation))
    let restarted = phone.launch()
    #expect(await !restarted.presentsRemotely(alert))
    #expect(restarted.followsTap(on: "mac", occurrence: alert.occurrence))
    #expect(!phone.launch().followsTap(on: "mac", occurrence: alert.occurrence))
    #expect(await restarted.presentsRemotely(remoteAlert(occurrence: "occurrence-000002")))
    #expect(restarted.followsTap(on: "server", occurrence: alert.occurrence))
  }

  @Test func aDisconnectAfterActivationCannotAlsoRaiseALocalBanner() async throws {
    await phone.connect()
    let subscriptions = phone.launch()
    let alert = remoteAlert()
    let assigned = try assignedObservation()
    var observed: [Bool] = []
    phone.host.whileReporting = {
      observed.append(subscriptions.presentsLocally("mac", observation: assigned))
      observed.append(
        subscriptions.presentsLocally("mac", observation: .init(occurrence: "another-wait-0001", tags: [])))
      self.phone.reachable = false
    }
    phone.relay.revokeFailure = .unanswered
    #expect(await !subscriptions.connectWithPermission("mac"))
    #expect(observed == [false, true])
    phone.reachable = true
    let restored = phone.launch()
    #expect(!restored.presentsLocally("mac", observation: assigned))
    restored.becameActive(allowed: true)
    phone.relay.revokeFailure = nil
    phone.host.whileReporting = {}
    restored.connected("mac")
    await restored.syncing?.value
    #expect(phone.relay.calls.contains(.revoke(alert.binding)))
  }

  private func assignedObservation() throws -> ControlOutput.PushObservation {
    var root = URL(fileURLWithPath: #filePath)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    let data = try Data(contentsOf: root.appendingPathComponent("contracts/push/ownership.json"))
    let vector = try JSONDecoder().decode([String: String].self, from: data)
    #expect(vector["binding"] == remoteAlert().binding)
    return .init(occurrence: try #require(vector["occurrence"]), tags: [try #require(vector["tag"])])
  }

  @Test func aLateFrameKeepsItsPreActivationLocalDelivery() async {
    await phone.connect()
    let subscriptions = phone.launch()
    #expect(await subscriptions.connectWithPermission("mac"))
    let local = ControlOutput.PushObservation(occurrence: "before-activation", tags: [])
    #expect(subscriptions.presentsLocally("mac", observation: local))
    #expect(!subscriptions.presentsLocally("mac", observation: local))
    #expect(!subscriptions.presentsLocally("mac", observation: nil))
  }

  @Test func anOfflineBannerStillOwnsTheSnapshotAfterRevocation() async throws {
    await phone.connect()
    let subscriptions = phone.launch()
    #expect(await subscriptions.connectWithPermission("mac"))
    subscriptions.becameActive(allowed: false)
    await subscriptions.syncing?.value
    #expect(subscriptions.records.isEmpty)
    let restored = phone.launch()
    restored.becameActive(allowed: true)
    let observation = try assignedObservation()
    #expect(!restored.presentsLocally("mac", observation: observation))
    #expect(restored.device(of: remoteAlert().binding) == nil)
  }

  @Test(arguments: [false, true])
  func aForegroundArrivalDuringReportWaitsForConfirmation(success: Bool) async throws {
    await phone.connect()
    let subscriptions = phone.launch()
    let assigned = try assignedObservation()
    var presentation: Task<Bool, Never>?
    if !success { phone.host.state = nil }
    phone.host.whileReporting = {
      #expect(!subscriptions.presentsLocally("mac", observation: assigned))
      var started = false
      presentation = Task { @MainActor in
        started = true
        return await subscriptions.presentsRemotely(remoteAlert())
      }
      while !started { await Task.yield() }
    }
    #expect(await subscriptions.connectWithPermission("mac") == success)
    #expect(await presentation?.value == success)
  }

  @Test func deletingAnAddressDoesNotReplayItsWaitOnAnotherVerifiedAddress() async throws {
    await phone.connect()
    var identities = ["mac": Data([1]), "alias": Data([1]), "other": Data([2])]
    func launch() -> RemoteSubscriptions {
      RemoteSubscriptions(
        services: phone.services(), storage: phone.storage, now: { self.phone.date },
        accountID: { identities[$0] }
      ) { _ in self.phone.client }
    }
    let subscriptions = launch()
    #expect(await subscriptions.connectWithPermission("mac"))
    let assigned = try assignedObservation()
    let local = ControlOutput.PushObservation(occurrence: "a-local-event", tags: [])
    #expect(subscriptions.presentsLocally("mac", observation: local))
    identities.removeValue(forKey: "mac")
    subscriptions.forget("mac")
    await subscriptions.syncing?.value
    let restored = launch()
    #expect(!restored.presentsLocally("alias", observation: assigned))
    #expect(!restored.presentsLocally("alias", observation: local))
    #expect(restored.presentsLocally("other", observation: assigned))
    #expect(restored.presentsLocally("other", observation: local))
  }
}
