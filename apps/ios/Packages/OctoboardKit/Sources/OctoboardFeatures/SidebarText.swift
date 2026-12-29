import SwiftUI

/// Only the overflowing text owns a horizontal drag. The icons and row insets remain
/// available for List's swipe actions, even at either end of the text.
struct SidebarText: View {
  private let text: String
  private let showsEnd: Bool
  private let onTap: (() -> Void)?

  /// `onTap` is for a row the list itself opens or selects: the scroll view of an overflowing text keeps the tap from it.
  init(_ text: String, showsEnd: Bool = false, onTap: (() -> Void)? = nil) {
    self.text = text
    self.showsEnd = showsEnd
    self.onTap = onTap
  }

  var body: some View {
    let label = Text(verbatim: text.components(separatedBy: .newlines).joined(separator: " "))
    // Keep the label's intrinsic height and baseline even when the scroll view is visible.
    label
      .lineLimit(1)
      .hidden()
      .overlay(alignment: .leading) {
        ViewThatFits(in: .horizontal) {
          label.fixedSize()
          Overflow(label: label, onTap: onTap, showsEnd: showsEnd).id(text)
        }
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(Text(verbatim: text))
  }

  private struct Overflow: View {
    let label: Text
    let onTap: (() -> Void)?
    let rest: Edge
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var position: ScrollPosition
    @State private var phase = ScrollPhase.idle

    init(label: Text, onTap: (() -> Void)?, showsEnd: Bool) {
      self.label = label
      self.onTap = onTap
      rest = showsEnd ? .trailing : .leading
      _position = State(initialValue: ScrollPosition(edge: rest))
    }

    var body: some View {
      ScrollView(.horizontal) {
        label.fixedSize()
      }
      .scrollIndicators(.hidden)
      .scrollEdgeFade(.horizontal, showsIndicators: false)
      .scrollPosition($position)
      .gesture(TapGesture().onEnded { onTap?() }, isEnabled: onTap != nil)
      .onScrollPhaseChange { _, newPhase in phase = newPhase }
      .task(id: phase) {
        guard phase == .idle, position.isPositionedByUser else { return }
        try? await Task.sleep(for: .seconds(3))
        guard !Task.isCancelled else { return }
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.35)) {
          position.scrollTo(edge: rest)
        }
      }
    }
  }
}
