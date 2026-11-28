import Foundation
import OctoboardProtocol

/// The Terminal panel's tabs (`docs/product/terminal-panel.md`, "Tabs" and "A terminal's actions"): a project's shell
/// terminals oldest first, what each tab is named, and which tab is shown. Ported from the desktop UI's
/// `terminal/shell/shellTerminalTitle.ts` and `ShellTerminalPanel.tsx`.
public enum ShellTabs {
  /// `project`'s terminals, oldest first.
  @MainActor public static func terminals(of project: String, in store: DeviceStore) -> [ControlOutput.ShellTerminal] {
    store.shellTerminals.values
      .filter { $0.projectId == project }
      .sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }
  }

  /// A tab's name: the user's name for a renamed terminal; otherwise a title that is a directory, absolute or under
  /// `~`, optionally after a `host:` or `user@host:` prefix, shows only its last folder name. Any other title shows
  /// as it is.
  public static func title(_ terminal: ControlOutput.ShellTerminal, windows: Bool) -> String {
    title(terminal.title, renamed: terminal.renamed, windows: windows)
  }

  public static func title(_ title: String, renamed: Bool, windows: Bool) -> String {
    guard !renamed, let path = directory(in: title, windows: windows) else { return title }
    return HostPath.basename(path, windows: windows)
  }

  /// The tab shown: `remembered` while that terminal is still there, otherwise the newest.
  public static func shown(_ terminals: [ControlOutput.ShellTerminal], remembered: String?) -> String? {
    if let remembered, terminals.contains(where: { $0.id == remembered }) { return remembered }
    return terminals.last?.id
  }

  /// The tab to show once `closing` has gone: the one after it, or the one before it when it was the last.
  public static func next(afterClosing closing: String, in terminals: [ControlOutput.ShellTerminal]) -> String? {
    guard let index = terminals.firstIndex(where: { $0.id == closing }) else { return terminals.last?.id }
    if index + 1 < terminals.count { return terminals[index + 1].id }
    return index > 0 ? terminals[index - 1].id : nil
  }

  /// Whether closing `terminal` asks first: only while its shell runs something.
  public static func closeAsks(_ terminal: ControlOutput.ShellTerminal) -> Bool {
    terminal.state == .running && terminal.busy
  }

  /// The closes an explicit close of `project`'s Terminal panel sends (`docs/product/terminal-panel.md`, "Closing the
  /// panel"): one per terminal the project holds now while Close idle terminals when closing the panel is on, none
  /// otherwise. Each asks the daemon to close the terminal only if it is idle: the daemon reads the live process state,
  /// where the store's `busy` may be stale, as the desktop's `closeIdleShellTerminals` does.
  @MainActor public static func closesWithPanel(_ project: String, in store: DeviceStore)
    -> [ControlInput.RequestBody.CloseShellTerminal]
  {
    guard store.settings?.autoCloseIdleShellTerminals == true else { return [] }
    return terminals(of: project, in: store).map { .init(shellTerminal: $0.id, onlyIfIdle: true) }
  }

  /// Where a new shell of `project` starts: the worktree holding the branch the Files panel's Git mode shows, while the
  /// panel is in its Git mode and that branch is checked out in a worktree other than the project's own; the project's
  /// own directory otherwise (nil).
  public static func startWorktree(gitMode: Bool, scope: GitScope?) -> String? {
    guard gitMode else { return nil }
    return scope?.holderID
  }

  /// A rename's name as it is saved, or nil when it is blank.
  public static func renamed(_ name: String) -> String? {
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }

  private static func isPathStart(_ text: Substring, windows: Bool) -> Bool {
    let characters = Array(text.prefix(3))
    func separator(_ character: Character) -> Bool { character == "/" || (windows && character == "\\") }
    if characters.first == "/" { return true }
    if characters.count >= 2, characters[0] == "~", separator(characters[1]) { return true }
    guard windows else { return false }
    if characters.first == "\\" { return true }
    return characters.count >= 3 && characters[0].isASCII && characters[0].isLetter && characters[1] == ":"
      && separator(characters[2])
  }

  /// The directory a shell's title names, bare or after a prefix, or nil when it names none.
  private static func directory(in title: String, windows: Bool) -> String? {
    // The bare form first: on a Windows host a drive path (`C:\x`) also reads as a prefix (`C:`) and a path.
    if isPathStart(title[...], windows: windows), !title.contains(where: \.isWhitespace) { return title }
    guard let colon = title.firstIndex(of: ":") else { return nil }
    let prefix = title[..<colon]
    guard !prefix.isEmpty, !prefix.contains(where: { $0.isWhitespace || $0 == "/" || $0 == ":" }) else { return nil }
    let rest = title[title.index(after: colon)...].drop(while: \.isWhitespace)
    guard isPathStart(rest, windows: windows), !rest.contains(where: { $0 == "\r" || $0 == "\n" }) else { return nil }
    return String(rest)
  }
}
