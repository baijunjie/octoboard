import Foundation
import OctoboardProtocol

/// Whose memory is shown: a workspace's, or the memory of the place a project is at (its host and stored path, shared by
/// every project there). Ported from the desktop window's `dialogs/memory/memoryTarget.ts`.
public enum MemoryTarget: Equatable, Hashable, Sendable {
  case workspace(String)
  /// A project, with the host and path of its place.
  case project(String, hostID: String, path: String)

  public init(_ project: ControlOutput.Project) {
    self = .project(project.id, hostID: project.hostId, path: project.path)
  }

  /// Whether the entries of this memory can be marked machine-only: a workspace's, not a place's.
  public var flagsLocal: Bool { if case .workspace = self { true } else { false } }

  var workspace: String? { if case .workspace(let id) = self { id } else { nil } }
  var project: String? { if case .project(let id, _, _) = self { id } else { nil } }

  public var list: ControlInput.RequestBody { .listMemories(.init(workspace: workspace, project: project)) }
  public func read(_ memory: String) -> ControlInput.RequestBody {
    .readMemory(.init(workspace: workspace, project: project, memory: memory))
  }
  public func delete(_ memory: String) -> ControlInput.RequestBody {
    .deleteMemory(.init(workspace: workspace, project: project, memory: memory))
  }
  public var deleteAll: ControlInput.RequestBody { .deleteMemories(.init(workspace: workspace, project: project)) }

  /// The `save_memory` of a new entry (`editing` nil) or of an edit of the entry `editing` read at `version`.
  public func save(
    summary: String, content: String, local: Bool, editing: (id: String, version: Int)? = nil
  ) -> ControlInput.RequestBody {
    .saveMemory(
      .init(
        workspace: workspace, project: project, memory: editing?.id, summary: summary, content: content,
        local: flagsLocal ? local : nil, version: editing?.version))
  }

  /// Whether `scope`, one the daemon sent, is this memory. A scope of a kind this build does not know is nobody's.
  public func matches(_ scope: ControlOutput.MemoryScope) -> Bool {
    switch (self, scope) {
    case (.workspace(let id), .workspace(let scope)): scope.workspaceId == id
    case (.project(_, let host, let path), .place(let place)): place.hostId == host && place.path == path
    default: false
    }
  }
}

/// The rules of an entry, as the daemon holds them (`coordinator/memory.rs`), which the form checks so that a refusal
/// is told next to its field. Ported from the desktop window's `memoryRules.ts`.
public enum MemoryRules {
  public static let maxEntries = 200
  public static let maxSummaryCharacters = 200
  public static let maxContentBytes = 16 * 1024

  /// 1 to 200 characters after trimming, with no line break or other control character.
  public static func isValidSummary(_ summary: String) -> Bool {
    let trimmed = summary.trimmingCharacters(in: .whitespacesAndNewlines)
    let count = trimmed.unicodeScalars.count
    return count >= 1 && count <= maxSummaryCharacters
      && !trimmed.unicodeScalars.contains { $0.properties.generalCategory == .control }
  }

  public static func hasContent(_ content: String) -> Bool {
    !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  public static func contentBytes(_ content: String) -> Int { content.utf8.count }

  /// Who wrote an entry last: the user, an agent's session (naming the agent, nil where the daemon no longer has it),
  /// or a kind this build does not know, which is shown with no writer.
  public enum Writer: Equatable, Sendable {
    case user
    case agent(String?)
    case unknown

    public init(_ writer: ControlOutput.MemoryWriter) {
      switch writer {
      case .user: self = .user
      case .agent(let agent): self = .agent(agent.agent)
      case .unrecognized: self = .unknown
      }
    }
  }
}

/// What the client holds of one memory: the index, the most recently updated first, and the entries whose content it
/// read or was sent. Ported from the desktop window's `memoryState.ts`.
public struct HeldMemory: Equatable, Sendable {
  public var index: [ControlOutput.MemoryIndexEntry] = []
  public var contents: [String: ControlOutput.MemoryEntry] = [:]

  public init(index: [ControlOutput.MemoryIndexEntry] = [], contents: [String: ControlOutput.MemoryEntry] = [:]) {
    self.index = index
    self.contents = contents
  }

  static func line(_ entry: ControlOutput.MemoryEntry) -> ControlOutput.MemoryIndexEntry {
    ControlOutput.MemoryIndexEntry(
      id: entry.id, summary: entry.summary, local: entry.local, createdAt: entry.createdAt,
      updatedAt: entry.updatedAt, updatedBy: entry.updatedBy, creatorSessionId: entry.creatorSessionId,
      version: entry.version)
  }

  /// With `entry` created or replaced, content and all.
  public func saving(_ entry: ControlOutput.MemoryEntry) -> HeldMemory {
    var next = self
    next.index = (index.filter { $0.id != entry.id } + [Self.line(entry)]).sorted {
      ($0.updatedAt, $1.id) > ($1.updatedAt, $0.id)
    }
    next.contents[entry.id] = entry
    return next
  }

  /// Without the entries `ids` name.
  public func deleting(_ ids: [String]) -> HeldMemory {
    let gone = Set(ids)
    var next = self
    next.index.removeAll { gone.contains($0.id) }
    for id in gone { next.contents[id] = nil }
    return next
  }

  /// With the content a read answered, unless something newer is held or the entry is gone.
  public func reading(_ entry: ControlOutput.MemoryEntry) -> HeldMemory {
    guard let line = index.first(where: { $0.id == entry.id }), line.version <= entry.version else { return self }
    if line.version == entry.version {
      var next = self
      next.contents[entry.id] = entry
      return next
    }
    return saving(entry)
  }

  /// After one change the daemon broadcast for this memory.
  public func applying(_ change: MemoryChange) -> HeldMemory {
    switch change {
    case .saved(let entry): saving(entry)
    case .deleted(let ids): deleting(ids)
    }
  }

  /// As a listing has it, with the changes broadcast while it was out put over it: a save older than the listed entry
  /// is dropped, the content held of an entry still listed is kept, and the content of one no longer listed dropped.
  public func listing(_ listed: [ControlOutput.MemoryIndexEntry], during: [MemoryChange]) -> HeldMemory {
    var next = HeldMemory(index: listed, contents: contents.filter { id, _ in listed.contains { $0.id == id } })
    for change in during {
      if case .saved(let entry) = change, let line = next.index.first(where: { $0.id == entry.id }),
        line.version > entry.version
      {
        continue
      }
      next = next.applying(change)
    }
    return next
  }

  /// The ids whose content is held at a version other than the index's, which are read again.
  public var staleContents: [String] {
    index.filter { line in contents[line.id].map { $0.version != line.version } ?? false }.map(\.id)
  }
}

/// A change of one memory the daemon broadcast.
public enum MemoryChange: Equatable, Sendable {
  case saved(ControlOutput.MemoryEntry)
  case deleted([String])

  /// The change `event` makes to `target`'s memory; nil for any other event.
  public init?(_ event: ControlOutput.Event, for target: MemoryTarget) {
    switch event {
    case .memorySaved(let saved) where target.matches(saved.entry.scope): self = .saved(saved.entry)
    case .memoriesDeleted(let deleted) where target.matches(deleted.scope): self = .deleted(deleted.memories)
    default: return nil
    }
  }
}

/// What the form that edits an entry holds, ported from the desktop window's `MemoryFormDialog.tsx` and
/// `useCheckedEdit`: the values it shows, what it read of the entry (which an edit is judged against) and the version
/// the save names. When the entry changes while the form is open, or a refused save reads it again, each field the
/// other side changed is put back to the entry's value and the rest keep the user's typing; the fields the user had
/// edited to something else among them are returned, to be announced.
public struct MemoryEdit: Equatable, Sendable {
  public enum Field: String, CaseIterable, Sendable {
    case summary, content, local

    public var labelKey: String { "memory.field.\(rawValue)" }
  }

  public struct Values: Equatable, Sendable {
    public var summary = ""
    public var content = ""
    public var local = false

    public init(summary: String = "", content: String = "", local: Bool = false) {
      self.summary = summary
      self.content = content
      self.local = local
    }

    init(_ entry: ControlOutput.MemoryEntry) {
      self.init(summary: entry.summary, content: entry.content, local: entry.local)
    }

    func differs(_ other: Values, in field: Field) -> Bool {
      switch field {
      case .summary: summary != other.summary
      case .content: content != other.content
      case .local: local != other.local
      }
    }

    mutating func take(_ field: Field, from other: Values) {
      switch field {
      case .summary: summary = other.summary
      case .content: content = other.content
      case .local: local = other.local
      }
    }
  }

  public var values: Values
  public private(set) var read: Values
  /// The version of the entry the form read; nil for a new entry.
  public private(set) var version: Int?

  public init(entry: ControlOutput.MemoryEntry?) {
    let read = entry.map(Values.init) ?? Values()
    values = read
    self.read = read
    version = entry?.version
  }

  /// Whether the form holds something other than what it read.
  public var edited: Bool { values != read }

  /// Takes the entry as it now stands; nothing for a version not newer than the one read. Returns the fields whose edit
  /// was replaced: edited here, and changed there to another value than the user's.
  @discardableResult
  public mutating func follow(_ entry: ControlOutput.MemoryEntry) -> [Field] {
    guard let version, entry.version > version else { return [] }
    let live = Values(entry)
    var replaced: [Field] = []
    for field in Field.allCases where live.differs(read, in: field) {
      if values.differs(read, in: field) && values.differs(live, in: field) { replaced.append(field) }
      values.take(field, from: live)
    }
    read = live
    self.version = entry.version
    return replaced
  }
}
