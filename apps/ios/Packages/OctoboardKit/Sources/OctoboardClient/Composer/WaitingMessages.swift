import OctoboardProtocol

/// A message that waits on a session's input box ("Messages waiting on the input box" in
/// `docs/product/composer-queue.md`): one of its composer queue, or one on no queue that delivery holds.
public enum WaitingMessage: Equatable, Sendable {
  case queued(ControlOutput.QueuedMessage, wait: ControlOutput.BoxWait)
  case held(ControlOutput.HeldMessage)

  public var id: String {
    switch self {
    case .queued(let message, _): message.id
    case .held(let message): message.id
    }
  }

  public var wait: ControlOutput.BoxWait {
    switch self {
    case .queued(_, let wait): wait
    case .held(let message): message.wait
    }
  }

  /// The messages of `queue` and `held` that wait on the input box, in the order they are written in, the place the
  /// daemon gives each.
  public static func list(queue: [ControlOutput.QueuedMessage], held: [ControlOutput.HeldMessage]) -> [WaitingMessage] {
    let queued = queue.compactMap { message in message.wait.map { WaitingMessage.queued(message, wait: $0) } }
    return (queued + held.map(WaitingMessage.held)).sorted { $0.wait.place < $1.wait.place }
  }
}

/// The rows of a session's list of queued messages.
public enum QueueRows {
  /// `queue` in the order the messages are written in: those that wait on the input box first.
  public static func inWriteOrder(_ queue: [ControlOutput.QueuedMessage]) -> [ControlOutput.QueuedMessage] {
    queue.filter { $0.wait != nil }.sorted { ($0.wait?.place ?? 0) < ($1.wait?.place ?? 0) }
      + queue.filter { $0.wait == nil }
  }

  /// The place in the daemon's `queue` that the row at `from` of `rows` moves to when it is put at `to`; nil where it
  /// stays where it is, or either row waits on the input box, whose order is delivery's.
  public static func place(
    movingRow from: Int, to: Int, of rows: [ControlOutput.QueuedMessage], in queue: [ControlOutput.QueuedMessage]
  ) -> Int? {
    guard from != to, rows.indices.contains(from), rows.indices.contains(to), rows[from].wait == nil,
      rows[from].state != .sending, rows[to].wait == nil
    else { return nil }
    return queue.firstIndex { $0.id == rows[to].id }
  }
}

extension ControlOutput.BoxWait {
  /// Whether Send now can end this wait, with those of the messages before it: for a reason this build knows, and not
  /// once it is ended.
  public var endsNow: Bool { reason == .text || reason == .unreadable || reason == .behind }
}

/// When the messages waiting on their sessions' input boxes are written at the latest, on this device's clock: the
/// daemon sends a length (`BoxWait.within_ms`), which only means something as it arrives.
struct BoxWaitTimes: Equatable {
  /// How far a time told again may be from the one kept before it counts as another: a message's way here takes a
  /// little longer or shorter each time, and the time shown is not to change with it.
  private static let sameTime = 2000

  /// By session, then by message, in milliseconds since 1970.
  private var times: [String: [String: Int]] = [:]

  func time(of message: String, in session: String) -> Int? { times[session]?[message] }

  /// Drops the times of every session but `sessions`.
  mutating func keep(sessions: [String]) {
    times = times.filter { sessions.contains($0.key) }
  }

  /// Takes the waits of `session` as they arrive at `now`, in place of the ones kept for it.
  mutating func take(_ waits: [(id: String, wait: ControlOutput.BoxWait?)], of session: String, now: Int) {
    let kept = times[session] ?? [:]
    let taken = waits.reduce(into: [String: Int]()) { taken, message in
      guard let within = message.wait?.withinMs else { return }
      let time = now + within
      taken[message.id] = kept[message.id].flatMap { abs($0 - time) < Self.sameTime ? $0 : nil } ?? time
    }
    times[session] = taken.isEmpty ? nil : taken
  }
}
