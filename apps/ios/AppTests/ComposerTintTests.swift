import Foundation
import OctoboardProtocol
import SwiftUI
import Testing
import UIKit

@testable import OctoboardClient
@testable import OctoboardFeatures

@MainActor
@Suite struct ComposerTintTests {
  @Test func aTintChangeLeavesPlainDraftStorageAlone() throws {
    let plain = "Keep **writing**"
    let editor = try Editor(draft: plain)
    let edits = Edits()
    editor.view.textStorage.delegate = edits

    editor.view.tintColor = .systemRed

    #expect(edits.count == 0)
    #expect(editor.view.text == plain)
  }

  @Test func anAttachmentChipTakesTheNewTint() throws {
    let id = UUID()
    let attachment = ComposerAttachment(id: id, name: "draft.txt", route: .file, state: .ready(path: "/draft.txt"))
    let editor = try Editor(draft: ComposerDraft.marker(.attachment(id)), attachments: [attachment])
    let before = try editor.chipImage()
    let blue = try #require(Picture(before))
    #expect(!blue.bounds(where: Picture.isBlue).isEmpty)

    editor.view.tintColor = .systemRed

    let after = try editor.chipImage()
    #expect(after.size == before.size)
    let red = try #require(Picture(after))
    #expect(!red.bounds(where: Picture.isRed).isEmpty)
    #expect(red.bounds(where: Picture.isBlue).isEmpty)
  }

  @MainActor private struct Editor {
    let view = ComposerUITextView()
    let coordinator = ComposerTextView.Coordinator()

    init(draft: String, attachments: [ComposerAttachment] = []) throws {
      let session = try JSONDecoder().decode(
        ControlOutput.Session.self,
        from: JSONSerialization.data(
          withJSONObject: ProtocolFixtures.session(id: "s", workspace: "c", title: "Draft")))
      let client = DeviceClient(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d"), errors: ErrorCenter())
      view.tintColor = .systemBlue
      coordinator.attach(view, placeholder: UILabel())
      coordinator.editor = ComposerEditor(
        draft: .constant(draft), attachments: attachments, placeholder: "", name: "Message", maxLines: 5,
        focused: .constant(false), caretRequest: .constant(nil), client: client, session: session)
      coordinator.update()
    }

    func chipImage() throws -> UIImage {
      try #require(view.textStorage.length > 0)
      let chip = try #require(view.textStorage.attribute(.attachment, at: 0, effectiveRange: nil) as? NSTextAttachment)
      return try #require(chip.image)
    }
  }

  private final class Edits: NSObject, NSTextStorageDelegate {
    private(set) var count = 0

    func textStorage(
      _ textStorage: NSTextStorage, didProcessEditing editedMask: NSTextStorage.EditActions,
      range editedRange: NSRange, changeInLength delta: Int
    ) {
      count += 1
    }
  }
}
