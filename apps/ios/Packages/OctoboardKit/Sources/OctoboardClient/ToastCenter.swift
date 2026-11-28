import Foundation
import Observation

/// A notice that needs no answer (`docs/product/toasts.md`): the outcome of an action, never a failure, which goes to
/// the `ErrorCenter` instead.
public struct Toast: Identifiable, Equatable, Sendable {
  public let id: UUID
  /// Only explicit, short action confirmations can disappear without a dismiss control.
  private var success = false
  public var isConfirmation: Bool {
    success && title == nil && session == nil && message.count <= 48 && !message.contains(where: \.isNewline)
  }
  /// What kind of notice it is, so that an identical one replaces it rather than stacking a copy.
  public var kind: String
  /// Where the session it is about is (its project, or the console of a console session); nil for a toast about no
  /// session.
  public var title: String?
  public var message: String
  /// The session it is about, if any.
  public var session: String?

  public init(kind: String, title: String? = nil, message: String, session: String? = nil) {
    self.id = UUID()
    self.kind = kind
    self.title = title
    self.message = message
    self.session = session
  }

  static func success(kind: String, message: String) -> Toast {
    var toast = Toast(kind: kind, message: message)
    toast.success = true
    return toast
  }

  /// Whether `other` says the same thing: the same kind, message and session.
  public func isIdentical(to other: Toast) -> Bool {
    kind == other.kind && message == other.message && session == other.session
  }
}

/// One center for the whole app, newest notice first. Short confirmations expire after two seconds.
/// Other notices stay for `lifetime` unless paused.
@MainActor
@Observable
public final class ToastCenter {
  public private(set) var toasts: [Toast] = []
  /// Holding or focusing a notice pauses interactive notices. Brief confirmations expire independently.
  public var paused = false {
    didSet {
      if oldValue && !paused {
        for toast in toasts where !toast.isConfirmation { schedule(toast) }
      }
    }
  }

  @ObservationIgnored private let lifetime: Duration
  @ObservationIgnored private let sleep: @Sendable (Duration) async -> Void
  @ObservationIgnored private var timers: [UUID: Task<Void, Never>] = [:]

  /// `sleep` waits out a toast's lifetime; tests replace it with a clock they drive.
  public init(
    lifetime: Duration = .seconds(5),
    sleep: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }
  ) {
    self.lifetime = lifetime
    self.sleep = sleep
  }

  /// Shows `toast` at the front; an identical one already shown is replaced by it, its countdown started over.
  public func show(_ toast: Toast) {
    for old in toasts where old.isIdentical(to: toast) { dismiss(old.id) }
    toasts.insert(toast, at: 0)
    schedule(toast)
  }

  /// Shows a toast about no session.
  public func show(kind: String, _ message: String) {
    show(Toast(kind: kind, message: message))
  }

  /// Keep session notices and other information on the regular, interactive path.
  public func success(kind: String, _ message: String) {
    show(.success(kind: kind, message: message))
  }

  public func dismiss(_ id: UUID) {
    timers.removeValue(forKey: id)?.cancel()
    toasts.removeAll { $0.id == id }
  }

  private func schedule(_ toast: Toast) {
    let id = toast.id
    timers[id]?.cancel()
    guard toast.isConfirmation || !paused else { return }
    let lifetime = toast.isConfirmation ? .seconds(2) : lifetime
    let sleep = sleep
    timers[id] = Task { [weak self] in
      await sleep(lifetime)
      guard !Task.isCancelled, let self, toast.isConfirmation || !self.paused else { return }
      self.dismiss(id)
    }
  }
}
