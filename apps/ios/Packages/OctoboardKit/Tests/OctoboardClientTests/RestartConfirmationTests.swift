import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func running(_ id: String, status: String = "working") throws -> ControlOutput.Session {
  try decoded(F.session(id: id, workspace: "c1", project: "p1", title: id, status: status, startedAt: 0))
}

private func terminal(_ id: String, running: Bool = true, busy: Bool) throws -> ControlOutput.ShellTerminal {
  try decoded(
    F.merged(F.shellTerminal(id: id, project: "p1"), ["state": running ? "running" : "exited", "busy": busy]))
}

private func answer(
  known: Bool = true, sessions: [String] = [], terminals: [String] = [], unreached: [String] = []
) throws -> RestartConfirmation.Answer {
  try decoded([
    "known": known, "sessions": sessions, "shell_terminals": terminals, "unreached_shell_terminals": unreached,
  ])
}

@Suite struct RestartConfirmationTests {
  @Test func aProvenAnswerThatInterruptsNothingAsksNothing() throws {
    let confirmation = RestartConfirmation(
      answer: try answer(), sessions: [try running("s1")], terminals: [try terminal("t1", busy: true)])
    #expect(!confirmation.asks)
    #expect(!confirmation.uncertain)
  }

  @Test func theSessionsTheDaemonListsAreNamedAndTheOthersCounted() throws {
    let confirmation = RestartConfirmation(
      answer: try answer(sessions: ["s1", "s9"]), sessions: [try running("s1"), try running("s2")], terminals: [])
    #expect(confirmation.asks)
    #expect(confirmation.sessions.map(\.id) == ["s1"])
    #expect(confirmation.unnamedSessions == 1)
    #expect(confirmation.message.key == "app.restart.interrupts.sessions")
    #expect(confirmation.keepsRest)
  }

  @Test func sessionsTheWindowCannotNameAreOnlyCounted() throws {
    let confirmation = RestartConfirmation(answer: try answer(sessions: ["a", "b"]), sessions: [], terminals: [])
    #expect(confirmation.message.key == "app.restart.interrupts.counted")
    #expect(confirmation.message.count == 2)
    let both = RestartConfirmation(
      answer: try answer(sessions: ["a"], terminals: ["t9"]), sessions: [], terminals: [])
    #expect(both.message.key == "app.restart.interrupts.counted.both")
  }

  @Test func aTerminalTheDaemonListsThatThisClientDoesNotHoldCountsAsBusy() throws {
    let confirmation = RestartConfirmation(answer: try answer(terminals: ["t9"]), sessions: [], terminals: [])
    #expect(confirmation.terminals)
    #expect(confirmation.asks)
    #expect(confirmation.message.key == "app.restart.message.terminals")
  }

  @Test func aListedTerminalAtItsPromptIsEndedWithoutAskingAndNothingCanBeSaidOfTheRest() throws {
    let idle = try terminal("t1", busy: false)
    let confirmation = RestartConfirmation(answer: try answer(terminals: ["t1"]), sessions: [], terminals: [idle])
    #expect(!confirmation.terminals)
    #expect(!confirmation.asks)
    #expect(!confirmation.keepsRest)
  }

  @Test func unreachedTerminalsAskAndAreSaidToMayEnd() throws {
    let confirmation = RestartConfirmation(answer: try answer(unreached: ["t5"]), sessions: [], terminals: [])
    #expect(confirmation.asks)
    #expect(confirmation.unreachedTerminals == 1)
    #expect(confirmation.message.key == "app.restart.message.unreached")
    #expect(confirmation.message.unreachedInMessage)
    #expect(!confirmation.keepsRest)
  }

  @Test func withoutAProvenAnswerWhatMayBeInterruptedIsEveryLiveSessionAndBusyTerminal() throws {
    let sessions = [try running("s1"), try running("s2", status: "interrupted"), try running("s3", status: "idle")]
    let terminals = [try terminal("t1", busy: true), try terminal("t2", busy: false)]
    for given in [nil, try answer(known: false, unreached: ["t5"])] {
      let confirmation = RestartConfirmation(answer: given, sessions: sessions, terminals: terminals)
      #expect(confirmation.uncertain)
      #expect(confirmation.sessions.map(\.id) == ["s1", "s3"])
      #expect(confirmation.terminals)
      #expect(confirmation.message.key == "app.restart.uncertain.both")
      #expect(!confirmation.keepsRest)
    }
    let none = RestartConfirmation(answer: nil, sessions: [], terminals: [])
    #expect(!none.asks)
    let sessionsOnly = RestartConfirmation(answer: nil, sessions: [try running("s1")], terminals: [])
    #expect(sessionsOnly.message.key == "app.restart.uncertain.sessions")
  }

  @Test func theConfirmationNamesFiveSessionsAtMostAndGathersTheRest() throws {
    let ids = (1...7).map { "s\($0)" }
    let confirmation = RestartConfirmation(
      answer: try answer(sessions: ids), sessions: try ids.map { try running($0) }, terminals: [])
    let named = confirmation.named
    #expect(named.sessions.count == 4)
    #expect(named.more == 3)
    let few = RestartConfirmation(answer: try answer(sessions: ["s1"]), sessions: [try running("s1")], terminals: [])
    #expect(few.named.more == 0)
  }
}
