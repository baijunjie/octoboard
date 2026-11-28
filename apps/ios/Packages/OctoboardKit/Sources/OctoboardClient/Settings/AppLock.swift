import Foundation
import Observation

/// What asking for the device owner's authentication came to.
public enum AuthenticationOutcome: Equatable, Sendable {
  case succeeded
  /// The user cancelled or failed; the app stays locked and can ask again.
  case failed
  /// The device cannot authenticate its owner (no passcode is set), so nothing can be locked behind it.
  case unavailable
}

/// Asks for Face ID, Touch ID or the device passcode: LocalAuthentication in the app, a script in tests.
public protocol OwnerAuthenticator: Sendable {
  /// Whether the device can authenticate its owner at all.
  func canAuthenticate() -> Bool
  func authenticate(reason: String) async -> AuthenticationOutcome
}

/// The optional lock in front of the whole app: when the client-held switch is on, opening the app or bringing it back
/// from the background asks for the device owner's authentication before anything is shown. The app is locked as it
/// goes to the background; it asks as it first becomes active after locking (at launch, or back from the background),
/// and turning the switch on while the app runs locks nothing until the next time. While the app is inactive, as in the
/// app switcher or under a system prompt, it is covered without being locked, and shown again as it becomes active;
/// the cover is there before the app reaches the background, so the system's snapshot shows it. Once asked and refused
/// or cancelled, only the lock's Unlock button asks again: the system's prompt itself makes the app inactive and active
/// again, which would otherwise ask at once, over and over.
@MainActor
@Observable
public final class AppLock {
  public private(set) var isLocked: Bool
  public private(set) var isAuthenticating = false
  /// Whether the app's content is hidden for as long as the app is inactive. Alone it asks for nothing.
  public private(set) var isCovered = false
  /// Whether becoming active asks: set as the app locks, spent by the first activation after.
  @ObservationIgnored private var asksOnActivation: Bool

  @ObservationIgnored private let enabled: @MainActor () -> Bool
  @ObservationIgnored private let authenticator: any OwnerAuthenticator

  /// `enabled` reads the switch each time it is needed; the app starts locked when it is on.
  public init(authenticator: any OwnerAuthenticator, enabled: @escaping @MainActor () -> Bool) {
    self.authenticator = authenticator
    self.enabled = enabled
    let locked = enabled() && authenticator.canAuthenticate()
    isLocked = locked
    asksOnActivation = locked
  }

  /// Whether the device can authenticate its owner, without which the switch cannot be turned on.
  public var isAvailable: Bool { authenticator.canAuthenticate() }

  /// The app is about to become inactive.
  public func willResignActive() {
    isCovered = enabled() && authenticator.canAuthenticate()
  }

  /// The app is active again: takes the cover off, leaving a lock in place.
  public func uncover() {
    isCovered = false
  }

  /// The app went to the background.
  public func enteredBackground() {
    guard enabled() && authenticator.canAuthenticate() else { return }
    isLocked = true
    asksOnActivation = true
  }

  /// The switch was turned off: nothing stays locked behind it.
  public func disabled() {
    isLocked = false
  }

  /// The app became active: asks while locked, the first time after locking only. `reason` is what the system's
  /// prompt says.
  public func becameActive(reason: String) async {
    guard isLocked, asksOnActivation, !isAuthenticating else { return }
    asksOnActivation = false
    await unlock(reason: reason)
  }

  /// Asks for the owner's authentication and unlocks on success.
  public func unlock(reason: String) async {
    guard isLocked, !isAuthenticating else { return }
    if !enabled() {
      isLocked = false
      return
    }
    isAuthenticating = true
    let outcome = await authenticator.authenticate(reason: reason)
    isAuthenticating = false
    switch outcome {
    case .succeeded, .unavailable: isLocked = false
    case .failed: break
    }
  }
}
