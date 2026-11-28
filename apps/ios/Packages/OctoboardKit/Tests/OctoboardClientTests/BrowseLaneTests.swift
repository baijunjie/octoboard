import Foundation
import OctoboardProtocol
import OctoboardTransport
import Synchronization
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// The lane's places and its supersede rule, without a connection.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct BrowseLaneTests {
  @Test func requestsPastTheBoundWaitTheirTurnInOrder() async throws {
    let lane = BrowseLane(places: 2)
    let first = try await lane.acquire()
    let second = try await lane.acquire()
    #expect(lane.used == 2)
    let order = Mutex<[Int]>([])
    let third = Task { @MainActor in
      let ticket = try await lane.acquire()
      order.withLock { $0.append(3) }
      return ticket
    }
    let fourth = Task { @MainActor in
      let ticket = try await lane.acquire()
      order.withLock { $0.append(4) }
      return ticket
    }
    await eventually { lane.waitingCount == 2 }
    lane.release(first)
    let thirdTicket = try await third.value
    #expect(order.withLock { $0 } == [3])
    #expect(lane.used == 2)
    lane.release(second)
    _ = try await fourth.value
    #expect(order.withLock { $0 } == [3, 4])
    lane.release(thirdTicket)
    #expect(lane.used == 1)
  }

  @Test func aRequestThatMayComeInPartsHoldsTwoPlaces() async throws {
    let lane = BrowseLane(places: 3)
    let paged = try await lane.acquire(units: 2)
    #expect(lane.used == 2)
    let waiting = Task { @MainActor in try await lane.acquire(units: 2) }
    await eventually { lane.waitingCount == 1 }
    #expect(lane.used == 2)
    lane.release(paged)
    let next = try await waiting.value
    #expect(lane.used == 2)
    lane.release(next)
    lane.release(next)
    #expect(lane.used == 0)
  }

  @Test func aNewerRequestInTheSlotDropsTheOneStillWaiting() async throws {
    let lane = BrowseLane(places: 1)
    let blocker = try await lane.acquire()
    let older = Task { @MainActor in try await lane.acquire(slot: "viewer") }
    await eventually { lane.waitingCount == 1 }
    let newer = Task { @MainActor in try await lane.acquire(slot: "viewer") }
    await eventually { lane.waitingCount == 1 }
    await #expect(throws: BrowseLane.Failure.superseded) { try await older.value }
    lane.release(blocker)
    let ticket = try await newer.value
    #expect(!ticket.superseded)
    #expect(lane.used == 1)
  }

  @Test func aRequestAlreadyOutKeepsItsPlacesUntilAnswered() async throws {
    let lane = BrowseLane(places: 2)
    let older = try await lane.acquire(slot: "viewer")
    let newer = try await lane.acquire(slot: "viewer")
    #expect(older.superseded)
    #expect(!newer.superseded)
    // Both count: the daemon counts the newer before it gives the older up.
    #expect(lane.used == 2)
    lane.release(older)
    #expect(lane.used == 1)
  }

  @Test func otherSlotsAreLeftAlone() async throws {
    let lane = BrowseLane(places: 4)
    let viewer = try await lane.acquire(slot: "viewer")
    let list = try await lane.acquire(slot: "list")
    _ = try await lane.acquire()
    #expect(!viewer.superseded && !list.superseded)
  }

  @Test func anAcknowledgedSearchSupersededIsReleasedByItsSuccessorsFirstAnswer() async throws {
    let lane = BrowseLane(places: 4)
    let search = try await lane.acquire(slot: "content-search")
    lane.acknowledgedSearch(search)
    let next = try await lane.acquire(slot: "content-search")
    #expect(lane.used == 2)
    lane.answered(next)
    #expect(lane.used == 1)
    lane.release(next)
    #expect(lane.used == 0)
  }

  @Test func resetDropsEverything() async throws {
    let lane = BrowseLane(places: 1)
    _ = try await lane.acquire()
    let waiting = Task { @MainActor in try await lane.acquire() }
    await eventually { lane.waitingCount == 1 }
    lane.reset()
    await #expect(throws: BrowseLane.Failure.closed) { try await waiting.value }
    #expect(lane.used == 0)
  }

  @Test func requestsOutAtAResetGiveNothingBackWhenTheyEnd() async throws {
    let lane = BrowseLane(places: 2)
    let out = try await lane.acquire(units: 2, slot: "viewer")
    lane.reset()
    let fresh = try await lane.acquire(units: 2)
    #expect(lane.used == 2)
    lane.release(out)
    #expect(lane.used == 2)
    let waiting = Task { @MainActor in try await lane.acquire() }
    await eventually { lane.waitingCount == 1 }
    lane.release(fresh)
    _ = try await waiting.value
    #expect(lane.used == 1)
  }
}

/// Joining a reply read in parts.
@Suite struct ReplyAssemblyTests {
  private func part(_ reply: String, offset: Int, size: Int, handle: String = "h1") throws
    -> ControlOutput.Event.ReplyPart
  {
    let frame = F.replyPart(id: "r1", handle: handle, of: reply, offset: offset, partBytes: size)
    guard case .replyPart(let part) = try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8))
    else { throw ReplyAssembly.Failure.unexpectedPart }
    return part
  }

  @Test func partsJoinIntoTheReplyAsOneFrameWouldCarryIt() throws {
    let reply = F.projectFile(
      id: "r1", project: "p", path: "README.md", text: "héllo wörld, " + String(repeating: "x", count: 50))
    var assembly = try ReplyAssembly(first: part(reply, offset: 0, size: 17))
    #expect(!assembly.isComplete)
    #expect(assembly.nextOffset == 17)
    while !assembly.isComplete {
      try assembly.append(part(reply, offset: assembly.nextOffset, size: 17))
    }
    #expect(assembly.fraction == 1)
    guard case .projectFile(let file) = try assembly.event() else {
      Issue.record("not a project_file")
      return
    }
    #expect(file.id == "r1")
    #expect(file.file.text?.hasPrefix("héllo wörld") == true)
  }

  @Test func aPartFromElsewhereIsRefused() throws {
    let reply = F.projectFile(id: "r1", project: "p", path: "a", text: String(repeating: "y", count: 100))
    var assembly = try ReplyAssembly(first: part(reply, offset: 0, size: 20))
    #expect(throws: ReplyAssembly.Failure.unexpectedPart) { try assembly.append(part(reply, offset: 40, size: 20)) }
    #expect(throws: ReplyAssembly.Failure.unexpectedPart) {
      try assembly.append(part(reply, offset: 20, size: 20, handle: "h2"))
    }
  }

  @Test func anIncompleteReplyIsNotRead() throws {
    let reply = F.projectFile(id: "r1", project: "p", path: "a", text: "abc")
    let assembly = try ReplyAssembly(first: part(reply, offset: 0, size: 10))
    #expect(throws: ReplyAssembly.Failure.unreadableReply) { try assembly.event() }
  }
}

/// `DeviceClient.browse` against a scripted daemon: parts, slots and the fallback to whole replies.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct BrowseRequestTests {
  private func connectedClient(_ onBrowse: @escaping @Sendable (ControlInput.BrowseRequest, ScriptedConnection) -> Void)
    async -> (DeviceClient, ScriptedLink)
  {
    let link = ScriptedLink(deviceID: "d") { connection in
      connection.deliver(F.snapshot())
      connection.setOnBrowse(onBrowse)
    }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter())
    client.start()
    await eventually { client.state == .connected }
    return (client, link)
  }

  private static let read = ControlInput.BrowseBody.readProjectFile(.init(project: "p", path: "big.txt"))

  @Test func aLargeReplyIsReadInPartsWithProgress() async throws {
    let text = String(repeating: "0123456789", count: 60_000)
    let parts = Mutex<[Int]>([])
    let (client, link) = await connectedClient { request, connection in
      let partBytes = DeviceClient.replyPartBytes
      switch request.body {
      case .readProjectFile:
        #expect(request.partBytes == partBytes)
        #expect(request.slot == "viewer")
        let reply = F.projectFile(id: "r-big", project: "p", path: "big.txt", text: text)
        connection.deliver(F.replyPart(id: request.id, handle: "h", of: reply, offset: 0, partBytes: partBytes))
      case .readReplyPart(let part):
        #expect(request.slot == nil)
        parts.withLock { $0.append(part.offset) }
        let reply = F.projectFile(id: "r-big", project: "p", path: "big.txt", text: text)
        connection.deliver(
          F.replyPart(id: request.id, handle: part.reply, of: reply, offset: part.offset, partBytes: partBytes))
      default:
        break
      }
    }
    let seen = Mutex<[BrowseProgress]>([])
    let event = try await client.browse(Self.read, slot: "viewer") { progress in seen.withLock { $0.append(progress) } }
    guard case .projectFile(let file) = event else {
      Issue.record("not a project_file: \(event)")
      return
    }
    #expect(file.file.text == text)
    #expect(parts.withLock { $0 } == [262_144, 524_288])
    #expect(seen.withLock { $0.map(\.received) }.last == seen.withLock { $0.first?.total })
    #expect(seen.withLock { $0.count } == 3)
    #expect(client.browseLane.used == 0)
    _ = link
  }

  @Test func aDaemonWithoutPagedReadsAnswersWhole() async throws {
    let (client, _) = await connectedClient { request, connection in
      connection.deliver(F.projectFile(id: request.id, project: "p", path: "big.txt", text: "whole"))
    }
    guard case .projectFile(let file) = try await client.browse(Self.read) else {
      Issue.record("not a project_file")
      return
    }
    #expect(file.file.text == "whole")
  }

  @Test func aNewerReadInTheSlotSupersedesTheOlder() async throws {
    let requests = Mutex<[String]>([])
    let (client, link) = await connectedClient { request, connection in
      guard let id = request.id else { return }
      let count = requests.withLock {
        $0.append(id)
        return $0.count
      }
      // The daemon answers the older one `request_superseded` once the newer arrives, then the newer one.
      if count == 2 {
        let older = requests.withLock { $0[0] }
        connection.deliver(F.error(id: older, code: "request_superseded", message: "Superseded."))
        connection.deliver(F.projectFile(id: id, project: "p", path: "b", text: "newer"))
      }
    }
    let older = Task { try await client.browse(Self.read, slot: "viewer") }
    await eventually { link.current?.browsed.count == 1 }
    let newer = try await client.browse(
      .readProjectFile(.init(project: "p", path: "b")), slot: "viewer")
    await #expect(throws: BrowseError.superseded) { try await older.value }
    guard case .projectFile(let file) = newer else {
      Issue.record("not a project_file")
      return
    }
    #expect(file.file.text == "newer")
    #expect(client.browseLane.used == 0)
  }

  @Test func aHeldReplyLetGoIsReadAgainFromTheStart() async throws {
    let firsts = Mutex(0)
    let (client, _) = await connectedClient { request, connection in
      let text = String(repeating: "z", count: 300_000)
      switch request.body {
      case .readProjectFile:
        firsts.withLock { $0 += 1 }
        let reply = F.projectFile(id: "r-big", project: "p", path: "big.txt", text: text)
        connection.deliver(F.replyPart(id: request.id, handle: "h", of: reply, offset: 0, partBytes: 262_144))
      case .readReplyPart(let part):
        if firsts.withLock({ $0 }) == 1 {
          connection.deliver(F.error(id: request.id, code: "reply_part_unavailable", message: "Gone."))
        } else {
          let reply = F.projectFile(id: "r-big", project: "p", path: "big.txt", text: text)
          connection.deliver(
            F.replyPart(id: request.id, handle: part.reply, of: reply, offset: part.offset, partBytes: 262_144))
        }
      default:
        break
      }
    }
    guard case .projectFile = try await client.browse(Self.read) else {
      Issue.record("not a project_file")
      return
    }
    #expect(firsts.withLock { $0 } == 2)
  }

  @Test func noMoreThanTheBoundAreOutstanding() async throws {
    let outstanding = Mutex<[String]>([])
    let (client, link) = await connectedClient { request, _ in
      if let id = request.id { outstanding.withLock { $0.append(id) } }
    }
    let reads = (0..<12).map { index in
      Task { try await client.browse(.readProjectFile(.init(project: "p", path: "f\(index)"))) }
    }
    // Each read may come in parts and holds two places: eight are out, four wait.
    // With the other four waiting, nothing is left to send: no reply has freed a place.
    await eventually { link.current?.browsed.count == 8 && client.browseLane.waitingCount == 4 }
    #expect(link.current?.browsed.count == 8)
    #expect(client.browseLane.waitingCount == 4)
    let first = outstanding.withLock { $0[0] }
    link.current?.deliver(F.projectFile(id: first, project: "p", path: "f0", text: "a"))
    await eventually { link.current?.browsed.count == 9 }
    for read in reads { read.cancel() }
    client.stop()
  }
}
