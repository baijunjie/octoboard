import Foundation
import OctoboardProtocol

/// The forms of script step the task form offers ("The script step" in `docs/product/scheduled-tasks.md`); `none` is a
/// task whose runs start the session at once. A saved task whose script's source is of a kind this build does not know
/// (a newer daemon's) is `unknown`: shown as none picked, and neither changed nor sent until a known kind is picked.
public enum ScriptKind: Hashable, Sendable {
  case none, inline, file, unknown
}

/// The units a script's timeout is entered in, each with the seconds it holds.
public enum TimeoutUnit: Int, CaseIterable, Hashable, Sendable {
  case seconds = 1
  case minutes = 60
  case hours = 3600

  public var seconds: Int { rawValue }

  public var labelKey: String {
    switch self {
    case .seconds: "scheduledTasks.form.script.unit.seconds"
    case .minutes: "scheduledTasks.form.script.unit.minutes"
    case .hours: "scheduledTasks.form.script.unit.hours"
    }
  }
}

/// The rules of a task's script step, ported from the desktop window's `scheduledTasks/scriptText.ts`,
/// `format/duration.ts` and the script parts of `taskFields.ts`.
public enum TaskScriptRules {
  /// The timeout a new script starts at, as the agents' tools leave it (`DEFAULT_SCRIPT_TIMEOUT_SECONDS`).
  public static let defaultTimeoutSeconds = 600
  /// The least and the most the daemon accepts as a timeout, in seconds (`SCRIPT_TIMEOUT_MIN_SECONDS` and
  /// `SCRIPT_TIMEOUT_MAX_SECONDS`).
  public static let minTimeoutSeconds = 1
  public static let maxTimeoutSeconds = 86_400

  /// The conditions, in the order the form offers them.
  public static let conditions: [ControlOutput.ScriptCondition] = [
    .always, .exitCodeZero, .exitCodeNonzero, .stdoutNotEmpty, .never,
  ]

  /// The words of `condition`, as the form's choice and the confirmation of a task change give it; nil for one this
  /// build does not know.
  public static func labelKey(_ condition: ControlOutput.ScriptCondition) -> String? {
    switch condition {
    case .always: "scheduledTasks.script.condition.always"
    case .exitCodeZero: "scheduledTasks.script.condition.exitCodeZero"
    case .exitCodeNonzero: "scheduledTasks.script.condition.exitCodeNonzero"
    case .stdoutNotEmpty: "scheduledTasks.script.condition.stdoutNotEmpty"
    case .never: "scheduledTasks.script.condition.never"
    case .unrecognized: nil
    }
  }

  /// The most a timeout may be in `unit`, as the number's bound.
  public static func maxTimeout(_ unit: TimeoutUnit) -> Int { maxTimeoutSeconds / unit.seconds }

  /// A duration in seconds as the number and unit that hold it in whole numbers, the largest unit that does.
  public static func timeoutParts(_ seconds: Int) -> (value: Int, unit: TimeoutUnit) {
    let unit: TimeoutUnit =
      seconds % TimeoutUnit.hours.seconds == 0
      ? .hours : seconds % TimeoutUnit.minutes.seconds == 0 ? .minutes : .seconds
    return (seconds / unit.seconds, unit)
  }

  /// The arguments a file script's field holds, one per line: lines of only whitespace are left out, and every other
  /// line is an argument as written, its spaces included.
  public static func args(_ text: String) -> [String] {
    // A CRLF is one `Character`, so it is a line break of its own; a CR left at a line's end goes, as the desktop's
    // does.
    text.split(omittingEmptySubsequences: false) { $0 == "\n" || $0 == "\r\n" }
      .map { $0.hasSuffix("\r") ? String($0.dropLast()) : String($0) }
      .filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
  }

  /// A stored path as the form shows it: as the host's paths are shown (the home directory as `~`), but only where
  /// `filePath` gives the stored path back from that, so a path stored with a literal `~` is shown as it is.
  public static func shownPath(_ stored: String, paths: HostPaths) -> String {
    let shown = HostPath.display(stored, paths: paths)
    return filePath(shown, paths: paths) == stored ? shown : stored
  }

  /// A file script's path as it is saved: trimmed, and a leading `~` taken to the host's home directory where it is
  /// known, since the daemon starts the file directly, with no shell to expand it.
  public static func filePath(_ shown: String, paths: HostPaths) -> String {
    let path = shown.trimmingCharacters(in: .whitespacesAndNewlines)
    guard var home = paths.home, HostPath.isHomeRelative(path, windows: paths.windows) else { return path }
    while home.hasSuffix("/") || (paths.windows && home.hasSuffix("\\")) { home.removeLast() }
    return home + path.dropFirst()
  }

  /// What names a task that has neither a name nor a prompt: its script's first line of text, else its file's name, as
  /// the daemon host writes paths. Empty for no script, or a source of a kind this build does not know.
  public static func name(_ script: ControlOutput.ScheduledTaskScript?, windows: Bool) -> String {
    switch script?.source {
    case .inline(let inline)?:
      return inline.text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
        .map { $0.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty } ?? ""
    case .file(let file)?:
      return HostPath.basename(file.path.trimmingCharacters(in: .whitespacesAndNewlines), windows: windows)
    case .unrecognized?, nil:
      return ""
    }
  }
}

/// The script step the task form describes, as a save reads it.
public enum ScriptStep: Equatable, Sendable {
  /// No script: runs start the session at once.
  case none
  /// A source of a kind this build does not know, which stands for the saved one and is never sent.
  case unknown
  /// The text or the path is blank, which saves nothing.
  case incomplete
  case script(ControlInput.ScheduledTaskScript)
}

extension ControlOutput.ScheduledTaskScript {
  /// The script as a request carries it.
  public var wire: ControlInput.ScheduledTaskScript? {
    let source: ControlInput.ScriptSource
    switch self.source {
    case .inline(let inline): source = .inline(.init(text: inline.text))
    case .file(let file): source = .file(.init(path: file.path, args: file.args))
    case .unrecognized: return nil
    }
    return ControlInput.ScheduledTaskScript(
      source: source, condition: ControlInput.ScriptCondition(rawValue: condition.rawValue),
      timeoutSeconds: timeoutSeconds)
  }
}

extension ControlOutput.ScheduledTask {
  /// Whether the task is at work, shown as Running (the desktop window's `isTaskAtWork`): a run of it is executing its
  /// script, or a session one of its runs started is starting or working. The daemon sends only the first; the second
  /// is read from the sessions the task lists, one the store does not hold counting for nothing.
  public func atWork(sessions: [String: ControlOutput.Session]) -> Bool {
    if scriptRunning { return true }
    return runSessions.contains { id in
      switch sessions[id]?.status {
      case .starting?, .working?: true
      default: false
      }
    }
  }
}
