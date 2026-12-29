import OctoboardClient
import OctoboardProtocol
import SwiftUI

extension View {
  /// Presents the prompts the daemon addresses to the user: folder trust prompts, session requests and requests to
  /// resume a conversation. Connector sign-in uses an alert, the rest a sheet. They appear one at a time, trust first, each kind
  /// in the order it arrived, and wait while another sheet or a question of the screen is open or the device view is
  /// inactive.
  func devicePrompts(client: DeviceClient, isActive: Bool) -> some View {
    modifier(DevicePromptsModifier(client: client, isActive: isActive))
  }
}

private let promptRouteID = "device-prompt"

private struct DevicePromptsModifier: ViewModifier {
  let client: DeviceClient
  let isActive: Bool
  @Environment(\.sheets) private var sheets
  @Environment(\.screenQuestions) private var questions

  @Environment(\.localizer) private var l
  @Environment(\.loopbackPages) private var pages
  @State private var window = PresentedOverWindow()
  @State private var shown: ControlOutput.Event.SessionRequest?
  @State private var answering: String?

  private var signIn: ControlOutput.Event.SessionRequest? {
    guard case .request(let request)? = client.prompts.current, request.action == .signInConnector else { return nil }
    return request
  }

  func body(content: Content) -> some View {
    content
      .background(PresentedOverWindow.Reader(window: window))
      .alert(
        l.shared("settings.signInPage.title"),
        isPresented: Binding(
          get: { shown != nil }, set: { if !$0 { shown = nil } }
        ), presenting: shown
      ) { request in
        Button(l.shared("dialog.sessionRequest.refuse"), role: .cancel) { answer(request, approve: false) }
        Button(l.shared(ExtensionRequests.confirmKey(request))) { answer(request, approve: true) }
      } message: { request in
        Text(verbatim: ExtensionRequests.question(request, store: client.store, l.words))
      }
      .countedAsQuestion(shown != nil)
      .task(id: isActive && answering == nil ? signIn?.requestId : nil) {
        shown = nil
        guard isActive, answering == nil, let request = signIn else { return }
        await offer(request)
      }
      .onChange(of: client.prompts.current?.id, initial: true) { _, _ in sync() }
      .onChange(of: questions?.isAsking) { _, _ in sync() }
      .onChange(of: isActive) { _, _ in sync() }
      .onChange(of: sheets?.current?.id) { _, _ in sync() }
  }

  /// A sheet can still be sliding away after its route clears. Retry if the system missed the alert.
  private func offer(_ request: ControlOutput.Event.SessionRequest) async {
    var looks = 0
    while !Task.isCancelled, signIn?.requestId == request.requestId {
      if shown != nil {
        if window.showsAlert(titled: l.shared("settings.signInPage.title")) { return }
        looks += 1
        if looks > ScreenQuestions.looksToAppear { shown = nil }
      } else if answering == nil, sheets?.current == nil, questions?.isAsking != true, window.isClear {
        looks = 0
        shown = request
      }
      do { try await Task.sleep(for: ScreenQuestions.looking) } catch { return }
    }
  }

  private func answer(_ request: ControlOutput.Event.SessionRequest, approve: Bool) {
    guard answering == nil, signIn?.requestId == request.requestId else { return }
    answering = request.requestId
    Task {
      defer { answering = nil }
      do {
        let reply = try await client.request(RequestForms.answer(request, approve: approve, edits: nil))
        if approve, case .connectorSignInStarted(let started) = reply,
          started.extension == request.extension?.extension, started.server == request.extension?.server
        {
          let name = started.server ?? request.extension?.name ?? started.extension
          await pages?.authorize(started, on: client, name: name, words: l.words)
        }
      } catch RequestError.daemon(let error) {
        guard !PromptFailures.isSilent(error, approve: approve) else { return }
        client.report(
          error, title: l.shared(approve ? "settings.signInPage.openFailed" : "dialog.sessionRequest.refuseFailedTitle")
        )
      } catch {
      }
    }
  }

  /// Opens the sheet for the prompt waiting, when nothing else is open; closes it once nothing waits.
  private func sync() {
    guard isActive, let sheets else { return }
    if client.prompts.current != nil, signIn == nil {
      if sheets.current == nil, questions?.isAsking != true {
        sheets.present(SheetRoute(id: promptRouteID) { PromptSheet(client: client) })
      }
    } else if sheets.current?.id == promptRouteID {
      sheets.dismiss()
    }
  }
}

/// The prompt on screen, whichever kind. Keyed by the prompt, so the next in the queue starts afresh.
private struct PromptSheet: View {
  let client: DeviceClient
  @State private var detent = PresentationDetent.medium

  var body: some View {
    prompt
      .decisionSheet(detent: $detent)
      .onChange(of: client.prompts.current?.id) { _, _ in detent = .medium }
      .holdingDialogActions(replacing: client.prompts.current?.id)
  }

  @ViewBuilder private var prompt: some View {
    switch client.prompts.current {
    case .trust(let prompt)?:
      TrustPromptView(client: client, prompt: prompt).id("trust:\(prompt.session)")
    case .request(let request)?:
      if request.action != .signInConnector {
        SessionRequestView(client: client, request: request).id("request:\(request.requestId)")
      }
    case nil:
      Color.clear
    }
  }
}

/// A session waiting at its agent's folder-trust confirmation, asking whether Octoboard may accept it ("Folder trust"
/// in `docs/product/folder-trust.md`): the project alone, or every project under its folder when the daemon offers one.
private struct TrustPromptView: View {
  let client: DeviceClient
  let prompt: ControlOutput.Event.TrustPrompt

  @Environment(\.localizer) private var l
  @Environment(\.dialogActionsHeld) private var held
  @State private var trustFolder = false
  @State private var busy = false
  @State private var failure: DialogFailure?
  /// Whether the prompt goes away once the alert about its answer is acknowledged.
  @State private var dismissAfterAlert = false

  private var store: DeviceStore { client.store }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Text(verbatim: question)
          Text(verbatim: l.shared("dialog.trust.behavior", l.isolated(agent)))
          Text(verbatim: l.app("trustPrompt.continues"))
          // What trusting lets the agent do, in its provider's own words where the shared table has them.
          Text(
            verbatim: ProviderCopy.text(l, "provider.\(prompt.agent).trustCaution")
              ?? l.shared("dialog.trust.caution.generic", l.isolated(agent)))
          // How far the trust the provider records reaches beyond this project, where it reaches further.
          if let scope = ProviderCopy.text(l, "provider.\(prompt.agent).trustScope") {
            Text(verbatim: scope)
          }
        }
        if let directory = prompt.trustDir {
          Section {
            Toggle(isOn: $trustFolder) {
              Text(
                verbatim: l.shared(
                  "dialog.trust.parent", l.isolated(HostPath.display(directory, paths: store.hostPaths))))
            }
          } footer: {
            Text(verbatim: l.shared(trustFolder ? "dialog.trust.parentNote.on" : "dialog.trust.parentNote.off"))
          }
          if trustFolder {
            Section {
              HStack(alignment: .firstLineCenter, spacing: 4) {
                LucideIcon.triangleAlert.view().foregroundStyle(SemanticForeground.warningMark.color)
                VStack(alignment: .leading, spacing: 4) {
                  Text(verbatim: l.shared("dialog.trust.parentWarning.title")).fontWeight(.semibold)
                    .firstLineCenterGuide()
                  Text(verbatim: l.shared("dialog.trust.parentWarning.description")).font(.footnote)
                  Text(verbatim: l.shared("dialog.trust.parentWarning.remedy")).font(.footnote)
                }
              }
            }
          }
        }
      }
      .scrollEdgeFade()
      .navigationTitle(l.shared("dialog.trust.title"))
      .navigationBarTitleDisplayModeInline()
      .loadingToast(busy ? l.shared("common.loading") : nil)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("dialog.trust.notNow")) { client.prompts.dismissTrustPrompt(session: prompt.session) }
            .disabled(held || busy)
        }
        ToolbarItem(placement: .confirmationAction) {
          let label = l.app("trustPrompt.confirm")
          Button(label, action: answer)
            .spokenInFull(l.shared("dialog.trust.confirm"), short: label)
            .disabled(held || busy)
        }
      }
    }
    .interactiveDismissDisabled()
    .dialogFailure($failure)
    .onChange(of: failure) { _, now in
      if now == nil, dismissAfterAlert { client.prompts.dismissTrustPrompt(session: prompt.session) }
    }
  }

  private var agent: String { store.provider(prompt.agent)?.label ?? prompt.agent }

  private var question: String {
    let path = HostPath.display(prompt.path, paths: store.hostPaths)
    guard let session = store.sessions[prompt.session], !session.title.isEmpty else {
      return l.shared("dialog.trust.question", l.isolated(agent), l.isolated(path))
    }
    return l.shared("dialog.trust.questionForSession", l.isolated(agent), l.isolated(path), l.isolated(session.title))
  }

  /// Answers the prompt. It is dismissed whether or not the request worked, since the daemon answers a confirmation
  /// once and a retry from here could never succeed; except for a refusal of the folder before anything was pressed,
  /// where the error stays and the user picks again.
  private func answer() {
    guard !busy else { return }
    let folder = prompt.trustDir != nil && trustFolder
    busy = true
    Task {
      defer { busy = false }
      do {
        _ = try await client.request(PromptFailures.confirmTrust(prompt, trustParentDir: folder))
        client.prompts.dismissTrustPrompt(session: prompt.session)
      } catch RequestError.daemon(let error) {
        let title = l.shared("dialog.trust.failedTitle")
        switch PromptFailures.trust(error) {
        case .keepOpen:
          failure = DialogFailure(title: title, error: error)
        case .alreadyAnswered:
          // Nothing to tell for the plain go-ahead; but a folder the user asked to trust was not.
          if folder {
            dismissAfterAlert = true
            failure = DialogFailure(title: title, message: l.shared("dialog.trust.alreadyAnswered"))
          } else {
            client.prompts.dismissTrustPrompt(session: prompt.session)
          }
        case .answeredButNotCarried, .failed:
          dismissAfterAlert = true
          failure = DialogFailure(title: title, error: error)
        }
      } catch {
        client.prompts.dismissTrustPrompt(session: prompt.session)
      }
    }
  }
}

/// A session's request waiting for the user's answer ("Session requests" in `docs/product/session-requests.md`): to
/// start a session with no owner, to resume a conversation, to claim branches no session is working on, to switch the
/// account of a session it owns or hand it off, to create, change, turn on or off, delete or run a scheduled task
/// (`TaskRequestSections`), or to change the extension library or its connectors (`ExtensionRequestSections`).
/// Dismissing is not possible: the answer is Approve or Refuse, and the daemon says when the
/// request stopped waiting, which an answer from any client does at once.
private struct SessionRequestView: View {
  let client: DeviceClient
  let request: ControlOutput.Event.SessionRequest
  @Environment(\.localizer) private var l
  @Environment(\.dialogActionsHeld) private var held
  @State private var busy = false
  @State private var failure: DialogFailure?
  @State private var switchDraft: SwitchRequestSections.Draft
  @State private var handoffDraft: HandoffRequestSections.Draft
  @State private var clock = nowMilliseconds()

  init(client: DeviceClient, request: ControlOutput.Event.SessionRequest) {
    self.client = client
    self.request = request
    _switchDraft = State(initialValue: SwitchRequestSections.Draft(account: request.account))
    _handoffDraft = State(initialValue: HandoffRequestSections.Draft(request))
  }

  private var store: DeviceStore { client.store }

  private var switchForm: SwitchRequestSections.Resolved? {
    SwitchRequestSections.Resolved(request, draft: switchDraft, store: store, now: clock, l)
  }

  private var handoffForm: HandoffRequestSections.Resolved? {
    HandoffRequestSections.Resolved(request, draft: handoffDraft, store: store, now: clock, l)
  }

  /// What the form of a switch or a handoff stands at, which an approval sends; nil for the other requests.
  private var form: RequestFormReport? {
    switch request.action {
    case .switch: switchForm?.report ?? RequestFormReport()
    case .handoff: handoffForm?.report ?? RequestFormReport()
    default: nil
    }
  }

  /// A switch of a session that has been archived cannot be carried out; only Refuse remains.
  private var archivedSwitch: Bool {
    request.action == .switch && request.target.flatMap { store.sessions[$0]?.status } == .archived
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Text(verbatim: sentence)
          if archivedSwitch {
            Text(verbatim: l.shared("dialog.sessionRequest.switch.archived")).foregroundStyle(
              SemanticForeground.dangerText.color)
          }
        }
        switch request.action {
        case .switch:
          SwitchRequestSections(client: client, resolved: switchForm, draft: $switchDraft, clock: clock)
        case .handoff:
          HandoffRequestSections(client: client, resolved: handoffForm, draft: $handoffDraft)
        case _ where TaskRequests.isTaskAction(request.action): TaskRequestSections(client: client, request: request)
        case _ where isExtension: ExtensionRequestSections(client: client, request: request)
        default: EmptyView()
        }
      }
      .scrollEdgeFade()
      // On the Form, which is there whatever the form holds, so the warning is announced once.
      .announcingHandoffBackground(handoffBackgroundTasks, l)
      .navigationTitle(l.shared(titleKey))
      .navigationBarTitleDisplayModeInline()
      .loadingToast(busy ? l.shared("common.loading") : nil)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("dialog.sessionRequest.refuse")) { answer(approve: false) }
            .disabled(held || busy)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(confirmLabel, role: destructiveApproval ? .destructive : nil) { answer(approve: true) }
            .spokenInFull(l.shared(confirmKey), short: confirmLabel)
            .disabled(held || busy || archivedSwitch || form?.unavailable == true)
        }
      }
    }
    .interactiveDismissDisabled()
    // The quota a used-up account waits on is read again as its reset passes.
    .onReceive(Timer.publish(every: 30, on: .main, in: .common).autoconnect()) { _ in clock = nowMilliseconds() }
    .dialogFailure($failure)
  }

  private var isTask: Bool { TaskRequests.isTaskAction(request.action) }
  private var isExtension: Bool { ExtensionRequests.isExtensionAction(request.action) }

  /// Whether approving removes something (a task, a package or a marketplace).
  private var destructiveApproval: Bool {
    request.action == .deleteScheduledTask || ExtensionRequests.isDestructive(request.action)
  }

  /// How many background tasks the session a handoff request would hand off has running, which its form warns of.
  private var handoffBackgroundTasks: Int {
    guard request.action == .handoff else { return 0 }
    return request.target.flatMap { store.sessions[$0]?.backgroundTasks?.count } ?? 0
  }

  private var titleKey: String {
    if isTask { return TaskRequests.titleKey(request) }
    return isExtension ? ExtensionRequests.titleKey(request) : RequestSentence.titleKey(request.action)
  }

  private var confirmKey: String {
    if isTask { return TaskRequests.confirmKey(request) }
    return isExtension ? ExtensionRequests.confirmKey(request) : RequestSentence.confirmKey(request.action)
  }

  /// Approve's label: its name, or the verb alone where the whole name leaves no room for Refuse beside it in some
  /// language. The sentence names what the verb is about.
  private var confirmLabel: String {
    switch request.action {
    case .reopen: l.shared("sidebar.session.reopen")
    case .resume, .resumeRecord: l.shared("dialog.session.resume")
    case .switch: l.shared("dialog.switchAccount.confirm")
    case .addExtensionMarketplace: l.shared("common.add")
    case .removeExtensionMarketplace: l.shared("common.remove")
    case .handoff: l.app("sessionRequest.handoff.confirm")
    case .setExtensionAutoUpdate:
      l.shared(
        request.extension?.autoUpdate == true
          ? "dialog.sessionRequest.enableExtension.confirm" : "dialog.sessionRequest.disableExtension.confirm")
    default: l.shared(confirmKey)
    }
  }

  private var sentence: String {
    if isTask { return TaskRequests.question(request, store: store, tasks: client.scheduledTasks, l.words) }
    if isExtension { return ExtensionRequests.question(request, store: store, l.words) }
    return RequestSentence.text(request, store: store, l.words)
  }

  /// Never rejects: the sheet has usually moved on by the time an approval has been carried out, so what the user has
  /// to know is an alert here while it is still up.
  private func answer(approve: Bool) {
    guard !busy else { return }
    busy = true
    Task {
      defer { busy = false }
      do {
        _ = try await client.request(RequestForms.answer(request, approve: approve, edits: form?.edits))
      } catch RequestError.daemon(let error) {
        guard !PromptFailures.isSilent(error, approve: approve) else { return }
        failure = DialogFailure(
          title: l.shared(
            approve ? "dialog.sessionRequest.approveFailedTitle" : "dialog.sessionRequest.refuseFailedTitle"),
          error: error)
      } catch {
      }
    }
  }
}
