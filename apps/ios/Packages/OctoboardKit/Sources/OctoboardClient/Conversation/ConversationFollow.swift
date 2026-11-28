/// Whether the message view's list keeps to its newest entry: pinned until the person scrolls away from the bottom,
/// and again once they scroll back to it. While pinned, something new (an entry, the working line, a card) scrolls to
/// the bottom, and so do a change of the list's size or of the text size and a row that grows after it is drawn.
///
/// A scroll to the bottom of a lazy list lays out rows it had only estimated, which changes the content's height again.
/// Following every such change re-entered the scroll from inside its own commit without end (the main thread spun and
/// the screen froze), so a change of the content's height alone scrolls only while the bottom is out of sight and the
/// content has grown past the height last followed: each such scroll needs the content to grow, which a list of finite
/// height stops doing. Something new and a change of size follow again from the height reached.
public struct ConversationFollow: Equatable, Sendable {
  public private(set) var pinned = true
  /// Whether the person is scrolling (or the list still moves from their fling).
  public var scrolling = false
  /// The content's height as last reported.
  private var height = 0.0
  /// Whether the end of the content was in view when last reported.
  private var bottomShown = true
  /// The content's height the list last scrolled to the bottom for.
  private var followed = 0.0

  public init() {}

  /// The list moved, or its content or container changed size: reaching the bottom pins it, and the person scrolling
  /// away from it unpins it. Growing content never unpins it.
  public mutating func moved(nearBottom: Bool) {
    if nearBottom {
      pinned = true
    } else if scrolling {
      pinned = false
    }
  }

  /// The content's height changed; `bottomShown` is whether its end is in view. Returns whether to scroll to the
  /// bottom.
  public mutating func resized(to height: Double, bottomShown: Bool) -> Bool {
    self.height = height
    self.bottomShown = bottomShown
    guard pinned, !scrolling, !bottomShown, height > followed else { return false }
    followed = height
    return true
  }

  /// The list was laid out afresh: its container changed size (a rotation, a window resized, a panel docked, the
  /// keyboard), with the content's `height` and `bottomShown` as they now stand, or the text size changed (nil keeps
  /// what was last reported). Returns whether to scroll to the bottom; the content's height reached from then on is
  /// followed again.
  public mutating func relaidOut(height: Double? = nil, bottomShown: Bool? = nil) -> Bool {
    if let height { self.height = height }
    if let bottomShown { self.bottomShown = bottomShown }
    followed = self.height
    return pinned && !scrolling && !self.bottomShown
  }

  /// Something new was added to the list. Returns whether to scroll to the bottom; growth past the height reached by
  /// then is followed again.
  public mutating func added() -> Bool {
    guard pinned else { return false }
    followed = height
    return true
  }
}
