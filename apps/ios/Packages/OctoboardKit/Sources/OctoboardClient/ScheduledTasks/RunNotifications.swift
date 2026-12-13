import Foundation
import OctoboardProtocol

/// The outcome of a scheduled task's run, on one device, for its notification ("The notification of a run's outcome"
/// in `docs/product/scheduled-tasks.md`).
public struct RunNotice: Equatable, Sendable {
  public enum Outcome: Equatable, Sendable {
    /// The run failed: its session could not start, or its script timed out or could not start.
    case failed(DaemonError)
    /// Its script ended with its condition not met, so no session started.
    case conditionNotMet
    /// It started its session, titled `session` where the store holds it.
    case started(session: String?)
  }

  public var deviceID: String
  public var deviceName: String
  public var taskID: String
  /// The task's name where the store holds the task.
  public var taskName: String?
  public var outcome: Outcome
  /// The language the device's daemon holds, which the notice is worded in.
  public var language: String?
  /// The device's host and agents as its store holds them, so a failure is worded as the device's own screens word it:
  /// the host's own words (its operating system, its Trash, its settings app) and its agents' names for quota windows.
  public var host: ControlOutput.HostInfo?
  public var providers: [ControlOutput.ProviderInfo]

  public init(
    deviceID: String, deviceName: String, taskID: String, taskName: String?, outcome: Outcome, language: String?,
    host: ControlOutput.HostInfo? = nil, providers: [ControlOutput.ProviderInfo] = []
  ) {
    self.deviceID = deviceID
    self.deviceName = deviceName
    self.taskID = taskID
    self.taskName = taskName
    self.outcome = outcome
    self.language = language
    self.host = host
    self.providers = providers
  }
}

/// The rule of a run's notification, ported from the desktop window's `useScheduledRunNotifications`: a run that failed
/// notifies while the daemon's `notify_scheduled_task_failed` is on, one whose script's condition was not met while
/// `notify_scheduled_task_condition_not_met` is, and one that started its session while `notify_scheduled_task_started`
/// is. The switches are read as each run arrives, so a change applies from the next run.
public enum RunNotificationRule {
  /// The notice `run` raises on a device whose store is `store`, nil where its outcome's switch is off or the outcome
  /// is one this build does not know.
  @MainActor
  public static func notice(
    _ run: ControlOutput.ScheduledTaskRun, store: DeviceStore, tasks: ScheduledTaskStore, deviceID: String,
    deviceName: String
  ) -> RunNotice? {
    let settings = store.settings
    let outcome: RunNotice.Outcome
    switch run.outcome {
    case .failed(let failed):
      guard settings.notifiesScheduledTaskFailed else { return nil }
      outcome = .failed(DaemonError(code: failed.code, params: failed.params, message: failed.message))
    case .conditionNotMet:
      guard settings.notifiesScheduledTaskConditionNotMet else { return nil }
      outcome = .conditionNotMet
    case .started(let started):
      guard settings.notifiesScheduledTaskStarted else { return nil }
      outcome = .started(session: store.sessions[started.session].map(sessionDisplayTitle))
    case .unrecognized:
      return nil
    }
    return RunNotice(
      deviceID: deviceID, deviceName: deviceName, taskID: run.taskId,
      taskName: tasks.task(run.taskId).map(store.name(of:)), outcome: outcome,
      language: settings?.interfaceLanguage ?? nil, host: store.host, providers: store.providers)
  }
}

/// What shows a run's notice: the system's notification center in the app, a recorder in tests.
@MainActor
public protocol RunNotificationSink: AnyObject {
  func notify(_ notice: RunNotice)
}

/// Follows every connected device's scheduled task runs as the daemon records them (`scheduled_task_run_added`) and
/// raises a notice for each whose outcome's switch is on.
@MainActor
public final class RunWatcher {
  private let sink: any RunNotificationSink
  private var observers: [String: (client: DeviceClient, token: UUID)] = [:]

  public init(sink: any RunNotificationSink) {
    self.sink = sink
  }

  /// Follows exactly `clients`: starts on the new ones and stops on the ones gone.
  public func follow(_ clients: [DeviceClient]) {
    let ids = Set(clients.map(\.id))
    for (id, entry) in observers where !ids.contains(id) {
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
