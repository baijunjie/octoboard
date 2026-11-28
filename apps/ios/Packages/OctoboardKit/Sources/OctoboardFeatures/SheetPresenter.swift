import Observation
import OctoboardClient
import SwiftUI

/// A sheet to present over a device's screen: its own id and the view it shows, built when presented. Each dialog
/// makes its routes in its own file, so presenting a new dialog touches no shared list of sheets.
public struct SheetRoute: Identifiable {
  public let id: String
  let content: @MainActor () -> AnyView
  /// The sheet shown again once this one closes, where it was opened from another the app holds one sheet for (the
  /// desktop opens such a dialog over the page it came from).
  var returning: (@MainActor () -> SheetRoute)?

  public init<Content: View>(id: String, @ViewBuilder content: @escaping @MainActor () -> Content) {
    self.id = id
    self.content = { AnyView(content()) }
  }

  /// This sheet, with `back` shown once it closes.
  func returning(to back: @escaping @MainActor () -> SheetRoute) -> SheetRoute {
    var route = self
    route.returning = back
    return route
  }
}

/// The sheet shown over one device's screen. A view presents one with `presenter.present(route)` through the
/// `sheets` environment value, which `DeviceScreen` sets.
@MainActor
@Observable
public final class SheetPresenter {
  public var current: SheetRoute?

  public init() {}

  public func present(_ route: SheetRoute) {
    current = route
  }

  /// Closes the sheet, showing again the one it was opened from, if any. A view presented by its own `.sheet` still
  /// sees this presenter, so calling this from there closes the outer sheet; close such a view through its own binding.
  public func dismiss() {
    current = current?.returning?()
  }
}

extension EnvironmentValues {
  @Entry public var sheets: SheetPresenter? = nil
}

extension View {
  /// Presents `presenter`'s sheets over this view, carrying the environment the sheet would otherwise lose.
  func presentingSheets(_ presenter: SheetPresenter, localizer: Localizer) -> some View {
    modifier(PresentedSheets(presenter: presenter, localizer: localizer))
  }
}

/// A modifier of its own, so the sheet is not presented anew, which replaces its open menus, when the view under it is
/// evaluated.
private struct PresentedSheets: ViewModifier {
  let presenter: SheetPresenter
  let localizer: Localizer

  func body(content: Content) -> some View {
    content
      .environment(\.sheets, presenter)
      .toastSheet(
        item: Binding(
          get: { presenter.current },
          set: { route in
            // Swiped away: as `dismiss`.
            if route == nil { presenter.dismiss() } else { presenter.current = route }
          })
      ) { route in
        route.content()
          .environment(\.sheets, presenter)
          .environment(\.localizer, localizer)
          .environment(\.locale, localizer.locale)
          .environment(\.layoutDirection, localizer.layoutDirection)
      }
  }
}
