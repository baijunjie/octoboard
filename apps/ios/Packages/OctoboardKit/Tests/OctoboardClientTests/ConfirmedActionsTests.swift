import OctoboardTestSupport
import Testing

@testable import OctoboardClient

@MainActor
@Suite(.timeLimit(.minutes(1))) struct ConfirmedActionsTests {
  @Test func anActionStillRunningIsNotStartedAgain() async {
    let actions = ConfirmedActions(), time = ManualTime()
    var started = 0
    let restore = ConfirmedActions.Action.restoreChanges(project: "p1")
    let first = Task {
      await actions.run(restore) {
        started += 1
        await time.sleep(.seconds(1))
      }
    }
    await eventually { time.sleeping == 1 }
    #expect(actions.isRunning(restore))
    await actions.run(restore) { started += 1 }
    #expect(started == 1)

    // Another project's is its own.
    await actions.run(.restoreChanges(project: "p2")) { started += 1 }
    #expect(started == 2)

    await time.fireNext()
    await first.value
    #expect(!actions.isRunning(restore))
    await actions.run(restore) { started += 1 }
    #expect(started == 3)
  }
}
