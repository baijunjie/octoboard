import OctoboardClient
import SwiftUI

/// An amber warning mark that opens a popover saying why not everything is shown.
struct WarningMark: View {
  var title: String
  var message: String
  @State private var shown = false

  var body: some View {
    Button {
      shown = true
    } label: {
      Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange).touchTarget()
    }
    .buttonStyle(.plain)
    .accessibilityLabel(title)
    .popover(isPresented: $shown) {
      Text(verbatim: message)
        .font(.subheadline)
        .padding()
        .frame(maxWidth: 300)
        .presentationCompactAdaptation(.popover)
    }
  }
}

/// A red failure mark that opens a popover. Its popover says the reason, with Try again where given: a browse
/// failure's, or a message already worded (why a queued message was not sent), with the daemon's English text its
/// words leave out on a line under it, as the desktop's mark passes its `detail`. Beside a status that already says
/// what failed (a local MCP server that failed to start), it holds only the system's text, as the desktop's diagnostic
/// status mark does.
struct FailureMark: View {
  var title: String
  var message: String?
  /// The text under the reason: the daemon's English text a message already worded leaves out (a browse failure's is
  /// read from it), or, with no reason, all the popover holds.
  var detail: String?
  var failure: BrowseFailure?
  var retry: (() -> Void)?
  @State private var shown = false
  @Environment(\.localizer) private var l
  /// A body-size glyph's side, growing with Dynamic Type.
  @ScaledMetric(relativeTo: .body) private var glyphSide: CGFloat = 20

  /// The room the mark takes in its line: a body-size glyph, growing with Dynamic Type no further than the glyph's cap
  /// at `xxxLarge` (the body text's 23 pt over its default 17 pt), so it takes no more than the capped glyph needs.
  private var room: CGFloat { min(glyphSide, 20 * 23 / 17) }

  init(title: String, failure: BrowseFailure, retry: (() -> Void)? = nil) {
    self.title = title
    self.failure = failure
    self.retry = retry
  }

  init(title: String, message: String, detail: String? = nil) {
    self.title = title
    self.message = message
    self.detail = detail
  }

  /// A mark whose popover holds only `detail`, the system's text, beside a status that already says what failed (the
  /// desktop's diagnostic status mark); none for no text.
  init?(title: String, detail: String?) {
    guard FailureDetailLine(detail) != nil else { return nil }
    self.title = title
    self.detail = detail
  }

  /// The text under the reason, or the popover's only text.
  private var shownDetail: String? {
    detail ?? failure.flatMap { l.failureDetail($0) }
  }

  var body: some View {
    Button {
      shown = true
    } label: {
      // Drawn at the text's size, reached over a 44 pt area that takes no more room in the line than a body-size
      // glyph, so it fits in a body-size row as well as a caption one.
      Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
        // Capped, as the other row glyphs are, so it stays inside the room it takes.
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .frame(width: room, height: room)
        .touchTarget()
    }
    .buttonStyle(.plain)
    .accessibilityLabel(title)
    .popover(isPresented: $shown) {
      VStack(alignment: .leading, spacing: 10) {
        if let reason = message ?? failure.map({ l.failureText($0) }) {
          Text(verbatim: reason).font(.subheadline)
        }
        FailureDetailLine(shownDetail)
        if let retry {
          Button {
            shown = false
            retry()
          } label: {
            Text(verbatim: l.shared("error.tryAgain"))
          }
        }
      }
      .padding()
      .frame(maxWidth: 300, alignment: .leading)
      .presentationCompactAdaptation(.popover)
    }
  }
}
