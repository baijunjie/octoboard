import Foundation
import OctoboardTransport
import SwiftUI
import Testing
import UIKit

@testable import OctoboardClient
@testable import OctoboardFeatures

/// Whether the app knows that there is no device, which decides how its first window opens.
@MainActor
@Suite struct NoDevicesTests {
  @Test func aFreshInstallHasNoDevicesUntilOneIsSaved() throws {
    let saved = SavedList()
    defer { saved.discard() }
    let model = saved.model()
    #expect(model.hasNoDevices)
    model.saved.save(SavedList.device)
    #expect(!model.hasNoDevices)
    #expect(!saved.model().hasNoDevices, "A disconnected device is still one to list")
    model.saved.remove(SavedList.device)
    #expect(model.hasNoDevices)
  }

  @Test func aListThatCannotBeReadMayHoldDevices() throws {
    let saved = SavedList()
    defer { saved.discard() }
    try saved.repository.save([SavedList.device])
    try Data("{".utf8).write(to: saved.repository.file)
    let model = saved.model()
    #expect(model.saved.devices.isEmpty)
    #expect(!model.hasNoDevices)
    try saved.repository.save([])
    #expect(model.saved.loadIfNeeded())
    #expect(model.hasNoDevices)
  }

  @Test func aConnectedDeviceThatIsNotSavedCounts() {
    let saved = SavedList()
    defer { saved.discard() }
    let model = saved.model()
    let client = model.devices.add(id: "demo", name: "Mac", link: ScriptedLink(deviceID: "demo") { _ in })
    #expect(!model.hasNoDevices)
    model.devices.remove(id: client.id)
    #expect(model.hasNoDevices)
  }
}

/// How the app's window opens without a device, and that the split's own later layouts never undo it. The checks sample
/// the split, so they catch a layout that lasts, not one of a single frame.
@MainActor
@Suite(.serialized, .enabled { await MainActor.run { UIDevice.current.userInterfaceIdiom == .pad } })
struct FirstRunSidebarTests {
  @Test func withoutADeviceTheSidebarIsHiddenAndTheEmptyStateCentered() async throws {
    let saved = SavedList()
    defer { saved.discard() }
    let app = try Shown(saved.model())
    defer { app.close() }
    try await app.holds("The sidebar must not show") { $0.displayMode == .secondaryOnly }
    try app.expectCenteredEmptyState()
  }

  @Test func withASavedDeviceTheSidebarIsShown() async throws {
    let saved = SavedList()
    defer { saved.discard() }
    try saved.repository.save([SavedList.device])
    let app = try Shown(saved.model())
    defer { app.close() }
    try await app.holds("The sidebar must not hide") { $0.displayMode != .secondaryOnly }
  }

  @Test func theFirstDeviceBringsTheSidebarIn() async throws {
    let saved = SavedList()
    defer { saved.discard() }
    let model = saved.model()
    let app = try Shown(model)
    defer { app.close() }
    try await app.settles("The sidebar should start hidden") { $0.displayMode == .secondaryOnly }
    model.saved.save(SavedList.device)
    try await app.settles("The sidebar should list the device") { $0.displayMode != .secondaryOnly }
  }

  @Test func aListReadLaterHidesTheSidebarOnceItIsKnownToBeEmpty() async throws {
    let saved = SavedList()
    defer { saved.discard() }
    try saved.repository.save([])
    try Data("{".utf8).write(to: saved.repository.file)
    let model = saved.model()
    // The alert of the failure is not what is tested, and would cover the window.
    model.saved.problem = nil
    let app = try Shown(model)
    defer { app.close() }
    try await app.holds("A list that could not be read may hold devices") { $0.displayMode != .secondaryOnly }
    try saved.repository.save([])
    try #require(model.saved.loadIfNeeded())
    try await app.settles("There is no device to list") { $0.displayMode == .secondaryOnly }
    try app.expectCenteredEmptyState()
  }

  @Test func aNarrowerWindowAndBackIsNotAChoice() async throws {
    let saved = SavedList()
    defer { saved.discard() }
    let model = saved.model()
    let app = try Shown(model)
    defer { app.close() }
    let width = app.window.frame.width
    try await app.settles("The sidebar should start hidden") { $0.displayMode == .secondaryOnly }
    app.window.frame.size.width = 679
    try await app.losesItsColumns()
    app.window.frame.size.width = width
    try await app.settles("The sidebar should still be hidden") { $0.displayMode == .secondaryOnly }
    try app.expectCenteredEmptyState()
    model.saved.save(SavedList.device)
    try await app.settles("The sidebar should list the device") { $0.displayMode != .secondaryOnly }
  }

  @Test func settingsListsItsSectionsWithoutADevice() async throws {
    let saved = SavedList()
    defer { saved.discard() }
    let model = saved.model()
    let app = try Shown(model)
    defer { app.close() }
    try await app.settles("Devices should start hidden") { $0.displayMode == .secondaryOnly }
    let devices = try #require(app.split)
    model.homeTab = .settings
    try await app.settles("Settings should show its sections") {
      $0 !== devices && $0.displayMode != .secondaryOnly
    }
    model.homeTab = .devices
    try await app.settles("Opening Settings is not a choice") {
      $0 === devices && $0.displayMode == .secondaryOnly
    }
  }

  @MainActor private final class EmptyState {
    var frame: CGRect?
  }

  /// The app's tabs in a window of their own.
  @MainActor private final class Shown {
    let window: UIWindow
    let empty = EmptyState()

    init(_ model: AppModel) throws {
      let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
      window = UIWindow(windowScene: scene)
      let empty = self.empty
      // Inactive, so the root leaves the simulator's notifications alone.
      window.rootViewController = UIHostingController(
        rootView: DevicesRoot(model: model) { _ in
          Color.clear.onGeometryChange(for: CGRect.self) {
            $0.frame(in: .global)
          } action: {
            empty.frame = $0
          }
        }
        .environment(\.scenePhase, .inactive))
      window.isHidden = false
      window.layoutIfNeeded()
      CATransaction.flush()
    }

    func close() { window.isHidden = true }

    /// The split on screen: those of the other tabs are out of the window.
    var split: UISplitViewController? {
      func splits(in controller: UIViewController) -> [UISplitViewController] {
        ([controller as? UISplitViewController].compactMap { $0 }) + controller.children.flatMap { splits(in: $0) }
      }
      return window.rootViewController.flatMap { splits(in: $0).last { $0.viewIfLoaded?.window != nil } }
    }

    /// Checks `condition` over a window, from when the split is there: UIKit announces nothing that would tell the
    /// split's last layout from the others.
    func holds(_ message: Comment, _ condition: (UISplitViewController) -> Bool) async throws {
      try await waits { split != nil }
      for _ in 0..<60 {
        let split = try #require(split, "The window should keep its columns")
        try #require(condition(split), message)
        try await Task.sleep(for: .milliseconds(10))
      }
    }

    /// Waits for `condition`, then checks that a layout reported late does not undo it.
    func settles(_ message: Comment, _ condition: (UISplitViewController) -> Bool) async throws {
      try await waits { split.map(condition) == true }
      try await holds(message, condition)
    }

    func losesItsColumns() async throws {
      try await waits { split == nil }
      try #require(split == nil, "The window should be too narrow for columns")
    }

    func expectCenteredEmptyState() throws {
      let frame = try #require(empty.frame)
      #expect(abs(frame.midX - window.bounds.midX) <= 1, "\(frame) in \(window.bounds)")
    }

    /// Lets the app run until `condition` holds, for a few seconds at most. The caller checks what came of it.
    private func waits(_ condition: () -> Bool) async throws {
      for _ in 0..<200 where !condition() { try await Task.sleep(for: .milliseconds(20)) }
    }
  }
}

/// A list of saved devices in a file of its own, apart from the simulator's.
@MainActor
private struct SavedList {
  static let device = Device(name: "Studio", user: "me", host: "studio.invalid")

  let repository = DeviceRepository(
    file: FileManager.default.temporaryDirectory
      .appendingPathComponent("first-run-\(UUID().uuidString)").appendingPathComponent("devices.json"),
    keys: HeldKeys())

  func model() -> AppModel { AppModel(storage: MemoryStorage(), repository: repository) }

  func discard() { try? FileManager.default.removeItem(at: repository.file.deletingLastPathComponent()) }
}
