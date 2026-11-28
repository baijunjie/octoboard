import Foundation
import OctoboardProtocol

/// The sections of Settings a remote client offers, in the order the desktop window's tabs list them, with the app's
/// own App lock before About. Left out: what belongs to a desktop shell (macOS privacy permissions, keyboard
/// shortcuts), and Access, which the daemon refuses to change from a remote client, like the desktop's remote window.
public enum SettingsSection: String, CaseIterable, Identifiable, Sendable {
  case general, appearance, agentBehavior, accounts, memory, extensions, git, trustedFolders, notifications, cleanup
  case configuration, updates, appLock, about

  public var id: String { rawValue }

  /// The section's name: a shared key, but for App lock, which only the app has.
  public var label: SettingsText {
    switch self {
    case .general: .shared("settings.section.general")
    case .appearance: .shared("settings.section.appearance")
    case .agentBehavior: .shared("settings.section.agentPermissions")
    case .accounts: .shared("settings.section.accounts")
    case .memory: .shared("settings.section.memory")
    case .extensions: .shared("settings.section.extensions")
    case .git: .shared("settings.section.git")
    case .trustedFolders: .shared("settings.section.trustedFolders")
    case .notifications: .shared("settings.section.notifications")
    case .cleanup: .shared("settings.section.cleanup")
    case .configuration: .shared("settings.section.configuration")
    case .updates: .shared("settings.section.updates")
    case .appLock: .app("settings.section.appLock")
    case .about: .shared("settings.section.about")
    }
  }

  /// The section's name in Settings' list of sections and as its screen's title, where the Skills, plugins and
  /// connectors section is named by a shorter one.
  public var listLabel: SettingsText {
    self == .extensions ? .shared("settings.section.extensions.menu") : label
  }

  /// Whether the section is listed for a daemon in `context`: Updates only where the daemon updates itself.
  public func isListed(_ context: SettingsSearchContext) -> Bool {
    switch self {
    case .updates: context.updatesItself
    default: true
    }
  }
}

/// A text of Settings: a shared or app-only key, with the arguments its message takes, each a text of its own (the
/// name of another control, worded in the language shown, or a literal).
public indirect enum SettingsText: Hashable, Sendable {
  case shared(String, [SettingsText] = [])
  case app(String, [SettingsText] = [])
  /// A literal, such as a command's placeholder, worded as it is.
  case verbatim(String)
}

/// What About says of the application's license and copyright, which its search descriptions are filled with.
public struct SettingsAbout: Sendable {
  public var license: String
  public var copyrightYear: String
  public var author: String

  public init(license: String, copyrightYear: String, author: String) {
    self.license = license
    self.copyrightYear = copyrightYear
    self.author = author
  }

  public static let unknown = SettingsAbout(license: "", copyrightYear: "", author: "")

  /// About's license description, which About shows and the search index matches alike.
  public var licenseDescription: SettingsText {
    .shared("settings.about.license.description", [.verbatim(license)])
  }

  /// About's copyright description, which About shows and the search index matches alike.
  public var copyrightDescription: SettingsText {
    .shared("settings.about.copyright.description", [.verbatim(copyrightYear), .verbatim(author)])
  }
}

/// What decides which rows a section shows, and what some of them say.
public struct SettingsSearchContext: Sendable {
  public var settings: ControlOutput.Settings?
  /// Whether the daemon's host can be held awake (`HostInfo.keep_awake`).
  public var keepAwake: Bool
  /// Whether the daemon updates itself (`snapshot.daemon_update` is not null).
  public var updatesItself: Bool
  public var about: SettingsAbout

  public init(
    settings: ControlOutput.Settings?, keepAwake: Bool, updatesItself: Bool, about: SettingsAbout = .unknown
  ) {
    self.settings = settings
    self.keepAwake = keepAwake
    self.updatesItself = updatesItself
    self.about = about
  }

  @MainActor
  public init(store: DeviceStore, about: SettingsAbout = .unknown) {
    self.init(
      settings: store.settings, keepAwake: store.host?.keepAwake == true, updatesItself: store.daemonUpdate != nil,
      about: about)
  }

  /// No daemon state and no About values: every row a section can show, as an index of ids.
  public static let none = SettingsSearchContext(
    settings: nil, keepAwake: false, updatesItself: false)
}

/// One thing a search can find in a section: a row, or a block of the section's own, found by its name, every wording
/// its description can take (so changing a value while searching never takes the row away), its group's heading and
/// its section's name. A list of the user's own data (the agents and their accounts, the trusted folders) is one
/// block, found as a whole. A section's views show a row by the same `id`.
public struct SettingsSearchEntry: Sendable {
  public var id: String
  public var label: SettingsText
  public var descriptions: [SettingsText]
  public var group: SettingsText?
  public var shown: @Sendable (SettingsSearchContext) -> Bool

  public init(
    _ id: String, _ label: SettingsText, _ descriptions: [SettingsText] = [], group: SettingsText? = nil,
    shown: @escaping @Sendable (SettingsSearchContext) -> Bool = { _ in true }
  ) {
    self.id = id
    self.label = label
    self.descriptions = descriptions
    self.group = group
    self.shown = shown
  }
}

/// What a search found: per listed section, the ids of its entries that match, and the groups they sit in.
public struct SettingsMatches: Equatable, Sendable {
  public var ids: [SettingsSection: Set<String>]
  public var groups: [SettingsSection: Set<SettingsText>]

  public func sections(in listed: [SettingsSection]) -> [SettingsSection] {
    listed.filter { !(ids[$0]?.isEmpty ?? true) }
  }
}

public enum SettingsSearch {
  /// The words of a query, folded for comparison: every one must be found in an entry's text for it to match.
  public static func words(_ query: String, locale: Locale) -> [String] {
    query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(with: locale)
      .split(whereSeparator: \.isWhitespace).map(String.init)
  }

  /// The entries of each section listed in `context` that are shown there and match every word of `words`, the texts
  /// worded by `text` and folded for `locale`.
  public static func matches(
    _ words: [String], context: SettingsSearchContext, locale: Locale, text: (SettingsText) -> String
  ) -> SettingsMatches {
    var ids: [SettingsSection: Set<String>] = [:]
    var groups: [SettingsSection: Set<SettingsText>] = [:]
    for section in SettingsSection.allCases where section.isListed(context) {
      for entry in index(section, context: context) where entry.shown(context) {
        let parts =
          [text(section.label), entry.group.map(text) ?? "", text(entry.label)] + entry.descriptions.map(text)
        let folded = parts.joined(separator: "\n").lowercased(with: locale)
        guard words.allSatisfy({ folded.contains($0) }) else { continue }
        ids[section, default: []].insert(entry.id)
        if let group = entry.group { groups[section, default: []].insert(group) }
      }
    }
    return SettingsMatches(ids: ids, groups: groups)
  }

  /// A switch the daemon holds, worded in both positions.
  static func daemonSwitch(
    _ field: DaemonSwitch, group: SettingsText? = nil,
    shown: @escaping @Sendable (SettingsSearchContext) -> Bool = { _ in true }
  ) -> SettingsSearchEntry {
    SettingsSearchEntry(
      field.rawValue, .shared(field.label), [.shared(field.descriptionOn), .shared(field.descriptionOff)],
      group: group, shown: shown)
  }

  static let startup = SettingsText.shared("settings.general.group.startup")
  static let power = SettingsText.shared("settings.general.group.power")
  static let terminals = SettingsText.shared("settings.general.group.terminals")
  static let sorting = SettingsText.shared("settings.sort.group")
  static let repository = SettingsText.shared("settings.git.group.repository")
  static let development = SettingsText.shared("settings.git.group.development")
  static let protection = SettingsText.shared("settings.git.group.protection")
  static let sessionsNotifications = SettingsText.shared("sidebar.sessions")
  static let scheduledTasksNotifications = SettingsText.shared("scheduledTasks.label")

  /// What a search can find in `section`, in the order the section shows it, captioned and worded for `context`.
  public static func index(_ section: SettingsSection, context: SettingsSearchContext = .none)
    -> [SettingsSearchEntry]
  {
    let ownBranch: @Sendable (SettingsSearchContext) -> Bool = {
      $0.settings?.gitWorkflow.development != .inPlace
    }
    switch section {
    case .general:
      return [
        SettingsSearchEntry(
          "language", .shared("settings.language.label"), [.shared("settings.language.sharedDescription")]),
        daemonSwitch(.resumeSessionsOnStart, group: startup),
        daemonSwitch(.keepAwake, group: power) { $0.keepAwake },
        SettingsSearchEntry(
          "keep_awake_when", .shared("settings.keepAwake.when.label"),
          [
            .shared("settings.keepAwake.when.description.always"),
            .shared("settings.keepAwake.when.description.working"),
          ], group: power
        ) { $0.keepAwake && $0.settings?.keepAwake == true },
        daemonSwitch(.autoCloseIdleShellTerminals, group: terminals),
      ]
        + ["sessions", "activeProjects", "inactiveProjects"].map { part in
          SettingsSearchEntry(
            "session-order.\(part)", .shared("settings.sort.\(part).label"),
            [.shared("settings.sort.\(part).description")], group: sorting)
        }
    case .appearance:
      return [
        SettingsSearchEntry("theme", .shared("settings.theme.label"), [.shared("settings.theme.description")]),
        SettingsSearchEntry(
          "markdown-style", .shared("settings.markdownStyle.label"), [.shared("settings.markdownStyle.description")]),
        SettingsSearchEntry(
          "terminal-font-size", .shared("settings.terminalFontSize.label"),
          [.app("settings.terminalFontSize.descriptionPhone")]),
        SettingsSearchEntry(
          "session-view", .app("settings.sessionView.label"), [.app("settings.sessionView.description")]),
      ]
    case .agentBehavior:
      return DaemonSwitch.agentBehavior.map { field in
        daemonSwitch(field)
      }
    case .accounts:
      return [.autoSelectAccount, .autoSwitchOnUsageLimit, .autoStartQuotaWindows].map { daemonSwitch($0) } + [
        SettingsSearchEntry("accounts.agents", .shared("settings.accounts.agents"))
      ]
    case .memory:
      return [
        daemonSwitch(.memoryEnabled),
        SettingsSearchEntry(
          "memory.leftBehind", .shared("settings.memory.leftBehind.title"),
          [.shared("settings.memory.leftBehind.description")]),
      ]
    case .extensions:
      // The library is one block, found by its tabs, actions and what its dialogs are about.
      return [
        SettingsSearchEntry(
          "extensions.library", .shared("settings.section.extensions"),
          [
            "settings.extensions.tab.skills", "settings.extensions.tab.plugins", "settings.extensions.tab.connectors",
            "settings.extensions.connector.newTitle", "settings.extensions.tab.marketplace",
            "settings.extensions.add.import", "settings.extensions.marketplace.add.title",
            "settings.extensions.group.addedMarketplaces", "settings.extensions.updates.all",
            "settings.extensions.group.support", "settings.extensions.support.skills",
            "settings.extensions.support.mcpServers", "settings.extensions.support.plugins",
            "settings.extensions.support.native.note", "settings.extensions.support.fallback.note",
            "settings.extensions.support.overridesYes.note", "settings.extensions.support.overridesNo.note",
            "settings.extensions.rules.button", "settings.extensions.autoUpdate.label",
          ].map { .shared($0) })
      ]
    case .git:
      return [
        SettingsSearchEntry(
          "clone-dir", .shared("settings.cloneDir.label"), [.shared("settings.cloneDir.description.gitUrl")],
          group: repository),
        daemonSwitch(.autoPullRepositories, group: repository),
        SettingsSearchEntry(
          "git_workflow.development", .shared("settings.gitWorkflow.development.label"),
          [
            .shared("settings.gitWorkflow.development.description.inPlaceWithPreparation"),
            .shared("settings.gitWorkflow.development.description.branch"),
            .shared("settings.gitWorkflow.development.description.worktree"),
          ], group: development),
        gitSwitch("squash_before_delivery", "settings.gitWorkflow.squash", group: development, shown: ownBranch),
        gitSwitch(
          "rebase_before_delivery", "settings.gitWorkflow.rebaseBeforeDelivery", group: development, shown: ownBranch),
        SettingsSearchEntry(
          "git_workflow.delivery", .shared("settings.gitWorkflow.delivery.label"),
          [.shared("settings.gitWorkflow.delivery.description")], group: development, shown: ownBranch),
        gitSwitch("revert_gate", "settings.gitWorkflow.revertGate", group: protection),
      ]
    case .trustedFolders:
      return [
        SettingsSearchEntry(
          "trusted-folders.list", .shared("settings.section.trustedFolders"), [.shared("settings.trusted.description")])
      ]
    case .notifications:
      return [
        SettingsSearchEntry("notifications", .shared("settings.notifications.label")),
        daemonSwitch(.notifySessionWaiting, group: sessionsNotifications),
      ]
        + [.notifyScheduledTaskFailed, .notifyScheduledTaskConditionNotMet, .notifyScheduledTaskStarted].map {
          daemonSwitch($0, group: scheduledTasksNotifications)
        }
    case .cleanup:
      return [
        daemonSwitch(.autoDeleteUnresumableArchives),
        SettingsSearchEntry(
          "cleanup.uninstall", .shared("settings.uninstall.row.label"), [.app("settings.uninstall.elsewhere.app")]),
      ]
    case .configuration:
      return [
        SettingsSearchEntry(
          "configuration.export", .shared("settings.configuration.export.label"),
          [.shared("settings.configuration.export.description")]),
        SettingsSearchEntry(
          "configuration.import", .shared("settings.configuration.import.label"),
          [.shared("settings.configuration.import.description")]),
      ]
    case .updates:
      return [
        SettingsSearchEntry("updates.version", .shared("settings.updates.status.label")),
        SettingsSearchEntry(
          "updates.autoCheck", .shared("settings.updates.autoCheck.label"),
          [
            .shared("settings.updates.autoCheck.description.remote.on"),
            .shared("settings.updates.autoCheck.description.remote.off"),
          ]),
        SettingsSearchEntry(
          "updates.channel", .shared("settings.updates.channel.label"),
          [.shared("settings.updates.channel.description")]),
      ]
    case .appLock:
      return [
        SettingsSearchEntry(
          "app-lock", .app("settings.appLock.label"),
          [.app("settings.appLock.description.on"), .app("settings.appLock.description.off")])
      ]
    case .about:
      return [
        SettingsSearchEntry("about.website", .shared("settings.about.website.label")),
        SettingsSearchEntry("about.repository", .shared("settings.about.repository.label")),
        SettingsSearchEntry("about.issues", .shared("settings.about.issues.label")),
        SettingsSearchEntry(
          "about.license", .shared("settings.about.license.label"),
          [context.about.licenseDescription]),
        SettingsSearchEntry(
          "about.copyright", .shared("settings.about.copyright.label"),
          [context.about.copyrightDescription]),
      ]
    }
  }

  static func gitSwitch(
    _ item: String, _ key: String, group: SettingsText,
    shown: @escaping @Sendable (SettingsSearchContext) -> Bool = { _ in true }
  ) -> SettingsSearchEntry {
    SettingsSearchEntry(
      "git_workflow.\(item)", .shared("\(key).label"),
      [.shared("\(key).description.on"), .shared("\(key).description.off")], group: group, shown: shown)
  }
}

/// The switches the daemon holds that Settings shows, by field (the `versions` path of each), with the copy the desktop
/// window's `booleanSettings.ts` gives each.
public enum DaemonSwitch: String, CaseIterable, Sendable {
  case resumeSessionsOnStart = "resume_sessions_on_start"
  case keepAwake = "keep_awake"
  case autoCloseIdleShellTerminals = "auto_close_idle_shell_terminals"
  case autoPullRepositories = "auto_pull_repositories"
  case autoDeleteUnresumableArchives = "auto_delete_unresumable_archives"
  case autoSelectAccount = "auto_select_account"
  case autoSwitchOnUsageLimit = "auto_switch_on_usage_limit"
  case autoStartQuotaWindows = "auto_start_quota_windows"
  case autoApproveSessionRequests = "auto_approve_session_requests"
  case autoApproveResumeRequests = "auto_approve_resume_requests"
  case autoApproveBranchClaims = "auto_approve_branch_claims"
  case autoApproveExtensionChanges = "auto_approve_extension_changes"
  case autoApproveAccountSwitches = "auto_approve_account_switches"
  case autoApproveHandoffs = "auto_approve_handoffs"
  case autoApproveScheduledTaskChanges = "auto_approve_scheduled_task_changes"
  case askQuestionsAsChoices = "ask_questions_as_choices"
  case keepSessionsInOwnProject = "keep_sessions_in_own_project"
  case memoryEnabled = "memory_enabled"
  case notifySessionWaiting = "notify_session_waiting"
  case notifyScheduledTaskFailed = "notify_scheduled_task_failed"
  case notifyScheduledTaskConditionNotMet = "notify_scheduled_task_condition_not_met"
  case notifyScheduledTaskStarted = "notify_scheduled_task_started"

  /// The switches of Settings' Agent behavior section, in the order of its rows.
  public static let agentBehavior: [DaemonSwitch] = [
    .autoApproveSessionRequests, .autoApproveResumeRequests, .autoApproveBranchClaims, .autoApproveExtensionChanges,
    .autoApproveAccountSwitches, .autoApproveHandoffs, .autoApproveScheduledTaskChanges, .askQuestionsAsChoices,
    .keepSessionsInOwnProject,
  ]

  /// The prefix of the switch's keys.
  private var stem: String {
    switch self {
    case .resumeSessionsOnStart: "settings.resumeOnStart"
    case .keepAwake: "settings.keepAwake"
    case .autoCloseIdleShellTerminals: "settings.closeIdleTerminals"
    case .autoPullRepositories: "settings.git.autoPull"
    case .autoDeleteUnresumableArchives: "settings.archiveCleanup"
    case .autoSelectAccount: "settings.autoSelect"
    case .autoSwitchOnUsageLimit: "settings.autoSwitch"
    case .autoStartQuotaWindows: "settings.startQuotaWindows"
    case .autoApproveSessionRequests: "settings.autoApproveSession"
    case .autoApproveResumeRequests: "settings.autoApproveResume"
    case .autoApproveBranchClaims: "settings.autoApproveClaims"
    case .autoApproveExtensionChanges: "settings.autoApproveExtensionChanges"
    case .autoApproveAccountSwitches: "settings.autoApproveAccountSwitches"
    case .autoApproveHandoffs: "settings.autoApproveHandoffs"
    case .autoApproveScheduledTaskChanges: "settings.autoApproveScheduledTaskChanges"
    case .askQuestionsAsChoices: "settings.askQuestionsAsChoices"
    case .keepSessionsInOwnProject: "settings.keepSessionsInOwnProject"
    case .memoryEnabled: "settings.memory.enabled"
    case .notifySessionWaiting: "settings.notifySessionWaiting"
    case .notifyScheduledTaskFailed: "settings.notifyScheduledTaskFailed"
    case .notifyScheduledTaskConditionNotMet: "settings.notifyScheduledTaskConditionNotMet"
    case .notifyScheduledTaskStarted: "settings.notifyScheduledTaskStarted"
    }
  }

  /// The two approvals worded as approvals rather than as on and off.
  private var descriptionStem: String {
    switch self {
    case .autoApproveSessionRequests, .autoApproveResumeRequests: "\(stem).approvalDescription"
    // A remote window words it without the agents' own memory, which `NativeMemory` names beside it.
    case .memoryEnabled: "\(stem).sharedDescription"
    default: "\(stem).description"
    }
  }

  public var label: String { "\(stem).label" }
  public var descriptionOn: String { "\(descriptionStem).on" }
  public var descriptionOff: String { "\(descriptionStem).off" }

  /// The help tip some switches carry: its accessible name and its text.
  public var help: (label: String, text: String)? {
    switch self {
    case .autoPullRepositories: ("settings.git.autoPull.help", "settings.git.autoPull.remoteCheck")
    case .autoStartQuotaWindows: ("settings.startQuotaWindows.help", "settings.startQuotaWindows.helpText")
    default: nil
    }
  }

  /// The switch's value in `settings`.
  public func value(_ settings: ControlOutput.Settings) -> Bool {
    switch self {
    case .resumeSessionsOnStart: settings.resumeSessionsOnStart
    case .keepAwake: settings.keepAwake
    case .autoCloseIdleShellTerminals: settings.autoCloseIdleShellTerminals
    case .autoPullRepositories: settings.autoPullRepositories
    case .autoDeleteUnresumableArchives: settings.autoDeleteUnresumableArchives
    case .autoSelectAccount: settings.autoSelectAccount
    case .autoSwitchOnUsageLimit: settings.autoSwitchOnUsageLimit
    case .autoStartQuotaWindows: settings.autoStartQuotaWindows
    case .autoApproveSessionRequests: settings.autoApproveSessionRequests
    case .autoApproveResumeRequests: settings.autoApproveResumeRequests
    case .autoApproveBranchClaims: settings.autoApproveBranchClaims
    case .autoApproveExtensionChanges: settings.autoApproveExtensionChanges
    case .autoApproveAccountSwitches: settings.autoApproveAccountSwitches
    case .autoApproveHandoffs: settings.autoApproveHandoffs
    case .autoApproveScheduledTaskChanges: settings.autoApproveScheduledTaskChanges
    case .askQuestionsAsChoices: settings.askQuestionsAsChoices
    case .keepSessionsInOwnProject: settings.keepSessionsInOwnProject
    case .memoryEnabled: settings.memoryEnabled
    case .notifySessionWaiting: settings.notifySessionWaiting
    case .notifyScheduledTaskFailed: settings.notifyScheduledTaskFailed
    case .notifyScheduledTaskConditionNotMet: settings.notifyScheduledTaskConditionNotMet
    case .notifyScheduledTaskStarted: settings.notifyScheduledTaskStarted
    }
  }

  /// The write that sets the switch to `value`.
  public func change(_ value: Bool) -> ControlInput.RequestBody.UpdateSettings {
    var changes = ControlInput.RequestBody.UpdateSettings()
    switch self {
    case .resumeSessionsOnStart: changes.resumeSessionsOnStart = value
    case .keepAwake: changes.keepAwake = value
    case .autoCloseIdleShellTerminals: changes.autoCloseIdleShellTerminals = value
    case .autoPullRepositories: changes.autoPullRepositories = value
    case .autoDeleteUnresumableArchives: changes.autoDeleteUnresumableArchives = value
    case .autoSelectAccount: changes.autoSelectAccount = value
    case .autoSwitchOnUsageLimit: changes.autoSwitchOnUsageLimit = value
    case .autoStartQuotaWindows: changes.autoStartQuotaWindows = value
    case .autoApproveSessionRequests: changes.autoApproveSessionRequests = value
    case .autoApproveResumeRequests: changes.autoApproveResumeRequests = value
    case .autoApproveBranchClaims: changes.autoApproveBranchClaims = value
    case .autoApproveExtensionChanges: changes.autoApproveExtensionChanges = value
    case .autoApproveAccountSwitches: changes.autoApproveAccountSwitches = value
    case .autoApproveHandoffs: changes.autoApproveHandoffs = value
    case .autoApproveScheduledTaskChanges: changes.autoApproveScheduledTaskChanges = value
    case .askQuestionsAsChoices: changes.askQuestionsAsChoices = value
    case .keepSessionsInOwnProject: changes.keepSessionsInOwnProject = value
    case .memoryEnabled: changes.memoryEnabled = value
    case .notifySessionWaiting: changes.notifySessionWaiting = value
    case .notifyScheduledTaskFailed: changes.notifyScheduledTaskFailed = value
    case .notifyScheduledTaskConditionNotMet: changes.notifyScheduledTaskConditionNotMet = value
    case .notifyScheduledTaskStarted: changes.notifyScheduledTaskStarted = value
    }
    return changes
  }
}
