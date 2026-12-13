import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A refusal or failure shown over a dialog, which stays open for another try unless the failure says it has nothing
/// left to try (`closesDialog`). The sheet itself presents it (`dialogFailure`), since an alert of the device's root
/// view would sit behind the sheet.
struct DialogFailure: Identifiable, Equatable {
  /// What the alert says.
  enum Content: Equatable {
    /// A failure the app words itself, said as it is.
    case text(String)
    /// A daemon failure, worded with what the desktop's alert adds (`Localizer.alertText`): the cause the system's text
    /// names after a sentence that states only its cause, the guidance the alert adds (the remedy of an actionable
    /// failure, or the guidance to report an unexpected one), then `extra` (a further remedy), then, last, the daemon's
    /// English text its words leave out.
    case daemon(DaemonError, extra: [String])
    /// The sessions a batch could not switch to `account`, said together (`Localizer.accountSwitchFailureText`), with
    /// the guidance to report and Report issue where one of the failures is unexpected.
    case accountSwitch([AccountSwitching.Failure], account: String)
  }

  let id = UUID()
  var title: String
  var content: Content
  /// The remedy the dialog names for its failure (the desktop's call-site `recovery`, such as
  /// `ErrorClassifier.appDataRecovery`), which the classification weighs; nil where it names none.
  var recovery: String?
  /// Whether the dialog closes once the alert is acknowledged, having nothing left to try again (a batch done with
  /// some of it failed, a handoff whose work moved); its remedy's Settings then takes the dialog's place.
  var closesDialog = false

  init(title: String, message: String) {
    self.title = title
    self.content = .text(message)
  }

  init(title: String, error: DaemonError, extra: [String] = [], recovery: String? = nil) {
    self.title = title
    self.content = .daemon(error, extra: extra)
    self.recovery = recovery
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
    case .accountSwitch(let failures, _): failures.compactMap(\.error.daemonError)
    }
  }
}

extension View {
  /// Shows `failure` in an alert with its title, acknowledged by its own button, with the control of its remedy, or
  /// Report issue for an unexpected failure, before it.
  func dialogFailure(_ failure: Binding<DialogFailure?>) -> some View {
    modifier(DialogFailureAlert(failure: failure))
  }
}

private struct DialogFailureAlert: ViewModifier {
  @Binding var failure: DialogFailure?
  @Environment(\.localizer) private var l
  @Environment(\.appInfo) private var info
  @Environment(\.openURL) private var openURL
  @Environment(\.deviceClient) private var client
  @Environment(\.sheets) private var sheets
  @Environment(\.toasts) private var toasts
  @Environment(\.settingsSteering) private var steering
  @Environment(\.dismiss) private var dismiss
  /// Settings drawn over the dialog by the failure's remedy, as the desktop draws it over an open dialog, which keeps
  /// what was typed in it for when Settings closes.
  @State private var settings: SettingsOver?
  /// Whether the remedy put Settings in the dialog's place, so the dialog's closing on acknowledgement leaves it.
  @State private var handedOff = HandOff()

  private final class HandOff {
    var toSettings = false
  }

  /// Settings at Agent accounts over a dialog, as its failure's remedy asked.
  private struct SettingsOver: Identifiable {
    let id = UUID()
    let client: DeviceClient
    let request: SettingsRequest
  }

  func body(content: Content) -> some View {
    content.sheet(item: $settings) { over in
      SettingsScreen(client: over.client, initial: SettingsTarget(section: .accounts, addAgent: over.request.addAgent))
        .toastStack(toasts)
    }
    .alert(
      failure?.title ?? l.shared("error.title"),
      isPresented: Binding(
        get: { failure != nil },
        set: { presented in
          guard !presented, let shown = failure else { return }
          failure = nil
          // A dialog with nothing left to try closes with its alert, unless its remedy already put Settings in its
          // place, whichever of the two the alert does first.
          if shown.closesDialog, !handedOff.toSettings { sheets?.dismiss() }
        }),
      presenting: failure
    ) { shown in
      // The control of the failure's remedy, as the error alert offers it (`ErrorAlert`): Settings at Agent accounts,
      // or a page to open.
      if let remedy = l.dialogRemedy(of: shown, device: client) {
        Button {
          switch remedy {
          case .link(let link): openURL(link.url)
          case .settings(let request): openSettings(request, for: shown)
          }
        } label: {
          Text(verbatim: l.shared(ErrorAlert.remedyLabelKey(remedy)))
        }
      }
      // An unexpected failure is reported from here, as the desktop's alert offers it.
      if let url = l.issueReportURL(shown.errors, info: info, device: client, recovery: shown.recovery) {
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
      case .daemon(let error, let extra):
        Text(
          verbatim: l.alertText(
            error, issueURL: info.issueURL, signInHint: l.signInHint(of: error, device: client),
            recovery: shown.recovery, adding: extra))
      case .accountSwitch(let failures, let account):
        Text(
          verbatim: l.accountSwitchFailureText(
            failures, account: account, issueURL: info.issueURL,
            signInHint: { l.signInHint(of: $0, device: client) }))
      }
    }
  }
}

/// Whether a sheet is still up, for work it started that may end after it is gone, so a failure is never lost, as the
/// desktop raises it globally: an alert over the sheet while it is up (`dialogFailure`); once it is gone, handed up the
/// views it was open over (`parent`, each holding failures with `heldFailures`) to the first still up, which says it
/// over whatever sheet it has open meanwhile (the editor Configure opened in the details' place); else the app's error
/// alert, which can only say a refusal of the daemon (a lost connection already shows on the device's screen). Held by
/// the sheet (`@State`, wired with `sheetFailures`), marked gone as the sheet closes itself or opens another in its
/// place (`gone`), as its presentation ends and as it disappears; the work holds the object, which outlives the view.
@MainActor
final class SheetPresence {
  private(set) var shown = true
  /// The presence of the view this one's view is open over, from `parentPresence`.
  var parent: SheetPresence?
  private var show: ((DialogFailure) -> Void)?

  func gone() { shown = false }

  /// Marks a view that holds failures handed up to it up again, saying them with `show`.
  func appeared(show: @escaping (DialogFailure) -> Void) {
    shown = true
    self.show = show
  }

  /// Says `error` under `title`: in the sheet (`inSheet`) while it is up, else as the type's comment says.
  func raise(
    _ error: any Error, title: String, client: DeviceClient, _ l: Localizer, inSheet: (DialogFailure) -> Void
  ) {
    let failure = l.failure(error, title: title)
    if shown {
      inSheet(failure)
      return
    }
    var holder = parent
    while let up = holder {
      if up.shown, let show = up.show {
        show(failure)
        return
      }
      holder = up.parent
    }
    client.report(error as? RequestError ?? .connectionLost, title: title)
  }
}

extension EnvironmentValues {
  /// The presence of the view a sheet is open over, for a failure that ends after the sheet is gone
  /// (`SheetPresence`).
  @Entry var parentPresence: SheetPresence? = nil
}

extension View {
  /// Holds the failures sheets gone hand up to this view (`SheetPresence`), in `queue`: the first is an alert over the
  /// view while `showsHere`, the next once it is acknowledged; a copy of one waiting is not added again
  /// (`DialogFailure.queued`). A view with a sheet open says them over the sheet instead (`dialogFailures` there), so
  /// it passes `showsHere` false meanwhile. The views under it see `presence` as their parent.
  func heldFailures(_ queue: Binding<[DialogFailure]>, presence: SheetPresence, showsHere: Bool) -> some View {
    modifier(HeldFailures(queue: queue, presence: presence, showsHere: showsHere))
  }

  /// Says the first of `queue` in an alert, the next once it is acknowledged. On a sheet's content (`inSheet`), only
  /// while the sheet is presented, so a sheet sliding away never takes one off the queue that nobody acknowledged.
  func dialogFailures(_ queue: Binding<[DialogFailure]>, inSheet: Bool = false) -> some View {
    modifier(QueuedFailures(queue: queue, inSheet: inSheet))
  }

  /// The wiring of a sheet that holds a `SheetPresence`: its failures an alert over it (`failure`), its presence's
  /// parent the view it is open over, and marked gone as its presentation ends (a swipe down, its subject gone) and as
  /// it disappears.
  func sheetFailures(_ failure: Binding<DialogFailure?>, presence: SheetPresence) -> some View {
    modifier(SheetFailures(failure: failure, presence: presence))
  }
}

extension DialogFailure {
  /// `queue` with `failure` added at its end, unless a copy of it (the same title and content) already waits there.
  static func queued(_ failure: DialogFailure, in queue: [DialogFailure]) -> [DialogFailure] {
    queue.contains { $0.title == failure.title && $0.content == failure.content } ? queue : queue + [failure]
  }
}

private struct QueuedFailures: ViewModifier {
  @Binding var queue: [DialogFailure]
  var inSheet: Bool
  @Environment(\.isPresented) private var isPresented

  func body(content: Content) -> some View {
    let shows = !inSheet || isPresented
    content.dialogFailure(
      Binding(
        get: { shows ? queue.first : nil },
        set: { if $0 == nil, shows, !queue.isEmpty { queue.removeFirst() } }))
  }
}

private struct SheetFailures: ViewModifier {
  @Binding var failure: DialogFailure?
  let presence: SheetPresence
  @Environment(\.parentPresence) private var parent
  @Environment(\.isPresented) private var isPresented

  func body(content: Content) -> some View {
    content
      .dialogFailure($failure)
      .onAppear { presence.parent = parent }
      .onChange(of: isPresented) { _, presented in
        if !presented { presence.gone() }
      }
      .onDisappear { presence.gone() }
  }
}

private struct HeldFailures: ViewModifier {
  @Binding var queue: [DialogFailure]
  let presence: SheetPresence
  var showsHere: Bool
  @Environment(\.parentPresence) private var parent

  func body(content: Content) -> some View {
    content
      .environment(\.parentPresence, presence)
      .dialogFailures(showsHere ? $queue : .constant([]))
      .onAppear {
        presence.parent = parent
        let queue = $queue
        presence.appeared { failure in queue.wrappedValue = DialogFailure.queued(failure, in: queue.wrappedValue) }
      }
      .onDisappear { presence.gone() }
  }
}

extension DialogFailureAlert {
  /// Opens Settings at Agent accounts for a failure's remedy, as the desktop acknowledges the alert and opens Settings,
  /// one only: within Settings, the open Settings is steered there (`settingsSteering`), the dialog closed so the page
  /// shows; for a dialog with nothing left to try, Settings takes its place as the device's sheet; over any other
  /// dialog, Settings is drawn over it, which keeps what was typed in it.
  fileprivate func openSettings(_ request: SettingsRequest, for shown: DialogFailure) {
    if let steering {
      if steering.closesSheet { dismiss() }
      steering.steer(request)
    } else if shown.closesDialog, let sheets, let client {
      handedOff.toSettings = true
      sheets.present(
        SettingsDialogs.settings(client: client, section: .accounts, addAgent: request.addAgent, replacing: true))
    } else {
      settings = client.map { SettingsOver(client: $0, request: request) }
    }
  }
}

/// How a failure inside Settings opens Settings at Agent accounts: by steering the Settings it is in rather than
/// opening another (the desktop's `openSettingsAt`). `closesSheet` says whether the failure's alert stands over a
/// sheet or page of Settings to close first, so the page shows; Settings' own alert has none.
struct SettingsSteering {
  var closesSheet: Bool
  var steer: @MainActor (SettingsRequest) -> Void
}

extension EnvironmentValues {
  /// Set by Settings for what is shown within it.
  @Entry var settingsSteering: SettingsSteering? = nil
}

extension Localizer {
  /// The control of the remedy a dialog's failure alert offers, as the desktop's alert does: the control of the remedy
  /// of its one failure, or of the one remedy every failure of a batch shares (the desktop's `sharedRecovery`), unless
  /// a provider's own way to log in stands in for the advice to log in: for a batch, the hint of the failure its
  /// remedy line is said for (`accountSwitchRemedies`), so the button and the words agree. Settings needs the device
  /// the dialog is on.
  @MainActor func dialogRemedy(of failure: DialogFailure, device: DeviceClient?) -> ErrorRemedy? {
    let recovery: String?
    switch failure.content {
    case .text: return nil
    case .daemon(let error, _):
      recovery = classification(error, recovery: failure.recovery).recovery
      if recovery == "accountNotSignedIn", signInHint(of: error, device: device) != nil { return nil }
    case .accountSwitch(let failures, _):
      let errors = failures.compactMap(\.error.daemonError)
      guard errors.count == failures.count, let first = errors.first else { return nil }
      let shared = classification(first).recovery
      guard errors.allSatisfy({ classification($0).recovery == shared }) else { return nil }
      if shared == "accountNotSignedIn", signInHint(of: first, device: device) != nil { return nil }
      recovery = shared
    }
    guard let remedy = recovery.flatMap(ErrorRemedy.of(recovery:)) else { return nil }
    switch remedy {
    case .link: return remedy
    case .settings: return device == nil ? nil : remedy
    }
  }

  /// The words of the provider's own way to log in that `error` asks for on `device` (`DeviceClient.signInHintTarget`),
  /// which stand in for the advice to log in; nil for any other failure.
  @MainActor func signInHint(of error: DaemonError, device: DeviceClient?) -> String? {
    device?.signInHintTarget(of: error).map { signInHint(agent: $0.agent, displayedDir: $0.dir) }
  }
}

extension Localizer {
  /// A request's failure in words, titled `title` as the desktop UI titles it; `recovery` gives the remedy the dialog
  /// names for a daemon failure (`DialogFailure.recovery`).
  func failure(
    _ error: RequestError, title: String, recovery: (DaemonError) -> String? = { _ in nil }
  ) -> DialogFailure {
    switch error {
    case .daemon(let error): DialogFailure(title: title, error: error, recovery: recovery(error))
    case .connectionLost: DialogFailure(title: title, message: shared("connection.error.connectionClosed"))
    case .notConnected: DialogFailure(title: title, message: shared("connection.disconnected"))
    }
  }

  /// A failure caught where the error's type is not inferred: a request's failure in words, anything else as a lost
  /// connection.
  func failure(
    _ error: any Error, title: String, recovery: (DaemonError) -> String? = { _ in nil }
  ) -> DialogFailure {
    failure(error as? RequestError ?? .connectionLost, title: title, recovery: recovery)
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
