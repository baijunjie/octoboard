import Foundation
import Observation

/// A notice that needs no answer (`docs/product/toasts.md`): the outcome of an action, never a failure, which goes to
/// the `ErrorCenter` instead.
public struct Toast: Identifiable, Equatable, Sendable {
  public let id: UUID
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

  /// Whether `other` says the same thing: the same kind, message and session.
  public func isIdentical(to other: Toast) -> Bool {
    kind == other.kind && message == other.message && session == other.session
  }
}

/// The toasts on screen, newest first, each dismissing itself after `lifetime` unless paused. One for the whole app, so
/// a toast stays up whichever device or dialog is shown.
@MainActor
@Observable
public final class ToastCenter {
  public private(set) var toasts: [Toast] = []
  /// While true (a finger is on the toasts, or assistive technology is on them), no toast dismisses itself; each
  /// countdown starts over when it is released.
  public var paused = false {
    didSet { if !paused { for toast in toasts { schedule(toast.id) } } }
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
    schedule(toast.id)
  }

  /// Shows a toast about no session.
  public func show(kind: String, _ message: String) {
    show(Toast(kind: kind, message: message))
  }

  public func dismiss(_ id: UUID) {
    timers.removeValue(forKey: id)?.cancel()
    toasts.removeAll { $0.id == id }
  }

  private func schedule(_ id: UUID) {
    timers[id]?.cancel()
    guard !paused else { return }
    let lifetime = lifetime
    let sleep = sleep
    timers[id] = Task { [weak self] in
      await sleep(lifetime)
      guard !Task.isCancelled, let self, !self.paused else { return }
      self.dismiss(id)
    }
  }
}
