import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The selected session's view: its message view or its conversation view (its terminal), with the composer below; an
/// interrupted session's under the "Not running" card offering Resume, an archived one's read-only history under the
/// card that offers Reopen (`docs/product/conversation-view-of-interrupted-and-archived-sessions.md`).
///
/// A session opens in the view the person last switched it to (`SessionViewSwitch`, in the top bar), else in the
/// client-held default; where the daemon offers no conversation feed for it, the conversation view is the only view and
/// no switch is shown.
struct SessionContent: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  @Binding var navigation: NavigationState
  @Environment(\.localizer) private var l
  @Environment(\.clientSettings) private var settings
  @Environment(\.paneLayout) private var paneLayout

  var body: some View {
    if session.status == .archived {
      ArchivedSessionView(client: client, session: session, navigation: $navigation)
    } else {
      // One branch whatever the card, so a session that stops or starts again keeps its view (and its following of
      // the conversation) rather than having it built anew.
      shown(card: card)
    }
  }

  /// The card over the session's view: an interrupted session's, offering Resume, unless it is switching accounts.
  private var card: AnyView? {
    guard session.status == .interrupted, client.store.statuses.shown(session) != .switching else { return nil }
    return AnyView(
      StoppedSessionCard(
        client: client, session: session, sentence: l.shared("terminal.notRunning"),
        action: l.shared("terminal.resume")))
  }

  /// Whether the session's view is in reach: no panel over it at narrow width.
  private var reachable: Bool {
    !(paneLayout.narrow && navigation.overlay != nil)
  }

  @ViewBuilder private func shown(card: AnyView?) -> some View {
    let conversations = DeviceConversations.of(client)
    let conversation = conversations.conversation(session.id)
    let offered = conversations.offersFeed(for: session.id)
    let choices = SessionViewChoices.shared
    let mode = SessionViewMode.shown(
      choice: choices.choice(device: client.id, session: session.id),
      default: settings?.settings.sessionView ?? .messages, feedOffered: offered)
    Group {
      switch mode {
      case .messages:
        SessionMessageView(
          client: client, session: session, conversation: conversation, card: card,
          showTerminal: { choices.choose(.terminal, device: client.id, session: session.id) },
          reachable: reachable
        )
        .id(session.id)
      case .terminal:
        // Keyed by session, so moving to another session's terminal is one view leaving its stream and another
        // coming to the next one's, each counted by its stream.
        SessionTerminalView(client: client, session: session, card: card, reachable: reachable)
          .id(session.id)
      }
    }
    // Over either view, the message view replacing the terminal here: the content and its corner controls (Take over,
    // Watch) move down under it. Keyed by session, so each session's view starts its own banner.
    .safeAreaInset(edge: .top, spacing: 0) {
      StandingNoticeBanner(
        client: client, session: session, reachable: reachable && session.holderLink != .pending
      )
      .id(session.id)
    }
  }
}

/// The top bar's switch between a session's message view and its conversation view, shown only where the daemon offers
/// the conversation feed for it; an archived session keeps its history view and has none. The top bar places it.
struct SessionViewSwitch: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  @Environment(\.localizer) private var l
  @Environment(\.clientSettings) private var settings

  /// Whether `session` of `client` shows the switch.
  @MainActor
  static func isShown(client: DeviceClient, session: ControlOutput.Session?) -> Bool {
    guard let session, session.status != .archived else { return false }
    return DeviceConversations.of(client).offersFeed(for: session.id)
  }

  var body: some View {
    let choices = SessionViewChoices.shared
    let mode = SessionViewMode.shown(
      choice: choices.choice(device: client.id, session: session.id),
      default: settings?.settings.sessionView ?? .messages, feedOffered: true)
    let other: SessionViewMode = mode == .messages ? .terminal : .messages
    Button {
      choices.choose(other, device: client.id, session: session.id)
    } label: {
      Image(systemName: other == .terminal ? "apple.terminal.on.rectangle" : "bubble.left.and.text.bubble.right")
    }
    .accessibilityLabel(
      Text(verbatim: l.app(other == .terminal ? "sessionView.showTerminal" : "sessionView.showMessages")))
  }
}

extension EnvironmentValues {
  /// Whether a session's card takes its compact form, its sentence and button on one row: the message view and the
  /// conversation view set it where the full card does not fit above the composer (`SessionCardFitting`).
  @Entry var compactSessionCard = false
  /// Whether a session's card shows nothing, for now: the message view and the conversation view set it where no form
  /// of it fits above the composer while its field has the keyboard (`SessionCardFitting`). The card stays, keeping a
  /// resume under way.
  @Entry var collapsedSessionCard = false
}

/// The card of a session with no process: what it is, and the one button that starts it again. It is hidden while the
/// resume is under way, and comes back when the daemon refuses it. Compact (`compactSessionCard`), the two share a row.
struct StoppedSessionCard: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  let sentence: String
  let action: String
  @State private var resuming = false
  @Environment(\.localizer) private var l
  @Environment(\.compactSessionCard) private var compact
  @Environment(\.collapsedSessionCard) private var collapsed

  var body: some View {
    // A container that stays when the card goes (modifiers on a `Group` would go with the card itself).
    ZStack {
      if !resuming && session.switchingAccount != true && !collapsed { card }
    }
    // The button VoiceOver was on went with the card, as the resume began or as the card collapsed for the keyboard:
    // once it is gone, have VoiceOver find its place again in what is left on screen. Told from here, which stays,
    // after the update that removed the card.
    .onChange(of: resuming || collapsed) { _, gone in
      if gone { DispatchQueue.main.async { postLayoutChanged() } }
    }
  }

  private var card: some View {
    let layout =
      compact
      ? AnyLayout(HStackLayout(spacing: 12)) : AnyLayout(VStackLayout(spacing: 10))
    return layout {
      Text(verbatim: sentence).font(.headline)
      Button {
        resuming = true
        Task {
          await SessionSelection.resume(session, client: client, localizer: l)
          // Accepted, the session's own status says it is starting; refused, the card is back.
          resuming = false
        }
      } label: {
        Text(verbatim: action).frame(minWidth: 120)
      }
      .buttonStyle(.borderedProminent)
      .controlSize(.large)
    }
    .padding(compact ? 6 : 20)
    .padding(.leading, compact ? 8 : 0)
    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
    .shadow(radius: 12, y: 4)
    .padding(.horizontal, 16)
    .padding(.vertical, compact ? 6 : 16)
    .accessibilityElement(children: .contain)
  }
}
