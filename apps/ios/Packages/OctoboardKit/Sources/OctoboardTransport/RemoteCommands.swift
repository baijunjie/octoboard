import Foundation

/// The commands the app runs on a device's machine over SSH, and how their results are read: the same as the desktop
/// application's (`apps/desktop/src-tauri/src/remote/`), since both drive the same `octoboardd` there.

/// The shell the SSH server runs commands in, which decides how a command is written.
public enum RemoteShell: Equatable, Sendable {
  case posix
  case cmd
  case powerShell

  /// The probe whose output tells the shells apart: `cmd` expands `%OS%` and leaves `$env:OS`, PowerShell the other
  /// way round, and a POSIX shell neither to `Windows_NT`.
  public static let probe = "echo %OS% $env:OS"

  /// The shell the probe's output names; anything unexpected is taken as POSIX.
  public static func classify(_ output: String) -> RemoteShell {
    guard output.contains("Windows_NT") else { return .posix }
    return output.contains("$env:OS") ? .cmd : .powerShell
  }

  /// The places `octoboardd` is looked for, in order, where the device names none: those of the desktop application
  /// named `appName` (`config/app.json`) among them.
  public func candidates(appName: String) -> [String] {
    switch self {
    case .posix:
      [
        "octoboardd", "~/.local/bin/octoboardd", "/usr/local/bin/octoboardd",
        "/Applications/\(appName).app/Contents/MacOS/octoboardd",
        "~/Applications/\(appName).app/Contents/MacOS/octoboardd",
      ]
    case .cmd, .powerShell:
      [#"%LOCALAPPDATA%\\#(appName)\octoboardd.exe"#, #"%ProgramFiles%\\#(appName)\octoboardd.exe"#]
    }
  }

  /// The command that runs `path` with `arguments` (written as they are), exiting 127 where `path` is not there.
  public func command(_ path: String, _ arguments: String) -> String {
    switch self {
    case .posix:
      return "\(Self.posixWord(path)) \(arguments)"
    case .cmd:
      return #"if exist "\#(path)" ("\#(path)" \#(arguments)) else (exit 127)"#
    case .powerShell:
      let word = Self.powerShellWord(path)
      return "if (Test-Path -LiteralPath \(word)) { & \(word) \(arguments); exit $LASTEXITCODE } else { exit 127 }"
    }
  }

  /// `text` as one POSIX shell word: single-quoted, a leading `~/` left for the shell as `"$HOME"/`.
  public static func posixWord(_ text: String) -> String {
    let quote = { (part: Substring) in "'" + part.replacingOccurrences(of: "'", with: #"'\''"#) + "'" }
    if text.hasPrefix("~/") { return #""$HOME"/"# + quote(text.dropFirst(2)) }
    return quote(text[...])
  }

  /// `text` as one PowerShell word: single-quoted, or double-quoted with `%NAME%` as `$env:NAME` where it names one.
  public static func powerShellWord(_ text: String) -> String {
    guard text.contains("%") else { return "'" + text.replacingOccurrences(of: "'", with: "''") + "'" }
    var escaped = ""
    for character in text {
      if character == "`" || character == "$" || character == "\"" { escaped.append("`") }
      escaped.append(character)
    }
    let expanded = escaped.replacingOccurrences(
      of: #"%([A-Za-z0-9_]+)%"#, with: "\\$env:$1", options: .regularExpression)
    return "\"" + expanded + "\""
  }
}

/// What a command run on the machine ended with.
public struct CommandResult: Equatable, Sendable {
  /// The exit status, nil when the command ended without one.
  public var status: Int?
  public var stdout: String
  public var stderr: String

  public init(status: Int?, stdout: String, stderr: String) {
    self.status = status
    self.stdout = stdout
    self.stderr = stderr
  }
}

/// The line `octoboardd address --json` prints: the owner key and the daemon's generation and version.
public struct AddressAnswer: Equatable, Sendable {
  public var ownerKey: String
  public var generation: Int
  public var daemonVersion: String

  public init(ownerKey: String, generation: Int, daemonVersion: String) {
    self.ownerKey = ownerKey
    self.generation = generation
    self.daemonVersion = daemonVersion
  }
}

/// How an `octoboardd address --json` run on one candidate path ended.
public enum AddressOutcome: Equatable, Sendable {
  case answer(AddressAnswer)
  /// Exit 127: nothing at that path; the next candidate is tried.
  case notFound
  case failure(LinkFailure)

  /// The outcome of `result`, run in `shell`.
  public static func read(_ result: CommandResult, shell: RemoteShell) -> AddressOutcome {
    let detail = redacted(result.stderr)
    switch result.status {
    case 0:
      struct Line: Decodable {
        var owner_key: String
        var generation: Int
        var daemon_version: String
      }
      let text = result.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
      guard let line = try? JSONDecoder().decode(Line.self, from: Data(text.utf8)) else {
        return .failure(.failed(detail: "the daemon's answer could not be read; it may be older than this application"))
      }
      guard !line.owner_key.isEmpty, line.owner_key.allSatisfy(\.isHexDigit) else {
        return .failure(.failed(detail: "the daemon stated an unusable owner key"))
      }
      return .answer(
        AddressAnswer(ownerKey: line.owner_key, generation: line.generation, daemonVersion: line.daemon_version))
    case 127: return .notFound
    case 3: return .failure(shell == .posix ? .noDaemon : .applicationNotRunning(detail: detail))
    case 4: return .failure(.noOwnerEndpoint(detail: detail))
    case 5: return .failure(.endpointUnreachable(detail: detail))
    case 6: return .failure(.applicationNotRunning(detail: detail))
    case .some(let status):
      return .failure(.failed(detail: detail.isEmpty ? "exited with status \(status)" : detail))
    case nil:
      return .failure(.failed(detail: "ended without an exit status"))
    }
  }

  /// `text` trimmed, with every run of 16 or more hex digits (a key, should one appear) replaced by `[key]`.
  public static func redacted(_ text: String) -> String {
    text.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "[0-9A-Fa-f]{16,}", with: "[key]", options: .regularExpression)
  }
}

/// The generation check of a daemon's `hello` or `address --json` answer against the app's.
public enum GenerationCheck {
  /// Nil when `generation` is `appGeneration`, else the failure that stops the link.
  public static func failure(generation: Int, daemonVersion: String, appGeneration: Int) -> LinkFailure? {
    generation == appGeneration
      ? nil
      : .generationMismatch(
        daemon: DaemonVersion(daemonVersion: daemonVersion, generation: generation), appGeneration: appGeneration)
  }
}

/// The comparison of SSH host key fingerprints as OpenSSH prints them: an optional `SHA256:` prefix and trailing `=`
/// padding do not count.
public enum Fingerprint {
  public static func normalized(_ text: String) -> Substring {
    var value = text.trimmingCharacters(in: .whitespaces)[...]
    if value.hasPrefix("SHA256:") { value = value.dropFirst(7) }
    while value.hasSuffix("=") { value = value.dropLast() }
    return value
  }

  public static func same(_ a: String, _ b: String) -> Bool {
    let left = normalized(a)
    return !left.isEmpty && left == normalized(b)
  }
}

/// The comment an authorized-keys line of a device key carries: `Octoboard on <device name>`, the name with its
/// whitespace collapsed, control characters dropped and at most 64 characters.
public func deviceKeyComment(deviceName: String) -> String {
  let cleaned = deviceName.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) }
  let collapsed = String(String.UnicodeScalarView(cleaned)).split(whereSeparator: \.isWhitespace).joined(
    separator: " ")
  let name = String(collapsed.prefix(64)).trimmingCharacters(in: .whitespaces)
  return name.isEmpty ? "Octoboard" : "Octoboard on \(name)"
}
