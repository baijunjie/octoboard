import OctoboardClient
import OctoboardProtocol
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

extension EnvironmentValues {
  /// The device whose screen Sessions shows, which the app's own dialogs, of no device, are lent to.
  @Entry var activeDeviceClient: DeviceClient? = nil
}

/// A button of a dialog lent to external applications (`ClientDialogs`).
struct LentButton {
  var label: String
  var role: ButtonRole?
  /// What pressing it does; nil for one never offered, such as a link.
  var effect: ControlInput.ClientDialogEffect?
  var isEnabled = true
  /// False for the button the system adds by itself, which the dialog does not draw.
  var isDrawn = true
  var action: @MainActor () -> Void = {}

  /// The button that only closes the dialog.
  static func dismiss(
    _ label: String, role: ButtonRole? = .cancel, isDrawn: Bool = true, action: @escaping @MainActor () -> Void = {}
  ) -> LentButton {
    LentButton(label: label, role: role, effect: .dismiss, isDrawn: isDrawn, action: action)
  }
}

/// What a dialog says under its title and offers, stated once for what is drawn and what is published.
struct LentDialog {
  var message: String? = nil
  /// The dialog can be confirmed only on the device.
  var localOnly = false
  /// What is published in place of `message` where that holds text the user wrote and has not sent. Such a dialog
  /// takes no answer from an application, which would lose the text.
  var redactedMessage: String? = nil
  /// What the dialog is about where its text may not tell, such as the id of a failure.
  var subject = ""
  var buttons: [LentButton]
}

/// The line of an option of a lent dialog and whether it is on.
func lentOption(_ label: String, isOn: Bool) -> String { (isOn ? "[x] " : "[ ] ") + label }

extension View {
  /// A system alert that is also lent to external applications while it is up: `client` is the device it concerns,
  /// nil for a dialog of the app's own (`lending`). It is not lent while `onScreen` says the system has not put it
  /// up, and `watched` is for one the system may leave out (`lending`).
  func lentAlert<Item>(
    _ title: String, isPresented: Binding<Bool>, on client: DeviceClient?, presenting item: Item?,
    onScreen: Bool = true, watched: Bool = false, dialog: @escaping (Item) -> LentDialog
  ) -> some View {
    alert(title, isPresented: isPresented, presenting: item) { item in
      LentButtons(buttons: dialog(item).buttons)
    } message: { item in
      if let message = dialog(item).message { Text(verbatim: message) }
    }
    .lending(
      title, isPresented.wrappedValue && onScreen ? item.map { dialog($0).dismissing(isPresented) } : nil, to: client,
      watched: watched)
  }

  /// `lentAlert` for a dialog that needs no item.
  func lentAlert(
    _ title: String, isPresented: Binding<Bool>, on client: DeviceClient?, watched: Bool = false,
    dialog: @escaping () -> LentDialog
  ) -> some View {
    lentAlert(title, isPresented: isPresented, on: client, presenting: (), watched: watched) { _ in dialog() }
  }

  /// A confirmation dialog, its title shown, that is also lent to external applications, as `lentAlert` is.
  func lentConfirmationDialog<Item>(
    _ title: String, isPresented: Binding<Bool>, on client: DeviceClient?, presenting item: Item?,
    dialog: @escaping (Item) -> LentDialog
  ) -> some View {
    confirmationDialog(title, isPresented: isPresented, titleVisibility: .visible, presenting: item) { item in
      LentButtons(buttons: dialog(item).buttons)
    } message: { item in
      if let message = dialog(item).message { Text(verbatim: message) }
    }
    .lending(title, isPresented.wrappedValue ? item.map { dialog($0).dismissing(isPresented) } : nil, to: client)
  }

  /// `lentConfirmationDialog` for a dialog that needs no item.
  func lentConfirmationDialog(
    _ title: String, isPresented: Binding<Bool>, on client: DeviceClient?, dialog: @escaping () -> LentDialog
  ) -> some View {
    lentConfirmationDialog(title, isPresented: isPresented, on: client, presenting: ()) { _ in dialog() }
  }

  /// Lends `dialog`, drawn by the caller, while it is non-nil, this view is on screen and the app is not locked. With
  /// no `client` it is a dialog of the app's own: only its title and its dismissing buttons go, to the device Sessions
  /// shows. While a dialog lent from within this view is up, this one offers no choices: only that one can be
  /// answered. `watched` is for an alert of this title that the system leaves out while a sheet is up: it is lent
  /// only once seen on screen, so it is never acknowledged unseen.
  func lending(_ title: String, _ dialog: LentDialog?, to client: DeviceClient?, watched: Bool = false) -> some View {
    modifier(Lending(title: title, dialog: dialog, client: client, watched: watched))
  }

  /// Lends a modal form that blocks the app: its title alone, with no choices, so that what the user typed is never
  /// closed from elsewhere.
  func lendingForm(_ title: String, on client: DeviceClient?) -> some View {
    modifier(
      Lending(title: title, dialog: LentDialog(localOnly: true, buttons: []), client: client, coversOuter: false))
  }
}

extension LentDialog {
  /// The dialog with each button also taking the system dialog down, as its tap does.
  fileprivate func dismissing(_ isPresented: Binding<Bool>) -> LentDialog {
    var dialog = self
    dialog.buttons = buttons.map { button in
      var button = button
      let action = button.action
      button.action = {
        isPresented.wrappedValue = false
        action()
      }
      return button
    }
    return dialog
  }
}

/// Whether a dialog lent from within a view is up.
private struct CoveringLentDialog: PreferenceKey {
  static let defaultValue = false

  static func reduce(value: inout Bool, nextValue: () -> Bool) {
    value = nextValue() || value
  }
}

private struct LentButtons: View {
  let buttons: [LentButton]

  var body: some View {
    ForEach(Array(buttons.enumerated()), id: \.offset) { _, button in
      if button.isDrawn {
        Button(role: button.role) {
          button.action()
        } label: {
          Text(verbatim: button.label)
        }
      }
    }
  }
}

private struct Lending: ViewModifier {
  let title: String
  let dialog: LentDialog?
  let client: DeviceClient?
  var watched = false
  /// Whether this dialog is one the dialogs around it wait for; a form is not.
  var coversOuter = true
  @Environment(\.activeDeviceClient) private var active
  @Environment(\.appLock) private var lock
  @State private var lent = Lent()
  @State private var covered = false
  @State private var window = PresentedOverWindow()
  /// The watched dialog seen on screen (`watchedKey`).
  @State private var seen: String?

  /// What the view last said, and where it was published.
  @MainActor
  private final class Lent {
    let key = UUID()
    var dialog: LentDialog?
    var content: ClientDialogContent?
    var target: DeviceClient?
    var bridge: ClientDialogs?
    /// A view off the screen publishes nothing, whatever changes in it.
    var visible = false

    func report() {
      guard visible else { return }
      let next = content == nil ? nil : target.map { ClientDialogs.of($0) }
      if bridge !== next { bridge?.hide(key) }
      bridge = next
      guard let next, let content else { return }
      next.show(key, content, client: Self.app) { [weak self] index in
        guard let buttons = self?.dialog?.buttons, buttons.indices.contains(index) else { return }
        buttons[index].action()
      }
    }

    func leave() {
      visible = false
      bridge?.hide(key)
      bridge = nil
    }

    private static var app: String {
      #if canImport(UIKit)
        UIDevice.current.userInterfaceIdiom == .pad ? "iPad app" : "iPhone app"
      #else
        "iPhone app"
      #endif
    }
  }

  private struct Report: Equatable {
    var target: ObjectIdentifier?
    var content: ClientDialogContent?
    var answers: Int
  }

  /// What tells one watched dialog from the next of the same title; nil while there is none to look for.
  private var watchedKey: String? {
    guard watched, let dialog else { return nil }
    return title + "\n" + dialog.subject
  }

  func body(content view: Content) -> some View {
    let target = client ?? active
    let up = lock?.isLocked != true && (!watched || seen == watchedKey)
    let content = (up ? dialog : nil).map { dialog in
      let unanswerable = covered || dialog.redactedMessage != nil
      return ClientDialogContent(
        title: title, message: client == nil ? nil : dialog.redactedMessage ?? dialog.message,
        localOnly: client == nil || dialog.localOnly, subject: dialog.subject,
        buttons: dialog.buttons.map {
          .init(label: $0.label, effect: unanswerable ? nil : $0.effect, isEnabled: $0.isEnabled)
        })
    }
    lent.dialog = dialog
    lent.content = content
    lent.target = target
    let answers = content == nil ? 0 : target.map { ClientDialogs.of($0).answers } ?? 0
    return
      view
      .onPreferenceChange(CoveringLentDialog.self) { [covered = $covered] in covered.wrappedValue = $0 }
      .transformPreference(CoveringLentDialog.self) { $0 = $0 || (coversOuter && content != nil) }
      .background {
        if watched { PresentedOverWindow.Reader(window: window).accessibilityHidden(true) }
      }
      .task(id: watchedKey) {
        seen = nil
        guard let key = watchedKey else { return }
        while !Task.isCancelled {
          do { try await Task.sleep(for: ScreenQuestions.looking) } catch { return }
          if window.showsAlertWithNoSheet(titled: title) {
            seen = key
            return
          }
        }
      }
      .onChange(
        of: Report(target: target.map(ObjectIdentifier.init), content: content, answers: answers), initial: true
      ) { lent.report() }
      .onAppear {
        lent.visible = true
        lent.report()
      }
      .onDisappear { lent.leave() }
  }
}
