import Foundation
import OctoboardProtocol
import OctoboardTransport
import Synchronization
import Testing

@testable import OctoboardClient

/// A terminal stream played from the test: the frames the daemon sends, and what the client sent back.
final class FakeTerminalConnection: TerminalConnection, Sendable {
  enum Sent: Equatable {
    case control(TerminalInput.TermControl)
    case input(Data)
  }

  let frames: AsyncThrowingStream<TerminalFrame, any Error>
  private let continuation: AsyncThrowingStream<TerminalFrame, any Error>.Continuation
  private let log = Mutex<[Sent]>([])
  private let closedState = Mutex(false)

  init() {
    (frames, continuation) = AsyncThrowingStream.makeStream()
  }

  var sent: [Sent] { log.withLock { $0 } }
  var controls: [TerminalInput.TermControl] {
    sent.compactMap { if case .control(let control) = $0 { control } else { nil } }
  }
  var inputs: [Data] { sent.compactMap { if case .input(let data) = $0 { data } else { nil } } }
  var isClosed: Bool { closedState.withLock { $0 } }

  func deliver(_ frame: TerminalFrame) { continuation.yield(frame) }
  func deliver(_ output: String) { continuation.yield(.output(Data(output.utf8))) }
  func end() { continuation.finish() }

  func send(input: Data) async throws { log.withLock { $0.append(.input(input)) } }
  func send(_ control: TerminalInput.TermControl) async throws { log.withLock { $0.append(.control(control)) } }
  func close() async {
    closedState.withLock { $0 = true }
    continuation.finish()
  }
}

/// An engine that records what it parsed and laid out, and answers the queries a test gives it while parsing.
@MainActor
final class FakeEngine: TerminalEngine {
  var fed: [Data] = []
  var layouts: [TerminalGrid] = []
  var pasted: [String] = []
  /// Answers given while parsing output that contains the key.
  var answers: [String: String] = [:]
  /// OSC 52 copies made while parsing output that contains the key.
  var copies: [String: String] = [:]
  weak var stream: TerminalStream?

  var text: String { fed.map { String(decoding: $0, as: UTF8.self) }.joined() }

  func paste(_ text: String) { pasted.append(text) }

  func feed(_ data: Data, settled: Bool) {
    fed.append(data)
    let text = String(decoding: data, as: UTF8.self)
    for (query, answer) in answers where text.contains(query) { stream?.answered(Data(answer.utf8)) }
    for (marker, copy) in copies where text.contains(marker) && !settled { stream?.programCopied(copy) }
  }

  func layOut(cols: Int, rows: Int) { layouts.append(TerminalGrid(cols: cols, rows: rows)) }
}

/// Opens fake connections in order and records each attach's query.
final class Opener: Sendable {
  private let state = Mutex<(connections: [FakeTerminalConnection], queries: [[URLQueryItem]], fail: Bool)>(
    ([], [], false))

  var connections: [FakeTerminalConnection] { state.withLock { $0.connections } }
  var queries: [[URLQueryItem]] { state.withLock { $0.queries } }
  var last: FakeTerminalConnection? { connections.last }
  func failNext() { state.withLock { $0.fail = true } }

  func open(_ target: String, _ query: [URLQueryItem]) throws -> any TerminalConnection {
    try state.withLock { state in
      if state.fail {
        state.fail = false
        throw LinkFailure.failed(detail: "refused")
      }
      let connection = FakeTerminalConnection()
      state.connections.append(connection)
      state.queries.append(query)
      return connection
    }
  }
}

/// The continuation of a parked task, resumed once whether the task is cancelled before or after it parks.
final class ParkedContinuation: @unchecked Sendable {
  private let lock = NSLock()
  private var continuation: CheckedContinuation<Void, Never>?
  private var released = false

  func park(_ continuation: CheckedContinuation<Void, Never>) {
    let resumeNow = lock.withLock {
      if released { return true }
      self.continuation = continuation
      return false
    }
    if resumeNow { continuation.resume() }
  }

  func release() {
    let pending = lock.withLock {
      released = true
      let pending = continuation
      continuation = nil
      return pending
    }
    pending?.resume()
  }
}

/// Suspends the calling task, with no clock, until it is cancelled.
func parkUntilCancelled() async {
  let parked = ParkedContinuation()
  await withTaskCancellationHandler {
    await withCheckedContinuation { continuation in parked.park(continuation) }
  } onCancel: {
    parked.release()
  }
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct TerminalStreamTests {
  let opener = Opener()
  let engine = FakeEngine()

  /// Waits only a turn for the short waits (the backoff, the grid settling), and never ends the ten seconds after
  /// which a stream's attempts start over: that wait is parked until the stream cancels it.
  static let quickSleep: @Sendable (Duration) async -> Void = { duration in
    if duration >= TerminalStream.stableConnection {
      await parkUntilCancelled()
    } else {
      await Task.yield()
    }
  }

  func makeStream(sleep: @escaping @Sendable (Duration) async -> Void = quickSleep) -> TerminalStream {
    let opener = opener
    let stream = TerminalStream(target: "s1", open: { try opener.open($0, $1) }, sleep: sleep)
    stream.engine = engine
    engine.stream = stream
    return stream
  }

  func attached(_ stream: TerminalStream, userInitiated: Bool = false) async -> FakeTerminalConnection {
    stream.attach(userInitiated: userInitiated)
    await eventually { stream.phase == .open }
    return opener.last!
  }

  static let replay = TerminalFrame.event(.replay(.init(length: 5, offset: 100, answered: 5)))
  static func size(_ cols: Int, _ rows: Int, held: Bool) -> TerminalFrame {
    .event(.size(.init(cols: cols, rows: rows, held: held)))
  }

  // MARK: Attach

  @Test func attachingAsksForTheScrollbackAndAcknowledgesAtOnce() async {
    let stream = makeStream()
    let connection = await attached(stream)
    #expect(opener.queries == [[URLQueryItem(name: "history", value: "10000")]])
    await eventually { !connection.controls.isEmpty }
    // A watcher picked in the background sends nothing but the opening acknowledgement.
    #expect(connection.controls == [.ack(.init(bytes: 0))])
  }

  @Test func anAttachThePersonAskedForActivatesFirst() async {
    let stream = makeStream()
    let connection = await attached(stream, userInitiated: true)
    await eventually { connection.controls.count >= 2 }
    #expect(connection.controls == [.activate, .ack(.init(bytes: 0))])
  }

  @Test func theScreenIsResetThenPaintedAtTheDaemonsSizeThenLiveOutputFollows() async {
    let stream = makeStream()
    let connection = await attached(stream)
    connection.deliver(Self.replay)
    connection.deliver(Self.size(120, 40, held: true))
    connection.deliver("PAINT")
    connection.deliver("live")
    await eventually { engine.text.hasSuffix("live") }
    #expect(engine.text == "\u{1b}cPAINTlive")
    #expect(engine.layouts == [TerminalGrid(cols: 120, rows: 40)])
    #expect(stream.painted)
    #expect(stream.watchingSupported == true)
    #expect(!stream.participating)
  }

  @Test func aSizeChangeInTheOutputIsLaidOutBeforeTheOutputAfterIt() async {
    let stream = makeStream()
    let connection = await attached(stream)
    connection.deliver(Self.replay)
    connection.deliver(Self.size(80, 24, held: true))
    connection.deliver("PAINT")
    // A repaint nudge: one row smaller and back.
    connection.deliver(Self.size(80, 23, held: true))
    connection.deliver(Self.size(80, 24, held: true))
    connection.deliver("redraw")
    await eventually { engine.text.hasSuffix("redraw") }
    #expect(engine.layouts.map(\.rows) == [24, 23, 24])
  }

  @Test func inputTypedWhileConnectingIsSentOnceOpenAndDroppedWithoutAStream() async {
    let stream = makeStream()
    stream.typed(Data("lost".utf8))
    stream.attach(userInitiated: false)
    stream.typed(Data("early".utf8))
    await eventually { stream.phase == .open }
    let connection = opener.last!
    stream.typed(Data("later".utf8))
    await eventually { connection.inputs.count == 2 }
    #expect(connection.inputs == [Data("early".utf8), Data("later".utf8)])
  }

  @Test func aStaleConnectionsFramesAreIgnoredAfterAttachingAgain() async {
    let stream = makeStream()
    let first = await attached(stream)
    stream.attach(userInitiated: false)
    await eventually { opener.connections.count == 2 && stream.phase == .open }
    first.deliver("stale")
    let second = opener.last!
    second.deliver(Self.replay)
    second.deliver("fresh")
    await eventually { engine.text.contains("fresh") }
    #expect(!engine.text.contains("stale"))
    #expect(first.isClosed)
  }

  @Test func aRedrawMidStreamCountsLaterOutputFromItsMark() async {
    let stream = makeStream()
    let connection = await attached(stream)
    engine.answers = ["?": "answer"]
    connection.deliver(Self.replay)
    connection.deliver(Self.size(80, 24, held: true))
    connection.deliver("PAINT")
    connection.deliver("live")
    // Past 4 MiB waiting, the daemon drops the backlog for a fresh paint behind a new mark, at the size then.
    connection.deliver(.event(.replay(.init(length: 6, offset: 9_000_000, answered: 6))))
    connection.deliver(Self.size(100, 30, held: true))
    connection.deliver("REDRAW")
    connection.deliver("ab?")
    await eventually { connection.controls.count == 2 }
    #expect(engine.text == "\u{1b}cPAINTliveREDRAWab?")
    #expect(engine.layouts.last == TerminalGrid(cols: 100, rows: 30))
    #expect(connection.controls.last == .reply(.init(data: "answer", offset: 9_000_003)))
  }

  // MARK: Flow control

  @Test func outputIsAcknowledgedAboutEvery64KiBOnceParsed() async {
    let stream = makeStream()
    let connection = await attached(stream)
    let chunk = String(repeating: "x", count: 40 * 1024)
    connection.deliver(chunk)
    connection.deliver(chunk)
    connection.deliver(chunk)
    await eventually { engine.fed.count == 4 }
    await eventually { connection.controls.count == 2 }
    #expect(connection.controls == [.ack(.init(bytes: 0)), .ack(.init(bytes: 80 * 1024))])
    connection.deliver(chunk)
    await eventually { connection.controls.count == 3 }
    #expect(connection.controls.last == .ack(.init(bytes: 80 * 1024)))
  }

  // MARK: Answers

  @Test func anAnswerToLiveOutputIsAReplyNamingTheEndOfItsFrame() async {
    let stream = makeStream()
    let connection = await attached(stream)
    engine.answers = ["\u{1b}]4;1;?\u{7}": "\u{1b}]4;1;rgb:ffff/0000/0000\u{7}"]
    connection.deliver(Self.replay)
    connection.deliver("PAINT")
    connection.deliver("ab\u{1b}]4;1;?\u{7}")
    await eventually { connection.controls.count == 2 }
    // The paint ends at the mark's offset (100), the frame after it 10 bytes later.
    #expect(connection.controls.last == .reply(.init(data: "\u{1b}]4;1;rgb:ffff/0000/0000\u{7}", offset: 110)))
  }

  @Test func noReplyIsSentForThePaintOrWithoutTheMark() async {
    let stream = makeStream()
    let connection = await attached(stream)
    engine.answers = ["?": "answer"]
    // Before the mark the client cannot name the point it answers.
    connection.deliver("before?")
    connection.deliver(.event(.replay(.init(length: 6, offset: 0, answered: 6))))
    connection.deliver("paint?")
    await eventually { engine.text.contains("paint?") }
    // What the client sends goes out in order: once the input below has gone, a reply the paint or the unmarked output
    // would have drawn from it has gone too, ahead of it.
    stream.typed(Data("!".utf8))
    await eventually { !connection.inputs.isEmpty }
    #expect(connection.controls == [.ack(.init(bytes: 0))])
  }

  @Test func aFocusReportGoesAsInputEvenWhileParsing() async {
    let stream = makeStream()
    let connection = await attached(stream)
    engine.answers = ["\u{1b}[?1004h": "\u{1b}[I"]
    connection.deliver(Self.replay)
    connection.deliver("PAINT")
    connection.deliver("\u{1b}[?1004h")
    await eventually { !connection.inputs.isEmpty }
    #expect(connection.inputs == [Data("\u{1b}[I".utf8)])
    #expect(!connection.controls.contains { if case .reply = $0 { true } else { false } })
  }

  @Test func whatTheEmulatorSendsOutsideAFeedIsInput() async {
    let stream = makeStream()
    let connection = await attached(stream)
    stream.answered(Data("\u{1b}[200~pasted\u{1b}[201~".utf8))
    await eventually { !connection.inputs.isEmpty }
    #expect(connection.inputs == [Data("\u{1b}[200~pasted\u{1b}[201~".utf8)])
  }

  // MARK: Clipboard

  @Test func aProgramsCopyIsHonouredInLiveOutputButNotInThePaint() async {
    let stream = makeStream()
    var copied: [String] = []
    stream.onCopy = { copied.append($0) }
    let connection = await attached(stream)
    engine.copies = ["P": "from the paint", "L": "live copy"]
    connection.deliver(.event(.replay(.init(length: 1, offset: 0, answered: 1))))
    connection.deliver("P")
    connection.deliver("L")
    await eventually { engine.text.hasSuffix("L") }
    #expect(copied == ["live copy"])
  }

  @Test func anImagesPathIsPastedOnlyWhileTheTerminalTakesInput() async {
    let stream = makeStream()
    stream.paste("/tmp/a.png")
    _ = await attached(stream)
    stream.paste("/tmp/b.png")
    stream.setHeld(true)
    stream.paste("/tmp/c.png")
    #expect(engine.pasted == ["/tmp/b.png"])
  }

  // MARK: Watching and taking over

  @Test func aTerminalNoClientHoldsTakesThePhonesSizeAtOnce() async {
    let stream = makeStream()
    stream.setGrid(TerminalGrid(cols: 40, rows: 30))
    stream.setDisplay(TerminalDisplay(foreground: "#e4e4e6", background: "#1e1f22", cursor: "#808080"))
    let connection = await attached(stream)
    connection.deliver(Self.replay)
    connection.deliver(Self.size(120, 40, held: false))
    await eventually { connection.controls.count >= 4 }
    #expect(stream.participating)
    #expect(
      connection.controls == [
        .ack(.init(bytes: 0)), .resize(.init(cols: 40, rows: 30)),
        .display(.init(foreground: "#e4e4e6", background: "#1e1f22", cursor: "#808080")), .activate,
      ])
  }

  @Test func aRunningShellContributesOncePerConnectionEvenWhenHeldElsewhere() async {
    let stream = makeStream()
    stream.setGrid(TerminalGrid(cols: 40, rows: 30))
    stream.setShellRunning(true)
    let first = await attached(stream, userInitiated: true)
    first.deliver(Self.size(120, 40, held: true))
    first.deliver(Self.size(41, 32, held: false))
    first.deliver(Self.size(80, 24, held: true))
    first.deliver("PAINT")
    await eventually { stream.painted && first.controls.count >= 3 }
    #expect(stream.participating)
    stream.watch()
    #expect(stream.participating)
    #expect(first.controls.filter { $0 == .activate }.count == 1)
    #expect(first.controls.filter { $0 == .resize(.init(cols: 40, rows: 30)) }.count == 1)
    stream.setHeld(true)
    stream.setHeld(false)
    await eventually { opener.connections.count == 2 && stream.phase == .open }
    let second = opener.last!
    second.deliver(Self.size(120, 40, held: true))
    second.deliver("AGAIN")
    await eventually { stream.painted && second.controls.count >= 2 }
    #expect(stream.participating)
    #expect(second.controls == [.resize(.init(cols: 40, rows: 30)), .ack(.init(bytes: 0))])
  }

  @Test func aHeldTerminalIsWatchedUntilTakenOverAndWatchingGoesBack() async {
    let stream = makeStream()
    stream.setGrid(TerminalGrid(cols: 40, rows: 30))
    let connection = await attached(stream)
    connection.deliver(Self.replay)
    connection.deliver(Self.size(120, 40, held: true))
    connection.deliver("PAINT")
    await eventually { stream.painted }
    // The grid changing while watching tells the daemon nothing.
    stream.setGrid(TerminalGrid(cols: 41, rows: 30))
    stream.typed(Data("x".utf8))
    await eventually { !connection.inputs.isEmpty }
    #expect(connection.controls == [.ack(.init(bytes: 0))])
    stream.takeOver()
    await eventually { connection.controls.count >= 3 }
    #expect(connection.controls.dropFirst() == [.resize(.init(cols: 41, rows: 30)), .activate])
    stream.watch()
    await eventually { connection.controls.count >= 4 }
    #expect(connection.controls.last == .watch)
    #expect(!stream.participating)
    // Chosen, watching survives the terminal falling free.
    connection.deliver(Self.size(41, 30, held: false))
    // Frames are read in order: once the output after it is on screen, the size has been taken.
    connection.deliver("after")
    await eventually { engine.text.hasSuffix("after") }
    #expect(!stream.participating)
  }

  @Test func aTakenOverTerminalAsksForItsSizeAgainOnReconnecting() async {
    let stream = makeStream()
    stream.setGrid(TerminalGrid(cols: 40, rows: 30))
    let first = await attached(stream)
    first.deliver(Self.replay)
    first.deliver(Self.size(40, 30, held: false))
    await eventually { stream.participating }
    stream.attach(userInitiated: false)
    await eventually { opener.connections.count == 2 && stream.phase == .open }
    let second = opener.last!
    await eventually { second.controls.count >= 2 }
    #expect(second.controls == [.resize(.init(cols: 40, rows: 30)), .ack(.init(bytes: 0))])
  }

  @Test func aDaemonThatSaysNoSizeGetsThePhonesSizeAsEveryClientDid() async {
    let stream = makeStream()
    stream.setGrid(TerminalGrid(cols: 40, rows: 30))
    let connection = await attached(stream)
    connection.deliver(.event(.replay(.init(length: 5, offset: 0, answered: 5))))
    connection.deliver("PAINT")
    await eventually { connection.controls.count >= 2 }
    #expect(stream.watchingSupported == false)
    #expect(stream.participating)
    #expect(connection.controls.contains(.resize(.init(cols: 40, rows: 30))))
    #expect(engine.layouts.last == TerminalGrid(cols: 40, rows: 30))
  }

  @Test func theGridIsSentOnceItHoldsStillWhileTakenOver() async {
    let stream = makeStream()
    stream.setGrid(TerminalGrid(cols: 40, rows: 30))
    let connection = await attached(stream)
    connection.deliver(Self.replay)
    connection.deliver(Self.size(40, 30, held: false))
    await eventually { stream.participating }
    stream.setGrid(TerminalGrid(cols: 40, rows: 20))
    stream.setGrid(TerminalGrid(cols: 40, rows: 12))
    await eventually {
      connection.controls.contains(.resize(.init(cols: 40, rows: 12))) && connection.controls.last == .activate
    }
    #expect(!connection.controls.contains(.resize(.init(cols: 40, rows: 20))))
    // A size change in the window the person works in turns them to the terminal.
    #expect(connection.controls.last == .activate)
  }

  // MARK: Holding, previews and reconnecting

  @Test func nothingIsSentWhileHeld() async {
    let stream = makeStream()
    let connection = await attached(stream)
    await eventually { !connection.controls.isEmpty }
    stream.setHeld(true)
    stream.typed(Data("x".utf8))
    stream.activate()
    engine.answers = ["?": "answer"]
    connection.deliver(Self.replay)
    connection.deliver("PAINT")
    connection.deliver("?")
    await eventually { engine.text.hasSuffix("?") }
    // Nothing can be sent after a hold to order this against: let what is queued run.
    await afterQueuedWork()
    #expect(connection.sent == [.control(.ack(.init(bytes: 0)))])
    #expect(!stream.acceptsInput)
  }

  @Test func aPreviewIsShownReadOnlyWithItsReportingModesTurnedOff() async {
    let stream = makeStream()
    var copied: [String] = []
    stream.onCopy = { copied.append($0) }
    engine.copies = ["saved": "old"]
    stream.showPreview()
    await eventually { opener.last != nil }
    let connection = opener.last!
    #expect(opener.queries == [[]])
    connection.deliver("saved screen")
    connection.end()
    await eventually { stream.painted }
    #expect(engine.text.hasPrefix("\u{1b}csaved screen\u{1b}[?1000l"))
    stream.typed(Data("x".utf8))
    #expect(connection.sent.isEmpty)
    #expect(copied.isEmpty)
    #expect(stream.showingPreview)
  }

  @Test func aDroppedLiveStreamIsAttachedAgainUpToFiveTimesThenGivesUp() async {
    let stream = makeStream()
    stream.live = true
    var connection = await attached(stream)
    for attempt in 1...5 {
      connection.end()
      await eventually { opener.connections.count == attempt + 1 && stream.phase == .open }
      #expect(stream.attempts == attempt)
      connection = opener.last!
    }
    connection.end()
    await eventually { stream.phase == .closed }
    // Nothing is attached after this: a reconnect would be a task of the stream, which the main actor has run by now.
    await afterQueuedWork()
    #expect(opener.connections.count == 6)
    #expect(stream.trouble == .disconnected)
    // A fresh snapshot tries again with fresh attempts.
    stream.retryIfGivenUp()
    await eventually { opener.connections.count == 7 }
    #expect(stream.attempts == 0)
  }

  @Test func attemptsStartOverOnceAStreamStaysOpenTenSeconds() async {
    let time = ManualTime()
    let stream = makeStream(sleep: { await time.sleep($0) })
    stream.live = true
    let first = await attached(stream)
    first.end()
    await eventually { stream.phase == .closed }
    #expect(stream.trouble == .reconnecting)
    await time.fireNext()
    await eventually { opener.connections.count == 2 && stream.phase == .open }
    #expect(stream.attempts == 1)
    #expect(stream.trouble == nil)
    // The only sleep left is the stable-connection wait.
    let reopened = time.now
    await time.fireNext()
    await eventually { stream.attempts == 0 }
    #expect(time.now - reopened == TerminalStream.stableConnection)
  }

  @Test func theReconnectingCoverShowsFromAFailedAttemptUntilOpen() async {
    let time = ManualTime()
    let stream = makeStream(sleep: { await time.sleep($0) })
    stream.live = true
    let first = await attached(stream)
    #expect(stream.trouble == nil)
    opener.failNext()
    first.end()
    await eventually { stream.phase == .closed }
    #expect(stream.trouble == .reconnecting)
    // The first attempt is refused: still reconnecting while the next waits.
    await time.fireNext()
    await eventually { stream.attempts == 1 && stream.phase == .closed }
    #expect(stream.trouble == .reconnecting)
    await time.fireNext()
    await eventually { stream.phase == .open }
    #expect(stream.trouble == nil)
    stream.setHeld(true)
    opener.last!.end()
    await eventually { stream.phase == .closed }
    // Held, the process is out of reach: its own cover, not the reconnecting one.
    #expect(stream.trouble == nil)
  }

  @Test func aTakeOverBeforeTheViewHasAGridWaitsForIt() async {
    let stream = makeStream()
    let connection = await attached(stream)
    connection.deliver(Self.replay)
    connection.deliver(Self.size(120, 40, held: true))
    connection.deliver("PAINT")
    await eventually { stream.painted }
    stream.takeOver()
    #expect(!stream.participating)
    stream.setGrid(TerminalGrid(cols: 40, rows: 30))
    #expect(stream.participating)
    await eventually { connection.controls.count >= 3 }
    #expect(connection.controls.dropFirst() == [.resize(.init(cols: 40, rows: 30)), .activate])
  }

  @Test func theLastViewLeavingDetachesTheStreamUntilAViewAttachesItAgain() async {
    let stream = makeStream()
    stream.viewAppeared()
    stream.viewAppeared()
    stream.live = true
    let connection = await attached(stream)
    stream.viewDisappeared()
    #expect(stream.phase == .open)
    stream.viewDisappeared()
    #expect(stream.phase == .idle)
    #expect(!stream.live)
    await eventually { connection.isClosed }
    // Hidden, nothing brings it back by itself: not a released hold, not a fresh snapshot.
    stream.setHeld(true)
    stream.setHeld(false)
    stream.retryIfGivenUp()
    await afterQueuedWork()
    #expect(opener.connections.count == 1)
  }

  @Test func aViewMovingToAnotherTerminalLeavesTheFirstAndKeepsTheSecond() async {
    let first = makeStream()
    let opener = opener
    let second = TerminalStream(target: "s2", open: { try opener.open($0, $1) }, sleep: Self.quickSleep)
    first.viewAppeared()
    first.live = true
    let connection = await attached(first)
    // The view is keyed by its terminal: the next one's view comes, then the first one's goes.
    second.viewAppeared()
    second.live = true
    second.attach(userInitiated: true)
    first.viewDisappeared()
    await eventually { connection.isClosed && second.phase == .open }
    #expect(first.phase == .idle)
    #expect(!first.live)
    #expect(second.live)
  }

  @Test func theBackoffDoublesUpToEightSeconds() {
    #expect((0..<6).map(TerminalStream.reconnectDelay) == [1, 2, 4, 8, 8, 8].map { Duration.seconds($0) })
  }

  @Test func aStreamThatEndsOnATargetThatIsNotLiveIsNotAttachedAgain() async {
    let stream = makeStream()
    let connection = await attached(stream)
    connection.end()
    await eventually { stream.phase == .closed }
    await afterQueuedWork()
    #expect(opener.connections.count == 1)
    #expect(stream.trouble == nil)
  }

  @Test func releasingTheHoldAttachesOnceWithFreshAttempts() async {
    let stream = makeStream()
    stream.live = true
    _ = await attached(stream)
    stream.setHeld(true)
    #expect(stream.trouble == nil)
    stream.setHeld(false)
    await eventually { opener.connections.count == 2 }
    #expect(stream.attempts == 0)
  }

  // MARK: Pure parts

  @Test func thePaintIsWrittenInTwoAndLiveOutputCountsOnFromTheMark() {
    var end: Int?
    let mark = TerminalOutput.TermEvent.Replay(length: 4, offset: 50, answered: 3)
    let paint = TerminalStream.planWrites(Data("abcd".utf8), mark: mark, outputEnd: &end)
    #expect(paint.map(\.offset) == [nil, 50])
    #expect(paint.map { String(decoding: $0.data, as: UTF8.self) } == ["abc", "d"])
    let live = TerminalStream.planWrites(Data("xyz".utf8), mark: nil, outputEnd: &end)
    #expect(live == [.init(data: Data("xyz".utf8), offset: 53)])
    var unknown: Int?
    #expect(TerminalStream.planWrites(Data("q".utf8), mark: nil, outputEnd: &unknown).first?.offset == nil)
  }
}
