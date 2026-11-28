import Foundation

/// A unified patch as `git diff` prints it, read into sections (one per file), hunks and lines. The reader is lenient:
/// text it does not recognise in a section's header is kept in `header` rather than dropped, a patch without `diff
/// --git` lines (plain `diff -u` output) reads as sections starting at each `---` line, and a patch that is empty or
/// has no diff at all has no sections.
public struct UnifiedPatch: Equatable, Sendable {
  /// The kind of a line of a hunk.
  public enum LineKind: Equatable, Sendable {
    case context
    case added
    case removed
    /// The `\ No newline at end of file` marker, which belongs to the line before it.
    case noNewlineMarker
  }

  public struct Line: Equatable, Sendable {
    public var kind: LineKind
    /// The line without its leading ` `, `+` or `-` (the marker line's whole text, backslash included).
    public var text: String
    /// The line's number in the old file, for a context or a removed line.
    public var oldNumber: Int?
    /// The line's number in the new file, for a context or an added line.
    public var newNumber: Int?
  }

  public struct Hunk: Equatable, Sendable {
    /// The whole `@@ -a,b +c,d @@ heading` line.
    public var header: String
    public var oldStart: Int
    public var oldCount: Int
    public var newStart: Int
    public var newCount: Int
    /// The text after the second `@@` (git puts the enclosing function there), empty when there is none.
    public var heading: String
    public var lines: [Line]
  }

  public struct Section: Equatable, Sendable {
    /// The file's path before the change, `nil` for a new file.
    public var oldPath: String?
    /// The file's path after the change, `nil` for a deleted file.
    public var newPath: String?
    /// The header lines that are neither the `diff --git` line nor the `---` and `+++` lines, as git printed them
    /// (`new file mode 100644`, `old mode 100644`, `rename from a`, `index 1a2b..3c4d`, …).
    public var header: [String]
    /// Set when git says the file's content is binary and prints no hunks (`Binary files a and b differ`).
    public var isBinary: Bool
    public var hunks: [Hunk]

    /// The path to show and to take the language from: the new one, else the old one.
    public var path: String { newPath ?? oldPath ?? "" }
    public var isNewFile: Bool { header.contains { $0.hasPrefix("new file mode") } }
    public var isDeletedFile: Bool { header.contains { $0.hasPrefix("deleted file mode") } }
    /// The old and the new mode when the file's mode changes.
    public var modeChange: (old: String, new: String)? {
      guard let old = header.first(where: { $0.hasPrefix("old mode ") }),
        let new = header.first(where: { $0.hasPrefix("new mode ") })
      else { return nil }
      return (String(old.dropFirst("old mode ".count)), String(new.dropFirst("new mode ".count)))
    }
    public var additions: Int { count(.added) }
    public var deletions: Int { count(.removed) }

    private func count(_ kind: LineKind) -> Int {
      hunks.reduce(0) { total, hunk in total + hunk.lines.reduce(0) { $0 + ($1.kind == kind ? 1 : 0) } }
    }
  }

  public var sections: [Section]

  public init(sections: [Section] = []) {
    self.sections = sections
  }

  /// Reads `text`, whose lines end in `\n` or `\r\n`.
  public init(parsing text: String) {
    // Swift reads `\r\n` as one character, which `split(separator: "\n")` would not split at.
    let unified = text.replacingOccurrences(of: "\r\n", with: "\n")
    var parser = Parser(lines: unified.split(separator: "\n", omittingEmptySubsequences: false))
    parser.run()
    sections = parser.sections
  }

  private struct Parser {
    let lines: [Substring]
    var sections: [Section] = []
    private var index = 0
    private var current: Section?

    init(lines: [Substring]) {
      self.lines = lines
    }

    mutating func run() {
      while index < lines.count {
        let line = lines[index]
        if line.hasPrefix("diff --git ") {
          finishSection()
          current = Section(
            oldPath: nil, newPath: nil, header: [], isBinary: false, hunks: [])
          Self.readNames(of: line, into: &current!)
          index += 1
        } else if line.hasPrefix("@@ "), var section = current ?? Optional(Self.blankSection()) {
          let hunk = readHunk()
          section.hunks.append(hunk)
          current = section
        } else if line.hasPrefix("--- "), isPlainSectionStart(at: index) {
          finishSection()
          current = Self.blankSection()
          current?.oldPath = Self.path(String(line.dropFirst(4)), prefix: "a/")
          index += 1
        } else if line.hasPrefix("--- "), current != nil {
          current?.oldPath = Self.path(String(line.dropFirst(4)), prefix: "a/")
          index += 1
        } else if line.hasPrefix("+++ "), current != nil {
          current?.newPath = Self.path(String(line.dropFirst(4)), prefix: "b/")
          index += 1
        } else if current != nil {
          readHeader(line)
          index += 1
        } else {
          index += 1
        }
      }
      finishSection()
    }

    private static func blankSection() -> Section {
      Section(oldPath: nil, newPath: nil, header: [], isBinary: false, hunks: [])
    }

    /// Whether the `---` line at `i` opens a section of a patch without `diff --git` lines: no section is open or the
    /// open one has hunks already, and a `+++` line follows.
    private func isPlainSectionStart(at i: Int) -> Bool {
      guard i + 1 < lines.count, lines[i + 1].hasPrefix("+++ ") else { return false }
      guard let current else { return true }
      return !current.hunks.isEmpty
    }

    private mutating func finishSection() {
      if let section = current { sections.append(section) }
      current = nil
    }

    private mutating func readHeader(_ line: Substring) {
      if line.hasPrefix("Binary files ") || line.hasPrefix("GIT binary patch") {
        current?.isBinary = true
      }
      if line.hasPrefix("rename from ") {
        current?.oldPath = Self.path(String(line.dropFirst("rename from ".count)), prefix: "")
      } else if line.hasPrefix("rename to ") {
        current?.newPath = Self.path(String(line.dropFirst("rename to ".count)), prefix: "")
      }
      // A binary patch's base85 payload is no header, and neither is the blank line that ends the section.
      guard !line.isEmpty, current?.isBinary != true || line.hasPrefix("Binary files ") else { return }
      current?.header.append(String(line))
    }

    /// The names in a `diff --git a/x b/y` line, which a section with no `---` and `+++` lines (a mode change, a pure
    /// rename, a binary file) has no other source for.
    private static func readNames(of line: Substring, into section: inout Section) {
      let names = String(line.dropFirst("diff --git ".count))
      if names.hasPrefix("\"") {
        // A quoted name: the old one ends at its closing quote.
        var escaped = false
        var end: String.Index?
        for i in names.indices.dropFirst() {
          if escaped {
            escaped = false
          } else if names[i] == "\\" {
            escaped = true
          } else if names[i] == "\"" {
            end = i
            break
          }
        }
        guard let end else { return }
        let rest = names[names.index(after: end)...].drop { $0 == " " }
        section.oldPath = path(String(names[...end]), prefix: "a/")
        section.newPath = path(String(rest), prefix: "b/")
        return
      }
      // Both names are the same unless the file was renamed, and a rename's `rename from/to` lines override these.
      let body = names.dropFirst(2)
      let half = (names.count - 5) / 2
      if names.count % 2 == 1, half > 0, names.hasPrefix("a/"), body.dropFirst(half).hasPrefix(" b/"),
        names.suffix(half) == names.dropFirst(2).prefix(half)
      {
        let name = String(names.dropFirst(2).prefix(half))
        section.oldPath = name
        section.newPath = name
      } else if let separator = names.range(of: " b/") {
        section.oldPath = path(String(names[..<separator.lowerBound]), prefix: "a/")
        section.newPath = String(names[separator.upperBound...])
      }
    }

    /// A path from a `---`, `+++` or `rename` line: its prefix and a trailing tab-separated timestamp dropped, `nil`
    /// for `/dev/null`, a quoted path unquoted.
    private static func path(_ raw: String, prefix: String) -> String? {
      var text = raw
      if text.hasPrefix("\"") {
        text = unquote(text)
      } else if let tab = text.firstIndex(of: "\t") {
        text = String(text[..<tab])
      }
      if text == "/dev/null" { return nil }
      if !prefix.isEmpty, text.hasPrefix(prefix) { text.removeFirst(prefix.count) }
      return text
    }

    /// A C-style quoted path as git prints one whose bytes are not plain: `\"`, `\\`, `\t`, `\n` and three-digit octal
    /// escapes, the octal ones the UTF-8 bytes of a name.
    private static func unquote(_ quoted: String) -> String {
      var bytes: [UInt8] = []
      let source = Array(quoted.utf8.dropFirst())
      var i = 0
      while i < source.count {
        let byte = source[i]
        if byte == UInt8(ascii: "\"") { break }
        guard byte == UInt8(ascii: "\\"), i + 1 < source.count else {
          bytes.append(byte)
          i += 1
          continue
        }
        let next = source[i + 1]
        if next >= UInt8(ascii: "0"), next <= UInt8(ascii: "7"), i + 3 < source.count {
          let digits = source[(i + 1)...(i + 3)].map { Int($0) - Int(UInt8(ascii: "0")) }
          bytes.append(UInt8(truncatingIfNeeded: digits[0] * 64 + digits[1] * 8 + digits[2]))
          i += 4
          continue
        }
        switch next {
        case UInt8(ascii: "t"): bytes.append(9)
        case UInt8(ascii: "n"): bytes.append(10)
        default: bytes.append(next)
        }
        i += 2
      }
      return String(decoding: bytes, as: UTF8.self)
    }

    /// The hunk at `index`, whose lines run while the counts in its header say more are due, and on through the
    /// `\ No newline` markers that follow a line.
    private mutating func readHunk() -> Hunk {
      let header = String(lines[index])
      index += 1
      let numbers = Self.hunkNumbers(header)
      var hunk = Hunk(
        header: header, oldStart: numbers.oldStart, oldCount: numbers.oldCount, newStart: numbers.newStart,
        newCount: numbers.newCount, heading: numbers.heading, lines: [])
      var oldRemaining = numbers.oldCount
      var newRemaining = numbers.newCount
      var oldNumber = numbers.oldStart
      var newNumber = numbers.newStart
      while index < lines.count {
        let line = lines[index]
        if line.hasPrefix("\\") {
          hunk.lines.append(Line(kind: .noNewlineMarker, text: String(line), oldNumber: nil, newNumber: nil))
          index += 1
          continue
        }
        guard oldRemaining > 0 || newRemaining > 0 else { break }
        switch line.first {
        case "+" where newRemaining > 0:
          hunk.lines.append(
            Line(kind: .added, text: String(line.dropFirst()), oldNumber: nil, newNumber: newNumber))
          newNumber += 1
          newRemaining -= 1
        case "-" where oldRemaining > 0:
          hunk.lines.append(
            Line(kind: .removed, text: String(line.dropFirst()), oldNumber: oldNumber, newNumber: nil))
          oldNumber += 1
          oldRemaining -= 1
        case " " where oldRemaining > 0 && newRemaining > 0:
          hunk.lines.append(
            Line(
              kind: .context, text: String(line.dropFirst()), oldNumber: oldNumber, newNumber: newNumber))
          oldNumber += 1
          newNumber += 1
          oldRemaining -= 1
          newRemaining -= 1
        case nil where oldRemaining > 0 && newRemaining > 0:
          // An empty context line whose leading space an editor or a mail client stripped.
          hunk.lines.append(Line(kind: .context, text: "", oldNumber: oldNumber, newNumber: newNumber))
          oldNumber += 1
          newNumber += 1
          oldRemaining -= 1
          newRemaining -= 1
        default:
          return hunk
        }
        index += 1
      }
      return hunk
    }

    /// The numbers of `@@ -a[,b] +c[,d] @@ heading`; a missing count is 1.
    private static func hunkNumbers(_ header: String) -> (
      oldStart: Int, oldCount: Int, newStart: Int, newCount: Int, heading: String
    ) {
      let fields = header.split(separator: " ", maxSplits: 4, omittingEmptySubsequences: true)
      func range(_ field: Substring?, sign: Character) -> (Int, Int) {
        guard let field, field.first == sign else { return (0, 0) }
        let parts = field.dropFirst().split(separator: ",", omittingEmptySubsequences: false)
        let start = parts.first.flatMap { Int($0) } ?? 0
        let count = parts.count > 1 ? Int(parts[1]) ?? 0 : 1
        return (start, count)
      }
      let old = range(fields.count > 1 ? fields[1] : nil, sign: "-")
      let new = range(fields.count > 2 ? fields[2] : nil, sign: "+")
      var heading = ""
      if fields.count > 4, fields[3] == "@@" {
        heading = String(fields[4])
      }
      return (old.0, old.1, new.0, new.1, heading)
    }
  }
}
