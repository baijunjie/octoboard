import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private func content(
  kind: String, size: Int, mediaType: String? = nil, text: String? = nil, data: String? = nil
) throws -> ControlOutput.FileContent {
  var fields: [String: Any] = ["size": size, "kind": kind]
  fields["media_type"] = mediaType ?? NSNull()
  fields["text"] = text ?? NSNull()
  fields["data"] = data ?? NSNull()
  return try JSONDecoder().decode(
    ControlOutput.FileContent.self, from: JSONSerialization.data(withJSONObject: fields))
}

@Suite struct ViewerBodyTests {
  @Test func textIsShownAsCode() throws {
    let body = ViewerBody(path: "src/a.swift", content: try content(kind: "text", size: 3, text: "let"))
    #expect(body == .text("let", size: 3, isImageText: false))
    #expect(body.size == 3)
    #expect(body.bytes == Data("let".utf8))
  }

  @Test func anSVGIsTextSaidToBeShownAsTextOnlyOnceItsImageFailed() throws {
    let body = ViewerBody(path: "logo.SVG", content: try content(kind: "text", size: 5, text: "<svg>"))
    #expect(body == .text("<svg>", size: 5, isImageText: true))
    #expect(body.notes(highlightLimit: 100) == [])
    #expect(body.notes(highlightLimit: 100, imageFailed: true) == [.imageAsText])
    #expect(ViewerBody.isSVGName("a/b.svg") && !ViewerBody.isSVGName("a.svgz"))
  }

  @Test func theRenderedViewIsShownUntilTheSourceIsChosenOrTheFileIsOpenedAtALine() {
    #expect(SourceChoice.showsRendered(sourceChosen: nil, openedAtLine: false, sourceRemembered: false))
    #expect(!SourceChoice.showsRendered(sourceChosen: nil, openedAtLine: true, sourceRemembered: false))
    #expect(!SourceChoice.showsRendered(sourceChosen: nil, openedAtLine: false, sourceRemembered: true))
    #expect(SourceChoice.showsRendered(sourceChosen: false, openedAtLine: true, sourceRemembered: true))
    #expect(!SourceChoice.showsRendered(sourceChosen: true, openedAtLine: false, sourceRemembered: false))
  }

  @Test func aBinaryBodyWithAnImageTypeIsAnImage() throws {
    let bytes = Data([1, 2, 3])
    let body = ViewerBody(
      path: "a.png",
      content: try content(kind: "binary", size: 3, mediaType: "image/png", data: bytes.base64EncodedString()))
    #expect(body == .image(mediaType: "image/png", data: bytes, size: 3))
  }

  @Test func otherBinaryBodiesCannotBeDisplayed() throws {
    let bytes = Data([9, 9])
    let plain = ViewerBody(
      path: "a.bin", content: try content(kind: "binary", size: 2, data: bytes.base64EncodedString()))
    #expect(plain == .binary(data: bytes, size: 2))
    let newer = ViewerBody(
      path: "a.png", content: try content(kind: "future", size: 2, mediaType: "image/png", data: "!!"))
    #expect(newer == .binary(data: Data(), size: 2))
  }

  @Test func aFileTooLargeHasNoBytes() {
    #expect(ViewerBody.tooLarge(size: 9).size == 9)
    #expect(ViewerBody.tooLarge(size: nil).size == nil)
    #expect(ViewerBody.tooLarge(size: 9).bytes == nil)
  }

  @Test func aLargeTextIsNotedAsPlain() {
    let body = ViewerBody.text("x", size: 2_000_000, isImageText: false)
    #expect(body.notes(highlightLimit: 1_048_576) == [.plainBecauseLarge])
    #expect(ViewerBody.text("x", size: 10, isImageText: false).notes(highlightLimit: 1_048_576) == [])
    #expect(ViewerBody.binary(data: Data(), size: 2_000_000).notes(highlightLimit: 1) == [])
  }

  @Test func markdownIsToldByItsExtension() {
    #expect(ViewerBody.isMarkdownName("docs/README.MD"))
    #expect(ViewerBody.isMarkdownName("a.markdown"))
    #expect(!ViewerBody.isMarkdownName("a.mdx"))
  }

  @Test func aRefusalAboutThisFileHasTheViewersSentence() {
    func failure(_ code: String, _ params: [String: String]) -> ViewerFailure {
      .daemon(DaemonError(code: code, params: params, message: "m"))
    }
    #expect(failure("file_not_found", ["path": "a"]).summaryKey(path: "a") == "viewer.error.fileNotFound")
    #expect(failure("file_not_found", ["path": "dir"]).summaryKey(path: "a") == nil)
    #expect(
      failure("unsupported_file_type", ["path": "a", "file_type": "unmerged"]).summaryKey(path: "a")
        == "viewer.error.unmerged")
    #expect(
      failure("unsupported_file_type", ["path": "a", "file_type": "fifo"]).summaryKey(path: "a")
        == "viewer.error.unsupportedFileType")
    #expect(failure("permission_denied", ["path": "a"]).summaryKey(path: "a") == nil)
    let denied = failure("permission_denied", ["path": "a", "detail": "EACCES"])
    #expect(denied.summaryKey(path: "a") == "viewer.error.permissionDenied.summary")
    #expect(denied.detail == "EACCES")
    #expect(ViewerFailure.unreadable.summaryKey(path: "a") == nil)
  }

  @Test func aPathLinksRefusalShowsWhatTheSystemSaidApart() {
    func failure(_ params: [String: String]) -> ViewerFailure {
      .daemon(DaemonError(code: "path_link_refused", params: params, message: "m"))
    }
    #expect(failure(["path": "a", "cause": "unreadable", "detail": "EIO"]).detail == "EIO")
    #expect(failure(["path": "a", "cause": "unreadable", "detail": ""]).detail == nil)
  }

  @Test func onlyAPathInSeveralWorktreesOffersARemedy() {
    func failure(_ cause: String) -> ViewerFailure {
      .daemon(DaemonError(code: "path_link_refused", params: ["path": "a", "cause": cause], message: "m"))
    }
    #expect(failure("ambiguous").pathLinkRefusalRemedy == "error.recovery.pathLinkAmbiguous")
    for cause in ["launchable", "not_private", "unanswered", "other"] {
      #expect(failure(cause).pathLinkRefusalRemedy == nil)
    }
    #expect(ViewerFailure.daemon(DaemonError(code: "file_not_found", message: "m")).pathLinkRefusalRemedy == nil)
  }
}

@Suite struct ViewerAddressTests {
  private func resolve(_ href: String, in document: String = "docs/guide/intro.md") -> ViewerAddress {
    ViewerAddress.resolve(href, documentPath: document)
  }

  @Test func aRelativeLinkResolvesAgainstTheDocumentsDirectory() {
    #expect(resolve("setup.md") == .file(path: "docs/guide/setup.md", fragment: nil))
    #expect(resolve("./img/a.png") == .file(path: "docs/guide/img/a.png", fragment: nil))
    #expect(resolve("../api.md#top") == .file(path: "docs/api.md", fragment: "top"))
    #expect(resolve("a.md?x=1") == .file(path: "docs/guide/a.md", fragment: nil))
    #expect(resolve("x.md", in: "README.md") == .file(path: "x.md", fragment: nil))
  }

  @Test func percentEscapesAreDecodedOnceAndAWireEscapeIsRestored() {
    #expect(resolve("my%20file.md") == .file(path: "docs/guide/my file.md", fragment: nil))
    #expect(resolve("100%25.png") == .file(path: "docs/guide/100%25.png", fragment: nil))
    #expect(resolve("my file.png") == .file(path: "docs/guide/my file.png", fragment: nil))
    #expect(resolve("bad%ZZ.md") == .refused)
  }

  @Test func nothingLeavesTheProject() {
    #expect(resolve("../../../etc/passwd") == .refused)
    #expect(resolve("../../../x", in: "a/b.md") == .refused)
    #expect(resolve("/etc/passwd") == .refused)
    #expect(resolve("//host/x") == .refused)
    #expect(resolve("file:///etc/passwd") == .refused)
    #expect(resolve("a%2Fb.md") == .refused)
    #expect(resolve("a\\b.md") == .refused)
    #expect(resolve("") == .refused)
    #expect(resolve("..") == .file(path: "docs", fragment: nil))
  }

  @Test func webAddressesAreOpenedOutsideAndAnchorsStayInTheDocument() {
    #expect(resolve("https://example.com/a?b#c") == .external(URL(string: "https://example.com/a?b#c")!))
    #expect(resolve("mailto:a@b.c") == .external(URL(string: "mailto:a@b.c")!))
    #expect(resolve("javascript:alert(1)") == .refused)
    #expect(resolve("#install") == .anchor("install"))
  }

  @Test func aSavedCopyIsNamedAsTheFile() {
    #expect(ViewerPaths.displayedName("src/caf%C3%A9.txt") == "café.txt")
    #expect(ViewerPaths.saveName("src/a.swift") == "a.swift")
    #expect(ViewerPaths.saveName("a:b.txt") == "a_b.txt")
    #expect(ViewerPaths.saveName("dir/") == "file")
    #expect(ViewerPaths.saveName("") == "file")
  }
}
