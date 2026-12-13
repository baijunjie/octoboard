import Foundation
import Observation
import OctoboardProtocol

/// A failure the daemon reported: its stable `code`, the `params` the code's wording fills in, and the English
/// `message` shown when the app has no wording of its own for the code.
public struct DaemonError: Error, Equatable, Sendable {
  public var code: String
  public var params: [String: String]
  public var message: String

  public init(code: String, params: [String: String] = [:], message: String) {
    self.code = code
    self.params = params
    self.message = message
  }

  public init(_ error: ControlOutput.Event.Error) {
    self.init(code: error.code, params: error.params, message: error.message)
  }
}

/// Why a request got no reply of its own.
public enum RequestError: Error, Equatable, Sendable {
  /// The daemon refused it.
  case daemon(DaemonError)
  /// The connection dropped before the reply came. The request is never sent again: whether the daemon carried it out
  /// is unknown, and the fresh snapshot shows what it did.
  case connectionLost
  /// There was no connection to send it on.
  case notConnected

  /// The daemon's refusal, if the daemon refused it.
  public var daemonError: DaemonError? {
    guard case .daemon(let error) = self else { return nil }
    return error
  }
}

/// A failure waiting to be shown, with the device it came from.
public struct PresentedError: Identifiable, Equatable, Sendable {
  public let id: UUID
  /// The name of the device whose daemon reported it.
  public var device: String
  /// The id of that device, for the button of an alert that opens something on it; nil for an error with no device.
  public var deviceID: String?
  /// What failed, in the user's words, when the caller knows; nil for a failure the daemon broadcast on its own.
  public var title: String?
  public var error: DaemonError
  /// Content the failure hands back for the person to copy (a dropped queued message's text and files); nil for none.
  public var content: String?
  /// The id of the session the failure is about, which the alert names; nil for one about no session.
  public var session: String?
  /// Whether `title` stands over the code's own alert title: for a dialog's submit or confirmation, whose title names
  /// the step the dialog took.
  public var keepTitle: Bool
  /// The remedy the surface that failed names for the failure (the desktop's call-site `recovery`, such as
  /// `ErrorClassifier.appDataRecovery`), which the classification weighs; nil where it names none.
  public var recovery: String?

  public init(
    device: String, title: String?, error: DaemonError, deviceID: String? = nil, content: String? = nil,
    session: String? = nil, keepTitle: Bool = false, recovery: String? = nil
  ) {
    self.id = UUID()
    self.device = device
    self.deviceID = deviceID
    self.title = title
    self.error = error
    self.content = content
    self.session = session
    self.keepTitle = keepTitle
    self.recovery = recovery
  }
}

/// The one path every failure takes to the screen: failures queue here, keyed by the daemon's error codes, and the
/// interface shows the first until it is dismissed.
@MainActor
@Observable
public final class ErrorCenter {
  public private(set) var queue: [PresentedError] = []
  /// Told when the user presses the remedy button of an alert whose remedy is done on a device, with the failure it was
  /// for; the owner of the devices opens what the remedy names on the device that failed.
  @ObservationIgnored public var onRemedy: (@MainActor (PresentedError, DeviceRemedy) -> Void)?
  /// Whether Change model can be opened for the session a failure is about: the device still holds it and knows its
  /// status (the desktop offers nothing that depends on a status it does not know); set by the owner of the devices.
  @ObservationIgnored public var canChangeModel: (@MainActor (PresentedError) -> Bool)?
  /// Finds, for a failure, the account whose provider's own way to log in it asks for (`SignInHint.target`), with the
  /// configuration directory as the device's host displays it; set by the owner of the devices.
  @ObservationIgnored public var signInHintOf: (@MainActor (PresentedError) -> SignInHint.Target?)?
  /// The remedy the desktop's alert gives a failure (`ErrorClassification.recovery`), nil for an unexpected one; set
  /// by the interface, which holds the shared table the classification reads.
  @ObservationIgnored public var recoveryOf: (@MainActor (PresentedError) -> String?)?

  public init() {}

  /// The account whose provider's own way to log in the failure on screen asks for, which then stands in for the advice
  /// to log in and for the way to Settings.
  public var currentSignInHint: SignInHint.Target? {
    current.flatMap { signInHintOf?($0) }
  }

  /// The remedy button the failure on screen offers, as the desktop's alert does: the control of its remedy
  /// (`recoveryOf`), unless its provider's own way to log in stands in for the advice to log in. A link out needs
  /// nothing more; a remedy done on a device needs the failure's device, and Change model the session the failure is
  /// about, one it can be opened for (`canChangeModel`).
  public var currentRemedy: ErrorRemedy? {
    guard let current, let recovery = recoveryOf?(current) else { return nil }
    if recovery == "accountNotSignedIn", currentSignInHint != nil { return nil }
    guard let remedy = ErrorRemedy.of(recovery: recovery) else { return nil }
    switch remedy {
    case .link: return remedy
    case .device(.settings): return current.deviceID == nil ? nil : remedy
    case .device(.sessionModel):
      guard current.deviceID != nil, current.session != nil, canChangeModel?(current) == true else { return nil }
      return remedy
    }
  }

  /// Carries out the remedy of the failure on screen where it is done on its device (`onRemedy`); a link out is opened
  /// by the interface, which holds the way to open a page, so this leaves it. The alert is dismissed by the press
  /// itself, which takes the failure away, so this does not.
  public func performCurrentRemedy() {
    guard let current, case .device(let remedy) = currentRemedy else { return }
    onRemedy?(current, remedy)
  }

  /// The failure on screen.
  public var current: PresentedError? { queue.first }

  public func present(_ error: PresentedError) {
    queue.append(error)
  }

  /// Takes the failure on screen away, showing the next.
  public func dismissCurrent() {
    if !queue.isEmpty { queue.removeFirst() }
  }
}
