import Foundation
import OctoboardFeatures
import Testing

/// Every count badge (an activity entry's, a console avatar's and the console switcher's) is written by
/// `Localizer.countBadge`, as the desktop window's `RailCountBadge` writes one: the count, and past 99 the overflow label.
@Suite struct CountBadgeWordingTests {
  @Test func aCountPast99IsTheOverflowLabel() {
    let l = Localizer(daemonLanguage: "en")
    #expect(l.countBadge(1) == "1")
    #expect(l.countBadge(99) == "99")
    // The overflow label is isolated left to right, so it never reads "+99" in a right-to-left language.
    #expect(l.countBadge(100) == "\u{2066}99+\u{2069}")
    #expect(l.countBadge(1_000) == "\u{2066}99+\u{2069}")
  }
}
