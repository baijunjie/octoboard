import OctoboardClient
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// How a failure inside Settings opens Settings at Agent accounts: by steering the Settings it is in rather than
/// opening another (the desktop's `openSettingsAt`). `closesSheet` says whether the failure's alert may stand over a
/// sheet or page of Settings; Settings' own alert stands over neither. `stack` is Settings' own navigation stack, to tell
/// a page of it, which the steer replaces at once, from a sheet, which has to close first. `begin` is called as the
/// remedy is pressed, in the same moment its failure is taken off, before the steer itself (which may wait for a sheet
/// to go): a steer that will move counts in `steers`, so a page or sheet shown before it stops presenting the failures it
/// queues, which go up to Settings as the page goes rather than flash over a page on its way out, and one that asks for
/// Add agent takes Settings' alert hold (`SettingsAlertHolds`) at once, so Settings' own queue does not say its next
/// over the page on its way out either.
struct SettingsSteering {
  var closesSheet: Bool
  var stack: NavigationStackReference
  var steers: SteerCount
  var begin: @MainActor (SettingsRequest) -> Void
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

/// The holds on Settings' own alert, which says the failures handed up to it only once none is held, rather than
/// collide with a sheet over Agent accounts. A page holds while it has a sheet open (`take`, `release`, each page its
/// own, so one releasing cannot end another's); the steer that asks for Add agent holds in a slot of its own, each steer
/// taking it over (`holdForSteer`), released by the page it opened once Add agent closes, only while it is still that
/// steer's. An object, so the alert's binding reads the holds as they stand when SwiftUI asks.
@MainActor
@Observable
final class SettingsAlertHolds {
  private var pages: Set<UUID> = []
  private var steer: UUID?

  var isEmpty: Bool { pages.isEmpty && steer == nil }

  func take(_ page: UUID) { pages.insert(page) }

  /// Ends the hold `id` took: a page's own, or the steer's while it is still that steer's.
  func release(_ id: UUID) {
    pages.remove(id)
    if steer == id { steer = nil }
  }

  func holdForSteer(_ id: UUID) { steer = id }
}

extension EnvironmentValues {
  /// Set by Settings for what is shown within it.
  @Entry var settingsSteering: SettingsSteering? = nil
  /// Set by Settings for what is shown within it.
  @Entry var settingsAlertHolds: SettingsAlertHolds? = nil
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
