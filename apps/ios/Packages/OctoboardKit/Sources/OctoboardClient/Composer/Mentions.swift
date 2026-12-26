import Foundation
import OctoboardProtocol

/// What the composer's pickers read from the text being typed and offer (`docs/product/composer-mentions-and-skills.md`),
/// as the desktop's `mentions.ts` does. Offsets count the characters of the editor's text, in which each chip is one
/// character (`ComposerDraft.chipCharacter`) that ends a word, as whitespace does.
public enum Mentions {
  /// A mention being typed: the `@` (or, for a skill, the agent's skill prefix) at `start`, the text after it up to the
  /// caret (`query`), and `end`, where its word ends, which a picked choice replaces up to.
  public struct Token: Equatable, Sendable {
    public var start: Int
    public var end: Int
    public var query: String
    /// The skill prefix of a skill mention, which the skill picker answers; nil for an `@` mention.
    public var skillPrefix: String?

    public init(start: Int, end: Int, query: String, skillPrefix: String? = nil) {
      self.start = start
      self.end = end
      self.query = query
      self.skillPrefix = skillPrefix
    }
  }

  private static func endsWord(_ character: Character) -> Bool {
    character.isWhitespace || character == ComposerDraft.chipCharacter || character == ComposerDraft.tokenOpen
  }

  /// Where the word at `caret` of `text` ends: the first whitespace or chip at or after the caret, else the end.
  static func wordEnd(_ text: [Character], _ caret: Int) -> Int {
    var end = caret
    while end < text.count, !endsWord(text[end]) { end += 1 }
    return end
  }

  /// The `@` mention being typed at `caret` of `text`: an `@` at the start of the text or after whitespace, followed up
  /// to the caret by no whitespace, chip or other `@`; nil otherwise, so an email address (`a@b`) is none. It runs on
  /// past the caret to the end of its word.
  public static func mention(in text: String, caret: Int) -> Token? {
    let characters = Array(text)
    guard caret >= 0, caret <= characters.count else { return nil }
    var start = caret
    while start > 0, characters[start - 1] != "@" {
      let character = characters[start - 1]
      if endsWord(character) { return nil }
      start -= 1
    }
    guard start > 0 else { return nil }
    let at = start - 1
    guard at == 0 || characters[at - 1].isWhitespace else { return nil }
    return Token(start: at, end: wordEnd(characters, caret), query: String(characters[start..<caret]))
  }

  /// The skill mention being typed at `caret` of `text`, for an agent that names skills by `skill`: its prefix followed
  /// up to the caret by no whitespace, at the start of the text or after whitespace where the prefix works `anywhere`,
  /// and only as the first character of the text other than whitespace otherwise; nil otherwise.
  public static func skillMention(in text: String, caret: Int, skill: ControlOutput.SkillMention) -> Token? {
    let characters = Array(text)
    guard caret >= 0, caret <= characters.count, !skill.prefix.isEmpty else { return nil }
    var wordStart = caret
    while wordStart > 0, !characters[wordStart - 1].isWhitespace { wordStart -= 1 }
    let word = String(characters[wordStart..<caret])
    guard word.hasPrefix(skill.prefix) else { return nil }
    if !skill.anywhere, characters[..<wordStart].contains(where: { !$0.isWhitespace }) { return nil }
    let query = String(word.dropFirst(skill.prefix.count))
    guard !query.contains(where: endsWord) else { return nil }
    return Token(
      start: caret - query.count - skill.prefix.count, end: wordEnd(characters, caret), query: query,
      skillPrefix: skill.prefix)
  }

  /// The mention being typed at `caret`: the agent's skill mention where it names skills, else an `@` mention.
  public static func token(in text: String, caret: Int, skill: ControlOutput.SkillMention?) -> Token? {
    if let skill, let token = skillMention(in: text, caret: caret, skill: skill) { return token }
    return mention(in: text, caret: caret)
  }

  /// What a picked choice puts in place of `token`: the choice, followed by a space unless whitespace follows already
  /// or the choice is a directory's `@` path ending in `/`, which keeps the mention going into it; and where the caret
  /// goes, after it. `after` is the text after the token's end.
  public static func replacement(_ inserted: String, after: Substring) -> (text: String, caretOffset: Int) {
    let spaced = inserted.hasSuffix("/") || after.first?.isWhitespace == true ? inserted : inserted + " "
    return (spaced, spaced.count)
  }

  /// What a directory picked with `@` inserts to go on into it: `@`, its path and a `/`, which reads as the mention of
  /// its entries; nil for a path that would not read back as one (whitespace, an `@` or a `%` in it).
  public static func directoryMention(_ path: String) -> String? {
    path.contains(where: { $0.isWhitespace || $0 == "@" || $0 == "%" }) ? nil : "@\(path)/"
  }

  /// Whether `text` contains `query`, ignoring case; an empty query is in everything.
  public static func matches(_ text: String, _ query: String) -> Bool {
    query.isEmpty || text.lowercased().contains(query.lowercased())
  }

  /// The skills the picker offers for `query`, ignoring case: those whose name starts with it, then those whose name
  /// contains it, each in name order.
  public static func skills(_ skills: [ControlOutput.SessionSkill], query: String) -> [ControlOutput.SessionSkill] {
    let lower = query.lowercased()
    let starts = { (skill: ControlOutput.SessionSkill) in lower.isEmpty || skill.name.lowercased().hasPrefix(lower) }
    let byName = { (a: ControlOutput.SessionSkill, b: ControlOutput.SessionSkill) in a.name < b.name }
    let starting = skills.filter(starts).sorted(by: byName)
    let containing = skills.filter { !starts($0) && matches($0.name, query) }.sorted(by: byName)
    return starting + containing
  }

  /// The sessions `@` offers in `current`'s composer, in the picker's order: every unarchived session but `current`
  /// whose title as shown (`title`) contains `query`, those of `current`'s project first, then those of its workspace,
  /// then those of other workspaces, the most recently started first within each.
  public static func sessions(
    _ sessions: some Sequence<ControlOutput.Session>, current: ControlOutput.Session, query: String,
    title: (ControlOutput.Session) -> String
  ) -> [ControlOutput.Session] {
    func nearness(_ session: ControlOutput.Session) -> Int {
      if let project = current.projectId, session.projectId == project { return 0 }
      return session.workspaceId == current.workspaceId ? 1 : 2
    }
    return sessions.filter { session in
      session.id != current.id && session.status != .archived && matches(title(session), query)
    }.sorted { a, b in
      let (near, far) = (nearness(a), nearness(b))
      return near != far ? near < far : a.startedAt > b.startedAt
    }
  }

  /// One file or directory `@` offers: its path relative to the project's root, `/`-separated.
  public struct PathChoice: Equatable, Sendable {
    public var path: String
    public var directory: Bool

    public init(path: String, directory: Bool) {
      self.path = path
      self.directory = directory
    }
  }

  /// The directory part of a typed path (`src/ui` of `src/ui/Bu`, empty with no `/`) and the name part after it.
  public static func splitPath(_ query: String) -> (directory: String, name: String) {
    guard let slash = query.lastIndex(of: "/") else { return ("", query) }
    return (String(query[..<slash]), String(query[query.index(after: slash)...]))
  }

  /// The last part of a `/`-separated path.
  public static func baseName(_ path: String) -> String {
    path.split(separator: "/", omittingEmptySubsequences: false).last.map(String.init) ?? path
  }

  private static let segmentStart = 10
  private static let wordStart = 7
  private static let inName = 4
  private static let consecutive = 6

  /// What matching the character at `index` of `path` earns for where it is, the name starting at `nameStart`.
  private static func placeBonus(_ path: [Character], _ index: Int, _ nameStart: Int) -> Int {
    let before: Character = index == 0 ? "/" : path[index - 1]
    let here = path[index]
    var bonus = index >= nameStart ? inName : 0
    if before == "/" {
      bonus += segmentStart
    } else if "-_. ".contains(before) || (before.isLowercase && here.isUppercase) {
      bonus += wordStart
    }
    return bonus
  }

  /// How well `query` matches `path`, ignoring case: its characters in order anywhere along the path, across its
  /// directories; nil where they are not all there. Of the ways the characters can fall the best counts: matches at the
  /// start of a directory's or the file's name and of a word within a name, in the file's own name and in runs score
  /// higher, characters skipped between matches lower.
  public static func pathScore(_ path: String, query: String) -> Int? {
    let original = Array(path)
    let text = original.map { $0.lowercased().first ?? $0 }
    let wanted = query.map { $0.lowercased().first ?? $0 }
    if wanted.isEmpty { return 0 }
    var found = 0
    for character in text where found < wanted.count && character == wanted[found] { found += 1 }
    guard found == wanted.count else { return nil }
    let nameStart = (original.lastIndex(of: "/") ?? -1) + 1
    let none = Int.min / 4
    var matched = [Int](repeating: none, count: text.count)
    var reach = [Int](repeating: none, count: text.count)
    for i in wanted.indices {
      var nextMatched = [Int](repeating: none, count: text.count)
      var nextReach = [Int](repeating: none, count: text.count)
      for j in text.indices {
        if text[j] == wanted[i] {
          let from = i == 0 ? 0 : j == 0 ? none : max(matched[j - 1] + consecutive, reach[j - 1])
          if from > none { nextMatched[j] = from + placeBonus(original, j, nameStart) }
        }
        nextReach[j] = max(nextMatched[j], j == 0 ? none : nextReach[j - 1] - 1)
      }
      matched = nextMatched
      reach = nextReach
    }
    let best = matched.max() ?? none
    return best > none / 2 ? best : nil
  }

  /// The files and directories `@` offers for `query`, at most `limit`, each once: for a query with no name part (empty,
  /// or ending in `/`), the entries `listed` of the directory it names, directories first; otherwise every entry listed,
  /// project file found (`files`) and directory above a file found whose path the query matches (`pathScore`), the best
  /// match first, then the shorter path, then in path order.
  public static func paths(query: String, listed: [PathChoice], files: [String], limit: Int) -> [PathChoice] {
    var seen = Set<String>()
    var result: [PathChoice] = []
    func add(_ entry: PathChoice) {
      guard result.count < limit, seen.insert(entry.path).inserted else { return }
      result.append(entry)
    }
    if splitPath(query).name.isEmpty {
      for entry in listed where entry.directory { add(entry) }
      for entry in listed where !entry.directory { add(entry) }
      return result
    }
    var candidates: [String: PathChoice] = [:]
    var order: [String] = []
    func consider(_ entry: PathChoice) {
      guard candidates[entry.path] == nil else { return }
      candidates[entry.path] = entry
      order.append(entry.path)
    }
    for entry in listed { consider(entry) }
    for path in files {
      consider(PathChoice(path: path, directory: false))
      var index = path.startIndex
      while let slash = path[index...].firstIndex(of: "/") {
        consider(PathChoice(path: String(path[..<slash]), directory: true))
        index = path.index(after: slash)
      }
    }
    let scored = order.compactMap { path -> (PathChoice, Int)? in
      guard let entry = candidates[path], let score = pathScore(path, query: query) else { return nil }
      return (entry, score)
    }.sorted { a, b in
      if a.1 != b.1 { return a.1 > b.1 }
      if a.0.path.count != b.0.path.count { return a.0.path.count < b.0.path.count }
      return a.0.path < b.0.path
    }
    for (entry, _) in scored { add(entry) }
    return result
  }
}
