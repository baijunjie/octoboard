import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias C = ConfigurationFixtures

private func twoProjects() throws -> ImportReviewState.Inspection {
  try C.inspection(
    consoles: [
      C.console(
        "Work",
        projects: [
          C.project(
            "api", offers: C.offers(exported: "/old/api", defaultClone: "/clones/api"), default: "exported_path"),
          C.project(
            "web", path: "web", offers: C.offers(clone: "/clones/web"), default: "clone", remote: "git@h:web.git"),
          C.project("gone", offers: [:], default: nil),
        ])
    ])
}

@Suite struct ImportReviewProjectsTests {
  @Test func everyProjectStartsOnTheChoiceTheDaemonPreselectedAndIsLeftOutWhereItOfferedNone() throws {
    let review = ImportReviewState(try twoProjects())
    #expect(review.projects[0].map(\.placement) == [.exportedPath, .clone, .skip])
    #expect(review.isNotFound(console: 0, project: 2))
    #expect(!review.isNotFound(console: 0, project: 0))
  }

  @Test func aProjectOffersOnlyWhatItsStateAllowsAndAlwaysAnotherDirectoryAndLeavingItOut() throws {
    let review = ImportReviewState(try twoProjects())
    #expect(review.placements(console: 0, project: 0) == [.exportedPath, .defaultCloneDir, .directory, .skip])
    #expect(review.placements(console: 0, project: 1) == [.clone, .directory, .skip])
    #expect(review.placements(console: 0, project: 2) == [.directory, .skip])
  }

  @Test func aChoiceOfAnOfferedPlacementSendsItAndTheOthersAreLeftOut() throws {
    var review = ImportReviewState(try twoProjects())
    review.choose(.defaultCloneDir, console: 0, project: 0)
    review.choose(.directory, console: 0, project: 2)
    review.projects[0][2].directory = "  ~/code/gone "
    let resolutions = review.resolutions
    #expect(resolutions.count == 3)
    #expect(resolutions[0].choice == .defaultCloneDir)
    #expect(resolutions[1].choice == .clone)
    #expect(resolutions[2].project == 2)
    #expect(resolutions[2].choice == .directory(.init(path: "~/code/gone")))
    review.choose(.skip, console: 0, project: 0)
    #expect(review.resolutions.map(\.project) == [1, 2])
  }

  @Test func theButtonsThatSetEveryProjectReachOnlyTheProjectsThatOfferTheChoice() throws {
    var review = ImportReviewState(try twoProjects())
    #expect(review.available(.exportedPath) == 1)
    #expect(review.available(.defaultCloneDir) == 1)
    #expect(review.available(.clone) == 1)
    #expect(review.available(.skip) == 3)
    review.chooseForAll(.clone)
    #expect(review.projects[0].map(\.placement) == [.exportedPath, .clone, .skip])
    #expect(review.projects[0][1].chosen && !review.projects[0][0].chosen)
    review.chooseForAll(.skip)
    #expect(review.projects[0].map(\.placement) == [.skip, .skip, .skip])
    #expect(review.resolutions.isEmpty)
  }

  @Test func aTypedDirectoryIsJudgedByTheHostsPathStyle() {
    #expect(ImportReviewState.problem("", windows: false) == .empty)
    #expect(ImportReviewState.problem("code", windows: false) == .notAbsolute)
    #expect(ImportReviewState.problem("~", windows: false) == .notAbsolute)
    #expect(ImportReviewState.problem("~/code", windows: false) == nil)
    #expect(ImportReviewState.problem("/srv/code", windows: false) == nil)
    #expect(ImportReviewState.problem("C:\\code", windows: false) == .notAbsolute)
    #expect(ImportReviewState.problem("C:\\code", windows: true) == nil)
  }

  @Test func aDirectoryTheDaemonWouldRefuseStopsTheImport() throws {
    var review = ImportReviewState(try twoProjects())
    #expect(!review.hasProjectProblem(windows: false))
    review.choose(.directory, console: 0, project: 2)
    #expect(review.problem(console: 0, project: 2, windows: false) == .empty)
    #expect(review.hasProjectProblem(windows: false))
    review.projects[0][2].directory = "relative/dir"
    #expect(review.problem(console: 0, project: 2, windows: false) == .notAbsolute)
    review.projects[0][2].directory = "/abs"
    #expect(!review.hasProjectProblem(windows: false))
    // A directory typed and then another choice made is not judged.
    review.projects[0][2].directory = "bad"
    review.choose(.skip, console: 0, project: 2)
    #expect(!review.hasProjectProblem(windows: false))
  }
}

@Suite struct ImportReviewCloneDirTests {
  private func inspection() throws -> ImportReviewState.Inspection {
    let underDocument: ProtocolFixtures.Fields = [
      "offers": C.offers(defaultClone: "/doc/api"), "default": "default_clone_dir",
    ]
    return try C.inspection(
      consoles: [
        C.console(
          "Work",
          projects: [
            C.project(
              "api", offers: C.offers(defaultClone: "/mine/api"), default: "default_clone_dir",
              inDocument: underDocument),
            C.project("lib", offers: C.offers(defaultClone: "/mine/lib"), default: "default_clone_dir"),
          ])
      ], sections: ["git"], settings: C.settings(["default_clone_dir": "/doc"]))
  }

  @Test func theOffersFollowTheDocumentsCloneDirectoryOnlyWhileItIsTakenWithTheGitSection() throws {
    var review = ImportReviewState(try inspection())
    #expect(review.offered(.defaultCloneDir, console: 0, project: 0) == "/mine/api")
    review.checked[.settings] = true
    #expect(review.takesDocumentCloneDir)
    #expect(review.offered(.defaultCloneDir, console: 0, project: 0) == "/doc/api")
    // A project the document gives no second set for is as it was.
    #expect(review.offered(.defaultCloneDir, console: 0, project: 1) == "/mine/lib")
    review.useCloneDir = false
    #expect(review.offered(.defaultCloneDir, console: 0, project: 0) == "/mine/api")
    review.useCloneDir = true
    review.sectionsChecked.remove(.git)
    #expect(!review.takesDocumentCloneDir)
  }

  @Test func aRowTheUserNeverTouchedMovesWithTheOffersAndOneChosenKeepsItsChoiceWhileOffered() throws {
    var review = ImportReviewState(try inspection())
    review.choose(.defaultCloneDir, console: 0, project: 1)
    review.choose(.skip, console: 0, project: 0)
    review.checked[.settings] = true
    review.followOffers()
    #expect(review.projects[0][0].placement == .skip)
    #expect(review.projects[0][1].placement == .defaultCloneDir)
    // A row never touched follows the new preselection.
    var fresh = ImportReviewState(try inspection())
    fresh.projects[0][0].placement = .exportedPath
    fresh.followOffers()
    #expect(fresh.projects[0][0].placement == .defaultCloneDir)
  }

  @Test func aChosenChoiceNoLongerOfferedGoesToTheNewPreselection() throws {
    var review = ImportReviewState(try inspection())
    review.choose(.clone, console: 0, project: 0)
    review.followOffers()
    #expect(review.projects[0][0].placement == .defaultCloneDir)
  }
}

@Suite struct ImportReviewPartsTests {
  @Test func aFileOfOneRegionHasNoCheckboxAndImportsThatRegion() throws {
    let review = ImportReviewState(try C.inspection(consoles: [C.console("W", projects: [])]))
    #expect(review.carriedParts == [.consoles])
    #expect(review.importedParts == [.consoles])
    var settingsOnly = ImportReviewState(
      try C.inspection(sections: ["general"], settings: C.settings()))
    #expect(settingsOnly.carriedParts == [.settings])
    // Settings are checked on to import the one part the file carries.
    settingsOnly.checked[.settings] = false
    #expect(settingsOnly.importedParts == [.settings])
    #expect(settingsOnly.importedSections == [.general])
  }

  @Test func theConsolesAreCheckedTheSettingsAreNotAndTheAccountsAreCheckedWhenTheyBringSomething() throws {
    let accounts = C.accounts(agents: [C.agent(accounts: [C.account("work")])])
    let review = ImportReviewState(
      try C.inspection(
        consoles: [C.console("W", projects: [])], sections: ["general", "git"], settings: C.settings(),
        accounts: accounts))
    #expect(review.carriedParts == [.consoles, .settings, .accounts])
    #expect(review.importedParts == [.consoles, .accounts])
    #expect(review.importedSections.isEmpty)
    let onlySwitches = ImportReviewState(
      try C.inspection(
        consoles: [C.console("W", projects: [])], accounts: C.accounts(settings: C.agentSettings())))
    #expect(onlySwitches.checked[.accounts] == false)
    #expect(onlySwitches.importedParts == [.consoles])
    let tagged = ImportReviewState(
      try C.inspection(accounts: C.accounts(settings: C.agentSettings(tags: ["claude": ["a"]]))))
    #expect(tagged.carriedParts == [.accounts])
  }

  @Test func theSectionsAreTheOnesCarriedThatAreCheckedAndTheSettingsAreImportedOnce() throws {
    var review = ImportReviewState(
      try C.inspection(
        consoles: [C.console("W", projects: [])], sections: ["cleanup", "general", "keyboard_shortcuts", "future"],
        settings: C.settings()))
    // The phone has no keyboard shortcuts and a section it does not know is drawn nowhere and applied never.
    #expect(review.carriedSections == [.general, .cleanup])
    #expect(review.importedSections.isEmpty)
    review.checked[.settings] = true
    #expect(review.importedSections == [.general, .cleanup])
    review.sectionsChecked.remove(.general)
    #expect(review.importedSections == [.cleanup])
    review.sectionsChecked.remove(.cleanup)
    #expect(review.importedSections.isEmpty)
    #expect(!review.nothingToImport)
    review.checked[.consoles] = false
    #expect(review.nothingToImport)
  }

  @Test func aFileWithNothingInItStillCarriesItsEmptyConsoles() throws {
    let review = ImportReviewState(try C.inspection())
    #expect(review.carriedParts == [.consoles])
  }
}

@Suite struct ImportReviewAccountsTests {
  private func inspection(extra: [ProtocolFixtures.Fields] = []) throws -> ImportReviewState.Inspection {
    let agent = C.agent(
      accounts: [
        C.account("work"), C.account("main", status: "existing"),
        C.account("busy", status: "directory_in_use", inUseBy: "Default"),
        C.account(
          "dup", status: "invalid", error: ["code": "account_name_taken", "params": ["name": "dup"], "message": "m"]),
        C.account(
          "bad", status: "invalid",
          error: ["code": "directory_not_absolute", "params": ProtocolFixtures.Fields(), "message": "m"]),
      ] + extra)
    return try C.inspection(
      consoles: [
        C.console(
          "W",
          projects: [
            C.project(
              "p", offers: C.offers(exported: "/p"), default: "exported_path",
              fallbacks: [C.fallback("work"), C.fallback("Other")])
          ],
          fallbacks: [C.fallback("WORK")])
      ], accounts: C.accounts(agents: [agent]))
  }

  @Test func anAccountThatCanBeCreatedIsCreatedAndOneThatCannotIsLeftOut() throws {
    let review = ImportReviewState(try inspection())
    #expect(review.accounts[0].map(\.choice) == [.create, .create, .leaveOut, .leaveOut, .leaveOut])
  }

  @Test func theChoicesFollowTheStatusAndAnAccountWhoseNameIsTheProblemCanOnlyBeLeftOut() throws {
    let accounts = try #require(try inspection().accounts).agents[0].accounts
    #expect(ImportReviewState.choices(for: accounts[0]) == [.create, .leaveOut])
    #expect(ImportReviewState.choices(for: accounts[1]).isEmpty)
    #expect(ImportReviewState.choices(for: accounts[2]) == [.directory, .leaveOut])
    #expect(ImportReviewState.choices(for: accounts[3]) == [.leaveOut])
    #expect(ImportReviewState.choices(for: accounts[4]) == [.directory, .leaveOut])
    #expect(ImportReviewState.hasNameProblem(accounts[3]))
    #expect(!ImportReviewState.hasNameProblem(accounts[4]))
  }

  @Test func theResolutionsAreOnlyOfAccountsMovedOrLeftOutOfAnImportedAgent() throws {
    var review = ImportReviewState(try inspection())
    // The three that cannot be created as they are start left out, and are sent so.
    #expect(review.accountResolutions.map(\.account) == [2, 3, 4])
    review.accounts[0][0].choice = .leaveOut
    review.accounts[0][2].choice = .directory
    review.accounts[0][2].directory = " ~/.other "
    let resolutions = review.accountResolutions
    #expect(resolutions.map(\.account) == [0, 2, 3, 4])
    #expect(resolutions[0].leaveOut == true)
    #expect(resolutions[1].directory == "~/.other")
    // An existing account is used as it is; an agent left out sends nothing.
    review.accounts[0][1].choice = .leaveOut
    #expect(review.accountResolutions.map(\.account) == [0, 2, 3, 4])
    review.setImported(agent: "claude", false)
    #expect(review.accountResolutions.isEmpty)
    #expect(review.importedAgents.isEmpty)
  }

  @Test func aDirectoryTypedForAnAccountThatWouldBeCreatedIsJudgedUnlessItsAgentIsLeftOut() throws {
    var review = ImportReviewState(try inspection())
    review.accounts[0][2].choice = .directory
    #expect(review.hasAccountProblem(windows: false))
    review.accounts[0][2].directory = "~/.fine"
    #expect(!review.hasAccountProblem(windows: false))
    review.accounts[0][2].directory = "bad"
    review.setImported(agent: "claude", false)
    #expect(!review.hasAccountProblem(windows: false))
  }

  @Test func anAccountReferenceBindsToWhatTheImportCreatesOnlyWhileTheAccountsAreImported() throws {
    var review = ImportReviewState(try inspection())
    let console = review.inspection.consoles[0]
    // With the accounts imported (the default), the reference to `work` is no fallback; the one to `Other` is.
    #expect(review.importedParts.contains(.accounts))
    #expect(review.effectiveFallbacks(console.accountFallbacks).isEmpty)
    #expect(review.effectiveFallbacks(console.projects[0].accountFallbacks).map(\.name) == ["Other"])
    review.accounts[0][0].choice = .leaveOut
    #expect(review.effectiveFallbacks(console.accountFallbacks).map(\.name) == ["WORK"])
    review.accounts[0][0].choice = .create
    review.setImported(agent: "claude", false)
    #expect(review.effectiveFallbacks(console.accountFallbacks).count == 1)
    review.setImported(agent: "claude", true)
    // With the accounts unchecked every reference that matches no account here has its mark.
    review.checked[.accounts] = false
    #expect(review.effectiveFallbacks(console.projects[0].accountFallbacks).count == 2)
    #expect(review.consolesNeedAttention)
  }

  @Test func theAccountsNeedAttentionWhileAnImportedAgentHasOneThatCannotBeCreatedAsItIs() throws {
    var review = ImportReviewState(try inspection())
    #expect(review.accountsNeedAttention)
    review.setImported(agent: "claude", false)
    #expect(!review.accountsNeedAttention)
  }

  @Test func theAgentsImportedAreTheOnesWithACardNotUnchecked() throws {
    let accounts = C.accounts(agents: [C.agent("claude", accounts: [])], toAdd: ["codex", "claude"])
    var review = ImportReviewState(try C.inspection(accounts: accounts))
    #expect(review.importedAgents == ["claude", "codex"])
    review.setImported(agent: "codex", false)
    #expect(review.importedAgents == ["claude"])
  }
}

@Suite struct ImportRequestTests {
  private func makeReview() throws -> ImportReviewState {
    var review = ImportReviewState(
      try C.inspection(
        consoles: [
          C.console("W", projects: [C.project("p", offers: C.offers(exported: "/p"), default: "exported_path")])
        ],
        sections: ["general", "git"], settings: C.settings(),
        accounts: C.accounts(agents: [C.agent(accounts: [C.account("work")])])))
    review.checked[.settings] = true
    return review
  }

  @Test func theRequestCarriesTheDocumentTheRegionsCheckedAndTheVersionsTheReviewWasReadWith() throws {
    let document: JSONValue = .object(["format": .string("octoboard-configuration")])
    let request = try makeReview().request(document: document, importId: "tok")
    #expect(request.document == document)
    #expect(request.importId.value == "tok")
    #expect(request.resolutions?.count == 1)
    #expect(request.applySettings == [.general, .git])
    #expect(request.settingsVersions == ["resume_sessions_on_start": 3])
    #expect(request.applyAccounts == true)
    #expect(request.applyAgents.value == ["claude"])
    #expect(request.accountResolutions?.isEmpty == true)
    // Absent means true, so only a refusal is spelled out.
    #expect(request.applyConsoles == nil)
    #expect(request.applyCloneDir == nil)
  }

  @Test func aRegionLeftOutIsSpelledOutAndSendsNoChoices() throws {
    var review = try makeReview()
    review.checked[.consoles] = false
    review.checked[.accounts] = false
    review.useCloneDir = false
    let request = review.request(document: .null, importId: "t")
    #expect(request.applyConsoles == false)
    #expect(request.resolutions?.isEmpty == true)
    #expect(request.applyAccounts == nil)
    #expect(request.applyCloneDir == false)
    #expect(request.applyAgents.value == nil)
  }

  @Test func theCloneDirectoryIsNotSpelledOutWithoutTheGitSection() throws {
    var review = try makeReview()
    review.useCloneDir = false
    review.sectionsChecked.remove(.git)
    #expect(review.request(document: .null, importId: "t").applyCloneDir == nil)
  }

  @Test func aFreshInspectionKeepsTheChoicesThatStillApply() throws {
    var review = try makeReview()
    review.accounts[0][0].choice = .directory
    review.accounts[0][0].directory = "~/.x"
    review.choose(.skip, console: 0, project: 0)
    review.setImported(agent: "claude", false)
    let fresh = try C.inspection(
      consoles: [
        C.console("W", projects: [C.project("p", offers: C.offers(exported: "/p"), default: "exported_path")])
      ],
      sections: ["general", "git"], settings: C.settings(),
      accounts: C.accounts(agents: [C.agent(accounts: [C.account("work")])]))
    review.reinspected(fresh)
    // A `new` account allows only create and leave out, so another directory goes back to where a review opens.
    #expect(review.accounts[0][0].choice == .create)
    #expect(review.projects[0][0].placement == .skip)
    #expect(review.leftOutAgents == ["claude"])
    #expect(review.checked[.settings] == true)
  }
}

@Suite struct ImportSettingLinesTests {
  private func reviewing(_ settings: ProtocolFixtures.Fields) throws -> ImportReviewState {
    ImportReviewState(
      try ConfigurationFixtures.inspection(
        sections: ["general", "appearance", "git", "agent_behavior", "cleanup"],
        settings: ConfigurationFixtures.settings(settings)))
  }

  private func lines(
    _ section: ControlInput.SettingsSection, _ review: ImportReviewState, document: JSONValue = .object([:]),
    held: ClientSettings = ClientSettings(), language: String? = "en"
  ) -> [ImportSettingLine] {
    review.lines(section, document: document, held: held, language: language, offeredLanguages: ["en", "ja"])
  }

  @Test func aSwitchTurnsOnTurnsOffOrStaysAsItIs() throws {
    let review = try reviewing([
      "resume_sessions_on_start": true, "auto_close_idle_shell_terminals": false,
      "current_auto_close_idle_shell_terminals": true,
    ])
    let general = lines(.general, review)
    let badges = general.compactMap { line -> (DaemonSwitch, ImportSettingLine.Badge)? in
      if case .toggle(let field, _, _) = line { return (field, line.badge) }
      return nil
    }
    #expect(badges.map(\.0) == [.resumeSessionsOnStart, .keepAwake, .autoCloseIdleShellTerminals])
    #expect(badges.map(\.1) == [.turnsOn, .same, .turnsOff])
  }

  @Test func theExtensionApprovalHasItsLineAmongTheAgentBehaviorSwitchesInTheDesktopsOrder() throws {
    let review = try reviewing(["auto_approve_extension_changes": true])
    let fields = lines(.agentBehavior, review).compactMap { line -> DaemonSwitch? in
      if case .toggle(let field, _, _) = line { return field }
      return nil
    }
    #expect(fields == DaemonSwitch.agentBehavior)
    #expect(
      lines(.agentBehavior, review).contains {
        if case .toggle(.autoApproveExtensionChanges, true, false) = $0 { $0.badge == .turnsOn } else { false }
      })
  }

  @Test func theLanguageHasALineOnlyForOneThisBuildOffers() throws {
    let review = try reviewing([:])
    let ja: JSONValue = .object(["settings": .object(["interface_language": .string("ja")])])
    #expect(lines(.general, review, document: ja).first == .language(file: "ja", current: "en"))
    #expect(lines(.general, review, document: ja).first?.badge == .changes)
    let unknown: JSONValue = .object(["settings": .object(["interface_language": .string("xx")])])
    #expect(!lines(.general, review, document: unknown).contains { if case .language = $0 { true } else { false } })
    // The language a file of version 4 or older names as `agent_language` wins over the one beside it.
    let old: JSONValue = .object([
      "version": .number(4),
      "settings": .object(["interface_language": .string("en"), "agent_language": .string("ja")]),
    ])
    #expect(ImportReviewState.documentLanguage(old) == "ja")
    let current: JSONValue = .object([
      "version": .number(5),
      "settings": .object(["interface_language": .string("en"), "agent_language": .string("ja")]),
    ])
    #expect(ImportReviewState.documentLanguage(current) == "en")
  }

  @Test func theSortingListsOnlyThePartsThatWouldChange() throws {
    let review = try reviewing([:])
    let document: JSONValue = .object([
      "settings": .object([
        "session_order": .object([
          "sessions": .string("started"), "active_projects": .string("status"), "inactive_projects": .string("used"),
        ])
      ])
    ])
    let sorting = lines(.general, review, document: document).compactMap { line -> [ImportSettingLine.SortChange]? in
      if case .sorting(let changes) = line { return changes }
      return nil
    }
    #expect(
      sorting == [
        [
          .init(part: .sessions, file: "started", current: "status"),
          .init(part: .inactiveProjects, file: "used", current: "name"),
        ]
      ])
    var same = ClientSettings()
    same.sessionOrder = SessionOrder(sessions: .started, activeProjects: .status, inactiveProjects: .used)
    let unchanged = lines(.general, review, document: document, held: same).last
    #expect(unchanged?.badge == .same)
  }

  @Test func theAppearanceLinesAreTheOnesTheFileCarriesComparedWithWhatThisAppHolds() throws {
    let review = try reviewing([:])
    #expect(lines(.appearance, review).isEmpty)
    let document: JSONValue = .object([
      "settings": .object([
        "appearance": .string("dark"), "markdown_style": .string("tailwind"), "terminal_font_size": .number(18),
      ])
    ])
    let appearance = lines(.appearance, review, document: document)
    #expect(appearance.map(\.badge) == [.changes, .same, .changes])
    #expect(appearance[2] == .terminalFontSize(file: 18, current: 15))
  }

  @Test func theGitLinesSayWhetherTheCloneDirectoryIsTakenOrKept() throws {
    var review = try reviewing(["default_clone_dir": "/doc", "auto_pull_repositories": true])
    var git = lines(.git, review)
    #expect(git[0] == .cloneDir(file: "/doc", current: "/home/dev/Projects", foreign: false, use: true))
    #expect(git[0].badge == .changes)
    #expect(git[1].badge == .turnsOn)
    #expect(git[2] == .gitWorkflow(changes: false))
    review.useCloneDir = false
    git = lines(.git, review)
    #expect(git[0].badge == .same)
    let foreign = try self.reviewing(["foreign_default_clone_dir": true])
    #expect(lines(.git, foreign)[0].badge == .same)
  }

  @Test func aChangedGitWorkflowIsOneLineAndAbsentSettingsGiveNoLines() throws {
    let changed: ProtocolFixtures.Fields = [
      "development": "in_place", "squash_before_delivery": true, "rebase_before_delivery": false,
      "delivery": "ask", "revert_gate": false,
    ]
    let review = try reviewing(["git_workflow": changed])
    #expect(lines(.git, review).last == .gitWorkflow(changes: true))
    let none = ImportReviewState(try ConfigurationFixtures.inspection(sections: ["git"]))
    #expect(lines(.git, none).isEmpty)
    #expect(lines(.keyboardShortcuts, review).isEmpty)
  }
}
