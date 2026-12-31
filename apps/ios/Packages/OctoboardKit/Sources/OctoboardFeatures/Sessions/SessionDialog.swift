import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The dialogs that open a session.
enum SessionDialogs {
  /// The session dialog for a new session in `workspace`: a hub session when `project` is nil, a project session
  /// otherwise, bound to `owner` when given. A project session with no `owner` offers the choice of a hub session
  /// to report to.
  @MainActor
  static func newSession(
    client: DeviceClient, navigation: Binding<NavigationState>, workspace: String, project: String?, owner: String?
  ) -> SheetRoute {
    SheetRoute(id: "new-session") {
      SessionDialogView(
        client: client, navigation: navigation, workspaceID: workspace, projectID: project, ownerID: owner)
    }
  }
}

/// Opens a hub session, or a session under a project (see `docs/product/opening-sessions.md`). A project session
/// not fixed to its owner has two tabs: a new conversation, and resuming one started outside Octoboard by its session
/// ID (`docs/product/resuming-a-conversation-by-its-session-id.md`), whose fields follow once the daemon has said where
/// the conversation is held. The agent, account, model, effort and switches are settled by `LaunchChoices`.
struct SessionDialogView: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  let workspaceID: String
  let projectID: String?
  let ownerID: String?

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.colorScheme) private var colorScheme

  private enum Conversation { case new, resume }

  @State private var title = ""
  @State private var picks = LaunchPicks()
  @State private var pickedOwner: String?
  @State private var conversation = Conversation.new
  @State private var resumeID = ""
  @State private var heldName: (session: String, value: String)?
  @State private var advanced = false
  @State private var lookup = ResumeLookup()
  @State private var attempted = false
  @State private var busy = false
  @State private var failure: DialogFailure?
  @State private var incomplete: (name: String, launch: () -> Void)?
  @State private var clock = nowMilliseconds()

  private var store: DeviceStore { client.store }

  var body: some View {
    let title = l.shared(projectID == nil ? "dialog.hubSession.title" : "dialog.session.title")
    NavigationStack {
      Group {
        if let workspace = store.workspaces[workspaceID] {
          form(workspace: workspace, project: projectID.flatMap { store.projects[$0] })
        } else {
          LoadingIndicator()
        }
      }
      .navigationTitle(Text(verbatim: title))
      .navigationBarTitleDisplayModeInline()
    }
    .dialogFailure($failure)
    .lendingForm(title, on: client)
    .interactiveDismissDisabled(busy)
  }

  // MARK: - The form

  @ViewBuilder
  private func form(workspace: ControlOutput.Workspace, project: ControlOutput.Project?) -> some View {
    let context = store.launchContext(now: clock)
    // The user's own open, which the daemon lets onto an account last read as logged out, telling the session.
    let input = LaunchChoiceInput(
      workspace: workspace, project: project, allowSignedOut: true, context: context,
      defaultName: l.shared("settings.accounts.defaultName"))
    let resolved = LaunchChoices.resolve(picks, input)
    let owners = OwnerChoices.offered(store.sessions, workspace: workspaceID)
    let fixedOwner = ownerID.flatMap { store.sessions[$0] }
    let ownerGone = ownerID != nil && project != nil && !owners.contains { $0.id == ownerID }
    let resumable = project != nil && ownerID == nil
    let subject =
      project.map { l.app("session.context.project", l.isolated($0.name)) }
      ?? l.app("session.context.workspace", l.isolated(workspace.name))
    let resuming = resumable && conversation == .resume
    let resolution = resuming ? resolution(project: project, context: context) : nil
    let record = recordTarget(resolution)
    let launchInput = record.map { held -> LaunchChoiceInput in
      var forced = input
      forced.forced = AccountChoice(agent: held.agent, account: held.account)
      return forced
    }
    let settled = launchInput.map { LaunchChoices.resolve(picks, $0) } ?? resolved
    if settled.blocked || ownerGone {
      blocked(ownerGone: ownerGone, fixedOwner: fixedOwner)
    } else {
      Form {
        if resumable {
          Section {
            Picker(selection: $conversation) {
              Text(verbatim: l.shared("dialog.session.conversationNew")).tag(Conversation.new)
              Text(verbatim: l.shared("dialog.session.conversationResume")).tag(Conversation.resume)
            } label: {
              Text(verbatim: l.shared("dialog.session.conversation"))
            }
            .pickerStyle(.segmented)
            .systemPickerTint()
            .onChange(of: conversation) { advanced = false }
          } header: {
            contextHeader(subject)
          }
        }
        if resuming {
          resumeFields(
            workspace: workspace, project: project, resolution: resolution, record: record, settled: settled,
            context: context)
        } else {
          newFields(
            workspace: workspace, project: project, settled: settled, context: context, owners: owners,
            fixedOwner: fixedOwner, subject: resumable ? nil : subject)
        }
      }
      .scrollEdgeFade()
      .loadingToast(busy ? l.shared("common.loading") : nil)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          CloseButton(title: l.shared("common.cancel")) { sheets?.dismiss() }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button {
            submit(workspace: workspace, project: project, settled: settled, resolution: resolution, owners: owners)
          } label: {
            Text(verbatim: submitLabel(resolution))
          }
          .disabled(
            settled.problem != nil && (!resuming || record != nil || resolution?.notFound == true)
              || waitingForTarget(resuming, resolution)
          )
          .disabled(busy)
        }
      }
      .task(id: lookupKey(resuming: resuming, project: project)) {
        await locate(resuming: resuming, project: project)
      }
      .onReceive(Timer.publish(every: 30, on: .main, in: .common).autoconnect()) { _ in clock = nowMilliseconds() }
      .lentConfirmationDialog(
        l.shared("dialog.incompleteLaunch.title"),
        isPresented: Binding(get: { incomplete != nil }, set: { if !$0 { incomplete = nil } }),
        on: client, presenting: incomplete
      ) { pending in
        LentDialog(
          message: l.shared("dialog.incompleteLaunch.message", l.isolated(pending.name)),
          buttons: [
            LentButton(label: l.shared("dialog.incompleteLaunch.confirm"), effect: .confirm) {
              incomplete = nil
              pending.launch()
            },
            .dismiss(l.shared("common.cancel")) { incomplete = nil },
          ])
      }
    }
  }

  @ViewBuilder
  private func newFields(
    workspace: ControlOutput.Workspace, project: ControlOutput.Project?, settled: LaunchChoice, context: LaunchContext,
    owners: [ControlOutput.Session], fixedOwner: ControlOutput.Session?, subject: String?
  ) -> some View {
    Section {
      nameField($title)
    } header: {
      if let subject { contextHeader(subject) }
    }
    launchSections(
      workspace: workspace, project: project, settled: settled, context: context, owners: owners, fixedOwner: fixedOwner
    )
  }

  private func contextHeader(_ subject: String) -> some View {
    Text(verbatim: subject)
      .textCase(nil)
      .fixedSize(horizontal: false, vertical: true)
      .accessibilityAddTraits(.isHeader)
      .accessibilityIdentifier("session.context")
  }

  private func nameField(_ binding: Binding<String>, editable: Bool = true) -> some View {
    let label = l.shared("dialog.session.namePrefix")
    return LabeledContent {
      LockableText(text: binding, locked: busy) { field in
        TextField(label, text: field, prompt: Text(verbatim: l.app("session.prefixPlaceholder")))
          .fieldName(label)
          .multilineTextAlignment(.trailing)
          .disabled(!editable)
      }
    } label: {
      Text(verbatim: label).accessibilityHidden(true)
    }
  }

  @ViewBuilder
  private func launchSections(
    workspace: ControlOutput.Workspace, project: ControlOutput.Project?, settled: LaunchChoice, context: LaunchContext,
    owners: [ControlOutput.Session], fixedOwner: ControlOutput.Session?, fixed: Bool = false
  ) -> some View {
    AgentAccountSection(
      store: store, context: context, choice: settled, agentLabel: l.shared("dialog.session.agent"),
      allowSignedOut: true, fixed: fixed,
      footerNote: fixedOwner.map { l.shared("dialog.session.ownerFixed", l.isolated(sessionDisplayTitle($0))) },
      onPickAgent: { picks.pickAgent($0) }, onPickAccount: { picks.pick($0) })
    if fixedOwner == nil, project != nil, !owners.isEmpty, conversation == .new {
      Section {
        LabeledPicker(
          selection: Binding(
            get: { owners.contains { $0.id == pickedOwner } ? pickedOwner : nil }, set: { pickedOwner = $0 })
        ) {
          Text(verbatim: l.shared("dialog.session.reportDirectlyToUser")).tag(String?.none)
          ForEach(owners, id: \.id) { owner in
            SessionOwnerOptionLabel(owner: owner).pickerMark(width: owner.colour == nil ? nil : 10)
              .tag(Optional(owner.id))
          }
        } label: {
          Text(verbatim: l.shared("dialog.session.owner"))
        }
      }
    }
    AdvancedLaunchSection(
      client: client, store: store, agent: settled.choice.agent, account: settled.choice.account,
      display: settled.display, inherited: settled.inherited, model: settled.effective.model,
      effort: settled.effective.effort,
      heldSwitches: settled.overrides.compatibility.compactMapValues { $0 },
      followKey: project != nil ? "dialog.agentSettings.sameAsProject" : "dialog.agentSettings.sameAsWorkspace",
      note: l.shared(
        project != nil ? "dialog.session.launchInheritanceNote" : "dialog.hubSession.launchInheritanceNote"),
      expanded: $advanced,
      onModel: { picks.setModel($0, agent: settled.choice.agent) },
      onEffort: { picks.setEffort($0, agent: settled.choice.agent) },
      onSwitch: { picks.setSwitch($0, $1, agent: settled.choice.agent) })
  }

  /// The failure modal of a dialog that cannot open anything now.
  private func blocked(ownerGone: Bool, fixedOwner: ControlOutput.Session?) -> some View {
    ContentUnavailableView {
      Label {
        Text(verbatim: l.shared("dialog.session.blockedTitle"))
      } icon: {
        LucideIcon.triangleAlert.view(size: 48)
      }
    } description: {
      Text(
        verbatim: ownerGone
          ? l.shared("dialog.session.ownerGone", l.isolated(fixedOwner.map(sessionDisplayTitle) ?? ""))
          : l.shared("dialog.session.noAgent"))
    } actions: {
      Button(l.shared("error.acknowledge")) { sheets?.dismiss() }
        .buttonStyle(.primary)
    }
  }

  // MARK: - The Resume tab

  private func resolution(project: ControlOutput.Project?, context: LaunchContext) -> ResumeConversation.Resolution? {
    guard ResumeConversation.idProblem(resumeID) == nil else { return nil }
    switch lookup.state {
    case .found(let location):
      return ResumeConversation.resolve(
        location, store: store, groups: context.groups(defaultName: l.shared("settings.accounts.defaultName")))
    case .failed(let error):
      var resolution = ResumeConversation.Resolution()
      resolution.problem = .lookupFailed(error)
      return resolution
    default: return nil
    }
  }

  private func recordTarget(_ resolution: ResumeConversation.Resolution?) -> (
    agent: String, account: String?, name: String
  )? {
    if case .record(let agent, let account, let name)? = resolution?.target { return (agent, account, name) }
    return nil
  }

  private func waitingForTarget(_ resuming: Bool, _ resolution: ResumeConversation.Resolution?) -> Bool {
    resuming && ResumeConversation.idProblem(resumeID) == nil && resolution?.target == nil
      && resolution?.notFound != true
  }

  private func submitLabel(_ resolution: ResumeConversation.Resolution?) -> String {
    switch resolution?.target {
    case .archived?: l.shared("dialog.session.reopen")
    case .interrupted?: l.shared("dialog.session.resume")
    case .running?: l.shared("dialog.session.goTo")
    default: l.shared("dialog.session.open")
    }
  }

  private func lookupKey(resuming: Bool, project: ControlOutput.Project?) -> String {
    lookup.key(asking: resuming && ResumeConversation.idProblem(resumeID) == nil, project: project?.id, id: resumeID)
  }

  /// Asks the daemon where the conversation is held once the ID has rested; only the latest ID's answer counts.
  private func locate(resuming: Bool, project: ControlOutput.Project?) async {
    let client = client
    await lookup.locate(
      asking: resuming, project: project?.id, id: resumeID, sessions: { client.store.sessions }
    ) { body throws(RequestError) in try await client.request(body) }
  }

  @ViewBuilder
  private func resumeFields(
    workspace: ControlOutput.Workspace, project: ControlOutput.Project?, resolution: ResumeConversation.Resolution?,
    record: (agent: String, account: String?, name: String)?, settled: LaunchChoice, context: LaunchContext
  ) -> some View {
    let idProblem = ResumeConversation.idProblem(resumeID)
    let looking =
      idProblem == nil
      && (resolution == nil || resolution?.missingSession != nil)
      && { if case .failed = lookup.state { return false } else { return true } }()
    Section {
      LockableText(text: $resumeID, locked: busy) { field in
        TextField(
          text: field, prompt: Text(verbatim: l.shared("common.example", l.isolated(ResumeConversation.exampleID)))
        ) {
          Text(verbatim: l.shared("dialog.session.resumeId"))
        }
        .fieldName(l.shared("dialog.session.resumeId"))
        .plainTextInput()
        .font(.body.monospaced())
        .environment(\.layoutDirection, field.wrappedValue.isEmpty ? l.layoutDirection : .leftToRight)
      }
    } header: {
      Text(verbatim: l.shared("dialog.session.resumeId"))
    } footer: {
      resumeStatus(idProblem: idProblem, resolution: resolution, looking: looking)
    }
    switch resolution?.target {
    case .archived(let session)?, .interrupted(let session)?, .running(let session, _)?:
      Section {
        nameField(
          Binding(
            get: { heldName?.session == session.id ? heldName!.value : session.namePrefix },
            set: { heldName = (session.id, $0) }),
          editable: session.status == .archived)
        LabeledContent {
          Text(verbatim: l.providerLabel(session.agent, store.providers))
        } label: {
          Text(verbatim: l.shared("dialog.session.agent"))
        }
      }
    case .record?:
      Section {
        nameField($title)
      }
      launchSections(
        workspace: workspace, project: project, settled: settled, context: context, owners: [], fixedOwner: nil,
        fixed: true
      )
    case nil where resolution?.notFound == true:
      // An ID no account holds still opens a session, on the agent and account the user picks.
      Section {
        nameField($title)
      }
      launchSections(
        workspace: workspace, project: project, settled: settled, context: context, owners: [], fixedOwner: nil)
    default: EmptyView()
    }
  }

  @ViewBuilder
  private func resumeStatus(
    idProblem: ResumeConversation.IDProblem?, resolution: ResumeConversation.Resolution?, looking: Bool
  )
    -> some View
  {
    if attempted, let idProblem {
      Text(
        verbatim: idProblem == .required
          ? l.shared("dialog.session.resumeRequired")
          : l.shared("dialog.session.resumeInvalid", l.isolated(ResumeConversation.exampleID))
      )
      .foregroundStyle(SemanticForeground.fieldError.color)
    } else if looking {
      HStack {
        LoadingIndicator()
        Text(verbatim: l.shared("dialog.session.resumeLooking"))
      }
    } else if resolution?.notFound == true {
      // No account holding the conversation is the consequence of the ID typed, not a refusal: the session opens on
      // the agent picked below, whose own resume says whether it has the conversation.
      VStack(alignment: .leading) {
        Label {
          Text(verbatim: l.shared("dialog.session.resumeNotFoundTitle")).bold()
        } icon: {
          LucideIcon.triangleAlert.view(size: 16).foregroundStyle(SemanticForeground.warningMark.color)
        }
        .labelStyle(.compactInline)
        Text(verbatim: l.shared("dialog.session.resumeNotFoundReason"))
        Text(verbatim: l.shared("dialog.session.resumeNotFoundRemedy"))
      }
    } else if let problem = resolution?.problem {
      VStack(alignment: .leading) {
        Group {
          Text(verbatim: l.shared("dialog.session.resumeProblemTitle")).bold()
          Text(verbatim: problemText(problem))
        }
        .foregroundStyle(SemanticForeground.dangerText.color)
        if case .lookupFailed(let error) = problem { FailureDetails(l.failureDetail(error)) }
      }
    } else if let target = resolution?.target {
      Text(verbatim: foundText(target))
    }
  }

  private func problemText(_ problem: ResumeConversation.Problem) -> String {
    switch problem {
    case .heldInProject(let session, let project):
      l.shared("dialog.session.resumeHeldInProject", l.isolated(session), l.isolated(project))
    case .heldInWorkspace(let session, let workspace):
      l.shared("dialog.session.resumeHeldInWorkspace", l.isolated(session), l.isolated(workspace))
    case .outsideProject: l.shared("daemon.conversation_outside_project")
    case .unavailable: l.shared("dialog.session.resumeUnavailable")
    case .lookupFailed(let error): l.failureSentence(error)
    }
  }

  private func foundText(_ target: ResumeConversation.Target) -> String {
    switch target {
    case .record(let agent, _, let name):
      l.shared("dialog.session.resumeFound", l.isolated(l.providerLabel(agent, store.providers)), l.isolated(name))
    case .archived(let session):
      l.shared("dialog.session.resumeFoundArchived", l.isolated(sessionDisplayTitle(session)))
    case .interrupted(let session):
      l.shared("dialog.session.resumeFoundInterrupted", l.isolated(sessionDisplayTitle(session)))
    case .running(let session, let unknown):
      unknown ? "" : l.shared("dialog.session.resumeFoundRunning", l.isolated(sessionDisplayTitle(session)))
    }
  }

  // MARK: - Submitting

  /// Sent as the session's title when the field is left empty, so it is data and carries no isolates.
  private func defaultTitle(workspace: ControlOutput.Workspace, project: ControlOutput.Project?) -> String {
    l.shared("session.defaultName", project?.name ?? workspace.name)
  }

  private func submit(
    workspace: ControlOutput.Workspace, project: ControlOutput.Project?, settled: LaunchChoice,
    resolution: ResumeConversation.Resolution?, owners: [ControlOutput.Session]
  ) {
    // Pending while its request is out: a second press does nothing.
    guard !busy else { return }
    let resuming = project != nil && ownerID == nil && conversation == .resume
    if resuming, let problem = ResumeConversation.idProblem(resumeID) {
      _ = problem
      attempted = true
      return
    }
    let appearance = colorScheme.terminalAppearance
    let owner = ownerID ?? (conversation == .new ? owners.first { $0.id == pickedOwner }?.id : nil)
    let title = defaultTitle(workspace: workspace, project: project)
    // A running session is only gone to; any other launch starts on the session's own account or the chosen one.
    var account: String? = settled.choice.account
    var launch: () async -> Void
    switch resolution?.target {
    case .running(let session, _)?:
      account = nil
      launch = {
        select(session)
        sheets?.dismiss()
      }
    case .archived(let session)?, .interrupted(let session)?:
      account = session.accountId
      let archived = resolution?.target.map { if case .archived = $0 { true } else { false } } ?? false
      launch = {
        if await request(SessionRequests.resume(session: session.id, appearance: appearance)) == nil { return }
        let name = session.titleForPrefix(heldName?.session == session.id ? heldName!.value : session.namePrefix)
        if archived, name != session.title {
          _ = await request(
            SessionRequests.rename(session: session.id, title: name),
            failureTitle: l.shared("dialog.rename.failedTitle"))
        }
        select(session)
        sheets?.dismiss()
      }
    default:
      let body = SessionRequests.openSession(
        workspace: workspace.id, project: project?.id, owner: owner,
        resumeAgentSessionID: resuming ? resumeID : nil, choice: settled.choice, title: self.title,
        defaultTitle: title, overrides: settled.overrides, appearance: appearance)
      launch = {
        guard let reply = await request(body, resumeRefusal: resuming) else { return }
        if case .sessionOpened(let opened) = reply { select(opened.session) }
        sheets?.dismiss()
      }
    }
    let run = launch
    let start = { Task { await run() } }
    if let held = AccountRules.incomplete(
      account, accounts: store.settings?.accounts ?? [], sharing: store.accountSharing)
    {
      incomplete = (held.name, { start() })
    } else {
      start()
    }
  }

  /// Sends `body`; a refusal is shown over the dialog, which stays open, and returns nil.
  private func request(
    _ body: ControlInput.RequestBody, failureTitle: String? = nil, resumeRefusal: Bool = false
  ) async -> ControlOutput.Event? {
    busy = true
    defer { busy = false }
    do {
      return try await client.request(body)
    } catch {
      failure = l.failure(error, title: failureTitle ?? l.shared("dialog.session.failedTitle"))
      if resumeRefusal, case .daemon(let refusal) = error { lookup.refused(refusal.code) }
      return nil
    }
  }

  /// Selects the session, unless the sidebar has switched to another workspace meanwhile.
  private func select(_ session: ControlOutput.Session) {
    if navigation.workspaceID == nil || navigation.workspaceID == session.workspaceId {
      navigation.selectSession(session)
    }
  }
}

/// The session colour is decorative in the selected value. The native menu reads the session's title.
private struct SessionOwnerOptionLabel: View {
  var owner: ControlOutput.Session
  @Environment(\.showsPickerValue) private var isValue

  var body: some View {
    if isValue, let colour = owner.colour {
      HStack(spacing: pickerMarkSpacing) {
        Text(verbatim: sessionDisplayTitle(owner))
        SessionColourSwatch.Dot(colour)
      }
    } else {
      Text(verbatim: sessionDisplayTitle(owner))
    }
  }
}
