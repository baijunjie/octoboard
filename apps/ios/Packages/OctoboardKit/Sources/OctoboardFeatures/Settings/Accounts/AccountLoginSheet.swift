import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The login of one account (`account` nil for an agent's default account), in a sheet of its own
/// (`AccountLoginDialog.tsx`). With `start` it asks the daemon to start the login on opening; without, it takes up one
/// that is already running (after a reconnect, or started by another client). It shows where the login is, with the
/// code to confirm and the way to open the authorization page again where there is one, and Cancel login. The phone
/// opens the authorization page itself, once, as soon as the daemon has it, unless the agent's own CLI opens it on the
/// host (a flow that runs there), which the phone only offers to open again beside the code. Closing it by any means
/// ends a login that is still running. A login that succeeded closes it; one that failed or timed out, and a refusal to
/// start one, replace it with the failure and Log in again. While the login waits on a question of the agent's own, the
/// question stands in its place, in the provider's words (`LoginQuestions`): a yes/no question answered with its two
/// answers, one that takes masked text, with a secure field, its submit and the way to open the authorization page
/// again, or one that offers options, as a list of radio rows, none chosen, with the provider's description under an
/// option where it words one, and a submit that waits for a choice. A question the app has no words for is not offered for an answer: the sheet says the login waits for an
/// answer that cannot be given here and how to log the account in instead, naming its configuration directory, with
/// Cancel login.
struct AccountLoginSheet: View {
  let client: DeviceClient
  var agent: String
  var account: String?
  var start: Bool
  var onClose: () -> Void

  @Environment(\.localizer) private var l
  @Environment(\.openURL) private var openURL
  @Environment(\.appInfo) private var info
  /// The record of an earlier login that had ended when this one began, which is not this login's.
  @State private var earlier: ControlOutput.AccountLogin?
  @State private var lastSeen: ControlOutput.AccountLogin?
  @State private var refusal: DaemonError?
  @State private var started = false
  @State private var openedPage = false
  /// The request that starts the login, until it is answered: a cancel sent meanwhile would find no login.
  @State private var starting: Task<Void, Never>?
  /// The masked text typed for a secret question, kept where sending fails, for the user to send again.
  @State private var secret = ""
  /// The option chosen for a question that offers options, none to begin with.
  @State private var chosen = ""
  /// The button whose answer is on its way, which holds the question's controls; nil while none is.
  @State private var pressed: AnswerButton?

  /// A question's buttons, told apart for the spinner the pressed one shows.
  private enum AnswerButton { case yes, no, submit }

  private var answering: Bool { pressed != nil }

  init(client: DeviceClient, agent: String, account: String?, start: Bool, onClose: @escaping () -> Void) {
    self.client = client
    self.agent = agent
    self.account = account
    self.start = start
    self.onClose = onClose
    // What the store holds when the sheet opens to start a login, if it had ended, is the record of an earlier one.
    let prior = AccountRecords.login(in: client.store, agent: agent, account: account)
    _earlier = State(initialValue: start ? prior.flatMap { AccountRecords.isActive($0) ? nil : $0 } : nil)
  }

  private var store: DeviceStore { client.store }

  private var held: ControlOutput.AccountLogin? {
    let login = AccountRecords.login(in: store, agent: agent, account: account)
    return login == earlier ? nil : login
  }

  private var login: ControlOutput.AccountLogin? {
    held ?? (lastSeen.flatMap { AccountRecords.isActive($0) ? nil : $0 })
  }

  private var step: LoginPresentation.Step {
    if login == nil, lastSeen == nil { return .starting }
    return LoginPresentation.step(login)
  }

  private var ended: Bool {
    if refusal != nil { return true }
    switch step {
    case .failed, .timedOut: return true
    default: return false
    }
  }

  private var name: String {
    AccountFacts(client: client, agent: agent, account: account, l: l).name
  }

  /// The question the login waits on, with its wording here, while it has not ended.
  private var asking: (question: ControlOutput.LoginQuestion, wording: LoginQuestions.Wording)? {
    guard !ended, let question = LoginQuestions.asked(login) else { return nil }
    return (question, LoginQuestions.wording(agent: agent, question: question, has: l.hasShared))
  }

  private var title: String {
    if ended {
      return l.shared(
        loginTimedOut
          ? "settings.accounts.login.timedOutTitle" : "settings.accounts.login.failedTitle")
    }
    switch asking?.wording {
    case .unworded?: return l.shared("settings.accounts.login.questionUnwordedTitle")
    case .yesNo?, .secret?, .options?: return l.shared("settings.accounts.login.questionTitle")
    case nil: return l.shared("settings.accounts.login.title")
    }
  }

  var body: some View {
    AccountsSheet(title: title, dismissLabel: l.shared("common.close"), onDismiss: close) {
      if ended {
        failure
      } else if let asking {
        switch asking.wording {
        case .yesNo(let question, let yes, let no):
          yesNoQuestion(asking.question, question: question, yes: yes, no: no)
        case .secret(let question, let field, let submit):
          secretQuestion(asking.question, question: question, field: field, submit: submit)
        case .options(let question, let submit, let options):
          optionsQuestion(asking.question, question: question, submit: submit, options: options)
        case .unworded:
          unworded
        }
      } else {
        running
      }
    }
    .interactiveDismissDisabled()
    .task {
      guard !started else { return }
      started = true
      if start { begin() }
    }
    .onChange(of: held) { _, current in
      if let current { lastSeen = current }
    }
    .onChange(of: step) { _, step in react(step) }
    // A new question starts with an empty field and no option chosen.
    .onChange(of: asking?.question.id) {
      secret = ""
      chosen = ""
    }
    .onChange(of: closesNow) { _, closes in
      if closes { onClose() }
    }
  }

  /// A login that succeeded, or that another client cancelled, or that has vanished, has nothing more to show, and nor
  /// has one in a status of a newer daemon, which cannot be followed.
  private var closesNow: Bool {
    if refusal != nil { return false }
    return LoginPresentation.closesScreen(step) || (held == nil && AccountRecords.isActive(lastSeen))
  }

  private var running: some View {
    let agentName = l.providerLabel(agent, store.providers)
    return Group {
      Section {
        Text(verbatim: l.shared("settings.accounts.login.intro", l.isolated(agentName), l.isolated(name)))
        HStack(alignment: .top, spacing: 10) {
          ProgressView()
          if case .waiting(let code, _, _) = step {
            if let code {
              Text(verbatim: l.shared("settings.accounts.login.waitingCode", l.isolated(code)))
            } else {
              Text(verbatim: l.shared("settings.accounts.login.waiting"))
            }
          }
        }
      }
      Section {
        if let page = LoginPresentation.pageToReopen(step) {
          Button(l.shared("settings.accounts.login.reopen")) { openURL(page) }
        }
        Button(l.shared("settings.accounts.login.cancel"), role: .cancel, action: close)
      }
    }
  }

  /// The sentence naming the agent and the account a question opens with.
  private var questionLead: some View {
    Text(
      verbatim: l.shared(
        "settings.accounts.login.questionLead", l.isolated(l.providerLabel(agent, store.providers)), l.isolated(name)))
  }

  private func questionText(_ asked: ControlOutput.LoginQuestion, _ key: String) -> some View {
    Text(verbatim: l.shared(key, named: asked.params))
  }

  private func yesNoQuestion(_ asked: ControlOutput.LoginQuestion, question: String, yes: String, no: String)
    -> some View
  {
    Group {
      Section {
        questionLead
        questionText(asked, question)
      }
      Section {
        Button {
          send(asked, LoginQuestions.answer(true), from: .yes)
        } label: {
          pending(l.shared(yes), .yes)
        }
        .fontWeight(.semibold)
        Button {
          send(asked, LoginQuestions.answer(false), from: .no)
        } label: {
          pending(l.shared(no), .no)
        }
      }
      .disabled(answering)
    }
  }

  private func optionsQuestion(
    _ asked: ControlOutput.LoginQuestion, question: String, submit: String, options: [LoginQuestions.Option]
  ) -> some View {
    Group {
      Section {
        questionLead
        questionText(asked, question)
      }
      Section {
        // Each option is a 44 pt row, which spaces them.
        ForEach(options, id: \.value) { option in
          RadioRow(
            label: l.shared(option.label), description: option.description.map { l.shared($0) },
            chosen: chosen == option.value
          ) {
            chosen = option.value
          }
        }
      }
      .disabled(answering)
      Section {
        Button {
          sendChoice(asked)
        } label: {
          pending(l.shared(submit), .submit)
        }
        .disabled(chosen.isEmpty)
      }
      .disabled(answering)
    }
  }

  private func secretQuestion(_ asked: ControlOutput.LoginQuestion, question: String, field: String, submit: String)
    -> some View
  {
    Group {
      Section {
        questionLead
        questionText(asked, question)
        if let page = LoginPresentation.pageToReopen(step) {
          Button(l.shared("settings.accounts.login.reopen")) { openURL(page) }
        }
      }
      Section {
        SecureField(
          text: $secret, prompt: Text(verbatim: l.shared("settings.accounts.login.secret.placeholder"))
        ) {
          Text(verbatim: l.shared(field))
        }
        .fieldName(l.shared(field))
        .autocorrectionDisabled()
        .plainSecretEntry()
        .environment(\.layoutDirection, secret.isEmpty ? l.layoutDirection : .leftToRight)
        .onSubmit { sendSecret(asked) }
        Button {
          sendSecret(asked)
        } label: {
          pending(l.shared(submit), .submit)
        }
        .disabled(secret.isEmpty)
      }
      .disabled(answering)
    }
  }

  /// A button's label, held pending while the answer it gave is on its way.
  private func pending(_ label: String, _ button: AnswerButton) -> some View {
    Text(verbatim: label).pendingLabel(pressed == button)
  }

  /// A question the app has no words for: the login waits for an answer that cannot be given here.
  private var unworded: some View {
    let dir = SignInHint.configDir(in: store, agent: agent, account: account)
    return Group {
      Section {
        Label {
          Text(
            verbatim: l.shared(
              "settings.accounts.login.questionUnwordedLead", l.isolated(l.providerLabel(agent, store.providers)),
              l.isolated(name)))
        } icon: {
          Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
        }
        Text(verbatim: l.shared("settings.accounts.login.questionUnworded"))
        // Said only for a directory that is known, which the remedy names.
        if let dir {
          Text(
            verbatim: l.shared(
              "settings.accounts.login.questionUnwordedRemedy",
              l.isolated(HostPath.display(dir, paths: store.hostPaths))))
        }
      }
      Section {
        Button(l.shared("settings.accounts.login.cancel"), role: .cancel, action: close)
      }
    }
  }

  private func sendChoice(_ asked: ControlOutput.LoginQuestion) {
    guard !answering, !chosen.isEmpty else { return }
    send(asked, LoginQuestions.answer(choice: chosen), from: .submit)
  }

  private func sendSecret(_ asked: ControlOutput.LoginQuestion) {
    guard !answering, !secret.isEmpty else { return }
    send(asked, LoginQuestions.answer(secret: secret), from: .submit) { secret = "" }
  }

  /// Sends the answer to `asked`. An answer the login no longer waits for (another client gave one first, or the login
  /// ended) is not a failure: the login's own updates show where it is.
  private func send(
    _ asked: ControlOutput.LoginQuestion, _ answer: ControlInput.LoginAnswer, from button: AnswerButton,
    onSent: @escaping () -> Void = {}
  ) {
    guard !answering else { return }
    pressed = button
    let request = AccountRequests.answerLoginQuestion(
      agent: agent, account: account, question: asked.id, answer: answer)
    let title = l.shared("settings.accounts.login.answerFailedTitle")
    Task {
      do {
        _ = try await client.request(request)
        onSent()
      } catch RequestError.daemon(let error) {
        if LoginQuestions.isStale(error.code) { onSent() } else { client.report(error, title: title, keepTitle: true) }
      } catch {
      }
      pressed = nil
    }
  }

  private var failure: some View {
    let agentName = l.providerLabel(agent, store.providers)
    let cause = endCause
    let reason: String? = {
      guard let cause, cause.code != "login_failed" else { return nil }
      return cause.code == "account_being_removed"
        ? l.shared("settings.accounts.login.failedBeingRemoved") : l.sentence(cause)
    }()
    return Group {
      Section {
        if loginTimedOut {
          Text(verbatim: l.shared("settings.accounts.login.timedOutLead", l.isolated(agentName), l.isolated(name)))
        } else if let reason {
          Text(
            verbatim: l.shared(
              "settings.accounts.login.failedLeadBecause", l.isolated(agentName), l.isolated(name), reason))
        } else {
          Text(verbatim: l.shared("settings.accounts.login.failedLead", l.isolated(agentName), l.isolated(name)))
        }
        // A cause the app has no words for is classified as the desktop's failed login classifies it: an unexpected
        // one asks to be reported, one the system's text names a cause for says its remedy.
        if let guidance = uncataloguedGuidance {
          Text(verbatim: guidance)
        }
        // The raw text, behind Error details as the desktop's failed login keeps it.
        FailureDetails(cause.flatMap { l.detailsText($0) })
      }
      Section {
        Button(l.shared("settings.accounts.login.again"), action: begin)
        if let reportURL {
          Button(l.shared("error.issue.report")) { openURL(reportURL) }
        }
      }
    }
  }

  /// Whether the login ended by timing out, with no refusal to say instead.
  private var loginTimedOut: Bool { step == .timedOut && refusal == nil }

  /// Why the login ended, said as its cause: the refusal, else what the agent's CLI said; none for a timeout.
  private var endCause: DaemonError? { loginTimedOut ? nil : refusal ?? failedCause }

  /// The cause of the login's end where the app has no words for it, which the desktop's failed login classifies.
  private var uncataloguedCause: DaemonError? {
    endCause.flatMap { l.isUncatalogued($0) ? $0 : nil }
  }

  /// What the failed login adds for a cause the app has no words for (the desktop's `AccountLoginDialog`): the
  /// guidance to report an unexpected one, else the remedy of the cause the system's text names.
  private var uncataloguedGuidance: String? {
    guard let cause = uncataloguedCause else { return nil }
    switch l.classification(cause) {
    case .unexpected: return l.reportGuidance(issueURL: info.issueURL)
    case .actionable(let recovery): return l.recoveryText(recovery, error: cause)
    }
  }

  /// Where Report issue opens the Issue page for a login that failed unexpectedly; nil for any other end.
  private var reportURL: URL? {
    uncataloguedCause.flatMap { l.issueReportURL($0, info: info, device: client) }
  }

  /// What the agent's CLI said when the login failed, where it said anything.
  private var failedCause: DaemonError? {
    guard case .failed(let failure?) = step else { return nil }
    return DaemonError(code: failure.code, params: failure.params, message: failure.message)
  }

  /// Opens the authorization page the moment the daemon has it, once, where the phone does it.
  private func react(_ step: LoginPresentation.Step) {
    guard !openedPage, let page = LoginPresentation.pageToOpen(step, startedHere: start) else { return }
    openedPage = true
    openURL(page)
  }

  private func begin() {
    refusal = nil
    lastSeen = nil
    openedPage = false
    // The record of an earlier login that ended is dropped, for the new one's to stand in its place.
    let prior = AccountRecords.login(in: store, agent: agent, account: account)
    earlier = prior.flatMap { AccountRecords.isActive($0) ? nil : $0 }
    let request = AccountRequests.startLogin(agent: agent, account: account)
    starting = Task {
      do {
        _ = try await client.request(request)
      } catch RequestError.daemon(let error) {
        // A login of this account is already running: take it up, as the daemon's events bring it in.
        if error.code != "login_already_running" { refusal = error }
      } catch {
      }
      starting = nil
    }
  }

  /// Closing ends a login that is still running, whichever way it is closed.
  private func close() {
    let pending = starting
    let running = AccountRecords.isActive(held ?? lastSeen)
    if pending != nil || running {
      let (agent, account) = (agent, account)
      let title = l.shared("settings.accounts.login.cancelFailedTitle")
      Task { [client] in
        await pending?.value
        do {
          _ = try await client.request(AccountRequests.cancelLogin(agent: agent, account: account))
        } catch RequestError.daemon(let error) {
          if error.code != "login_not_running" { client.report(error, title: title) }
        } catch {
        }
      }
    }
    onClose()
  }
}

extension View {
  /// A code pasted from a browser is taken as typed: no capitals added, offered as a one-time code.
  fileprivate func plainSecretEntry() -> some View {
    #if canImport(UIKit)
      textContentType(.oneTimeCode).textInputAutocapitalization(.never)
    #else
      self
    #endif
  }
}
