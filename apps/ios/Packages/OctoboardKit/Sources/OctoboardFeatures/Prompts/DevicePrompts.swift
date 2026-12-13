import OctoboardClient
import OctoboardProtocol
import SwiftUI

extension View {
  /// Presents the prompts the daemon addresses to the user: folder trust prompts, session requests and requests to
  /// resume a conversation. They go through the device's one sheet, one at a time, trust prompts first and each kind
  /// in the order it arrived, and wait while another sheet is open.
  func devicePrompts(client: DeviceClient, navigation: Binding<NavigationState>) -> some View {
    modifier(DevicePromptsModifier(client: client))
  }
}

private let promptRouteID = "device-prompt"

private struct DevicePromptsModifier: ViewModifier {
  let client: DeviceClient
  @Environment(\.sheets) private var sheets

  func body(content: Content) -> some View {
    content
      .onChange(of: client.prompts.current?.id, initial: true) { _, _ in sync() }
      .onChange(of: sheets?.current?.id) { _, _ in sync() }
  }

  /// Opens the sheet for the prompt waiting, when nothing else is open; closes it once nothing waits.
  private func sync() {
    guard let sheets else { return }
    if client.prompts.current != nil {
      if sheets.current == nil {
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

  var body: some View {
    switch client.prompts.current {
    case .trust(let prompt)?:
      TrustPromptView(client: client, prompt: prompt).id("trust:\(prompt.session)")
    case .request(let request)?:
      SessionRequestView(client: client, request: request).id("request:\(request.requestId)")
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
              Label {
                VStack(alignment: .leading, spacing: 4) {
                  Text(verbatim: l.shared("dialog.trust.parentWarning.title")).fontWeight(.semibold)
                  Text(verbatim: l.shared("dialog.trust.parentWarning.description")).font(.footnote)
                  Text(verbatim: l.shared("dialog.trust.parentWarning.remedy")).font(.footnote)
                }
              } icon: {
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
              }
            }
          }
        }
        Section {
          Button {
            answer()
          } label: {
            HStack {
              Spacer()
              Text(verbatim: l.shared("dialog.trust.confirm")).fontWeight(.semibold).pendingLabel(busy)
              Spacer()
            }
          }
        }
      }
      .navigationTitle(l.shared("dialog.trust.title"))
      #if canImport(UIKit)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("dialog.trust.notNow")) { client.prompts.dismissTrustPrompt(session: prompt.session) }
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
          failure = DialogFailure(title: title, message: l.alertText(error))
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
          failure = DialogFailure(title: title, message: l.alertText(error))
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
  @State private var busy = false
  @State private var failure: DialogFailure?
  /// What the form of a switch or a handoff ended on, which an approval sends.
  @State private var form: RequestFormReport?

  private var store: DeviceStore { client.store }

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
            Text(verbatim: l.shared("dialog.sessionRequest.switch.archived")).foregroundStyle(.red)
          }
        }
        switch request.action {
        case .switch: SwitchRequestSections(client: client, request: request) { form = $0 }
        case .handoff: HandoffRequestSections(client: client, request: request) { form = $0 }
        case _ where TaskRequests.isTaskAction(request.action): TaskRequestSections(client: client, request: request)
        case _ where isExtension: ExtensionRequestSections(client: client, request: request)
        default: EmptyView()
        }
        Section {
          Button(role: destructiveApproval ? .destructive : nil) {
            answer(approve: true)
          } label: {
            HStack {
              Spacer()
              Text(verbatim: l.shared(confirmKey)).fontWeight(.semibold)
              Spacer()
            }
          }
          .disabled(busy || archivedSwitch || form?.unavailable == true)
          // A delete's or a removal's approval is the destructive one there, so Refuse is not drawn red beside it.
          Button(role: destructiveApproval ? nil : .destructive) {
            answer(approve: false)
          } label: {
            HStack {
              Spacer()
              Text(verbatim: l.shared("dialog.sessionRequest.refuse"))
              Spacer()
            }
          }
          .disabled(busy)
        }
      }
      // On the Form, which is there whatever the form holds, so the warning is announced once.
      .announcingHandoffBackground(handoffBackgroundTasks, l)
      .navigationTitle(l.shared(titleKey))
      #if canImport(UIKit)
        .navigationBarTitleDisplayMode(.inline)
      #endif
    }
    .interactiveDismissDisabled()
    .dialogFailure($failure)
  }

  private var isTask: Bool { TaskRequests.isTaskAction(request.action) }
  private var isExtension: Bool { ExtensionRequests.isExtensionAction(request.action) }

  /// Whether approving removes something (a task, a package or a marketplace), so that Approve is the destructive
  /// button and Refuse is not drawn red beside it.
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

  private var sentence: String {
    if isTask { return TaskRequests.question(request, store: store, tasks: client.scheduledTasks, l.words) }
    if isExtension { return ExtensionRequests.question(request, store: store, l.words) }
    return RequestSentence.text(request, store: store, l.words)
  }

  /// Never rejects: the sheet has usually moved on by the time an approval has been carried out, so what the user has
  /// to know is an alert here while it is still up.
  private func answer(approve: Bool) {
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
          message: l.message(error))
      } catch {
      }
    }
  }
}
