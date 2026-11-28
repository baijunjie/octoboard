import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A session's terminal and composer, with a Resume card when interrupted. An archived session shows its read-only
/// history with a Reopen card (`docs/product/conversation-view-of-interrupted-and-archived-sessions.md`).
struct SessionContent: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  let reachable: Bool
  @Binding var navigation: NavigationState
  @Environment(\.localizer) private var l

  var body: some View {
    if session.status == .archived {
      ArchivedSessionView(client: client, session: session, navigation: $navigation)
    } else {
      // Keep the terminal view when the same session stops or starts again, and follow a new stream when it changes.
      SessionTerminalView(client: client, session: session, card: card, reachable: reachable)
        .id(session.id)
        .overlay(alignment: .top) {
          if let questions = client.questions.offered(session), questions.collapsed {
            QuestionsBanner(client: client, questions: questions)
          }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
          StandingNoticeBanner(
            client: client, session: session, reachable: reachable && session.holderLink != .pending
          )
          .id(session.id)
        }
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

}

extension EnvironmentValues {
  /// Whether the card takes its compact form, with its sentence and button sharing a row (`SessionCardFitting`).
  @Entry var compactSessionCard = false
  /// Whether a session's card shows nothing, for now: the terminal view sets it where no form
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
      .buttonStyle(.primary)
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
