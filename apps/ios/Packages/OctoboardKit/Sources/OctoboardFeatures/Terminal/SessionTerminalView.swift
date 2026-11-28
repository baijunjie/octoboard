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

  var body: some View {
    let terminals = DeviceTerminals.of(client)
    let stream = terminals.stream(session.id)
    // The height offered to the view, which the composer shares its own out within, read whatever the view holds: its
    // own height would follow the composer's (see `SessionMessageView`).
    GeometryReader { proxy in
      // The card over the preview of a session with no process, fitted above the composer (`SessionCardFitting`).
      SessionCardFitting(card: card, height: proxy.size.height) { fitted in
        VStack(spacing: 0) {
          TerminalScreen(
            client: client, stream: stream, name: SessionFormat.title(session), cover: cover,
            onPasteImage: mode == .live && PastedImage.isTaken(by: session, in: client.store)
              ? { data in paste(data) } : nil,
            // Quote writes the selection into the composer below, which only a session with one offers; a shell
            // terminal's would run the quoted lines, so it has none.
            onQuote: mode != .preview ? { text in terminals.composer(session.id).quote(text) } : nil
          )
          // Over the terminal, never growing its frame: a card taller than the room left to it (its compact form kept
          // with the keyboard down at the largest text sizes) pushed the composer off the bottom.
          .overlay(alignment: .bottom) {
            if let card = fitted.view { card }
          }
          if SessionStatuses.offersComposer(session, queueOffered: client.store.queueOffered) {
            Divider()
            ComposerBar(
              client: client, session: session, composer: terminals.composer(session.id), reachable: reachable,
              availableHeight: proxy.size.height, aboveHeight: fitted.aboveHeight, onFit: fitted.composerFit)
          }
        }
      }
    }
    .onAppear {
      stream.viewAppeared()
      follow(stream, userInitiated: true)
    }
    .onDisappear { stream.viewDisappeared() }
    // A status change is not the person turning to the terminal: only appearing and Reconnect are.
    .onChange(of: mode) { follow(stream, userInitiated: false) }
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
