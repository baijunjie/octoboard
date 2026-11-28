import Foundation
import OctoboardProtocol

/// Which standing notices assistive technology has heard, so each is said once as it arrives for the session on screen
/// ("Assistive technology" in `docs/product/standing-session-notices.md`). The notices a session already has when its
/// view appears are read with the view and not said apart. An arrival is held while the session's view is out of
/// reach (a panel over it at narrow width, its process out of reach) and said once it is back, unless it was said
/// already; one dismissed or withdrawn before then is not said, and of several held only the newest is.
@MainActor
public final class StandingNoticeArrivals {
  /// Per session, the notices on screen or said.
  private var heard: [String: Set<StandingNoticeKey>] = [:]

  public init() {}

  /// The session's view appeared with `shown` on screen: they are read with it.
  public func appeared(session: String, shown: [ControlOutput.StandingNotice]) {
    heard[session] = Set(shown.map { StandingNoticeKey(session: session, notice: $0) })
  }

  /// The notice to say now, given what the banner shows (oldest first) and whether the session's view is in reach:
  /// the newest not heard yet, nil when none is or the view is out of reach (the arrival is then held).
  public func arrival(session: String, shown: [ControlOutput.StandingNotice], reachable: Bool)
    -> ControlOutput.StandingNotice?
  {
    guard reachable else { return nil }
    let before = heard[session] ?? []
    let keys = shown.map { StandingNoticeKey(session: session, notice: $0) }
    heard[session] = before.union(keys)
    return zip(shown, keys).reversed().first { !before.contains($0.1) }?.0
  }

  /// Forgets a session that is gone.
  func forget(session: String) {
    heard.removeValue(forKey: session)
  }
}
