import Foundation
import Observation
import OctoboardProtocol

/// One session's conversation as the native view follows it: subscribed while the view shows it
/// (`subscribe_session_conversation`), unsubscribed when it goes, followed again on each new connection, read further
/// back a page at a time (`read_session_conversation`), and taken anew on a replacement.
///
/// The feed's replies and events are taken from the device's event stream in the order they came, never from a
/// request's awaited reply, so an event that follows a reply on the connection is never applied before it.
@MainActor
@Observable
public final class SessionConversation {
  public enum Phase: Equatable, Sendable {
    /// Not followed (the view is not shown, or the connection is gone).
    case idle
    /// Subscribing, with nothing held yet.
    case loading
    case following
    /// The daemon stopped following it (the session was deleted, or reading it failed); following it again is the
    /// person's to ask.
    case ended
    /// The subscription was refused.
    case failed(DaemonError)
    /// The daemon offers no feed for it: one that predates the feed, or a refusal for its agent. The terminal is the
    /// only view then.
    case unsupported
  }

  /// How many entries a page asks for.
  public static let pageSize = 50

  public let session: String
  public private(set) var feed = ConversationFeed()
  public private(set) var rows: [ConversationRow] = []
  public private(set) var phase: Phase = .idle
  public private(set) var loadingEarlier = false
  /// Whether a subscription was sent and its reply has not come: following again sends nothing meanwhile, and the
  /// view shows progress in place of the way to follow again.
  public private(set) var subscribing = false
  /// Counts the changes to `rows`, so a view follows them without comparing the rows.
  public private(set) var revision = 0
  /// The tool calls whose cards are open, by row id, kept across replacements.
  public var expanded: Set<String> = []
  /// The card of the session's pending interaction.
  public let interaction: InteractionCardState

  /// Called when the daemon refused the feed's requests as unknown, which holds for every session of the device.
  @ObservationIgnored var onDaemonLacksFeed: (() -> Void)?
  @ObservationIgnored private let send: (ControlInput.RequestBody) async throws(RequestError) -> ControlOutput.Event
  /// The views that show the conversation and want it followed. A set rather than a flag, so a view that replaces
  /// another of the same session may appear before the one it replaces disappears.
  @ObservationIgnored private var viewers: Set<UUID> = []
  private var wanted: Bool { !viewers.isEmpty }
  @ObservationIgnored private var subscription = 0
  /// The last subscribe or unsubscribe sent: each waits for the one before, so they reach the daemon in order.
  @ObservationIgnored private var lastChange: Task<Void, Never>?

  public init(
    session: String, send: @escaping (ControlInput.RequestBody) async throws(RequestError) -> ControlOutput.Event
  ) {
    self.session = session
    self.send = send
    interaction = InteractionCardState(session: session)
  }

  /// Whether more entries can be read before the earliest held.
  public var canLoadEarlier: Bool { phase == .following && feed.hasEarlier && !loadingEarlier }

  /// The viewer of a caller that is the only one to follow the conversation.
  public static let soleViewer = UUID(uuid: (0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0))

  /// Starts following, for a view that shows the conversation, named by `viewer`.
  public func follow(by viewer: UUID = soleViewer) {
    viewers.insert(viewer)
    guard !subscribing else { return }
    switch phase {
    case .idle, .failed: subscribe()
    case .loading, .following, .ended, .unsupported: break
    }
  }

  /// Stops following, for the view `viewer` that no longer shows it; what is held stays, to be shown at once next
  /// time. The conversation is followed on while another view shows it.
  public func leave(by viewer: UUID = soleViewer) {
    viewers.remove(viewer)
    guard !wanted, subscribing || phase == .following || phase == .loading else { return }
    // A reply still to come is not taken: the unsubscribe goes after the subscribe it answers.
    subscription += 1
    subscribing = false
    if phase == .following || phase == .loading { phase = .idle }
    let session = session
    let send = send
    let previous = lastChange
    lastChange = Task {
      await previous?.value
      _ = try? await send(.unsubscribeSessionConversation(.init(session: session)))
    }
  }

  /// Follows again after the feed ended or the subscription was refused.
  public func retry() {
    guard !subscribing else { return }
    switch phase {
    case .ended, .failed, .idle: subscribe()
    default: break
    }
  }

  /// Reads the page before the earliest entry held.
  public func loadEarlier() {
    guard canLoadEarlier, let epoch = feed.epoch, let before = feed.earliestSeq else { return }
    loadingEarlier = true
    let body = ControlInput.RequestBody.readSessionConversation(
      .init(session: session, epoch: epoch, before: before, limit: Self.pageSize))
    Task {
      defer { loadingEarlier = false }
      // The page itself is taken from the event stream (`handle`); a refusal (`conversation_not_followed`) is
      // followed by the end of the feed, which says what became of it.
      _ = try? await send(body)
    }
  }

  private func subscribe() {
    subscription += 1
    let current = subscription
    subscribing = true
    if feed.epoch == nil { phase = .loading }
    let body = ControlInput.RequestBody.subscribeSessionConversation(.init(session: session, limit: Self.pageSize))
    let previous = lastChange
    lastChange = Task {
      await previous?.value
      do {
        _ = try await send(body)
        guard current == subscription else { return }
        subscribing = false
        phase = .following
      } catch RequestError.daemon(let error) {
        guard current == subscription else { return }
        subscribing = false
        switch error.code {
        case "unreadable_request":
          phase = .unsupported
          onDaemonLacksFeed?()
        case "provider_unsupported":
          phase = .unsupported
        default:
          phase = .failed(error)
        }
      } catch {
        // The connection went; the next one's snapshot follows it again.
        guard current == subscription else { return }
        subscribing = false
        phase = .idle
      }
    }
  }

  /// Takes the device's events that concern this conversation.
  func handle(_ event: ControlOutput.Event) {
    switch event {
    case .sessionConversationSubscribed(let page) where page.session == session:
      feed.reset(epoch: page.epoch, entries: page.entries, hasEarlier: page.hasEarlier, pending: page.pending)
      rebuild()
    case .sessionConversation(let page) where page.session == session && loadingEarlier:
      if feed.prepend(epoch: page.epoch, entries: page.entries, hasEarlier: page.hasEarlier) { rebuild() }
    case .sessionConversationChanged(let change) where change.session == session:
      if feed.apply(epoch: change.epoch, appended: change.appended, updated: change.updated, pending: change.pending) {
        rebuild()
      }
    case .sessionConversationReplaced(let page) where page.session == session:
      feed.reset(epoch: page.epoch, entries: page.entries, hasEarlier: page.hasEarlier, pending: page.pending)
      rebuild()
    case .sessionConversationEnded(let ended) where ended.session == session:
      subscription += 1
      subscribing = false
      phase = .ended
    case .snapshot:
      // A new connection follows nothing yet, and a subscription sent on the one before is answered on none.
      guard phase != .unsupported else { return }
      if subscribing {
        subscription += 1
        subscribing = false
      }
      if phase == .following || phase == .loading { phase = .idle }
      if wanted && phase == .idle { subscribe() }
    default:
      break
    }
  }

  /// Drops a refusal of the feed, for a daemon that has been replaced since.
  func forgetRefusal() {
    if phase == .unsupported { phase = .idle }
  }

  private func rebuild() {
    rows = ConversationRows.of(feed)
    revision += 1
  }
}

/// One device's followed conversations, and whether its daemon offers the feed at all.
@MainActor
@Observable
public final class DeviceConversations {
  @ObservationIgnored public let client: DeviceClient
  @ObservationIgnored private var conversations: [String: SessionConversation] = [:]
  /// The daemon version that refused the feed's requests as unknown; a daemon of another version is asked again.
  private var lacksFeedVersion: String?

  private static let registry = PerDevice { DeviceConversations(client: $0) }

  /// The conversations of `client`'s device, made on first use and kept until the device is removed.
  public static func of(_ client: DeviceClient) -> DeviceConversations { registry.of(client) }

  public init(client: DeviceClient) {
    self.client = client
    client.addObserver { [weak self] event in self?.handle(event) }
  }

  /// Whether the daemon offers the feed: false once it refused the feed's requests as unknown, until a daemon of
  /// another version is reached.
  public var daemonOffersFeed: Bool { lacksFeedVersion == nil }

  /// Whether `session` can be shown as a conversation.
  public func offersFeed(for session: String) -> Bool {
    daemonOffersFeed && conversations[session]?.phase != .unsupported
  }

  /// The conversation of `session`, made on first use.
  public func conversation(_ session: String) -> SessionConversation {
    if let conversation = conversations[session] { return conversation }
    let conversation = make(session)
    conversations[session] = conversation
    return conversation
  }

  private func make(_ session: String) -> SessionConversation {
    let client = client
    let conversation = SessionConversation(session: session) { body throws(RequestError) in
      try await client.request(body)
    }
    conversation.onDaemonLacksFeed = { [weak self] in
      guard let self else { return }
      self.lacksFeedVersion = self.client.daemon?.daemonVersion ?? ""
    }
    return conversation
  }

  private func handle(_ event: ControlOutput.Event) {
    if case .sessionDeleted(let deleted) = event {
      conversations.removeValue(forKey: deleted.session)
      return
    }
    // A daemon of another version (updated, or another daemon at the device's address) is asked again.
    if case .snapshot = event, let version = lacksFeedVersion, client.daemon?.daemonVersion != version {
      lacksFeedVersion = nil
      for conversation in conversations.values { conversation.forgetRefusal() }
    }
    for conversation in conversations.values { conversation.handle(event) }
  }
}
