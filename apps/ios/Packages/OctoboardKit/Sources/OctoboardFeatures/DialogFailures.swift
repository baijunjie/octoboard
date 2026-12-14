import OctoboardClient
import OctoboardProtocol
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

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
  @Environment(\.isPresented) private var isPresented
  /// Whether the remedy put Settings in the dialog's place, so the dialog's closing on acknowledgement leaves it, and
  /// the steer that waits for the sheet or page it closed to be gone.
  @State private var handedOff = HandOff()

  private final class HandOff {
    var toSettings = false
    var steerOnceGone: (@MainActor () -> Void)?
    /// The navigation stack the alert's view is shown in, to tell a page of Settings' own stack from a sheet.
    let stack = NavigationStackReference()
  }

  /// Settings at Agent accounts over a dialog, as its failure's remedy asked.
  private struct SettingsOver: Identifiable {
    let id = UUID()
    let client: DeviceClient
    let request: SettingsRequest
  }

  func body(content: Content) -> some View {
    content
      .background(NavigationStackReader(reference: handedOff.stack))
      // The sheet a steer closed has gone, so a sheet the steered page opens (Add agent) is not dropped as it
      // would be while another is still closing.
      .onDisappear {
        guard let steer = handedOff.steerOnceGone else { return }
        handedOff.steerOnceGone = nil
        steer()
      }
      .sheet(item: $settings) { over in
        SettingsScreen(
          client: over.client, initial: SettingsTarget(section: .accounts, addAgent: over.request.addAgent)
        )
        .toastStack(toasts)
      }
      .alert(
        failure?.title ?? l.shared("error.title"),
        // Taken off only by one of its buttons (`acknowledge`): an alert SwiftUI closes as its view goes leaves its
        // failure, which a view holding failures then hands up (`heldFailures`) rather than dropping it.
        isPresented: Binding(get: { failure != nil }, set: { _ in }),
        presenting: failure
      ) { shown in
        // The control of the failure's remedy, as the error alert offers it (`ErrorAlert`): Settings at Agent accounts,
        // or a page to open.
        if let remedy = l.dialogRemedy(of: shown, device: client) {
          Button {
            acknowledge(shown)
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
            acknowledge(shown)
            openURL(url)
          } label: {
            Text(verbatim: l.shared("error.issue.report"))
          }
        }
        Button(role: .cancel) {
          acknowledge(shown)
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

  /// Hands the failures a view still held as it went (a page Settings was steered away from) to the first view it was
  /// open over that is still up, so none is lost; dropped only where none is.
  func handUp(_ failures: [DialogFailure]) {
    var holder = parent
    while let up = holder {
      if up.shown, let show = up.show {
        failures.forEach(show)
        return
      }
      holder = up.parent
    }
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
      .onDisappear {
        presence.gone()
        // What the view still held goes up with it, said by the view it was open over.
        guard !queue.isEmpty else { return }
        let rest = queue
        queue = []
        presence.handUp(rest)
      }
  }
}

extension DialogFailureAlert {
  /// Takes `shown` off as one of its alert's buttons is pressed. A dialog with nothing left to try closes with it,
  /// unless its remedy put Settings in its place (`openSettings` runs after this, so it is told by the remedy).
  fileprivate func acknowledge(_ shown: DialogFailure) {
    guard failure?.id == shown.id else { return }
    failure = nil
    guard shown.closesDialog else { return }
    Task { @MainActor in if !handedOff.toSettings { sheets?.dismiss() } }
  }

  /// Opens Settings at Agent accounts for a failure's remedy, as the desktop acknowledges the alert and opens Settings,
  /// one only: within Settings, the open Settings is steered there (`settingsSteering`), the dialog closed so the page
  /// shows; for a dialog with nothing left to try, Settings takes its place as the device's sheet; over any other
  /// dialog, Settings is drawn over it, which keeps what was typed in it.
  fileprivate func openSettings(_ request: SettingsRequest, for shown: DialogFailure) {
    if let steering {
      switch SteerMove.of(
        closesSheet: steering.closesSheet, presented: isPresented,
        onSettingsStack: handedOff.stack.isSame(as: steering.stack))
      {
      case .atOnce:
        // In one move, as the desktop goes straight to the section: a page of Settings' own stack goes as the path is
        // replaced. After this turn, so the alert is done with its failure and what the page held is handed up
        // without it.
        Task { @MainActor in steering.steer(request) }
      case .onceSheetGone:
        // Once the sheet has gone (`onDisappear`), since a sheet the steered page opens (Add agent) is dropped while
        // another is still closing.
        handedOff.steerOnceGone = { steering.steer(request) }
        dismiss()
      }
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
/// opening another (the desktop's `openSettingsAt`). `closesSheet` says whether the failure's alert may stand over a
/// sheet or page of Settings; Settings' own alert stands over neither. `stack` is Settings' own navigation stack, to tell
/// a page of it, which the steer replaces, from a sheet, which has to close first; `holdsAlerts` asks Settings to keep
/// the failures handed up to it for after a sheet a page opens (Add agent), which an alert would collide with.
struct SettingsSteering {
  var closesSheet: Bool
  var stack: NavigationStackReference
  var steer: @MainActor (SettingsRequest) -> Void
  var holdsAlerts: @MainActor (Bool) -> Void = { _ in }
}

/// How a steer moves Settings: at once where the failure's alert stands over a page of Settings' own stack (or over
/// nothing to close), which the new path replaces, or once the sheet it stands over has gone.
enum SteerMove: Equatable {
  case atOnce
  case onceSheetGone

  static func of(closesSheet: Bool, presented: Bool, onSettingsStack: Bool) -> SteerMove {
    closesSheet && presented && !onSettingsStack ? .onceSheetGone : .atOnce
  }
}

/// The navigation stack a view is shown in, read from UIKit by a `NavigationStackReader` in its background: the
/// navigation controller of the view controller holding it (none for a sheet without a stack of its own).
@MainActor
final class NavigationStackReference {
  #if canImport(UIKit)
    weak var view: UIView?

    var controller: UINavigationController? {
      var responder: UIResponder? = view
      while let next = responder?.next {
        if let owner = next as? UIViewController { return owner.navigationController }
        responder = next
      }
      return nil
    }

    func isSame(as other: NavigationStackReference) -> Bool {
      guard let mine = controller, let theirs = other.controller else { return false }
      return mine === theirs
    }
  #else
    func isSame(as other: NavigationStackReference) -> Bool { false }
  #endif
}

#if canImport(UIKit)
  struct NavigationStackReader: UIViewRepresentable {
    let reference: NavigationStackReference

    func makeUIView(context: Context) -> UIView {
      let view = UIView()
      view.isUserInteractionEnabled = false
      view.isAccessibilityElement = false
      reference.view = view
      return view
    }

    func updateUIView(_ view: UIView, context: Context) { reference.view = view }
  }
#else
  struct NavigationStackReader: View {
    let reference: NavigationStackReference
    var body: some View { Color.clear }
  }
#endif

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
}
