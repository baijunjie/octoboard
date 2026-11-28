import OctoboardClient
import SwiftUI

#if os(iOS)
  import UIKit
#endif

/// What covers a terminal besides its connection's own covers, decided by its owner (a session's or a shell's view).
enum TerminalCover: Equatable {
  /// The target's process cannot be reached: the turning arc, with the heading and line, and nothing sent.
  case holderPending
  /// A session switching its account.
  case switching
  /// Until the first output is on screen: the loading message (resuming, starting, loading).
  case loading(String)
}

/// A terminal on screen, a session's or a shell terminal's: the stream's engine drawn by the surface, the covers of its
/// connection (reconnecting, disconnected with Reconnect, the process out of reach, loading) and the watch and take
/// over control. Reusable for any target; what differs is its owner's (`cover`, `onPasteImage`).
struct TerminalScreen: View {
  let client: DeviceClient
  let stream: TerminalStream
  /// The name the terminal's region is known by (the session's or terminal's).
  var name: String
  var cover: TerminalCover?
  /// Takes an image the person pastes with no text; nil for a terminal that takes none.
  var onPasteImage: ((Data) -> Void)?
  /// Takes the selection the person chose Quote for in the terminal's editing menu; nil offers no Quote.
  var onQuote: ((String) -> Void)?
  @Environment(\.localizer) private var l
  @Environment(\.clientSettings) private var clientSettings
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.openURL) private var openURL
  @State private var bareAfterWait = false
  /// The file a tapped path link opened, shown in the viewer over the terminal.
  @State private var linkedFile: LinkedFile?

  var body: some View {
    ZStack(alignment: .topTrailing) {
      surface
        .accessibilityHidden(cover == .holderPending)
      watchControl
      coverView
    }
    .task(id: stream.phase) {
      // An agent that prints nothing does not keep the loading cover up: ten seconds connected show the bare terminal.
      bareAfterWait = false
      guard stream.phase == .open else { return }
      try? await Task.sleep(for: .seconds(10))
      bareAfterWait = true
    }
    .onAppear { stream.pathLinks?.open = { open($0) } }
    .sheet(item: $linkedFile) { file in
      NavigationStack {
        FileViewerScreen(client: client, target: file.target)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) {
              Button(l.shared("common.close")) { linkedFile = nil }
            }
          }
      }
    }
  }

  /// A tapped path link opens its file in the viewer over the terminal, as a remote window of the desktop application
  /// opens it ("Opened from the terminal" in `docs/product/file-viewer.md`): it shows only that file, with no Previous
  /// or Next, and leaves the Files panel as it is.
  private func open(_ target: PathLinkTarget) {
    let project = client.pathLinkProject(of: stream.target)
    switch PathLinkOpening(target, project: project) {
    case .projectFile(let project, let worktree, let path, let line):
      linkedFile = LinkedFile(target: FileTarget(project: project, worktree: worktree, path: path, line: line))
    case .linkedFile(let project, let path, let line):
      linkedFile = LinkedFile(
        target: FileTarget(project: project ?? "", path: path, line: line, linkedPath: path))
    case nil:
      break
    }
  }

  @ViewBuilder private var surface: some View {
    #if os(iOS)
      TerminalSurfaceView(
        stream: stream, fontSize: CGFloat(clientSettings?.settings.terminalFontSize ?? 15), dark: colorScheme == .dark,
        onPasteImage: onPasteImage, onQuote: onQuote.map { quote in (l.shared("common.quote"), quote) },
        openURL: { openURL($0) }, inputLabel: l.shared("terminal.input"), label: { l.app($0.labelKey) })
    #else
      Color.black
    #endif
  }

  /// Take over while watching a terminal whose size another client holds; Watch while taken over.
  @ViewBuilder private var watchControl: some View {
    if stream.watchingSupported == true, stream.phase == .open, stream.painted, cover != .holderPending,
      cover != .switching
    {
      let taken = stream.participating
      Button {
        if taken { stream.watch() } else { stream.takeOver() }
      } label: {
        Label {
          Text(verbatim: l.app(taken ? "terminal.watch" : "terminal.takeOver"))
        } icon: {
          Image(systemName: taken ? "eye" : "arrow.up.left.and.arrow.down.right")
        }
        .font(.footnote.weight(.semibold))
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(.regularMaterial, in: Capsule())
        .touchTarget()
      }
      .buttonStyle(.plain)
      .padding(8)
      .accessibilityHint(Text(verbatim: l.app(taken ? "terminal.watch.hint" : "terminal.takeOver.hint")))
    }
  }

  @ViewBuilder private var coverView: some View {
    if cover == .holderPending {
      coverPanel(arc: true) {
        Text(verbatim: l.shared("terminal.holderPending.title")).font(.headline)
        Text(verbatim: l.shared("terminal.holderPending.body")).font(.subheadline).foregroundStyle(.secondary)
      }
      // Named after the terminal, with what the cover says as its value, so VoiceOver reads both.
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(Text(verbatim: name))
      .accessibilityValue(
        Text(
          verbatim: l.sentences([l.shared("terminal.holderPending.title"), l.shared("terminal.holderPending.body")])))
    } else if cover == .switching {
      coverPanel(arc: false) { Text(verbatim: l.shared("terminal.switchingAccount")).font(.headline) }
    } else if stream.trouble == .reconnecting {
      coverPanel(arc: true) { Text(verbatim: l.shared("terminal.reconnecting")).font(.headline) }
        .announcedOnAppear(l.shared("terminal.reconnecting"))
    } else if stream.trouble == .disconnected {
      ContentUnavailableView {
        Label(l.shared("terminal.disconnected"), systemImage: "powerplug")
      } actions: {
        if client.isConnected {
          Button(l.shared("terminal.reconnect")) { stream.reconnectNow() }
            .buttonStyle(.borderedProminent)
        }
      }
      .background(.background)
      .announcedOnAppear(l.shared("terminal.disconnected"))
    } else if case .loading(let message) = cover, !stream.painted, !(bareAfterWait && stream.phase == .open) {
      coverPanel(arc: false) { Text(verbatim: message).font(.headline) }
    }
  }

  private func coverPanel(arc: Bool, @ViewBuilder content: () -> some View) -> some View {
    VStack(spacing: 10) {
      if arc {
        ReconnectArc()
      } else {
        ProgressView().controlSize(.large)
      }
      content()
    }
    .multilineTextAlignment(.center)
    .padding(24)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(.background.opacity(0.92))
  }
}

/// A file a path link opened, as the sheet's item.
private struct LinkedFile: Identifiable {
  let id = UUID()
  var target: FileTarget
}

/// The amber turning arc of a terminal reconnecting; still under reduced motion.
private struct ReconnectArc: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var turning = false

  var body: some View {
    Circle()
      .trim(from: 0, to: 0.7)
      .stroke(Color.orange, style: StrokeStyle(lineWidth: 3, lineCap: .round))
      .frame(width: 32, height: 32)
      .rotationEffect(.degrees(turning ? 360 : 0))
      .animation(reduceMotion ? nil : .linear(duration: 1.2).repeatForever(autoreverses: false), value: turning)
      .onAppear { turning = true }
      .accessibilityHidden(true)
  }
}

#if os(iOS)
  /// The surface in SwiftUI. One surface per view: a view built afresh (a card sliding in again) brings a new engine,
  /// and the stream attaches again for its paint.
  private struct TerminalSurfaceView: UIViewRepresentable {
    let stream: TerminalStream
    var fontSize: CGFloat
    var dark: Bool
    var onPasteImage: ((Data) -> Void)?
    /// The editing menu's Quote: its title and what takes the selection.
    var onQuote: (title: String, take: (String) -> Void)?
    var openURL: (URL) -> Void
    /// The label of the terminal's rows on screen, the surface's own element (its links are elements of their own).
    var inputLabel: String
    var label: (KeyAccessoryBar.Key) -> String

    func makeUIView(context: Context) -> TerminalSurface {
      let surface = TerminalSurface(frame: .zero)
      surface.setFontSize(fontSize)
      surface.setDark(dark)
      bind(surface)
      return surface
    }

    /// Draws `stream` on `surface`, letting go of a stream it drew before: a view kept while its stream changes
    /// shows the new one.
    private func bind(_ surface: TerminalSurface) {
      if let old = surface.stream, old.engine === surface { old.engine = nil }
      surface.stream = stream
      stream.engine = surface
      stream.onCopy = { UIPasteboard.general.string = $0 }
      // A stream attached for an earlier view paints into this one anew.
      stream.engineReplaced()
    }

    func updateUIView(_ surface: TerminalSurface, context: Context) {
      if surface.stream !== stream { bind(surface) }
      surface.setFontSize(fontSize)
      surface.setDark(dark)
      surface.openURL = openURL
      surface.inputLabel = inputLabel
      surface.engine.onPasteImage = onPasteImage
      surface.setKeyLabels(label)
      surface.engine.quote = onQuote
    }

    static func dismantleUIView(_ surface: TerminalSurface, coordinator: ()) {
      if let stream = surface.stream, stream.engine === surface { stream.engine = nil }
    }
  }
#endif
