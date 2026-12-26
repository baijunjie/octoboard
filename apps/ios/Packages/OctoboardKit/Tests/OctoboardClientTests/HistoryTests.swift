import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func historyEvent(
  messages: [F.Fields], unavailable: Bool? = nil, id: String? = "r1"
) throws -> ControlOutput.Event {
  var fields: F.Fields = ["type": "session_history", "session": "s1", "messages": messages]
  if let unavailable { fields["unavailable"] = unavailable }
  if let id { fields["id"] = id }
  return try JSONDecoder().decode(ControlOutput.Event.self, from: Data(F.frame(fields).utf8))
}

@Suite struct HistoryStateTests {
  @Test func aReplyWithMessagesListsThemInOrder() throws {
    let state = SessionHistoryState(
      reply: try historyEvent(messages: [
        ["speaker": "user", "text": "hi", "turn": 1], ["speaker": "agent", "text": "hello", "turn": 1],
      ]))
    guard case .messages(let messages) = state else { Issue.record("no messages"); return }
    #expect(messages.map(\.text) == ["hi", "hello"])
  }

  @Test func aReplyWithNoMessageIsEmptyAndAnUnavailableOneIsNeitherEmptyNorFailed() throws {
    #expect(SessionHistoryState(reply: try historyEvent(messages: [])) == .empty)
    #expect(SessionHistoryState(reply: try historyEvent(messages: [], unavailable: true)) == .unavailable)
  }

  @Test func whatOctoboardWroteIsLeftOutAndOnlyItIsEmpty() throws {
    let octoboard: F.Fields = ["speaker": "octoboard", "text": "note", "turn": 1]
    #expect(SessionHistoryState(reply: try historyEvent(messages: [octoboard])) == .empty)
    let state = SessionHistoryState(
      reply: try historyEvent(messages: [octoboard, ["speaker": "user", "text": "hi", "turn": 1]]))
    guard case .messages(let messages) = state else { Issue.record("no messages"); return }
    #expect(messages.map(\.text) == ["hi"])
  }

  @Test func aSpeakerOfANewerDaemonIsKeptAndNamedByNothing() throws {
    let state = SessionHistoryState(reply: try historyEvent(messages: [["speaker": "robot", "text": "x", "turn": 1]]))
    guard case .messages(let messages) = state else { Issue.record("no messages"); return }
    #expect(messages.count == 1)
    #expect(SessionHistoryState.speakerKey(messages[0].speaker) == nil)
    #expect(SessionHistoryState.speakerKey(.user) == "history.speaker.user")
    #expect(SessionHistoryState.speakerKey(.agent) == "history.speaker.agent")
  }

  @Test func onlyAFailedRequestCanBeTriedAgain() {
    #expect(SessionHistoryState.failed(.connectionLost).canRetry)
    #expect(!SessionHistoryState.unavailable.canRetry)
    #expect(!SessionHistoryState.empty.canRetry)
  }

  @Test func theRequestNamesTheSession() {
    #expect(SessionActionRequests.readHistory("s1") == .readSessionHistory(.init(session: "s1")))
  }

  @MainActor
  @Test(.timeLimit(.minutes(1))) func readingTheHistoryMapsTheDaemonsReplyAndItsRefusal() async throws {
    let link = ScriptedLink(deviceID: "d") { connection in
      connection.deliver(F.snapshot(workspaces: [F.workspace(id: "c1", name: "Work")]))
      connection.setOnSend { request, connection in
        guard case .readSessionHistory(let body) = request.body else { return }
        if body.session == "gone" {
          connection.deliver(F.error(id: request.id, code: "session_not_found", message: "No such session"))
        } else {
          connection.deliver(
            F.frame([
              "type": "session_history", "id": request.id ?? "", "session": body.session,
              "messages": [["speaker": "agent", "text": "done", "turn": 1] as F.Fields],
            ]))
        }
      }
    }
    let client = DeviceClient(id: "d", name: "Dev", link: link, errors: ErrorCenter())
    client.start()
    await eventually { client.isConnected }
    guard case .messages(let messages) = await client.readHistory(of: "s1") else {
      Issue.record("not loaded")
      return
    }
    #expect(messages.first?.text == "done")
    guard case .failed(.daemon(let error)) = await client.readHistory(of: "gone") else {
      Issue.record("not refused")
      return
    }
    #expect(error.code == "session_not_found")
    client.stop()
  }
}
