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

/// The terminal surface and connection covers shared by sessions and shells.
struct TerminalScreen: View {
  var reveal = ComposerReveal()
  @State private var quoted: SessionComposer?
  let client: DeviceClient
  let stream: TerminalStream
  /// The name the terminal's region is known by (the session's or terminal's).
  var name: String
  var cover: TerminalCover?
  /// Takes an image the person pastes with no text; nil for a terminal that takes none.
  var onPasteImage: ((Data) -> Void)?
  /// Takes the selection the person chose Quote for in the terminal's editing menu; nil offers no Quote.
  var onQuote: ((String) -> Void)?
  var fontSize: Int?
  private let horizontalInset: CGFloat = 8
  /// Whether this terminal is available for input.
  var reachable = true
  /// Sessions can toggle the row. A shell has no toggle and always shows it.
  var shortcutsShown: Binding<Bool>?
  var hasComposer = false
  var shortcutsFit = true
  @Binding var terminalFocused: Bool
  @Environment(\.softwareKeyboardShown) private var keyboardShown
  @Environment(\.localizer) private var l
  @Environment(\.clientSettings) private var clientSettings
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.openURL) private var openURL
  @State private var bareAfterWait = false
  /// The file a tapped path link opened, shown in the viewer over the terminal.
  @State private var linkedFile: LinkedFile?

  var body: some View {
    VStack(spacing: 0) {
      display
        .frame(maxWidth: .infinity, minHeight: 0, maxHeight: .infinity)
        .clipped()
        .padding(.top, 6)
        .padding(.horizontal, horizontalInset)
      #if os(iOS)
        HStack(spacing: 0) {
          if shortcutsShown == nil || (shortcutsShown?.wrappedValue == true && shortcutsFit && stream.live) {
            TerminalShortcutBar(
              stream: stream, shown: shortcutsShown, enabled: keysEnabled, macHost: client.store.host?.os == .macos)
          } else if !hasComposer && keysEnabled {
            Button {
              shortcutsShown?.wrappedValue = true
            } label: {
              LucideIcon.keyboard.actionIcon(size: 22).frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel(l.app("terminal.shortcuts"))
          }
          if !hasComposer && terminalFocused && keyboardShown {
            Button {
              _ = (stream.engine as? TerminalSurface)?.engine.resignFirstResponder()
            } label: {
              KeyboardDismissIcon().foregroundStyle(.tint).frame(width: 44, height: 44).contentShape(
                Rectangle())
            }
            .accessibilityLabel(l.app("terminal.key.hideKeyboard"))
          }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.horizontal, horizontalInset)
        .background(.bar)
      #endif
    }
    #if os(iOS)
      .background {
        let palette = colorScheme == .dark ? TerminalPalette.dark : .light
        Color(uiColor: TerminalPalette.color(palette.background))
        .ignoresSafeArea(.container, edges: [.top, .horizontal])
      }
    #endif
  }

  private var keysEnabled: Bool {
    reachable && client.isConnected && stream.live && stream.phase == .open && stream.acceptsInput
      && cover != .switching && cover != .holderPending
  }

  private var display: some View {
    ZStack(alignment: .topTrailing) {
      surface
        .accessibilityHidden(cover == .holderPending)
      coverView
    }
    .loadingToast(loadingMessage)
    .task(id: stream.phase) {
      // An agent that prints nothing does not keep the loading cover up: ten seconds connected show the bare terminal.
      bareAfterWait = false
      guard stream.phase == .open else { return }
      try? await Task.sleep(for: .seconds(10))
      if !Task.isCancelled { bareAfterWait = true }
    }
    .onAppear { stream.pathLinks?.open = { open($0) } }
    .toastSheet(
      item: $linkedFile,
      onDismiss: {
        if let quoted { reveal(quoted, focus: true) }
        quoted = nil
      }
    ) { file in
      NavigationStack {
        FileViewerScreen(client: client, target: file.target)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) {
              CloseButton { linkedFile = nil }
            }
          }
      }
      .viewerSelection(client: client, project: file.target.project) { composer in
        quoted = composer
        linkedFile = nil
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
        stream: stream,
        fontSize: CGFloat(
          fontSize ?? clientSettings?.settings.terminalFontSize ?? ClientSettings.defaultTerminalFontSize),
        dark: colorScheme == .dark, reachable: reachable, hasComposer: hasComposer,
        onPasteImage: onPasteImage, onQuote: onQuote.map { quote in (l.shared("common.quote"), quote) },
        openURL: { openURL($0) }, inputLabel: l.shared("terminal.input"), focused: $terminalFocused)
    #else
      Color.black
    #endif
  }

  private var loadingMessage: String? {
    guard reachable, client.isConnected, cover != .holderPending, cover != .switching else { return nil }
    if stream.trouble == .reconnecting { return l.shared("terminal.reconnecting") }
    if stream.trouble == nil, case .loading(let message) = cover, !stream.painted,
      !(bareAfterWait && stream.phase == .open)
    {
      return message
    }
    return nil
  }

  @ViewBuilder private var coverView: some View {
    if !client.isConnected {
      EmptyView()
    } else if cover == .holderPending {
      coverPanel {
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
      coverPanel { Text(verbatim: l.shared("terminal.switchingAccount")).font(.headline) }
    } else if stream.trouble == .disconnected {
      ContentUnavailableView {
        Label {
          Text(verbatim: l.shared("terminal.disconnected"))
        } icon: {
          LucideIcon.unplug.view(size: 48)
        }
      } description: {
        Text(verbatim: l.emptyMessage("terminal.disconnected"))
      } actions: {
        Button(l.shared("terminal.reconnect")) { stream.reconnectNow() }
          .buttonStyle(.primary)
      }
      .background(.background)
      .announcedOnAppear(l.shared("terminal.disconnected"))
    }
  }

  private func coverPanel(@ViewBuilder content: () -> some View) -> some View {
    VStack(spacing: 10) {
      LoadingIndicator().accessibilityHidden(true)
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

#if os(iOS)
  /// The surface in SwiftUI. One surface per view: a view built afresh (a card sliding in again) brings a new engine,
  /// and the stream attaches again for its paint.
  private struct TerminalSurfaceView: UIViewRepresentable {
    let stream: TerminalStream
    var fontSize: CGFloat
    var dark: Bool
    var reachable: Bool
    var hasComposer: Bool
    var onPasteImage: ((Data) -> Void)?
    /// The editing menu's Quote: its title and what takes the selection.
    var onQuote: (title: String, take: (String) -> Void)?
    var openURL: (URL) -> Void
    /// The label of the terminal's rows on screen, the surface's own element (its links are elements of their own).
    var inputLabel: String
    @Binding var focused: Bool

    func makeUIView(context: Context) -> TerminalSurface {
      let surface = TerminalSurface(frame: .zero)
      surface.setFontSize(fontSize)
      surface.setDark(dark)
      surface.stream = stream
      return surface
    }

    func updateUIView(_ surface: TerminalSurface, context: Context) {
      if surface.stream !== stream { surface.stream = stream }
      surface.setFontSize(fontSize)
      surface.setDark(dark)
      // SwiftTerm clears the system shortcuts for its own accessory. Restore them on iPad so moving
      // between the terminal and the editor keeps the same keyboard height even without predictions.
      if hasComposer, surface.traitCollection.userInterfaceIdiom == .pad,
        surface.engine.inputAssistantItem.leadingBarButtonGroups.isEmpty
      {
        let defaults = surface.inputAssistantItem
        surface.engine.inputAssistantItem.leadingBarButtonGroups = defaults.leadingBarButtonGroups
        surface.engine.inputAssistantItem.trailingBarButtonGroups = defaults.trailingBarButtonGroups
      }
      // The surface owns its UIKit accessibility elements, so the SwiftUI overlay must also hide them here.
      surface.coveredByPanel = !reachable
      surface.accessibilityElementsHidden = !reachable
      surface.isUserInteractionEnabled = reachable
      if !reachable, surface.engine.isFirstResponder { _ = surface.engine.resignFirstResponder() }
      surface.openURL = openURL
      surface.inputLabel = inputLabel
      surface.engine.onPasteImage = onPasteImage
      surface.engine.focusChanged = { [weak surface, _focused] in
        DispatchQueue.main.async {
          guard let surface else { return }
          _focused.wrappedValue = surface.engine.isFirstResponder
        }
      }
      surface.engine.quote = onQuote
    }

    static func dismantleUIView(_ surface: TerminalSurface, coordinator: ()) {
      surface.stream = nil
    }
  }
#endif

/// The icon and value describe this client's participation. Another active client can still supply the grid.
struct TerminalSizeButton: View {
  let stream: TerminalStream
  var buttonSide: CGFloat? = nil
  @Environment(\.localizer) private var l

  var body: some View {
    if stream.watchingSupported == true, stream.phase == .open, stream.painted, !stream.held {
      let local = stream.participating
      let action = l.app(local ? "terminal.size.follow" : "terminal.size.local")
      Button {
        if local { stream.watch() } else { stream.takeOver() }
      } label: {
        // Swap the two outlines immediately, even if the toolbar supplies an animated transaction.
        (local ? LucideIcon.scaling : .eye).actionIcon(size: 19)
          .frame(width: buttonSide, height: buttonSide)
          .contentShape(Rectangle())
          .contentTransition(.identity)
          .transaction(value: local) { transaction in
            transaction.animation = nil
            transaction.disablesAnimations = true
          }
      }
      .accessibilityLabel(Text(verbatim: l.app("terminal.size.title")))
      .accessibilityValue(Text(verbatim: l.app(local ? "terminal.size.active" : "terminal.size.shared")))
      .accessibilityHint(Text(verbatim: l.sentences([action, l.app("terminal.size.hint")])))
      .help(Text(verbatim: action))
    }
  }
}

extension EnvironmentValues {
  @Entry var softwareKeyboardShown = false
}

/// A hardware keyboard can leave the terminal or editor focused with only the input assistant on screen.
struct SoftwareKeyboardVisibility: ViewModifier {
  @State private var shown = false

  func body(content: Content) -> some View {
    #if os(iOS)
      content
        .environment(\.softwareKeyboardShown, shown)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { note in
          guard let screen = note.object as? UIScreen,
            let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
          else { return }
          // Allow for a single accessory row and the home indicator below it.
          shown = screen.bounds.intersection(frame).height > 2 * touchTargetSide
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
          shown = false
        }
    #else
      content
    #endif
  }
}
