import OctoboardTestSupport
import Testing

/// What bounds a hang in every other suite: a suite's time limit fails a test and cancels its task, and only a wait that
/// ends with the task lets the run go on.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct TimeSupportTests {
  /// A wait that ignored the cancellation would go on to the last look, and fail here rather than hang.
  private static let looks = 1000

  @Test func aCancelledWaitEndsWithItsConditionNotMet() async {
    let task = Task {
      withUnsafeCurrentTask { $0?.cancel() }
      var looks = 0
      await eventually {
        looks += 1
        return looks >= Self.looks
      }
      return looks
    }
    #expect(await task.value == 1)
  }

  @Test func aCancelledTestFiresNoSleepThatIsNotThere() async {
    let time = ManualTime(), start = time.now
    let task = Task {
      withUnsafeCurrentTask { $0?.cancel() }
      await time.fireNext()
      var looks = 0
      await time.fire {
        looks += 1
        return looks >= Self.looks
      }
      return looks
    }
    // A sleep that comes with the time limit would let a `fireNext` that ignored the cancellation go.
    let looks = await withTaskCancellationHandler {
      await task.value
    } onCancel: {
      Task { await time.sleep(.zero) }
    }
    #expect(looks == 1)
    #expect(time.now == start)
  }

  @Test func sleepsAreFiredOneAfterAnotherUntilTheConditionHolds() async {
    let time = ManualTime(), start = time.now
    var finished = false, looks = 0
    let sleeper = Task {
      for _ in 0..<3 { await time.sleep(.seconds(1)) }
      let seen = looks
      await eventually { looks > seen }
      finished = true
    }
    await time.fire { time.now >= start + .seconds(2) }
    #expect(time.now == start + .seconds(2))
    // The last sleep's end makes it hold only after another look, with nothing left asleep.
    await time.fire {
      looks += 1
      return finished
    }
    #expect(time.now == start + .seconds(3))
    await sleeper.value
  }
}
