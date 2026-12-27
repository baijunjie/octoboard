import Foundation
import OctoboardProtocol

/// A failed scheduled task run, on one device, for its notification ("The notification of a run's outcome"
/// in `docs/product/scheduled-tasks.md`).
public struct RunNotice: Equatable, Sendable {
  public var deviceID: String
  public var deviceName: String
  public var taskID: String
  public var observation: ControlOutput.PushObservation? = nil
  /// The task's name where the store holds the task.
  public var taskName: String?
  public var error: DaemonError
  /// The device's host and agents as its store holds them, so a failure is worded as the device's own screens word it:
  /// the host's own words (its operating system, its Trash, its settings app) and its agents' names for quota windows.
  public var host: ControlOutput.HostInfo?
  public var providers: [ControlOutput.ProviderInfo]

  public init(
    deviceID: String, deviceName: String, taskID: String, taskName: String?, error: DaemonError,
    observation: ControlOutput.PushObservation? = nil, host: ControlOutput.HostInfo? = nil,
    providers: [ControlOutput.ProviderInfo] = []
  ) {
    self.deviceID = deviceID
    self.deviceName = deviceName
    self.taskID = taskID
    self.taskName = taskName
    self.error = error
    self.observation = observation
    self.host = host
    self.providers = providers
  }
}

/// Only a failed run raises an iOS notice.
public enum RunNotificationRule {
  /// The notice `run` raises on a device whose store is `store`, nil for other outcomes.
  @MainActor
  public static func notice(
    _ run: ControlOutput.ScheduledTaskRun, store: DeviceStore, tasks: ScheduledTaskStore, deviceID: String,
    deviceName: String
  ) -> RunNotice? {
    guard case .failed(let failure) = run.outcome else { return nil }
    return RunNotice(
      deviceID: deviceID, deviceName: deviceName, taskID: run.taskId,
      taskName: tasks.task(run.taskId).map(store.name(of:)),
      error: DaemonError(code: failure.code, params: failure.params, message: failure.message),
      observation: run.pushObservation, host: store.host, providers: store.providers)
  }
}

/// What shows a run's notice: the system's notification center in the app, a recorder in tests.
@MainActor
public protocol RunNotificationSink: AnyObject {
  func notify(_ notice: RunNotice)
}

/// Follows every connected device's scheduled task runs as the daemon records them (`scheduled_task_run_added`) and
/// raises a notice for failed runs.
@MainActor
public final class RunWatcher {
  private let sink: any RunNotificationSink
  private var observers: [String: (client: DeviceClient, token: UUID)] = [:]

  public init(sink: any RunNotificationSink) {
    self.sink = sink
  }

  /// Follows exactly `clients`: starts on the new ones and stops on the ones gone.
  public func follow(_ clients: [DeviceClient]) {
    let instances = Set(clients.map(ObjectIdentifier.init))
    for (id, entry) in observers where !instances.contains(ObjectIdentifier(entry.client)) {
      entry.client.removeObserver(entry.token)
      observers[id] = nil
    }
    for client in clients where observers[client.id] == nil {
      let token = client.addObserver { [weak self, weak client] event in
        guard let self, let client, case .scheduledTaskRunAdded(let added) = event else { return }
        guard
          let notice = RunNotificationRule.notice(
            added.run, store: client.store, tasks: client.scheduledTasks, deviceID: client.id,
            deviceName: client.name)
        else { return }
        self.sink.notify(notice)
      }
      observers[client.id] = (client, token)
    }
  }
}
