import OctoboardClient
import SwiftUI

/// The words for a session's context size, shared by its ring's accessible name and the details it opens.
struct SessionContextWording {
  let title: String
  let amount: String
  let used: String?
  let left: String?
  /// One plain sentence with exact counts.
  let details: String

  init(_ usage: SessionContextUsage, _ l: Localizer) {
    title = l.shared("session.context.title")
    var phrases = [
      l.shared(
        "session.context.heading", values: ["count": usage.tokens, "tokens": l.number(usage.tokens)])
    ]
    let size = l.compactNumber(usage.tokens)
    if let window = usage.window {
      let share = (Double(window.percent) / 100)
        .formatted(.percent.precision(.fractionLength(0)).locale(l.locale))
      let used = l.shared("session.context.used", share)
      // Size before limit in every language, so each number, which may hold a right-to-left word, is isolated.
      // Foundation also isolates such an argument on some systems; the nested marks change nothing.
      let amount = l.shared(
        "session.context.amount", l.isolated(size), l.isolated(l.compactNumber(window.size)))
      self.amount = "\u{2066}\(amount)\u{2069}"
      self.used = used
      left = l.shared("session.context.left", l.compactNumber(window.remaining))
      phrases += [
        l.shared("session.context.entry", l.shared("session.context.limit"), l.number(window.size)),
        used,
        l.shared("session.context.left", l.number(window.remaining)),
      ]
    } else {
      amount = size
      used = nil
      left = nil
    }
    details = l.phrases(phrases)
  }
}

extension Localizer {
  /// `value` in the language's compact form with one fraction digit at most ("24.8K", "24.8万").
  func compactNumber(_ value: Int) -> String {
    value.formatted(
      .number.notation(.compactName).precision(.fractionLength(0...1))
        .rounded(rule: .toNearestOrAwayFromZero).locale(locale))
  }
}

extension SessionContextUsage.Level {
  var color: Color {
    switch self {
    case .normal: .accentColor
    case .high: SemanticForeground.warningMark.color
    case .critical: SemanticForeground.dangerMark.color
    }
  }
}

/// A session's context ring, one icon column wide. Its tap opens the context details and leaves the session where it is.
struct SessionContextMark: View {
  let session: String
  let usage: SessionContextUsage
  /// Whether the target may reach into the margin before the column. It may not where another target ends there.
  let hasRoomBefore: Bool
  @State private var shown = false
  @Environment(\.localizer) private var l
  @ScaledMetric(relativeTo: .body) private var side: CGFloat = 14
  private(set) var columns = SidebarIconColumns()

  var body: some View {
    let wording = SessionContextWording(usage, l)
    let overhang = columns.menuOverhang
    let leading = hasRoomBefore ? overhang : 0
    DimmingTapButton(name: wording.details) {
      shown = true
    } label: {
      SessionContextRing(usage: usage, side: side)
        .frame(width: side, height: side)
        .frame(width: columns.width)
        .frame(minHeight: touchTargetSide)
        .padding(.leading, leading)
        .padding(.trailing, overhang)
        .contentShape(Rectangle())
    }
    .accessibilityIdentifier("session-context-\(session)")
    .popover(isPresented: $shown) {
      SessionContextDetails(usage: usage, wording: wording)
        .popoverContent()
    }
    .padding(.leading, -leading)
    .padding(.trailing, -overhang)
  }
}

/// The share of the window in use as an arc on a track. Without a window, a dashed ring in a neutral color.
struct SessionContextRing: View {
  let usage: SessionContextUsage
  let side: CGFloat

  private static let dashes: CGFloat = 8

  var body: some View {
    let lineWidth = side / 8
    if let window = usage.window {
      UsageRing(
        percent: window.percent, lineWidth: lineWidth, arc: window.level.color, track: .secondary.opacity(0.35))
    } else {
      // Dashes and gaps of one length, which close the circle evenly at every size.
      let dash = (side - lineWidth) * .pi / (2 * Self.dashes)
      Circle().inset(by: lineWidth / 2)
        .stroke(SemanticForeground.muted.color, style: StrokeStyle(lineWidth: lineWidth, dash: [dash]))
    }
  }
}

/// The context window with the size used, a bar of the share and what is left, or the size alone without a window.
struct SessionContextDetails: View {
  let usage: SessionContextUsage
  let wording: SessionContextWording
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    let width: CGFloat = dynamicTypeSize.isAccessibilitySize ? 320 : 270
    // Narrower on a screen without that room, and scrolling where the wrapped lines outgrow its height.
    ViewThatFits(in: .vertical) {
      content
      ScrollView { content }.scrollEdgeFade()
    }
    .frame(minWidth: 0, idealWidth: width, maxWidth: width)
  }

  private var content: some View {
    VStack(alignment: .leading, spacing: 8) {
      line(Text(verbatim: wording.title).foregroundStyle(.secondary), Text(verbatim: wording.amount))
        .accessibilityElement(children: .combine)
      if let window = usage.window, let used = wording.used, let left = wording.left {
        ProgressView(value: Double(window.percent) / 100)
          .progressViewStyle(.linear)
          .tint(window.level.color)
          .accessibilityHidden(true)
        line(Text(verbatim: used), Text(verbatim: left))
          .foregroundStyle(.secondary)
      }
    }
    .font(.subheadline.monospacedDigit())
    .padding()
  }

  /// Two texts at either end of a line, one above the other where they do not fit.
  private func line(_ leading: Text, _ trailing: Text) -> some View {
    ViewThatFits(in: .horizontal) {
      HStack(alignment: .firstTextBaseline, spacing: 0) {
        leading.fixedSize()
        Spacer(minLength: 16)
        trailing.fixedSize()
      }
      VStack(alignment: .leading, spacing: 2) {
        leading
        trailing
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }
}
