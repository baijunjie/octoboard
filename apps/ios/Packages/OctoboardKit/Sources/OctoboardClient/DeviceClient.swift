import Foundation
import Observation
import OctoboardProtocol
import OctoboardTransport

/// One device's client state: takes each control connection its `DaemonLink` hands out, fills the store from the
/// snapshot and the deltas, sends requests and pairs them with their replies, and keeps the heartbeat. The link
/// reconnects by itself; each new connection starts with a fresh snapshot, which replaces the store's state. Every
/// connected device has one, and all of them stay current while the interface shows one.
@MainActor
@Observable
public final class DeviceClient: Identifiable {
  public nonisolated let id: String
  /// The name the user knows the device by.
  public var name: String
  public let store = DeviceStore()
  public let questions: QuestionStore
  /// The prompts addressed to the user that are waiting for an answer.
  public let prompts = PromptStore()
  /// The daemon's scheduled tasks, listed after each snapshot by the device's screen.
  public let scheduledTasks = ScheduledTaskStore()
  /// Which sessions have report pages, listed for the selected project session by the device's screen.
  public let reports = ReportPresence()
  /// A request that this device's Scheduled tasks page open on a task (a run's notification tapped), which its screen
  /// takes up and clears.
  public var taskPageRequest: String?
  /// The checked writes of the daemon's settings this client has in flight.
  @ObservationIgnored public let settingsWrites = SettingsWriteGuard()
  public private(set) var state: ConnectionState = .idle
  /// One foreground request can follow the next outcome. A retry can fail with exactly the same state
  /// as before, and intermediate state changes can be coalesced by the view.
  @ObservationIgnored public var onConnectionOutcome: (@MainActor (ConnectionProblem?) -> Void)?

  private func finishAttempt(_ problem: ConnectionProblem?) {
    let completion = onConnectionOutcome
    onConnectionOutcome = nil
    completion?(problem)
  }

  /// The connection whose snapshot is on screen, used to invalidate actions held across a reconnect.
  public private(set) var snapshotConnection: Int?
  /// The daemon the link reached last.
  public private(set) var daemon: DaemonVersion?
  /// Whether Import looks at what a source holds first (`DaemonVersion.offersSourceInspection`); before a daemon has
  /// been reached, it sends the source in one step, which every daemon of the generation takes.
  public var offersSourceInspection: Bool { daemon?.offersSourceInspection ?? false }

  @ObservationIgnored public let link: any DaemonLink
  @ObservationIgnored private let heartbeat: HeartbeatPolicy
  @ObservationIgnored private let errors: ErrorCenter
  @ObservationIgnored private var tasks: [Task<Void, Never>] = []
  @ObservationIgnored private var connection: (any ControlConnection)?
  @ObservationIgnored private var linkState: LinkState = .disconnected
  @ObservationIgnored private var lastProblem: ConnectionProblem?
  @ObservationIgnored private var pending: [String: CheckedContinuation<ControlOutput.Event, any Error>] = [:]
  /// The `type` of each request waiting in `pending` that was sent as a control request, so that a daemon that predates
  /// it, which refuses it with an `unreadable_request` carrying no id, still answers it.
  @ObservationIgnored private var pendingTypes: [String: String] = [:]
  @ObservationIgnored private var requestCount = 0
  @ObservationIgnored private var connectionCount = 0
  @ObservationIgnored private var lastHeard: ContinuousClock.Instant
  /// The connection the heartbeat closed for its silence.
  @ObservationIgnored private var silenced: ObjectIdentifier?
  @ObservationIgnored private var observers: [UUID: @MainActor (ControlOutput.Event) -> Void] = [:]
  /// Shows a notice about a session that needs no answer as a toast (`showNotice`); set by `ConnectedDevices`.
  @ObservationIgnored public var onNotice: (@MainActor (DaemonError, _ session: String) -> Void)?
  /// The browse requests of the current connection (`Browse/BrowseLane.swift`).
  @ObservationIgnored let browseLane = BrowseLane()
  /// The acknowledged content searches, by their `search` name, holding their places until they end.
  @ObservationIgnored var contentSearches: [String: BrowseLane.Ticket] = [:]

  public init(
    id: String, name: String, link: any DaemonLink, errors: ErrorCenter, heartbeat: HeartbeatPolicy = .standard
  ) {
    self.id = id
    questions = QuestionStore(device: id)
    self.name = name
    self.link = link
    self.errors = errors
    self.heartbeat = heartbeat
    lastHeard = heartbeat.now()
  }

  /// Starts following the link and connects it.
  public func start() {
    guard tasks.isEmpty else { return }
    let link = link
    tasks = [
      Task { [weak self] in
        for await state in link.states() {
          guard !Task.isCancelled else { return }
          self?.linkChanged(state)
        }
      },
      Task { [weak self] in
        for await connection in link.controlConnections() {
          guard !Task.isCancelled else { return }
          await self?.serve(connection)
        }
      },
    ]
    link.connect()
  }

  /// Disconnects the link and stops following it.
  public func stop() {
    onConnectionOutcome = nil
    for task in tasks { task.cancel() }
    tasks = []
    link.disconnect()
    failPending()
    snapshotConnection = nil
    state = .idle
  }

  /// Fallback is a decision about a stopped attempt, never an intermediate retry.
  public var directFailure: DirectFailure? {
    switch state {
    case .disconnected(.link(.direct(let error))): error
    default: nil
    }
  }

  /// Connects again after the link stopped on a failure, or at once while it waits to retry.
  public func retry(manual: Bool = true) {
    // A previous refusal would otherwise keep offering Retry while the first snapshot is already on its way.
    if !store.hasSnapshot && state.offersRetry { lastProblem = nil }
    if manual { link.retry() } else { link.connect() }
  }

  /// Whether the device has a connection a request can be sent on.
  public var isConnected: Bool { state == .connected && connection != nil }

  /// Sends `body` with a request id and waits for the reply carrying it: an `ack`, a typed reply, or an `error`, which
  /// throws. A request in flight when the connection drops throws `connectionLost` and is never sent again.
  ///
  /// A daemon that predates the request's `type` refuses it with an `unreadable_request` that carries no id ("Within a
  /// generation" in `apps/daemon/PROTOCOL.md`); that refusal, naming the type as unknown, is taken as the reply to the
  /// earliest such request waiting, so it throws rather than waiting for ever.
  public func request(_ body: ControlInput.RequestBody) async throws(RequestError) -> ControlOutput.Event {
    try await exchange(type: body.tag) { connection, id in
      try await connection.send(ControlInput.Request(body: body, id: id))
    }
  }

  /// Sends a browse request (a project's branches, files and changes, which the daemon serves on their own lane) in no
  /// slot and whole, and waits for the reply carrying its id, as `request(_:)` does. It takes its place in the
  /// connection's browse lane; `browse(_:slot:askedByPerson:progress:)` reads a large reply in parts.
  public func request(
    _ body: ControlInput.BrowseBody, askedByPerson: Bool? = nil
  ) async throws(RequestError) -> ControlOutput.Event {
    let ticket: BrowseLane.Ticket
    do {
      ticket = try await browseLane.acquire()
    } catch {
      throw .connectionLost
    }
    defer { browseLane.release(ticket) }
    return try await exchange { connection, id in
      try await connection.send(ControlInput.BrowseRequest(body: body, id: id, askedByPerson: askedByPerson))
    }
  }

  /// Sends a frame built by `send` with a fresh request id and waits for the reply carrying it.
  func exchange(
    type: String? = nil,
    _ send: @escaping @Sendable (any ControlConnection, String) async throws -> Void
  ) async throws(RequestError) -> ControlOutput.Event {
    guard let connection, state == .connected else { throw .notConnected }
    requestCount += 1
    let id = "r\(requestCount)"
    do {
      return try await withCheckedThrowingContinuation { continuation in
        pending[id] = continuation
        if let type { pendingTypes[id] = type }
        Task {
          do {
            try await send(connection, id)
          } catch {
            self.pendingTypes.removeValue(forKey: id)
            self.pending.removeValue(forKey: id)?.resume(throwing: RequestError.connectionLost)
          }
        }
      }
    } catch let error as RequestError {
      throw error
    } catch {
      throw .connectionLost
    }
  }

  /// Sends `body` and shows its failure through the error center, under `title` where the failure's code has no alert
  /// title of its own or `keepTitle` keeps it (a dialog's submit or confirmation), with the remedy `recovery` names
  /// for it (`PresentedError.recovery`); the reply itself is dropped.
  public func perform(
    _ body: ControlInput.RequestBody, failureTitle title: String, keepTitle: Bool = false,
    recovery: @escaping @Sendable (DaemonError) -> String? = { _ in nil }
  ) {
    Task { await performAndWait(body, failureTitle: title, keepTitle: keepTitle, recovery: recovery) }
  }

  /// Sends `body` like `perform` and waits for the reply, for a control that shows it is waiting: true when the daemon
  /// accepted it. A refusal is shown through the error center, titled as `perform` titles it; a request the connection
  /// dropped is not retried.
  @discardableResult
  public func performAndWait(
    _ body: ControlInput.RequestBody, failureTitle title: String, keepTitle: Bool = false,
    recovery: @Sendable (DaemonError) -> String? = { _ in nil }
  ) async -> Bool {
    do {
      _ = try await request(body)
      return true
    } catch RequestError.daemon(let error) {
      errors.present(
        PresentedError(
          device: name, title: title, error: error, deviceID: id, keepTitle: keepTitle, recovery: recovery(error)))
    } catch {
      // A request the connection dropped is not retried; the fresh snapshot shows what became of it.
    }
    return false
  }

  /// Whether a failure is on screen as an alert.
  public var isShowingError: Bool { errors.current != nil }

  /// Shows a refusal the caller already holds through the error center, under `title` where its code has no alert
  /// title of its own or `keepTitle` keeps it.
  /// `recovery` is the remedy the surface that failed names for it (`PresentedError.recovery`).
  public func report(
    _ error: DaemonError, title: String?, content: String? = nil, session: String? = nil, keepTitle: Bool = false,
    recovery: String? = nil
  ) {
    errors.present(
      PresentedError(
        device: name, title: title, error: error, deviceID: id, content: content, session: session,
        keepTitle: keepTitle, recovery: recovery))
  }

  /// The account whose provider's own way to log in `error` asks for (`SignInHint.target`), with the configuration
  /// directory as this device's host displays it; nil for any other failure.
  public func signInHintTarget(of error: DaemonError) -> SignInHint.Target? {
    guard var target = SignInHint.target(of: error, in: store) else { return nil }
    target.dir = HostPath.display(target.dir, paths: store.hostPaths)
    return target
  }

  /// Shows a failed request's refusal as `report(_:title:)` does; a request the connection dropped shows nothing, since
  /// the screen already says the device is unreachable and the fresh snapshot shows what became of it.
  public func report(_ error: RequestError, title: String?) {
    if case .daemon(let refusal) = error { report(refusal, title: title) }
  }

  /// Shows a notice of the daemon about `session` that is no failure and has no place on screen of its own, as a toast
  /// titled with where the session is ("Toasts" in `docs/product/toasts.md`).
  public func showNotice(_ notice: DaemonError, session: String) {
    onNotice?(notice, session)
  }

  // MARK: - The link

  private func linkChanged(_ link: LinkState) {
    linkState = link
    switch link {
    case .disconnected:
      state = .idle
    case .connecting:
      state = store.hasSnapshot || lastProblem != nil ? .reconnecting(lastProblem) : .connecting
    case .connected:
      // Connected once the snapshot is in (`serve`).
      if snapshotConnection != nil && connection != nil {
        state = .connected
      } else if state == .idle {
        state = .connecting
      }
    case .waitingToRetry(let failure, _):
      lastProblem = .link(failure)
      state = .reconnecting(.link(failure))
      if case .direct = failure { return }
      finishAttempt(.link(failure))
    case .stopped(.generationMismatch(let daemon, let generation)):
      self.daemon = daemon
      state = .incompatible(daemonGeneration: daemon.generation, daemonVersion: daemon.daemonVersion)
      finishAttempt(.link(.generationMismatch(daemon: daemon, appGeneration: generation)))
    case .stopped(let failure):
      lastProblem = .link(failure)
      state = .disconnected(.link(failure))
      finishAttempt(.link(failure))
    }
  }

  /// Reads one control connection until it ends: its first event is the snapshot, then the deltas and replies.
  private func serve(_ connection: any ControlConnection) async {
    self.connection = connection
    // The connection's own version: the link's states are followed on another task and may trail it.
    daemon = connection.daemon
    connectionCount += 1
    let generation = connectionCount
    lastHeard = heartbeat.now()
    let watch = Task { [weak self] in await self?.keepHeartbeat(on: connection) }
    defer {
      watch.cancel()
      if self.connection === connection {
        self.connection = nil
        snapshotConnection = nil
      }
      failPending()
    }
    do {
      for try await event in connection.events {
        guard !Task.isCancelled else { return }
        lastHeard = heartbeat.now()
        handle(event)
        if case .snapshot = event {
          snapshotConnection = generation
          state = .connected
          finishAttempt(nil)
        }
      }
      lastProblem = silenced == ObjectIdentifier(connection) ? .silent : .closed
    } catch let error as DirectFailure {
      lastProblem = .link(.direct(error))
    } catch {
      lastProblem =
        silenced == ObjectIdentifier(connection)
        ? .silent : .link(error as? LinkFailure ?? .failed(detail: error.localizedDescription))
    }
    guard !Task.isCancelled else { return }
    if link.usesDirect {
      // Only the link knows whether the next attempt is allowed and which failure stopped it.
      if case .stopped = linkState { return }
      if case .disconnected = linkState { return }
      state = .reconnecting(lastProblem)
    } else if snapshotConnection == nil {
      state = .reconnecting(lastProblem)
      finishAttempt(lastProblem)
    } else if state == .connected {
      state = .reconnecting(lastProblem)
    }
  }

  /// Sends `ping` every `pingInterval` and closes the connection once nothing has been heard for `silenceTimeout`,
  /// without waiting for a close that a dead connection may never deliver; the link then reconnects.
  private func keepHeartbeat(on connection: any ControlConnection) async {
    let check = min(heartbeat.pingInterval, heartbeat.silenceTimeout / 3)
    var lastPing = heartbeat.now()
    while !Task.isCancelled {
      await heartbeat.sleep(check)
      if Task.isCancelled { return }
      let now = heartbeat.now()
      if now - lastHeard >= heartbeat.silenceTimeout {
        silenced = ObjectIdentifier(connection)
        await connection.close()
        return
      }
      if now - lastPing >= heartbeat.pingInterval {
        lastPing = now
        try? await connection.send(ControlInput.Request(body: .ping))
      }
    }
  }

  /// Calls `observer` with every event the daemon sends from now on, after the store and the prompts took it (and, after
  /// a workspace's or project's deletion, a session deletion for each session it took with it), until the returned token
  /// is passed to `removeObserver`. For replies and announcements that no store keeps (a page list, a notice, an
  /// import's progress).
  @discardableResult
  public func addObserver(_ observer: @escaping @MainActor (ControlOutput.Event) -> Void) -> UUID {
    let token = UUID()
    observers[token] = observer
    return token
  }

  public func removeObserver(_ token: UUID) {
    observers[token] = nil
  }

  /// Hands `event` to the stores and then to the observers.
  private func deliver(_ event: ControlOutput.Event) {
    store.apply(event)
    prompts.apply(event)
    scheduledTasks.apply(event)
    reports.apply(event)
    questions.apply(event, store: store)
    if case .projectContentSearchEnded(let ended) = event,
      let ticket = contentSearches.removeValue(forKey: ended.search)
    {
      browseLane.release(ticket)
    }
    for observer in observers.values { observer(event) }
  }

  private func handle(_ event: ControlOutput.Event) {
    let taken = store.sessionsTaken(by: event)
    deliver(event)
    // The daemon says that a deleted workspace or project took its sessions with it only through that one event:
    // everything that keeps something per session (prompts, pages, terminals, conversations) hears of each as deleted,
    // as the desktop window's store drops them all (`withoutSessions`).
    for session in taken { deliver(.sessionDeleted(.init(session: session))) }
    // Only a reply someone waits for, or an error, needs its id read.
    let isError = if case .error = event { true } else { false }
    let id = pending.isEmpty && !isError ? nil : event.requestID
    if let id, let continuation = pending.removeValue(forKey: id) {
      pendingTypes.removeValue(forKey: id)
      if case .error(let error) = event {
        continuation.resume(throwing: RequestError.daemon(DaemonError(error)))
      } else {
        continuation.resume(returning: event)
      }
      return
    }
    // An error with no request id is the daemon's own broadcast: something failed that no request of this client
    // waits on.
    if id == nil, case .error(let error) = event {
      if let waiting = requestRefusedAsUnknown(error), let continuation = pending.removeValue(forKey: waiting) {
        pendingTypes.removeValue(forKey: waiting)
        continuation.resume(throwing: RequestError.daemon(DaemonError(error)))
        return
      }
      errors.present(PresentedError(device: name, title: nil, error: DaemonError(error), deviceID: self.id))
    }
  }

  /// The id of the earliest waiting request whose `type` an id-less `unreadable_request` names as unknown: how a daemon
  /// that predates the type refuses it (serde's `unknown variant `<type>``).
  private func requestRefusedAsUnknown(_ error: ControlOutput.Event.Error) -> String? {
    guard error.code == "unreadable_request", !pendingTypes.isEmpty else { return nil }
    let detail = error.params["detail"] ?? error.message
    return
      pendingTypes
      .filter { detail.contains("unknown variant `\($0.value)`") }
      .keys
      .min { (Int($0.dropFirst()) ?? 0) < (Int($1.dropFirst()) ?? 0) }
  }

  private func failPending() {
    pendingTypes = [:]
    browseLane.reset()
    contentSearches = [:]
    let waiting = pending
    pending = [:]
    for continuation in waiting.values {
      continuation.resume(throwing: RequestError.connectionLost)
    }
  }
}

extension ControlOutput.Event {
  /// The request id a reply carries, read from the event as the daemon wrote it.
  var requestID: String? {
    struct Envelope: Decodable { var id: String? }
    guard let data = try? JSONEncoder().encode(self) else { return nil }
    return (try? JSONDecoder().decode(Envelope.self, from: data))?.id
  }
}
