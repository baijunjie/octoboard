import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A running import, as the daemon's progress events say it ("Progress while an import runs" in
/// `docs/product/configuration-export-and-import.md`): a bar of how many items have settled, then the items it
/// announced, each console with its projects, the default clone directory, the settings, the agent accounts and the
/// connectors. A project the import leaves out is not announced and so not listed.
struct ImportProgressView: View {
  let client: DeviceClient
  var flow: ConfigurationImportFlow
  @Environment(\.localizer) private var l

  var body: some View {
    let progress = flow.progress
    let inspection = flow.review.inspection
    let count = progress.count
    Section {
      VStack(alignment: .leading, spacing: 6) {
        Text(verbatim: l.shared("configuration.import.progress.label")).fontWeight(.medium)
        if count.total > 0 {
          ProgressView(value: Double(count.settled), total: Double(count.total))
          Text(verbatim: l.shared("configuration.import.progress.summary", count.settled, String(count.total)))
            .font(.footnote).foregroundStyle(.secondary)
        } else {
          ProgressView()
          Text(verbatim: l.shared("configuration.import.progress.starting")).font(.footnote).foregroundStyle(.secondary)
        }
      }
    }
    ForEach(inspection.consoles.indices, id: \.self) { index in
      if let state = progress.states[.console(index)] {
        Section {
          ForEach(inspection.consoles[index].projects.indices, id: \.self) { project in
            if let projectState = progress.states[.project(console: index, project: project)] {
              ItemRow(name: inspection.consoles[index].projects[project].name, state: projectState)
            }
          }
        } header: {
          ItemHeader(name: inspection.consoles[index].name, state: state)
        }
      }
    }
    extras(progress)
    ForEach(inspection.accounts?.agents ?? [], id: \.agent) { agent in
      let rows = agent.accounts.indices.compactMap { index in
        progress.states[.account(agent: agent.agent, account: index)].map { (index, $0) }
      }
      if !rows.isEmpty {
        Section {
          ForEach(rows, id: \.0) { index, state in
            ItemRow(name: agent.accounts[index].name, state: state)
          }
        } header: {
          Text(verbatim: l.providerLabel(agent.agent, client.store.providers))
        }
      }
    }
    let connectors = (inspection.connectors ?? []).indices.compactMap { index in
      progress.states[.connector(index)].map { (index, $0) }
    }
    if !connectors.isEmpty {
      Section {
        ForEach(connectors, id: \.0) { index, state in
          ItemRow(name: inspection.connectors?[index].name ?? "", state: state)
        }
      } header: {
        Text(verbatim: l.shared("configuration.import.tab.connectors"))
      }
    }
  }

  /// The default clone directory, the settings and the agent account settings, where the import handles them.
  @ViewBuilder
  private func extras(_ progress: ImportProgress) -> some View {
    let items: [(ImportProgress.Key, String)] = [
      (.cloneDir, l.shared("settings.cloneDir.label")), (.settings, l.shared("settings.title")),
      (.agentSettings, l.shared("configuration.import.agentSettings.heading")),
    ]
    let shown = items.compactMap { key, name in progress.states[key].map { (name, $0) } }
    if !shown.isEmpty {
      Section {
        ForEach(shown, id: \.0) { name, state in ItemRow(name: name, state: state) }
      }
    }
  }
}

/// The state of an item in words, with what failed behind it.
private struct ItemState: View {
  var state: ImportProgress.State
  @Environment(\.localizer) private var l

  var body: some View {
    switch state {
    case .waiting: label("configuration.import.progress.status.waiting", "circle.dashed", .secondary)
    case .creating: label("configuration.import.progress.status.creating", "circle.dotted", .secondary)
    case .cloning: label("configuration.import.progress.status.cloning", "circle.dotted", .secondary)
    case .done: label("configuration.import.progress.status.done", "checkmark.circle.fill", .green)
    case .failed: label("configuration.import.result.failed", "xmark.octagon.fill", .red)
    case .notAttempted: label("configuration.import.result.status.notAttempted", "minus.circle", .secondary)
    }
  }

  private func label(_ key: String, _ symbol: String, _ tint: Color) -> some View {
    Label {
      Text(verbatim: l.shared(key))
    } icon: {
      Image(systemName: symbol).foregroundStyle(tint)
    }
    .font(.footnote)
  }
}

private struct ItemHeader: View {
  var name: String
  var state: ImportProgress.State

  var body: some View {
    HStack {
      Text(verbatim: name).font(.headline).textCase(nil)
      Spacer()
      ItemState(state: state)
    }
  }
}

private struct ItemRow: View {
  var name: String
  var state: ImportProgress.State
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack {
        Text(verbatim: name)
        Spacer()
        ItemState(state: state)
      }
      if case .failed(let failure) = state { ImportFailureReason(failure: failure) }
      if case .notAttempted = state {
        Text(verbatim: l.shared("configuration.import.result.detail.consoleFailed")).font(.footnote)
          .foregroundStyle(.secondary)
      }
    }
  }
}

/// What the import came to ("Import finished" in `docs/product/configuration-import-progress-and-result.md`): totals
/// for the consoles and projects, for the accounts and for the connectors, each console, project, account and connector
/// with what became of it and why a failure failed (with, where a created connector has any, a note that secrets are
/// not set or that it is to be signed in to), what came of the settings, and the settings this app applied from the
/// daemon's report.
struct ImportResultView: View {
  let client: DeviceClient
  var flow: ConfigurationImportFlow
  var result: ControlOutput.Event.ConfigurationImported
  @Environment(\.localizer) private var l

  var body: some View {
    let inspection = flow.review.inspection
    let importedConsoles = !result.consoles.isEmpty
    if importedConsoles {
      Section {
        totals(consoleTotals)
      } header: {
        Text(verbatim: l.shared("configuration.import.result.totals.consoles"))
      }
      ForEach(result.consoles.indices, id: \.self) { index in
        consoleSection(result.consoles[index])
      }
    }
    if let accounts = result.accounts {
      Section {
        totals(accountTotals(accounts))
        if accounts.agents.contains(where: { $0.accounts.contains { $0.status == .created } }) {
          Text(verbatim: l.shared("configuration.import.result.accounts.loginNote")).font(.footnote)
        }
      } header: {
        Text(verbatim: l.shared("configuration.import.result.totals.accounts"))
      }
      ForEach(accounts.agents, id: \.agent) { agent in
        accountSection(agent, added: accounts.agentsAdded.contains(agent.agent))
      }
      if let error = accounts.agentSettingsError {
        failureSection(
          title: l.shared("configuration.import.result.agentSettings.failedTitle"), error: error,
          key: "configuration.import.result.agentSettings")
      }
    }
    if let connectors = result.connectors {
      connectorSections(connectors, planned: inspection.connectors ?? [])
    }
    settingsSection(inspection)
  }

  // MARK: Consoles and projects

  private var consoleTotals: [String] {
    var created = 0
    var failed = 0
    var projects = (created: 0, leftOut: 0, failed: 0, notAttempted: 0)
    for console in result.consoles {
      if console.status == .created { created += 1 } else { failed += 1 }
      for project in console.projects {
        switch project.status {
        case .created: projects.created += 1
        case .leftOut: projects.leftOut += 1
        case .failed: projects.failed += 1
        default: projects.notAttempted += 1
        }
      }
    }
    var items = [
      l.shared("configuration.import.result.consolesCreated", created),
      l.shared("configuration.import.result.projectsCreated", projects.created),
    ]
    if projects.leftOut > 0 { items.append(l.shared("configuration.import.result.projectsLeftOut", projects.leftOut)) }
    if projects.notAttempted > 0 {
      items.append(l.shared("configuration.import.result.notAttempted", projects.notAttempted))
    }
    let failures = failed + projects.failed
    items.append(
      failures > 0
        ? l.shared("configuration.import.result.failedCount", String(failures))
        : l.shared("configuration.import.result.noFailures"))
    return items
  }

  private func accountTotals(_ accounts: ControlOutput.ImportedAccounts) -> [String] {
    let all = accounts.agents.flatMap(\.accounts)
    func count(_ outcome: ControlOutput.AccountOutcome) -> Int { all.filter { $0.status == outcome }.count }
    var items = [l.shared("configuration.import.result.accountsCreated", count(.created))]
    if count(.existing) > 0 { items.append(l.shared("configuration.import.result.accountsExisting", count(.existing))) }
    if count(.leftOut) > 0 { items.append(l.shared("configuration.import.result.accountsLeftOut", count(.leftOut))) }
    if count(.failed) > 0 { items.append(l.shared("configuration.import.result.failedCount", String(count(.failed)))) }
    return items
  }

  private func totals(_ items: [String]) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      ForEach(items, id: \.self) { Text(verbatim: $0).font(.footnote) }
    }
  }

  private func consoleSection(_ console: ControlOutput.ImportedConsole) -> some View {
    Section {
      // The console's own failure is the section's first row, a control of its own, not part of its header.
      if let error = console.error { ImportFailureReason(failure: error) }
      ForEach(console.projects.indices, id: \.self) { index in
        let project = console.projects[index]
        VStack(alignment: .leading, spacing: 2) {
          HStack {
            Text(verbatim: project.name)
            Spacer()
            Text(verbatim: status(project.status)).font(.footnote).foregroundStyle(.secondary)
          }
          if project.status == .created, let via = project.via, let key = Self.viaKey(via) {
            Text(verbatim: l.shared(key)).font(.footnote).foregroundStyle(.secondary)
          }
          if let error = project.error { ImportFailureReason(failure: error) }
          if project.status == .notAttempted {
            Text(verbatim: l.shared("configuration.import.result.detail.consoleFailed")).font(.footnote)
              .foregroundStyle(.secondary)
          }
          FallbackNotes(fallbacks: project.accountFallbacks, providers: client.store.providers)
        }
      }
    } header: {
      VStack(alignment: .leading, spacing: 4) {
        HStack {
          Text(verbatim: console.name).font(.headline).textCase(nil)
          Spacer()
          Text(
            verbatim: console.status == .created
              ? l.shared("configuration.import.result.created") : l.shared("configuration.import.result.failed")
          )
          .font(.footnote)
        }
        FallbackNotes(fallbacks: console.accountFallbacks, providers: client.store.providers)
      }
    }
  }

  private func status(_ status: ControlOutput.ImportStatus) -> String {
    switch status {
    case .created: l.shared("configuration.import.result.created")
    case .leftOut: l.shared("configuration.import.result.leftOut")
    case .failed: l.shared("configuration.import.result.failed")
    default: l.shared("configuration.import.result.status.notAttempted")
    }
  }

  private static func viaKey(_ via: ControlOutput.DirectoryChoiceKind) -> String? {
    switch via {
    case .exportedPath: "configuration.import.result.via.exportedPath"
    case .defaultCloneDir: "configuration.import.result.via.defaultCloneDir"
    case .clone: "configuration.import.result.via.clone"
    case .directory: "configuration.import.result.via.directory"
    case .unrecognized: nil
    }
  }

  // MARK: Accounts

  private func accountSection(_ agent: ControlOutput.ImportedAgentAccounts, added: Bool) -> some View {
    Section {
      if added {
        Text(verbatim: l.shared("configuration.import.result.accounts.agentWasAdded")).font(.footnote)
      }
      if agent.defaultNameApplied {
        Text(verbatim: l.shared("configuration.import.result.accounts.defaultAccountNamed")).font(.footnote)
      }
      if let disabled = agent.defaultDisabledApplied {
        Text(
          verbatim: l.shared(
            disabled
              ? "configuration.import.result.accounts.defaultAccountDisabled"
              : "configuration.import.result.accounts.defaultAccountEnabled")
        ).font(.footnote)
      }
      ForEach(agent.accounts.indices, id: \.self) { index in
        let account = agent.accounts[index]
        VStack(alignment: .leading, spacing: 2) {
          HStack {
            Text(verbatim: account.name)
            Spacer()
            Text(verbatim: outcome(account.status)).font(.footnote).foregroundStyle(.secondary)
          }
          if let error = account.error { ImportFailureReason(failure: error) }
        }
      }
    } header: {
      Text(verbatim: l.providerLabel(agent.agent, client.store.providers))
    }
  }

  private func outcome(_ outcome: ControlOutput.AccountOutcome) -> String {
    switch outcome {
    case .created: l.shared("configuration.import.result.created")
    case .existing: l.shared("configuration.import.result.existing")
    case .leftOut: l.shared("configuration.import.result.leftOut")
    default: l.shared("configuration.import.result.failed")
    }
  }

  // MARK: Connectors

  @ViewBuilder
  private func connectorSections(
    _ connectors: [ControlOutput.ImportedConnector], planned: [ControlOutput.InspectedConnector]
  ) -> some View {
    let count = { (outcome: ControlOutput.ConnectorOutcome) in connectors.filter { $0.status == outcome }.count }
    // The result carries only each connector's name and what came of it: the review's rows say whether a created one
    // has secrets to set or a sign-in to do.
    let created = connectors.filter { $0.status == .created }.flatMap { connector in
      planned.filter { $0.name == connector.name }
    }
    Section {
      totals(
        [
          count(.created) > 0 ? l.shared("configuration.import.result.connectorsCreated", count(.created)) : nil,
          count(.existing) > 0 ? l.shared("configuration.import.result.connectorsExisting", count(.existing)) : nil,
          count(.failed) > 0
            ? l.shared("configuration.import.result.failedCount", String(count(.failed)))
            : l.shared("configuration.import.result.noFailures"),
        ].compactMap { $0 })
      if created.contains(where: { $0.secretsToSet > 0 }) {
        Text(verbatim: l.shared("configuration.import.result.connectors.secretsNote")).font(.footnote)
      }
      if created.contains(where: \.signsIn) {
        Text(verbatim: l.shared("configuration.import.result.connectors.signInNote")).font(.footnote)
        Text(verbatim: l.app("settings.extensions.connector.signIn.onDaemonComputer")).font(.footnote)
          .foregroundStyle(.secondary)
      }
    } header: {
      Text(verbatim: l.shared("configuration.import.result.totals.connectors"))
    }
    if !connectors.isEmpty {
      Section {
        ForEach(connectors.indices, id: \.self) { index in
          let connector = connectors[index]
          VStack(alignment: .leading, spacing: 2) {
            HStack {
              Text(verbatim: connector.name)
              Spacer()
              Text(verbatim: connectorOutcome(connector.status)).font(.footnote).foregroundStyle(.secondary)
            }
            if connector.status == .failed, let error = connector.error { ImportFailureReason(failure: error) }
          }
        }
      } header: {
        Text(verbatim: l.shared("configuration.import.tab.connectors"))
      }
    }
  }

  private func connectorOutcome(_ outcome: ControlOutput.ConnectorOutcome) -> String {
    switch outcome {
    case .created: l.shared("configuration.import.result.created")
    case .existing: l.shared("configuration.import.result.existing")
    default: l.shared("configuration.import.result.failed")
    }
  }

  // MARK: Settings

  /// What came of the settings: why they could not be applied, the default clone directory that stays written, and the
  /// settings this app holds that were applied here.
  @ViewBuilder
  private func settingsSection(_ inspection: ImportReviewState.Inspection) -> some View {
    if let error = result.settingsError {
      failureSection(
        title: l.shared("configuration.import.result.settings.failedTitle"), error: error,
        key: "configuration.import.result.settings")
    }
    if result.settingsError != nil, let dir = result.cloneDirApplied {
      Section {
        Text(verbatim: dir).font(.system(.footnote, design: .monospaced))
        Text(verbatim: l.shared("configuration.import.result.cloneDir.beforeFailure")).font(.footnote)
      } header: {
        Text(verbatim: l.shared("settings.cloneDir.label"))
      }
    }
    let applied = flow.appliedHere
    if applied != ClientSettingsDocument.Values() {
      Section {
        if let theme = applied.theme {
          row(l.shared("settings.theme.label"), l.shared("settings.theme.\(theme.rawValue)"))
        }
        if let style = applied.markdownStyle { row(l.shared("settings.markdownStyle.label"), style.name) }
        if let size = applied.terminalFontSize {
          row(l.shared("settings.terminalFontSize.label"), l.shared("configuration.import.value.pixels", String(size)))
        }
        if let sessions = applied.sessions {
          row(l.shared("settings.sort.sessions.label"), l.shared("settings.sort.option.\(sessions.rawValue)"))
        }
        if let active = applied.activeProjects {
          row(l.shared("settings.sort.activeProjects.label"), l.shared("settings.sort.option.\(active.rawValue)"))
        }
        if let inactive = applied.inactiveProjects {
          row(l.shared("settings.sort.inactiveProjects.label"), l.shared("settings.sort.option.\(inactive.rawValue)"))
        }
      } header: {
        Text(verbatim: l.shared("settings.title"))
      }
    }
  }

  private func row(_ name: String, _ value: String) -> some View {
    HStack {
      Text(verbatim: name)
      Spacer()
      Text(verbatim: value).foregroundStyle(.secondary)
    }
  }

  /// A settings write that failed: the reason, and where a setting changed meanwhile, what to do about it.
  private func failureSection(title: String, error: ControlOutput.ImportFailure, key: String) -> some View {
    Section {
      if error.code == "write_conflict" {
        Text(verbatim: l.shared("\(key).conflict")).font(.footnote)
        Text(verbatim: l.shared("\(key).conflict.remedy", l.shared("settings.title"))).font(.footnote)
          .foregroundStyle(.secondary)
      } else {
        // The desktop's alert for a failed write keeps the daemon's text behind its details.
        Text(verbatim: l.shared("\(key).failed", l.sentence(error.daemonError))).font(.footnote)
        FailureDetails(l.unwordedText(error.daemonError))
      }
    } header: {
      Label {
        Text(verbatim: title)
      } icon: {
        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
      }
      .textCase(nil)
    }
  }
}

/// Why an item was not imported, and the daemon's text its words leave out behind Error details, as the desktop's
/// `FailureReason` shows it.
private struct ImportFailureReason: View {
  let failure: ControlOutput.ImportFailure
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(verbatim: l.sentence(failure.daemonError)).font(.footnote).foregroundStyle(.red)
      FailureDetails(l.unwordedText(failure.daemonError))
    }
  }
}
