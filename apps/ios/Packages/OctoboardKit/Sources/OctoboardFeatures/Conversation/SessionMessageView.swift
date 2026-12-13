import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A session shown in its message view (`docs/product/message-view.md`, fed by
/// `docs/product/live-conversation-feed.md`): the entries the daemon's feed publishes, followed live while the view is
/// shown, earlier pages read as the person scrolls up, the card of the prompt the agent waits on under the tool call it
/// belongs to, and the composer below. The session's terminal is not attached meanwhile.
struct SessionMessageView: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  @Bindable var conversation: SessionConversation
  /// Shown over the message view of a session with no process: its card.
  var card: AnyView?
  /// Switches the session to its conversation view, for a prompt the app has no form for.
  var showTerminal: () -> Void = {}
  /// Whether the view is in reach: no panel over it at narrow width.
  var reachable = true
  @Environment(\.localizer) private var l
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  /// Whether the list follows the newest entry.
  @State private var follow = ConversationFollow()
  /// The row at the top when an earlier page was asked for, kept in place once the page is in.
  @State private var keptAtTop: String?
  /// This view's name as a viewer of the conversation, so a view of the same session that replaces it can appear
  /// before this one disappears without leaving the conversation unfollowed.
  @State private var viewer = UUID()
  /// The content's height, the container's size, and whether the content's end is in view.
  private struct ContentExtent: Equatable {
    var height: Double
    var container: CGSize
    var bottomShown: Bool
  }

  /// The mark at the end of the list the view scrolls to.
  private static let bottom = "conversation-bottom"
  /// The bottom, at the leading edge: a row wider than the view never moves the list sideways.
  private static let bottomLeading = UnitPoint(x: 0, y: 1)

  private var live: Bool {
    session.status != .interrupted && session.status != .archived
  }

  var body: some View {
    // The height offered to the view, which the composer shares its own out within: a reader takes what it is offered
    // whatever its content, where the view's own height followed the composer's, so the composer's share of it shrank
    // as the composer grew, and its queue list came and went without end.
    GeometryReader { proxy in
      content(height: proxy.size.height)
    }
    .onAppear {
      // Only one view of the session is shown at a time: the terminal is not attached behind the message view.
      let stream = DeviceTerminals.of(client).stream(session.id)
      stream.live = false
      stream.detach()
      conversation.follow(by: viewer)
    }
    .onDisappear { conversation.leave(by: viewer) }
    .onChange(of: session.interaction, initial: true) { conversation.interaction.update(session.interaction) }
  }

  private func content(height: CGFloat) -> some View {
    SessionCardFitting(card: card, height: height) { fitted in
      VStack(spacing: 0) {
        // The card of a session with no process sits over the bottom as an inset, so the end of the list scrolls clear
        // of it at any text size, fitted above the composer (`SessionCardFitting`).
        list.safeAreaInset(edge: .bottom, spacing: 0) {
          if let card = fitted.view { card }
        }
        if SessionStatuses.offersComposer(session, queueOffered: client.store.queueOffered) {
          Divider()
          // The card tells an answer that did not go through, and takes the answer where it has a form: the composer
          // neither tells that failure again nor says to answer in the terminal.
          ComposerBar(
            client: client, session: session, composer: DeviceTerminals.of(client).composer(session.id),
            hiddenNotices: Set([conversation.interaction.failureCode].compactMap { $0 }),
            waitingNoteApplies: conversation.interaction.leavesAnswerToTerminal(session.interaction),
            reachable: reachable, availableHeight: height, aboveHeight: fitted.aboveHeight,
            onFit: fitted.composerFit)
        }
      }
    }
  }

  private var list: some View {
    ScrollViewReader { proxy in
      scroller(proxy)
    }
  }

  /// Scrolls to the newest entry. Done through the reader rather than `scrollPosition` or `defaultScrollAnchor`, which
  /// reach the scroll views nested in the rows too (a diff, a code block) and moved the list sideways.
  private func toBottom(_ proxy: ScrollViewProxy) {
    proxy.scrollTo(Self.bottom, anchor: Self.bottomLeading)
  }

  private func scroller(_ proxy: ScrollViewProxy) -> some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 14) {
        if conversation.feed.hasEarlier && conversation.phase == .following {
          earlier
        }
        let anchor = InteractionCardState.anchor(of: conversation.interaction.shown?.interaction, in: conversation.rows)
        ForEach(conversation.rows) { row in
          ConversationRowView(row: row, expanded: $conversation.expanded)
            .id(row.id)
            // Each row as wide as the list, never wider: a wide row (a long code line) neither widens the list nor
            // pushes the other rows aside.
            .containerRelativeFrame(.horizontal, alignment: .leading) { width, _ in max(0, width - 28) }
            .clipped()
          if row.id == anchor { interactionCard }
        }
        if conversation.rows.isEmpty { empty }
        if anchor == nil { interactionCard }
        if client.store.statuses.shown(session) == .working && live { working }
        notice
        // The content's end, so a scroll to it leaves the bottom in view as `ConversationFollow` measures it.
        Color.clear.frame(height: 12).id(Self.bottom)
      }
      .padding(.horizontal, 14)
      .padding(.top, 12)
    }
    // Dragging the conversation lowers the keyboard, which gives the composer back its room (its queued messages, where
    // only their count fitted beside the keyboard).
    .scrollDismissesKeyboard(.interactively)
    // Named as the archive's record of a session's messages is, which also tells the list from the scroll views
    // inside its rows and the composer's.
    .accessibilityLabel(l.shared("history.messages"))
    .onScrollPhaseChange { _, phase in follow.scrolling = phase != .idle }
    .onScrollGeometryChange(for: Bool.self) { geometry in
      geometry.contentOffset.y + geometry.containerSize.height >= geometry.contentSize.height - 40
    } action: { _, nearBottom in
      follow.moved(nearBottom: nearBottom)
    }
    // A row that grows after it is drawn (a card working out its diff, Markdown laid out) keeps the list at the
    // bottom while it is pinned.
    .onScrollGeometryChange(for: ContentExtent.self) { geometry in
      ContentExtent(
        height: geometry.contentSize.height, container: geometry.containerSize,
        bottomShown: geometry.contentOffset.y + geometry.containerSize.height >= geometry.contentSize.height - 1)
    } action: { old, new in
      let scroll =
        old.container != new.container
        ? follow.relaidOut(height: new.height, bottomShown: new.bottomShown)
        : follow.resized(to: new.height, bottomShown: new.bottomShown)
      if scroll { toBottom(proxy) }
    }
    .onChange(of: dynamicTypeSize) {
      if follow.relaidOut() { toBottom(proxy) }
    }
    .onChange(of: conversation.revision) {
      if follow.added() { toBottom(proxy) }
    }
    .onChange(of: client.store.statuses.shown(session) == .working) {
      if follow.added() { toBottom(proxy) }
    }
    .onChange(of: conversation.interaction.shown?.id) {
      if follow.added() { toBottom(proxy) }
    }
    .onChange(of: conversation.loadingEarlier) {
      guard !conversation.loadingEarlier, let kept = keptAtTop else { return }
      keptAtTop = nil
      proxy.scrollTo(kept, anchor: .top)
    }
    // Opens at the newest entry.
    .onAppear { toBottom(proxy) }
  }

  /// The card of the prompt the agent waits on, while the session runs.
  @ViewBuilder private var interactionCard: some View {
    if live, conversation.interaction.shown != nil {
      InteractionCardView(client: client, session: session, state: conversation.interaction, showTerminal: showTerminal)
        .containerRelativeFrame(.horizontal, alignment: .leading) { width, _ in max(0, width - 28) }
    }
  }

  /// The row at the top that reads the page before as it comes into view.
  private var earlier: some View {
    HStack {
      Spacer()
      if conversation.loadingEarlier {
        ProgressView().controlSize(.small)
      } else {
        Button {
          loadEarlier()
        } label: {
          Text(verbatim: l.app("conversation.loadEarlier")).touchTarget()
        }
        .font(.footnote)
        .buttonStyle(.borderless)
      }
      Spacer()
    }
    // Read as the top comes into view once the person has scrolled up; the button asks for it otherwise.
    .onAppear { if !follow.pinned { loadEarlier() } }
  }

  private func loadEarlier() {
    guard conversation.canLoadEarlier else { return }
    keptAtTop = conversation.rows.first?.id
    conversation.loadEarlier()
  }

  @ViewBuilder private var empty: some View {
    switch conversation.phase {
    case .loading, .idle:
      placeholder { ProgressView() }
    case .following:
      placeholder {
        Text(verbatim: l.shared(session.status == .starting ? "terminal.starting" : "history.empty"))
          .foregroundStyle(.secondary)
      }
    default:
      EmptyView()
    }
  }

  private func placeholder(@ViewBuilder _ content: () -> some View) -> some View {
    HStack {
      Spacer()
      content()
      Spacer()
    }
    .padding(.vertical, 40)
  }

  private var working: some View {
    HStack(spacing: 8) {
      ProgressView().controlSize(.small)
      Text(verbatim: l.shared(ShownStatus.working.labelKey)).font(.footnote).foregroundStyle(.secondary)
    }
    .accessibilityElement(children: .combine)
  }

  /// Why the conversation is not followed, with the way to follow it again.
  @ViewBuilder private var notice: some View {
    switch conversation.phase {
    case .ended:
      noticeBox(l.app("conversation.ended"))
    case .failed(let error):
      noticeBox(l.sentence(error))
    default:
      EmptyView()
    }
  }

  private func noticeBox(_ text: String) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Image(systemName: "exclamationmark.circle").foregroundStyle(.orange)
      Text(verbatim: text).font(.footnote).frame(maxWidth: .infinity, alignment: .leading)
      if conversation.subscribing {
        ProgressView().controlSize(.small)
      } else {
        Button {
          conversation.retry()
        } label: {
          Text(verbatim: l.app("conversation.followAgain")).touchTarget()
        }
        .font(.footnote)
        .buttonStyle(.borderless)
        .disabled(!client.isConnected)
      }
    }
    .padding(10)
    .background(Color.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
  }
}
