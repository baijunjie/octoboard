import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A refusal or failure shown over a dialog, which stays open for another try. The sheet itself presents it
/// (`dialogFailure`), since an alert of the device's root view would sit behind the sheet.
struct DialogFailure: Identifiable, Equatable {
  /// What the alert says.
  enum Content: Equatable {
    /// A failure the app words itself, said as it is.
    case text(String)
    /// A daemon failure, worded with what the desktop's alert adds (`Localizer.alertText`): the guidance a failure the
    /// app has no words for takes, then `extra` (a further remedy), then, last, the daemon's English text its words
    /// leave out.
    case daemon(DaemonError, extra: [String])
    /// The sessions a batch could not switch to `account`, said together (`Localizer.accountSwitchFailureText`), with
    /// the guidance to report and Report issue where one of the failures is unexpected.
    case accountSwitch([AccountSwitching.Failure], account: String)
  }

  let id = UUID()
  var title: String
  var content: Content

  init(title: String, message: String) {
    self.title = title
    self.content = .text(message)
  }

  init(title: String, error: DaemonError, extra: [String] = []) {
    self.title = title
    self.content = .daemon(error, extra: extra)
  }

  init(title: String, content: Content) {
    self.title = title
    self.content = content
  }

  /// The daemon failures the alert says, for whether it offers Report issue.
  var errors: [DaemonError] {
    switch content {
    case .text: []
    case .daemon(let error, _): [error]
    case .accountSwitch(let failures, _):
      failures.compactMap { failure in
        guard case .daemon(let error) = failure.error else { return nil }
        return error
      }
    }
  }
}

extension View {
  /// Shows `failure` in an alert with its title, acknowledged by its own button, with Report issue before it for an
  /// unexpected failure.
  func dialogFailure(_ failure: Binding<DialogFailure?>) -> some View {
    modifier(DialogFailureAlert(failure: failure))
  }
}

private struct DialogFailureAlert: ViewModifier {
  @Binding var failure: DialogFailure?
  @Environment(\.localizer) private var l
  @Environment(\.appInfo) private var info
  @Environment(\.openURL) private var openURL

  func body(content: Content) -> some View {
    content.alert(
      failure?.title ?? l.shared("error.title"),
      isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } }),
      presenting: failure
    ) { shown in
      // An unexpected failure is reported from here, as the desktop's alert offers it.
      if let url = l.issueReportURL(shown.errors, issueURL: info.issueURL) {
        Button {
          openURL(url)
        } label: {
          Text(verbatim: l.shared("error.issue.report"))
        }
      }
      Button(role: .cancel) {
      } label: {
        Text(verbatim: l.shared("error.acknowledge"))
      }
    } message: { shown in
      switch shown.content {
      case .text(let message): Text(verbatim: message)
      case .daemon(let error, let extra): Text(verbatim: l.alertText(error, issueURL: info.issueURL, adding: extra))
      case .accountSwitch(let failures, let account):
        Text(verbatim: l.accountSwitchFailureText(failures, account: account, issueURL: info.issueURL))
      }
    }
  }
}

extension Localizer {
  /// A request's failure in words, titled `title` as the desktop UI titles it.
  func failure(_ error: RequestError, title: String) -> DialogFailure {
    switch error {
    case .daemon(let error): DialogFailure(title: title, error: error)
    case .connectionLost: DialogFailure(title: title, message: shared("connection.error.connectionClosed"))
    case .notConnected: DialogFailure(title: title, message: shared("connection.disconnected"))
    }
  }

  /// A failure caught where the error's type is not inferred: a request's failure in words, anything else as a lost
  /// connection.
  func failure(_ error: any Error, title: String) -> DialogFailure {
    failure(error as? RequestError ?? .connectionLost, title: title)
  }

  /// How client logic words its sentences in the language shown.
  var words: RequestSentence.Words {
    let l = self
    return RequestSentence.Words(
      shared: { key, arguments in l.shared(key, arguments: arguments) },
      app: { key, arguments in l.app(key, arguments: arguments) },
      isolate: { l.isolated($0) }, list: { ListWording.joined($0, locale: l.locale) })
  }

  /// An agent's name: the shared label of a built-in provider, else the one the daemon serves.
  func providerLabel(_ agent: String, _ providers: [ControlOutput.ProviderInfo]) -> String {
    let key = "provider.\(agent).label"
    if hasShared(key) { return shared(key) }
    return providers.first { $0.id == agent }?.label ?? agent
  }

  /// "2d 3h", "1h 57m" or "12m" until `resetsAt`.
  func countdown(until resetsAt: Int, now: Int) -> String {
    let left = QuotaRules.countdown(until: resetsAt, now: now)
    if left.days > 0 { return shared("quota.duration.days", number(left.days), number(left.hours)) }
    if left.hours > 0 { return shared("quota.duration.hours", number(left.hours), number(left.minutes)) }
    return shared("quota.duration.minutes", number(left.minutes))
  }

  /// "resets in 2h", "resets now", or nil when the agent gives no reset time.
  func resets(_ window: ControlOutput.QuotaWindow, now: Int) -> String? {
    guard let at = window.resetsAt else { return nil }
    return at <= now ? shared("quota.resetsNow") : shared("quota.resetsIn", countdown(until: at, now: now))
  }

  /// That an account is used up, and when `window` resets where the agent says: "Limit reached · resets in 2h".
  func usedUpNote(_ window: ControlOutput.QuotaWindow, now: Int) -> String {
    [shared("quota.usedUp"), resets(window, now: now)].compactMap { $0 }.joined(separator: " · ")
  }

  /// The window named inside a sentence.
  func windowPhrase(
    _ window: ControlOutput.QuotaWindow, naming: ControlOutput.QuotaWindowNaming?, windows: [ControlOutput.QuotaWindow]
  ) -> String {
    switch QuotaWording.phrase(window, naming: naming, windows: windows) {
    case .key(let key)?: shared(key)
    case .model(let key, let model)?: shared(key, isolated(model))
    case nil: ""
    }
  }

  @MainActor
  /// Why the chosen account cannot run a session, as the error text under the account field.
  func problem(_ problem: AccountProblem, store: DeviceStore, now: Int) -> String {
    switch problem {
    case .disabled(let name): shared("accountChoice.disabled.description", isolated(name), shared("settings.title"))
    case .signedOut(let name, let agent, let account):
      signedOut(
        name: name, store: store, agent: agent, account: account, otherwise: "accountChoice.signedOut.description")
    case .changingSharing(let name): shared("accountChoice.sharingChange.description", isolated(name))
    }
  }
}

/// The terminal appearance the app reports: the colour scheme it shows.
extension ColorScheme {
  var terminalAppearance: TerminalAppearance { self == .dark ? .dark : .light }
}
