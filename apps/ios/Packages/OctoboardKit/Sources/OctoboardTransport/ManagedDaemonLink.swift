import Foundation
import OctoboardProtocol

/// The link to one device's daemon, as the desktop application reaches a remote daemon: sign in to the machine (the
/// device key, else a password), find `octoboardd`, read the owner key with `address --json` over each new
/// connection, offer to add a device key after a password sign-in and add it once the user agrees, and run each
/// protocol connection over its own `octoboardd proxy`. What carries the commands is a `RemoteHostConnector`, so this logic runs the same over SSH and
/// over the scripted hosts of the tests.
public actor ManagedDaemonLink: DaemonLink {
  /// What the link needs besides the device.
  public struct Environment: Sendable {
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
    public var deviceChanged: @Sendable (Device) -> Void
    /// The timeouts of a command run and of starting the daemon.
    public var commandTimeout: Duration = .seconds(30)
    public var startTimeout: Duration = .seconds(120)
    /// Waits a duration: the retries' waits and the timeouts run on it, so a test moves them by hand.
    public var sleep: @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }
    /// The wall-clock time, which a retry's time is stated in.
    public var now: @Sendable () -> Date = { Date() }

    public init(
      connector: any RemoteHostConnector, keys: any DeviceKeyStore, keyMaker: any DeviceKeyMaker,
      prompter: any LinkPrompter, deviceName: String, appName: String,
      appGeneration: Int = ProtocolGeneration.current, deviceChanged: @escaping @Sendable (Device) -> Void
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
  private var loop: Task<Void, Never>?
  /// The password given for this link, held for its reconnections only, until the user disconnects.
  private var password: String?
  /// A host key fingerprint the user confirmed, pinned once a connection succeeds with it.
  private var confirmedFingerprint: String?
  /// The machine being signed in to, until the attempt hands its session over: a stop closes it, unless the device key
  /// is being changed over it (`keyChangeHost`), which then finishes, cleans up and closes it itself.
  private var establishing: (any RemoteHost)?
  /// The machine the device key is being added to or taken out of, while that runs.
  private var keyChangeHost: (any RemoteHost)?
  /// Wakes the loop's wait for a retry when the user asks to connect.
  private var retryNow: CheckedContinuation<Void, Never>?

  public init(device: Device, environment: Environment) {
    self.deviceID = device.id
    self.device = device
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

  public nonisolated func disconnect() {
    Task { await self.stop() }
  }

  public func openTerminal(_ target: String, query: [URLQueryItem]) async throws -> any TerminalConnection {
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

  /// Updates the device the link reaches (an edit in the list, or a change of its device key). A change of account or
  /// machine disconnects, forgetting the password and the host key confirmed for the old one.
  public func update(_ changed: Device) {
    let moved = changed.identity != device.identity
    device = changed
    if moved { stop() }
  }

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

  private func start() {
    if let retryNow {
      self.retryNow = nil
      retryNow.resume()
      return
    }
    guard loop == nil else { return }
    loop = Task { await self.run() }
  }

  /// Stops at the user's word (a disconnect, or the device pointed elsewhere): the password and the host key confirmed
  /// for this link are not kept past it.
  private func stop() {
    password = nil
    confirmedFingerprint = nil
    loop?.cancel()
    loop = nil
    retryNow?.resume()
    retryNow = nil
    let control = control
    let host = session?.host
    self.control = nil
    session = nil
    let signingIn = establishing === keyChangeHost ? nil : establishing
    if signingIn != nil { establishing = nil }
    Task {
      await control?.close()
      await host?.close()
      await signingIn?.close()
    }
    set(.disconnected)
  }

  /// Connects, and reconnects after each drop, until stopped or a failure that waiting does not mend. The user is
  /// asked things only on the first attempt and on attempts the user asked for. A drop waits the first step of the
  /// backoff before reconnecting; the count of failures starts over once a connection carried its snapshot.
  private func run() async {
    var failures = 0
    var asked = true
    while !Task.isCancelled {
      set(.connecting)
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
        set(.connected(DaemonVersion(daemonVersion: connection.version, generation: connection.generation)))
        control = connection.control
        for continuation in connectionListeners.values { continuation.yield(connection.control) }
        let carried = await connection.control.ended()
        if control === connection.control { control = nil }
        if Task.isCancelled { return }
        failures = carried ? 1 : failures + 1
        set(.connecting)
        await environment.sleep(Backoff.delay(afterFailures: failures))
      } catch {
        if Task.isCancelled { return }
        let failure = (error as? LinkFailure) ?? .failed(detail: String(describing: error))
        guard failure.isTransient || failure.isRefusal else {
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
    timerFired = false
    let sleep = environment.sleep
    let timer = Task {
      await sleep(delay)
      guard !Task.isCancelled else { return }
      self.resumeRetry(byTimer: true)
    }
    await withCheckedContinuation { continuation in
      retryNow = continuation
    }
    timer.cancel()
    return !timerFired
  }

  private var timerFired = false

  private func resumeRetry(byTimer: Bool) {
    if byTimer { timerFired = true }
    retryNow?.resume()
    retryNow = nil
  }

  struct Connected {
    var session: Session
    var control: ControlSocket
    var version: String
    var generation: Int
  }

  /// One connection: the session (reusing a live one), the control connection, and its `hello` checked. Nothing of the
  /// link's own state is changed here: a disconnect during the attempt must find nothing of it kept.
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
      let (control, hello): (ControlSocket, ControlOutput.Event.Hello)
      do {
        (control, hello) = try await bounded(environment.commandTimeout, discard: { await $0.0.close() }) {
          try await ControlSocket.open(socket)
        }
      } catch ControlSocket.NoHello.closed {
        throw LinkFailure.endpointUnreachable(detail: "the daemon closed the connection before its hello")
      } catch ControlSocket.NoHello.otherEvent {
        // A daemon older than the hello, which counts as another generation.
        throw LinkFailure.generationMismatch(
          daemon: DaemonVersion(daemonVersion: session.answer.daemonVersion, generation: 0),
          appGeneration: environment.appGeneration)
      }
      if let failure = GenerationCheck.failure(
        generation: hello.generation, daemonVersion: hello.daemonVersion, appGeneration: environment.appGeneration)
      {
        await control.close()
        throw failure
      }
      return Connected(session: session, control: control, version: hello.daemonVersion, generation: hello.generation)
    } catch {
      // A session made for this attempt goes with it; one the link held stays for the next.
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
    let (host, credential) = try await signIn(interactive: interactive)
    establishing = host
    defer { if establishing === host { establishing = nil } }
    do {
      try Task.checkCancellation()
      let probe = try await run(RemoteShell.probe, on: host)
      let shell = RemoteShell.classify(probe.stdout)
      let (octoboardd, answer) = try await locate(on: host, shell: shell, interactive: interactive)
      if let failure = GenerationCheck.failure(
        generation: answer.generation, daemonVersion: answer.daemonVersion, appGeneration: environment.appGeneration)
      {
        throw failure
      }
      try Task.checkCancellation()
      if device.fingerprint == nil {
        device.fingerprint = confirmedFingerprint ?? host.fingerprint
        environment.deviceChanged(device)
      }
      if case .password = credential {
        await settleDeviceKey(on: host, shell: shell, interactive: interactive)
        try Task.checkCancellation()
      }
      return Session(host: host, shell: shell, octoboardd: octoboardd, answer: answer)
    } catch {
      await host.close()
      throw error
    }
  }

  private func signIn(interactive: Bool) async throws -> (any RemoteHost, Credential) {
    let policy: HostKeyPolicy = (device.fingerprint ?? confirmedFingerprint).map { .pinned($0) } ?? .confirmFirst
    if device.authentication == .deviceKey, password == nil, let key = try? environment.keys.key(for: device.id) {
      do {
        return (try await connect(.deviceKey(key), policy: policy, interactive: interactive), .deviceKey(key))
      } catch LinkFailure.authenticationFailed(let detail) {
        // The server no longer accepts the key: sign in with the password, which offers to add it again.
        guard interactive else { throw LinkFailure.authenticationFailed(detail: detail) }
      }
    }
    if password == nil {
      guard interactive, let given = await environment.prompter.password(for: device) else {
        throw LinkFailure.passwordNeeded
      }
      password = given
    }
    let credential = Credential.password(password ?? "")
    do {
      return (try await connect(credential, policy: policy, interactive: interactive), credential)
    } catch LinkFailure.authenticationFailed(let detail) {
      password = nil
      throw LinkFailure.authenticationFailed(detail: detail)
    }
  }

  /// Signs in with `credential`. A host whose key is not pinned yet is stopped at the key exchange, its key confirmed
  /// by the user, and signed in to with that key pinned, so the credential goes only to the host the user confirmed.
  private func connect(_ credential: Credential, policy: HostKeyPolicy, interactive: Bool) async throws
    -> any RemoteHost
  {
    do {
      return try await environment.connector.connect(to: device, credential: credential, hostKey: policy)
    } catch let error as ConnectError {
      switch error {
      case .unreachable(let detail): throw LinkFailure.unreachable(detail: detail)
      case .hostKeyMismatch(let expected, let actual):
        throw LinkFailure.hostKeyChanged(expected: expected, actual: actual)
      case .hostKeyUnknown(let fingerprint):
        guard case .confirmFirst = policy, interactive,
          await environment.prompter.confirmHostKey(fingerprint: fingerprint, for: device)
        else { throw LinkFailure.hostKeyNotConfirmed(fingerprint: fingerprint) }
        confirmedFingerprint = fingerprint
        return try await connect(credential, policy: .pinned(fingerprint), interactive: interactive)
      case .authenticationFailed(let detail): throw LinkFailure.authenticationFailed(detail: detail)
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

  /// Reads the owner key again over a session that is still up.
  private func readAddress(on session: Session, interactive: Bool) async throws -> AddressAnswer {
    let outcome = AddressOutcome.read(
      try await run(session.shell.command(session.octoboardd, "address --json"), on: session.host),
      shell: session.shell)
    switch outcome {
    case .answer(let answer): return answer
    case .failure(let failure): throw failure
    case .notFound: throw LinkFailure.octoboarddNotFound(tried: [session.octoboardd])
    }
  }

  // MARK: - The device key

  /// Settles the device key over `host`, signed in with the user's password: where the user said no to it, a key still
  /// kept for the device (one the host stopped accepting) is taken back; otherwise, on an attempt the user can see,
  /// the user is asked first, naming the file and the line's mark, and the key is added once they agree. Either answer
  /// is remembered with the device; a question left unanswered is remembered as nothing. A disconnect or a change of
  /// the device's account or machine meanwhile stops it, leaving no line on the host. Nothing here fails the
  /// connection.
  private func settleDeviceKey(on host: any RemoteHost, shell: RemoteShell, interactive: Bool) async {
    let target = device
    if target.deviceKey.declined {
      if let key = try? environment.keys.key(for: target.id) {
        await takeBack(key, of: target, on: host, shell: shell)
      }
      return
    }
    guard interactive else { return }
    let mark = deviceKeyComment(deviceName: environment.deviceName)
    let file: String
    if let command = AuthorizedKeys.fileCommand(shell) {
      // A host that does not say where its keys are kept is not asked about: the next connection asks again.
      guard let result = try? await run(command, on: host), case .success(let named) = AuthorizedKeys.file(from: result)
      else { return }
      file = named
    } else {
      file = AuthorizedKeys.posixFile
    }
    guard wanted(target), let answer = await environment.prompter.offerDeviceKey(file: file, mark: mark, for: target),
      wanted(target)
    else { return }
    switch answer {
    case .decline:
      device.deviceKey = DeviceKeyRecord(declined: true)
      if device.authentication == .deviceKey { device.authentication = .password }
      if let key = try? environment.keys.key(for: target.id) {
        await takeBack(key, of: target, on: host, shell: shell)
      }
      environment.deviceChanged(device)
    case .add:
      guard await installDeviceKey(for: target, on: host, shell: shell, mark: mark) else { return }
      device.authentication = .deviceKey
      device.deviceKey = DeviceKeyRecord(declined: false, file: file, mark: mark)
      environment.deviceChanged(device)
    }
  }

  /// Adds the key of `target` to the account's authorized keys, making it where the device has none, and checks that
  /// the host accepts it; true once it does, and the add is still `wanted`. Otherwise the line is taken out again
  /// (where the add may have written it), and a key made for this attempt is deleted once the line is known to be
  /// gone: a key whose line may still be on the host is kept, so the next add reuses it and the clean-up before
  /// uninstalling signs in with it to take that line out.
  private func installDeviceKey(
    for target: Device, on host: any RemoteHost, shell: RemoteShell, mark: String
  ) async -> Bool {
    let kept = try? environment.keys.key(for: target.id)
    let key: Data
    if let kept {
      key = kept
    } else {
      key = environment.keyMaker.makeKey()
      guard (try? environment.keys.save(key, for: target.id)) != nil else { return false }
    }
    guard let publicKey = try? environment.keyMaker.publicKey(of: key),
      let body = publicKey.split(separator: " ").dropFirst().first.map(String.init)
    else {
      if kept == nil { try? environment.keys.delete(for: target.id) }
      return false
    }
    keyChangeHost = host
    defer { if keyChangeHost === host { keyChangeHost = nil } }
    let timeout = environment.commandTimeout
    let undo = { () async -> Bool in
      let removed = await Self.uncancelled {
        await Self.takeOut(body: body, on: host, shell: shell, timeout: timeout)
      }
      // Only this attempt's own key: a later attempt that reused the device's slot may have stored another meanwhile.
      if removed && kept == nil, (try? self.environment.keys.key(for: target.id)) == key {
        try? self.environment.keys.delete(for: target.id)
      }
      return false
    }
    let change = AuthorizedKeys.Change.add(line: "\(publicKey) \(mark)", body: body)
    // Once started, the add runs to its end whatever happens meanwhile, so that whether to undo it is decided on what
    // it really did.
    let added = await Self.uncancelled { [environment] () -> Bool? in
      guard let result = try? await host.run(AuthorizedKeys.command(shell, change), timeout: environment.commandTimeout)
      else { return nil }
      return AuthorizedKeys.failure(of: change, result) == nil
    }
    switch added {
    case false?:
      // The host refused it and appended nothing.
      if kept == nil { try? environment.keys.delete(for: target.id) }
      return false
    case nil:
      // The connection failed during the add, which may have written the line.
      return await undo()
    case true?:
      break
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
    // The key is recorded as added only while the keychain still holds it: the clean-up before uninstalling may have
    // removed it while the add ran, and a device signing in with a key it no longer has could not connect.
    guard wanted(target), (try? environment.keys.key(for: target.id)) == key else { return await undo() }
    return true
  }

  /// Takes the line of `key` off `host` and, once it is known to be gone, deletes the private key of `target`.
  private func takeBack(_ key: Data, of target: Device, on host: any RemoteHost, shell: RemoteShell) async {
    guard let publicKey = try? environment.keyMaker.publicKey(of: key),
      let body = publicKey.split(separator: " ").dropFirst().first.map(String.init)
    else { return }
    keyChangeHost = host
    defer { if keyChangeHost === host { keyChangeHost = nil } }
    let removed = await Self.uncancelled { [environment] in
      await Self.takeOut(body: body, on: host, shell: shell, timeout: environment.commandTimeout)
    }
    if removed { try? environment.keys.delete(for: target.id) }
  }

  /// Whether a key change for `target` is still wanted: no disconnect came, and the device still names its account and
  /// machine.
  private func wanted(_ target: Device) -> Bool {
    !Task.isCancelled && device.identity == target.identity
  }

  /// Runs `work` in a task of its own, which a disconnect does not cancel, and waits for it: a change to a host's
  /// authorized keys, once started, runs to its end (a cancelled SSH command is never sent), and what follows it
  /// decides on what it did.
  private static func uncancelled<T: Sendable>(_ work: @escaping @Sendable () async -> T) async -> T {
    await Task.detached { await work() }.value
  }

  /// Takes the line carrying `body` out of the account's authorized keys over `host`; true once it is known to be
  /// gone (taken out, or not there).
  private static func takeOut(body: String, on host: any RemoteHost, shell: RemoteShell, timeout: Duration) async
    -> Bool
  {
    let change = AuthorizedKeys.Change.remove(body: body)
    guard let result = try? await host.run(AuthorizedKeys.command(shell, change), timeout: timeout) else {
      return false
    }
    switch AuthorizedKeys.failure(of: change, result) {
    case nil, .notFound?: return true
    default: return false
    }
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
