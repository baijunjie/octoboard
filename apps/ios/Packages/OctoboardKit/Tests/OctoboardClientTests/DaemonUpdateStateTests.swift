import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func status(_ fields: F.Fields = [:]) throws -> ControlOutput.DaemonUpdateStatus {
  try decoded(F.merged(["phase": "idle", "installs_version": true], fields))
}

private let found: F.Fields = ["version": "0.9.0", "channel": "stable"]

private func state(
  _ fields: F.Fields = [:], version: String? = "0.8.0", agentUpdating: Bool = false, installing: Bool = false,
  checkAsked: DaemonUpdateState.CheckAsked? = nil, restarting: Bool = false
) throws -> DaemonUpdateState {
  DaemonUpdateState(
    status: try status(fields), version: version, agentUpdateRunning: agentUpdating, installing: installing,
    checkAsked: checkAsked, restarting: restarting)
}

@Suite struct DaemonUpdateStateTests {
  @Test func theSentenceIsTheFirstThatAppliesInTheOrderOfWhatTheUserNeedsToKnow() throws {
    let installed: F.Fields = ["phase": "installed", "installed": ["version": "0.9.0"] as F.Fields]
    #expect(try state(installed).line == .installed(version: "0.9.0", blocked: false))
    #expect(try state(installed, agentUpdating: true).line == .installed(version: "0.9.0", blocked: true))
    #expect(
      try state(["phase": "installed", "installed": F.Fields()]).line == .installed(version: nil, blocked: false))
    #expect(try state(["phase": "downloading", "available": found]).line == .downloading(available: "0.9.0"))
    #expect(try state(["phase": "checking"]).line == .checking)
    let manual: F.Fields = ["reason": "not_writable", "path": "/usr/bin/octoboardd", "command": "sh install"]
    #expect(
      try state(["available": found, "manual": manual]).line == .manual(available: "0.9.0", path: "/usr/bin/octoboardd")
    )
    #expect(try state(["available": found]).line == .available(available: "0.9.0", version: "0.8.0"))
    let upToDate: F.Fields = ["last_check": ["outcome": "up_to_date", "at": 5] as F.Fields]
    #expect(try state(upToDate).line == .upToDate(version: "0.8.0"))
    #expect(try state().line == .idle(version: "0.8.0"))
  }

  @Test func theSentenceNamesTheRunningVersionAndTheOneInstalled() throws {
    let installed = try state(["phase": "installed", "installed": ["version": "0.9.0"] as F.Fields])
    #expect(installed.lineKey.key == "settings.updates.version.installed")
    #expect(installed.lineKey.arguments == ["0.9.0"])
    let blocked = try state(["phase": "installed", "installed": F.Fields()], agentUpdating: true)
    #expect(blocked.lineKey.key == "settings.updates.version.installedAgentUpdateUnknown")
    #expect(try state(["available": found]).lineKey.arguments == ["0.9.0", "0.8.0"])
  }

  @Test func aCheckThatDidNotFinishMarksTheRowOnlyWhileNothingNewerIsKnown() throws {
    let failed: F.Fields = ["last_check": ["outcome": "failed", "at": 9] as F.Fields]
    let row = try state(failed)
    #expect(row.checkFailed)
    #expect(row.shownLastCheck == nil)
    #expect(row.line == .idle(version: "0.8.0"))
    #expect(try !state(F.merged(failed, ["available": found])).checkFailed)
    #expect(try !state(F.merged(failed, ["phase": "checking"])).checkFailed)
    #expect(try state(["last_check": ["outcome": "up_to_date", "at": 9] as F.Fields]).shownLastCheck?.at == 9)
    #expect(
      try state(["phase": "checking", "last_check": ["outcome": "up_to_date", "at": 9] as F.Fields]).shownLastCheck
        == nil)
  }

  @Test func theReleaseNotesAreOfTheVersionTheSentenceIsAbout() throws {
    #expect(try state().notesVersion == "0.8.0")
    #expect(try state(["available": found]).notesVersion == "0.9.0")
    #expect(try state(["phase": "installed", "installed": ["version": "0.9.1"] as F.Fields]).notesVersion == "0.9.1")
    // An installed update of no known version has no link, rather than one to the running version.
    #expect(try state(["phase": "installed", "installed": F.Fields()]).notesVersion == nil)
    #expect(try state(version: nil).notesVersion == nil)
    #expect(
      DaemonUpdateState.releaseURL("0.9.0", repository: "https://github.com/o/r")?.absoluteString
        == "https://github.com/o/r/releases/tag/desktop-v0.9.0")
  }

  @Test func theOneButtonMovesTheUpdateOn() throws {
    #expect(try state().action == .check)
    #expect(try state(["available": found]).action == .install)
    // The daemon cannot replace its file: the button stays a check and there is no download.
    let manual: F.Fields = ["reason": "not_writable", "path": "/p", "command": "c"]
    #expect(try state(["available": found, "manual": manual]).action == .check)
    #expect(try state(["phase": "installed", "installed": F.Fields()]).action == .restart)
  }

  @Test func theButtonShowsItIsWaitingWhereAPressWasTaken() throws {
    #expect(try !state().actionPending)
    #expect(try state(["phase": "checking"]).actionPending)
    #expect(try state(checkAsked: .pending).actionPending)
    #expect(try state(checkAsked: .unchanged).actionPending)
    #expect(try state(["available": found], installing: true).actionPending)
    #expect(try state(["available": found], installing: false).actionPending == false)
    let installed: F.Fields = ["phase": "installed", "installed": F.Fields()]
    #expect(try state(installed, restarting: true).actionPending)
  }

  @Test func anInstallAskedForShowsAsBegunUntilTheStatusSaysSo() throws {
    let begun = try state(["available": found], installing: true)
    #expect(begun.phase == .downloading)
    #expect(begun.progress == DaemonUpdateState.Progress(downloaded: 0, total: nil))
    // Once the status shows the download its own progress is shown.
    let running = try state(
      ["phase": "downloading", "available": found, "progress": ["downloaded": 25, "total": 100] as F.Fields],
      installing: true)
    #expect(running.progress?.fraction == 0.25)
    #expect(DaemonUpdateState.Progress(downloaded: 5).fraction == nil)
  }

  @Test func onlyTheRestartIntoAnInstalledUpdateIsHeldBackByAnAgentUpdate() throws {
    #expect(try !state(agentUpdating: true).restartBlocked)
    #expect(try !state(["phase": "installed", "installed": F.Fields()]).restartBlocked)
    #expect(try state(["phase": "installed", "installed": F.Fields()], agentUpdating: true).restartBlocked)
  }

  @Test func aPhaseThisBuildDoesNotKnowOffersNothingToActOn() throws {
    let later = try state(["phase": "verifying", "available": found, "installed": ["version": "1.0.0"] as F.Fields])
    #expect(later.phase == .idle)
    #expect(later.available == nil)
    #expect(later.installed == nil)
    #expect(later.action == .check)
    #expect(later.line == .idle(version: "0.8.0"))
    // A last check of an outcome it does not know is a time alone.
    let check = try state(["last_check": ["outcome": "paused", "at": 7] as F.Fields]).lastCheck
    #expect(check == DaemonUpdateState.LastCheck(outcome: nil, at: 7))
  }
}
