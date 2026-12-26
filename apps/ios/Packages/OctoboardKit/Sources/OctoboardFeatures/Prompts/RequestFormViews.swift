import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// What a request's form stands at: the values an approval sends, and whether Approve has to wait (the account chosen
/// cannot take the session, say). The sheet works it out itself rather than hearing it from the form's rows: a form
/// creates only the rows near the screen, while its buttons are always there.
struct RequestFormReport: Equatable {
  var edits = RequestForms.Edits()
  var unavailable = false
}

/// The warning under an account whose last sharing change did not finish: a session launched on it may find its
/// configuration and conversations incomplete. The sheet is the confirmation, so this is all it says.
private struct IncompleteSharingSection: View {
  let account: ControlOutput.Account?
  @Environment(\.localizer) private var l

  var body: some View {
    if let account {
      Section {
        HStack(alignment: .firstLineCenter, spacing: 4) {
          LucideIcon.triangleAlert.view().foregroundStyle(SemanticForeground.warningMark.color)
          VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: l.shared("dialog.sessionRequest.incompleteTitle", l.isolated(account.name))).fontWeight(
              .semibold
            ).firstLineCenterGuide()
            Text(verbatim: l.shared("dialog.sessionRequest.incomplete")).font(.footnote)
          }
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
  /// What the user has chosen so far.
  struct Draft {
    var account: String?
    var picked = LaunchRules.Overrides()
  }

  /// The form with `draft` filled in; nil without the session or its workspace, when there is nothing to change and an
  /// approval carries the request's own values.
  struct Resolved {
    let session: ControlOutput.Session
    let entries: [AccountSwitching.Entry]
    let check: RequestForms.SwitchCheck
    let start: (launch: ControlOutput.Launch, inherited: ControlOutput.Launch, display: ControlOutput.ModelDisplay?)
    let report: RequestFormReport

    @MainActor
    init?(_ request: ControlOutput.Event.SessionRequest, draft: Draft, store: DeviceStore, now: Int, _ l: Localizer) {
      guard let session = request.target.flatMap({ store.sessions[$0] }),
        let workspace = store.workspaces[request.workspace]
      else { return nil }
      self.session = session
      entries = RequestForms.switchEntries(
        session: session, account: draft.account, context: store.launchContext(now: now),
        defaultName: l.shared("settings.accounts.defaultName"))
      check = RequestForms.switchCheck(session: session, account: draft.account, entries: entries)
      start = RequestForms.switchStart(
        session: session, workspace: workspace, project: request.project.flatMap { store.projects[$0] },
        providers: store.providers)
      report = RequestFormReport(
        edits: RequestForms.switchEdits(account: draft.account, picked: draft.picked, start: start.launch),
        unavailable: check.unavailable)
    }
  }

  let client: DeviceClient
  let resolved: Resolved?
  @Binding var draft: Draft
  /// The time the quota of a used-up account is measured against.
  let clock: Int

  @Environment(\.localizer) private var l
  @State private var advanced = true

  private var store: DeviceStore { client.store }
  private var account: String? { draft.account }

  var body: some View {
    if let resolved {
      sections(resolved)
    } else {
      Color.clear.frame(height: 0).listRowBackground(Color.clear)
    }
  }

  @ViewBuilder
  private func sections(_ resolved: Resolved) -> some View {
    let (session, entries, check, start) = (resolved.session, resolved.entries, resolved.check, resolved.start)
    let shown = LaunchRules.applying(start.launch, draft.picked)
    let held = heldSwitches(start.launch.compatibility)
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
        LabeledPicker(
          selection: Binding(
            get: { missing ? "\u{0}" : (account ?? "") },
            set: { key in if let entry = entries.first(where: { $0.id == key }) { draft.account = entry.account } })
        ) {
          ForEach(entries) { entry in
            let reason = block(entry, session: session, entries: entries)
            // The account the session is on is never offered, so it is not marked used up.
            accountOption(
              l, agent: session.agent, name: entry.name, quota: entry.quota,
              exhaustedBy: entry.current ? nil : entry.exhaustedBy,
              note: l.requestNote(entry, block: reason, now: clock),
              disabled: disabled(entry, session: session, entries: entries), providers: store.providers, now: clock
            )
            .tag(entry.id)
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
            if let field = check.field {
              Text(verbatim: text(field)).foregroundStyle(SemanticForeground.fieldError.color)
            }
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
          ? "dialog.agentSettings.sameAsProject" : "dialog.agentSettings.sameAsWorkspace",
        note: l.shared("dialog.sessionRequest.switch.launchNoteLaunch"), expanded: $advanced,
        onModel: { pick(\.model, $0, start: start.launch.model) },
        onEffort: { pick(\.effort, $0, start: start.launch.effort) },
        onSwitch: { draft.picked.compatibility[$0] = .some($1) })
    }
  }

  /// The switches the form holds a value for: the session's own with what the user picked applied.
  private func heldSwitches(_ own: [String: Bool]) -> [String: Bool] {
    var held = own
    for (setting, value) in draft.picked.compatibility {
      if let value { held[setting] = value } else { held.removeValue(forKey: setting) }
    }
    return held
  }

  private func warning(_ message: String) -> some View {
    Label {
      Text(verbatim: message)
    } icon: {
      LucideIcon.triangleAlert.view().foregroundStyle(SemanticForeground.warningMark.color)
    }
    .labelStyle(.compactInline)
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
      draft.picked[keyPath: field] = .absent
    } else {
      draft.picked[keyPath: field] = value.map { .value($0) } ?? .null
    }
  }
}

extension Localizer {
  /// The note of an account in a switch request's form. The account the session is on is never offered, so that it is
  /// turned off or used up is not said of it: its usage is.
  func requestNote(_ entry: AccountSwitching.Entry, block: AccountSwitching.Block?, now: Int) -> AccountOptionNote {
    if entry.current { return AccountOptionNote(status: shared("dialog.sessionRequest.switch.current")) }
    if entry.disabled { return AccountOptionNote(text: shared("accountChoice.disabled.reason"), replacesUsage: true) }
    return AccountOptionNote(text: switchNote(entry, block: block, now: now), replacesUsage: block != nil)
  }
}

// MARK: - Handoff

/// The form of a request to hand a session off (`docs/product/handing-off-sessions.md`): the agent, never the session's
/// own, joined with its account, and the model, reasoning effort and switches, all as the user's own Hand off dialog
/// has them, starting on what the call asked for. It cannot be approved while the session cannot be handed off.
struct HandoffRequestSections: View {
  /// What the user has chosen so far, starting on what the call asked for.
  struct Draft {
    var picks: LaunchPicks
    var touched = false

    init(_ request: ControlOutput.Event.SessionRequest) { picks = RequestForms.handoffPicks(request) }
  }

  /// The form with `draft` filled in; nil without the workspace, when there is nothing to change and an approval carries
  /// the request's own values.
  struct Resolved {
    let original: ControlOutput.Session?
    let project: ControlOutput.Project?
    let context: LaunchContext
    let choice: LaunchChoice
    let hold: RequestForms.HandoffHold?
    let gone: Bool
    let report: RequestFormReport

    @MainActor
    init?(_ request: ControlOutput.Event.SessionRequest, draft: Draft, store: DeviceStore, now: Int, _ l: Localizer) {
      guard let workspace = store.workspaces[request.workspace] else { return nil }
      original = request.target.flatMap { store.sessions[$0] }
      project = request.project.flatMap { store.projects[$0] }
      context = store.launchContext(now: now)
      let defaultName = l.shared("settings.accounts.defaultName")
      choice = LaunchChoices.resolve(
        draft.picks,
        LaunchChoiceInput(
          workspace: workspace, project: project, projectSession: request.kind == .project, exclude: original?.agent,
          context: context, defaultName: defaultName))
      hold = original.flatMap { session in
        RequestForms.handoffHold(
          session, switching: session.switchingAccount == true,
          ownChanging: session.accountId.flatMap { store.accountSharing[$0] }?.progress != nil)
      }
      gone = RequestForms.handoffPresetGone(
        request, touched: draft.touched, context: context, defaultName: defaultName, excluding: original?.agent)
      report = RequestFormReport(
        edits: RequestForms.handoffEdits(choice),
        unavailable: RequestForms.handoffUnavailable(resolved: choice, hold: hold, presetGone: gone))
    }
  }

  let client: DeviceClient
  let resolved: Resolved?
  @Binding var draft: Draft

  @Environment(\.localizer) private var l
  @State private var advanced = false

  private var store: DeviceStore { client.store }

  var body: some View {
    if let resolved {
      sections(resolved)
    } else {
      Color.clear.frame(height: 0).listRowBackground(Color.clear)
    }
  }

  @ViewBuilder
  private func sections(_ form: Resolved) -> some View {
    let (resolved, project, hold, gone) = (form.choice, form.project, form.hold, form.gone)
    let background = form.original?.backgroundTasks?.count ?? 0
    Group {
      if let hold {
        Section {
          Label {
            Text(verbatim: l.shared(hold.messageKey))
          } icon: {
            LucideIcon.triangleAlert.view().foregroundStyle(SemanticForeground.warningMark.color)
          }
          .labelStyle(.compactInline)
        }
      }
      HandoffBackgroundWarning(count: background)
      if resolved.blocked {
        Section {
          Text(verbatim: l.shared("dialog.handoff.noOtherAgent")).foregroundStyle(SemanticForeground.dangerText.color)
        }
      } else {
        AgentAccountSection(
          store: store, context: form.context, choice: resolved, agentLabel: l.shared("dialog.handoff.agent"),
          onPickAgent: {
            draft.touched = true
            draft.picks.pickAgent($0)
          },
          onPickAccount: {
            draft.touched = true
            draft.picks.pick($0)
          })
        if gone {
          Section {
            Text(verbatim: l.shared("dialog.sessionRequest.handoff.presetGone")).foregroundStyle(
              SemanticForeground.dangerText.color)
          }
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
          followKey: project != nil ? "dialog.agentSettings.sameAsProject" : "dialog.agentSettings.sameAsWorkspace",
          note: l.shared(
            project != nil ? "dialog.handoff.launchInheritanceNote" : "dialog.handoff.workspaceLaunchInheritanceNote"),
          expanded: $advanced,
          onModel: { draft.picks.setModel($0, agent: resolved.choice.agent) },
          onEffort: { draft.picks.setEffort($0, agent: resolved.choice.agent) },
          onSwitch: { draft.picks.setSwitch($0, $1, agent: resolved.choice.agent) }
        )
        .disabled(gone)
      }
    }
  }
}
