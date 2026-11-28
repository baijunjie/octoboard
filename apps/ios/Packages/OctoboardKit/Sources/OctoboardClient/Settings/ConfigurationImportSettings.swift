import Foundation
import OctoboardProtocol

/// One line of a Settings section's card in the import review: what applying the file would do to one setting, as the
/// desktop window's `ImportSettings` words it ("Settings in the review" in
/// `docs/product/configuration-export-and-import-dialogs.md`).
public enum ImportSettingLine: Hashable, Sendable {
  /// A switch the daemon holds.
  case toggle(DaemonSwitch, file: Bool, current: Bool)
  case keepAwakeWhen(file: ControlOutput.KeepAwakeWhen, current: ControlOutput.KeepAwakeWhen)
  /// The language, which the daemon holds, as a tag; `current` is the one shown now.
  case language(file: String, current: String?)
  /// The default clone directory. `foreign` is one written on another operating system, which cannot be used here
  /// (`file` is then nil) and is kept out; `use` is the box that takes the file's.
  case cloneDir(file: String?, current: String, foreign: Bool, use: Bool)
  /// The five git workflow settings, listed as one line.
  case gitWorkflow(changes: Bool)
  case theme(file: ClientSettings.Theme, current: ClientSettings.Theme)
  case markdownStyle(file: ClientSettings.MarkdownStyle, current: ClientSettings.MarkdownStyle)
  case terminalFontSize(file: Int, current: Int)
  /// The parts of the sorting that differ.
  case sorting([SortChange])

  public struct SortChange: Hashable, Sendable {
    public enum Part: String, Sendable { case sessions, activeProjects, inactiveProjects }
    public var part: Part
    /// The sort's raw value, the shared key of its name being `settings.sort.option.<value>`.
    public var file: String
    public var current: String
  }

  public enum Badge: Equatable, Sendable { case turnsOn, turnsOff, same, changes }

  /// What applying does to the setting: a switch turns on or off or stays; a value is set to the file's or stays.
  public var badge: Badge {
    switch self {
    case .toggle(_, let file, let current): file == current ? .same : (file ? .turnsOn : .turnsOff)
    case .keepAwakeWhen(let file, let current): file == current ? .same : .changes
    case .language(let file, let current): file == current ? .same : .changes
    case .cloneDir(let file, let current, let foreign, let use):
      foreign || file == nil || file == current || !use ? .same : .changes
    case .gitWorkflow(let changes): changes ? .changes : .same
    case .theme(let file, let current): file == current ? .same : .changes
    case .markdownStyle(let file, let current): file == current ? .same : .changes
    case .terminalFontSize(let file, let current): file == current ? .same : .changes
    case .sorting(let changes): changes.isEmpty ? .same : .changes
    }
  }
}

extension ImportReviewState {
  /// The lines of `section`'s card, in the order of that section's rows. A value only a client holds, and the language,
  /// has its line only when the file carries one this app can use; a switch, When to prevent sleep or the git workflow
  /// that the file does not carry within a section it does carry has its line all the same, badged as no change, since
  /// applying leaves it as it is, except a switch the inspecting daemon does not send (one released earlier in the
  /// generation, which lacks it), which has no line.
  public func lines(
    _ section: ControlInput.SettingsSection, document: JSONValue, held: ClientSettings, language: String?,
    offeredLanguages: Set<String>
  ) -> [ImportSettingLine] {
    let values = ClientSettingsDocument.values(in: document.member("settings"))
    let settings = inspection.settings
    func toggle(
      _ field: DaemonSwitch, _ file: KeyPath<ControlOutput.InspectedSettings, Bool>,
      _ current: KeyPath<ControlOutput.InspectedSettings, Bool>
    ) -> [ImportSettingLine] {
      settings.map { [.toggle(field, file: $0[keyPath: file], current: $0[keyPath: current])] } ?? []
    }
    switch section {
    case .general:
      var lines: [ImportSettingLine] = []
      if let tag = Self.documentLanguage(document), offeredLanguages.contains(tag) {
        // The one shown now is no value to compare with where the daemon holds none this build offers.
        lines.append(.language(file: tag, current: language.flatMap { offeredLanguages.contains($0) ? $0 : nil }))
      }
      lines += toggle(.resumeSessionsOnStart, \.resumeSessionsOnStart, \.currentResumeSessionsOnStart)
      lines += toggle(.keepAwake, \.keepAwake, \.currentKeepAwake)
      if let settings {
        lines.append(.keepAwakeWhen(file: settings.keepAwakeWhen, current: settings.currentKeepAwakeWhen))
      }
      lines += toggle(.autoCloseIdleShellTerminals, \.autoCloseIdleShellTerminals, \.currentAutoCloseIdleShellTerminals)
      if values.hasSorting {
        let order = held.sessionOrder
        var changes: [ImportSettingLine.SortChange] = []
        if let file = values.sessions, file != order.sessions {
          changes.append(.init(part: .sessions, file: file.rawValue, current: order.sessions.rawValue))
        }
        if let file = values.activeProjects, file != order.activeProjects {
          changes.append(.init(part: .activeProjects, file: file.rawValue, current: order.activeProjects.rawValue))
        }
        if let file = values.inactiveProjects, file != order.inactiveProjects {
          changes.append(.init(part: .inactiveProjects, file: file.rawValue, current: order.inactiveProjects.rawValue))
        }
        lines.append(.sorting(changes))
      }
      return lines
    case .appearance:
      var lines: [ImportSettingLine] = []
      if let theme = values.theme { lines.append(.theme(file: theme, current: held.theme)) }
      if let style = values.markdownStyle { lines.append(.markdownStyle(file: style, current: held.markdownStyle)) }
      if let size = values.terminalFontSize {
        lines.append(.terminalFontSize(file: size, current: held.terminalFontSize))
      }
      return lines
    case .agentBehavior:
      return toggle(.autoApproveSessionRequests, \.autoApproveSessionRequests, \.currentAutoApproveSessionRequests)
        + toggle(.autoApproveResumeRequests, \.autoApproveResumeRequests, \.currentAutoApproveResumeRequests)
        + toggle(.autoApproveBranchClaims, \.autoApproveBranchClaims, \.currentAutoApproveBranchClaims)
        + toggle(
          .autoApproveExtensionChanges, \.autoApproveExtensionChanges, \.currentAutoApproveExtensionChanges)
        + toggle(.autoApproveAccountSwitches, \.autoApproveAccountSwitches, \.currentAutoApproveAccountSwitches)
        + toggle(.autoApproveHandoffs, \.autoApproveHandoffs, \.currentAutoApproveHandoffs)
        + toggle(
          .autoApproveScheduledTaskChanges, \.autoApproveScheduledTaskChanges,
          \.currentAutoApproveScheduledTaskChanges)
        + toggle(.askQuestionsAsChoices, \.askQuestionsAsChoices, \.currentAskQuestionsAsChoices)
        + toggle(.keepSessionsInOwnProject, \.keepSessionsInOwnProject, \.currentKeepSessionsInOwnProject)
    case .git:
      guard let settings else { return [] }
      var lines: [ImportSettingLine] = []
      if settings.defaultCloneDir != nil || settings.foreignDefaultCloneDir {
        lines.append(
          .cloneDir(
            file: settings.defaultCloneDir, current: settings.currentDefaultCloneDir,
            foreign: settings.foreignDefaultCloneDir, use: useCloneDir))
      }
      lines += toggle(.autoPullRepositories, \.autoPullRepositories, \.currentAutoPullRepositories)
      lines.append(.gitWorkflow(changes: settings.gitWorkflow != settings.currentGitWorkflow))
      return lines
    case .cleanup:
      return toggle(
        .autoDeleteUnresumableArchives, \.autoDeleteUnresumableArchives, \.currentAutoDeleteUnresumableArchives)
    case .keyboardShortcuts, .unrecognized:
      return []
    }
  }
}

extension ImportReviewState {
  /// The language tag a document carries in its settings, which the daemon will apply: a file of version 4 or older
  /// goes through the daemon's upgrade from version 4, which makes its `agent_language` the language over the
  /// `interface_language` beside it.
  public static func documentLanguage(_ document: JSONValue) -> String? {
    let settings = document.member("settings")
    func text(_ key: String) -> String? {
      if case .string(let value)? = settings?.member(key) { return value }
      return nil
    }
    if case .number(let version)? = document.member("version"), version <= 4, let language = text("agent_language") {
      return language
    }
    return text("interface_language")
  }
}

extension JSONValue {
  /// The member `key` of an object value; nil for any other value or a missing member.
  public func member(_ key: String) -> JSONValue? {
    if case .object(let members) = self { return members[key] }
    return nil
  }
}
