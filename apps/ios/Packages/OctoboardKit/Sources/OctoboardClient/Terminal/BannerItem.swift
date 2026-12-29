import OctoboardProtocol

/// What tells one item of a session's banner from every other.
public enum BannerItemKey: Hashable, Sendable {
  case notice(StandingNoticeKey)
  /// A message of the composer queue that waits on the input box. Not its place, reason or time, whose changes make no
  /// new item of it.
  case queued(session: String, message: String)
  /// A message on no queue that waits on the input box.
  case held(session: String, message: String)

  var isComposerNotice: Bool {
    if case .notice(let key) = self { return key.at < 0 }
    return false
  }

  public var session: String {
    switch self {
    case .notice(let key): key.session
    case .queued(let session, _), .held(let session, _): session
    }
  }

  /// The item of `new` that stands where `gone` did in `old`, which it left, others perhaps with it: the first after it
  /// that stayed, else the last before it that did, else the first there is.
  public static func inPlace(of gone: Self, from old: [Self], to new: [Self]) -> Self? {
    guard let place = old.firstIndex(of: gone) else { return new.first }
    return old[place...].first(where: new.contains) ?? old[..<place].last(where: new.contains) ?? new.first
  }
}

/// An item of the banner over a session's view (`docs/product/standing-session-notices.md`).
public enum BannerItem: Equatable, Sendable {
  /// A message that waits on the session's input box; `sendsOthers`, whether sending it now also sends messages that
  /// wait before it.
  case wait(WaitingMessage, sendsOthers: Bool)
  case notice(ControlOutput.StandingNotice)

  public func key(in session: String) -> BannerItemKey {
    switch self {
    case .wait(.queued(let message, _), _): .queued(session: session, message: message.id)
    case .wait(.held(let message), _): .held(session: session, message: message.id)
    case .notice(let notice): .notice(StandingNoticeKey(session: session, notice: notice))
    }
  }
}
