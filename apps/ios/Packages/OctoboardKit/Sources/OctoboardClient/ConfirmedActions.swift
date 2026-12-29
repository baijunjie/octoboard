import Observation
import OctoboardProtocol

/// The actions of a device that a confirmation started and the daemon has not answered: the confirmation closes as it
/// is answered, so this is what keeps the same action from being started again meanwhile.
@MainActor
@Observable
public final class ConfirmedActions {
  public enum Action: Hashable, Sendable {
    case restoreChanges(project: String)
    case mergePull(project: String)
    case bind(session: String)
    case unbind(session: String)
    case deleteWorkspace(String)
    case deleteSession(String)
    case deleteMemory(String)
    case deleteAllMemories(MemoryTarget)
    case deleteScheduledTask(String)
  }

  public private(set) var running: Set<Action> = []

  private static let registry = PerDevice { _ in ConfirmedActions() }

  public static func of(_ client: DeviceClient) -> ConfirmedActions { registry.of(client) }

  public init() {}

  public func isRunning(_ action: Action) -> Bool { running.contains(action) }

  /// Runs `perform` unless `action` is already running.
  public func run(_ action: Action, _ perform: () async -> Void) async {
    guard running.insert(action).inserted else { return }
    defer { running.remove(action) }
    await perform()
  }
}
