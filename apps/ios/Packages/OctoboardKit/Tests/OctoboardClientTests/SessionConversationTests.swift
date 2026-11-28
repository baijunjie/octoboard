import Foundation
import OctoboardProtocol
import OctoboardTransport
import Synchronization
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private let snapshot = F.snapshot(
  consoles: [F.console(id: "c1", name: "Work")], sessions: [F.session(id: "s1", console: "c1", title: "One")])

private func assistant(_ seq: Int, _ text: String) -> F.Fields {
  ["seq": seq, "turn": 1, "kind": "assistant", "text": text]
}

private func subscribed(id: String, epoch: Int = 1, entries: [F.Fields], hasEarlier: Bool = false) -> String {
  F.frame([
    "type": "session_conversation_subscribed", "id": id, "session": "s1", "epoch": epoch, "entries": entries,
    "has_earlier": hasEarlier, "pending": [F.Fields](),
  ])
}

private func changed(epoch: Int = 1, appended: [F.Fields]? = nil, pending: [F.Fields]? = nil) -> String {
  var fields: F.Fields = ["type": "session_conversation_changed", "session": "s1", "epoch": epoch]
  if let appended { fields["appended"] = appended }
  if let pending { fields["pending"] = pending }
  return F.frame(fields)
}

/// A device whose daemon answers each conversation request with `answer`, and pings.
@MainActor
private func device(
  _ answer: @escaping @Sendable (ControlInput.Request, ScriptedConnection) -> Void
) async -> (DeviceClient, ScriptedLink, ErrorCenter) {
  let link = ScriptedLink(deviceID: "d") { connection in
    connection.deliver(snapshot)
    connection.setOnSend { request, connection in
      if request.body == .ping { connection.deliver(F.ack(id: nil)) } else { answer(request, connection) }
    }
  }
  let errors = ErrorCenter()
  let client = DeviceClient(id: "d", name: "Mac", link: link, errors: errors)
  client.start()
  await eventually { client.state == .connected }
  return (client, link, errors)
}

/// How many subscribes (or unsubscribes) the current connection carried.
@MainActor
private func sentCount(_ link: ScriptedLink, unsubscribe: Bool) -> Int {
  link.current?.sent.filter {
    switch $0.body {
    case .subscribeSessionConversation: !unsubscribe
    case .unsubscribeSessionConversation: unsubscribe
    default: false
    }
  }.count ?? 0
}

@MainActor
private func texts(_ conversation: SessionConversation) -> [String] {
  conversation.rows.map {
    switch $0.content {
    case .assistant(let text): ($0.isPending ? "…" : "") + text
    default: "?"
    }
  }
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct SessionConversationTests {
  @Test func followingTakesTheFirstPageAndTheEventsRightAfterIt() async {
    let (client, _, _) = await device { request, connection in
      guard case .subscribeSessionConversation = request.body, let id = request.id else { return }
      // The reply and an event right behind it on the connection: the event is not lost to the reply's await.
      connection.deliver(subscribed(id: id, entries: [assistant(0, "a")]))
      connection.deliver(
        changed(appended: [assistant(1, "b")], pending: [["turn": 1, "kind": "assistant", "text": "c"]]))
    }
    let conversation = DeviceConversations.of(client).conversation("s1")
    conversation.follow()
    await eventually { conversation.phase == .following && conversation.rows.count == 3 }
    #expect(texts(conversation) == ["a", "b", "…c"])
    client.stop()
  }

  @Test func leavingUnsubscribesAndKeepsWhatIsHeld() async {
    let (client, link, _) = await device { request, connection in
      switch request.body {
      case .subscribeSessionConversation: connection.deliver(subscribed(id: request.id!, entries: [assistant(0, "a")]))
      case .unsubscribeSessionConversation: connection.deliver(F.ack(id: request.id))
      default: break
      }
    }
    let conversation = DeviceConversations.of(client).conversation("s1")
    conversation.follow()
    await eventually { conversation.phase == .following }
    conversation.leave()
    await eventually {
      link.current?.sent.contains { if case .unsubscribeSessionConversation = $0.body { true } else { false } } == true
    }
    #expect(conversation.phase == .idle)
    #expect(texts(conversation) == ["a"])
    client.stop()
  }

  @Test func aReplacementTakesThePageOfTheNewEpochAndOldEventsAreDropped() async {
    let (client, link, _) = await device { request, connection in
      if case .subscribeSessionConversation = request.body {
        connection.deliver(subscribed(id: request.id!, entries: [assistant(0, "a"), assistant(1, "b")]))
      }
    }
    let conversation = DeviceConversations.of(client).conversation("s1")
    conversation.follow()
    await eventually { conversation.rows.count == 2 }
    link.current?.deliver(
      F.frame([
        "type": "session_conversation_replaced", "session": "s1", "epoch": 2, "entries": [assistant(0, "rewound")],
        "has_earlier": false, "pending": [F.Fields](),
      ]))
    link.current?.deliver(changed(epoch: 1, appended: [assistant(2, "stale")]))
    link.current?.deliver(changed(epoch: 2, appended: [assistant(1, "fresh")]))
    await eventually { texts(conversation) == ["rewound", "fresh"] }
    #expect(conversation.feed.epoch == 2)
    client.stop()
  }

  @Test func theEndOfTheFeedStopsFollowingUntilAskedAgain() async {
    let subscriptions = Mutex(0)
    let (client, link, _) = await device { request, connection in
      if case .subscribeSessionConversation = request.body {
        subscriptions.withLock { $0 += 1 }
        connection.deliver(subscribed(id: request.id!, entries: [assistant(0, "a")]))
      }
    }
    let conversation = DeviceConversations.of(client).conversation("s1")
    conversation.follow()
    await eventually { conversation.phase == .following }
    link.current?.deliver(F.frame(["type": "session_conversation_ended", "session": "s1"]))
    await eventually { conversation.phase == .ended }
    // Following again is the person's to ask; showing the view again does not.
    conversation.follow()
    #expect(conversation.phase == .ended)
    conversation.retry()
    await eventually { conversation.phase == .following }
    #expect(subscriptions.withLock { $0 } == 2)
    client.stop()
  }

  @Test func aNewConnectionFollowsAgain() async {
    let subscriptions = Mutex(0)
    let (client, link, _) = await device { request, connection in
      if case .subscribeSessionConversation = request.body {
        let count = subscriptions.withLock {
          $0 += 1
          return $0
        }
        connection.deliver(subscribed(id: request.id!, epoch: count, entries: [assistant(0, "page \(count)")]))
      }
    }
    let conversation = DeviceConversations.of(client).conversation("s1")
    conversation.follow()
    await eventually { texts(conversation) == ["page 1"] }
    link.dropCurrent(.unreachable(detail: "gone"))
    await eventually { texts(conversation) == ["page 2"] && conversation.phase == .following }
    client.stop()
  }

  @Test func earlierPagesAreReadBeforeTheEarliestEntryHeld() async {
    let (client, link, _) = await device { request, connection in
      switch request.body {
      case .subscribeSessionConversation:
        connection.deliver(subscribed(id: request.id!, entries: [assistant(5, "f")], hasEarlier: true))
      case .readSessionConversation(let read):
        connection.deliver(
          F.frame([
            "type": "session_conversation", "id": request.id!, "session": "s1", "epoch": read.epoch,
            "entries": [assistant(read.before - 1, "earlier")], "has_earlier": false,
          ]))
      default: break
      }
    }
    let conversation = DeviceConversations.of(client).conversation("s1")
    conversation.follow()
    await eventually { conversation.canLoadEarlier }
    conversation.loadEarlier()
    await eventually { texts(conversation) == ["earlier", "f"] && !conversation.loadingEarlier }
    #expect(!conversation.canLoadEarlier)
    let read = link.current?.sent.compactMap { request -> ControlInput.RequestBody.ReadSessionConversation? in
      if case .readSessionConversation(let read) = request.body { read } else { nil }
    }
    #expect(read?.first?.before == 5)
    #expect(read?.first?.epoch == 1)
    client.stop()
  }

  @Test func aDaemonThatPredatesTheFeedLeavesTheTerminalWithoutAnError() async throws {
    let (client, _, errors) = await device { request, connection in
      if case .subscribeSessionConversation = request.body {
        // How a daemon that does not know the request refuses it: no id, the type named as unknown.
        connection.deliver(
          F.error(
            id: nil, code: "unreadable_request",
            message: "unreadable request: unknown variant `subscribe_session_conversation`, expected one of `ping`",
            params: ["detail": "unknown variant `subscribe_session_conversation`, expected one of `ping`"]))
      }
    }
    let conversations = DeviceConversations.of(client)
    let conversation = conversations.conversation("s1")
    #expect(conversations.offersFeed(for: "s1"))
    conversation.follow()
    await eventually { conversation.phase == .unsupported }
    #expect(!conversations.daemonOffersFeed)
    #expect(!conversations.offersFeed(for: "s1"))
    #expect(errors.queue.isEmpty)
    client.stop()
  }

  @Test func aRefusalForTheSessionsAgentLeavesOnlyThatSessionOnTheTerminal() async {
    let (client, _, _) = await device { request, connection in
      if case .subscribeSessionConversation = request.body {
        connection.deliver(
          F.error(id: request.id, code: "provider_unsupported", message: "no", params: ["operation": "feed"]))
      }
    }
    let conversations = DeviceConversations.of(client)
    let conversation = conversations.conversation("s1")
    conversation.follow()
    await eventually { conversation.phase == .unsupported }
    #expect(conversations.daemonOffersFeed)
    #expect(!conversations.offersFeed(for: "s1"))
    #expect(conversations.offersFeed(for: "s2"))
    client.stop()
  }

  @Test func anotherRefusalIsShownWithAWayToTryAgain() async {
    let (client, _, _) = await device { request, connection in
      if case .subscribeSessionConversation = request.body {
        connection.deliver(
          F.error(id: request.id, code: "limit_exceeded", message: "Too many.", params: ["limit": "16"]))
      }
    }
    let conversation = DeviceConversations.of(client).conversation("s1")
    conversation.follow()
    await eventually {
      if case .failed(let error) = conversation.phase { error.code == "limit_exceeded" } else { false }
    }
    client.stop()
  }

  // MARK: - A subscription in flight

  @Test func leavingBeforeTheReplyUnsubscribesAndTheReplyIsNotTaken() async {
    let held = Mutex<[String]>([])
    let (client, link, _) = await device { request, connection in
      switch request.body {
      case .subscribeSessionConversation: held.withLock { $0.append(request.id!) }
      case .unsubscribeSessionConversation: connection.deliver(F.ack(id: request.id))
      default: break
      }
    }
    let conversation = DeviceConversations.of(client).conversation("s1")
    conversation.follow()
    await eventually { held.withLock { $0.count } == 1 }
    link.current?.deliver(subscribed(id: held.withLock { $0[0] }, entries: [assistant(0, "a")]))
    await eventually { conversation.phase == .following }
    conversation.leave()
    await eventually { sentCount(link, unsubscribe: true) == 1 }
    // Left once, with entries held: following again stays idle while the reply is to come.
    conversation.follow()
    await eventually { held.withLock { $0.count } == 2 }
    #expect(conversation.subscribing)
    #expect(conversation.phase == .idle)
    conversation.leave()
    #expect(!conversation.subscribing)
    link.current?.deliver(subscribed(id: held.withLock { $0[1] }, entries: [assistant(0, "a")]))
    await eventually { sentCount(link, unsubscribe: true) == 2 }
    await afterQueuedWork()
    #expect(conversation.phase == .idle)
    client.stop()
  }

  @Test func followingAndTryingAgainSendNothingWhileTheReplyIsToCome() async {
    let held = Mutex<[String]>([])
    let (client, link, _) = await device { request, connection in
      if case .subscribeSessionConversation = request.body {
        let first = held.withLock {
          $0.append(request.id!)
          return $0.count == 1
        }
        // The first is refused, so the notice offers to follow again.
        if first {
          connection.deliver(F.error(id: request.id, code: "limit_exceeded", message: "Too many.", params: [:]))
        }
      }
    }
    let conversation = DeviceConversations.of(client).conversation("s1")
    conversation.follow()
    await eventually { if case .failed = conversation.phase { true } else { false } }
    conversation.retry()
    await eventually { held.withLock { $0.count } == 2 }
    #expect(conversation.subscribing)
    conversation.retry()
    conversation.follow()
    conversation.follow(by: UUID())
    await afterQueuedWork()
    #expect(sentCount(link, unsubscribe: false) == 2)
    link.current?.deliver(subscribed(id: held.withLock { $0[1] }, entries: [assistant(0, "a")]))
    await eventually { conversation.phase == .following }
    #expect(!conversation.subscribing)
    client.stop()
  }

  @Test func aNewConnectionWhileSubscribingSubscribesOnceOnIt() async {
    let held = Mutex<[String]>([])
    let (client, link, _) = await device { request, _ in
      if case .subscribeSessionConversation = request.body { held.withLock { $0.append(request.id!) } }
    }
    let conversation = DeviceConversations.of(client).conversation("s1")
    conversation.follow()
    await eventually { held.withLock { $0.count } == 1 }
    link.dropCurrent(.unreachable(detail: "gone"))
    await eventually { held.withLock { $0.count } == 2 }
    #expect(conversation.subscribing)
    // The view showing again does not double the subscription the new connection already sent.
    conversation.follow()
    await afterQueuedWork()
    #expect(sentCount(link, unsubscribe: false) == 1)
    link.current?.deliver(subscribed(id: held.withLock { $0[1] }, entries: [assistant(0, "b")]))
    await eventually { conversation.phase == .following && texts(conversation) == ["b"] }
    client.stop()
  }

  @Test func aViewThatAppearsBeforeTheOneItReplacesDisappearsKeepsItFollowed() async {
    let (client, link, _) = await device { request, connection in
      switch request.body {
      case .subscribeSessionConversation: connection.deliver(subscribed(id: request.id!, entries: [assistant(0, "a")]))
      case .unsubscribeSessionConversation: connection.deliver(F.ack(id: request.id))
      default: break
      }
    }
    let conversation = DeviceConversations.of(client).conversation("s1")
    let old = UUID()
    let new = UUID()
    conversation.follow(by: old)
    await eventually { conversation.phase == .following }
    conversation.follow(by: new)
    conversation.leave(by: old)
    await afterQueuedWork()
    #expect(conversation.phase == .following)
    #expect(sentCount(link, unsubscribe: true) == 0)
    conversation.leave(by: new)
    await eventually { sentCount(link, unsubscribe: true) == 1 }
    #expect(conversation.phase == .idle)
    client.stop()
  }
}

@MainActor
@Suite struct SessionViewChoicesTests {
  @Test func theConversationViewIsTheOnlyViewWithoutTheFeed() {
    #expect(SessionViewMode.shown(choice: .messages, default: .messages, feedOffered: false) == .terminal)
    #expect(SessionViewMode.shown(choice: nil, default: .messages, feedOffered: true) == .messages)
    #expect(SessionViewMode.shown(choice: nil, default: .terminal, feedOffered: true) == .terminal)
    #expect(SessionViewMode.shown(choice: .messages, default: .terminal, feedOffered: true) == .messages)
  }

  @Test func eachSessionRemembersItsChoicePerDeviceAcrossLaunches() {
    let storage = MemoryStorage()
    let choices = SessionViewChoices(storage: storage)
    #expect(choices.choice(device: "d", session: "s") == nil)
    choices.choose(.terminal, device: "d", session: "s")
    choices.choose(.messages, device: "other", session: "s")
    let next = SessionViewChoices(storage: storage)
    #expect(next.choice(device: "d", session: "s") == .terminal)
    #expect(next.choice(device: "other", session: "s") == .messages)
  }

  @Test func aChoiceEarlierBuildsStoredForTheMessageViewStillOpensIt() throws {
    let storage = MemoryStorage()
    storage.set(
      try JSONEncoder().encode([["d/s", "conversation"], ["d/t", "terminal"], ["d/u", "newer"]]),
      forKey: SessionViewChoices.storageKey)
    let choices = SessionViewChoices(storage: storage)
    #expect(choices.choice(device: "d", session: "s") == .messages)
    #expect(choices.choice(device: "d", session: "t") == .terminal)
    #expect(choices.choice(device: "d", session: "u") == nil)
  }

  @Test func theEarliestChoicesAreForgottenPastTheLimit() {
    let choices = SessionViewChoices(storage: MemoryStorage())
    for index in 0...SessionViewChoices.maxSessions {
      choices.choose(.terminal, device: "d", session: "s\(index)")
    }
    #expect(choices.choice(device: "d", session: "s0") == nil)
    #expect(choices.choice(device: "d", session: "s1") == .terminal)
  }

  @Test func theDefaultViewIsHeldWithTheClientSettings() {
    let storage = MemoryStorage()
    let store = ClientSettingsStore(storage: storage)
    #expect(store.settings.sessionView == .messages)
    store.settings.sessionView = .terminal
    #expect(ClientSettingsStore(storage: storage).settings.sessionView == .terminal)
  }

  @Test func aDefaultViewEarlierBuildsStoredForTheMessageViewIsKept() {
    let storage = MemoryStorage()
    storage.set(
      try? JSONSerialization.data(withJSONObject: ["sessionView": "conversation", "appLock": true]),
      forKey: ClientSettingsStore.storageKey)
    let settings = ClientSettingsStore(storage: storage).settings
    #expect(settings.sessionView == .messages)
    #expect(settings.appLock)
  }
}
