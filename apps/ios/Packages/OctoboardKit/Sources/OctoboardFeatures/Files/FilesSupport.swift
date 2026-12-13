import OctoboardClient
import OctoboardProtocol
import SwiftUI

extension Localizer {
  /// A failed read in words, as the Files panel shows it in place of what could not be loaded.
  func failureText(_ failure: BrowseFailure) -> String {
    switch failure {
    case .connectionLost: return shared("connection.error.connectionClosed")
    case .unreadable: return shared("error.unexpectedReply")
    case .daemon(let error):
      switch error.code {
      case "invalid_path": return shared("viewer.error.invalidPath")
      case "file_not_found": return shared("viewer.error.fileNotFound")
      case "permission_denied": return shared("viewer.error.permissionDenied.summary")
      case "outside_scope": return shared("viewer.error.outsideScope")
      case "unsupported_file_type": return shared("viewer.error.unsupportedFileType")
      case "source_changed": return shared("browser.error.folderChanged")
      default: return message(error)
      }
    }
  }

  /// The daemon's English text a failed read's words leave out (`unwordedText`), behind Error details where the
  /// failure is shown; nil for a failure of the connection or of the reply, which the app words whole.
  func failureDetail(_ failure: BrowseFailure) -> String? {
    guard case .daemon(let error) = failure else { return nil }
    return unwordedText(error)
  }
}

/// A failure shown in place of what could not be loaded: its heading, the reason with the daemon's text it leaves out
/// behind Error details (`Localizer.failureDetail`), and Try again.
struct FailureView: View {
  var title: String
  var failure: BrowseFailure?
  var retry: (() -> Void)?
  @Environment(\.localizer) private var l

  var body: some View {
    ContentUnavailableView {
      Label {
        Text(verbatim: title)
      } icon: {
        Image(systemName: "exclamationmark.triangle")
      }
    } description: {
      if let failure {
        Text(verbatim: l.failureText(failure))
        FailureDetails(l.failureDetail(failure))?.inUnavailableView()
      }
    } actions: {
      if let retry {
        Button(action: retry) { Text(verbatim: l.shared("error.tryAgain")) }
          .buttonStyle(.bordered)
      }
    }
  }
}

/// A line of progress for something being read.
struct LoadingLine: View {
  var text: String

  var body: some View {
    HStack(spacing: 8) {
      ProgressView()
      Text(verbatim: text).foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, alignment: .center)
    .padding(.vertical, 24)
    .accessibilityElement(children: .combine)
  }
}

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

/// A red failure mark that opens a popover with the reason and Try again: a browse failure's, or a message already
/// worded (why a queued message was not sent), with the daemon's English text its words leave out on a line under it,
/// as the desktop's mark passes its `detail`.
struct FailureMark: View {
  var title: String
  var message: String?
  /// The daemon's English text a message already worded leaves out; a browse failure's is read from it.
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

  /// The daemon's English text under the reason.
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

/// A turning arrow for Refresh while its reads are out.
struct RefreshGlyph: View {
  var spinning: Bool
  @State private var angle = 0.0
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Image(systemName: "arrow.clockwise")
      .rotationEffect(.degrees(angle))
      .onChange(of: spinning, initial: true) { _, on in
        guard !reduceMotion else { return }
        if on {
          withAnimation(.linear(duration: 1.4).repeatForever(autoreverses: false)) { angle = 360 }
        } else {
          withAnimation(.default) { angle = 0 }
        }
      }
  }
}
