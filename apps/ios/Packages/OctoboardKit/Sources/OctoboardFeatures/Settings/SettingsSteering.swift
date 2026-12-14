import OctoboardClient
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// How a failure inside Settings opens Settings at Agent accounts: by steering the Settings it is in rather than
/// opening another (the desktop's `openSettingsAt`). `closesSheet` says whether the failure's alert may stand over a
/// sheet or page of Settings; Settings' own alert stands over neither. `stack` is Settings' own navigation stack, to tell
/// a page of it, which the steer replaces at once, from a sheet, which has to close first. `steers` counts the steers
/// begun (as the remedy is pressed): a page or sheet shown before the last stops presenting the failures it queues,
/// which go up to Settings as the page goes rather than flash over a page on its way out.
struct SettingsSteering {
  var closesSheet: Bool
  var stack: NavigationStackReference
  var steers: SteerCount
  var steer: @MainActor (SettingsRequest) -> Void
}

/// The steers begun within one Settings (`SettingsSteering`): an object, so an alert's binding reads the count as it
/// stands when SwiftUI asks for the next failure, in the same moment the remedy took the first off.
@MainActor
@Observable
final class SteerCount {
  private(set) var value = 0

  func begin() { value += 1 }
}

/// The holds on Settings' own alert, which says the failures handed up to it: each holder (a sheet open over Agent
/// accounts, a steer opening Add agent there) takes and releases its own, so one releasing cannot end another's, and
/// Settings says them only once none is held, rather than collide with the sheet.
struct SettingsAlertHold {
  var take: @MainActor (UUID) -> Void
  var release: @MainActor (UUID) -> Void
}

extension EnvironmentValues {
  /// Set by Settings for what is shown within it.
  @Entry var settingsSteering: SettingsSteering? = nil
  /// Set by Settings for what is shown within it.
  @Entry var settingsAlertHold: SettingsAlertHold? = nil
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
