import OctoboardClient
import OctoboardProtocol
import SwiftUI
import Testing

@testable import OctoboardFeatures

@MainActor
@Suite(.timeLimit(.minutes(1))) struct QuestionsButtonLoadingTests {
  @Test func theSubmitButtonKeepsItsWidthWhileTheAnswersAreOnTheirWay() async throws {
    let session = "questions"
    let set = ControlOutput.QuestionSet(
      id: "q", sessionId: session,
      content: .init(body: [
        .section(.init(children: [.toggle(.init(name: "ready", label: "Ready"))], heading: "Review")),
        .submit(.init()),
      ]), createdAt: 0)
    let record = ProtocolFixtures.session(
      id: session, workspace: "workspace", title: "Review", status: "waiting_user",
      ["pending_question_set": ["id": set.id, "status_beneath": "idle"]])
    let link = ScriptedLink(deviceID: "questions") { connection in
      connection.deliver(ProtocolFixtures.snapshot(sessions: [record]))
      connection.setOnSend { request, connection in
        switch request.body {
        case .getQuestionSet:
          connection.deliver(.questionSet(.init(id: request.id, session: session, questionSet: set)))
        case .submitQuestionSet:
          break
        default:
          connection.deliver(ProtocolFixtures.ack(id: request.id))
        }
      }
    }
    let client = DeviceClient(id: "questions", name: "Mac", link: link, errors: ErrorCenter())
    client.start()
    defer { client.stop() }
    await eventually { client.isConnected && client.store.sessions[session]?.pendingQuestionSet?.id == set.id }
    let item = try #require(client.store.sessions[session])
    let questions = try #require(client.questions.offered(item))
    await questions.load(on: client)
    try #require(questions.draft != nil)
    let host = HostedView(
      QuestionsPanel(client: client, session: item, questions: questions)
        .environment(\.localizer, Localizer(language: "en"))
        .environment(\._accessibilityReduceMotion, true)
        .dynamicTypeSize(.large)
        .accentColor(.yellow), side: 360)
    var ready: Picture?
    await eventually {
      guard let picture = Picture(await drawn(host.window)), button(in: picture) != nil else { return false }
      ready = picture
      return true
    }
    let initial = try #require(ready)
    let frame = try #require(button(in: initial))
    let footer = CGRect(x: 0, y: initial.height - 100, width: initial.width, height: 100)

    let connection = try #require(link.current)
    let send = Task { await questions.submit(on: client) }
    var request: ControlInput.Request?
    await eventually {
      request = connection.sent.first {
        if case .submitQuestionSet = $0.body { return true }
        return false
      }
      return request != nil
    }
    let submitted = try #require(request)
    var pending: Picture?
    await eventually {
      guard let picture = Picture(await drawn(host.window)), !picture.matches(initial, in: footer) else {
        return false
      }
      pending = picture
      return true
    }
    connection.deliver(ProtocolFixtures.ack(id: submitted.id))
    await send.value

    let picture = try #require(pending)
    let shown = try #require(button(in: picture))

    #expect(abs(shown.width - frame.width) <= 1)
    #expect(abs(shown.height - frame.height) <= 1)
  }

  /// The submit button alone varies the footer's color from leading to trailing on the one-page form.
  private func button(in picture: Picture) -> CGRect? {
    guard picture.width > 30, picture.height > 100 else { return nil }
    var bounds = CGRect.null
    for y in (picture.height - 100)..<picture.height {
      let background = Picture.components(picture[30, y])
      for x in picture.width / 2..<picture.width {
        let point = Picture.components(picture[x, y])
        let delta = max(
          abs(point.red - background.red), abs(point.green - background.green), abs(point.blue - background.blue))
        if delta > 0.05 { bounds = bounds.union(CGRect(x: x, y: y, width: 1, height: 1)) }
      }
    }
    return bounds.isNull ? nil : bounds
  }
}
