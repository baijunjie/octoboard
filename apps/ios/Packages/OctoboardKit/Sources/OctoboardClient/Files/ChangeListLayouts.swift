import Foundation

/// The layout each project's change list was left in, flat or grouped by folder, kept on this device across launches
/// ("Flat or grouped by folder" in `docs/product/project-pane-git-change-list.md`): a project with none saved starts
/// flat. Projects are told apart by their device and id, since two daemons may hold projects of the same id. The stored
/// form is one JSON object of the projects grouped by folder; a flat project is left out, so the record holds only what
/// differs from the default.
public final class ChangeListLayouts: @unchecked Sendable {
  public static let storageKey = "changeListGroupedByFolder"
  /// The most projects remembered; past it the earliest grouped are forgotten, which starts them flat again.
  public static let maxProjects = 500

  /// The layouts of the app, kept in its standard defaults.
  public static let shared = ChangeListLayouts()

  private let storage: any ClientSettingsStorage
  private let lock = NSLock()

  public init(storage: any ClientSettingsStorage = UserDefaultsStorage()) {
    self.storage = storage
  }

  static func key(device: String, project: String) -> String { "\(device)/\(project)" }

  /// Whether `project` of `device` was left grouped by folder.
  public func groupedByFolder(device: String, project: String) -> Bool {
    lock.withLock { grouped().contains(Self.key(device: device, project: project)) }
  }

  /// Remembers the layout `project` of `device` was left in.
  public func setGroupedByFolder(_ grouped: Bool, device: String, project: String) {
    lock.withLock {
      let key = Self.key(device: device, project: project)
      var held = self.grouped()
      held.removeAll { $0 == key }
      if grouped { held.append(key) }
      if held.count > Self.maxProjects { held.removeFirst(held.count - Self.maxProjects) }
      storage.set(try? JSONEncoder().encode(held), forKey: Self.storageKey)
    }
  }

  /// The grouped projects in the order they were grouped; an unreadable record reads as none.
  private func grouped() -> [String] {
    guard let data = storage.data(forKey: Self.storageKey) else { return [] }
    return (try? JSONDecoder().decode([String].self, from: data)) ?? []
  }
}
