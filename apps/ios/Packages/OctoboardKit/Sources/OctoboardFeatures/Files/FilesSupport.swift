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
