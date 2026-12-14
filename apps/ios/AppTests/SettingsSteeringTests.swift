import Testing
import UIKit

@testable import OctoboardFeatures

/// How a failure inside Settings steers it to Agent accounts: in one move from a page of Settings' own stack, as the
/// desktop goes straight to the section, and only once a sheet has gone from over one.
@MainActor
@Suite struct SettingsSteeringTests {
  @Test func aPageOfSettingsOwnStackIsReplacedAtOnce() {
    #expect(SteerMove.of(closesSheet: true, presented: true, onSettingsStack: true) == .atOnce)
  }

  @Test func aSheetIsClosedBeforeTheSteer() {
    #expect(SteerMove.of(closesSheet: true, presented: true, onSettingsStack: false) == .onceSheetGone)
  }

  @Test func withNothingToCloseTheSteerIsAtOnce() {
    #expect(SteerMove.of(closesSheet: false, presented: true, onSettingsStack: false) == .atOnce)
    #expect(SteerMove.of(closesSheet: true, presented: false, onSettingsStack: false) == .atOnce)
  }

  /// A view on a page pushed onto Settings' stack is on that stack; one in a controller of its own (a sheet's) is not.
  @Test func theStackReferenceTellsAPushedPageFromASheet() {
    let root = UIViewController()
    let navigation = UINavigationController(rootViewController: root)
    let settings = reference(in: root)

    let page = UIViewController()
    navigation.pushViewController(page, animated: false)
    #expect(reference(in: page).isSame(as: settings))

    let sheet = UIViewController()
    #expect(!reference(in: sheet).isSame(as: settings))

    let sheetStack = UINavigationController(rootViewController: UIViewController())
    #expect(!reference(in: sheetStack.viewControllers[0]).isSame(as: settings))
  }

  private func reference(in controller: UIViewController) -> NavigationStackReference {
    let view = UIView()
    controller.view.addSubview(view)
    let reference = NavigationStackReference()
    reference.view = view
    return reference
  }
}
