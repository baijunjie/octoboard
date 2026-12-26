import Foundation
import OctoboardProtocol
import OctoboardTestSupport
import Testing

@testable import OctoboardClient

@MainActor
@Suite(.timeLimit(.minutes(1))) struct ScreenQuestionsTests {
  private let time = ManualTime()

  private func questions() -> ScreenQuestions {
    let time = time
    return ScreenQuestions { await time.sleep($0) }
  }

  private func merge(_ project: String, branch: String? = "main", behind: Int = 1) -> ScreenQuestions.Merge {
    .init(project: project, name: project, branch: branch, ahead: 1, behind: behind)
  }

  @Test func aDialogCountsAsOpenUntilTheSystemHasTakenItOff() async {
    let questions = questions(), id = UUID()
    #expect(!questions.isAsking)
    questions.opened(id)
    #expect(questions.isAsking)
    questions.closed(id)
    // Closed as answered, and again as its row goes.
    questions.closed(id)
    #expect(questions.isAsking)
    await time.fireNext()
    await eventually { !questions.isAsking }
    #expect(time.sleeping == 0)
  }

  @Test func aDialogOpenedAgainWhileItGoesAwayStaysOpen() async {
    let questions = questions(), id = UUID()
    questions.opened(id)
    questions.closed(id)
    await eventually { time.sleeping == 1 }
    questions.opened(id)
    await eventually { time.sleeping == 0 }
    #expect(questions.isAsking)
    questions.closed(id)
    await time.fireNext()
    await eventually { !questions.isAsking }
  }

  @Test func aMergeWaitsForTheQuestionThatIsOpen() async {
    let questions = questions(), restore = UUID()
    questions.opened(restore)
    questions.ask(merge("p1"))
    questions.showNextMerge()
    #expect(!questions.showsMerge)
    #expect(questions.waiting.map(\.project) == ["p1"])

    questions.closed(restore)
    questions.showNextMerge()
    #expect(!questions.showsMerge)
    await time.fireNext()
    await eventually { !questions.isAsking }
    questions.showNextMerge()
    #expect(questions.showsMerge)
    #expect(questions.merge?.project == "p1")
    #expect(questions.waiting.isEmpty)
    // What opens by itself waits for the merge in turn.
    #expect(questions.isAsking)
  }

  @Test func mergesAreAskedInTurnAndNoneReplacesTheOneOnScreen() async {
    let questions = questions()
    questions.ask(merge("p1"))
    questions.showNextMerge()
    questions.ask(merge("p2"))
    questions.ask(merge("p3"))
    questions.ask(merge("p2", behind: 4))
    questions.showNextMerge()
    #expect(questions.merge?.project == "p1")
    // A project pulled again asks once, with what the last pull found.
    #expect(questions.waiting.map(\.project) == ["p3", "p2"])
    #expect(questions.waiting.last?.behind == 4)

    questions.mergeClosed()
    #expect(!questions.showsMerge)
    // Still named by the alert as it closes.
    #expect(questions.merge?.project == "p1")
    await time.fireNext()
    await eventually { !questions.isAsking }
    questions.showNextMerge()
    #expect(questions.merge?.project == "p3")
  }

  @Test func aMergeThatNoLongerStandsIsDroppedWhetherItWaitsOrShows() async {
    let questions = questions()
    questions.ask(merge("p1"))
    questions.showNextMerge()
    questions.ask(merge("p2"))
    questions.ask(merge("p3"))
    questions.dropMerges { $0.project == "p2" }
    #expect(questions.showsMerge)
    #expect(questions.waiting.map(\.project) == ["p3"])
    #expect(questions.hasMerge { $0.project == "p1" })
    #expect(!questions.hasMerge { $0.project == "p2" })

    questions.dropMerges { _ in true }
    #expect(!questions.showsMerge)
    #expect(questions.waiting.isEmpty)
    #expect(!questions.hasMerge { _ in true })
    await time.fireNext()
    await eventually { !questions.isAsking }
  }

  @Test func aPullOfAProjectAlreadyAskedAboutChangesNothing() async {
    let questions = questions()
    questions.ask(merge("p1"))
    questions.showNextMerge()
    questions.ask(merge("p1", behind: 4))
    #expect(questions.waiting.isEmpty)
    #expect(questions.merge?.behind == 1)

    // Confirmed, and the merge under way.
    questions.mergeClosed()
    questions.ask(merge("p1", behind: 4), merging: true)
    #expect(questions.waiting.isEmpty)
    questions.ask(merge("p1", behind: 4))
    #expect(questions.waiting.map(\.behind) == [4])
  }

  /// What is up over the window, as a merge being offered sees it.
  private final class Screen {
    var isFree = false
    var isOnScreen = false
  }

  private func offer(_ questions: ScreenQuestions, on screen: Screen) -> Task<Void, Never> {
    Task { await questions.offerMerges(isFree: { screen.isFree }, isOnScreen: { screen.isOnScreen }) }
  }

  @Test func aMergeIsAskedOnceNothingElseIsUp() async {
    let questions = questions(), screen = Screen()
    questions.ask(merge("p1"))
    let offering = offer(questions, on: screen)
    for _ in 0..<3 { await time.fireNext() }
    await eventually { time.sleeping == 1 }
    #expect(!questions.showsMerge)
    #expect(!questions.isAsking)

    screen.isFree = true
    screen.isOnScreen = true
    await time.fireNext()
    await eventually { questions.showsMerge }
    // Seen on screen, it stays however long the answer takes.
    for _ in 0..<(ScreenQuestions.looksToAppear * 2) {
      await time.fireNext()
      await eventually { time.sleeping == 1 }
    }
    #expect(questions.showsMerge)
    questions.mergeClosed()
    // The last look, and the alert going away.
    await eventually { time.sleeping == 2 }
    for _ in 0..<2 { await time.fireNext() }
    await eventually { !questions.isAsking }
    // It ends by itself; past the time limit, nothing would fire the sleep it may still be in.
    await withTaskCancellationHandler {
      await offering.value
    } onCancel: {
      offering.cancel()
    }
    #expect(!questions.hasMerges)
  }

  @Test func aMergeTheSystemLeftOutWaitsAgainAndHoldsBackNothing() async {
    let questions = questions(), screen = Screen()
    screen.isFree = true
    questions.ask(merge("p1"))
    #expect(questions.expectsMerge)
    let offering = offer(questions, on: screen)
    await eventually { questions.showsMerge }
    await time.fire { !questions.showsMerge }
    #expect(questions.waiting.map(\.project) == ["p1"])
    // The agent's questions do not wait for one that may never come up.
    #expect(!questions.expectsMerge)
    screen.isFree = false
    await time.fire { !questions.isAsking }
    #expect(questions.waiting.map(\.project) == ["p1"])

    screen.isFree = true
    screen.isOnScreen = true
    await time.fire { questions.showsMerge }
    #expect(questions.merge?.project == "p1")
    // Another's first try is waited for as ever.
    questions.ask(merge("p2"))
    #expect(questions.expectsMerge)
    offering.cancel()
    await offering.value
  }

  @Test func aMergeStandsOnlyWhileItsDeviceIsConnected() async {
    typealias F = ProtocolFixtures
    let snapshot = F.snapshot(
      workspaces: [F.workspace(id: "c1", name: "Workspace")],
      projects: [F.project(id: "p1", workspace: "c1", name: "p1")])
    let link = ScriptedLink(deviceID: "d") { $0.deliver(snapshot) }
    let client = DeviceClient(id: "d", name: "D", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    await eventually { client.state == .connected && client.store.hasSnapshot }
    #expect(client.holds(merge("p1")))
    // Every attempt after it is refused, so the device stays away.
    link.failNextAttempts(Array(repeating: .unreachable(detail: "Lost."), count: 20))
    link.dropCurrent(.unreachable(detail: "Lost."))
    await eventually { client.state != .connected }
    #expect(client.store.projects["p1"] != nil)
    #expect(!client.holds(merge("p1")))

    let questions = questions()
    questions.ask(merge("p1"))
    questions.showNextMerge()
    questions.ask(merge("p2"))
    questions.dropMerges { !client.holds($0) }
    #expect(!questions.hasMerges)
    client.stop()
  }

  @Test func aMergeStandsWhileItsProjectIsOnTheBranchThatWasPulled() throws {
    typealias F = ProtocolFixtures
    func store(branch: String?) throws -> DeviceStore {
      var status: F.Fields = [
        "project": "p1", "repository": true, "detached": false, "ahead": 1, "behind": 1, "activity": "idle",
      ]
      if let branch { status["branch"] = branch }
      let store = DeviceStore()
      let snapshot = F.snapshot(
        workspaces: [F.workspace(id: "c1", name: "Workspace")],
        projects: [F.project(id: "p1", workspace: "c1", name: "p1")],
        gitStatuses: [status])
      store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
      return store
    }
    #expect(try store(branch: "main").holds(merge("p1")))
    #expect(try !store(branch: "other").holds(merge("p1")))
    #expect(try store(branch: nil).holds(merge("p1")))
    #expect(try store(branch: "main").holds(merge("p1", branch: nil)))
    #expect(try !store(branch: "main").holds(merge("p2")))
  }
}
