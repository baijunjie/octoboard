import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private let fileMention = ComposerToken.mention(.init(kind: .file, label: "a b.rs", content: "'src/a b.rs'"))
private let sessionMention = ComposerToken.mention(.init(kind: .session, label: "Review. it", content: "s-9"))

private func attachment(_ route: AttachmentRoute, path: String?, name: String = "n") -> ComposerAttachment {
  ComposerAttachment(
    id: UUID(), name: name, route: route, state: path.map { .ready(path: $0) } ?? .waiting(total: 1))
}

@Suite struct ComposerDraftTests {
  @Test func aMarkerReadsBackAsTheTokenItWasWrittenFrom() {
    let image = attachment(.messageImage, path: "/c/a.png")
    let draft =
      "Look " + ComposerDraft.marker(fileMention) + " and " + ComposerDraft.marker(.attachment(image.id))
      + ComposerDraft.marker(sessionMention) + " done"
    #expect(
      ComposerDraft.pieces(of: draft) == [
        .text("Look "), .token(fileMention), .text(" and "), .token(.attachment(image.id)), .token(sessionMention),
        .text(" done"),
      ])
    #expect(ComposerDraft.draft(of: ComposerDraft.pieces(of: draft)) == draft)
  }

  @Test func aMentionWithAwkwardCharactersInItsLabelAndContentReadsBackWhole() {
    let awkward = ComposerToken.mention(.init(kind: .directory, label: "日本語. x\ny\u{FFFB}", content: "'a.b/c d'"))
    let draft = "a" + ComposerDraft.marker(awkward) + "b"
    #expect(ComposerDraft.pieces(of: draft) == [.text("a"), .token(awkward), .text("b")])
  }

  @Test func removingAnAttachmentLeavesMentionsAndOtherTextAsTheyWere() {
    let id = UUID()
    let draft = "x " + ComposerDraft.marker(fileMention) + ComposerDraft.marker(.attachment(id)) + " y"
    #expect(ComposerDraft.removing(attachments: [id], from: draft) == "x " + ComposerDraft.marker(fileMention) + " y")
    #expect(ComposerDraft.removing(attachments: [], from: draft) == draft)
  }

  @Test func aMarkerThisBuildCannotReadIsDroppedAndTheTextAroundItJoined() {
    #expect(ComposerDraft.pieces(of: "a\u{FFF9}zzz\u{FFFB}b") == [.text("ab")])
    // An open marker never closed is text.
    #expect(ComposerDraft.pieces(of: "a\u{FFF9}b") == [.text("a\u{FFF9}b")])
  }

  @Test func theMessageGoesAsItsPiecesInOrderLeavingOutAttachmentsNotYetArrived() {
    let image = attachment(.messageImage, path: "/c/a.png")
    let file = attachment(.file, path: "/c/n b.txt")
    let pending = attachment(.file, path: nil)
    let draft =
      ComposerDraft.marker(.attachment(image.id)) + "see " + ComposerDraft.marker(fileMention) + " "
      + ComposerDraft.marker(.attachment(file.id)) + ComposerDraft.marker(.attachment(pending.id)) + " ok"
    #expect(
      ComposerDraft.segments(of: draft, attachments: [image, file, pending]) == [
        .image(.init(path: "/c/a.png")), .text(.init(text: "see ")),
        .mention(.init(mention: .file, label: "a b.rs", content: "'src/a b.rs'")), .text(.init(text: " ")),
        .file(.init(path: "/c/n b.txt")), .text(.init(text: " ok")),
      ])
  }

  @Test func aCopyWritesEachChipAsWhatItSends() {
    let file = attachment(.file, path: "/c/n b.txt")
    let pending = attachment(.file, path: nil, name: "big.zip")
    let draft =
      ComposerDraft.marker(fileMention) + " " + ComposerDraft.marker(.attachment(file.id)) + " "
      + ComposerDraft.marker(.attachment(pending.id)) + ComposerDraft.marker(.attachment(UUID()))
    #expect(ComposerDraft.expanded(draft, attachments: [file, pending]) == "'src/a b.rs' '/c/n b.txt' big.zip")
  }

  @Test func aPathWithWhitespaceIsQuotedAsAShellQuotesIt() {
    #expect(ComposerDraft.pastedPath("src/a.rs") == "src/a.rs")
    #expect(ComposerDraft.pastedPath("it's here") == #"'it'\''s here'"#)
  }

  @Test func removingAnAttachmentTakesItsChipOut() {
    let a = UUID()
    let b = UUID()
    let draft = "x" + ComposerDraft.marker(.attachment(a)) + "y" + ComposerDraft.marker(.attachment(b))
    #expect(ComposerDraft.placedAttachments(in: draft) == [a, b])
    #expect(ComposerDraft.removing(attachments: [a], from: draft) == "xy" + ComposerDraft.marker(.attachment(b)))
  }

  @Test func theChipBesideTheCaretIsTheOneBeforeItElseTheOneAfter() {
    let tokens = [fileMention, sessionMention]
    let text = "a\u{FFFC}b\u{FFFC}"
    #expect(ComposerDraft.chip(at: 2, in: text, tokens: tokens) == fileMention)
    #expect(ComposerDraft.chip(at: 1, in: text, tokens: tokens) == fileMention)
    #expect(ComposerDraft.chip(at: 3, in: text, tokens: tokens) == sessionMention)
    #expect(ComposerDraft.chip(at: 0, in: text, tokens: tokens) == nil)
  }

  @Test func plainTextLosesAnyChipCharacter() {
    #expect(ComposerDraft.plain("a\u{FFF9}b\u{FFFB}c\u{FFFC}d") == "abcd")
  }
}

@Suite struct ComposerDraftFieldTests {
  @Test func theEditorsTextHoldsEachChipAsOneCharacterAndReadsBackWithTheTokens() {
    let id = UUID()
    let draft = "a" + ComposerDraft.marker(fileMention) + "b" + ComposerDraft.marker(.attachment(id))
    #expect(ComposerDraft.fieldText(of: draft) == "a\u{FFFC}b\u{FFFC}")
    #expect(ComposerDraft.tokens(in: draft) == [fileMention, .attachment(id)])
    #expect(
      ComposerDraft.draft(ofField: "a\u{FFFC}bc\u{FFFC}\u{FFFC}", tokens: [fileMention, .attachment(id)])
        == "a" + ComposerDraft.marker(fileMention) + "bc" + ComposerDraft.marker(.attachment(id)))
  }
}
