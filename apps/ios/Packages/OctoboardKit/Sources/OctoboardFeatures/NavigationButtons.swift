import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

extension Color {
  /// What the system draws a button of an uncustomized navigation bar in: the label color on Liquid Glass, blue before
  /// it. A nil tint would still take the app's accent from the views around.
  static var systemBarButton: Color {
    if #available(iOS 26, macOS 26, *) { .primary } else { .blue }
  }
}

/// Closes a page, a sheet, a viewer, a bar or a notice, in a toolbar or outside one. The app's own language names it,
/// which the system's close role would not. Keep it out of `.confirmationAction`, whose prominent glass would fill with
/// its color.
struct CloseButton: View {
  /// The accessible name where it is not Close: Cancel, for a sheet or page that drops what it was asked for.
  var title: String?
  /// Outside a toolbar, which gives its buttons their own reach, the button is 44 pt itself and takes the room of its
  /// glyph alone.
  var inContent = false
  let action: () -> Void
  @Environment(\.localizer) private var l
  @ScaledMetric(relativeTo: .subheadline) private var glyph: CGFloat = 16

  static func name(_ title: String?, _ l: Localizer) -> String { title ?? l.shared("common.close") }

  var body: some View {
    let name = Self.name(title, l)
    Group {
      if inContent {
        let side = max(touchTargetSide, glyph)
        // The label is really this large, unlike `touchTarget()`'s, whose reach past its layout took no taps here.
        Button(action: action) {
          Label(name, systemImage: "xmark").frame(width: side, height: side).contentShape(Rectangle())
        }
        .padding((glyph - side) / 2)
      } else {
        Button(name, systemImage: "xmark", action: action)
      }
    }
    .labelStyle(.iconOnly)
    .tint(.systemBarButton)
  }
}

/// Stands in for the system's Back where leaving a page is the app's to decide. The symbol mirrors by itself in
/// right-to-left layouts.
struct BackButton: View {
  var title: String?
  let action: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    Button(title ?? l.shared("titleBar.back"), systemImage: "chevron.backward", action: action)
      .labelStyle(.iconOnly)
      .tint(.systemBarButton)
  }
}

/// The glyph of `CloseButton` centered in a square that scales with body text, for a control that lays out its own hit
/// area. The control supplies the accessible name.
struct CloseIcon: View {
  @ScaledMetric var size: CGFloat = 16

  var body: some View {
    Image(systemName: "xmark")
      .font(.system(size: size * 0.625, weight: .semibold))
      .foregroundStyle(Color.systemBarButton)
      .frame(width: size, height: size)
      .accessibilityHidden(true)
  }
}

#if os(iOS)
  /// Before iOS 26 the system's Back takes the tint of the stack around it, the app's accent. The item of the page it
  /// goes back to colors it alone, and the system keeps drawing the button with its history menu and pop gesture.
  struct SystemBackTint: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> Controller { Controller() }

    func updateUIViewController(_ controller: Controller, context: Context) {
      if controller.viewIfLoaded?.window != nil { controller.apply() }
    }

    static func apply(to item: UINavigationItem) {
      // The button's own title takes the place of the page's, so it repeats it.
      let title = item.backButtonTitle ?? item.title
      if let button = item.backBarButtonItem, button.tintColor == .systemBlue, button.title == title { return }
      let button = UIBarButtonItem(title: title, style: .plain, target: nil, action: nil)
      button.tintColor = .systemBlue
      item.backBarButtonItem = button
    }

    final class Controller: UIViewController {
      override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        apply()
      }

      /// A deep link can install several pages at once, and a swipe shows the Back of one that has not appeared yet.
      func apply() {
        for page in navigationController?.viewControllers ?? [] { SystemBackTint.apply(to: page.navigationItem) }
      }
    }
  }
#endif
