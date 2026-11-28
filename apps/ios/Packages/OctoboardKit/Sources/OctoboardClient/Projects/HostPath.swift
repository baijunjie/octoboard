import Foundation
import OctoboardProtocol

/// How the daemon host's absolute paths are read, ported from the desktop UI's `format/hostPath.ts`: a path travels in
/// the host's own spelling, so what a client does with one (telling it is absolute, finding its parent, shortening it)
/// depends on the host's style and never on the device the app runs on.
public struct HostPaths: Equatable, Sendable {
  /// The host's home directory, nil while unknown.
  public var home: String?
  /// Whether the host writes `C:\…` paths.
  public var windows: Bool

  public init(home: String? = nil, windows: Bool = false) {
    self.home = home
    self.windows = windows
  }
}

extension DeviceStore {
  /// The host's home directory and path style; Unix until the first snapshot and for a style this build does not know.
  public var hostPaths: HostPaths {
    let windows: Bool
    if case .windows? = host?.pathStyle { windows = true } else { windows = false }
    return HostPaths(home: homeDir, windows: windows)
  }
}

/// Lexical operations on host paths; none of them looks at a file system.
public enum HostPath {
  private static func isSeparator(_ character: Character, _ windows: Bool) -> Bool {
    character == "/" || (windows && character == "\\")
  }

  /// How many leading characters of `path` are its root: `/` on a Unix host; `C:\`, `\\server\share\` or `\\?\` on a
  /// Windows one. Zero for a path with no root.
  static func rootLength(_ path: String, windows: Bool) -> Int {
    let characters = Array(path)
    guard windows else { return characters.first == "/" ? 1 : 0 }
    if characters.count >= 3, characters[0].isASCII, characters[0].isLetter, characters[1] == ":",
      isSeparator(characters[2], true)
    {
      return 3
    }
    guard characters.count >= 3, isSeparator(characters[0], true), isSeparator(characters[1], true) else { return 0 }
    if characters[2] == "?" || characters[2] == "." {
      return characters.count >= 4 && isSeparator(characters[3], true) ? 4 : 0
    }
    var index = 2
    while index < characters.count, !isSeparator(characters[index], true) { index += 1 }
    guard index > 2, index < characters.count else { return 0 }
    while index < characters.count, isSeparator(characters[index], true) { index += 1 }
    let shareStart = index
    while index < characters.count, !isSeparator(characters[index], true) { index += 1 }
    guard index > shareStart else { return 0 }
    while index < characters.count, isSeparator(characters[index], true) { index += 1 }
    return index
  }

  /// The last name of `path`, or its root when it has none.
  public static func basename(_ path: String, windows: Bool) -> String {
    let rootLength = rootLength(path, windows: windows)
    let root = String(path.prefix(rootLength))
    let names = path.dropFirst(rootLength).split { isSeparator($0, windows) }
    return names.last.map(String.init) ?? root
  }

  public static func isAbsolute(_ path: String, windows: Bool) -> Bool {
    rootLength(path, windows: windows) > 0
  }

  /// Whether `path` is `~` or starts with `~` and a separator, which the daemon expands to its home directory.
  public static func isHomeRelative(_ path: String, windows: Bool) -> Bool {
    path == "~" || path.hasPrefix("~/") || (windows && path.hasPrefix("~\\"))
  }

  /// `path` as its root (empty for a relative one) and the names below it.
  static func split(_ path: String, windows: Bool) -> (root: String, names: [String]) {
    let length = rootLength(path, windows: windows)
    let characters = Array(path)
    let root = String(characters[..<length])
    var names: [String] = []
    var current = ""
    for character in characters[length...] {
      if isSeparator(character, windows) {
        if !current.isEmpty { names.append(current) }
        current = ""
      } else {
        current.append(character)
      }
    }
    if !current.isEmpty { names.append(current) }
    return (root, names)
  }

  private static func trimmingTrailingSeparators(_ path: String, windows: Bool) -> String {
    let length = rootLength(path, windows: windows)
    var characters = Array(path)
    while characters.count > length, let last = characters.last, isSeparator(last, windows) { characters.removeLast() }
    return String(characters)
  }

  /// The directory containing `path`, nil at its root or when it has none.
  public static func parent(_ path: String, windows: Bool) -> String? {
    let length = rootLength(path, windows: windows)
    let trimmed = Array(trimmingTrailingSeparators(path, windows: windows))
    if trimmed.count == length { return nil }
    guard let at = trimmed.lastIndex(where: { isSeparator($0, windows) }) else { return nil }
    return String(trimmed[..<(at < length ? length : at)])
  }

  /// `path` as shown to a person: on a Unix host the home directory itself or a path below it is written with a
  /// leading `~`. Display only: what is sent to the daemon is never built from this.
  public static func display(_ path: String, paths: HostPaths) -> String {
    if paths.windows { return path }
    var base = paths.home ?? ""
    while base.hasSuffix("/") { base.removeLast() }
    if base.isEmpty { return path }
    if path == base { return "~" }
    if path.hasPrefix(base + "/") { return "~" + path.dropFirst(base.count) }
    return path
  }

  /// The name the daemon would give a project by its directory or remote, for a hint only (the UI's
  /// `projectNameDefault`); nil when it cannot be told without asking the daemon.
  public static func projectNameDefault(
    source: ControlInput.ProjectSource, path: String, remoteURL: String, paths: HostPaths
  ) -> String? {
    switch source {
    case .parent:
      return nil
    case .git:
      var trimmed = remoteURL.trimmingCharacters(in: .whitespacesAndNewlines)
      while trimmed.hasSuffix("/") { trimmed.removeLast() }
      let last = trimmed.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "/" || $0 == ":" }).last
      var name = String(last ?? "")
      if name.hasSuffix(".git") { name.removeLast(4) }
      return name.isEmpty ? nil : name
    case .local, .unrecognized:
      var full = path.trimmingCharacters(in: .whitespacesAndNewlines)
      if isHomeRelative(full, windows: paths.windows) {
        let rest = full == "~" ? "" : String(full.dropFirst(2))
        if isAbsolute(rest, windows: paths.windows) {
          full = rest
        } else {
          guard let home = paths.home else { return nil }
          full = home + (paths.windows ? "\\" : "/") + rest
        }
      }
      guard isAbsolute(full, windows: paths.windows) else { return nil }
      let (root, names) = split(full, windows: paths.windows)
      var components: [String] = []
      for name in names {
        if name == ".." {
          _ = components.popLast()
        } else if name != "." {
          components.append(name)
        }
      }
      return components.last ?? root
    }
  }
}
