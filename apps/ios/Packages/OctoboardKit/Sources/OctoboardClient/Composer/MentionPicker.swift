import Foundation
import Observation
import OctoboardProtocol

/// The picker a session's composer opens as a mention is typed (`docs/product/composer-mentions-and-skills.md`): the
/// mention at the caret, the one closed by hand, the files and directories asked of the daemon for an `@` mention, and
/// the agent's skills for a skill mention. What it offers is built from them with the sessions the device knows
/// (`options`).
@MainActor
@Observable
public final class MentionPicker {
  /// A browse request and its outcome; nil for one a newer request in its slot replaced.
  public typealias Browse =
    @MainActor (ControlInput.BrowseBody, _ slot: String) async -> Result<ControlOutput.Event, BrowseFailure>?

  /// How long the picker waits after the last keystroke before it asks the daemon for files.
  public static let debounce = Duration.milliseconds(150)
  /// The most files and directories, and the most sessions, listed at once.
  public static let pathLimit = 30
  public static let sessionLimit = 30

  /// Where what a list stands on is: being looked for, found, or failed.
  public enum Phase: Equatable, Sendable {
    case loading
    case loaded
    case failed
  }

  /// One choice offered: what picking it inserts in place of what was typed, and what its row shows.
  public struct Option: Equatable, Sendable, Identifiable {
    public enum Kind: Equatable, Sendable {
      case file
      case directory
      case session
      case skill
    }

    public var id: String
    public var kind: Kind
    /// A chip's marker for a file, a session, and a directory the picker cannot go on into; text for a skill and for a
    /// directory, whose `@` path ending in `/` keeps the mention going.
    public var inserted: String
    public var label: String
    public var detail: String?
    /// The directory walked into, offered as itself: not one of its entries, so the files' note does not count it, and
    /// its row's note says it is the folder itself.
    public var walked = false
    /// The sheet can browse even a path containing spaces without putting it into the field.
    public var folderQuery: String?
  }

  /// The browse requests of `client`, as the picker reads its files.
  public static func browse(_ client: DeviceClient) -> Browse {
    { body, slot in await client.fetch(body, slot: slot) }
  }

  public let session: String
  /// The original word at the caret, retained while focus is in the sheet.
  public private(set) var token: Mentions.Token?
  /// A sheet search is independent of the word the editor will replace.
  public private(set) var searchQuery: String?
  /// Where the mention Escape (or Close) dismissed starts, until another is begun.
  private var dismissed: Int?
  public private(set) var pathPhase: Phase = .loading
  public private(set) var pathChoices: [Mentions.PathChoice] = []
  /// The directory a query ending in `/` names, where the daemon listed it, so the picker can offer that directory
  /// itself; held, as `pathChoices` are, while the next answer is out.
  public private(set) var pathDirectory: String?
  public private(set) var skillPhase: Phase = .loading
  public private(set) var skills: [ControlOutput.SessionSkill] = []

  /// The project's files as one search found them while the picker is open: all of them where `complete`.
  @ObservationIgnored private var files: (project: String, paths: [String], complete: Bool)?
  @ObservationIgnored private var pathTask: Task<Void, Never>?
  @ObservationIgnored private var skillTask: Task<Void, Never>?
  /// What the last path read was for, so the same query is not asked again as the caret moves within its word.
  @ObservationIgnored private var pathsAsked: (project: String, query: String)?

  /// Waits out the debounce; a test moves it by hand.
  @ObservationIgnored private let sleep: @Sendable (Duration) async -> Void

  public init(session: String, sleep: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) })
  {
    self.session = session
    self.sleep = sleep
  }

  /// Whether the picker shows: a mention is being typed, it was not dismissed, and nothing is being sent.
  public func isOpen(sending: Bool) -> Bool {
    guard let token, !sending else { return false }
    return token.start != dismissed
  }

  /// Reads the mention at `caret` of `text`, the editor's (`focused` with nothing selected; nil otherwise), for an agent
  /// that names skills by `skill`, and asks for what it needs: the files of `project` for an `@` mention (none for a
  /// console session), a short wait after the last keystroke; the skills once each time the skill picker opens.
  public func sync(
    text: String, caret: Int?, skill: ControlOutput.SkillMention?, project: String?, browse: @escaping Browse,
    request: @escaping SessionComposer.Request
  ) {
    let next = caret.flatMap { Mentions.token(in: text, caret: $0, skill: skill) }
    let previous = token
    if next?.start != previous?.start || next?.skillPrefix != previous?.skillPrefix { dismissed = nil }
    if next != previous { token = next }
    guard let next else {
      close()
      return
    }
    if next.skillPrefix != nil {
      cancelPaths()
      if previous?.skillPrefix == nil || previous?.start != next.start { loadSkills(request: request) }
    } else {
      skillTask?.cancel()
      if let project { askPaths(project: project, query: next.query, browse: browse) }
    }
  }

  /// Filter in the sheet without parsing the query as editor text or moving the original token's bounds.
  public func search(_ query: String, project: String?, browse: @escaping Browse) {
    guard let token, query != (searchQuery ?? token.query) else { return }
    searchQuery = query
    if token.skillPrefix == nil, let project {
      // Old rows must not be actionable after entering a different directory.
      pathChoices = []
      pathDirectory = nil
      askPaths(project: project, query: query, browse: browse)
    }
  }

  /// Dismisses the mention being typed, until another is begun (Escape, the picker's Close).
  public func dismiss() {
    dismissed = token?.start
  }

  /// Forgets the mention and what was found for it, as the editor loses focus or the picker's mention ends.
  public func close() {
    token = nil
    searchQuery = nil
    pathChoices = []
    pathDirectory = nil
    cancelPaths()
    files = nil
    skillTask?.cancel()
  }

  /// Asks again for what the open picker shows, after a new connection.
  public func reconnected(
    project: String?, browse: @escaping Browse, request: @escaping SessionComposer.Request
  ) {
    guard let token else { return }
    if token.skillPrefix != nil {
      loadSkills(request: request)
    } else if let project {
      pathsAsked = nil
      files = nil
      askPaths(project: project, query: searchQuery ?? token.query, browse: browse)
    }
  }

  /// What picking `option` makes of `draft`, whose editor text (`ComposerDraft.fieldText`) the mention being typed was
  /// read from: the draft with the choice in place of the mention, and where the caret goes in the editor's text, in
  /// characters (a chip one); nil while no mention is being typed.
  public func applying(_ option: Option, to draft: String) -> (draft: String, caret: Int)? {
    guard let token else { return nil }
    let characters = Array(ComposerDraft.fieldText(of: draft))
    guard token.start <= token.end, token.end <= characters.count else { return nil }
    let after = String(characters[token.end...])
    let replaced = Mentions.replacement(option.inserted, after: after[...])
    // The field text keeps each chip as one character; the choice's own marker becomes one too.
    let field = String(characters[..<token.start]) + ComposerDraft.fieldText(of: replaced.text) + after
    let tokens = ComposerDraft.tokens(in: draft)
    let before = characters[..<token.start].filter { $0 == ComposerDraft.chipCharacter }.count
    // The choice's own chip, if it is one, sits among the draft's chips after those before the mention.
    let inserted = ComposerDraft.tokens(in: replaced.text)
    let all = Array(tokens[..<before]) + inserted + Array(tokens[before...])
    let written = ComposerDraft.draft(ofField: field, tokens: all)
    return (written, token.start + ComposerDraft.fieldText(of: replaced.text).count)
  }

  /// What the picker offers for the mention being typed: the matching skills, written with the token's prefix, for a
  /// skill mention; for an `@` mention, the sessions `Mentions.sessions` offers among `sessions` for `current`, by
  /// `title`, each with where it is (`location`), then the files and directories found, led, for a query ending in `/`
  /// that names a listed directory, by that directory itself, which picking makes a chip of rather than going on into.
  public func options(
    sessions: some Sequence<ControlOutput.Session>, current: ControlOutput.Session,
    title: (ControlOutput.Session) -> String, location: (ControlOutput.Session) -> String?
  ) -> [Option] {
    guard let token else { return [] }
    let query = searchQuery ?? token.query
    if let prefix = token.skillPrefix {
      return Mentions.skills(skills, query: query).map { skill in
        Option(
          id: "skill:\(skill.name)", kind: .skill, inserted: prefix + skill.name, label: prefix + skill.name,
          detail: skill.description)
      }
    }
    let offered = Mentions.sessions(sessions, current: current, query: query, title: title)
      .prefix(Self.sessionLimit)
    var options = offered.map { other in
      // The chip shows the title; the agent is sent the id alone, which Octoboard's session tools take.
      let chip = ComposerToken.Mention(kind: .session, label: title(other), content: other.id)
      return Option(
        id: "session:\(other.id)", kind: .session, inserted: ComposerDraft.marker(.mention(chip)),
        label: title(other), detail: location(other))
    }
    // The directory walked into, offered first to be picked as itself, only for the query it was listed for. A path
    // whose wire form would read otherwise (a typed `%` escape) is not offered, as such an entry is not walked into. It
    // counts toward the files' limit.
    let walked = Mentions.splitPath(query)
    let here =
      walked.name.isEmpty && pathDirectory != nil && pathDirectory == walked.directory
      && FilePaths.displayed(walked.directory) == walked.directory
    if here {
      let chip = ComposerToken.Mention(
        kind: .directory, label: Mentions.baseName(walked.directory),
        content: ComposerDraft.pastedPath(walked.directory))
      options.append(
        Option(
          id: "here:\(walked.directory)", kind: .directory, inserted: ComposerDraft.marker(.mention(chip)),
          label: walked.directory + "/", walked: true))
    }
    options += pathChoices.prefix(here ? Self.pathLimit - 1 : Self.pathLimit).map { choice -> Option in
      let shown = FilePaths.displayed(choice.path)
      // A directory goes in as the mention of its entries where its path reads back as the one the daemon lists;
      // anything else as a chip, its path quoted where it holds whitespace, as an agent splits a bare one there.
      let into = choice.directory && shown == choice.path ? Mentions.directoryMention(shown) : nil
      let chip = ComposerToken.Mention(
        kind: choice.directory ? .directory : .file, label: Mentions.baseName(shown),
        content: ComposerDraft.pastedPath(shown))
      return Option(
        id: "path:\(choice.path)", kind: choice.directory ? .directory : .file,
        inserted: into ?? ComposerDraft.marker(.mention(chip)), label: shown,
        folderQuery: choice.directory && shown == choice.path ? shown + "/" : nil)
    }
    return options
  }

  // MARK: - Reading what the picker lists

  private func cancelPaths() {
    pathTask?.cancel()
    pathTask = nil
    pathsAsked = nil
  }

  /// Asks for the files and directories `@` offers in `project` for `query`, after `debounce`: the listing of the
  /// directory the query names; for a query with a name part, the project's files too, searched for once while the
  /// picker stays open, and where that search could not reach them all, a file-name search for the name part as well. A
  /// directory that cannot be listed (one still being typed) lists nothing; a failed file search is a failure. A query
  /// ending in `/` whose directory was listed records it (`pathDirectory`). What was found last stays while the next
  /// answer is out.
  private func askPaths(project: String, query: String, browse: @escaping Browse) {
    if let asked = pathsAsked, asked.project == project, asked.query == query { return }
    pathsAsked = (project, query)
    pathTask?.cancel()
    pathPhase = .loading
    let sleep = sleep
    pathTask = Task { [weak self] in
      await sleep(Self.debounce)
      guard !Task.isCancelled, let self else { return }
      let (directory, name) = Mentions.splitPath(query)
      let slot = "mention:\(project)"
      var listed: [Mentions.PathChoice] = []
      var listedDirectory: String?
      if case .success(.projectDir(let reply)) = await browse(FilesRequests.list(project, path: directory), slot),
        reply.project == project
      {
        listed = DirectoryListing(directory: directory, entries: reply.entries, complete: reply.complete).nodes.map {
          Mentions.PathChoice(path: $0.path, directory: $0.isFolder)
        }
        if !directory.isEmpty, name.isEmpty { listedDirectory = directory }
      }
      if Task.isCancelled { return }
      var found: [String] = []
      if !name.isEmpty {
        var held = files?.project == project ? files : nil
        if held == nil {
          switch await browse(FilesRequests.searchFiles(project, query: "", includeIgnored: false), slot) {
          case .success(.projectFileMatches(let reply)) where reply.project == project:
            held = (project, reply.paths, reply.complete)
            files = held
          case .failure:
            if !Task.isCancelled { fail() }
            return
          default:
            return
          }
        }
        guard let held, !Task.isCancelled else { return }
        found = held.paths
        if !held.complete {
          switch await browse(FilesRequests.searchFiles(project, query: name, includeIgnored: false), slot) {
          case .success(.projectFileMatches(let reply)) where reply.project == project && reply.query == name:
            found += reply.paths
          case .failure:
            if !Task.isCancelled { fail() }
            return
          default:
            break
          }
        }
      }
      if Task.isCancelled { return }
      pathChoices = Mentions.paths(query: query, listed: listed, files: found, limit: Self.pathLimit)
      pathDirectory = listedDirectory
      pathPhase = .loaded
    }
  }

  private func fail() {
    pathChoices = []
    pathDirectory = nil
    pathPhase = .failed
  }

  /// Asks the daemon for the agent's skills (`list_session_skills`): what the previous opening listed stays while the
  /// answer is out; any failure, a timeout included, reads as "could not be listed".
  private func loadSkills(request: @escaping SessionComposer.Request) {
    skillTask?.cancel()
    skillPhase = .loading
    let session = session
    skillTask = Task { [weak self] in
      let outcome: Result<[ControlOutput.SessionSkill], RequestError>
      do throws(RequestError) {
        let reply = try await request(.listSessionSkills(.init(session: session)))
        guard case .sessionSkillsListed(let listed) = reply, listed.session == session else { return }
        outcome = .success(listed.skills)
      } catch {
        outcome = .failure(error)
      }
      guard let self, !Task.isCancelled else { return }
      switch outcome {
      case .success(let listed):
        skills = listed
        skillPhase = .loaded
      case .failure:
        skills = []
        skillPhase = .failed
      }
    }
  }
}
