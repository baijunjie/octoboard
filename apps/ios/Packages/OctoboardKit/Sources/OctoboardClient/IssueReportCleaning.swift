import Foundation

// The cleaning of a text an Issue report quotes, ported from the desktop's `sanitizeReportText`
// (`packages/ui/src/errors/issueReport.ts`). The patterns are the desktop's, written for ICU: JavaScript's ASCII `\w`,
// `\d` and `\b` are spelled out as the ASCII classes they stand for, since ICU's are Unicode's.
extension IssueReport {
  private static let placeholder = "<(?:name|path|url|email|ip|id|redacted)>"
  /// A path segment, which may hold a placeholder: names are replaced before paths, being able to hold spaces.
  private static let pathChars = "(?:\(placeholder)|[^\\s'\"`:;,)<>])"
  private static let hexGroup = "[0-9a-f]{1,4}"
  private static let secretWord =
    "(?:token|secret|password|passwd|pwd|api[_-]?key|access[_-]?key|private[_-]?key|authorization|credential|"
    + "session[_-]?id)"
  private static let windowsHomeSource = #"[A-Za-z]:[\\/]Users[\\/][^\\/\s'"`:;,)<>]+"#
  private static let posixHomeSource = #"/(?:Users|home)/[^/\s'"`:;,)<>]+"#

  private static func regex(_ pattern: String, ignoreCase: Bool = false) -> NSRegularExpression {
    // The patterns are constants, checked by the tests.
    // swiftlint:disable:next force_try
    try! NSRegularExpression(pattern: pattern, options: ignoreCase ? [.caseInsensitive] : [])
  }

  private static let windowsHome = regex("(?<![A-Za-z0-9])" + windowsHomeSource, ignoreCase: true)
  private static let posixHome = regex("(?<![A-Za-z0-9_.~-])" + posixHomeSource)
  private static let windowsHomeAnywhere = regex(windowsHomeSource, ignoreCase: true)
  private static let posixHomeAnywhere = regex(posixHomeSource)
  private static let urlPattern = regex(
    "(?<![A-Za-z0-9_])[a-z][a-z0-9+.-]*://(?:\(placeholder)|[^\\s'\"`<>)])+", ignoreCase: true)
  private static let scpPattern = regex("(?<![A-Za-z0-9_.%+-])[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[~A-Za-z0-9_./-]+")
  private static let pathPatterns = [
    // What follows a path already put in, being the rest of a path whose directory held spaces.
    regex("<path>(?:[\\\\/]\(pathChars)+)+"),
    regex("(?<![A-Za-z0-9_.:/~-])(?:~(?:/\(pathChars)+)+|(?:/\(pathChars)+){2,})"),
    regex("(?<![A-Za-z0-9])[A-Za-z]:[\\\\/]\(pathChars)*"),
    regex("(?<![A-Za-z0-9_.:/~-])~(?:\\\\\(pathChars)+)+"),
    regex("\\\\\\\\\(pathChars)+(?:\\\\\(pathChars)+)*"),
  ]
  private static let emailPattern = regex("(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+")
  private static let ipv4Pattern = regex("(?<![A-Za-z0-9_.])(?:[0-9]{1,3}\\.){3}[0-9]{1,3}(?![A-Za-z0-9_]|\\.[0-9])")
  private static let ipv6Pattern = regex(
    "(?<![A-Za-z0-9_:])(?:(?:\(hexGroup):){7}\(hexGroup)|(?:\(hexGroup):){1,7}:(?:\(hexGroup)(?::\(hexGroup)){0,6})?"
      + "|::(?:\(hexGroup)(?::\(hexGroup)){0,6})?)(?![A-Za-z0-9_:])", ignoreCase: true)
  private static let uuidPattern = regex(
    "(?<![A-Za-z0-9_])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![A-Za-z0-9_])", ignoreCase: true)
  private static let secretPatterns = [
    regex("(?<![A-Za-z0-9_])(?:Bearer|Basic)\\s+[A-Za-z0-9._~+/=-]{8,}"),
    regex("(?<![A-Za-z0-9_])(?:sk|pk|rk)-[A-Za-z0-9_-]{10,}"),
    regex(
      "(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,})"),
  ]
  /// A key that holds a secret word anywhere in its name (`DB_PASSWORD`, `client_secret`), and the value it is given.
  private static let secretAssignment = regex(
    "(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]*\(secretWord)[A-Za-z0-9_.-]*[\"']?\\s*[=:]\\s*)[\"']?[^\\s\"',;]+[\"']?",
    ignoreCase: true)
  private static let cookiePattern = regex("(?<![A-Za-z0-9_])((?:set-)?cookie\\s*[=:]\\s*)[^\\n]+", ignoreCase: true)
  /// A letter-and-digit run this long is a key or a hash far more often than an identifier of the code.
  private static let longTokenPattern = regex(
    "(?<![A-Za-z0-9_+-])(?=[A-Za-z0-9_+-]*[0-9])(?=[A-Za-z0-9_+-]*[A-Za-z])[A-Za-z0-9_+-]{20,}={0,2}(?![A-Za-z0-9_+-])")
  private static let placeholderPattern = regex(placeholder)
  /// Where the application's own scripts are served from, whose addresses in a stack frame say where a failure was.
  private static let appHosts: Set<String> = [
    "localhost", "127.0.0.1", "[::1]", "tauri.localhost", "asset.localhost", "ipc.localhost",
  ]

  /// `text` with everything that could identify the user or their machine replaced by a placeholder: first the names
  /// of their records that are paths, then their home directory, URLs, email addresses, secrets, addresses and
  /// identifiers, then their other record names, then every other absolute path (the desktop's `sanitizeReportText`).
  public static func sanitize(_ text: String, context: Context) -> String {
    var result = text.utf16.count > maxTextLength ? "\(head(text, maxTextLength))\n\(truncated)" : text
    result.unicodeScalars.removeAll { (0x2066...0x2069).contains($0.value) }
    // The home directory shortens a path name to its `~` form too.
    let home = context.homeDir.flatMap { $0.utf16.count > 1 ? trimmingSeparators($0) : nil }
    let pathNames = context.names.filter(isPathName).flatMap { name -> [String] in
      guard let home, name.hasPrefix(home) else { return [name] }
      return [name, "~" + name.dropFirst(home.count)]
    }
    result = replaceNames(result, pathNames, with: "<path>", path: true)
    result = replace(windowsHome, in: result, with: "~")
    if let home { result = replace(homePattern(home), in: result, with: "~") }
    result = replace(posixHome, in: result, with: "~")
    result = replace(urlPattern, in: result) { sanitizeURL($0, home: home) }
    result = replace(scpPattern, in: result, with: "<url>")
    result = replace(emailPattern, in: result, with: "<email>")
    for pattern in secretPatterns { result = replace(pattern, in: result, with: "<redacted>") }
    result = replace(cookiePattern, in: result, with: "$1<redacted>")
    result = replace(secretAssignment, in: result, with: "$1<redacted>")
    result = replace(uuidPattern, in: result, with: "<id>")
    result = replace(longTokenPattern, in: result, with: "<redacted>")
    result = replace(ipv4Pattern, in: result) { address in
      isLoopback(address) || address.split(separator: ".").contains { (Int($0) ?? 0) > 255 } ? address : "<ip>"
    }
    result = replace(ipv6Pattern, in: result) { isLoopback($0) ? $0 : "<ip>" }
    result = replaceNames(result, context.names.filter { !isPathName($0) }, with: "<name>")
    for pattern in pathPatterns { result = replace(pattern, in: result, with: "<path>") }
    return result
  }

  private static func isLoopback(_ address: String) -> Bool {
    address == "::1" || address == "::" || address.hasPrefix("127.") || address == "0.0.0.0"
  }

  private static func trimmingSeparators(_ path: String) -> String {
    var path = Substring(path)
    while path.last == "/" || path.last == "\\" { path = path.dropLast() }
    return String(path)
  }

  /// Whether a name is itself a path (a project's or an account's directory).
  private static func isPathName(_ name: String) -> Bool {
    name.range(of: #"^(?:[/~]|[A-Za-z]:[\\/])"#, options: .regularExpression) != nil
  }

  /// The home directory as a pattern that ends at a path segment boundary, so a longer name sharing its start stays.
  private static func homePattern(_ home: String, flanked: Bool = true) -> NSRegularExpression {
    regex(
      (flanked ? "(?<![A-Za-z0-9])" : "") + NSRegularExpression.escapedPattern(for: trimmingSeparators(home))
        + #"(?![^\s'"`:;,)<>/\\])"#)
  }

  /// A URL in a text: the application's own is kept without its query and fragment, the line and column a stack frame
  /// ends in staying and a home directory in its path collapsed; a local file is a path; any other is replaced whole.
  private static func sanitizeURL(_ url: String, home: String?) -> String {
    guard
      let match = captures(
        #"^([a-z][a-z0-9+.-]*)://(.*)$"#, in: url, options: [.caseInsensitive, .dotMatchesLineSeparators])
    else { return "<url>" }
    let scheme = match[0]
    let rest = match[1]
    if scheme.lowercased() == "file" { return "<path>" }
    let authorityEnd = rest.firstIndex { "/?#".contains($0) }
    let authority = String(rest[..<(authorityEnd ?? rest.endIndex)])
    let host = authority.replacingOccurrences(of: "^[^@]*@", with: "", options: .regularExpression)
      .replacingOccurrences(of: ":[0-9]+$", with: "", options: .regularExpression).lowercased()
    if authority.contains("@") || !appHosts.contains(host) { return "<url>" }
    let after = String(rest[(authorityEnd ?? rest.endIndex)...])
    let parts = captures(#"^([^?#]*)(?:[?#].*?)?((?::[0-9]+){0,2})$"#, in: after, options: [.dotMatchesLineSeparators])
    return "\(scheme)://\(authority)\(collapseHome(parts?[0] ?? "", home: home))\(parts?[1] ?? "")"
  }

  /// `path` of a URL with the user's home directory, known or of the generic shapes, collapsed to `~`.
  private static func collapseHome(_ path: String, home: String?) -> String {
    let known = home.map { replace(homePattern($0, flanked: false), in: path, with: "/~") } ?? path
    return replace(posixHomeAnywhere, in: replace(windowsHomeAnywhere, in: known, with: "~"), with: "/~")
  }

  /// `names` replaced in `text` by `placeholder` wherever they stand alone, longest first, outside the placeholders
  /// already put in. A path name is a whole directory, so only what may end a path follows it.
  private static func replaceNames(_ text: String, _ names: [String], with placeholder: String, path: Bool = false)
    -> String
  {
    var seen = Set<String>()
    let sorted = names.filter { $0.utf16.count >= minNameLength && seen.insert($0).inserted }
      .enumerated().sorted { ($0.element.utf16.count, -$0.offset) > ($1.element.utf16.count, -$1.offset) }
      .map(\.element)
    guard !sorted.isEmpty else { return text }
    let pattern = regex(
      "(?<![A-Za-z0-9])(?:" + sorted.map(NSRegularExpression.escapedPattern(for:)).joined(separator: "|") + ")"
        + (path ? #"(?=\z|[\s/\\'"`:,;)&?#]|\.(?![A-Za-z0-9]))"# : "(?![A-Za-z0-9])"))
    let source = text as NSString
    var result = ""
    var start = 0
    for match in placeholderPattern.matches(in: text, range: NSRange(location: 0, length: source.length)) {
      let part = source.substring(with: NSRange(location: start, length: match.range.location - start))
      result += replace(pattern, in: part, with: placeholder) + source.substring(with: match.range)
      start = match.range.location + match.range.length
    }
    return result + replace(pattern, in: source.substring(from: start), with: placeholder)
  }

  private static func replace(_ pattern: NSRegularExpression, in text: String, with template: String) -> String {
    pattern.stringByReplacingMatches(
      in: text, range: NSRange(location: 0, length: (text as NSString).length), withTemplate: template)
  }

  private static func replace(_ pattern: NSRegularExpression, in text: String, transform: (String) -> String)
    -> String
  {
    let source = text as NSString
    var result = ""
    var start = 0
    for match in pattern.matches(in: text, range: NSRange(location: 0, length: source.length)) {
      result += source.substring(with: NSRange(location: start, length: match.range.location - start))
      result += transform(source.substring(with: match.range))
      start = match.range.location + match.range.length
    }
    return result + source.substring(from: start)
  }

  /// The capture groups of `pattern`'s match of the whole `text`, an unmatched group as empty; nil with no match.
  private static func captures(_ pattern: String, in text: String, options: NSRegularExpression.Options) -> [String]? {
    let source = text as NSString
    guard let expression = try? NSRegularExpression(pattern: pattern, options: options),
      let match = expression.firstMatch(in: text, range: NSRange(location: 0, length: source.length))
    else { return nil }
    return (1..<match.numberOfRanges).map { index in
      let range = match.range(at: index)
      return range.location == NSNotFound ? "" : source.substring(with: range)
    }
  }
}
