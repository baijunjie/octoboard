import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// What a request's form ended on, reported to the sheet that holds it: the values an approval sends, and whether
/// Approve has to wait (the account chosen cannot take the session, say).
struct RequestFormReport: Equatable {
  var edits: RequestForms.Edits
  var unavailable: Bool
}

/// The warning under an account whose last sharing change did not finish: a session launched on it may find its
/// configuration and conversations incomplete. The sheet is the confirmation, so this is all it says.
private struct IncompleteSharingSection: View {
  let account: ControlOutput.Account?
  @Environment(\.localizer) private var l

  var body: some View {
    if let account {
      Section {
        Label {
          VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: l.shared("dialog.sessionRequest.incompleteTitle", l.isolated(account.name))).fontWeight(
              .semibold)
            Text(verbatim: l.shared("dialog.sessionRequest.incomplete")).font(.footnote)
          }
        } icon: {
          Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
        }
      }
    }
  }
}

// MARK: - Switch

/// The form of a request to switch a session's account (`docs/product/switching-session-accounts.md`): the account,
/// starting on the one asked for and never the one the session is on, and the model, reasoning effort and switches,
/// starting on the session's own. The ones the user changes become the session's own; those left alone are not sent.
struct SwitchRequestSections: View {
  let client: DeviceClient
  let request: ControlOutput.Event.SessionRequest
  var onReport: (RequestFormReport) -> Void

  @Environment(\.localizer) private var l
  @State private var account: String?
  @State private var picked = LaunchRules.Overrides()
  @State private var advanced = true
  @State private var clock = nowMilliseconds()

  init(
    client: DeviceClient, request: ControlOutput.Event.SessionRequest, onReport: @escaping (RequestFormReport) -> Void
  ) {
    self.client = client
    self.request = request
    self.onReport = onReport
    _account = State(initialValue: request.account)
  }

  private var store: DeviceStore { client.store }

  var body: some View {
    Group {
      if let target = request.target, let session = store.sessions[target],
        let console = store.consoles[request.console]
      {
        sections(session: session, console: console)
      } else {
        Color.clear.frame(height: 0).listRowBackground(Color.clear)
      }
    }
    // The quota a used-up account waits on is read again as its reset passes.
    .onReceive(Timer.publish(every: 30, on: .main, in: .common).autoconnect()) { _ in clock = nowMilliseconds() }
    // Without the session or its console there is nothing to change: the approval carries the request's own values.
    .onChange(of: request.target.flatMap { store.sessions[$0] } == nil, initial: true) { _, gone in
      if gone { onReport(RequestFormReport(edits: RequestForms.Edits(), unavailable: false)) }
    }
  }

  @ViewBuilder
  private func sections(session: ControlOutput.Session, console: ControlOutput.Console) -> some View {
    let context = store.launchContext(now: clock)
    let entries = RequestForms.switchEntries(
      session: session, account: account, context: context, defaultName: l.shared("settings.accounts.defaultName"))
    let check = RequestForms.switchCheck(session: session, account: account, entries: entries)
    let start = RequestForms.switchStart(
      session: session, console: console, project: request.project.flatMap { store.projects[$0] },
      providers: store.providers)
    let shown = LaunchRules.applying(start.launch, picked)
    let held = heldSwitches(start.launch.compatibility)
    let report = RequestFormReport(
      edits: RequestForms.switchEdits(account: account, picked: picked, start: start.launch),
      unavailable: check.unavailable)
    let missing = check.field == .accountGone
    Group {
      if check.sessionStarting {
        Section { warning(l.shared("dialog.sessionRequest.switch.starting")) }
      }
      if let hold = check.hold {
        Section {
          warning(
            l.shared(hold == .switching ? "accountChoice.switching.detail" : "accountChoice.ownSharingChange.detail"))
        }
      }
      Section {
        Picker(
          selection: Binding(
            get: { missing ? "\u{0}" : (account ?? "") },
            set: { key in if let entry = entries.first(where: { $0.id == key }) { account = entry.account } })
        ) {
          ForEach(entries) { entry in
            SwitchRequestRow(entry: entry, block: block(entry, session: session, entries: entries), now: clock)
              .tag(entry.id)
              .disabled(disabled(entry, session: session, entries: entries))
          }
        } label: {
          Text(verbatim: l.shared("dialog.sessionRequest.switch.account"))
        }
      } footer: {
        // The picker shows only the chosen account's name: a used-up one says so, and when it resets, beside why the
        // switch cannot be approved, if it cannot.
        let usedUp = missing ? nil : entries.first(where: { $0.account == account && !$0.current })?.exhaustedBy
        if check.field != nil || usedUp != nil {
          VStack(alignment: .leading, spacing: 4) {
            if let field = check.field { Text(verbatim: text(field)).foregroundStyle(.red) }
            if let usedUp { Text(verbatim: l.usedUpNote(usedUp, now: clock)) }
          }
        }
      }
      IncompleteSharingSection(
        account: missing
          ? nil
          : AccountRules.incomplete(account, accounts: store.settings?.accounts ?? [], sharing: store.accountSharing))
      AdvancedLaunchSection(
        client: client, store: store, agent: session.agent, account: session.accountId, display: start.display,
        inherited: start.inherited, model: shown.model, effort: shown.effort, heldSwitches: held,
        followKey: session.kind == .project
          ? "dialog.agentSettings.sameAsProject" : "dialog.agentSettings.sameAsConsole",
        note: l.shared("dialog.sessionRequest.switch.launchNoteLaunch"), expanded: $advanced,
        onModel: { pick(\.model, $0, start: start.launch.model) },
        onEffort: { pick(\.effort, $0, start: start.launch.effort) },
        onSwitch: { picked.compatibility[$0] = .some($1) })
    }
    .onChange(of: report, initial: true) { _, now in onReport(now) }
  }

  /// The switches the form holds a value for: the session's own with what the user picked applied.
  private func heldSwitches(_ own: [String: Bool]) -> [String: Bool] {
    var held = own
    for (setting, value) in picked.compatibility {
      if let value { held[setting] = value } else { held.removeValue(forKey: setting) }
    }
    return held
  }

  private func warning(_ message: String) -> some View {
    Label {
      Text(verbatim: message)
    } icon: {
      Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
    }
  }

  private func block(
    _ entry: AccountSwitching.Entry, session: ControlOutput.Session, entries: [AccountSwitching.Entry]
  ) -> AccountSwitching.Block? {
    AccountSwitching.block(
      entry, switching: session.switchingAccount == true,
      ownChanging: entries.contains { $0.current && $0.changingSharing })
  }

  private func disabled(
    _ entry: AccountSwitching.Entry, session: ControlOutput.Session, entries: [AccountSwitching.Entry]
  ) -> Bool {
    entry.current || entry.disabled
      || block(entry, session: session, entries: entries) != nil
  }

  private func text(_ field: RequestForms.SwitchFieldProblem) -> String {
    switch field {
    case .accountGone: l.shared("dialog.sessionRequest.switch.accountGone")
    case .alreadyOn(let name): l.shared("dialog.sessionRequest.switch.alreadyOn", l.isolated(name))
    case .account(let problem): l.problem(problem, store: store, now: clock)
    }
  }

  /// A value picked back to the session's own is no edit: the field follows the session again.
  private func pick(_ field: WritableKeyPath<LaunchRules.Overrides, Tristate<String>>, _ value: String?, start: String?)
  {
    if value == start {
      picked[keyPath: field] = .absent
    } else {
      picked[keyPath: field] = value.map { .value($0) } ?? .null
    }
  }
}

/// An account a session can be switched to, with why it cannot be chosen or that it is used up.
private struct SwitchRequestRow: View {
  let entry: AccountSwitching.Entry
  let block: AccountSwitching.Block?
  let now: Int
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(alignment: .leading) {
      HStack {
        Text(verbatim: entry.name)
        if entry.current {
          Text(verbatim: l.shared("dialog.sessionRequest.switch.current")).font(.caption).foregroundStyle(.secondary)
        }
      }
      if let note { Text(verbatim: note).font(.caption).foregroundStyle(.secondary) }
    }
  }

  private var note: String? {
    if entry.disabled && !entry.current { return l.shared("accountChoice.disabled.reason") }
    switch block {
    case .signedOut?: return l.shared("accountChoice.signedOut.reason")
    case .switching?: return l.shared("accountChoice.switching.detail")
    case .sharingChange?: return l.shared("accountChoice.sharingChange.detail")
    case .ownSharingChange?: return l.shared("accountChoice.ownSharingChange.detail")
    case nil:
      guard !entry.current, let window = entry.exhaustedBy else { return nil }
      return l.usedUpNote(window, now: now)
    }
  }
}

// MARK: - Handoff

/// The form of a request to hand a session off (`docs/product/handing-off-sessions.md`): the agent, never the session's
/// own, joined with its account, and the model, reasoning effort and switches, all as the user's own Hand off dialog
/// has them, starting on what the call asked for. It cannot be approved while the session cannot be handed off.
struct HandoffRequestSections: View {
  let client: DeviceClient
  let request: ControlOutput.Event.SessionRequest
  var onReport: (RequestFormReport) -> Void

  @Environment(\.localizer) private var l
  @State private var picks: LaunchPicks
  @State private var touched = false
  @State private var advanced = false
  @State private var clock = nowMilliseconds()

  init(
    client: DeviceClient, request: ControlOutput.Event.SessionRequest, onReport: @escaping (RequestFormReport) -> Void
  ) {
    self.client = client
    self.request = request
    self.onReport = onReport
    _picks = State(initialValue: RequestForms.handoffPicks(request))
  }

  private var store: DeviceStore { client.store }

  var body: some View {
    Group {
      if let console = store.consoles[request.console] {
        sections(console: console)
      } else {
        Color.clear.frame(height: 0).listRowBackground(Color.clear)
      }
    }
    // The quota a used-up account waits on is read again as its reset passes.
    .onReceive(Timer.publish(every: 30, on: .main, in: .common).autoconnect()) { _ in clock = nowMilliseconds() }
    // Without the console there is nothing to change: the approval carries the request's own values.
    .onChange(of: store.consoles[request.console] == nil, initial: true) { _, gone in
      if gone { onReport(RequestFormReport(edits: RequestForms.Edits(), unavailable: false)) }
    }
  }

  @ViewBuilder
  private func sections(console: ControlOutput.Console) -> some View {
    let original = request.target.flatMap { store.sessions[$0] }
    let project = request.project.flatMap { store.projects[$0] }
    let context = store.launchContext(now: clock)
    let defaultName = l.shared("settings.accounts.defaultName")
    let resolved = LaunchChoices.resolve(
      picks,
      LaunchChoiceInput(
        console: console, project: project, projectSession: request.kind == .project, exclude: original?.agent,
        context: context, defaultName: defaultName))
    let hold = original.flatMap { session in
      RequestForms.handoffHold(
        session, switching: session.switchingAccount == true,
        ownChanging: session.accountId.flatMap { store.accountSharing[$0] }?.progress != nil)
    }
    let gone = RequestForms.handoffPresetGone(
      request, touched: touched, context: context, defaultName: defaultName, excluding: original?.agent)
    let report = RequestFormReport(
      edits: RequestForms.handoffEdits(resolved),
      unavailable: RequestForms.handoffUnavailable(resolved: resolved, hold: hold, presetGone: gone))
    let background = original?.backgroundTasks?.count ?? 0
    Group {
      if let hold {
        Section {
          Label {
            Text(verbatim: l.shared(hold.messageKey))
          } icon: {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
          }
        }
      }
      HandoffBackgroundWarning(count: background)
      if resolved.blocked {
        Section { Text(verbatim: l.shared("dialog.handoff.noOtherAgent")).foregroundStyle(.red) }
      } else {
        AgentAccountSection(
          store: store, context: context, choice: resolved, agentLabel: l.shared("dialog.handoff.agent"),
          onPickAgent: {
            touched = true
            picks.pickAgent($0)
          },
          onPickAccount: {
            touched = true
            picks.pick($0)
          })
        if gone {
          Section { Text(verbatim: l.shared("dialog.sessionRequest.handoff.presetGone")).foregroundStyle(.red) }
        }
        IncompleteSharingSection(
          account: gone
            ? nil
            : AccountRules.incomplete(
              resolved.choice.account, accounts: store.settings?.accounts ?? [], sharing: store.accountSharing))
        AdvancedLaunchSection(
          client: client, store: store, agent: resolved.choice.agent, account: resolved.choice.account,
          display: resolved.display, inherited: resolved.inherited, model: resolved.effective.model,
          effort: resolved.effective.effort, heldSwitches: resolved.overrides.compatibility.compactMapValues { $0 },
          followKey: project != nil ? "dialog.agentSettings.sameAsProject" : "dialog.agentSettings.sameAsConsole",
          note: l.shared(
            project != nil ? "dialog.handoff.launchInheritanceNote" : "dialog.handoff.consoleLaunchInheritanceNote"),
          expanded: $advanced,
          onModel: { picks.setModel($0, agent: resolved.choice.agent) },
          onEffort: { picks.setEffort($0, agent: resolved.choice.agent) },
          onSwitch: { picks.setSwitch($0, $1, agent: resolved.choice.agent) }
        )
        .disabled(gone)
      }
    }
    .onChange(of: report, initial: true) { _, now in onReport(now) }
  }
}
