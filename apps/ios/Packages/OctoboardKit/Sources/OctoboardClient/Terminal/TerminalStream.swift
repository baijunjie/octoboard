import Foundation
import Observation
import OctoboardProtocol
import OctoboardTransport

/// One terminal's stream (`/ws/term/:target`, a session's or a shell terminal's) and everything the daemon expects
/// of the client on it, ported from the desktop window's `terminal/TerminalController.ts` and following
/// "`GET /ws/term/:session` — terminal stream" in `apps/daemon/PROTOCOL.md`:
///
/// - **Attach**: the stream asks for the scrollback the engine keeps; the first binary frame is the daemon's first
///   paint, behind its `replay` mark and `size`, and live output follows.
/// - **Flow control**: `ack` with 0 bytes as the socket opens, then once about every 64 KiB of output parsed.
/// - **Answers**: what the emulator answers while parsing output goes as a `reply` naming the point in the output it
///   answers, never for the paint, for output of an earlier connection or while input is held; a focus report goes as
///   input.
/// - **Watching**: a session attaches as a watcher, laying the engine out at the size the `size` frames say.
///   `takeOver()` asks for the view's grid, tells the display and activates; `watch()` goes back. A terminal no client
///   holds is taken over at once, unless the person chose to watch it. Against a daemon that sends no `size` (one that
///   predates watching) the stream takes part in the size as every client did before.
/// - **Clipboard**: a program's OSC 52 copy is honoured, except in the paint and a saved preview.
/// - **Reconnecting**: a live target's dropped stream is attached again with the desktop window's backoff, up to five
///   times; the owner retries one that gave up (`retryIfGivenUp`), and nothing is sent or retried while the target's
///   process cannot be reached (`held`).
///
/// The engine is the view's, so it may come and go; the stream outlives it, and a view that brings a new engine
/// attaches again for its first paint.
@MainActor
@Observable
public final class TerminalStream {
  /// Where the stream stands.
  public enum Phase: Equatable, Sendable {
    /// Not attached: before the first attach, after `detach()`, or showing a saved preview.
    case idle
    /// Opening the stream.
    case connecting
    /// Attached and reading.
    case open
    /// The stream ended, or could not be opened.
    case closed
  }

  /// What covers the terminal because of its connection: nothing, the reconnecting arc, or the disconnected panel.
  public enum Trouble: Equatable, Sendable {
    case reconnecting
    case disconnected
  }

  /// The rows of scrollback the engine keeps and the first paint is asked to fill.
  public nonisolated static let scrollbackRows = 10_000
  /// How much parsed output is acknowledged at once.
  public nonisolated static let ackBytes = 64 * 1024
  /// How long the view's grid must hold still before it is sent.
  public nonisolated static let resizeSettle: Duration = .milliseconds(120)
  /// Turns off the mouse tracking and focus reporting a saved preview may have left on, which the emulator would
  /// otherwise answer with reports of its own.
  nonisolated static let resetReportingModes = Data(
    "\u{1b}[?1000l\u{1b}[?1002l\u{1b}[?1003l\u{1b}[?1004l\u{1b}[?1006l\u{1b}[?1015l".utf8)

  /// The id the stream is opened for: a session's or a shell terminal's.
  public let target: String

  public private(set) var phase: Phase = .idle
  /// Whether the screen shows anything of this attach yet: false from an attach until its first output is parsed.
  public private(set) var painted = false
  /// Whether this client's size counts: taken over, or against a daemon that predates watching.
  public private(set) var participating = false
  /// Whether the daemon has said the terminal's size on this stream, so it can be watched without resizing it.
  public private(set) var watchingSupported: Bool?
  /// Whether a saved preview is shown, read-only.
  public private(set) var showingPreview = false
  /// Whether the target's process cannot be reached: nothing is sent and nothing retried.
  public private(set) var held = false
  /// How many automatic attempts have been made since the stream last stayed open.
  public private(set) var attempts = 0

  /// Whether the target's process runs, by its own record: a stream that ends on a live target is a drop, which is
  /// attached again; on one that has ended it is the end.
  public var live = false {
    didSet {
      if live != oldValue { scheduleReconnect() }
    }
  }

  /// Puts on the clipboard the text a program asked to copy.
  @ObservationIgnored public var onCopy: (@MainActor (String) -> Void)?

  @ObservationIgnored public weak var engine: (any TerminalEngine)? {
    didSet { if engine !== oldValue { engine?.linksChanged() } }
  }
  /// The file path links in the terminal's output, which the engine draws and opens; nil where paths are not looked
  /// up. Cleared whenever the terminal is drawn afresh.
  @ObservationIgnored public var pathLinks: TerminalPathLinks? {
    didSet { pathLinks?.onChange = { [weak self] in self?.engine?.linksChanged() } }
  }
  @ObservationIgnored private let open: @Sendable (String, [URLQueryItem]) async throws -> any TerminalConnection
  @ObservationIgnored private let sleep: @Sendable (Duration) async -> Void
  @ObservationIgnored private var connection: (any TerminalConnection)?
  /// The open connection's frames to send, in order, sent by one task per connection.
  @ObservationIgnored private var outbox: AsyncStream<Outgoing>.Continuation?
  @ObservationIgnored private var reader: Task<Void, Never>?
  @ObservationIgnored private var generation = 0
  @ObservationIgnored private var firstFrame = true
  @ObservationIgnored private var sizeBeforePaint = false
  @ObservationIgnored private var replayMark: TerminalOutput.TermEvent.Replay?
  @ObservationIgnored private var outputEnd: Int?
  @ObservationIgnored private var parsedUnacknowledged = 0
  @ObservationIgnored private var pendingInput: [Data] = []
  @ObservationIgnored private var activateOnOpen = false
  /// Set for the length of a feed: the point in the output the data being parsed ends at (nil for output whose
  /// queries were answered already), and whether it is the paint or a preview, whose copies are ignored.
  @ObservationIgnored private var feeding: (offset: Int?, generation: Int, settled: Bool)?
  @ObservationIgnored private var grid: TerminalGrid?
  @ObservationIgnored private var display: TerminalDisplay?
  @ObservationIgnored private var sentGrid: TerminalGrid?
  @ObservationIgnored private var sentDisplay: TerminalDisplay?
  @ObservationIgnored private var resizeTask: Task<Void, Never>?
  @ObservationIgnored private var reconnectTask: Task<Void, Never>?
  @ObservationIgnored private var stableTask: Task<Void, Never>?
  private enum SizePolicy { case automatic, watching, shell }
  @ObservationIgnored private var sizePolicy = SizePolicy.automatic
  /// A take-over waiting for the view's grid.
  @ObservationIgnored private var takeOverPending = false
  /// How many views show the terminal now.
  @ObservationIgnored private var views = 0

  /// The most automatic attempts made before the disconnected panel.
  public nonisolated static let maxAttempts = 5
  /// How long a stream must stay open before its attempts start over.
  public nonisolated static let stableConnection: Duration = .seconds(10)

  /// The wait before automatic attempt `attempt` (from 0): 1, 2, 4, then 8 seconds.
  public nonisolated static func reconnectDelay(_ attempt: Int) -> Duration {
    .seconds(min(1 << min(attempt, 3), 8))
  }

  public init(
    target: String,
    open: @escaping @Sendable (String, [URLQueryItem]) async throws -> any TerminalConnection,
    sleep: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }
  ) {
    self.target = target
    self.open = open
    self.sleep = sleep
  }

  /// A stream over `link`.
  public convenience init(target: String, link: any DaemonLink) {
    self.init(target: target) { target, query in try await link.openTerminal(target, query: query) }
  }

  /// What covers the terminal because of its connection, worked out as the desktop window's
  /// `useTerminalReconnect` does: nothing while open, while a first attempt connects, while held or not live.
  public var trouble: Trouble? {
    guard live, !held, !showingPreview else { return nil }
    switch phase {
    case .open, .idle: return nil
    case .connecting: return attempts == 0 ? nil : .reconnecting
    case .closed: return attempts >= Self.maxAttempts ? .disconnected : .reconnecting
    }
  }

  /// Whether input typed now has somewhere to go.
  public var acceptsInput: Bool {
    !held && !showingPreview && (phase == .open || phase == .connecting)
  }

  // MARK: - Attaching

  /// Opens the stream anew, resetting the screen: the first paint redraws it. `userInitiated` is an attach the person
  /// asked for (picking the terminal, Reconnect), which tells the daemon the person turned to it.
  public func attach(userInitiated: Bool) {
    generation += 1
    let generation = generation
    closeConnection()
    reconnectTask?.cancel()
    pendingInput = []
    replayMark = nil
    outputEnd = nil
    parsedUnacknowledged = 0
    firstFrame = true
    sizeBeforePaint = false
    sentGrid = nil
    sentDisplay = nil
    activateOnOpen = userInitiated
    showingPreview = false
    painted = false
    resetScreen()
    setPhase(.connecting)
    let open = open
    let target = target
    reader = Task { [weak self] in
      let connection: any TerminalConnection
      do {
        connection = try await open(target, [URLQueryItem(name: "history", value: String(Self.scrollbackRows))])
      } catch {
        self?.ended(generation)
        return
      }
      guard let self, generation == self.generation else {
        await connection.close()
        return
      }
      self.opened(connection, generation)
      do {
        for try await frame in connection.frames {
          guard generation == self.generation else { return }
          self.receive(frame, generation)
        }
      } catch {}
      self.ended(generation)
    }
  }

  /// Closes the stream without opening another; the screen keeps what it shows.
  public func detach() {
    generation += 1
    closeConnection()
    reconnectTask?.cancel()
    stableTask?.cancel()
    resizeTask?.cancel()
    pendingInput = []
    setPhase(.idle)
  }

  /// Shows the saved terminal preview of a session with no process: the stream sends it as one frame and closes.
  /// Read-only: nothing is sent on it, and nothing typed goes anywhere.
  public func showPreview() {
    generation += 1
    let generation = generation
    closeConnection()
    reconnectTask?.cancel()
    pendingInput = []
    showingPreview = true
    painted = false
    resetScreen()
    setPhase(.idle)
    let open = open
    let target = target
    reader = Task { [weak self] in
      guard let connection = try? await open(target, []) else { return }
      guard let self, generation == self.generation else {
        await connection.close()
        return
      }
      self.connection = connection
      do {
        for try await frame in connection.frames {
          guard generation == self.generation else { return }
          guard case .output(let data) = frame else { continue }
          self.feed(data, offset: nil, settled: true)
          self.feed(Self.resetReportingModes, offset: nil, settled: true)
          self.painted = true
        }
      } catch {}
      if generation == self.generation { self.connection = nil }
    }
  }

  /// A view showing the terminal came on screen. Its owner then attaches it for the target's state, as on first use.
  public func viewAppeared() {
    views += 1
  }

  /// A view showing the terminal went. Once none shows it, the stream is detached and not live, so nothing hidden
  /// acknowledges output, reconnects or takes the terminal over, as the desktop window disposes of a terminal's
  /// controller when its view unmounts; the stream itself is kept, with its size and watching state, for the next view,
  /// whose owner attaches it again.
  public func viewDisappeared() {
    views = max(views - 1, 0)
    guard views == 0 else { return }
    live = false
    detach()
  }

  /// The view brought a new engine (it was rebuilt): attach again for its first paint, or load the preview again.
  public func engineReplaced() {
    if showingPreview {
      showPreview()
    } else if phase != .idle {
      attach(userInitiated: false)
    }
  }

  /// Holds or releases everything sent to the target, for as long as its process cannot be reached. Held, nothing
  /// is sent or kept for later and no attempt is made; released, the target is attached once with fresh attempts.
  public func setHeld(_ held: Bool) {
    guard self.held != held else { return }
    self.held = held
    if held {
      pendingInput = []
      resizeTask?.cancel()
      reconnectTask?.cancel()
      activateOnOpen = false
      return
    }
    attempts = 0
    if live { attach(userInitiated: false) }
  }

  /// Attaches a live target whose automatic attempts are spent, with fresh attempts: the device's connection came
  /// back with a fresh snapshot.
  public func retryIfGivenUp() {
    guard live, !held, phase == .closed, attempts >= Self.maxAttempts else { return }
    attempts = 0
    attach(userInitiated: false)
  }

  /// The disconnected panel's Reconnect: the attempts start over.
  public func reconnectNow() {
    attempts = 0
    attach(userInitiated: true)
  }

  // MARK: - What the engine reports

  /// What the person typed, pasted or pressed. Queued while the stream connects, dropped while held, in a preview or
  /// without a stream.
  public func typed(_ data: Data) {
    guard !held, !showingPreview, !data.isEmpty else { return }
    switch phase {
    case .open: send(input: data)
    case .connecting: pendingInput.append(data)
    default: break
    }
  }

  /// What the emulator sent the program: an answer to a query in the output being parsed goes as a `reply` naming
  /// the point it answers, a focus report and anything sent outside a feed go as input.
  public func answered(_ data: Data) {
    guard let feeding, !Self.isFocusReport(data) else {
      typed(data)
      return
    }
    guard !held, !showingPreview, let offset = feeding.offset, feeding.generation == generation, phase == .open
    else { return }
    send(.reply(.init(data: String(decoding: data, as: UTF8.self), offset: offset)))
  }

  /// The text a program asked to copy (OSC 52): put on the clipboard unless it was in the paint or a preview, which
  /// were asked before the attach.
  public func programCopied(_ text: String) {
    guard feeding?.settled != true, !showingPreview, !text.isEmpty else { return }
    onCopy?(text)
  }

  /// Pastes `text` into the terminal as the person's paste (an image's path), bracketed when the program asks for it.
  /// Nothing is pasted while the terminal takes no input.
  public func paste(_ text: String) {
    guard acceptsInput else { return }
    engine?.paste(text)
  }

  /// The person turned to the terminal (pressed on it): the daemon makes this client the most recently active one.
  public func activate() {
    guard !held, !showingPreview else { return }
    switch phase {
    case .open: send(.activate)
    case .connecting: activateOnOpen = true
    default: break
    }
  }

  // MARK: - Size and display

  /// The grid the view fits at the font it draws with. Sent, once it holds still, while this client takes part in the
  /// size; laid out at once against a daemon that says no size.
  public func setGrid(_ grid: TerminalGrid) {
    guard grid.isSupported, self.grid != grid else { return }
    self.grid = grid
    if watchingSupported != true { layOut(grid) }
    if takeOverPending {
      takeOver()
      return
    }
    guard participating else { return }
    resizeTask?.cancel()
    let sleep = sleep
    resizeTask = Task { [weak self] in
      await sleep(Self.resizeSettle)
      guard !Task.isCancelled, let self else { return }
      self.sendSize(activating: true)
    }
  }

  /// The colours and cell size the view draws with; told the daemon while this client takes part in the size.
  public func setDisplay(_ display: TerminalDisplay) {
    guard self.display != display else { return }
    self.display = display
    if participating { sendDisplay() }
  }

  /// A running shell contributes its grid on every attachment, even when another client already holds it.
  /// Let opened() send it once. Size reports from other clients must never trigger another activation.
  public func setShellRunning(_ running: Bool) {
    live = running
    sizePolicy = .shell
    takeOverPending = false
    participating = running
    if running && phase == .open && !held {
      sendSize(activating: false)
      sendDisplay()
    }
  }

  /// Takes the terminal over: asks for the view's grid, tells the display and activates, so the terminal takes this
  /// client's size.
  public func takeOver() {
    guard sizePolicy != .shell else { return }
    sizePolicy = .automatic
    guard grid != nil else {
      takeOverPending = true
      return
    }
    takeOverPending = false
    participating = true
    if phase == .connecting { activateOnOpen = true }
    guard phase == .open, !held else { return }
    sendSize(activating: false)
    sendDisplay()
    send(.activate)
  }

  /// Goes back to watching: this client's size and display no longer count.
  public func watch() {
    guard sizePolicy != .shell else { return }
    sizePolicy = .watching
    takeOverPending = false
    guard participating, watchingSupported == true else { return }
    participating = false
    sentGrid = nil
    sentDisplay = nil
    resizeTask?.cancel()
    if phase == .open, !held { send(.watch) }
  }

  // MARK: - The stream

  private func opened(_ connection: any TerminalConnection, _ generation: Int) {
    self.connection = connection
    let (stream, continuation) = AsyncStream.makeStream(of: Outgoing.self)
    outbox = continuation
    Task {
      for await item in stream {
        switch item {
        case .control(let control): try? await connection.send(control)
        case .input(let data): try? await connection.send(input: data)
        }
      }
    }
    setPhase(.open)
    stableTask?.cancel()
    let sleep = sleep
    stableTask = Task { [weak self] in
      await sleep(Self.stableConnection)
      guard !Task.isCancelled, let self, self.generation == generation, self.phase == .open else { return }
      self.attempts = 0
    }
    guard !held else { return }
    if activateOnOpen { send(.activate) }
    activateOnOpen = false
    // A client that took the terminal over asks for its size again on every attach: the daemon forgets it with the
    // connection.
    if participating {
      sendSize(activating: false)
      sendDisplay()
    }
    for data in pendingInput { send(input: data) }
    pendingInput = []
    // Opts into the daemon's credit window at once, rather than with the first batch acknowledged.
    send(.ack(.init(bytes: 0)))
  }

  private func receive(_ frame: TerminalFrame, _ generation: Int) {
    switch frame {
    case .event(.replay(let mark)):
      if mark.length > 0 {
        replayMark = mark
      } else {
        outputEnd = mark.offset
      }
    case .event(.size(let size)):
      sized(size)
    case .event(.unrecognized):
      break
    case .output(let data):
      output(data, generation)
    }
  }

  private func sized(_ size: TerminalOutput.TermEvent.Size) {
    watchingSupported = true
    if firstFrame { sizeBeforePaint = true }
    layOut(TerminalGrid(cols: size.cols, rows: size.rows))
    if !size.held && !participating && sizePolicy == .automatic { takeOver() }
  }

  private func output(_ data: Data, _ generation: Int) {
    let paint = firstFrame
    firstFrame = false
    if paint && !sizeBeforePaint {
      // A daemon that predates watching: this client's size counts, as every client's did.
      watchingSupported = false
      participating = sizePolicy != .shell || live
      if let grid { layOut(grid) }
      if !held {
        sendSize(activating: false)
        sendDisplay()
      }
    }
    for write in Self.planWrites(data, mark: replayMark, outputEnd: &outputEnd) {
      feed(write.data, offset: write.offset, settled: paint)
    }
    replayMark = nil
    acknowledge(data.count, generation)
    if !painted { painted = true }
  }

  private func feed(_ data: Data, offset: Int?, settled: Bool) {
    guard let engine, !data.isEmpty else { return }
    feeding = (offset, generation, settled)
    defer { feeding = nil }
    engine.feed(data, settled: settled)
  }

  private func acknowledge(_ bytes: Int, _ generation: Int) {
    guard generation == self.generation, phase == .open else { return }
    parsedUnacknowledged += bytes
    guard parsedUnacknowledged >= Self.ackBytes else { return }
    send(.ack(.init(bytes: parsedUnacknowledged)))
    parsedUnacknowledged = 0
  }

  private func ended(_ generation: Int) {
    guard generation == self.generation else { return }
    connection = nil
    outbox?.finish()
    outbox = nil
    stableTask?.cancel()
    setPhase(.closed)
    scheduleReconnect()
  }

  private func scheduleReconnect() {
    reconnectTask?.cancel()
    guard live, !held, !showingPreview, phase == .closed, attempts < Self.maxAttempts else { return }
    let delay = Self.reconnectDelay(attempts)
    let sleep = sleep
    reconnectTask = Task { [weak self] in
      await sleep(delay)
      guard !Task.isCancelled, let self, self.live, !self.held, self.phase == .closed else { return }
      self.attempts += 1
      self.attach(userInitiated: false)
    }
  }

  private func layOut(_ grid: TerminalGrid) {
    engine?.layOut(cols: grid.cols, rows: grid.rows)
  }

  private func resetScreen() {
    pathLinks?.clear()
    feed(Data("\u{1b}c".utf8), offset: nil, settled: true)
  }

  private func closeConnection() {
    reader?.cancel()
    reader = nil
    outbox?.finish()
    outbox = nil
    if let connection {
      Task { await connection.close() }
    }
    connection = nil
  }

  private func setPhase(_ phase: Phase) {
    if self.phase != phase { self.phase = phase }
  }

  private func sendSize(activating: Bool) {
    guard participating, !held, phase == .open, let grid, sentGrid != grid else { return }
    sentGrid = grid
    send(.resize(.init(cols: grid.cols, rows: grid.rows)))
    // The person changing the layout of the window they work in takes the terminal's size with it; the size goes
    // first, so the activation applies it.
    if activating { send(.activate) }
  }

  private func sendDisplay() {
    guard participating, !held, phase == .open, let display, sentDisplay != display else { return }
    sentDisplay = display
    send(
      .display(
        .init(
          foreground: display.foreground, background: display.background, cursor: display.cursor,
          cellWidth: display.cellWidth, cellHeight: display.cellHeight)))
  }

  private enum Outgoing: Sendable {
    case control(TerminalInput.TermControl)
    case input(Data)
  }

  private func send(_ control: TerminalInput.TermControl) {
    outbox?.yield(.control(control))
  }

  private func send(input: Data) {
    outbox?.yield(.input(input))
  }

  // MARK: - Pure parts

  /// A focus report (`CSI I`, `CSI O`): the terminal gaining or losing focus, not an answer to a query.
  nonisolated static func isFocusReport(_ data: Data) -> Bool {
    data.count == 3 && data[data.startIndex] == 0x1b && data[data.startIndex + 1] == UInt8(ascii: "[")
      && (data[data.startIndex + 2] == UInt8(ascii: "I") || data[data.startIndex + 2] == UInt8(ascii: "O"))
  }

  /// One write of a frame: its data and the point in the output it ends at, nil for output whose queries were
  /// answered already.
  struct PlannedWrite: Equatable {
    var data: Data
    var offset: Int?
  }

  /// Splits a frame into the writes to make, each with the point in the output it ends at, and moves `outputEnd` on
  /// past it. `mark` is the replay mark still waiting for the paint it describes, which is written in two: the part
  /// whose queries were answered already and the rest. Ported from `planOutputWrites` in the desktop window's
  /// `terminal/terminalOutput.ts`.
  nonisolated static func planWrites(_ data: Data, mark: TerminalOutput.TermEvent.Replay?, outputEnd: inout Int?)
    -> [PlannedWrite]
  {
    if let mark, mark.length == data.count {
      outputEnd = mark.offset
      let answered = min(max(mark.answered, 0), data.count)
      let start = data.startIndex
      return [
        PlannedWrite(data: data[start..<start + answered], offset: nil),
        PlannedWrite(data: data[(start + answered)...], offset: mark.offset),
      ]
    }
    let end = outputEnd.map { $0 + data.count }
    outputEnd = end
    return [PlannedWrite(data: data, offset: end)]
  }
}
