import Foundation
import OctoboardProtocol

/// What a tool call's card shows once opened, read from the neutral shape the daemon publishes and never from what
/// any one agent's tool is called: the change as a diff where the call carries one, and the input as fields.
public enum ToolCallDetail {
  /// One field of the call's input: its key and its value as text (a string as it is, anything else as JSON).
  public struct Field: Equatable, Sendable {
    public var key: String
    public var value: String
    /// Whether the value is a string that spans lines or is long, shown as a block rather than beside its key.
    public var isBlock: Bool
  }

  /// The change a call made, as a unified patch: where the daemon sends changes for it, those alone, a section per
  /// file (a file whose hunks were all cut away shows as a section with none). Else, as a daemon that sends none is
  /// read: the first string of its input, or its output, that reads as a patch with at least one hunk; else, for an
  /// input that holds one pair of strings named `old…` and `new…` with the same rest (the text a call replaced and
  /// what replaced it), the line diff between the two, under the file the call changed. Nil when the call carries no
  /// change.
  public static func patch(of call: ControlOutput.ConversationBody.ToolCall) -> String? {
    if let changes = call.changes, !changes.isEmpty { return patch(of: changes) }
    for text in strings(in: call.input) + [call.output].compactMap({ $0 }) where looksLikePatch(text) {
      if UnifiedPatch(parsing: text).sections.contains(where: { !$0.hunks.isEmpty }) { return text }
    }
    guard case .object(let fields) = call.input, let pair = replacedPair(in: fields) else { return nil }
    let path = call.paths.first ?? call.title ?? ""
    return lineDiff(old: pair.old, new: pair.new, path: path)
  }

  /// Whether the daemon cut a change the card shows.
  public static func isPatchTruncated(_ call: ControlOutput.ConversationBody.ToolCall) -> Bool {
    (call.changes ?? []).contains { $0.truncated == true }
  }

  /// The daemon's changes as one patch, each file under its own `diff --git`, `---` and `+++` lines with the hunks it
  /// holds, none for a file the daemon cut to nothing.
  static func patch(of changes: [ControlOutput.ToolFileChange]) -> String {
    changes.map { change in
      let body = change.patch.isEmpty || change.patch.hasSuffix("\n") ? change.patch : change.patch + "\n"
      return "diff --git a/\(change.path) b/\(change.path)\n--- a/\(change.path)\n+++ b/\(change.path)\n" + body
    }.joined()
  }

  /// The input's fields by key; an input that is not an object is one field with an empty key.
  public static func fields(of input: JSONValue) -> [Field] {
    switch input {
    case .object(let object):
      return object.keys.sorted().map { key in field(key, object[key]!) }
    case .null:
      return []
    default:
      return [field("", input)]
    }
  }

  /// `value` as the text a field shows.
  public static func text(of value: JSONValue) -> String {
    switch value {
    case .string(let string): return string
    case .null: return "null"
    case .bool(let bool): return bool ? "true" : "false"
    case .number(let number):
      return number.rounded() == number && abs(number) < 1e15 ? String(Int64(number)) : String(number)
    case .array, .object:
      let encoder = JSONEncoder()
      encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
      return (try? encoder.encode(value)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    }
  }

  private static func field(_ key: String, _ value: JSONValue) -> Field {
    let text = text(of: value)
    let isBlock: Bool =
      switch value {
      case .string(let string): string.contains("\n") || string.count > 80
      case .array, .object: true
      default: false
      }
    return Field(key: key, value: text, isBlock: isBlock)
  }

  /// The strings of `value`, depth first, keys in order.
  private static func strings(in value: JSONValue) -> [String] {
    switch value {
    case .string(let string): [string]
    case .array(let items): items.flatMap(strings(in:))
    case .object(let object): object.keys.sorted().flatMap { strings(in: object[$0]!) }
    default: []
    }
  }

  /// A cheap look before parsing: a hunk header at the start of a line.
  private static func looksLikePatch(_ text: String) -> Bool {
    text.hasPrefix("@@ ") || text.contains("\n@@ ")
  }

  /// The one pair of string fields `old<rest>` and `new<rest>` an input holds, when it holds exactly one.
  private static func replacedPair(in fields: [String: JSONValue]) -> (old: String, new: String)? {
    var pairs: [(String, String)] = []
    for (key, value) in fields {
      guard case .string(let old) = value, key.lowercased().hasPrefix("old") else { continue }
      let rest = key.dropFirst(3)
      let newKey = fields.keys.first { $0.lowercased().hasPrefix("new") && $0.dropFirst(3) == rest }
      if let newKey, case .string(let new)? = fields[newKey] { pairs.append((old, new)) }
    }
    guard pairs.count == 1, pairs[0].0 != pairs[0].1 else { return nil }
    return (pairs[0].0, pairs[0].1)
  }

  /// A unified patch of one hunk holding every line of `old` and `new`, unchanged lines as context.
  static func lineDiff(old: String, new: String, path: String) -> String {
    let oldLines = old.isEmpty ? [] : old.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    let newLines = new.isEmpty ? [] : new.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    let difference = newLines.difference(from: oldLines)
    var removed = Set<Int>()
    var inserted = Set<Int>()
    for change in difference {
      switch change {
      case .remove(let offset, _, _): removed.insert(offset)
      case .insert(let offset, _, _): inserted.insert(offset)
      }
    }
    var lines: [String] = []
    var i = 0
    var j = 0
    while i < oldLines.count || j < newLines.count {
      if i < oldLines.count, removed.contains(i) {
        lines.append("-" + oldLines[i])
        i += 1
      } else if j < newLines.count, inserted.contains(j) {
        lines.append("+" + newLines[j])
        j += 1
      } else if i < oldLines.count, j < newLines.count {
        lines.append(" " + oldLines[i])
        i += 1
        j += 1
      } else {
        break
      }
    }
    let name = path.isEmpty ? "file" : path
    return
      (["--- a/\(name)", "+++ b/\(name)", "@@ -1,\(oldLines.count) +1,\(newLines.count) @@"] + lines)
      .joined(separator: "\n") + "\n"
  }
}
