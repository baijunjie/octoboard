import Foundation
import OctoboardProtocol

/// The prefilled Issue the desktop's Report issue opens for an unexpected failure, ported from its issue report
/// (`issueReportUrl` in `packages/ui/src/errors/issueReport.ts`): a title and body that say what the failures and the
/// environment are, with everything that could identify the user or their machine replaced by a placeholder
/// (`sanitize`).
public enum IssueReport {
  /// A failure as the report says it: how it is classified (an unexpected one gives its diagnostic), the daemon's code
  /// and the names of its params, and the raw text its details show (the desktop's `rawFailureText`: the `detail` of a
  /// code whose sentence leaves it out, else the text of a failure the app has no words for), which the report cleans.
  public struct Failure: Equatable, Sendable {
    public var classification: ErrorClassification
    public var code: String
    public var paramKeys: [String]
    public var rawText: String?

    public init(classification: ErrorClassification, code: String, paramKeys: [String], rawText: String?) {
      self.classification = classification
      self.code = code
      self.paramKeys = paramKeys
      self.rawText = rawText
    }
  }

  /// What the report says of where the failure happened: the app's version, the daemon's release, the platform and
  /// operating system the app runs on, the daemon host's operating system as the daemon sent it (`macos`, `linux`,
  /// `windows`, or one a newer daemon names) and the interface language's tag.
  public struct Environment: Equatable, Sendable {
    public var version: String?
    public var daemonVersion: String?
    public var platform: String?
    public var os: String?
    public var daemonHost: String?
    public var language: String?

    public init(
      version: String? = nil, daemonVersion: String? = nil, platform: String? = nil, os: String? = nil,
      daemonHost: String? = nil, language: String? = nil
    ) {
      self.version = version
      self.daemonVersion = daemonVersion
      self.platform = platform
      self.os = os
      self.daemonHost = daemonHost
      self.language = language
    }
  }

  /// What the cleaning knows to be the user's: the names of records they made, and their home directory.
  public struct Context: Equatable, Sendable {
    public var names: [String]
    public var homeDir: String?

    public init(names: [String] = [], homeDir: String? = nil) {
      self.names = names
      self.homeDir = homeDir
    }
  }

  /// GitHub rejects a request line much beyond this; the prefilled address stays well inside it.
  static let maxURLLength = 7000
  static let maxTitleSummary = 80
  static let maxParamKeys = 20
  static let minNameLength = 2
  /// A text longer than this is cut before it is cleaned, the patterns costing more than linear on a long run.
  static let maxTextLength = 16000
  static let truncated = "… (truncated)"

  /// `baseURL` with the title and body of a new Issue prefilled from `failures`, `environment` and `context`. Where the
  /// address would exceed what GitHub accepts, the diagnostics are cut to the longest head that fits, each ending in a
  /// note of the cut; the title is always whole.
  public static func url(
    _ baseURL: String, failures: [Failure], environment: Environment, context: Context, appName: String
  ) -> String {
    let title = title(failures, context: context)
    let reported = reportedFailures(failures, context: context)
    let full = urlWith(baseURL, title, body(environment, reported, limit: Int.max, appName: appName))
    if full.utf16.count <= maxURLLength { return full }
    var low = 0
    var high = reported.map { $0.diagnostic?.utf16.count ?? 0 }.max() ?? 0
    // The address grows with the limit, so the largest limit that fits is found by bisection.
    while low < high {
      let middle = (low + high + 1) / 2
      if urlWith(baseURL, title, body(environment, reported, limit: middle, appName: appName)).utf16.count
        <= maxURLLength
      {
        low = middle
      } else {
        high = middle - 1
      }
    }
    return urlWith(baseURL, title, body(environment, reported, limit: low, appName: appName))
  }

  /// The names of the records the user made in `store`, which an error text may quote: workspaces, projects (their name,
  /// folder and remote), sessions and shell terminals by title, Git branches, and accounts (their name and directory).
  @MainActor public static func recordNames(_ store: DeviceStore) -> [String] {
    var names: [String] = []
    for record in store.workspaces.values { names.append(record.name) }
    for record in store.projects.values {
      names.append(record.name)
      names.append(record.path)
      if let remote = record.remoteUrl { names.append(remote) }
    }
    for record in store.sessions.values {
      names.append(record.title)
      if let title = record.terminalTitle { names.append(title) }
    }
    for record in store.shellTerminals.values { names.append(record.title) }
    for record in store.gitStatuses.values { if let branch = record.branch { names.append(branch) } }
    for account in store.settings?.accounts ?? [] {
      names.append(account.name)
      names.append(account.configDir)
    }
    var seen = Set<String>()
    return names.filter { name in
      name.trimmingCharacters(in: .whitespacesAndNewlines).count >= minNameLength && seen.insert(name).inserted
    }
  }

  /// The English name of the daemon host's operating system (the desktop's `daemonOsName`), as the daemon sent it
  /// where this build has no name for it.
  static func hostName(_ os: String) -> String {
    switch os {
    case "macos": "macOS"
    case "linux": "Linux"
    case "windows": "Windows"
    default: os
    }
  }

  // MARK: Title and body

  struct Reported: Equatable {
    var kind: String
    var code: String
    var paramKeys: [String]
    var diagnostic: String?
  }

  /// What the title says of the first unexpected failure: its code, except for the generic codes that say nothing,
  /// which give way to the first line of its raw text; "Unexpected error" alone where that leaves nothing, an empty
  /// code included, as the desktop's `titleOf` treats an empty summary.
  static func title(_ failures: [Failure], context: Context) -> String {
    guard let main = failures.first(where: { $0.classification == .unexpected }) else { return "Unexpected error" }
    let summary = summary(of: main, context: context)
    return summary.isEmpty ? "Unexpected error" : "Unexpected error: \(summary)"
  }

  private static func summary(of failure: Failure, context: Context) -> String {
    guard DaemonWording.systemTextCodes.contains(failure.code) else { return failure.code }
    let line = failure.rawText.map { firstLine(sanitize($0, context: context)) } ?? ""
    guard !line.isEmpty else { return failure.code }
    return line.utf16.count > maxTitleSummary ? "\(head(line, maxTitleSummary - 1))…" : line
  }

  static func reportedFailures(_ failures: [Failure], context: Context) -> [Reported] {
    var seen: [Reported] = []
    for failure in failures {
      // An actionable failure's message is worded for the user and its params are theirs: only what kind it is.
      let diagnostic: String? =
        failure.classification == .unexpected
        ? failure.rawText.map { sanitize($0, context: context).trimmingCharacters(in: .whitespacesAndNewlines) }
        : nil
      let entry = Reported(
        kind: failure.classification.recovery.map { "actionable (\($0))" } ?? "unexpected", code: failure.code,
        paramKeys: Array(failure.paramKeys.sorted().prefix(maxParamKeys)),
        diagnostic: diagnostic?.isEmpty == false ? diagnostic : nil)
      if !seen.contains(entry) { seen.append(entry) }
    }
    return seen
  }

  static func body(_ environment: Environment, _ failures: [Reported], limit: Int, appName: String) -> String {
    let given = { (value: String?) in value?.isEmpty == false ? value : nil }
    let environmentLines = [
      given(environment.version).map { "- \(appName): \($0)" },
      given(environment.daemonVersion).map { "- Daemon: \($0)" },
      given(environment.platform).map { "- Platform: \($0)" },
      given(environment.os).map { "- OS: \($0)" },
      given(environment.daemonHost).map { "- Daemon host: \(hostName($0))" },
      given(environment.language).map { "- Language: \($0)" },
    ].compactMap { $0 }
    let errors = failures.map { failure in
      var lines = ["- Kind: \(failure.kind)"]
      if !failure.code.isEmpty { lines.append("- Code: `\(failure.code)`") }
      if !failure.paramKeys.isEmpty {
        lines.append("- Parameters: " + failure.paramKeys.map { "`\($0)`" }.joined(separator: ", "))
      }
      if let diagnostic = failure.diagnostic {
        let shown =
          diagnostic.utf16.count > limit
          ? trimmingTrailingWhitespace(head(diagnostic, limit)) + "\n\(truncated)"
          : diagnostic
        lines.append("")
        lines.append(fenced(shown))
      }
      return lines.joined(separator: "\n")
    }
    return [
      "### What happened",
      "<!-- Describe what you were doing when this happened, and what you expected instead. -->",
      "The details below were filled in automatically, with personal information removed. Please check them before "
        + "submitting.",
      "### Environment",
      environmentLines.isEmpty ? "Unknown" : environmentLines.joined(separator: "\n"),
      "### Error",
      errors.isEmpty ? "No error details were captured." : errors.joined(separator: "\n\n"),
    ].joined(separator: "\n\n")
  }

  /// `text` as a code block whose fence is longer than any run of backticks in it.
  static func fenced(_ text: String) -> String {
    var longest = 0
    var run = 0
    for character in text {
      run = character == "`" ? run + 1 : 0
      longest = max(longest, run)
    }
    let fence = String(repeating: "`", count: max(3, longest + 1))
    return "\(fence)\n\(text)\n\(fence)"
  }

  /// `baseURL` with `title` and `body` as its query, encoded as a form is (the desktop's `URLSearchParams`).
  static func urlWith(_ baseURL: String, _ title: String, _ body: String) -> String {
    let query = "title=\(formEncoded(title))&body=\(formEncoded(body))"
    return baseURL + (baseURL.contains("?") ? "&" : "?") + query
  }

  /// `text` encoded as `application/x-www-form-urlencoded`: letters, digits and `*-._` as they are, a space as `+`,
  /// every other byte of its UTF-8 as `%XX`.
  static func formEncoded(_ text: String) -> String {
    var result = ""
    for byte in text.utf8 {
      switch byte {
      case UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "A")...UInt8(ascii: "Z"),
        UInt8(ascii: "0")...UInt8(ascii: "9"), UInt8(ascii: "*"), UInt8(ascii: "-"), UInt8(ascii: "."),
        UInt8(ascii: "_"):
        result.unicodeScalars.append(Unicode.Scalar(byte))
      case UInt8(ascii: " "):
        result.append("+")
      default:
        result += String(format: "%%%02X", byte)
      }
    }
    return result
  }

  private static func trimmingTrailingWhitespace(_ text: String) -> String {
    var text = Substring(text)
    while let last = text.last, last.isWhitespace { text = text.dropLast() }
    return String(text)
  }

  private static func firstLine(_ text: String) -> String {
    String(text.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).first ?? "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// The first `limit` UTF-16 units of `text`, never half of a surrogate pair (the desktop's `head`).
  static func head(_ text: String, _ limit: Int) -> String {
    let units = Array(text.utf16.prefix(limit))
    let cut = units.last.map { UTF16.isLeadSurrogate($0) } == true ? Array(units.dropLast()) : units
    return String(decoding: cut, as: UTF16.self)
  }
}
