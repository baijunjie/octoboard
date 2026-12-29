import OctoboardClient
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// The card shared by the composer and the written answers, its tools in a row below the field.
@MainActor
@Suite(.serialized, .timeLimit(.minutes(1))) struct ComposerCardTests {
  @Observable
  fileprivate final class Room {
    var tight: Bool
    /// The card's height as last laid out, which is lower where room is tight.
    var height: CGFloat = 0

    init(tight: Bool) { self.tight = tight }
  }

  private struct Card: View {
    let room: Room
    let capabilities: ComposerCapabilities

    var body: some View {
      ComposerCard(
        lineHeight: 20, tight: room.tight, scrollTools: !room.tight,
        attach: ComposerAttachControl(
          capabilities: capabilities, attachImage: { _, _ in }, attachFile: { _ in }, unreadableImage: {}),
        focused: false, dismissEditor: {}, pastedImage: { _ in }
      ) {
        Color.clear.frame(height: 20)
      } trailing: {
        Spacer(minLength: 0)
      }
      .environment(\.terminalShortcutToggle, .constant(false))
      .onGeometryChange(for: CGFloat.self) {
        $0.size.height
      } action: {
        room.height = $0
      }
    }
  }

  /// UIKit throws, ending the app, when the view a menu opens from has left the window: the attach menu's view stays the
  /// same one as the card's room changes, which the keyboard of a phone on its side does at any time.
  @Test(arguments: [true, false])
  func theAttachMenuKeepsItsViewAsTheRoomChanges(tight: Bool) async throws {
    let room = Room(tight: tight)
    let window = try showCard(
      room: room, capabilities: .init(takesImages: true, takesCommands: false, attachmentLimits: nil))
    defer { window.isHidden = true }
    window.layoutIfNeeded()
    try await eventually { room.height > 0 && menuView(in: window) != nil }
    let menu = try #require(menuView(in: window))
    let before = room.height

    room.tight.toggle()
    try await eventually { room.height != before }
    _ = await drawn(window)
    #expect(menu.window === window, "The menu's view left the window")
    #expect(menuView(in: window) === menu, "The menu was built again")
  }

  @Test
  func thereIsNoAttachMenuForATextOnlySessionWithShortcuts() async throws {
    let room = Room(tight: false)
    let window = try showCard(room: room, capabilities: .none)
    defer { window.isHidden = true }
    window.layoutIfNeeded()
    try await eventually { room.height > 0 }
    _ = await drawn(window)
    #expect(menuView(in: window) == nil)
  }

  private func showCard(room: Room, capabilities: ComposerCapabilities) throws -> UIWindow {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.rootViewController = UIHostingController(rootView: Card(room: room, capabilities: capabilities))
    window.isHidden = false
    return window
  }

  /// The view the attach menu opens from, the only one of the card with a menu.
  private func menuView(in root: UIView) -> UIView? {
    if root.interactions.contains(where: { $0 is UIContextMenuInteraction }) { return root }
    return root.subviews.lazy.compactMap { menuView(in: $0) }.first
  }

  /// Lets the app run until `condition` holds; one that never does is ended by the suite's time limit.
  private func eventually(_ condition: () -> Bool) async throws {
    while !condition() {
      try Task.checkCancellation()
      await Task.yield()
    }
  }
}
