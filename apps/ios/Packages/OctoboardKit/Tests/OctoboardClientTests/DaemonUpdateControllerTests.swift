import Foundation
import OctoboardProtocol
import OctoboardTransport
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// A snapshot whose daemon updates itself and holds `update` as its status.
private func snapshot(update: F.Fields) -> String {
  F.snapshot().replacingOccurrences(
    of: #""daemon_update":null"#, with: #""daemon_update":\#(F.frame(withInstallsVersion(update)))"#)
}

/// `fields` with what every daemon of the generation sends.
private func withInstallsVersion(_ fields: F.Fields) -> F.Fields { F.merged(["installs_version": true], fields) }

private let available: F.Fields = [
  "phase": "idle", "available": ["version": "0.9.0", "channel": "stable"] as F.Fields,
  "last_check": ["outcome": "available", "at": 100] as F.Fields,
]

private func status(_ fields: F.Fields) -> String {
  F.frame(["type": "daemon_update_status_updated", "status": withInstallsVersion(fields)])
}

/// A client whose daemon answers requests as `answer` says.
@MainActor
private func connected(
  _ update: F.Fields = available, answer: @escaping @Sendable (ControlInput.Request, ScriptedConnection) -> Void
) async -> (DeviceClient, ScriptedLink) {
  let link = ScriptedLink(deviceID: "d") { connection in
    connection.deliver(snapshot(update: update))
    connection.setOnSend { request, connection in
      if request.body == .ping { connection.deliver(F.ack(id: nil)) } else { answer(request, connection) }
    }
  }
  let client = DeviceClient(id: "d", name: "Server", link: link, errors: ErrorCenter(), heartbeat: .idle)
  client.start()
  await eventually { client.state == .connected }
  return (client, link)
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct DaemonUpdateControllerTests {
  @Test func theStateIsTheDaemonsStatusAndNilWhereItDoesNotUpdateItself() async throws {
    let (client, _) = await connected { _, _ in }
    let controller = DaemonUpdateController(client)
    #expect(controller.state?.available?.version == "0.9.0")
    #expect(controller.state?.currentVersion == "0.1.0")
    #expect(controller.state?.action == .install)
    client.stop()
    let none = ScriptedLink(deviceID: "n") { $0.deliver(F.snapshot()) }
    let plain = DeviceClient(id: "n", name: "Plain", link: none, errors: ErrorCenter(), heartbeat: .idle)
    plain.start()
    await eventually { plain.state == .connected }
    #expect(DaemonUpdateController(plain).state == nil)
    plain.stop()
  }

  @Test func aCheckTheDaemonDidNotStartLeavesTheLastOneStandingForAMoment() async throws {
    let (client, _) = await connected(["phase": "idle"]) { request, connection in
      if request.body == .checkDaemonUpdate, let id = request.id {
        connection.deliver(F.frame(["type": "daemon_update_check", "id": id, "started": false, "last_check_at": 100]))
      }
    }
    let controller = DaemonUpdateController(client)
    let check = Task { await controller.check() }
    await eventually { controller.checkAsked == .unchanged }
    #expect(controller.state?.actionPending == true)
    await check.value
    #expect(controller.checkAsked == nil)
    client.stop()
  }

  @Test func aCheckTheDaemonStartedEndsWithItsStatusAndAFailureIsReported() async throws {
    let (client, link) = await connected { request, connection in
      if request.body == .checkDaemonUpdate, let id = request.id {
        connection.deliver(F.frame(["type": "daemon_update_check", "id": id, "started": true, "last_check_at": 100]))
        connection.deliver(status(["phase": "checking"]))
        connection.deliver(
          status([
            "phase": "idle",
            "last_check": [
              "outcome": "failed", "at": 200, "error": "daemon_update_check_failed", "detail": "timed out",
            ] as F.Fields,
          ]))
      }
    }
    let controller = DaemonUpdateController(client)
    await controller.check()
    await eventually { controller.alert != nil }
    #expect(controller.checkAsked == nil)
    guard case .failed(let failure)? = controller.alert?.kind else {
      Issue.record("not a failed check")
      return
    }
    #expect(failure.action == .check)
    #expect(failure.detail == "timed out")
    #expect(failure.code == "daemon_update_check_failed")
    _ = link
    client.stop()
  }

  @Test func aRefusedRequestIsAnAlertOfItsAction() async throws {
    let (client, _) = await connected { request, connection in
      if request.body == .checkDaemonUpdate, let id = request.id {
        connection.deliver(F.error(id: id, code: "daemon_update_unavailable", message: "no"))
      }
    }
    let controller = DaemonUpdateController(client)
    await controller.check()
    guard case .refused(.check, let error)? = controller.alert?.kind else {
      Issue.record("not refused: \(String(describing: controller.alert))")
      return
    }
    #expect(error.code == "daemon_update_unavailable")
    #expect(controller.checkAsked == nil)
    client.stop()
  }

  @Test func aSuccessfulInstallThisClientStartedAsksForTheRestartOnceAndGoesAheadWhenNothingIsInterrupted() async throws
  {
    let (client, link) = await connected { request, connection in
      guard let id = request.id else { return }
      switch request.body {
      case .updateDaemon:
        connection.deliver(F.frame(["type": "daemon_update_started", "id": id, "started_at": 500]))
        connection.deliver(
          status([
            "phase": "downloading", "available": ["version": "0.9.0", "channel": "stable"] as F.Fields,
            "install": ["state": "running", "started_at": 500] as F.Fields,
          ]))
        connection.deliver(
          status([
            "phase": "installed", "installed": ["version": "0.9.0", "holder_floor": "0.8.0"] as F.Fields,
            "install": ["state": "succeeded", "started_at": 500, "finished_at": 600] as F.Fields,
          ]))
      case .handoverCheck:
        connection.deliver(
          F.frame([
            "type": "handover_check", "id": id, "known": true, "sessions": [String](), "shell_terminals": [String](),
            "unreached_shell_terminals": [String](),
          ]))
      case .restartDaemon:
        connection.deliver(F.ack(id: id))
      default: break
      }
    }
    let controller = DaemonUpdateController(client)
    await controller.install()
    await eventually { link.current?.sent.contains { $0.body == .restartDaemon } == true }
    let sent = link.current?.sent.map(\.body) ?? []
    #expect(sent.filter { $0 == .updateDaemon(.init()) }.count == 1)
    #expect(sent.contains(.handoverCheck(.init(holderFloor: "0.8.0", targetVersion: "0.9.0"))))
    #expect(sent.filter { $0 == .restartDaemon }.count == 1)
    #expect(controller.prompt == nil)
    #expect(controller.restarting)
    // The next daemon greeting releases the button.
    link.current?.deliver(snapshot(update: ["phase": "idle"]))
    await eventually { !controller.restarting }
    client.stop()
  }

  @Test func aFailedInstallIsReportedWithTheDaemonsCodeAndDetail() async throws {
    let (client, _) = await connected { request, connection in
      guard let id = request.id, request.body == .updateDaemon(.init()) else { return }
      connection.deliver(F.frame(["type": "daemon_update_started", "id": id, "started_at": 7]))
      connection.deliver(
        status([
          "phase": "idle",
          "install": [
            "state": "failed", "started_at": 7, "finished_at": 8, "error": "daemon_update_unverified",
            "detail": "bad hash",
          ] as F.Fields,
        ]))
    }
    let controller = DaemonUpdateController(client)
    await controller.install()
    await eventually { controller.alert != nil }
    guard case .failed(let failure)? = controller.alert?.kind else {
      Issue.record("not failed")
      return
    }
    #expect(failure.action == .install && failure.reason == .failed)
    #expect(failure.code == "daemon_update_unverified")
    #expect(failure.detail == "bad hash")
    #expect(!controller.installing)
    client.stop()
  }

  @Test func anUpdateTheDaemonHoldsNoneOfAnyMoreIsSaidAsGone() async throws {
    let (client, _) = await connected { request, connection in
      guard let id = request.id, request.body == .updateDaemon(.init()) else { return }
      connection.deliver(F.error(id: id, code: "daemon_update_nothing_to_install", message: "none"))
    }
    let controller = DaemonUpdateController(client)
    await controller.install()
    guard case .failed(let failure)? = controller.alert?.kind else {
      Issue.record("not failed")
      return
    }
    #expect(failure.reason == .gone)
    #expect(!controller.installing)
    client.stop()
  }

  @Test func theRestartAsksFirstWhenItWouldInterruptASessionAndGoesAheadOnlyOnConfirmation() async throws {
    let installed: F.Fields = [
      "phase": "installed", "installed": ["version": "0.9.0", "holder_floor": "0.8.0"] as F.Fields,
    ]
    let (client, link) = await connected(installed) { request, connection in
      guard let id = request.id else { return }
      if request.body == .handoverCheck(.init(holderFloor: "0.8.0", targetVersion: "0.9.0")) {
        connection.deliver(
          F.frame([
            "type": "handover_check", "id": id, "known": true, "sessions": ["s1"], "shell_terminals": [String](),
            "unreached_shell_terminals": [String](),
          ]))
      } else if request.body == .restartDaemon {
        connection.deliver(F.ack(id: id))
      }
    }
    let controller = DaemonUpdateController(client)
    await controller.restart()
    let prompt = try #require(controller.prompt)
    #expect(prompt.unnamedSessions == 1)
    #expect(!controller.restarting)
    #expect(link.current?.sent.contains { $0.body == .restartDaemon } == false)
    await controller.confirmRestart()
    #expect(controller.prompt == nil)
    #expect(link.current?.sent.contains { $0.body == .restartDaemon } == true)
    client.stop()
  }

  @Test func theRestartIsRefusedByTheDaemonAsAnAlertAndReleasesTheButton() async throws {
    let installed: F.Fields = ["phase": "installed", "installed": F.Fields()]
    let (client, _) = await connected(installed) { request, connection in
      guard let id = request.id else { return }
      if case .handoverCheck = request.body {
        connection.deliver(
          F.frame([
            "type": "handover_check", "id": id, "known": false, "sessions": [String](), "shell_terminals": [String](),
            "unreached_shell_terminals": [String](),
          ]))
      } else if request.body == .restartDaemon {
        connection.deliver(F.error(id: id, code: "daemon_shutting_down", message: "stopping"))
      }
    }
    let controller = DaemonUpdateController(client)
    await controller.restart()
    // Nothing is running, so nothing is asked even though the daemon could not prove it.
    #expect(controller.prompt == nil)
    guard case .restartRefused(let error)? = controller.alert?.kind else {
      Issue.record("not refused: \(String(describing: controller.alert))")
      return
    }
    #expect(error.code == "daemon_shutting_down")
    #expect(!controller.restarting)
    client.stop()
  }

  @Test func theRestartIsNotSentWhileAnAgentUpdateHoldsItBack() async throws {
    let installed: F.Fields = ["phase": "installed", "installed": F.Fields()]
    let (client, link) = await connected(installed) { _, _ in }
    link.current?.deliver(
      F.frame([
        "type": "agent_cli_status_updated",
        "status": [
          "agent": "claude", "install_method": "npm", "checked_at": 0,
          "update": ["state": "running", "started_at": 1] as F.Fields,
        ] as F.Fields,
      ]))
    let controller = DaemonUpdateController(client)
    await eventually { controller.state?.restartBlocked == true }
    await controller.restart()
    #expect(link.current?.sent.contains { $0.body == .restartDaemon } == false)
    #expect(!controller.restarting)
    client.stop()
  }
}
