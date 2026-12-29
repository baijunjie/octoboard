import OctoboardClient
import OctoboardProtocol
import SwiftUI
import Testing
import UIKit
import UniformTypeIdentifiers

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
          capabilities: capabilities, attachImage: { _, _ in }, attachFile: { _ in }, attachLibraryItem: { _ in },
          unreadableImage: {}),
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

  @Test(arguments: [UTType.quickTimeMovie, .mpeg4Movie])
  func movieFormatsUseTheVideoRoute(type: UTType) {
    #expect(LibraryVideo.isVideo([type]))
  }

  @Test
  func photosAndLivePhotosKeepTheImageRoute() {
    #expect(!LibraryVideo.isVideo([.jpeg]))
    #expect(!LibraryVideo.isVideo([.heic, .quickTimeMovie]))
    #expect(!LibraryVideo.isVideo([.livePhoto, .quickTimeMovie]))
  }

  @Test(arguments: ["clip.mov", "clip.mp4"])
  func videoBytesStayReadableAfterPhotosRemovesItsFile(name: String) throws {
    let directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: directory) }
    let url = directory.appending(path: name)
    let bytes = Data([1, 3, 5, 7, 9])
    try bytes.write(to: url)
    let video = try LibraryVideo(url: url)

    try FileManager.default.removeItem(at: url)

    #expect(video.name == name)
    #expect(video.size == bytes.count)
    #expect(try video.read(offset: 0, count: 2) == Data([1, 3]))
    #expect(try video.read(offset: 2, count: 4) == Data([5, 7, 9]))
  }

  @Test(arguments: [false, true])
  func aMixedSelectionKeepsItsOrderAndWaitsForEveryItem(queueOffered: Bool) async throws {
    let composer = SessionComposer(session: "s1")
    composer.draft = "See "
    let capabilities = libraryCapabilities(queueOffered: queueOffered)
    let photoExport = LibraryExportGate()
    defer { photoExport.release() }
    let daemon = LibraryUploadDaemon()
    composer.attachLibraryItem(
      name: "photo", isVideo: false,
      load: {
        await photoExport.wait()
        return .image(name: "photo.png", data: Self.libraryPhotoData, format: .png)
      }, capabilities: capabilities, request: daemon.handle, failed: { Issue.record($0) })
    composer.attachLibraryItem(
      name: "video", isVideo: true, load: { .file(name: "clip.mov", source: TestVideoSource()) },
      capabilities: capabilities, request: daemon.handle, failed: { Issue.record($0) })

    let selected = composer.placedAttachments
    #expect(selected.map(\.name) == ["photo", "video"])
    #expect(!composer.canSend)

    try await eventually { composer.placedAttachments.last?.path == "/host/attachments/clip.mov" }
    #expect(composer.placedAttachments.first?.path == nil)
    #expect(!composer.canSend)
    var earlySends: [ControlInput.RequestBody] = []
    await composer.send(capabilities: capabilities) { body throws(RequestError) in
      earlySends.append(body)
      return .ack(.init(id: "r"))
    }
    #expect(earlySends.isEmpty)

    photoExport.release()
    try await eventually { composer.canSend }
    #expect(composer.placedAttachments.map(\.id) == selected.map(\.id))
    #expect(composer.placedAttachments.map(\.name) == ["photo.png", "clip.mov"])
    #expect(composer.placedAttachments.map(\.route) == [.messageImage, .file])
    #expect(composer.placedAttachments.map(\.path) == ["/host/pasted/photo.png", "/host/attachments/clip.mov"])
  }

  @Test
  func theFirstSelectedPhotoKeepsTheLastImageSlot() async throws {
    let composer = SessionComposer(session: "s1")
    let capabilities = libraryCapabilities()
    let daemon = LibraryUploadDaemon()
    let imageLimit = AttachmentRoute.maxImagesPerMessage
    for index in 1..<imageLimit {
      composer.attach(
        DataAttachmentSource(Self.libraryPhotoData), name: "existing-\(index).png", imageFormat: .png,
        capabilities: capabilities, request: daemon.handle, failed: { Issue.record($0) })
    }
    try await eventually { composer.canSend }
    #expect(composer.imagesHeld == imageLimit - 1)

    let slowExport = LibraryExportGate()
    defer { slowExport.release() }
    var exportOrder: [String] = []
    composer.attachLibraryItem(
      name: "photo", isVideo: false,
      load: {
        await slowExport.wait()
        exportOrder.append("first")
        return .image(name: "first.png", data: Self.libraryPhotoData, format: .png)
      }, capabilities: capabilities, request: daemon.handle, failed: { Issue.record($0) })
    composer.attachLibraryItem(
      name: "photo", isVideo: false,
      load: {
        exportOrder.append("second")
        return .image(name: "second.png", data: Self.libraryPhotoData, format: .png)
      }, capabilities: capabilities, request: daemon.handle, failed: { Issue.record($0) })

    try await eventually { slowExport.waiting }
    slowExport.release()
    try await eventually { composer.canSend }

    #expect(exportOrder == ["first", "second"])
    let selected = composer.placedAttachments.suffix(2)
    #expect(selected.map(\.name) == ["first.png", "second.png"])
    #expect(selected.map(\.route) == [.messageImage, .file])
    #expect(composer.imagesHeld == imageLimit)
  }

  @Test
  func aFailedLibraryExportRemovesItsChipAndRestoresSending() async throws {
    let composer = SessionComposer(session: "s1")
    let original = "See this"
    composer.draft = original
    var failures: [DaemonError] = []
    let daemon = LibraryUploadDaemon()
    composer.attachLibraryItem(
      name: "video", isVideo: true, load: { nil }, capabilities: libraryCapabilities(), request: daemon.handle,
      failed: { failures.append($0) })
    #expect(!composer.canSend)

    try await eventually { !failures.isEmpty }
    #expect(failures.map(\.code) == ["dropped_file_unreadable"])
    #expect(composer.placedAttachments.isEmpty)
    #expect(composer.draft == original)
    #expect(composer.canSend)
    #expect(daemon.requests.isEmpty)
  }

  @Test
  func removingALibraryChipDiscardsEvenAnExportThatCompletes() async throws {
    let composer = SessionComposer(session: "s1")
    let original = "See this"
    composer.draft = original
    let export = LibraryExportGate()
    defer { export.release() }
    let daemon = LibraryUploadDaemon()
    var returned = false
    weak var exportedFile: TestVideoSource?
    composer.attachLibraryItem(
      name: "video", isVideo: true,
      load: {
        await export.wait()
        let file = TestVideoSource()
        exportedFile = file
        returned = true
        return .file(name: "clip.mov", source: file)
      }, capabilities: libraryCapabilities(), request: daemon.handle, failed: { Issue.record($0) })

    try await eventually { export.waiting }
    composer.remove(try #require(composer.placedAttachments.first?.id))
    #expect(composer.canSend)
    export.release()

    // The source's lifetime also covers any upload task that might take it after the export.
    try await eventually { returned && exportedFile == nil }
    #expect(composer.placedAttachments.isEmpty)
    #expect(composer.draft == original)
    #expect(daemon.requests.isEmpty)
  }

  private static let libraryPhotoData = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

  private func libraryCapabilities(queueOffered: Bool = false) -> ComposerCapabilities {
    ComposerCapabilities(
      takesImages: true, takesCommands: false, attachmentLimits: .init(maxBytes: 1024, maxPartBytes: 128),
      queueOffered: queueOffered)
  }

  @MainActor
  private final class LibraryExportGate {
    private var released = false
    private var continuation: CheckedContinuation<Void, Never>?
    var waiting: Bool { continuation != nil }

    func wait() async {
      guard !released else { return }
      await withCheckedContinuation { continuation = $0 }
    }

    func release() {
      released = true
      continuation?.resume()
      continuation = nil
    }
  }

  @MainActor
  private final class LibraryUploadDaemon {
    private(set) var requests: [ControlInput.RequestBody] = []

    func handle(_ body: ControlInput.RequestBody) async throws(RequestError) -> ControlOutput.Event {
      requests.append(body)
      switch body {
      case .createAttachmentUpload:
        return .attachmentUploadCreated(.init(id: "r", upload: "video"))
      case .saveAttachment:
        return .attachmentSaved(.init(id: "r", path: "/host/attachments/clip.mov"))
      case .createPastedImageUpload:
        return .pastedImageUploadCreated(.init(id: "r", upload: "photo"))
      case .savePastedImage:
        return .pastedImageSaved(.init(id: "r", path: "/host/pasted/photo.png"))
      default:
        return .ack(.init(id: "r"))
      }
    }
  }

  private final class TestVideoSource: AttachmentSource, Sendable {
    private let data = Data([1, 3, 5])

    var size: Int { data.count }

    func read(offset: Int, count: Int) throws -> Data {
      try DataAttachmentSource(data).read(offset: offset, count: count)
    }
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
