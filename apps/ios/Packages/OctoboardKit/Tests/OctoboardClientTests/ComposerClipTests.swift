import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

@MainActor
@Suite struct ComposerClipTests {
  private let everything = ComposerCapabilities(
    takesImages: true, takesCommands: false,
    attachmentLimits: .init(maxBytes: 100 * 1024 * 1024, maxPartBytes: 1024 * 1024))
  private let noImages = ComposerCapabilities(
    takesImages: false, takesCommands: false,
    attachmentLimits: .init(maxBytes: 100 * 1024 * 1024, maxPartBytes: 1024 * 1024))
  private let mention = ComposerDraft.marker(.mention(.init(kind: .file, label: "a.rs", content: "src/a.rs")))

  private func attachment(
    _ name: String, route: AttachmentRoute = .file, path: String? = nil
  ) -> ComposerAttachment {
    ComposerAttachment(
      id: UUID(), name: name, route: route, state: path.map { .ready(path: $0) } ?? .waiting(total: 1))
  }

  @Test func aCopyCarriesItsMentionsAndTheFilesThatHaveArrivedLeavingOutThoseOnTheirWay() {
    let image = attachment("p.png", route: .messageImage, path: "/run/p.png")
    let late = attachment("late.txt")
    let chips = ComposerDraft.marker(.attachment(image.id)) + ComposerDraft.marker(.attachment(late.id))
    let draft = "See " + mention + chips + " now"
    let clip = ComposerClip.of(draft, attachments: [image, late], device: "d1", host: "h1")
    #expect(clip.device == "d1")
    #expect(clip.draft == "See " + mention + ComposerDraft.marker(.attachment(image.id)) + " now")
    #expect(clip.files == [.init(id: image.id, name: "p.png", image: true, path: "/run/p.png")])
  }

  @Test func aPasteOnTheSameDeviceHoldsTheFilesUnderIdsOfTheirOwnAndArrived() throws {
    let image = attachment("p.png", route: .messageImage, path: "/run/p.png")
    let file = attachment("n.txt", path: "/run/n.txt")
    let draft = ComposerDraft.marker(.attachment(image.id)) + mention + ComposerDraft.marker(.attachment(file.id))
    let clip = ComposerClip.of(draft, attachments: [image, file], device: "d1", host: "h1")
    let composer = SessionComposer(session: "s2")
    let pasted = try #require(composer.adopt(clip, device: "d1", host: "h1", capabilities: everything))
    #expect(composer.attachments.map(\.name) == ["p.png", "n.txt"])
    #expect(composer.attachments.map(\.route) == [.messageImage, .file])
    #expect(composer.attachments.map(\.path) == ["/run/p.png", "/run/n.txt"])
    #expect(!composer.attachments.contains { $0.id == image.id || $0.id == file.id })
    #expect(ComposerDraft.placedAttachments(in: pasted) == composer.attachments.map(\.id))
    #expect(ComposerDraft.tokens(in: pasted).contains(.mention(.init(kind: .file, label: "a.rs", content: "src/a.rs"))))
  }

  @Test func anImageIsPastedAsAFileWhereTheAgentTakesNoImagesOrTenAreHeld() throws {
    let image = attachment("p.png", route: .messageImage, path: "/run/p.png")
    let clip = ComposerClip.of(
      ComposerDraft.marker(.attachment(image.id)), attachments: [image], device: "d1", host: "h1")
    let filesOnly = SessionComposer(session: "s2")
    _ = try #require(filesOnly.adopt(clip, device: "d1", host: "h1", capabilities: noImages))
    #expect(filesOnly.attachments.map(\.route) == [.file])

    let full = SessionComposer(session: "s3")
    for index in 0..<AttachmentRoute.maxImagesPerMessage {
      let held = attachment("\(index).png", route: .messageImage, path: "/run/\(index).png")
      full.attachments.append(held)
      full.draft += ComposerDraft.marker(.attachment(held.id))
    }
    _ = try #require(full.adopt(clip, device: "d1", host: "h1", capabilities: everything))
    #expect(full.attachments.last?.route == .file)
  }

  @Test func aClipFromAnotherDeviceIsLeftToThePlainText() {
    let file = attachment("n.txt", path: "/run/n.txt")
    let clip = ComposerClip.of(
      ComposerDraft.marker(.attachment(file.id)), attachments: [file], device: "d1", host: "h1")
    let composer = SessionComposer(session: "s2")
    #expect(composer.adopt(clip, device: "d2", host: "h1", capabilities: everything) == nil)
    #expect(composer.attachments.isEmpty)
  }

  @Test func aClipFromASessionOnAnotherHostOfTheDeviceIsLeftToThePlainText() {
    let file = attachment("n.txt", path: "/run/n.txt")
    let clip = ComposerClip.of(
      ComposerDraft.marker(.attachment(file.id)), attachments: [file], device: "d1", host: "h1")
    let composer = SessionComposer(session: "s2")
    #expect(composer.adopt(clip, device: "d1", host: "h2", capabilities: everything) == nil)
    #expect(composer.attachments.isEmpty)
  }

  @Test func aFileTheSessionCannotTakeIsLeftOutOfThePaste() throws {
    let image = attachment("p.png", route: .messageImage, path: "/run/p.png")
    let file = attachment("n.txt", path: "/run/n.txt")
    let draft = "a" + ComposerDraft.marker(.attachment(image.id)) + ComposerDraft.marker(.attachment(file.id))
    let clip = ComposerClip.of(draft, attachments: [image, file], device: "d1", host: "h1")
    let imagesOnly = ComposerCapabilities(takesImages: true, takesCommands: false, attachmentLimits: nil)
    let composer = SessionComposer(session: "s2")
    let pasted = try #require(composer.adopt(clip, device: "d1", host: "h1", capabilities: imagesOnly))
    #expect(composer.attachments.map(\.name) == ["p.png"])
    #expect(pasted == "a" + ComposerDraft.marker(.attachment(composer.attachments[0].id)))
  }

  @Test func aClipRoundTripsThroughTheClipboardsData() throws {
    let file = attachment("n.txt", path: "/run/n.txt")
    let clip = ComposerClip.of(
      "a " + ComposerDraft.marker(.attachment(file.id)), attachments: [file], device: "d1", host: "h1")
    let data = try JSONEncoder().encode(clip)
    #expect(try JSONDecoder().decode(ComposerClip.self, from: data) == clip)
  }
}
