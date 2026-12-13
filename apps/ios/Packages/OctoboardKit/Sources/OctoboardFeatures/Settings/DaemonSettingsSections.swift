import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The language every client of the daemon shows, Prevent sleep where the daemon's host can be held awake, resuming
/// interrupted sessions at start, closing idle terminals, and the sorting, which the app holds itself
/// ("General settings" in `docs/product/general-settings.md`). The desktop shell's rows (launch at login, the window's
/// background run and menu bar icon) are left out.
struct GeneralSettings: View {
  let client: DeviceClient
  @Environment(\.localizer) private var l
  @Environment(\.clientSettings) private var clientSettings

  /// The interface languages, each named in itself: a copy of the desktop window's `LANGUAGES` and `LANGUAGE_NAMES`,
  /// held to them by `scripts/language-names.test.mjs`.
  static let languages: [(tag: String, name: String)] = [
    ("ar", "العربية"), ("de", "Deutsch"), ("en", "English"), ("es", "Español"), ("fr", "Français"),
    ("hi", "हिन्दी"), ("id", "Bahasa Indonesia"), ("it", "Italiano"),
    ("ja", "日本語"), ("ko", "한국어"),
    ("pt", "Português"), ("ru", "Русский"), ("th", "ไทย"), ("tr", "Türkçe"), ("vi", "Tiếng Việt"),
    ("zh-CN", "简体中文"), ("zh-TW", "繁體中文"),
  ]

  var body: some View {
    let settings = client.store.settings
    Section {
      SettingPickerRow(
        id: "language", label: l.shared("settings.language.label"),
        description: l.shared("settings.language.sharedDescription"),
        options: Self.languages.map { ($0.tag, $0.name) },
        selection: settings?.interfaceLanguage.flatMap { tag in Self.languages.contains { $0.tag == tag } ? tag : nil }
      ) { tag in
        client.write(ControlInput.RequestBody.UpdateSettings(interfaceLanguage: tag), paths: ["interface_language"], l)
      }
    }
    Section {
      DaemonSwitchRow(client: client, field: .resumeSessionsOnStart)
    } header: {
      Text(verbatim: l.shared("settings.general.group.startup"))
    }
    if client.store.host?.keepAwake == true {
      Section {
        DaemonSwitchRow(client: client, field: .keepAwake)
        if settings?.keepAwake == true {
          let when = settings?.keepAwakeWhen
          SettingPickerRow(
            id: "keep_awake_when", label: l.shared("settings.keepAwake.when.label"),
            description: when.flatMap(Self.whenDescription).map { l.shared($0) },
            options: [
              (ControlInput.KeepAwakeWhen.always, l.shared("settings.keepAwake.when.always")),
              (.working, l.shared("settings.keepAwake.when.working")),
            ],
            selection: when.flatMap { ControlInput.KeepAwakeWhen(rawValue: $0.rawValue).known }
          ) { value in
            client.write(ControlInput.RequestBody.UpdateSettings(keepAwakeWhen: value), paths: ["keep_awake_when"], l)
          }
        }
      } header: {
        Text(verbatim: l.shared("settings.general.group.power"))
      }
    }
    Section {
      DaemonSwitchRow(client: client, field: .autoCloseIdleShellTerminals)
    } header: {
      Text(verbatim: l.shared("settings.general.group.terminals"))
    }
    if let clientSettings {
      SortingSettings(store: clientSettings)
    }
  }

  static func whenDescription(_ when: ControlOutput.KeepAwakeWhen) -> String? {
    switch when {
    case .always: "settings.keepAwake.when.description.always"
    case .working: "settings.keepAwake.when.description.working"
    case .unrecognized: nil
    }
  }
}

/// How sessions and projects are ordered, which the app holds itself: three rows for the sessions, the projects with
/// a session and the projects without one.
private struct SortingSettings: View {
  @Bindable var store: ClientSettingsStore
  @Environment(\.localizer) private var l

  var body: some View {
    let order = store.settings.sessionOrder
    Section {
      row("sessions", SessionOrder.Sessions.allCases, order.sessions) { store.settings.sessionOrder.sessions = $0 }
      row("activeProjects", SessionOrder.ActiveProjects.allCases, order.activeProjects) {
        store.settings.sessionOrder.activeProjects = $0
      }
      row("inactiveProjects", SessionOrder.InactiveProjects.allCases, order.inactiveProjects) {
        store.settings.sessionOrder.inactiveProjects = $0
      }
    } header: {
      Text(verbatim: l.shared("settings.sort.group"))
    }
  }

  private func row<Sort: RawRepresentable & Hashable>(
    _ part: String, _ sorts: [Sort], _ value: Sort, onChange: @escaping (Sort) -> Void
  ) -> some View where Sort.RawValue == String {
    SettingPickerRow(
      id: "session-order.\(part)", label: l.shared("settings.sort.\(part).label"),
      description: l.shared("settings.sort.\(part).description"),
      options: sorts.map { ($0, l.shared("settings.sort.option.\($0.rawValue)")) }, selection: value,
      onChange: onChange)
  }
}

/// What sessions may do without asking first, and how they ask (`docs/product/agent-behavior-settings.md`).
struct AgentBehaviorSettings: View {
  let client: DeviceClient
  @Environment(\.localizer) private var l

  var body: some View {
    Section {
      ForEach(DaemonSwitch.agentBehavior, id: \.self) { field in
        DaemonSwitchRow(client: client, field: field)
      }
    } header: {
      Text(verbatim: l.shared("settings.agentPermissions.lead")).textCase(nil)
    }
  }
}

/// Where clones go, whether branches are pulled, how project sessions develop and deliver, and the revert gate
/// (`docs/product/git-settings.md`). Each workflow change sends only its own item, based on that item's version.
struct GitSettings: View {
  let client: DeviceClient
  @Environment(\.localizer) private var l

  var body: some View {
    let workflow = client.store.settings?.gitWorkflow
    Section {
      CloneDirRow(client: client)
      DaemonSwitchRow(client: client, field: .autoPullRepositories)
    } header: {
      Text(verbatim: l.shared("settings.git.group.repository"))
    }
    Section {
      SettingPickerRow(
        id: "git_workflow.development", label: l.shared("settings.gitWorkflow.development.label"),
        description: workflow.flatMap { Self.developmentDescription($0.development) }.map { l.shared($0) },
        options: [
          (ControlInput.GitDevelopment.inPlace, l.shared("settings.gitWorkflow.development.inPlace")),
          (.branch, l.shared("settings.gitWorkflow.development.branch")),
          (.worktree, l.shared("settings.gitWorkflow.development.worktree")),
        ],
        selection: workflow.flatMap { ControlInput.GitDevelopment(rawValue: $0.development.rawValue).known }
      ) { value in
        change(ControlInput.GitWorkflowSettingsChanges(development: value), item: "development")
      }
      if let workflow, workflow.development != .inPlace {
        gitSwitch(
          "squash_before_delivery", "settings.gitWorkflow.squash", workflow.squashBeforeDelivery
        ) { ControlInput.GitWorkflowSettingsChanges(squashBeforeDelivery: $0) }
        gitSwitch(
          "rebase_before_delivery", "settings.gitWorkflow.rebaseBeforeDelivery", workflow.rebaseBeforeDelivery
        ) { ControlInput.GitWorkflowSettingsChanges(rebaseBeforeDelivery: $0) }
        SettingPickerRow(
          id: "git_workflow.delivery", label: l.shared("settings.gitWorkflow.delivery.label"),
          description: l.shared("settings.gitWorkflow.delivery.description"),
          options: [
            (ControlInput.GitDelivery.ask, l.shared("settings.gitWorkflow.delivery.ask")),
            (.merge, l.shared("settings.gitWorkflow.delivery.merge")),
            (.pullRequest, l.shared("settings.gitWorkflow.delivery.pullRequest")),
          ],
          selection: ControlInput.GitDelivery(rawValue: workflow.delivery.rawValue).known
        ) { value in
          change(ControlInput.GitWorkflowSettingsChanges(delivery: value), item: "delivery")
        }
      }
    } header: {
      Text(verbatim: l.shared("settings.git.group.development"))
    }
    Section {
      if let workflow {
        gitSwitch("revert_gate", "settings.gitWorkflow.revertGate", workflow.revertGate) {
          ControlInput.GitWorkflowSettingsChanges(revertGate: $0)
        }
      }
    } header: {
      Text(verbatim: l.shared("settings.git.group.protection"))
    } footer: {
      Text(
        verbatim: l.shared(
          "settings.gitWorkflow.revertGate.deliberate", l.isolated("git revert"), l.isolated("Reverts: <sha>")))
    }
  }

  private func gitSwitch(
    _ item: String, _ key: String, _ isOn: Bool,
    changes: @escaping (Bool) -> ControlInput.GitWorkflowSettingsChanges
  ) -> some View {
    SettingSwitchRow(
      id: "git_workflow.\(item)", label: l.shared("\(key).label"),
      description: l.shared(isOn ? "\(key).description.on" : "\(key).description.off"), isOn: isOn
    ) { value in
      change(changes(value), item: item)
    }
  }

  private func change(_ changes: ControlInput.GitWorkflowSettingsChanges, item: String) {
    client.write(ControlInput.RequestBody.UpdateSettings(gitWorkflow: changes), paths: ["git_workflow.\(item)"], l)
  }

  static func developmentDescription(_ development: ControlOutput.GitDevelopment) -> String? {
    switch development {
    case .inPlace: "settings.gitWorkflow.development.description.inPlaceWithPreparation"
    case .branch: "settings.gitWorkflow.development.description.branch"
    case .worktree: "settings.gitWorkflow.development.description.worktree"
    case .unrecognized: nil
    }
  }
}

/// The directory a `git` association clones into when none is named, typed as a path of the daemon's host (`~` for
/// its home); a blank value goes back to the built-in default. Taken on submit, as a checked write.
private struct CloneDirRow: View {
  let client: DeviceClient
  @Environment(\.localizer) private var l
  @State private var draft: String?
  @FocusState private var focused: Bool

  var body: some View {
    let stored = client.store.settings.map { HostPath.display($0.defaultCloneDir, paths: client.store.hostPaths) } ?? ""
    VStack(alignment: .leading, spacing: 6) {
      // The field carries the label as its name and the description as its hint, so VoiceOver reads neither twice.
      SettingLabel(
        label: l.shared("settings.cloneDir.label"), description: l.shared("settings.cloneDir.description.gitUrl")
      )
      .accessibilityHidden(true)
      TextField(
        l.shared("settings.cloneDir.placeholder"),
        text: Binding(get: { draft ?? stored }, set: { draft = $0 })
      )
      .fieldName(l.shared("settings.cloneDir.label"))
      .accessibilityHint(l.shared("settings.cloneDir.description.gitUrl"))
      .plainTextInput()
      .focused($focused)
      .onSubmit { save(stored: stored) }
    }
    .id("clone-dir")
    .onChange(of: focused) { _, focused in
      if !focused { save(stored: stored) }
    }
  }

  private func save(stored: String) {
    guard let typed = draft else { return }
    draft = nil
    let value = typed.trimmingCharacters(in: .whitespaces)
    guard value != stored else { return }
    client.write(ControlInput.RequestBody.UpdateSettings(defaultCloneDir: value), paths: ["default_clone_dir"], l)
  }
}

/// The folders under which every agent's trust confirmation is pressed for every project, each with a way to stop it
/// ("Trusted folders" in `docs/product/folder-trust.md`); stopping asks first.
struct TrustedFoldersSettings: View {
  let client: DeviceClient
  @Environment(\.localizer) private var l
  @State private var removing: String?
  @State private var failure: DialogFailure?

  var body: some View {
    let directories = client.store.trustedDirectories
    Section {
      if directories.isEmpty {
        Label(l.shared("settings.trusted.empty"), systemImage: "folder")
          .foregroundStyle(.secondary)
      } else {
        ForEach(directories, id: \.self) { path in
          HStack {
            Text(verbatim: HostPath.display(path, paths: client.store.hostPaths))
              .font(.callout.monospaced())
              .lineLimit(2)
              .truncationMode(.middle)
            Spacer()
            Button(role: .destructive) {
              removing = path
            } label: {
              Text(verbatim: l.shared("common.remove")).touchTarget()
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(l.shared("settings.trusted.removeLabel", l.isolated(path)))
          }
        }
      }
    } header: {
      Text(verbatim: l.shared("settings.trusted.description"))
        .textCase(nil)
    }
    .id("trusted-folders.list")
    .confirmationDialog(
      l.shared("settings.trusted.removeTitle"),
      isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
      titleVisibility: .visible, presenting: removing
    ) { path in
      Button(role: .destructive) {
        Task { await remove(path) }
      } label: {
        Text(verbatim: l.shared("common.remove"))
      }
    } message: { path in
      Text(
        verbatim: l.shared(
          "settings.trusted.removeSubject", l.isolated(HostPath.display(path, paths: client.store.hostPaths)))
          + "\n\n" + l.shared("settings.trusted.removeMessage"))
    }
    .dialogFailure($failure)
  }

  private func remove(_ path: String) async {
    do {
      _ = try await client.request(.removeTrustedDirectory(ControlInput.RequestBody.RemoveTrustedDirectory(path: path)))
    } catch {
      failure = l.failure(error, title: l.shared("settings.trusted.removeFailedTitle"), recovery: l.appDataRecovery)
    }
  }
}

/// The application: its name and version, the version of the daemon this device runs, links to the website, the
/// repository and the issue tracker, the license and the copyright.
struct AboutSettings: View {
  let client: DeviceClient
  @Environment(\.localizer) private var l
  @Environment(\.appInfo) private var info

  var body: some View {
    Section {
      HStack(spacing: 14) {
        Image(systemName: "app.badge")
          .font(.largeTitle)
          .foregroundStyle(Color.accentColor)
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: info.name).font(.headline)
          Text(verbatim: l.shared("settings.about.version", l.isolated(info.version))).font(.subheadline)
            .foregroundStyle(
              .secondary)
        }
      }
      if let daemon = client.daemon {
        LabeledContent {
          Text(verbatim: daemon.daemonVersion)
        } label: {
          Text(verbatim: l.app("settings.about.daemonVersion"))
        }
      }
    }
    Section {
      link("about.website", l.shared("settings.about.website.label"), info.websiteURL)
      link("about.repository", l.shared("settings.about.repository.label"), info.repositoryURL)
      link("about.issues", l.shared("settings.about.issues.label"), info.issueURL)
    }
    Section {
      VStack(alignment: .leading, spacing: 4) {
        SettingLabel(
          label: l.shared("settings.about.license.label"),
          description: l.text(info.settingsAbout.licenseDescription, isolating: true))
        if let url = URL(string: "\(info.repositoryURL)/blob/main/LICENSE") {
          Link(destination: url) { Text(verbatim: l.shared("settings.about.license.view")) }
            .font(.footnote)
        }
      }
      .id("about.license")
      SettingLabel(
        label: l.shared("settings.about.copyright.label"),
        description: l.text(info.settingsAbout.copyrightDescription, isolating: true)
      )
      .id("about.copyright")
    }
  }

  @ViewBuilder
  private func link(_ id: String, _ label: String, _ address: String) -> some View {
    if let url = URL(string: address) {
      Link(destination: url) {
        LabeledContent {
          Text(verbatim: address.replacingOccurrences(of: #"^https?://"#, with: "", options: .regularExpression))
            .environment(\.layoutDirection, .leftToRight)
        } label: {
          Text(verbatim: label).foregroundStyle(.primary)
        }
      }
      .id(id)
    }
  }
}

extension ControlInput.KeepAwakeWhen {
  /// The value, or nil for one this build does not know.
  var known: Self? { if case .unrecognized = self { nil } else { self } }
}

extension ControlInput.GitDevelopment {
  var known: Self? { if case .unrecognized = self { nil } else { self } }
}

extension ControlInput.GitDelivery {
  var known: Self? { if case .unrecognized = self { nil } else { self } }
}
