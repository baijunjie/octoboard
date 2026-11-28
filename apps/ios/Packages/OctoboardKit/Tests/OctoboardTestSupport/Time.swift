import Foundation

// The test support every test target shares: what waits and what moves time in a test (`docs/standards/tests.md`, "Time in tests").

/// Lets the other tasks run until `condition` holds: the wait is on the state the test asserts, so there is no clock
/// in it, and a condition that never holds is ended by the suite's `timeLimit`, which fails the test and cancels its
/// task: the wait then ends with the condition not met. The condition runs on the caller's actor, so a main-actor test
/// reads its main-actor state and a test of an actor awaits it.
public func eventually(isolation: isolated (any Actor)? = #isolation, _ condition: () async -> Bool) async {
  while !(await condition()) {
    if Task.isCancelled { return }
    await Task.yield()
  }
}

/// A clock a test moves by hand: the sleeps of the code under test wait until the test fires them, and `now` is the
/// time they moved it to.
public final class ManualTime: @unchecked Sendable {
  private struct Sleeper {
    let id: UUID
    let wake: Duration
    let continuation: CheckedContinuation<Void, Never>
  }

  private let lock = NSLock()
  private let base = ContinuousClock.now
  private var elapsed: Duration = .zero
  private var sleepers: [Sleeper] = []
  /// The wall-clock time the clock starts at, for code that states a time as a `Date`.
  private let baseDate = Date(timeIntervalSince1970: 1_800_000_000)

  public init() {}

  /// The instant the clock shows.
  public var now: ContinuousClock.Instant { lock.withLock { base + elapsed } }

  /// The wall-clock time the clock shows.
  public var date: Date {
    lock.withLock {
      let seconds = Double(elapsed.components.seconds) + Double(elapsed.components.attoseconds) / 1e18
      return baseDate.addingTimeInterval(seconds)
    }
  }

  /// How many sleeps are waiting to be fired.
  public var sleeping: Int { lock.withLock { sleepers.count } }

  /// Sleeps `duration` of this clock's time; a cancelled sleep ends at once.
  public func sleep(_ duration: Duration) async {
    let id = UUID()
    await withTaskCancellationHandler {
      await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
        let resumeNow = lock.withLock { () -> Bool in
          if Task.isCancelled { return true }
          sleepers.append(Sleeper(id: id, wake: elapsed + duration, continuation: continuation))
          return false
        }
        if resumeNow { continuation.resume() }
      }
    } onCancel: {
      let sleeper = lock.withLock { () -> Sleeper? in
        guard let index = sleepers.firstIndex(where: { $0.id == id }) else { return nil }
        return sleepers.remove(at: index)
      }
      sleeper?.continuation.resume()
    }
  }

  /// Waits until something sleeps, moves the clock to the time the earliest sleeper wakes at, and wakes it. A cancelled
  /// test wakes only what already sleeps.
  public func fireNext() async {
    await eventually { sleeping > 0 }
    let next = lock.withLock { () -> Sleeper? in
      guard let index = sleepers.indices.min(by: { sleepers[$0].wake < sleepers[$1].wake }) else { return nil }
      let sleeper = sleepers.remove(at: index)
      elapsed = max(elapsed, sleeper.wake)
      return sleeper
    }
    next?.continuation.resume()
  }

  /// Fires one sleep after another until `condition` holds or the test is cancelled. What a sleep's end sets off may
  /// make it hold with nothing left asleep.
  public func fire(isolation: isolated (any Actor)? = #isolation, until condition: () -> Bool) async {
    while !condition(), !Task.isCancelled {
      if sleeping > 0 { await fireNext() } else { await Task.yield() }
    }
  }
}
