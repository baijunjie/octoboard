import Foundation
import OctoboardProtocol

/// Which items of the sessions' banners assistive technology has heard, so each is said once as it arrives for the
/// session on screen ("Assistive technology" in `docs/product/standing-session-notices.md`). The items a session already
/// has when its view appears are read with the view and not said apart. An arrival is held while the session's view is
/// out of reach (a panel over it at narrow width, its process out of reach) and said once it is back, unless it was said
/// already; one dismissed or withdrawn before then is not said.
@MainActor
public final class StandingNoticeArrivals {
  /// What to say of the items that arrived.
  public struct News: Equatable, Sendable {
    /// Whether a message started to wait on the input box.
    public var waits = false
    /// The newest of the notices.
    public var notice: ControlOutput.StandingNotice?

    public init(waits: Bool = false, notice: ControlOutput.StandingNotice? = nil) {
      self.waits = waits
      self.notice = notice
    }
  }

  /// Per session, the items on screen or said.
  private var heard: [String: Set<BannerItemKey>] = [:]

  public init() {}

  /// The session's view appeared with `shown` on screen: they are read with it.
  public func appeared(session: String, shown: [BannerItem]) {
    heard[session] = Set(shown.map { $0.key(in: session) })
  }

  /// What to say now, given the items the banner shows in its order and whether the session's view is in reach; nil when
  /// all were heard or the view is out of reach (the arrival is then held).
  public func arrival(session: String, shown: [BannerItem], reachable: Bool) -> News? {
    let before = heard[session] ?? []
    let current = Set(shown.map { $0.key(in: session) })
    // Composer arrivals never reuse a key, so past sends need no announcement history.
    let kept = before.filter { !$0.isComposerNotice || current.contains($0) }
    heard[session] = reachable ? kept.union(current) : kept
    guard reachable else { return nil }
    var news = News()
    for item in shown where !before.contains(item.key(in: session)) {
      switch item {
      case .wait: news.waits = true
      case .notice(let notice): if news.notice == nil { news.notice = notice }
      }
    }
    return news == News() ? nil : news
  }

  /// Forgets the queue's messages whose wait is over (`StandingNotices.forgetWaits`).
  func forgetWaits(where isOver: (String, String) -> Bool) {
    heard = heard.mapValues { $0.withoutWaits(where: isOver) }
  }

  /// Forgets a session that is gone.
  func forget(session: String) {
    heard.removeValue(forKey: session)
  }
}
