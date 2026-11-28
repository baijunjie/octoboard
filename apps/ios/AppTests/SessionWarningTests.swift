import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// A warning shown whole keeps the same space below its last line as above its first, at any text size.
@MainActor
@Suite struct SessionWarningTests {
  @Test func theLastLineKeepsTheInsetOfTheFirst() {
    let lines = "One\nTwo\nThree\nFour"
    let sizes: [DynamicTypeSize] = [.xSmall, .large, .xxxLarge, .accessibility1, .accessibility5]
    // Half a point: pushed down by the × target, the first line can add as little as 1 pt on a 2x screen.
    for size in sizes {
      let text = height(Text(verbatim: lines).font(.footnote), size)
      #expect(abs(height(warning(lines), size) - text - 2 * sessionWarningTextInset) <= 0.5, "\(size)")
    }
  }

  @Test func oneLineIsAsTallAsTheDismissTarget() {
    #expect(abs(height(warning("One"), .large) - touchTargetSide) <= 1)
  }

  private func warning(_ summary: String) -> some View {
    SessionWarning<EmptyView>(
      summary: summary, direction: .leftToRight, details: nil, dismissLabel: "Dismiss", combineForVoiceOver: true,
      onDismiss: {})
  }

  private func height(_ view: some View, _ size: DynamicTypeSize) -> CGFloat {
    UIHostingController(rootView: view.dynamicTypeSize(size))
      .sizeThatFits(in: CGSize(width: 375, height: 10_000)).height
  }
}
