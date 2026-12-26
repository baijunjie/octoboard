import Foundation
import Observation
import OctoboardProtocol

/// A device's scheduled tasks as its daemon holds them, with the runs of the tasks whose history was asked for. The
/// daemon sends no task in its `snapshot`, so the list is asked for after each one (`refresh`, which the device's
/// screen runs on the store's `DeviceStore.snapshots`), and kept by the broadcasts in between. The rules follow the desktop window's
/// `store/reducer.ts`.
@MainActor
@Observable
public final class ScheduledTaskStore {
  public typealias Task = ControlOutput.ScheduledTask
  public typealias Run = ControlOutput.ScheduledTaskRun

  /// The tasks, oldest first; nil until they have been listed.
  public private(set) var tasks: [Task]?
  /// The daemon's time zone (`time_zone`), which schedules are read in; nil where it names none.
  public private(set) var timeZone: String?
  /// The kept runs of each task whose history was listed, most recent first.
  public private(set) var runs: [String: [Run]] = [:]
  /// Why the tasks could not be listed, while they never were.
  public private(set) var failure: DaemonError?
  /// The most runs of a task the daemon keeps.
  static let runsKept = 50

  public init() {}

  public func task(_ id: String) -> Task? { tasks?.first { $0.id == id } }

  /// How many tasks are enabled; nil while they have not been listed.
  public var enabledCount: Int? { tasks.map { $0.filter(\.enabled).count } }

  /// Takes every event the device's daemon sends, in order.
  public func apply(_ event: ControlOutput.Event) {
    switch event {
    case .snapshot:
      tasks = nil
      timeZone = nil
      runs = [:]
      failure = nil
    case .scheduledTasksListed(let listed):
      tasks = listed.tasks
      timeZone = listed.timeZone
      failure = nil
      dropRunsOfGoneTasks()
    case .scheduledTaskSaved(let saved):
      // The reply and its broadcast both carry the task, unordered on the socket: the reply only seeds a task not held,
      // never overwrites one, which may be newer already.
      guard tasks != nil, task(saved.task.id) == nil else { return }
      tasks?.append(saved.task)
    case .scheduledTaskUpserted(let upserted):
      // Before the first listing nothing is held: the listing that follows includes the change.
      guard var held = tasks else { return }
      if let index = held.firstIndex(where: { $0.id == upserted.task.id }) {
        guard held[index] != upserted.task else { return }
        held[index] = upserted.task
      } else {
        held.append(upserted.task)
      }
      tasks = held
    case .scheduledTaskDeleted(let deleted):
      removeTasks { $0.id == deleted.task }
    case .workspaceDeleted(let deleted):
      // A deleted workspace's or project's tasks go with it, unannounced.
      removeTasks { $0.workspaceId == deleted.workspace }
    case .projectDeleted(let deleted):
      removeTasks { $0.projectId == deleted.project }
    case .scheduledTaskRunsListed(let listed):
      if let tasks, !tasks.contains(where: { $0.id == listed.task }) { return }
      runs[listed.task] = listed.runs
    case .scheduledTaskRunAdded(let added):
      // Only to a task whose runs are listed, and never twice.
      guard tasks != nil, let held = runs[added.run.taskId], !held.contains(where: { $0.id == added.run.id }) else {
        return
      }
      runs[added.run.taskId] = Array(([added.run] + held).prefix(Self.runsKept))
    default:
      break
    }
  }

  /// Asks for every task, after a snapshot or a failure; a failure is held only while nothing was ever listed.
  public func refresh(_ client: DeviceClient) async {
    do {
      _ = try await client.request(.listScheduledTasks)
    } catch RequestError.daemon(let error) {
      if tasks == nil { failure = error }
    } catch {
    }
  }

  /// The tasks whose Run now is awaiting its answer, which is not asked again meanwhile.
  public private(set) var runsAsked: Set<String> = []

  /// Runs `task` once now, unless its Run now is already awaiting its answer; throws the daemon's refusal.
  public func runNow(_ task: String, client: DeviceClient) async throws(RequestError) {
    guard runsAsked.insert(task).inserted else { return }
    defer { runsAsked.remove(task) }
    _ = try await client.request(.runScheduledTask(.init(task: task)))
  }

  /// Asks for the runs of `task`; throws the daemon's refusal.
  public func refreshRuns(_ task: String, client: DeviceClient) async throws(RequestError) {
    _ = try await client.request(.listScheduledTaskRuns(.init(task: task)))
  }

  private func removeTasks(where gone: (Task) -> Bool) {
    guard let held = tasks, held.contains(where: gone) else { return }
    tasks = held.filter { !gone($0) }
    dropRunsOfGoneTasks()
  }

  private func dropRunsOfGoneTasks() {
    guard let tasks else { return }
    let ids = Set(tasks.map(\.id))
    if runs.keys.contains(where: { !ids.contains($0) }) { runs = runs.filter { ids.contains($0.key) } }
  }
}
