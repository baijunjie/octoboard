import Foundation
import OctoboardProtocol

/// What a restart into an installed update would interrupt, and what its confirmation says about it, as the desktop
/// window's `restartConfirmation` and `exitMessage` work it out; the daemon's `impact_of`
/// (`apps/daemon/src/coordinator/handover_check.rs`) applies the same rule for the command line.
public struct RestartConfirmation: Equatable, Sendable {
  /// What the daemon says a restart would not carry over, or nil where it gave no answer in time.
  public typealias Answer = ControlOutput.Event.HandoverCheck

  public var sessions: [ControlOutput.Session]
  /// Whether a shell terminal runs something the restart would end.
  public var terminals: Bool
  /// The daemon's answer could not be had or proved nothing, so the confirmation says what may be interrupted rather
  /// than what will be.
  public var uncertain: Bool
  /// How many sessions the daemon listed that this client does not hold, so there is no object to name.
  public var unnamedSessions: Int
  /// How many shell terminals the daemon could not reach, whether one is busy being unknown.
  public var unreachedTerminals: Int
  /// Whether the confirmation can say that everything else keeps running.
  public var keepsRest: Bool

  /// How long a restart waits for the daemon to say which sessions and shell terminals it would interrupt, before it
  /// asks as if it could not say.
  public static let answerTimeout = Duration.seconds(2)

  /// How many sessions a confirmation names before it gathers the rest under "and N more".
  public static let maxNamed = 5

  /// What a restart would interrupt, given the daemon's `answer` and the `sessions` and `terminals` this client holds.
  /// With a proven answer, every running session it lists and its busy shell terminals (one this client does not hold
  /// counts as busy) and those it could not reach; without one, every session with a running process and every busy
  /// shell terminal, as what may be interrupted.
  public init(
    answer: Answer?, sessions: [ControlOutput.Session], terminals: [ControlOutput.ShellTerminal]
  ) {
    func busy(_ terminals: [ControlOutput.ShellTerminal]) -> Bool {
      terminals.contains { $0.state == .running && $0.busy }
    }
    guard let answer, answer.known else {
      self.sessions = sessions.filter { SessionStatuses.isLive($0.status) }
      self.terminals = busy(terminals)
      uncertain = true
      unnamedSessions = 0
      unreachedTerminals = answer?.unreachedShellTerminals.count ?? 0
      keepsRest = false
      return
    }
    let listedTerminals = terminals.filter { answer.shellTerminals.contains($0.id) }
    let listed = sessions.filter { answer.sessions.contains($0.id) }
    unnamedSessions = answer.sessions.count - listed.count
    // A terminal the daemon lists that this client does not hold may be busy, so it counts as busy.
    let unheld = answer.shellTerminals.count - listedTerminals.count
    unreachedTerminals = answer.unreachedShellTerminals.count
    // A listed terminal at its prompt is ended by the restart too but does not ask on its own, so nothing could be
    // said about the rest.
    keepsRest = unreachedTerminals == 0 && listedTerminals.allSatisfy { $0.state != .running || $0.busy }
    self.sessions = listed
    self.terminals = unheld > 0 || busy(listedTerminals)
    uncertain = false
  }

  /// Whether the restart asks the user first: something would, or may, be interrupted.
  public var asks: Bool {
    !sessions.isEmpty || unnamedSessions > 0 || terminals || unreachedTerminals > 0
  }

  /// The sentence of the confirmation: a shared key and, for a count of sessions that cannot be named, that count.
  public var message: (key: String, count: Int?, unreachedInMessage: Bool) {
    if sessions.isEmpty && unnamedSessions > 0 {
      return (
        terminals ? "app.restart.interrupts.counted.both" : "app.restart.interrupts.counted", unnamedSessions, false
      )
    }
    if sessions.isEmpty {
      if !terminals && unreachedTerminals > 0 { return ("app.restart.message.unreached", nil, true) }
      return (uncertain ? "app.restart.uncertain.terminals" : "app.restart.message.terminals", nil, false)
    }
    if uncertain { return (terminals ? "app.restart.uncertain.both" : "app.restart.uncertain.sessions", nil, false) }
    return (terminals ? "app.restart.interrupts.both" : "app.restart.interrupts.sessions", nil, false)
  }

  /// The sessions to name and how many more are gathered under "and N more".
  public var named: (sessions: [ControlOutput.Session], more: Int) {
    let total = sessions.count + unnamedSessions
    let shown = total > Self.maxNamed ? Array(sessions.prefix(Self.maxNamed - 1)) : sessions
    return (shown, shown.isEmpty ? 0 : total - shown.count)
  }
}
