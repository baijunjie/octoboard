import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A refusal or failure shown over a dialog, which stays open for another try. The sheet itself presents it
/// (`dialogFailure`), since an alert of the device's root view would sit behind the sheet.
struct DialogFailure: Identifiable, Equatable {
  let id = UUID()
  var title: String
  /// The alert's text, for a failure the app words itself; empty for a daemon failure (`error`), worded as it shows.
  var message: String
  /// The daemon failure the alert says, worded with what the desktop's alert adds (`Localizer.alertText`): the
  /// guidance a failure the app has no words for takes, then, last, the daemon's English text it leaves out.
  var error: DaemonError?
  /// Lines said after a daemon failure's own words and before its English text (a further remedy).
  var extra: [String] = []

  init(title: String, message: String) {
    self.title = title
    self.message = message
  }

  init(title: String, error: DaemonError, extra: [String] = []) {
    self.title = title
    self.message = ""
    self.error = error
    self.extra = extra
  }
}

extension View {
  /// Shows `failure` in an alert with its title, acknowledged by one button.
  func dialogFailure(_ failure: Binding<DialogFailure?>) -> some View {
    modifier(DialogFailureAlert(failure: failure))
  }
}

private struct DialogFailureAlert: ViewModifier {
  @Binding var failure: DialogFailure?
  @Environment(\.localizer) private var l
  @Environment(\.appInfo) private var info

  func body(content: Content) -> some View {
    content.alert(
      failure?.title ?? l.shared("error.title"),
      isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } }),
      presenting: failure
    ) { _ in
      Button(role: .cancel) {
      } label: {
        Text(verbatim: l.shared("error.acknowledge"))
      }
    } message: { shown in
      Text(verbatim: shown.error.map { l.alertText($0, issueURL: info.issueURL, adding: shown.extra) } ?? shown.message)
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
