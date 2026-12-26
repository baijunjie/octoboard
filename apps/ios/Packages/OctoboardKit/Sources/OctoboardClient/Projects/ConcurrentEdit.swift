import Foundation

// The checked-write rules of a form that edits a record the daemon versions (a workspace, a project): ported from the
// UI's `errors/writeConflict.ts` and `useCheckedEdit`, and described in `docs/product/concurrent-edits.md`.

/// A versioned field's dotted path (`name`, `accounts.<agent>`, `launch.<agent>.compatibility.<setting>`,
/// `git_workflow.<item>`) taken apart.
public struct FieldPath: Equatable, Sendable {
  public var path: String
  private var parts: [String]

  public init(_ path: String) {
    self.path = path
    parts = path.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
  }

  /// The record's field: the first part.
  public var field: String { parts[0] }
  /// The agent a per-agent field belongs to, or the git workflow item.
  public var member: String? { parts.count > 1 ? parts[1] : nil }
  /// A launch field's key (`model`, `effort` or `compatibility`).
  public var key: String? { parts.count > 2 ? parts[2] : nil }
  /// The compatibility switch a launch field names.
  public var setting: String? { parts.count > 3 ? parts[3...].joined(separator: ".") : nil }
}

/// A write the daemon refused because a field it changes had moved past the version it was based on
/// (`write_conflict`): the fields that differ and the versions the record reaches.
public struct WriteConflict: Equatable, Sendable {
  public var fields: [String]
  /// Of each of `fields`, the version the record has now (or will have once its broadcast arrives).
  public var versions: [String: Int]

  public init(fields: [String], versions: [String: Int]) {
    self.fields = fields
    self.versions = versions
  }

  /// `error` as the conflict it is, nil for any other failure. The versions arrive as JSON text: one that does not read
  /// as an object of whole numbers names no versions, and the paths it fails to name are left out.
  public init?(_ error: DaemonError) {
    guard error.code == "write_conflict" else { return nil }
    let fields = (error.params["fields"] ?? "").split(separator: ",").map(String.init)
    var versions: [String: Int] = [:]
    if let data = (error.params["versions"] ?? "{}").data(using: .utf8),
      let named = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    {
      for path in fields {
        if let number = named[path] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() {
          versions[path] = number.intValue
        }
      }
    }
    self.init(fields: fields, versions: versions)
  }

  /// Whether `current`, the versions of the record the device holds, has reached every version the conflict names: from
  /// then on the record shows the value the conflict is about.
  public func isReached(by current: [String: Int]?) -> Bool {
    fields.allSatisfy { path in
      guard let named = versions[path] else { return true }
      return (current?[path] ?? -1) >= named
    }
  }
}

/// The refusal a form is waiting out: the change it names reached the daemon before this device, so the form shows the
/// current values once the record arrives, and says nothing of that itself since the error alert already spoke.
public struct PendingConflict: Equatable, Sendable {
  public private(set) var conflict: WriteConflict?

  public init() {}

  /// Whether a refusal is still waiting for its record.
  public var isWaiting: Bool { conflict != nil }

  /// Notes `error` when it is a `write_conflict` the record in the store (`current`) has not caught up with.
  public mutating func refused(_ error: DaemonError, current: [String: Int]?) {
    guard let named = WriteConflict(error), !named.isReached(by: current) else { return }
    conflict = named
  }

  /// Settles the wait once the record shows the versions the refusal names.
  public mutating func observe(current: [String: Int]?) {
    if let conflict, conflict.isReached(by: current) { self.conflict = nil }
  }
}

/// How a form follows its record while it is open: every field that changed elsewhere to a value other than the one the
/// form read shows the current value at once, whether or not the user had edited it, and the form is based on the new
/// version from then on. A field whose version moved over the same value keeps the user's edit and is only re-based.
public struct EditFollow: Sendable {
  /// The version each field the form edits is based on.
  public private(set) var versions: [String: Int]
  /// The fields the user had edited that were replaced, in the order met: what the form is to tell the user of.
  public private(set) var edited: [String] = []
  private let current: [String: Int]

  /// `versions` is what the form is based on, `current` the record's versions now.
  public init(versions: [String: Int], current: [String: Int]) {
    self.versions = versions
    self.current = current
  }

  /// Settles one field: `draft` is what the form holds, `read` what it read, `stored` what the record holds now.
  public mutating func take<Value: Equatable>(
    _ path: String, _ draft: inout Value, _ read: inout Value, _ stored: Value
  ) {
    if read != stored {
      if draft != read { edited.append(path) }
      draft = stored
      read = stored
    }
    if let version = current[path] { versions[path] = version }
  }

  /// Re-bases every path of `current` the form holds no field of its own for, so a field the user starts editing later
  /// is based on what the record is now rather than on what it was when the form opened.
  public mutating func rebaseRest() {
    for (path, version) in current where versions[path] != version { versions[path] = version }
  }
}

public enum ConcurrentEdit {
  /// The `base_versions` of a write that changes `paths`: the version the form holds of each. A path the form has no
  /// version of is left out, so it is not checked; nil when none is, which is how the wire leaves a write unchecked.
  public static func baseVersions(_ versions: [String: Int], for paths: [String]) -> [String: Int]? {
    let based = Dictionary(uniqueKeysWithValues: paths.compactMap { path in versions[path].map { (path, $0) } })
    return based.isEmpty ? nil : based
  }
}
