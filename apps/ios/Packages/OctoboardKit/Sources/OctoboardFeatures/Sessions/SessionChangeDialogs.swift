import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The dialogs that change a running session: hand it off to another agent, switch its account, change its model or
/// reasoning effort.
enum SessionChangeDialogs {
  @MainActor
  static func handoff(client: DeviceClient, session: ControlOutput.Session, navigation: Binding<NavigationState>? = nil)
    -> SheetRoute
  {
    SheetRoute(id: "handoff-\(session.id)") {
      HandoffDialogView(client: client, session: session, navigation: navigation)
    }
  }

  @MainActor
  static func switchAccount(client: DeviceClient, session: ControlOutput.Session) -> SheetRoute {
    SheetRoute(id: "switch-account-\(session.id)") { SwitchAccountDialogView(client: client, session: session) }
  }

  @MainActor
  static func changeModel(client: DeviceClient, session: ControlOutput.Session) -> SheetRoute {
    SheetRoute(id: "change-model-\(session.id)") { SessionModelDialogView(client: client, session: session) }
  }
}

/// The session name that heads the controls of a change dialog.
struct SessionChangeHeader: View {
  let title: String

  var body: some View {
    FormSectionHeader(title: title)
      .textCase(nil)
      .fixedSize(horizontal: false, vertical: true)
      .accessibilityIdentifier("session.change.context")
  }
}

/// The failure modal of a dialog whose purpose is gone, with only its acknowledgement.
private struct BlockedView: View {
  let title: String
  let message: String
  /// The refusal of a change that was out when the dialog lost its purpose.
  @Binding var failure: DialogFailure?
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.deviceClient) private var client

  var body: some View {
    ContentUnavailableView {
      Label {
        Text(verbatim: title)
      } icon: {
        LucideIcon.triangleAlert.view(size: 48)
      }
    } description: {
      Text(verbatim: message)
    } actions: {
      Button(l.shared("error.acknowledge")) { sheets?.dismiss() }
        .buttonStyle(.primary)
    }
    // Inside what lends the page, which then waits for the failure to be acknowledged.
    .dialogFailure($failure)
    .lending(
      title,
      LentDialog(
        message: message,
        buttons: [.dismiss(l.shared("error.acknowledge")) { sheets?.dismiss() }]),
      to: client)
  }
}

// MARK: - Hand off

/// Hands a session off to a new session of another agent (`handoff_session`, see
/// `docs/product/handing-off-sessions.md`). The receiving agent is never the session's own; a used-up account may
/// receive it, its used-up note shown beside it.
struct HandoffDialogView: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  var navigation: Binding<NavigationState>?

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.colorScheme) private var colorScheme

  private enum Inspection {
    case pending
    case found(Int)
    /// The check failed, and why where a request's failure says it.
    case failed(RequestError?)
  }

  @State private var picks = LaunchPicks()
  @State private var advanced = false
  @State private var inspection = Inspection.pending
  @State private var retries = 0
  @State private var busy = false
  @State private var failure: DialogFailure?
  @State private var incomplete: String?
  @State private var frozen: HandoffRules.Moves?
  /// The original's background tasks as they were when the handoff began, kept while it runs, since the daemon's
  /// archive would otherwise empty the count under the dialog.
  @State private var frozenBackground: Int?
  @State private var clock = nowMilliseconds()

  private var store: DeviceStore { client.store }

  var body: some View {
    NavigationStack {
      Group {
        if let workspace = store.workspaces[session.workspaceId] {
          form(workspace: workspace, project: session.projectId.flatMap { store.projects[$0] })
        } else {
          LoadingIndicator()
            .dialogFailure($failure)
        }
      }
      .navigationTitle(Text(verbatim: l.shared("dialog.handoff.title")))
      .navigationBarTitleDisplayModeInline()
    }
    // The quota a used-up account waits on is read again as its reset passes.
    .onReceive(Timer.publish(every: 30, on: .main, in: .common).autoconnect()) { _ in clock = nowMilliseconds() }
    .lendingForm(l.shared("dialog.handoff.title"), on: client)
    .interactiveDismissDisabled(busy)
  }

  @ViewBuilder
  private func form(workspace: ControlOutput.Workspace, project: ControlOutput.Project?) -> some View {
    let context = store.launchContext(now: clock)
    let input = LaunchChoiceInput(
      workspace: workspace, project: project, projectSession: session.kind == .project, exclude: session.agent,
      context: context, defaultName: l.shared("settings.accounts.defaultName"))
    let resolved = LaunchChoices.resolve(picks, input)
    if resolved.blocked {
      BlockedView(
        title: l.shared("dialog.handoff.blockedTitle"), message: l.shared("dialog.handoff.noOtherAgent"),
        failure: $failure)
    } else {
      Form {
        HandoffBackgroundWarning(count: backgroundCount)
        AgentAccountSection(
          store: store, context: context, choice: resolved, agentLabel: l.shared("dialog.handoff.agent"),
          headerTitle: l.isolated(sessionDisplayTitle(session)), footerNote: l.shared("dialog.handoff.message"),
          onPickAgent: { picks.pickAgent($0) }, onPickAccount: { picks.pick($0) })
        movesSection
        AdvancedLaunchSection(
          client: client, store: store, agent: resolved.choice.agent, account: resolved.choice.account,
          display: resolved.display, inherited: resolved.inherited, model: resolved.effective.model,
          effort: resolved.effective.effort, heldSwitches: resolved.overrides.compatibility.compactMapValues { $0 },
          followKey: project != nil ? "dialog.agentSettings.sameAsProject" : "dialog.agentSettings.sameAsWorkspace",
          note: l.shared(
            project != nil ? "dialog.handoff.launchInheritanceNote" : "dialog.handoff.workspaceLaunchInheritanceNote"),
          expanded: $advanced,
          onModel: { picks.setModel($0, agent: resolved.choice.agent) },
          onEffort: { picks.setEffort($0, agent: resolved.choice.agent) },
          onSwitch: { picks.setSwitch($0, $1, agent: resolved.choice.agent) })
      }
      .scrollEdgeFade()
      .loadingToast(busy ? l.shared("common.loading") : nil)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          CloseButton(title: l.shared("common.cancel")) { sheets?.dismiss() }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button {
            submit(resolved)
          } label: {
            Text(verbatim: l.shared("dialog.handoff.confirm"))
          }
          .disabled(resolved.problem != nil)
          .disabled(busy)
        }
      }
      .announcingHandoffBackground(backgroundCount, l)
      .task(id: retries) { await inspect() }
      .lentConfirmationDialog(
        l.shared("dialog.incompleteLaunch.title"),
        isPresented: Binding(get: { incomplete != nil }, set: { if !$0 { incomplete = nil } }), on: client
      ) {
        incompleteLaunch {
          incomplete = nil
          send(resolved)
        }
      }
      .dialogFailure($failure)
    }
  }

  private func incompleteLaunch(_ launch: @escaping @MainActor () -> Void) -> LentDialog {
    LentDialog(
      message: l.shared("dialog.incompleteLaunch.message", l.isolated(incomplete ?? "")),
      buttons: [
        LentButton(label: l.shared("dialog.incompleteLaunch.confirm"), effect: .confirm, action: launch),
        .dismiss(l.shared("common.cancel")) { incomplete = nil },
      ])
  }

  /// How many background tasks the original has running, as the store has it now.
  private var liveBackgroundCount: Int { store.sessions[session.id]?.backgroundTasks?.count ?? 0 }

  /// The count the warning shows: kept as it was while the handoff runs.
  private var backgroundCount: Int { frozenBackground ?? liveBackgroundCount }

  /// What moves with the session, from what the store knows and the daemon's inspection of its branches. The list is
  /// kept as it was while the handoff runs, since the daemon's rebinding would empty it.
  private var movesSection: some View {
    let moves = frozen ?? HandoffRules.moves(of: session, store: store)
    return Section {
      if case .pending = inspection, session.kind != .hub {
        Text(verbatim: l.shared("dialog.handoff.movesChecking")).foregroundStyle(.secondary)
      }
      if case .found(let branches) = inspection, branches > 0 {
        Text(verbatim: l.shared("dialog.handoff.movesBranches", branches))
      }
      if moves.owned > 0 { Text(verbatim: l.shared("dialog.handoff.movesSessions", moves.owned)) }
      if let owner = moves.ownerTitle { Text(verbatim: l.shared("dialog.handoff.movesOwner", l.isolated(owner))) }
      if case .failed(let error) = inspection {
        Button {
          retries += 1
        } label: {
          Label {
            Text(verbatim: l.shared("dialog.handoff.movesBranchesFailed"))
          } icon: {
            Image(lucide: .circleAlert).foregroundStyle(SemanticForeground.dangerMark.color)
          }
          .labelStyle(.titleAndIcon)
        }
        // Why, as the desktop's retry mark's popover says it: the failure's sentence, its text behind Error details.
        if let error {
          VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: l.failureSentence(error)).font(.footnote).foregroundStyle(.secondary)
            FailureDetails(l.failureDetail(error))
          }
        }
      } else if nothingMoves(moves) {
        Text(verbatim: l.shared("dialog.handoff.movesNothing"))
      }
    } header: {
      Text(verbatim: l.shared("dialog.handoff.moves"))
    }
  }

  private func nothingMoves(_ moves: HandoffRules.Moves) -> Bool {
    if case .pending = inspection, session.kind != .hub { return false }
    if case .found(let branches) = inspection, branches > 0 { return false }
    return moves.owned == 0 && moves.ownerTitle == nil
  }

  private func inspect() async {
    guard session.kind != .hub else {
      inspection = .found(0)
      return
    }
    inspection = .pending
    do {
      let reply = try await client.request(SessionRequests.inspectBranches(session: session.id))
      guard !Task.isCancelled else { return }
      if case .sessionBranchesInspected(let found) = reply {
        inspection = .found(HandoffRules.branchCount(found.items))
      } else {
        inspection = .failed(nil)
      }
    } catch {
      guard !Task.isCancelled else { return }
      inspection = .failed(error)
    }
  }

  private func submit(_ resolved: LaunchChoice) {
    // Pending while its request is out: a second press does nothing.
    guard !busy else { return }
    if let held = AccountRules.incomplete(
      resolved.choice.account, accounts: store.settings?.accounts ?? [], sharing: store.accountSharing)
    {
      incomplete = held.name
    } else {
      send(resolved)
    }
  }

  private func send(_ resolved: LaunchChoice) {
    frozen = HandoffRules.moves(of: session, store: store)
    frozenBackground = liveBackgroundCount
    busy = true
    let body = SessionRequests.handoff(
      session: session.id, choice: resolved.choice, overrides: resolved.overrides,
      appearance: colorScheme.terminalAppearance)
    Task {
      defer {
        busy = false
        frozen = nil
        frozenBackground = nil
      }
      do {
        let reply = try await client.request(body)
        if case .sessionOpened(let opened) = reply { select(opened.session.id) }
        sheets?.dismiss()
      } catch {
        let error = error as? RequestError ?? .connectionLost
        // The receiving session is running and the work has moved, so the handoff is done whatever the rest of it could
        // not do: the dialog has nothing left to try again, and the alert says what remains.
        var failed = l.failure(error, title: l.shared("dialog.handoff.failedTitle"))
        if let receiving = HandoffRules.afterMoveReceiving(error) {
          select(receiving)
          failed.closesDialog = true
        }
        failure = failed
      }
    }
  }

  private func select(_ id: String) {
    guard let navigation, let opened = store.sessions[id] else { return }
    navigation.wrappedValue.selectSession(opened)
  }
}

// MARK: - Switch account

/// Switches the session, or everything bound under it or every session of its agent in its workspace, to another account
/// of the same agent (see `docs/product/switching-session-accounts.md`).
struct SwitchAccountDialogView: View {
  let client: DeviceClient
  let session: ControlOutput.Session

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.colorScheme) private var colorScheme

  @State private var selection: String?
  @State private var scope = AccountSwitching.Scope.session
  @State private var busy = false
  @State private var failure: DialogFailure?
  @State private var incomplete: String?
  @State private var clock = nowMilliseconds()

  private var store: DeviceStore { client.store }
  private var live: ControlOutput.Session { store.sessions[session.id] ?? session }

  private func entries() -> [AccountSwitching.Entry] {
    AccountSwitching.entries(
      session: live, context: store.launchContext(now: clock), defaultName: l.shared("settings.accounts.defaultName"))
  }

  private func block(_ entry: AccountSwitching.Entry) -> AccountSwitching.Block? {
    let own = live.accountId.flatMap { store.accountSharing[$0] }?.progress != nil
    return AccountSwitching.block(entry, switching: SessionHolds.holdsAccountSwitch(live, in: store), ownChanging: own)
  }

  var body: some View {
    NavigationStack {
      let entries = entries()
      let candidates = entries.filter { !$0.current }
      let target = candidates.first { $0.id == selection } ?? candidates.first { block($0) == nil } ?? candidates.first
      let session = store.sessions[session.id]
      if session == nil {
        BlockedView(
          title: l.shared("dialog.switchAccount.failedTitle"), message: l.shared("daemon.session_not_running"),
          failure: $failure)
      } else {
        form(entries: candidates, target: target)
      }
    }
    // The quota a used-up account waits on is read again as its reset passes.
    .onReceive(Timer.publish(every: 30, on: .main, in: .common).autoconnect()) { _ in clock = nowMilliseconds() }
    .interactiveDismissDisabled(busy)
  }

  private func countsFor(account: String?) -> (session: Int, workspace: Int) {
    (
      AccountSwitching.targets(session: live, account: account, scope: .session, sessions: store.sessions).count,
      AccountSwitching.targets(session: live, account: account, scope: .workspace, sessions: store.sessions).count
    )
  }

  private func form(entries: [AccountSwitching.Entry], target: AccountSwitching.Entry?) -> some View {
    let counts = target.map { countsFor(account: $0.account) } ?? (session: 0, workspace: 0)
    let hasScopeChoice = counts.workspace > counts.session
    let effective = hasScopeChoice ? scope : .session
    let several = effective == .workspace || counts.session > 1
    let agent = l.providerLabel(live.agent, store.providers)
    let showsScope = hasScopeChoice || counts.session != 1
    let consequence = l.shared(
      several
        ? "dialog.switchAccount.messageAllLaunch"
        : live.hasConversation ? "dialog.switchAccount.messageLaunch" : "dialog.switchAccount.messageFreshLaunch")
    let eligibility = l.shared("dialog.switchAccount.eligibility", l.isolated(agent))
    let switchHelp = VStack(alignment: .leading, spacing: 4) {
      Text(verbatim: consequence)
      Text(verbatim: eligibility)
    }
    return Form {
      Section {
        LabeledPicker(
          selection: Binding(get: { target?.id ?? "" }, set: { selection = $0 })
        ) {
          ForEach(entries) { entry in
            let reason = block(entry)
            accountOption(
              l, agent: live.agent, name: entry.name, quota: entry.quota, exhaustedBy: entry.exhaustedBy,
              note: AccountOptionNote(
                text: l.switchNote(entry, block: reason, now: clock), replacesUsage: reason != nil),
              disabled: reason != nil, providers: store.providers, now: clock
            )
            .tag(entry.id)
          }
        } label: {
          Text(verbatim: l.shared("dialog.agentSettings.account", l.isolated(agent)))
        }
      } header: {
        SessionChangeHeader(title: l.isolated(sessionDisplayTitle(live)))
      } footer: {
        if let window = target?.exhaustedBy {
          VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: l.usedUpNote(window, now: clock))
            if !showsScope { switchHelp }
          }
        } else if !showsScope {
          switchHelp
        }
      }
      if showsScope {
        Section {
          if hasScopeChoice {
            Picker(selection: $scope) {
              LabeledContent(l.shared("dialog.switchAccount.scopeSession")) { Text(verbatim: l.number(counts.session)) }
                .tag(AccountSwitching.Scope.session)
              LabeledContent(l.shared("dialog.switchAccount.scopeWorkspace")) {
                Text(verbatim: l.number(counts.workspace))
              }
              .tag(AccountSwitching.Scope.workspace)
            } label: {
              Text(verbatim: l.shared("dialog.switchAccount.scopeLabel"))
            }
            .pickerStyle(.inline)
            .systemPickerTint()
          } else {
            LabeledContent(l.shared("dialog.switchAccount.scopeSession")) { Text(verbatim: l.number(counts.session)) }
          }
        } footer: {
          switchHelp
        }
      }
    }
    .scrollEdgeFade()
    .navigationTitle(Text(verbatim: l.shared("dialog.switchAccount.title")))
    .navigationBarTitleDisplayModeInline()
    .loadingToast(busy ? l.shared("common.loading") : nil)
    .toolbar {
      ToolbarItem(placement: .cancellationAction) {
        CloseButton(title: l.shared("common.cancel")) { sheets?.dismiss() }
      }
      ToolbarItem(placement: .confirmationAction) {
        Button {
          confirm(target, scope: effective)
        } label: {
          Text(verbatim: l.shared("dialog.switchAccount.confirm"))
        }
        .disabled(target == nil || (effective == .workspace ? counts.workspace : counts.session) == 0)
        .disabled(busy)
      }
    }
    .lentConfirmationDialog(
      l.shared("dialog.incompleteLaunch.title"),
      isPresented: Binding(get: { incomplete != nil }, set: { if !$0 { incomplete = nil } }), on: client
    ) {
      LentDialog(
        message: l.shared("dialog.incompleteLaunch.message", l.isolated(incomplete ?? "")),
        buttons: [
          LentButton(label: l.shared("dialog.incompleteLaunch.confirm"), effect: .confirm) {
            incomplete = nil
            if let target { run(target, scope: effective) }
          },
          .dismiss(l.shared("common.cancel")) { incomplete = nil },
        ])
    }
    // Inside what lends the switch, which then waits for the failure to be acknowledged.
    .dialogFailure($failure)
    .lending(
      l.shared("dialog.switchAccount.title"),
      lentSwitch(
        target, scope: effective, count: effective == .workspace ? counts.workspace : counts.session,
        showsScope: showsScope, texts: [consequence, eligibility]),
      to: client)
  }

  /// The switch as the form stands, in words, for the lent dialog; `texts` are the form's own explanations.
  private func lentSwitch(
    _ target: AccountSwitching.Entry?, scope: AccountSwitching.Scope, count: Int, showsScope: Bool, texts: [String]
  ) -> LentDialog {
    var lines = [l.isolated(sessionDisplayTitle(live))]
    if let target {
      let agent = l.providerLabel(live.agent, store.providers)
      lines.append(l.shared("dialog.agentSettings.account", l.isolated(agent)) + ": " + target.name)
    }
    if showsScope {
      let key = scope == .workspace ? "dialog.switchAccount.scopeWorkspace" : "dialog.switchAccount.scopeSession"
      lines.append(l.shared("dialog.switchAccount.scopeLabel") + ": " + l.shared(key) + " " + l.number(count))
    }
    return LentDialog(
      message: (lines + texts).joined(separator: "\n\n"), subject: target?.id ?? "",
      buttons: [
        LentButton(label: l.shared("common.cancel"), effect: .dismiss) { sheets?.dismiss() },
        LentButton(
          label: l.shared("dialog.switchAccount.confirm"), effect: .confirm,
          isEnabled: target != nil && count != 0 && !busy
        ) { confirm(target, scope: scope) },
      ])
  }

  /// A refusal the daemon would make comes first, said in an alert with the dialog left open.
  private func confirm(_ target: AccountSwitching.Entry?, scope: AccountSwitching.Scope) {
    guard !busy, let target else { return }
    let title = l.shared("dialog.switchAccount.failedTitle")
    switch AccountSwitching.refusal(target) {
    case .disabled?:
      failure = DialogFailure(
        title: title, message: l.shared("accountChoice.disabled.refusal", l.isolated(target.name)))
    case .signedOut?:
      // Where the provider has no login flow and the directory is known, the way to log in is its own.
      let message = l.signedOut(
        name: target.name, store: store, agent: live.agent, account: target.account,
        otherwise: "accountChoice.signedOut.refusal")
      failure = DialogFailure(title: title, message: message)
    case nil:
      if let held = AccountRules.incomplete(
        target.account, accounts: store.settings?.accounts ?? [], sharing: store.accountSharing)
      {
        incomplete = held.name
      } else {
        run(target, scope: scope)
      }
    }
  }

  /// The set is read once Confirm is pressed and fixed from then on. The dialog stays open while the batch runs, and
  /// the failures are listed once it is done.
  private func run(_ target: AccountSwitching.Entry, scope: AccountSwitching.Scope) {
    let ids = AccountSwitching.targets(session: live, account: target.account, scope: scope, sessions: store.sessions)
      .map(
        \.id)
    let account = target.account
    let appearance = colorScheme.terminalAppearance
    let client = client
    busy = true
    Task {
      let outcome = await AccountSwitching.runBatch(
        ids: ids,
        title: { id in await client.store.sessions[id].map(sessionDisplayTitle) },
        skip: { id in
          guard let current = await client.store.sessions[id] else { return true }
          return !AccountSwitching.canSwitch(current, to: account)
        },
        // Each session is held as switching until the batch is done with it, so what waits on a switch waits on it
        // too (`SessionHolds.holdsAccountSwitch`) and its status shows it.
        held: { id, held in
          await MainActor.run {
            if held {
              client.store.queuedAccountSwitches.insert(id)
            } else {
              client.store.queuedAccountSwitches.remove(id)
            }
          }
        },
        switchOne: { id throws(RequestError) in
          _ = try await client.request(
            SessionRequests.switchAccount(session: id, account: account, appearance: appearance))
        })
      busy = false
      if outcome.failures.isEmpty {
        sheets?.dismiss()
      } else {
        // The batch is done, the failed sessions staying on their account: nothing is left to try again here.
        var failed = DialogFailure(
          title: l.shared("dialog.switchAccount.failedTitle"),
          content: .accountSwitch(outcome.failures, account: target.name))
        failed.closesDialog = true
        failure = failed
      }
    }
  }
}

extension Localizer {
  /// What the alert says of sessions that could not be switched to `account`, as the desktop's alert has it
  /// (`reportSwitchFailures`): the count and the account, that they stay on their current account, then each session
  /// with its short reason (the switch's own reason for a session that did not stop or come back up, "Failed
  /// unexpectedly." for an unexpected failure the app has no words for, else the failure's summary), then each remedy
  /// once (`accountSwitchRemedies`), then the guidance to report where one of them is unexpected (`reportGuidance`),
  /// then, last, each session's raw text (`detailsText`) under the session's name, as the desktop's alert keeps it
  /// in its details. `signInHint` gives a provider's own way to log in for a failure that asks for one.
  func accountSwitchFailureText(
    _ failures: [AccountSwitching.Failure], account: String, issueURL: String,
    signInHint: (DaemonError) -> String? = { _ in nil }
  ) -> String {
    let errors = failures.compactMap(\.error.daemonError)
    let lines = failures.map { failure in
      app("accountSwitch.failedLine", isolated(failure.title), accountSwitchReason(failure.error))
    }
    let header = shared("dialog.switchAccount.failed", lines.count, isolated(account))
    let intro = shared("dialog.switchAccount.failedIntro", lines.count)
    let guidance = errors.contains(where: { isUnexpected($0) }) ? reportGuidance(issueURL: issueURL) : nil
    let details = failures.compactMap { failure in
      failure.error.daemonError.flatMap { detailsText($0) }.map { failure.title + "\n" + $0 }
    }
    return
      ([header, intro, lines.joined(separator: "\n")] + accountSwitchRemedies(errors, signInHint: signInHint)
      + [guidance].compactMap { $0 }
      + details)
      .joined(separator: "\n\n")
  }

  /// The remedies of a batch's failures, each said once (the desktop's `reportSwitchFailures`): a code's own remedy
  /// line once for the code, for the failures that have one, then the remedies of the others' classification and those
  /// that go with a failure's own (`ErrorClassifier.additionalRecovery`), saving an older item set aside first. A
  /// provider's own way to log in (`signInHint`) stands in for the advice to log in, as the desktop's
  /// `RecoveryGuidance` does for the failure it is said for.
  func accountSwitchRemedies(_ errors: [DaemonError], signInHint: (DaemonError) -> String? = { _ in nil }) -> [String] {
    var specific: [String] = []
    var specificCodes = Set<String>()
    var generic: [String] = []
    var remedied: [String: DaemonError] = [:]
    for error in errors {
      if let line = DaemonWording.remedy(of: error, record: { Self.daemonCodes[$0] }, os: hostOS, has: hasShared),
        line.failure.code == error.code, words(error)
      {
        if specificCodes.insert(error.code).inserted {
          specific.append(daemonLine(key: line.key, failure: line.failure))
        }
      } else if case .actionable(let recovery) = classification(error), recovery != "none" {
        if !generic.contains(recovery) { generic.append(recovery) }
        if remedied[recovery] == nil { remedied[recovery] = error }
      }
      if let also = classifier.additionalRecovery(error), !generic.contains(also) { generic.append(also) }
    }
    let ordered = generic.filter { $0 == "notRestored" } + generic.filter { $0 != "notRestored" }
    let advice = ordered.compactMap { recovery in
      let error = remedied[recovery] ?? DaemonError(code: "", message: "")
      if recovery == "accountNotSignedIn", let hint = signInHint(error) { return hint }
      return recoveryText(recovery, error: error)
    }
    let hostAccounts = errors.contains { error in
      ErrorRemedy.needsHostAccounts(classification(error).recovery) && signInHint(error) == nil
    }
    return specific + advice + (hostAccounts ? [app("accounts.configureOnHost")] : [])
  }

  /// A failed session's short reason in the account switch's alert.
  private func accountSwitchReason(_ error: RequestError) -> String {
    if let key = AccountSwitching.failureReasonKey(error) { return shared(key) }
    guard let refusal = error.daemonError else { return failureSentence(error) }
    return isUncatalogued(refusal) && isUnexpected(refusal)
      ? shared("dialog.switchAccount.unexpectedReason") : withSystemCause(summary(refusal), of: refusal)
  }

  func switchNote(_ entry: AccountSwitching.Entry, block: AccountSwitching.Block?, now: Int) -> String? {
    switch block {
    case .signedOut?: return shared("accountChoice.signedOut.reason")
    case .switching?: return shared("accountChoice.switching.detail")
    case .sharingChange?: return shared("accountChoice.sharingChange.detail")
    case .ownSharingChange?: return shared("accountChoice.ownSharingChange.detail")
    case nil:
      guard let window = entry.exhaustedBy else { return nil }
      return usedUpNote(window, now: now)
    }
  }
}

// MARK: - Change model

/// Changes the model, reasoning effort and compatibility switches a session runs with (`set_session_model`), on its own
/// agent and account. The pickers start on what the session is launched with or, where the agent's records show it
/// running with another model or effort, on that (`RunningLaunch.shown`), so the launch value can be chosen as a
/// change; the values the user changes become the session's own, as does an untouched value shown from the records.
/// Confirm waits for a change.
struct SessionModelDialogView: View {
  let client: DeviceClient
  let session: ControlOutput.Session

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.colorScheme) private var colorScheme

  @State private var picked = LaunchRules.Overrides()
  @State private var models = AgentModelsLoader()
  @State private var busy = false
  @State private var failure: DialogFailure?
  /// The session as the dialog last saw it, kept to word its title once the session is gone.
  @State private var lastSeen: ControlOutput.Session?

  private var store: DeviceStore { client.store }

  var body: some View {
    NavigationStack {
      let stored = store.sessions[session.id]
      let current = stored ?? lastSeen ?? session
      let title = sessionDisplayTitle(current)
      Group {
        if stored == nil {
          BlockedView(
            title: l.shared("dialog.sessionModel.blockedTitle"),
            message: l.shared("daemon.session_model_session_gone", l.isolated(title)), failure: $failure)
        } else if current.status == .archived {
          BlockedView(
            title: l.shared("dialog.sessionModel.blockedTitle"),
            message: l.shared("daemon.session_model_session_archived", l.isolated(title)), failure: $failure)
        } else if let workspace = store.workspaces[current.workspaceId] {
          form(current, workspace: workspace)
            .dialogFailure($failure)
        } else {
          LoadingIndicator()
            .dialogFailure($failure)
        }
      }
      .onChange(of: stored) { _, new in if let new { lastSeen = new } }
    }
    .lendingForm(l.shared("dialog.sessionModel.title"), on: client)
    .interactiveDismissDisabled(busy)
  }

  /// What the session is launched with: its own choice, else what its project or workspace gives it.
  private func start(_ current: ControlOutput.Session, workspace: ControlOutput.Workspace) -> (
    launch: ControlOutput.Launch, inherited: ControlOutput.Launch, display: ControlOutput.ModelDisplay?
  ) {
    let display = store.provider(current.agent)?.modelDisplay
    let inherited = LaunchRules.inherited(
      workspace: workspace, project: current.projectId.flatMap { store.projects[$0] }, agent: current.agent,
      display: display, projectSession: current.kind == .project)
    var own = LaunchRules.Overrides()
    own.model = current.model
    own.effort = current.effort
    let launched = LaunchRules.applying(inherited, own)
    return (
      ControlOutput.Launch(
        model: LaunchRules.shownModel(display, launched.model), effort: launched.effort,
        compatibility: current.compatibility), inherited, display
    )
  }

  private func form(_ current: ControlOutput.Session, workspace: ControlOutput.Workspace) -> some View {
    let start = start(current, workspace: workspace)
    let answer = models.answer
    let runningLaunch = RunningLaunch.shown(
      current, launch: start.launch, models: answer?.models ?? [], defaultModel: answer?.defaultModel,
      display: start.display)
    let shown = LaunchRules.applying(runningLaunch, picked)
    let edits = LaunchRules.changed(from: runningLaunch, picked: picked)
    var held = runningLaunch.compatibility
    for (setting, value) in picked.compatibility {
      if let value { held[setting] = value } else { held.removeValue(forKey: setting) }
    }
    let switching = SessionHolds.holdsAccountSwitch(current, in: client.store)
    let heldNow = current.status == .starting || switching
    let running = SessionStatuses.isLive(current.status)
    let restart = current.hasConversation ? "dialog.sessionModel.restart" : "dialog.sessionModel.restartFresh"
    let followKey =
      current.kind == .project
      ? "dialog.agentSettings.sameAsProject" : "dialog.agentSettings.sameAsWorkspace"
    return Form {
      if heldNow {
        Section {
          Label {
            Text(
              verbatim: l.shared(switching ? "dialog.sessionModel.heldSwitching" : "dialog.sessionModel.heldStarting"))
          } icon: {
            LucideIcon.triangleAlert.view().foregroundStyle(SemanticForeground.warningMark.color)
          }
          .labelStyle(.compactInline)
          Text(verbatim: l.shared("dialog.sessionModel.heldRemedy")).foregroundStyle(.secondary)
        }
      }
      Section {
        LaunchPickers(
          store: store, agent: current.agent, display: start.display, inherited: start.inherited,
          model: shown.model, effort: shown.effort, heldSwitches: held,
          followKey: followKey, switchFollowKey: followKey, models: models,
          onModel: { pick(\.model, $0, start: runningLaunch.model) },
          onEffort: { pick(\.effort, $0, start: runningLaunch.effort) },
          onSwitch: { picked.compatibility[$0] = .some($1) })
      } header: {
        SessionChangeHeader(title: l.isolated(sessionDisplayTitle(current)))
      } footer: {
        VStack(alignment: .leading, spacing: 4) {
          Text(verbatim: l.shared(running ? restart : "dialog.sessionModel.nextResume"))
          if running && current.agentStatus == .waitingUser {
            Text(verbatim: l.shared("dialog.sessionModel.restartPrompt"))
          }
          if running && current.agentStatus == .dormant {
            Text(verbatim: l.shared("dialog.sessionModel.restartDormant"))
          }
          Text(verbatim: l.shared("dialog.sessionModel.noteShown"))
        }
      }
    }
    .scrollEdgeFade()
    .navigationTitle(Text(verbatim: l.shared("dialog.sessionModel.title")))
    .navigationBarTitleDisplayModeInline()
    .loadingToast(busy ? l.shared("common.loading") : nil)
    .toolbar {
      ToolbarItem(placement: .cancellationAction) {
        CloseButton(title: l.shared("common.cancel")) { sheets?.dismiss() }
      }
      ToolbarItem(placement: .confirmationAction) {
        Button {
          submit(current, RunningLaunch.sent(launched: start.launch, shown: runningLaunch, edits: edits))
        } label: {
          Text(verbatim: l.shared("dialog.sessionModel.confirm"))
        }
        .disabled(edits.isEmpty || heldNow)
        .disabled(busy)
      }
    }
    // The models are asked for at once: the pickers start on what the session runs, which the list names.
    .loadingModels(models, client: client, agent: current.agent, account: current.accountId, enabled: true)
  }

  /// A value picked back to the one shown is no edit: the field follows the session again.
  private func pick(_ field: WritableKeyPath<LaunchRules.Overrides, Tristate<String>>, _ value: String?, start: String?)
  {
    if value == start {
      picked[keyPath: field] = .absent
    } else {
      picked[keyPath: field] = value.map { .value($0) } ?? .null
    }
  }

  private func submit(_ current: ControlOutput.Session, _ sent: (edits: LaunchRules.Overrides, reapply: Bool)) {
    guard !busy else { return }
    busy = true
    let body = SessionRequests.setModel(
      session: current.id, edits: sent.edits, reapply: sent.reapply, appearance: colorScheme.terminalAppearance)
    Task {
      defer { busy = false }
      do {
        _ = try await client.request(body)
        sheets?.dismiss()
      } catch {
        // A model or effort the agent does not offer is picked again here, as the desktop's `modelChangeRecovery`.
        failure = l.failure(
          error as? RequestError ?? .connectionLost, title: l.shared("dialog.sessionModel.failedTitle"),
          recovery: l.classifier.modelChangeRecovery)
      }
    }
  }
}
