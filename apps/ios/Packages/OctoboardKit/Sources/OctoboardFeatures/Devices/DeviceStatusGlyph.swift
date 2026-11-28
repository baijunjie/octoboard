import SwiftUI

/// The leading icon of a device's row, which alone shows its connection state there, as the desktop app's Remote
/// devices rows do. Each state differs in shape as well as color, so it never rests on color alone. Every state takes
/// the same box, so the name beside it never moves when the state changes. The row names the state for VoiceOver; the
/// icon itself is hidden.
struct DeviceStatusGlyph: View {
  enum Kind {
    /// Connected: a server in the success color.
    case connected
    /// Connecting or reconnecting: the inline spinner in system blue, as the state's badge is.
    case busy
    /// The connection failed, or the daemon's version does not match: a crashed server in the danger color.
    case failed
    /// Not connected: a crossed-out server in the secondary color, which does not read as an error.
    case idle
  }

  let kind: Kind
  @ScaledMetric private var size: CGFloat = 20

  var body: some View {
    Group {
      switch kind {
      case .connected: LucideIcon.server.view(size: 20).foregroundStyle(SemanticForeground.successMark.color)
      case .busy: LoadingIndicator.inline(tint: .blue)
      case .failed: LucideIcon.serverCrash.view(size: 20).foregroundStyle(SemanticForeground.dangerMark.color)
      case .idle: LucideIcon.serverOff.view(size: 20).foregroundStyle(Color.secondary)
      }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}
