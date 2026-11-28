import Foundation
import OctoboardTestSupport
import Synchronization
import Testing

@testable import OctoboardClient

/// An authenticator that answers with the outcomes it is given, in order, and counts how often it was asked.
private final class Scripted: OwnerAuthenticator {
  private let state: Mutex<(outcomes: [AuthenticationOutcome], asked: Int)>
  let available: Bool

  init(_ outcomes: [AuthenticationOutcome], available: Bool = true) {
    state = Mutex((outcomes, 0))
    self.available = available
  }

  var asked: Int { state.withLock { $0.asked } }

  func canAuthenticate() -> Bool { available }

  func authenticate(reason: String) async -> AuthenticationOutcome {
    state.withLock { state in
      state.asked += 1
      return state.outcomes.isEmpty ? .failed : state.outcomes.removeFirst()
    }
  }
}

/// An authenticator whose prompt stays up until the test answers it.
private struct Prompted: OwnerAuthenticator {
  let answers: AsyncStream<AuthenticationOutcome>

  func canAuthenticate() -> Bool { true }

  func authenticate(reason: String) async -> AuthenticationOutcome {
    await answers.first { _ in true } ?? .failed
  }
}

@MainActor
@Suite struct AppLockTests {
  @Test func offByDefaultNothingIsLockedOrAsked() async {
    let authenticator = Scripted([])
    let lock = AppLock(authenticator: authenticator) { false }
    #expect(!lock.isLocked)
    lock.willResignActive()
    #expect(!lock.isCovered)
    lock.enteredBackground()
    await lock.becameActive(reason: "")
    #expect(!lock.isLocked)
    #expect(authenticator.asked == 0)
  }

  @Test func onItStartsLockedAndUnlocksOnSuccess() async {
    let authenticator = Scripted([.succeeded])
    let lock = AppLock(authenticator: authenticator) { true }
    #expect(lock.isLocked)
    await lock.becameActive(reason: "")
    #expect(!lock.isLocked)
    #expect(authenticator.asked == 1)
  }

  @Test func aFailureKeepsItLockedUntilAskedAgain() async {
    let authenticator = Scripted([.failed, .succeeded])
    let lock = AppLock(authenticator: authenticator) { true }
    await lock.becameActive(reason: "")
    #expect(lock.isLocked)
    await lock.unlock(reason: "")
    #expect(!lock.isLocked)
  }

  @Test func becomingActiveAfterAFailureDoesNotAskAgain() async {
    let authenticator = Scripted([.failed, .succeeded])
    let lock = AppLock(authenticator: authenticator) { true }
    await lock.becameActive(reason: "")
    // The system's prompt made the app inactive; dismissing it makes it active again.
    await lock.becameActive(reason: "")
    #expect(lock.isLocked)
    #expect(authenticator.asked == 1)
    await lock.unlock(reason: "")
    #expect(!lock.isLocked)
    #expect(authenticator.asked == 2)
  }

  @Test func afterAFailureTheNextTimeFromTheBackgroundAsksAgain() async {
    let authenticator = Scripted([.failed, .succeeded])
    let lock = AppLock(authenticator: authenticator) { true }
    await lock.becameActive(reason: "")
    lock.enteredBackground()
    await lock.becameActive(reason: "")
    #expect(!lock.isLocked)
    #expect(authenticator.asked == 2)
  }

  @Test func comingBackFromTheBackgroundAsksAgain() async {
    let authenticator = Scripted([.succeeded, .succeeded])
    let lock = AppLock(authenticator: authenticator) { true }
    await lock.becameActive(reason: "")
    await lock.becameActive(reason: "")
    #expect(authenticator.asked == 1)
    lock.enteredBackground()
    #expect(lock.isLocked)
    await lock.becameActive(reason: "")
    #expect(!lock.isLocked)
    #expect(authenticator.asked == 2)
  }

  @Test func turningItOnWhileRunningLocksNothingUntilTheNextTime() async {
    var enabled = false
    let lock = AppLock(authenticator: Scripted([.succeeded])) { enabled }
    enabled = true
    #expect(!lock.isLocked)
    lock.enteredBackground()
    #expect(lock.isLocked)
  }

  @Test func turningItOffUnlocks() {
    let lock = AppLock(authenticator: Scripted([])) { true }
    lock.disabled()
    #expect(!lock.isLocked)
  }

  @Test func aDeviceWithoutAPasscodeLocksNothing() {
    let lock = AppLock(authenticator: Scripted([], available: false)) { true }
    #expect(!lock.isLocked)
    #expect(!lock.isAvailable)
    lock.willResignActive()
    #expect(!lock.isCovered)
    lock.enteredBackground()
    #expect(!lock.isLocked)
  }

  @Test func goingInactiveCoversWithoutLockingOrAsking() async {
    var enabled = false
    let authenticator = Scripted([])
    let lock = AppLock(authenticator: authenticator) { enabled }
    // Turned on while running, so nothing is locked: the cover is apart from the lock.
    enabled = true
    #expect(!lock.isCovered)
    lock.willResignActive()
    #expect(lock.isCovered)
    #expect(!lock.isLocked)
    lock.uncover()
    await lock.becameActive(reason: "")
    #expect(!lock.isCovered)
    #expect(!lock.isLocked)
    #expect(authenticator.asked == 0)
  }

  @Test func backFromTheBackgroundTheCoverGoesAndTheLockStaysUntilAuthentication() async {
    let authenticator = Scripted([.succeeded, .succeeded])
    let lock = AppLock(authenticator: authenticator) { true }
    await lock.becameActive(reason: "")
    lock.willResignActive()
    lock.enteredBackground()
    #expect(lock.isCovered)
    #expect(lock.isLocked)
    lock.uncover()
    #expect(!lock.isCovered)
    #expect(lock.isLocked)
    #expect(authenticator.asked == 1)
    await lock.becameActive(reason: "")
    #expect(!lock.isLocked)
    #expect(authenticator.asked == 2)
  }

  @Test(.timeLimit(.minutes(1))) func aFailureWhileInactiveLeavesItLocked() async {
    let (answers, answer) = AsyncStream<AuthenticationOutcome>.makeStream()
    let lock = AppLock(authenticator: Prompted(answers: answers)) { true }
    let asking = Task { await lock.becameActive(reason: "") }
    await eventually { lock.isAuthenticating }
    // The system's own prompt makes the app inactive.
    lock.willResignActive()
    #expect(lock.isCovered)
    #expect(lock.isLocked)
    answer.yield(.failed)
    await asking.value
    #expect(lock.isLocked)
    #expect(lock.isCovered)
    lock.uncover()
    // Asking again would be answered with this and unlock.
    answer.yield(.succeeded)
    await lock.becameActive(reason: "")
    #expect(lock.isLocked)
  }
}
