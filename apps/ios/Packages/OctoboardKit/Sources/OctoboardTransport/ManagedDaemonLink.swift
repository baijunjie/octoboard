import Foundation
import OctoboardProtocol

/// Direct opens authenticated control, terminal and loopback streams using a stored grant. SSH signs in,
/// checks the daemon address and opens a separate proxy for each stream. A link never changes
/// transport during a retry.
public actor ManagedDaemonLink: DaemonLink {
  /// What the link needs besides the device.
  public struct Environment: Sendable {
    public var directClient: (any DirectClient)? = DirectBridge.available
    public var connector: any RemoteHostConnector
    public var keys: any DeviceKeyStore
    public var keyMaker: any DeviceKeyMaker
    public var prompter: any LinkPrompter
    /// The name of this phone, for the comment of the device key's authorized-keys line.
    public var deviceName: String
    /// The application's name (`config/app.json`), which names the desktop application's bundle and folder among the
    /// places `octoboardd` is looked for.
    public var appName: String
    public var appGeneration: Int
    /// Called with the device when the link changes it: a host key pinned, the device key added, or the user's no to
    /// adding it.
    public var deviceChanged: @Sendable (Device, Device) -> Void
    /// The saved device of an id as it is now: what tells whether a borrowed key is still lent.
    public var savedDevice: @Sendable (Device.ID) async -> Device? = { _ in nil }
    /// Called with the device once the key it borrowed is not used any more, except where the link itself is stopped.
    public var borrowingEnded: @Sendable (Device, BorrowingEnd) -> Void = { _, _ in }
    /// Called with the device where the user agreed to its key and another change kept the host's file locked; not
    /// after a sign-in with a borrowed key, whose end says so (`BorrowingEnd.keyNotAdded`).
    public var keyFileLocked: @Sendable (Device, KeyFileLock) -> Void = { _, _ in }
    /// The pause before a change to the authorized keys is made again while another one keeps it out.
    public var lockPause: Duration = AuthorizedKeys.lockPause
    /// The timeouts of a command run and of starting the daemon.
    public var commandTimeout: Duration = .seconds(30)
    public var startTimeout: Duration = .seconds(120)
    /// Waits a duration: the retries' waits and the timeouts run on it, so a test moves them by hand.
    public var sleep: @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }
    /// The wall-clock time, which a retry's time is stated in.
    public var now: @Sendable () -> Date = { Date() }
    /// Shared by the links of one key store, so that a link retired while it adds a key is done with it before the
    /// link that replaced it adds one.
    public var keyAdditions = DeviceKeyAdditions()
    /// Shared likewise, so that a key lent for one connection is not used by the link that replaced the one it ended on.
    public var endedLoans = EndedLoans()

    public init(
      connector: any RemoteHostConnector, keys: any DeviceKeyStore, keyMaker: any DeviceKeyMaker,
      prompter: any LinkPrompter, deviceName: String, appName: String,
      appGeneration: Int = ProtocolGeneration.current, deviceChanged: @escaping @Sendable (Device, Device) -> Void
    ) {
      self.connector = connector
      self.keys = keys
      self.keyMaker = keyMaker
      self.prompter = prompter
      self.deviceName = deviceName
      self.appName = appName
      self.appGeneration = appGeneration
      self.deviceChanged = deviceChanged
    }
  }

  /// A signed-in connection with what it found.
  struct Session {
    var host: any RemoteHost
    var shell: RemoteShell
    var octoboardd: String
    var answer: AddressAnswer
  }

  public nonisolated let deviceID: Device.ID
  private var device: Device
  private let environment: Environment
  private var current: LinkState = .disconnected
  private var stateListeners: [UUID: AsyncStream<LinkState>.Continuation] = [:]
  private var connectionListeners: [UUID: AsyncStream<any ControlConnection>.Continuation] = [:]
  private var control: (any ControlConnection)?
  private var session: Session?
  private var directSession: (any DirectSession)?
  private let overSSH: Bool
  private var loop: Task<Void, Never>?
  /// The password given for this link, held for its reconnections only, until the user disconnects.
  private var password: String?
  /// The private key text given for this link, held for its reconnections only.
  private var pastedKey: PrivateKeyText?
  /// A host key fingerprint the user confirmed, pinned once a connection succeeds with it.
  private var confirmedFingerprint: String?
  /// The key another device lends for the first sign-in, until one with it reached the daemon, it was refused, or the
  /// link was stopped. Only attempts the user asked for use it: a failed one is not tried again by itself.
  private var borrowed: BorrowedKey?
  /// The machine being signed in to, until the attempt hands its session over: a stop closes it, unless the device key
  /// is being changed over it (`keyChangeHost`), which then finishes, cleans up and closes it itself.
  private var establishing: (any RemoteHost)?
  /// The machine the device key is being added to or taken out of, while that runs.
  private var keyChangeHost: (any RemoteHost)?
  /// Wakes the loop's wait for a retry when the user asks to connect.
  private var retryNow: CheckedContinuation<Bool, Never>?

  public init(
    device: Device, borrowing: BorrowedKey? = nil, environment: Environment,
    userSelectedSSH: Bool = false, approved: (any DirectSession)? = nil
  ) {
    overSSH = device.direct == nil || (userSelectedSSH && device.hasSSH)
    directSession = approved
    self.deviceID = device.id
    self.device = device
    self.borrowed = borrowing
    self.environment = environment
  }

  // MARK: - DaemonLink

  public var state: LinkState { current }

  public nonisolated func states() -> AsyncStream<LinkState> {
    let (stream, continuation) = AsyncStream<LinkState>.makeStream()
    let id = UUID()
    Task { await self.addStateListener(id, continuation) }
    return stream
  }

  public nonisolated func controlConnections() -> AsyncStream<any ControlConnection> {
    let (stream, continuation) = AsyncStream<any ControlConnection>.makeStream()
    let id = UUID()
    Task { await self.addConnectionListener(id, continuation) }
    return stream
  }

  public nonisolated func connect() {
    Task { await self.start() }
  }

  public nonisolated func retry() {
    Task { await self.start(manualRetry: true) }
  }

  public nonisolated func disconnect() {
    Task { await self.stop() }
  }

  public func openTerminal(_ target: String, query: [URLQueryItem]) async throws -> any TerminalConnection {
    if !overSSH {
      guard case .connected = current, let directSession,
        !target.isEmpty,
        target.utf8.allSatisfy({
          (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
        }),
        !query.contains(where: { $0.name.lowercased() == "key" })
      else { throw DirectFailure.invalid }
      var path = URLComponents()
      path.path = "/ws/term/\(target)"
      path.queryItems = query.isEmpty ? nil : query
      guard let destination = path.string else { throw DirectFailure.invalid }
      return TerminalSocket(socket: try await directSocket(directSession, path: destination))
    }
    guard let session, case .connected = current else { throw LinkFailure.failed(detail: "not connected") }
    var components = URLComponents()
    components.path = "/ws/term/\(target)"
    components.queryItems = [URLQueryItem(name: "key", value: session.answer.ownerKey)] + query
    let timeout = environment.commandTimeout
    let channel = try await bounded(timeout, discard: { await $0.close() }) {
      try await session.host.open(session.shell.command(session.octoboardd, "proxy"))
    }
    do {
      let target = components.string ?? ""
      return TerminalSocket(
        socket: try await bounded(timeout, discard: { await $0.close() }) {
          try await WebSocket.connect(over: channel, target: target)
        })
    } catch {
      await channel.close()
      throw error
    }
  }

  /// OpenSSH on Unix refuses a channel to a port nothing listens on; Win32-OpenSSH confirms it all the same and closes it
  /// at once, so there a channel that ends within `windowsEarlyClose` with nothing sent counts as nothing listening.
  public func probeLoopback(_ host: LoopbackHost, port: Int) async throws {
    let channel = try await loopback(host, port: port, within: Self.probeTimeout)
    guard let session, session.shell != .posix else {
      await channel.close()
      return
    }
    let sleep = environment.sleep
    let closedEarly = await withTaskGroup(of: Bool.self) { group in
      group.addTask {
        // Ends as the channel is closed below, when the wait was over first.
        if let data = try? await channel.read() { return data.isEmpty }
        return true
      }
      group.addTask {
        await sleep(Self.windowsEarlyClose)
        return false
      }
      let first = await group.next() ?? false
      group.cancelAll()
      await channel.close()
      return first
    }
    guard closedEarly else { return }
    throw await session.host.isConnected ? LoopbackFailure.nothingListening : .disconnected
  }

  public func openLoopback(_ host: LoopbackHost, port: Int) async throws -> any LoopbackChannel {
    try await loopback(host, port: port, within: environment.commandTimeout)
  }

  private func loopback(_ host: LoopbackHost, port: Int, within limit: Duration) async throws -> any LoopbackChannel {
    if usesDirect {
      guard case .connected = current, let active = directSession else { throw LoopbackFailure.disconnected }
      do {
        let channel = try await bounded(min(limit, .seconds(12)), discard: { await $0.close() }) {
          try await DirectLoopback.open(active, host: host, port: port)
        }
        guard active === directSession, case .connected = current else {
          await channel.close()
          throw LoopbackFailure.disconnected
        }
        return channel
      } catch {
        guard active === directSession, case .connected = current else { throw LoopbackFailure.disconnected }
        if let failure = error as? DirectFailure, [.closed, .revoked, .offline, .unreachable].contains(failure) {
          throw LoopbackFailure.disconnected
        }
        throw LoopbackFailure(error)
      }
    }
    guard let session, case .connected = current, await session.host.isConnected else {
      throw LoopbackFailure.disconnected
    }
    do {
      return try await bounded(limit, discard: { await $0.close() }) {
        try await session.host.openLoopback(host, port: port)
      }
    } catch let failure as LoopbackFailure {
      throw failure
    } catch {
      // The link may already hold a connection dead that the host's own state still calls up.
      guard case .connected = current, await session.host.isConnected else { throw LoopbackFailure.disconnected }
      if case LinkFailure.unreachable = error {
        throw LoopbackFailure.failed(detail: "the host did not answer within \(limit.components.seconds) seconds")
      }
      throw LoopbackFailure(error)
    }
  }

  /// How long a loopback port is tried for before a page opens.
  private static let probeTimeout: Duration = .seconds(10)
  /// How long a channel to a Windows host is watched for the host closing it unasked, as the desktop application does.
  static let windowsEarlyClose: Duration = .milliseconds(500)

  /// Updates the device the link reaches (an edit in the list, or a change of its device key). A change of account or
  /// address disconnects, forgetting the password and the host key confirmed for the old one but not pinned yet.
  /// `previous` is the device as the caller last saved it: what the caller did not change since (the fingerprint, how
  /// it signs in) stays as the link has it, so an older copy does not undo what the link decided meanwhile. A
  /// `revision` older than one already applied is dropped. A changed sign-in method forgets the password.
  public func update(_ changed: Device, replacing previous: Device? = nil, revision: UInt64? = nil) {
    if let revision {
      guard revision > deviceRevision else { return }
      deviceRevision = revision
    }
    let moved = changed.identity != device.identity
    var updated = changed
    if !moved, let previous {
      if changed.authentication == previous.authentication, changed.deviceKey == previous.deviceKey {
        updated.authentication = device.authentication
        updated.deviceKey = device.deviceKey
      }
      if changed.fingerprint == previous.fingerprint { updated.fingerprint = device.fingerprint }
    }
    if updated.authentication != device.authentication {
      password = nil
      pastedKey = nil
      borrowed = nil
    }
    device = updated
    if moved { stop() }
  }

  /// The latest revision `update` applied.
  private var deviceRevision: UInt64 = 0

  // MARK: - Listeners

  private func addStateListener(_ id: UUID, _ continuation: AsyncStream<LinkState>.Continuation) {
    stateListeners[id] = continuation
    continuation.yield(current)
    continuation.onTermination = { _ in Task { await self.removeStateListener(id) } }
  }

  private func removeStateListener(_ id: UUID) { stateListeners[id] = nil }

  private func addConnectionListener(_ id: UUID, _ continuation: AsyncStream<any ControlConnection>.Continuation) {
    connectionListeners[id] = continuation
    if let control { continuation.yield(control) }
    continuation.onTermination = { _ in Task { await self.removeConnectionListener(id) } }
  }

  private func removeConnectionListener(_ id: UUID) { connectionListeners[id] = nil }

  private func set(_ state: LinkState) {
    current = state
    for continuation in stateListeners.values { continuation.yield(state) }
  }

  // MARK: - The loop

  private var suspended = false
  private var resumeDirect = false

  public var loopbackState: LinkState {
    if usesDirect, current == .disconnected, resumeDirect || loop != nil { return .connecting }
    return current
  }

  private var suspensionRevision: UInt64 = 0

  private var stoppedForNetwork: Bool {
    guard case .stopped(.direct(let reason)) = current else { return false }
    return reason.offersSSH || reason == .closed
  }

  public func networkChanged() async {
    guard usesDirect, !suspended, stoppedForNetwork else { return }
    start()
  }

  public func suspendDirect(_ value: Bool, revision: UInt64) async {
    guard usesDirect, revision > suspensionRevision else { return }
    suspensionRevision = revision
    guard suspended != value else { return }
    suspended = value
    if value {
      guard loop != nil || directSession != nil || stoppedForNetwork else { return }
      stop()
      resumeDirect = true
    } else if resumeDirect {
      resumeDirect = false
      start()
    }
  }

  private func start(manualRetry: Bool = false) {
    if suspended { resumeDirect = true; return }
    if retryNow != nil {
      resumeRetry(manual: !usesDirect || manualRetry)
      return
    }
    guard loop == nil else { return }
    loop = Task { await self.run(manualRetry: manualRetry) }
  }

  /// Stops at the user's word (a disconnect, or the device pointed elsewhere): the password and the host key confirmed
  /// for this link are not kept past it.
  private func stop() {
    resumeDirect = false
    password = nil
    pastedKey = nil
    borrowed = nil
    confirmedFingerprint = nil
    loop?.cancel()
    loop = nil
    resumeRetry(manual: false)
    let control = control
    let host = session?.host
    let direct = directSession
    directSession = nil
    self.control = nil
    session = nil
    let signingIn = establishing === keyChangeHost ? nil : establishing
    if signingIn != nil { establishing = nil }
    Task {
      await direct?.close()
      await control?.close()
      await host?.close()
      await signingIn?.close()
    }
    set(.disconnected)
  }

  public nonisolated var usesDirect: Bool { !overSSH }

  private func directSocket(_ active: any DirectSession, path: String) async throws -> WebSocket {
    let channel = try await bounded(.seconds(12), discard: { await $0.close() }) { try await active.open() }
    do {
      return try await bounded(.seconds(12), discard: { await $0.close() }) {
        try await WebSocket.connect(over: channel, target: path)
      }
    } catch {
      await channel.close()
      throw error
    }
  }

  private func runDirect(manualRetry: Bool) async {
    var reopen = manualRetry
    guard let grant = device.direct, let client = environment.directClient else {
      set(.stopped(.direct(.incompatible)))
      loop = nil
      return
    }
    var attempts = 0
    while !Task.isCancelled {
      set(.connecting)
      do {
        let active: any DirectSession
        if let directSession {
          active = directSession
        } else {
          active = try await client.reconnect(grant, manualRetry: reopen)
        }
        guard !Task.isCancelled else { await active.close(); return }
        directSession = active
        let socket = try await directSocket(active, path: "/ws/control")
        let generation = environment.appGeneration
        let connection = try await bounded(.seconds(12), discard: { await $0.close() }) {
          try await ControlSocket.open(socket, appGeneration: generation)
        }
        guard !Task.isCancelled else { await connection.close(); return }
        control = connection
        set(.connected(connection.daemon))
        for listener in connectionListeners.values { listener.yield(connection) }
        let carried = await connection.ended()
        if Task.isCancelled { return }
        control = nil
        if carried { attempts = 0 }
        throw await connection.directFailure() ?? DirectFailure.closed
      } catch {
        guard !Task.isCancelled else { return }
        let active = directSession
        directSession = nil
        await active?.close()
        guard !Task.isCancelled else { return }
        let reason: DirectFailure
        switch error {
        case let failure as DirectFailure: reason = failure
        case LinkFailure.generationMismatch, ControlSocket.NoHello.otherEvent: reason = .incompatible
        case LinkFailure.unreachable: reason = .unreachable
        case ControlSocket.NoHello.closed, WebSocket.HandshakeError.closedEarly: reason = .closed
        default: reason = .internalError
        }
        attempts += 1
        guard attempts < 5, reason.offersSSH || reason == .closed else {
          set(.stopped(.direct(reason)))
          loop = nil
          return
        }
        // A manual retry may be refused locally. Keep the automatic retry budget in that case.
        // Allow a full native jitter window before the final dial, even after a previous burst.
        let delay = attempts == 4 ? Duration.seconds(60) : Backoff.delay(afterFailures: attempts)
        set(.waitingToRetry(.direct(reason), retryAt: environment.now().addingTimeInterval(Self.seconds(delay))))
        reopen = await wait(delay)
        if reopen { attempts -= 1 }
      }
    }
  }

  /// Connects, and reconnects after each drop, until stopped or a failure that waiting does not mend. The user is
  /// asked things only on the first attempt and on attempts the user asked for. A drop waits the first step of the
  /// backoff before reconnecting; the count of failures starts over once a connection carried its snapshot.
  private func run(manualRetry: Bool) async {
    guard overSSH else { await runDirect(manualRetry: manualRetry); return }
    var failures = 0
    var asked = true
    while !Task.isCancelled {
      set(.connecting)
      let borrowing = borrowed != nil
      do {
        let connection = try await connectOnce(interactive: asked)
        // A disconnect while connecting: what was opened for this attempt is no one's to keep.
        guard !Task.isCancelled else {
          await connection.control.close()
          if connection.session.host !== session?.host { await connection.session.host.close() }
          return
        }
        session = connection.session
        asked = false
        set(.connected(connection.control.daemon))
        control = connection.control
        for continuation in connectionListeners.values { continuation.yield(connection.control) }
        let carried = await connection.control.ended()
        if control === connection.control { control = nil }
        if Task.isCancelled { return }
        failures = carried ? 1 : failures + 1
        set(.connecting)
        await environment.sleep(Backoff.delay(afterFailures: failures))
      } catch is SignInChanged {
        // The device changed how it signs in, or what it names, while this attempt signed in: the next attempt starts
        // over with it at once, asking as this one would have.
        continue
      } catch {
        if Task.isCancelled { return }
        let failure = (error as? LinkFailure) ?? .failed(detail: String(describing: error))
        guard !borrowing, failure.isTransient || failure.isRefusal else {
          set(.stopped(failure))
          loop = nil
          return
        }
        failures += 1
        let delay = failure.isRefusal ? Backoff.afterRefusal : Backoff.delay(afterFailures: failures)
        set(.waitingToRetry(failure, retryAt: environment.now().addingTimeInterval(Self.seconds(delay))))
        asked = await wait(delay)
      }
    }
  }

  /// `duration` in seconds.
  static func seconds(_ duration: Duration) -> TimeInterval {
    TimeInterval(duration.components.seconds) + TimeInterval(duration.components.attoseconds) / 1e18
  }

  /// Waits `delay`, or less when the user asks to connect; true when the user asked.
  private func wait(_ delay: Duration) async -> Bool {
    let sleep = environment.sleep
    let timer = Task {
      await sleep(delay)
      guard !Task.isCancelled else { return }
      self.resumeRetry(manual: false)
    }
    let manual = await withCheckedContinuation { continuation in
      retryNow = continuation
    }
    timer.cancel()
    return manual
  }

  private func resumeRetry(manual: Bool) {
    retryNow?.resume(returning: manual)
    retryNow = nil
  }

  struct Connected {
    var session: Session
    var control: ControlSocket
  }

  /// One connection: the session (reusing a live one), the control connection, and its `hello` checked. Nothing of the
  /// attempt is kept in the link's own state here: a disconnect during the attempt must find nothing of it kept.
  private func connectOnce(interactive: Bool) async throws -> Connected {
    var session: Session
    if let existing = self.session, await existing.host.isConnected {
      session = existing
      session.answer = try await readAddress(on: existing, interactive: false)
    } else {
      session = try await establish(interactive: interactive)
    }
    do {
      let socket: WebSocket
      do {
        socket = try await openControlSocket(session)
      } catch WebSocket.HandshakeError.keyRefused {
        // The owner key may have been rotated since it was read: read it once more.
        session.answer = try await readAddress(on: session, interactive: false)
        do {
          socket = try await openControlSocket(session)
        } catch WebSocket.HandshakeError.keyRefused {
          throw LinkFailure.keyRefused
        }
      }
      let control: ControlSocket
      let appGeneration = environment.appGeneration
      do {
        control = try await bounded(environment.commandTimeout, discard: { await $0.close() }) {
          try await ControlSocket.open(socket, appGeneration: appGeneration)
        }
      } catch ControlSocket.NoHello.closed {
        throw LinkFailure.endpointUnreachable(detail: "the daemon closed the connection before its hello")
      } catch ControlSocket.NoHello.otherEvent {
        // A daemon older than the hello, which counts as another generation.
        throw LinkFailure.generationMismatch(
          daemon: DaemonVersion(daemonVersion: session.answer.daemonVersion, generation: 0),
          appGeneration: environment.appGeneration)
      }
      return Connected(session: session, control: control)
    } catch {
      // A session made for this attempt goes with it; one the link still holds stays for the next.
      if session.host !== self.session?.host { await session.host.close() }
      throw error
    }
  }

  private func openControlSocket(_ session: Session) async throws -> WebSocket {
    let channel = try await bounded(environment.commandTimeout, discard: { await $0.close() }) {
      try await session.host.open(session.shell.command(session.octoboardd, "proxy"))
    }
    do {
      return try await bounded(environment.commandTimeout, discard: { await $0.close() }) {
        try await WebSocket.connect(over: channel, target: "/ws/control?key=\(session.answer.ownerKey)")
      }
    } catch {
      // The proxy run carries this connection alone: one whose handshake failed, or was cancelled, goes with it.
      await channel.close()
      guard let error = error as? WebSocket.HandshakeError else { throw error }
      switch error {
      case .keyRefused: throw error
      case .refused(let status): throw LinkFailure.failed(detail: "the daemon answered \(status)")
      case .malformed, .closedEarly: throw LinkFailure.endpointUnreachable(detail: "")
      }
    }
  }

  /// `operation`, failing as unreachable when it takes longer than `limit`: a proxy that starts but never answers
  /// must not leave the link connecting for ever. The race does not wait for the loser, so an operation that ignores
  /// cancellation cannot hold the link either; cancelling the caller ends the wait at once. What the operation gives
  /// once nobody waits for it any more is handed to `discard`, so a channel opened late is closed, not leaked.
  private func bounded<T: Sendable>(
    _ limit: Duration, discard: (@Sendable (T) async -> Void)? = nil,
    _ operation: @escaping @Sendable () async throws -> T
  ) async throws -> T {
    let race = Race<T>()
    let sleep = environment.sleep
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        guard race.start(continuation) else { return }
        race.hold(
          Task {
            let result = await Result(catching: operation)
            if !race.finish(with: result), case .success(let late) = result { await discard?(late) }
          })
        race.hold(
          Task {
            await sleep(limit)
            guard !Task.isCancelled else { return }
            let detail = "the daemon did not answer within \(limit.components.seconds) seconds"
            race.finish(with: .failure(LinkFailure.unreachable(detail: detail)))
          })
      }
    } onCancel: {
      race.finish(with: .failure(CancellationError()))
    }
  }

  // MARK: - Signing in

  /// Signs in to the machine, finds `octoboardd`, reads the address and, after a password sign-in, settles the device
  /// key: offers to add it, adds it once the user agrees, or takes back one the user said no to.
  private func establish(interactive: Bool) async throws -> Session {
    let target = device
    if environment.endedLoans.isOver(target.id) { borrowed = nil }
    let lent = borrowed
    let host: any RemoteHost
    // Nil for a sign-in with a borrowed key, which is no credential of this device's.
    let credential: Credential?
    if let lent {
      host = try await signIn(target, borrowing: lent)
      credential = nil
    } else {
      let signedIn = try await signIn(target, interactive: interactive)
      host = signedIn.0
      credential = signedIn.1
    }
    establishing = host
    defer { if establishing === host { establishing = nil } }
    do {
      try Task.checkCancellation()
      if let lent { try await requireLent(lent) }
      try checkSignInTarget(target)
      if let credential { confirmKeyTarget(credential, fingerprint: host.fingerprint) }
      let probe = try await run(RemoteShell.probe, on: host)
      let shell = RemoteShell.classify(probe.stdout)
      let (octoboardd, answer) = try await locate(on: host, shell: shell, interactive: interactive)
      if let failure = GenerationCheck.failure(
        generation: answer.generation, daemonVersion: answer.daemonVersion, appGeneration: environment.appGeneration)
      {
        throw failure
      }
      try checkSignInTarget(target)
      // Only a host key this attempt confirmed: one cleared while the attempt ran is asked about again.
      if device.fingerprint == nil, target.fingerprint == nil {
        let previous = device
        device.fingerprint = confirmedFingerprint ?? host.fingerprint
        // The device holds it from here on, so clearing it there leaves none to go by.
        confirmedFingerprint = nil
        environment.deviceChanged(previous, device)
      }
      var lock: KeyFileLock?
      if credential.map(allowsDeviceKeyOffer) ?? true {
        lock = await settleDeviceKey(on: host, shell: shell, interactive: interactive, borrowing: lent)
        try Task.checkCancellation()
      }
      if let lent {
        try await finishBorrowing(lent, lock: lock)
      } else if let lock {
        environment.keyFileLocked(device, lock)
      }
      return Session(host: host, shell: shell, octoboardd: octoboardd, answer: answer)
    } catch {
      await host.close()
      throw error
    }
  }

  private func signIn(_ target: Device, interactive: Bool) async throws -> (any RemoteHost, Credential) {
    let policy: HostKeyPolicy = (target.fingerprint ?? confirmedFingerprint).map { .pinned($0) } ?? .confirmFirst
    var refused = false
    // The key goes only to the machine it was added for, which the pinned host key tells.
    if target.authentication == .deviceKey, target.keyIsForPinnedHost,
      let key = try? environment.keys.key(for: target.id)
    {
      do {
        let credential = Credential.deviceKey(key)
        return (try await connect(credential, to: target, policy: policy, interactive: interactive), credential)
      } catch LinkFailure.authenticationFailed where interactive {
        refused = true
      }
    }
    // Asked for the secret of the way the device signed in before its key; a device that still signs in with its key
    // is the prompt's sign that the server refused that key, which it says.
    let fallback = target.authentication == .deviceKey ? target.keyTurnedOff() : target
    let asked = refused ? target : fallback
    let credential: Credential
    if fallback.authentication == .privateKeyText {
      if pastedKey == nil {
        guard interactive, let given = await environment.prompter.privateKeyText(for: asked) else {
          throw LinkFailure.privateKeyNeeded
        }
        try checkSignInTarget(target)
        pastedKey = given
      }
      let given = pastedKey ?? PrivateKeyText(key: "")
      credential = .privateKeyText(given.key, passphrase: given.passphrase)
    } else {
      if password == nil {
        guard interactive, let given = await environment.prompter.password(for: asked) else {
          throw LinkFailure.passwordNeeded
        }
        try checkSignInTarget(target)
        password = given
      }
      credential = .password(password ?? "")
    }
    do {
      return (try await connect(credential, to: target, policy: policy, interactive: interactive), credential)
    } catch let failure as LinkFailure {
      guard case .authenticationFailed = failure else { throw failure }
      try checkSignInTarget(target)
      password = nil
      pastedKey = nil
      throw failure
    }
  }

  /// Signs in with the key `lent` at the address of `target`, only to the machine whose host key is pinned for the
  /// lender and only as the lender's account; the lender's own address is not contacted and need not be reachable. The
  /// private key is read here, from the lender's slot, and kept nowhere else. A host that cannot be reached leaves the
  /// loan for the user to try again; anything else ends it.
  private func signIn(_ target: Device, borrowing lent: BorrowedKey) async throws -> any RemoteHost {
    try await requireLent(lent)
    switch lent.misfit(for: target) {
    case .account?: throw endBorrowing(lent, .lenderChanged)
    case .hostKey?:
      throw endBorrowing(lent, .otherHost(expected: lent.fingerprint, actual: target.fingerprint ?? ""))
    case nil: break
    }
    guard let key = try? environment.keys.key(for: lent.lender) else { throw endBorrowing(lent, .lenderChanged) }
    try checkSignInTarget(target)
    do {
      return try await environment.connector.connect(
        to: target, credential: .deviceKey(key), hostKey: .pinned(lent.fingerprint))
    } catch let error as ConnectError {
      try Task.checkCancellation()
      switch error {
      case .unreachable(let detail): throw LinkFailure.unreachable(detail: detail)
      case .hostKeyMismatch(let expected, let actual):
        throw endBorrowing(lent, .otherHost(expected: expected, actual: actual))
      case .hostKeyUnknown(let fingerprint):
        throw endBorrowing(lent, .otherHost(expected: lent.fingerprint, actual: fingerprint))
      case .authenticationFailed(let detail): throw endBorrowing(lent, .refused(detail: detail))
      case .passwordNotAccepted: throw endBorrowing(lent, .refused(detail: ""))
      }
    }
  }

  /// Whether the lender, as it is saved now, still lends the key.
  private func isLent(_ lent: BorrowedKey) async -> Bool {
    lent.isLent(by: await environment.savedDevice(lent.lender))
  }

  private func requireLent(_ lent: BorrowedKey) async throws {
    guard await isLent(lent) else {
      try Task.checkCancellation()
      throw endBorrowing(lent, .lenderChanged)
    }
  }

  /// Ends the loan with `failure`, which the caller throws.
  private func endBorrowing(_ lent: BorrowedKey, _ failure: BorrowedKeyFailure) -> LinkFailure {
    endBorrowing(.over)
    return .borrowedKey(failure, lender: lent.name)
  }

  private func endBorrowing(_ end: BorrowingEnd) {
    guard borrowed != nil else { return }
    borrowed = nil
    environment.endedLoans.end(device.id)
    environment.borrowingEnded(device, end)
  }

  /// Ends the loan once a sign-in with it reached the daemon and the device's own key was asked about. The connection
  /// goes on over that sign-in; the next one uses what the device has of its own. A line that may be on the host is
  /// told whatever became of the lender meanwhile.
  private func finishBorrowing(_ lent: BorrowedKey, lock: KeyFileLock?) async throws {
    if device.authentication == .deviceKey || device.deviceKey.declined {
      endBorrowing(.over)
      return
    }
    try Task.checkCancellation()
    if device.deviceKey.mark != nil { endBorrowing(.keyNotAdded(lineMayRemain: true, lock: lock)) }
    try await requireLent(lent)
    try Task.checkCancellation()
    endBorrowing(.keyNotAdded(lineMayRemain: false, lock: lock))
  }

  /// The device's account, machine or sign-in method changed while an attempt signed in to `target`.
  private struct SignInChanged: Error {}

  /// Fails an attempt that signs in to `target` once the device no longer names it, or no longer signs in as it did:
  /// a credential, or a host key the user confirmed, is never used for another account or another method.
  private func checkSignInTarget(_ target: Device) throws {
    try Task.checkCancellation()
    guard device.identity == target.identity, device.authentication == target.authentication else {
      throw SignInChanged()
    }
  }

  /// Takes the device's address as where its key is, once a sign-in there succeeded on the host key the key was added
  /// for. A device that signs in with its key has to have signed in with it, which is recorded with the host key,
  /// `fingerprint`, it was accepted on (`DeviceKeyRecord.accepted`).
  private func confirmKeyTarget(_ credential: Credential, fingerprint: String) {
    let withKey = if case .deviceKey = credential { true } else { false }
    let previous = device
    if withKey {
      device.deviceKey.accepted = DeviceKeyTarget(
        user: device.user, host: device.host, port: device.port, fingerprint: fingerprint)
    }
    if device.keyIsForPinnedHost, withKey || device.authentication != .deviceKey { device.deviceKey.target = nil }
    if device != previous { environment.deviceChanged(previous, device) }
  }

  /// Whether a sign-in with `credential` settles the device key: one without the key does.
  private func allowsDeviceKeyOffer(_ credential: Credential) -> Bool {
    switch credential {
    case .password, .privateKeyText: true
    case .deviceKey: false
    }
  }

  /// Signs in with `credential`. A host whose key is not pinned yet is stopped at the key exchange, its key confirmed
  /// by the user, and signed in to with that key pinned, so the credential goes only to the host the user confirmed.
  private func connect(
    _ credential: Credential, to target: Device, policy: HostKeyPolicy, interactive: Bool
  ) async throws -> any RemoteHost {
    try checkSignInTarget(target)
    do {
      return try await environment.connector.connect(to: target, credential: credential, hostKey: policy)
    } catch let error as ConnectError {
      switch error {
      case .unreachable(let detail): throw LinkFailure.unreachable(detail: detail)
      case .hostKeyMismatch(let expected, let actual):
        throw LinkFailure.hostKeyChanged(expected: expected, actual: actual)
      case .hostKeyUnknown(let fingerprint):
        guard case .confirmFirst = policy, interactive,
          await environment.prompter.confirmHostKey(fingerprint: fingerprint, for: target)
        else { throw LinkFailure.hostKeyNotConfirmed(fingerprint: fingerprint) }
        try checkSignInTarget(target)
        confirmedFingerprint = fingerprint
        return try await connect(credential, to: target, policy: .pinned(fingerprint), interactive: interactive)
      case .authenticationFailed(let detail):
        let method: LinkFailure.SignIn =
          switch credential {
          case .password: .password
          case .privateKeyText: .privateKeyText
          case .deviceKey: .deviceKey(fallback: target.authenticationWithoutDeviceKey)
          }
        throw LinkFailure.authenticationFailed(method: method, detail: detail)
      case .passwordNotAccepted: throw LinkFailure.passwordSignInNotOffered
      }
    }
  }

  // MARK: - octoboardd

  private func run(_ command: String, on host: any RemoteHost, timeout: Duration? = nil) async throws
    -> CommandResult
  {
    do {
      return try await host.run(command, timeout: timeout ?? environment.commandTimeout)
    } catch let failure as LinkFailure {
      throw failure
    } catch {
      throw LinkFailure.unreachable(detail: String(describing: error))
    }
  }

  /// Finds `octoboardd` and reads its address: the device's path alone when it names one, else the usual places.
  private func locate(on host: any RemoteHost, shell: RemoteShell, interactive: Bool) async throws -> (
    String, AddressAnswer
  ) {
    let candidates = device.octoboarddPath.map { [$0] } ?? shell.candidates(appName: environment.appName)
    for path in candidates {
      let outcome = AddressOutcome.read(
        try await run(shell.command(path, "address --json"), on: host), shell: shell)
      switch outcome {
      case .notFound: continue
      case .answer(let answer): return (path, answer)
      case .failure(.noDaemon):
        guard interactive, await environment.prompter.offerToStartDaemon(on: device) else {
          throw LinkFailure.noDaemon
        }
        let started = try await run(shell.command(path, "start"), on: host, timeout: environment.startTimeout)
        guard started.status == 0 else {
          let detail = [started.stderr, started.stdout].map(AddressOutcome.redacted).first { !$0.isEmpty }
          throw LinkFailure.startFailed(
            detail: detail ?? "exited with status \(started.status.map(String.init) ?? "none")")
        }
        switch AddressOutcome.read(try await run(shell.command(path, "address --json"), on: host), shell: shell) {
        case .answer(let answer): return (path, answer)
        case .failure(let failure): throw failure
        case .notFound: throw LinkFailure.octoboarddNotFound(tried: [path])
        }
      case .failure(let failure): throw failure
      }
    }
    throw LinkFailure.octoboarddNotFound(tried: candidates)
  }

  /// Reads the owner key again over a session that counts as up. A half-open connection counts as up too, so one whose
  /// host does not answer is dropped, for the next attempt to sign in again; a failure the host answered with keeps it.
  private func readAddress(on session: Session, interactive: Bool) async throws -> AddressAnswer {
    let result: CommandResult
    do {
      result = try await run(session.shell.command(session.octoboardd, "address --json"), on: session.host)
    } catch {
      drop(session.host)
      throw error
    }
    switch AddressOutcome.read(result, shell: session.shell) {
    case .answer(let answer): return answer
    case .failure(let failure): throw failure
    case .notFound: throw LinkFailure.octoboarddNotFound(tried: [session.octoboardd])
    }
  }

  /// Forgets the held session when it runs over `host`, and closes that host without waiting for it. A session another
  /// attempt put in its place meanwhile (after a disconnect and a new connect) is left alone.
  private func drop(_ host: any RemoteHost) {
    guard session?.host === host else { return }
    session = nil
    Task { await host.close() }
  }

  // MARK: - The device key

  /// Settles the device key over `host`, signed in with the user's password: where the user said no to it, a key still
  /// kept for the device (one the host stopped accepting) is taken back; otherwise, on an attempt the user can see,
  /// the user is asked first, naming the file and the line's mark, and the key is added once they agree. Either answer
  /// is remembered with the device; a question left unanswered is remembered as nothing. A disconnect or a change of
  /// the device's account or address meanwhile stops it, leaving no line on the host. A device whose key was added for
  /// a host key no longer known is not asked: adding would use that key here, or drop it unsaid, so the user turns it
  /// off first. After a sign-in with a borrowed key, the lender has to lend it still once the user agrees. Nothing
  /// here fails the connection. Returns the lock that kept the key from being added, if one did.
  private func settleDeviceKey(
    on host: any RemoteHost, shell: RemoteShell, interactive: Bool, borrowing lent: BorrowedKey?
  ) async -> KeyFileLock? {
    let target = device
    if target.deviceKey.declined {
      if let key = try? environment.keys.key(for: target.id) {
        await takeBack(key, of: target, on: host, shell: shell)
      }
      return nil
    }
    guard interactive, target.keyIsForPinnedHost else { return nil }
    let mark = keyMark(for: target, borrowing: lent != nil)
    let file: String
    if let command = AuthorizedKeys.fileCommand(shell) {
      // A host that does not say where its keys are kept is not asked about: the next connection asks again.
      guard let result = try? await run(command, on: host), case .success(let named) = AuthorizedKeys.file(from: result)
      else { return nil }
      file = named
    } else {
      file = AuthorizedKeys.posixFile
    }
    guard wanted(target), let answer = await environment.prompter.offerDeviceKey(file: file, mark: mark, for: target),
      wanted(target)
    else { return nil }
    switch answer {
    case .decline:
      let previous = device
      device = device.keyTurnedOff()
      environment.deviceChanged(previous, device)
      if let key = try? environment.keys.key(for: target.id) {
        await takeBack(key, of: target, on: host, shell: shell)
      }
    case .add:
      await environment.keyAdditions.begin(target.id)
      var stillLent = true
      if let lent { stillLent = await isLent(lent) }
      let end =
        stillLent && wanted(target)
        ? await installDeviceKey(for: target, on: host, shell: shell, mark: mark) : .notInstalled
      await environment.keyAdditions.end(target.id)
      guard wanted(target) else { return nil }
      guard case .installed = end else {
        if lent != nil { recordUnusedLine(of: target, file: file, mark: mark) }
        if case .locked(let lock) = end { return lock }
        return nil
      }
      let previous = device
      device.authentication = .deviceKey
      device.deviceKey = DeviceKeyRecord(
        file: file, mark: mark, previousAuthentication: previous.authenticationWithoutDeviceKey,
        accepted: DeviceKeyTarget(
          user: device.user, host: device.host, port: device.port, fingerprint: device.fingerprint))
      password = nil
      pastedKey = nil
      environment.deviceChanged(previous, device)
    }
    return nil
  }

  /// What the line of the key of `target` is marked with. The account a key was borrowed for already holds the lender's
  /// line, marked with this phone's name alone, so the new line's mark tells the device too: a line the app cannot take
  /// out is told to the user by its mark. A key added again keeps such a mark, which its line may still have.
  private func keyMark(for target: Device, borrowing: Bool) -> String {
    let own = " (\(target.id.rawValue.prefix(8)))"
    if let mark = target.deviceKey.mark, mark.hasSuffix(own) { return mark }
    let mark = deviceKeyComment(deviceName: environment.deviceName)
    return borrowing ? mark + own : mark
  }

  /// Records where the line of a key that was not taken into use may be, while its private key is kept for it.
  private func recordUnusedLine(of target: Device, file: String, mark: String) {
    guard let key = try? environment.keys.key(for: target.id), !key.isEmpty else { return }
    let previous = device
    device.deviceKey = DeviceKeyRecord(file: file, mark: mark)
    environment.deviceChanged(previous, device)
  }

  /// How adding a device's key ended.
  private enum KeyInstallation {
    case installed
    case notInstalled
    case locked(KeyFileLock)
  }

  /// A change to the authorized keys whose end is not known.
  private struct UnknownEnd: Error {}

  /// Adds the key of `target` to the account's authorized keys, making it where the device has none, and checks that
  /// the host accepts it; installed once it does, and the add is still `wanted`. Otherwise the line is taken out again
  /// (where the add may have written it), and a key made for this attempt is deleted once the line is known to be
  /// gone: a key whose line may still be on the host is kept for the next add or take-back.
  private func installDeviceKey(
    for target: Device, on host: any RemoteHost, shell: RemoteShell, mark: String
  ) async -> KeyInstallation {
    let kept: Data?
    // A store that cannot be read may hold a key whose line is on a host: making another would replace it, and leave
    // no key to take that line out with.
    do { kept = try environment.keys.key(for: target.id) } catch { return .notInstalled }
    let key: Data
    if let kept {
      key = kept
    } else {
      key = environment.keyMaker.makeKey()
      guard (try? environment.keys.save(key, for: target.id)) != nil else { return .notInstalled }
    }
    guard let publicKey = try? environment.keyMaker.publicKey(of: key),
      let body = publicKey.split(separator: " ").dropFirst().first.map(String.init)
    else {
      if kept == nil { try? environment.keys.delete(for: target.id) }
      return .notInstalled
    }
    keyChangeHost = host
    defer { if keyChangeHost === host { keyChangeHost = nil } }
    let timeout = environment.commandTimeout
    let lockPause = environment.lockPause
    let undo = { () async -> KeyInstallation in
      let removed = await Self.uncancelled {
        await Self.takeOut(body: body, on: host, shell: shell, timeout: timeout, lockPause: lockPause)
      }
      // Only this attempt's own key: a later attempt that reused the device's slot may have stored another meanwhile.
      if removed && kept == nil, (try? self.environment.keys.key(for: target.id)) == key {
        try? self.environment.keys.delete(for: target.id)
      }
      return .notInstalled
    }
    let change = AuthorizedKeys.Change.add(line: "\(publicKey) \(mark)", body: body)
    // Once started, an attempt runs to its end whatever happens meanwhile, so that whether to undo it is decided on what
    // it really did. One that another change kept out wrote nothing: a disconnect ends the waiting there.
    let failure: AuthorizedKeys.ChangeError?
    do {
      failure = try await AuthorizedKeys.whileLocked(pause: lockPause, wanted: { wanted(target) }) {
        let result = await Self.uncancelled {
          try? await host.run(AuthorizedKeys.command(shell, change), timeout: timeout)
        }
        guard let result, result.status != nil else { throw UnknownEnd() }
        return AuthorizedKeys.failure(of: change, result)
      }
    } catch {
      // The connection failed during the add, or the host did not say how it ended: it may have written the line.
      return await undo()
    }
    if let failure {
      // The host refused it, or another change kept it out: nothing was appended.
      if kept == nil { try? environment.keys.delete(for: target.id) }
      return failure == .locked ? .locked(KeyFileLock(folder: AuthorizedKeys.lockFolder(shell))) : .notInstalled
    }
    guard wanted(target) else { return await undo() }
    // A host may read keys from elsewhere, or refuse a file it finds too open: the key is used only once a sign-in
    // with it has been accepted, to the machine and host key of the device it was added for.
    do {
      let check = try await environment.connector.connect(
        to: target, credential: .deviceKey(key), hostKey: .pinned(target.fingerprint ?? host.fingerprint))
      await check.close()
    } catch {
      return await undo()
    }
    // The key is recorded as added only while the keychain still holds it.
    guard wanted(target), (try? environment.keys.key(for: target.id)) == key else { return await undo() }
    return .installed
  }

  /// Takes the line of `key` off `host` and, once it is known to be gone, deletes the private key of `target`.
  private func takeBack(_ key: Data, of target: Device, on host: any RemoteHost, shell: RemoteShell) async {
    guard let publicKey = try? environment.keyMaker.publicKey(of: key),
      let body = publicKey.split(separator: " ").dropFirst().first.map(String.init)
    else { return }
    keyChangeHost = host
    defer { if keyChangeHost === host { keyChangeHost = nil } }
    let removed = await Self.uncancelled { [environment] in
      await Self.takeOut(
        body: body, on: host, shell: shell, timeout: environment.commandTimeout, lockPause: environment.lockPause)
    }
    guard removed else { return }
    if (try? environment.keys.key(for: target.id)) == key { try? environment.keys.delete(for: target.id) }
    if device.identity == target.identity, device.authentication != .deviceKey, device.deviceKey.mark != nil {
      let previous = device
      device.deviceKey.file = nil
      device.deviceKey.mark = nil
      environment.deviceChanged(previous, device)
    }
  }

  /// Whether a key change for `target` is still wanted: no disconnect came, and the device still names its account and
  /// machine.
  private func wanted(_ target: Device) -> Bool {
    !Task.isCancelled && device.identity == target.identity && device.authentication == target.authentication
      && device.deviceKey == target.deviceKey
  }

  /// Runs `work` in a task of its own, which a disconnect does not cancel, and waits for it: a change to a host's
  /// authorized keys, once started, runs to its end (a cancelled SSH command is never sent), and what follows it
  /// decides on what it did.
  private static func uncancelled<T: Sendable>(_ work: @escaping @Sendable () async -> T) async -> T {
    await Task.detached { await work() }.value
  }

  /// Takes the line carrying `body` out of the account's authorized keys over `host`; true once it is known to be
  /// gone (taken out, or not there).
  private static func takeOut(
    body: String, on host: any RemoteHost, shell: RemoteShell, timeout: Duration, lockPause: Duration
  ) async -> Bool {
    let change = AuthorizedKeys.Change.remove(body: body)
    do {
      let failure = try await AuthorizedKeys.whileLocked(pause: lockPause) {
        AuthorizedKeys.failure(of: change, try await host.run(AuthorizedKeys.command(shell, change), timeout: timeout))
      }
      return failure == nil || failure == .notFound
    } catch {
      return false
    }
  }
}

/// Lets one addition or take-back of a device's key run at a time, in the order they came. Each is bounded by its
/// commands' timeouts.
public actor DeviceKeyAdditions {
  private var running: Set<Device.ID> = []
  private var waiting: [Device.ID: [CheckedContinuation<Void, Never>]] = [:]

  public init() {}

  /// Runs `work` once nothing before it runs for `device`. A take-back that did not wait for an addition could sign in
  /// before its line is there, and leave it.
  public nonisolated func run<T: Sendable>(for device: Device.ID, _ work: @Sendable () async -> T) async -> T {
    await begin(device)
    let result = await work()
    await end(device)
    return result
  }

  /// Waits until nothing else runs for `device`.
  func begin(_ device: Device.ID) async {
    if running.insert(device).inserted { return }
    await withCheckedContinuation { waiting[device, default: []].append($0) }
  }

  /// Ends the addition `begin` let run, and lets the next one run.
  func end(_ device: Device.ID) {
    guard var queue = waiting[device], !queue.isEmpty else {
      running.remove(device)
      return
    }
    let next = queue.removeFirst()
    waiting[device] = queue.isEmpty ? nil : queue
    next.resume()
  }
}

/// The first of the outcomes to arrive, delivered once; the tasks racing for it are cancelled once it is.
private final class Race<T: Sendable>: @unchecked Sendable {
  private let lock = NSLock()
  private var continuation: CheckedContinuation<T, any Error>?
  private var finished = false
  private var tasks: [Task<Void, Never>] = []

  /// Takes the continuation to resume; false (having resumed it with the cancellation) when the race was cancelled
  /// before it started.
  func start(_ continuation: CheckedContinuation<T, any Error>) -> Bool {
    let cancelled = lock.withLock { () -> Bool in
      if finished { return true }
      self.continuation = continuation
      return false
    }
    if cancelled { continuation.resume(throwing: CancellationError()) }
    return !cancelled
  }

  /// Keeps `task`, to cancel once the race is decided; cancels it at once when it already is.
  func hold(_ task: Task<Void, Never>) {
    let decided = lock.withLock { () -> Bool in
      if finished { return true }
      tasks.append(task)
      return false
    }
    if decided { task.cancel() }
  }

  /// Delivers `result` unless another came first; whether it was delivered.
  @discardableResult
  func finish(with result: Result<T, any Error>) -> Bool {
    let (taken, racing) = lock.withLock { () -> (CheckedContinuation<T, any Error>?, [Task<Void, Never>]) in
      guard !finished else { return (nil, []) }
      finished = true
      defer {
        continuation = nil
        tasks = []
      }
      return (continuation, tasks)
    }
    for task in racing { task.cancel() }
    taken?.resume(with: result)
    return taken != nil
  }
}

extension Result where Failure == any Error {
  fileprivate init(catching body: () async throws -> Success) async {
    do { self = .success(try await body()) } catch { self = .failure(error) }
  }
}
