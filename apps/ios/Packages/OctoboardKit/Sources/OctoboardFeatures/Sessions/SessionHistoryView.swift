import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// An archived session's view: the read-only history of what was said in it, read from the agent's own record, with the
/// card that offers Reopen over it. Its terminal is out of reach until the session is reopened.
struct ArchivedSessionView: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  @Binding var navigation: NavigationState
  @Environment(\.localizer) private var l

  var body: some View {
    // The card sits over the bottom as an inset, so the last messages scroll clear of it at any text size.
    SessionHistoryView(client: client, session: session, navigation: $navigation)
      .safeAreaInset(edge: .bottom, spacing: 0) {
        StoppedSessionCard(
          client: client, session: session, sentence: l.shared("terminal.archived"),
          action: l.shared("sidebar.session.reopen"))
      }
  }
}

/// The history, read afresh each time it is shown and again when the connection comes back; nothing is kept between
/// showings ("Session history" in `docs/product/session-history.md`).
struct SessionHistoryView: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  @Binding var navigation: NavigationState
  @State private var state = SessionHistoryState.loading
  @State private var attempt = 0
  @Environment(\.localizer) private var l

  private struct Load: Equatable {
    var session: String
    var connected: Bool
    var attempt: Int
  }

  var body: some View {
    VStack(spacing: 0) {
      header
      Divider()
      content
    }
    .task(id: Load(session: session.id, connected: client.isConnected, attempt: attempt)) {
      guard client.isConnected else { return }
      if case .messages = state {} else { state = .loading }
      state = await client.readHistory(of: session.id)
    }
  }

  private var header: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(verbatim: l.shared("history.title")).font(.headline)
      if let ownerID = session.boundTo, let owner = client.store.sessions[ownerID] {
        Button {
          SessionSelection.select(owner, client: client, navigation: $navigation, localizer: l, resume: false)
        } label: {
          Text(verbatim: l.shared("history.owner", l.isolated(SessionFormat.title(owner)))).touchTarget()
        }
        .buttonStyle(.plain)
        .foregroundStyle(.tint)
      }
      VStack(alignment: .leading, spacing: 0) {
        if let ended = session.endedAt {
          Text(verbatim: l.shared("session.meta.archived", SessionFormat.date(ended, l)))
        }
        Text(verbatim: l.shared("session.meta.created", SessionFormat.date(session.startedAt, l)))
      }
      .font(.caption)
      .foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
  }

  @ViewBuilder
  private var content: some View {
    switch state {
    case .loading:
      VStack(spacing: 10) {
        ProgressView()
        Text(verbatim: l.shared("history.loading")).foregroundStyle(.secondary)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    case .empty:
      ContentUnavailableView(l.shared("history.empty"), systemImage: "text.bubble")
    case .unavailable:
      ContentUnavailableView {
        Label(l.shared("history.unavailable"), systemImage: "text.bubble")
      } description: {
        Text(
          verbatim: l.sentences([l.shared("history.unavailable.description"), l.shared("history.unavailable.remedy")]))
      }
    case .failed(let error):
      ContentUnavailableView {
        Label(l.shared("history.failed"), systemImage: "exclamationmark.triangle")
      } description: {
        if case .daemon(let daemon) = error {
          Text(verbatim: l.sentence(daemon))
          FailureDetails(l.unwordedText(daemon))?.inUnavailableView()
        }
      } actions: {
        Button {
          attempt += 1
        } label: {
          Text(verbatim: l.shared("connection.retry"))
        }
      }
    case .messages(let messages):
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 10) {
          ForEach(Array(messages.enumerated()), id: \.offset) { _, message in
            HistoryMessageView(message: message)
          }
        }
        .padding(16)
      }
      .accessibilityLabel(l.shared("history.messages"))
    }
  }
}

/// One message under the name of who it came from and, where the record dated it, when: the user's on a soft accent
/// surface, the agent's reply, rendered as Markdown, on a neutral one. A speaker this build does not know (a newer
/// daemon's) is named by nothing, and its text is shown as written on the neutral surface.
private struct HistoryMessageView: View {
  let message: ControlOutput.HistoryMessage
  @Environment(\.localizer) private var l

  var body: some View {
    let fromUser = message.speaker == .user
    let speakerKey = SessionHistoryState.speakerKey(message.speaker)
    VStack(alignment: .leading, spacing: 4) {
      if speakerKey != nil || message.at != nil {
        HStack {
          if let speakerKey {
            Text(verbatim: l.shared(speakerKey)).font(.caption.weight(.semibold))
          }
          if let at = message.at {
            Text(verbatim: SessionFormat.date(at, l)).font(.caption2).foregroundStyle(.secondary)
          }
        }
      }
      Text(Self.rendered(message.text, markdown: message.speaker == .agent))
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(12)
    .background(
      fromUser ? Color.accentColor.opacity(0.14) : Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 12)
    )
  }

  /// A reply as Markdown, read inline with its line breaks kept; text that does not parse stays as written.
  private static func rendered(_ text: String, markdown: Bool) -> AttributedString {
    guard markdown else { return AttributedString(text) }
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
    return (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
  }
}
