import Foundation
import Observation
import OctoboardProtocol

/// The Terminal panel's state for one project (`docs/product/terminal-panel.md`), kept while its card is off screen:
/// the tab shown, the start under way and the terminals being closed, with the rules for starting and closing one.
@MainActor
@Observable
public final class TerminalPanelModel {
  /// The tab the person chose, or the terminal they just started; `ShellTabs.shown` falls back to the newest.
  public var shown: String?
  public private(set) var starting = false
  public private(set) var closing: Set<String> = []

  public init() {}

  /// Starts a shell of `project` in `worktree` (nil for the project's own directory) and shows it; a second start
  /// while one is under way is ignored. The reply's record is in the device's store before it is shown, so the new tab
  /// shows at once even when the daemon's broadcast of it comes later. Returns the daemon's refusal; a start the
  /// connection dropped is not retried, and the fresh snapshot shows whether the shell started.
  public func start(project: String, worktree: String?, client: DeviceClient) async -> DaemonError? {
    guard !starting else { return nil }
    starting = true
    defer { starting = false }
    do {
      let reply = try await client.request(.createShellTerminal(.init(project: project, worktree: worktree)))
      if case .shellTerminalCreated(let created) = reply { shown = created.shellTerminal.id }
    } catch .daemon(let refusal) {
      return refusal
    } catch {}
    return nil
  }

  /// Closes the terminal `id` of `terminals` through `perform`, which sends the close and says whether it went
  /// through; a close of a terminal already closing is ignored. Once closed, the tab after it is shown, or the one
  /// before it when it was the last, where it was the one shown.
  public func close(
    _ id: String, among terminals: [ControlOutput.ShellTerminal], perform: () async -> Bool
  ) async {
    guard !closing.contains(id) else { return }
    closing.insert(id)
    defer { closing.remove(id) }
    let next = ShellTabs.next(afterClosing: id, in: terminals)
    if await perform(), shown == id || shown == nil { shown = next }
  }
}
