import OctoboardClient
import SwiftUI

#if os(iOS)
  import UIKit
#endif

extension EnvironmentValues {
  /// The questions of the device's screen around this view, which `DeviceScreen` sets; nil outside one.
  @Entry var screenQuestions: ScreenQuestions? = nil
}

extension View {
  /// Counts the system dialog of this view as open while `shown`, so a prompt that opens by itself waits for it
  /// ("Dialogs that ask for a decision" in `docs/standards/ios-ui.md`).
  func countedAsQuestion(_ shown: Bool) -> some View { modifier(CountedQuestion(shown: shown)) }
}

private struct CountedQuestion: ViewModifier {
  let shown: Bool
  @Environment(\.screenQuestions) private var questions
  @State private var id = UUID()

  func body(content: Content) -> some View {
    content
      .onChange(of: shown, initial: true) { _, shown in
        if shown { questions?.opened(id) } else { questions?.closed(id) }
      }
      // A view that comes back changes nothing in `shown`. Counting it twice is counting it once.
      .onAppear { if shown { questions?.opened(id) } }
      .onDisappear { questions?.closed(id) }
  }
}

/// What the system has up over the window a view is in, whoever put it there: the pickers, viewers, menus and alerts
/// the app keeps no common record of, and a sheet until it has gone.
@MainActor
final class PresentedOverWindow {
  #if os(iOS)
    fileprivate weak var view: UIView?

    /// Whether nothing is up. A view in no window yet has no place to ask from.
    var isClear: Bool {
      guard let root = view?.window?.rootViewController else { return false }
      return Self.presented(from: root).isEmpty
    }

    func showsAlert(titled title: String) -> Bool {
      guard let root = view?.window?.rootViewController else { return false }
      return Self.presented(from: root).contains { ($0 as? UIAlertController)?.title == title }
    }

    /// Whether an alert of this title is up and no sheet is, which would be the sheet's own alert or cover this one.
    func showsAlertWithNoSheet(titled title: String) -> Bool {
      guard let root = view?.window?.rootViewController else { return false }
      let presented = Self.presented(from: root)
      return presented.allSatisfy { $0 is UIAlertController } && presented.contains { $0.title == title }
    }

    /// Every controller presented by `controller`, one of its children or one of those presented.
    private static func presented(from controller: UIViewController) -> [UIViewController] {
      var found: [UIViewController] = []
      if let next = controller.presentedViewController, next.presentingViewController === controller {
        found = [next] + presented(from: next)
      }
      return found + controller.children.flatMap { presented(from: $0) }
    }

    struct Reader: UIViewRepresentable {
      let window: PresentedOverWindow

      func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        window.view = view
        return view
      }

      func updateUIView(_ view: UIView, context: Context) { window.view = view }
    }
  #else
    var isClear: Bool { true }
    func showsAlert(titled title: String) -> Bool { true }
    func showsAlertWithNoSheet(titled title: String) -> Bool { true }

    struct Reader: View {
      let window: PresentedOverWindow
      var body: some View { Color.clear }
    }
  #endif
}
