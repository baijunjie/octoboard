import Foundation
import Observation
import OctoboardProtocol

/// What this client has done about the daemon's own update, and the requests that move it on: a check and a download
/// are requests whose end arrives as the daemon's status; a restart asks the daemon what it would interrupt first and,
/// as a browser client of a server-form daemon does, sends `restart_daemon` and waits for the daemon that follows to
/// greet. One per device, living as long as the device: a download started here is followed to its end, and a
/// successful install this client asked for requests the restart once, whichever screen is shown. The failures of what
/// the user started are `alert`, shown by the section.
@MainActor
@Observable
public final class DaemonUpdateController {
  /// What went wrong in something the user started; an automatic check's failure is only recorded in the status.
  public struct Failure: Equatable, Sendable {
    public enum Action: Equatable, Sendable { case check, install }
    /// `gone` is an install the daemon had nothing to install for: the update it offered is no longer there.
    public enum Reason: Equatable, Sendable { case failed, gone }
    public var action: Action
    public var reason: Reason
    /// The daemon's English text of the failure.
    public var detail: String
    /// The daemon's code of the failure, where it names one (`daemon_update_unverified`).
    public var code: String?
  }

  public struct Alert: Identifiable, Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
      /// The end of a check or an install this client asked for went wrong.
      case failed(Failure)
      /// The daemon refused the request of a check or an install.
      case refused(Failure.Action, DaemonError)
      /// The daemon refused the restart.
      case restartRefused(DaemonError)
    }
    public let id = UUID()
    public var kind: Kind
  }

  /// How long a check the daemon did not start keeps the button pending, so that the press is seen to have been heard.
  public static let uncheckedHold = Duration.milliseconds(1200)
  /// How long a restart waits for the next daemon to greet before the button is released.
  public static let restartWait = Duration.seconds(60)
  /// How long a restart waits for the daemon to refuse it before it counts as under way: the daemon exits as it starts
  /// restarting, so its answer usually never comes.
  public static let refusalWait = Duration.seconds(2)

  public private(set) var checkAsked: DaemonUpdateState.CheckAsked?
  public private(set) var installing = false
  public private(set) var restarting = false
  /// The restart's confirmation, open while the daemon says it would, or may, interrupt something.
  public var prompt: RestartConfirmation?
  public var alert: Alert?

  @ObservationIgnored private weak var client: DeviceClient?
  @ObservationIgnored private var observer: UUID?
  private struct AskedCheck {
    /// When the last check ended before the one asked for started; nil for none.
    var after: Int?
    var seenChecking = false
  }
  private struct AskedInstall {
    /// The install's `started_at`, once the daemon's reply named it.
    var startedAt: Int?
  }

  /// A check this client asked for that the daemon started.
  @ObservationIgnored private var askedCheck: AskedCheck?
  /// An install this client asked for.
  @ObservationIgnored private var askedInstall: AskedInstall?
  /// Only a successful install this client started asks for a restart; an installed status alone is not consent.
  @ObservationIgnored private var restartAfterInstall = false
  @ObservationIgnored private var restartTimer: Task<Void, Never>?

  @ObservationIgnored private static var controllers: [String: DaemonUpdateController] = [:]

  /// The controller of `client`'s daemon.
  public static func of(_ client: DeviceClient) -> DaemonUpdateController {
    if let held = controllers[client.id], held.client === client { return held }
    let controller = DaemonUpdateController(client)
    controllers[client.id] = controller
    return controller
  }

  public init(_ client: DeviceClient) {
    self.client = client
    observer = client.addObserver { [weak self] event in self?.observe(event) }
  }

  /// The update as the section shows it; nil where the daemon does not update itself.
  public var state: DaemonUpdateState? {
    guard let client, let status = client.store.daemonUpdate else { return nil }
    let agentUpdating = client.store.agentCliStatuses.values.contains { $0.update?.state == .running }
    return DaemonUpdateState(
      status: status, version: client.daemon?.daemonVersion, agentUpdateRunning: agentUpdating,
      installing: installing, checkAsked: checkAsked, restarting: restarting)
  }

  // MARK: Requests

  /// Asks the daemon to check for an update. It starts none within 30 seconds of the end of its last check or
  /// download, while one runs, or once an update is installed; then the last check stands and the button says so for a
  /// moment.
  public func check() async {
    guard let client else { return }
    checkAsked = .pending
    let reply: ControlOutput.Event
    do {
      reply = try await client.request(.checkDaemonUpdate)
    } catch {
      checkAsked = nil
      refused(error, .check)
      return
    }
    guard case .daemonUpdateCheck(let answer) = reply else {
      checkAsked = nil
      return
    }
    if answer.started {
      askedCheck = AskedCheck(after: answer.lastCheckAt)
      // Its end may have arrived ahead of the reply.
      if let status = client.store.daemonUpdate { settle(status, fresh: false) }
      return
    }
    checkAsked = .unchanged
    try? await Task.sleep(for: Self.uncheckedHold)
    // A later press may have asked again meanwhile.
    if checkAsked == .unchanged { checkAsked = nil }
  }

  /// Downloads and installs the update the last check found, then requests the restart once it succeeds. Does nothing
  /// without one, while anything else is under way, once an update is installed, or where the daemon cannot replace its
  /// own file.
  public func install() async {
    guard let client, let state, state.phase == .idle, state.available != nil, state.manual == nil, !installing
    else { return }
    installing = true
    askedInstall = AskedInstall()
    let reply: ControlOutput.Event
    do {
      reply = try await client.request(.updateDaemon(.init()))
    } catch {
      installing = false
      askedInstall = nil
      if case RequestError.daemon(let error) = error, error.code == "daemon_update_nothing_to_install" {
        alert = Alert(kind: .failed(Failure(action: .install, reason: .gone, detail: "", code: nil)))
      } else {
        refused(error, .install)
      }
      return
    }
    if case .daemonUpdateStarted(let started) = reply { askedInstall?.startedAt = started.startedAt }
    // Its end may have arrived ahead of the reply.
    if let status = client.store.daemonUpdate { settle(status, fresh: false) }
  }

  /// Restarts the daemon into the installed update: asks which sessions and shell terminals the new version would not
  /// take over, and opens the confirmation (`prompt`) when the restart would, or may, interrupt something; otherwise
  /// goes ahead. Does nothing until an update is installed, while an agent's update holds the restart back, or while an
  /// earlier press is being answered.
  public func restart() async {
    guard let client, let state, state.phase == .installed, !state.restartBlocked, !restarting else { return }
    restarting = true
    let floor = state.installed?.holderFloor
    let version = state.installed?.version
    let answer: ControlOutput.Event.HandoverCheck? = await Self.within(RestartConfirmation.answerTimeout, nil) {
      if case .handoverCheck(let answer)? = try? await client.request(
        .handoverCheck(.init(holderFloor: floor, targetVersion: version)))
      {
        return answer
      }
      return nil
    }
    // Read after the answer, which can take a while.
    let confirmation = RestartConfirmation(
      answer: answer, sessions: Array(client.store.sessions.values),
      terminals: Array(client.store.shellTerminals.values))
    if confirmation.asks {
      restarting = false
      prompt = confirmation
    } else {
      await sendRestart()
    }
  }

  /// The user's confirmation of the restart `prompt` asks about.
  public func confirmRestart() async {
    prompt = nil
    guard !restarting else { return }
    restarting = true
    await sendRestart()
  }

  private func sendRestart() async {
    guard let client else { return }
    let refusal: DaemonError? = await Self.within(Self.refusalWait, nil) {
      do {
        _ = try await client.request(.restartDaemon)
        return nil
      } catch RequestError.daemon(let error) {
        return error
      } catch {
        // The connection closing under the request is the restart under way.
        return nil
      }
    }
    if let refusal {
      restarting = false
      alert = Alert(kind: .restartRefused(refusal))
      return
    }
    // Held until the daemon that follows greets, or for a minute: a restart takes up to about 45 seconds.
    restartTimer?.cancel()
    restartTimer = Task { [weak self] in
      try? await Task.sleep(for: Self.restartWait)
      if !Task.isCancelled { self?.restarting = false }
    }
  }

  // MARK: Following the status

  private func observe(_ event: ControlOutput.Event) {
    switch event {
    case .daemonUpdateStatusUpdated(let updated):
      settle(updated.status, fresh: false)
    case .snapshot:
      // The next daemon has greeted; what was asked of the last is no longer waited for.
      restarting = false
      restartTimer?.cancel()
      if let status = client?.store.daemonUpdate { settle(status, fresh: true) }
    default:
      return
    }
  }

  /// Reports the end of what this client asked for, once. `fresh` is a status a new snapshot brought: work it does not
  /// show running ended unseen, or was another daemon's, and is no longer waited for.
  func settle(_ status: ControlOutput.DaemonUpdateStatus, fresh: Bool) {
    if let asked = askedCheck {
      if let last = status.lastCheck, last.at != asked.after {
        askedCheck = nil
        checkAsked = nil
        if last.outcome == .failed {
          alert = Alert(
            kind: .failed(Failure(action: .check, reason: .failed, detail: last.detail ?? "", code: last.error)))
        }
      } else if status.phase == .installed
        || ((fresh || asked.seenChecking) && status.phase != .checking)
      {
        // An update learned of meanwhile ends the check with nothing to say, as does a check that ended unrecorded.
        askedCheck = nil
        checkAsked = nil
      } else if status.phase == .checking {
        askedCheck?.seenChecking = true
      }
    }
    if let asked = askedInstall, let startedAt = asked.startedAt {
      if let install = status.install, install.startedAt == startedAt, install.state != .running {
        askedInstall = nil
        installing = false
        restartAfterInstall = install.state == .succeeded
        if install.state == .failed {
          alert = Alert(
            kind: .failed(Failure(action: .install, reason: .failed, detail: install.detail ?? "", code: install.error))
          )
        }
      } else if fresh && status.phase != .downloading {
        askedInstall = nil
        installing = false
      }
    }
    if restartAfterInstall, status.phase == .installed {
      restartAfterInstall = false
      if state?.restartBlocked == false { Task { await restart() } }
    } else if status.phase == .idle {
      restartAfterInstall = false
    }
  }

  private func refused(_ error: any Error, _ action: Failure.Action) {
    if case RequestError.daemon(let error) = error { alert = Alert(kind: .refused(action, error)) }
  }

  /// `work`'s result, or `fallback` when it takes longer than `timeout`; the work is left to finish on its own.
  static func within<T: Sendable>(
    _ timeout: Duration, _ fallback: T, _ work: @escaping @MainActor () async -> T
  ) async -> T {
    await withCheckedContinuation { continuation in
      var done = false
      Task { @MainActor in
        let result = await work()
        if !done {
          done = true
          continuation.resume(returning: result)
        }
      }
      Task { @MainActor in
        try? await Task.sleep(for: timeout)
        if !done {
          done = true
          continuation.resume(returning: fallback)
        }
      }
    }
  }
}
