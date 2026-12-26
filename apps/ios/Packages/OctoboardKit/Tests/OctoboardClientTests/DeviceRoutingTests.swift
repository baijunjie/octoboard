import Foundation
import OctoboardProtocol
import OctoboardTransport
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func tasksListed(id: String?, tasks: [F.Fields]) -> String {
  var fields: F.Fields = ["type": "scheduled_tasks_listed", "tasks": tasks, "time_zone": "UTC"]
  if let id { fields["id"] = id }
  return F.frame(fields)
}

private func taskFields(id: String) -> F.Fields {
  [
    "id": id, "workspace_id": "c1", "project_id": NSNull(), "launch": ["compatibility": F.Fields()] as F.Fields,
    "prompt": "Check", "schedule": ["kind": "manual"] as F.Fields, "enabled": true, "created_at": 1, "updated_at": 1,
    "next_run_at": NSNull(), "last_run_at": NSNull(), "run_sessions": [String](),
    "auto_archive": false, "catch_up_hours": 0, "script_running": false,
  ]
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct DeviceRoutingTests {
  private let snapshot = F.snapshot(workspaces: [F.workspace(id: "c1", name: "Work")])

  @Test func aDeviceKeepsItsScheduledTasksFromTheListingAndTheBroadcasts() async throws {
    let link = ScriptedLink(deviceID: "d") { [snapshot] connection in connection.deliver(snapshot) }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    await eventually { client.state == .connected }
    // The snapshot carries no task: nothing is held, and the snapshot is counted for the screen to list again.
    #expect(client.scheduledTasks.tasks == nil)
    #expect(client.store.snapshots == 1)

    link.current?.deliver(tasksListed(id: nil, tasks: [taskFields(id: "t-1")]))
    await eventually { client.scheduledTasks.tasks != nil }
    #expect(client.scheduledTasks.tasks?.map(\.id) == ["t-1"])
    link.current?.deliver(F.frame(["type": "scheduled_task_upserted", "task": taskFields(id: "t-2")]))
    await eventually { client.scheduledTasks.tasks?.count == 2 }
    link.current?.deliver(F.frame(["type": "scheduled_task_deleted", "task": "t-1"]))
    await eventually { client.scheduledTasks.tasks?.count == 1 }
    #expect(client.scheduledTasks.tasks?.map(\.id) == ["t-2"])
    client.stop()
  }

  @Test func listingAsksTheDaemonForEveryTask() async throws {
    let link = ScriptedLink(deviceID: "d") { [snapshot] connection in
      connection.deliver(snapshot)
      connection.setOnSend { request, connection in
        if request.body == .listScheduledTasks, let id = request.id {
          connection.deliver(tasksListed(id: id, tasks: [taskFields(id: "t-1")]))
        }
      }
    }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    await eventually { client.state == .connected }
    await client.scheduledTasks.refresh(client)
    #expect(client.scheduledTasks.tasks?.map(\.id) == ["t-1"])
    #expect(client.scheduledTasks.failure == nil)
    client.stop()
  }

  @Test func aFailedListingIsHeldOnlyWhileNothingWasEverListed() async throws {
    let link = ScriptedLink(deviceID: "d") { [snapshot] connection in
      connection.deliver(snapshot)
      connection.setOnSend { request, connection in
        if request.body == .listScheduledTasks, let id = request.id {
          connection.deliver(F.error(id: id, code: "store_write_failed", message: "no"))
        }
      }
    }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    await eventually { client.state == .connected }
    await client.scheduledTasks.refresh(client)
    #expect(client.scheduledTasks.failure?.code == "store_write_failed")
    #expect(client.scheduledTasks.tasks == nil)

    // A listing that works clears it, and a later failure leaves the tasks alone and says nothing more.
    link.current?.deliver(tasksListed(id: nil, tasks: [taskFields(id: "t-1")]))
    await eventually { client.scheduledTasks.tasks != nil }
    #expect(client.scheduledTasks.failure == nil)
    await client.scheduledTasks.refresh(client)
    #expect(client.scheduledTasks.failure == nil)
    #expect(client.scheduledTasks.tasks?.map(\.id) == ["t-1"])
    client.stop()
  }

  @Test func aSignInFailureOfAProviderWithoutALoginFlowNamesItsDirectoryAsTheHostShowsIt() async throws {
    var plain = F.provider(id: "plain", label: "Plain")
    var capabilities = plain["capabilities"] as? F.Fields ?? [:]
    capabilities["login_flow"] = false
    plain["capabilities"] = capabilities
    let withProvider = F.snapshot(providers: [plain])
    let devices = ConnectedDevices()
    devices.errors.recoveryOf = { _ in "accountNotSignedIn" }
    let client = devices.add(
      id: "d", name: "Mac", link: ScriptedLink(deviceID: "d") { $0.deliver(withProvider) }, heartbeat: .idle)
    await eventually { client.store.hasSnapshot }
    client.report(
      DaemonError(
        code: "account_not_signed_in", params: ["agent_id": "plain", "config_dir": "/home/dev/.plain"], message: "x"),
      title: nil)
    // The host's home directory is written as `~`, and the hint stands in for the way to Settings.
    #expect(devices.errors.currentSignInHint == .init(agent: "plain", dir: "~/.plain"))
    #expect(devices.errors.currentRemedy == nil)
    devices.errors.dismissCurrent()

    // A provider the daemon does not serve keeps the advice to log in.
    client.report(DaemonError(code: "account_not_signed_in", params: ["agent_id": "flow"], message: "x"), title: nil)
    #expect(devices.errors.currentSignInHint == nil)
    devices.remove(id: "d")
  }
}
