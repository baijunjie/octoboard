/// Tells whether a tap in a list is meant for the entry it lands on: not within `interval` of the last one, taken or
/// refused, whose entry may lose its words at once and draw the ones after it up under the finger, nor of an entry
/// leaving the list, which does so too: a run of taps on one entry's button never goes on to the next one's (the
/// desktop's `useSettledPress`). An activation by VoiceOver or the keyboard goes to what holds focus, which no entry
/// moves under, so it is not asked about.
@MainActor
public final class SettledPress {
  /// How long the entries have to stand still, and no tap to come.
  static let interval = Duration.milliseconds(600)
  private let now: () -> ContinuousClock.Instant
  private var settled: ContinuousClock.Instant?

  public init(now: @escaping () -> ContinuousClock.Instant = { .now }) {
    self.now = now
  }

  /// The list went from the entries `old` to `new`.
  public func changed<Key: Hashable>(from old: [Key], to new: [Key]) {
    if !Set(old).isSubset(of: new) { settled = now() + Self.interval }
  }

  /// Asked at each tap: whether to act on it.
  public func takesTap() -> Bool {
    let now = now()
    let isSettled = settled.map { now >= $0 } ?? true
    settled = now + Self.interval
    return isSettled
  }
}
