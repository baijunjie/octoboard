import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A running or starting session's terminal with its composer below (`docs/product/conversation-view.md`): attached as
/// a watcher once the session is past `starting`, held while its process cannot be reached, and its saved preview
/// shown read-only once it has no process, behind the card that offers Resume.
struct SessionTerminalView: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  /// Shown over the preview of a session with no process: its card.
  var card: AnyView?
  /// Whether the view is in reach: no panel over it at narrow width.
  var reachable = true
  @Environment(\.clientSettings) private var clientSettings
  @Environment(\.localizer) private var l

  /// How the terminal is reached for the session's state.
  private enum Mode: Equatable {
    case starting, live, preview
  }

  private var mode: Mode {
    switch session.status {
    case .starting: .starting
    case .interrupted, .archived: .preview
    default: .live
    }
  }

  // A push hides the session but keeps its view in the stack. Keep the same live screen and scrollback
  // until the session itself leaves, even if the device view is removed while the panel is on top.
  @State private var attachment: SessionAttachment?
  @State private var shortcutsShown = false
  @State private var terminalFocused = false
  @State private var keyboardTop: CGFloat?
  @State private var sessionBottom: CGFloat = 0
  static let shortcutHeight = ComposerBudget.strip + 3 * touchTargetSide

  var body: some View {
    let composerOffered = SessionStatuses.offersComposer(session, queueOffered: client.store.queueOffered)
    let shortcutsAvailable = mode == .live && !held && session.switchingAccount != true
    let terminals = DeviceTerminals.of(client)
    let stream = terminals.stream(session.id)
    // The height offered to the view, which the composer shares its own out within, read whatever the view holds: its
    // own height would follow the composer's.
    GeometryReader { proxy in
      // With a landscape keyboard and predictions there may be room for just the terminal strip, one line
      // and the composer buttons. Let the keyboard and shortcuts take turns there, keeping the toggle's choice.
      let cramped = composerOffered && proxy.size.height < Self.shortcutHeight
      let visible = shortcutsAvailable && shortcutsShown && !cramped
      // The card over the preview of a session with no process, fitted above the composer (`SessionCardFitting`).
      SessionCardFitting(card: card, height: proxy.size.height) { fitted in
        VStack(spacing: 0) {
          TerminalScreen(
            client: client, stream: stream, name: SessionFormat.title(session), cover: cover,
            onPasteImage: mode == .live && PastedImage.isTaken(by: session, in: client.store)
              ? { data in paste(data) } : nil,
            // Quote writes the selection into the composer below, which only a session with one offers; a shell
            // terminal's would run the quoted lines, so it has none.
            onQuote: mode != .preview ? { text in terminals.composer(session.id).quote(text) } : nil,
            fontSize: clientSettings?.settings.conversationFontSize, reachable: reachable,
            shortcutsShown: $shortcutsShown, hasComposer: composerOffered, shortcutsFit: !cramped,
            terminalFocused: $terminalFocused
          )
          // Over the terminal, never growing its frame: a card taller than the room left to it (its compact form kept
          // with the keyboard down at the largest text sizes) pushed the composer off the bottom.
          .overlay(alignment: .bottom) {
            if let card = fitted.view { card }
          }
          if composerOffered {
            ComposerBar(
              client: client, session: session, composer: terminals.composer(session.id), reachable: reachable,
              availableHeight: max(0, proxy.size.height - (visible ? touchTargetSide : 0)),
              aboveHeight: fitted.aboveHeight, onFit: fitted.composerFit,
              dismissTerminalKeyboard: terminalFocused
                ? {
                  #if os(iOS)
                    _ = (stream.engine as? TerminalSurface)?.engine.resignFirstResponder()
                  #endif
                } : nil
            )
            .environment(\.terminalShortcutToggle, shortcutsAvailable ? $shortcutsShown : nil)
            .environment(\.shortcutsNeedKeyboardSpace, cramped)
          }
        }
      }
      .onChange(of: shortcutsShown) {
        #if os(iOS)
          if shortcutsShown && cramped, let surface = stream.engine as? TerminalSurface,
            surface.engine.isFirstResponder
          {
            _ = surface.engine.resignFirstResponder()
          }
        #endif
      }
    }
    #if os(iOS)
      // A pushed panel and a sheet can close in one transition without SwiftUI updating its keyboard safe
      // area. In a full-screen phone window, reserve only the part of the session still behind the keyboard.
      .padding(.bottom, keyboardTop.map { max(0, sessionBottom - $0) } ?? 0)
      .onGeometryChange(for: CGFloat.self) {
        $0.frame(in: .global).maxY
      } action: {
        sessionBottom = $0
      }
      .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { note in
        guard UIDevice.current.userInterfaceIdiom == .phone, let screen = note.object as? UIScreen,
          let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
        else { return }
        keyboardTop = frame.maxY >= screen.bounds.maxY ? frame.minY : nil
      }
      .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
        keyboardTop = nil
      }
      .declaresPageBackground(Color(uiColor: TerminalPalette.surface))
    #endif
    .modifier(SoftwareKeyboardVisibility())
    .onAppear {
      if attachment == nil { attachment = SessionAttachment(stream) }
      follow(stream, userInitiated: true)
    }
    .onDisappear { if reachable { attachment = nil } }
    // A status change is not the person turning to the terminal: only appearing and Reconnect are.
    .onChange(of: mode) { follow(stream, userInitiated: false) }
    .onChange(of: shortcutsAvailable) { if !shortcutsAvailable { shortcutsShown = false } }
    .onChange(of: held) { stream.setHeld(held) }
  }

  /// Whether the terminal's process cannot be reached: a session with no process shows its preview, which needs none.
  private var held: Bool {
    session.holderLink == .pending && mode != .preview
  }

  private var cover: TerminalCover? {
    if held { return .holderPending }
    if session.switchingAccount == true { return .switching }
    switch mode {
    case .starting: return .loading(l.shared("terminal.starting"))
    case .live: return .loading(l.shared("terminal.loading"))
    case .preview: return nil
    }
  }

  /// Attaches, waits or shows the preview for the session's state.
  private func follow(_ stream: TerminalStream, userInitiated: Bool) {
    stream.setHeld(held)
    switch mode {
    case .starting:
      // A starting session has no process to attach to yet; its record changing says when it has.
      stream.live = false
      stream.detach()
    case .live:
      stream.live = true
      if stream.phase == .idle || stream.phase == .closed || stream.showingPreview {
        stream.attach(userInitiated: userInitiated)
      }
    case .preview:
      stream.live = false
      if !stream.showingPreview { stream.showPreview() }
    }
  }

  /// Saves an image pasted into the terminal for the session and pastes its path into the attached terminal.
  private func paste(_ data: Data) {
    let stream = DeviceTerminals.of(client).stream(session.id)
    TerminalImagePaste.paste(data, client: client, session: session.id, l: l) { text in
      // The destination is checked again once saved: nothing goes to a terminal that takes no input by now.
      stream.paste(text)
    }
  }
}

@MainActor
private final class SessionAttachment {
  let stream: TerminalStream

  init(_ stream: TerminalStream) {
    self.stream = stream
    stream.viewAppeared()
  }

  deinit {
    Task { @MainActor [stream] in stream.viewDisappeared() }
  }
}
