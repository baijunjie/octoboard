import OctoboardClient
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

private let longCommand = "a long command --with enough flags --to run past the edge --of a narrow column"

/// The links and the touches of a Markdown document, which Textual takes in a view of its own over the text and
/// `SelectableTextRefresh` keeps supplied. That view is found and tapped by internal names, with the caveat on
/// `DemoAcceptanceTests.aLinkedImageFollowsItsLinkAndTheControlAfterItOpensTheImage`.
@MainActor
@Suite(.serialized, .timeLimit(.minutes(1))) struct SelectableTextRefreshTests {
  enum Arrival { case inserted, rebuilt }

  private static let tapped = NSSelectorFromString("handleTap:")
  /// How many frame ends are waited for to let the moves settle, and as many again to see that no other comes: several
  /// times what the refresh takes to move again.
  private static let watchedFrameEnds = 5

  /// A document that fills in the frame it appears in, on a screen already up: a column opening beside another, or the
  /// same place taking another document.
  @Test(arguments: [Arrival.inserted, .rebuilt])
  func aLinkIsFollowedInADocumentThatArrivesOnAScreenAlreadyUp(_ arrival: Arrival) async throws {
    let document = ShownDocument()
    if arrival == .rebuilt { document.text = "[Before](https://example.com/before)" }
    let hosted = HostedView(BesideColumn(document: document), side: 360)
    // The window is hidden once its host is gone.
    defer { withExtendedLifetime(hosted) {} }
    if arrival == .rebuilt { _ = try await textView(holding: "Before", in: hosted.window) }
    try await frameEnds()

    document.id += 1
    document.text = "[After](https://example.com/after)"

    let view = try await textView(holding: "After", in: hosted.window)
    tap(view, atHeight: view.bounds.midY)
    #expect(document.followed.map(\.absoluteString) == ["https://example.com/after"])
  }

  /// As a text that is still being written grows.
  @Test func aLinkAddedToAShownTextIsFollowed() async throws {
    let document = ShownDocument()
    document.text = "Reading."
    let hosted = HostedView(BesideColumn(document: document), side: 360)
    // The window is hidden once its host is gone.
    defer { withExtendedLifetime(hosted) {} }
    _ = try await textView(holding: "Reading.", in: hosted.window)
    try await frameEnds()

    document.text = "Reading.\n\n[Next](https://example.com/next)"

    let view = try await textView(holding: "Next", in: hosted.window)
    // On the last line.
    tap(view, atHeight: view.bounds.height - 8)
    #expect(document.followed.map(\.absoluteString) == ["https://example.com/next"])
  }

  /// The move must not set itself off again, which rounding at fractional places once did. Nothing tells that no
  /// further move will come, so this watches a number of frames, the clock the moves run by: a slow machine cannot
  /// fail it.
  @Test func piecesAtFractionalPlacesStopMovingOnceFilledIn() async throws {
    let column = PiecesColumn()
    let places = Places()
    let hosted = HostedView(FractionalPieces(column: column, places: places), side: 360)
    // The window is hidden once its host is gone.
    defer { withExtendedLifetime(hosted) {} }
    try await frameEnds()

    column.shown = true

    // Two paragraphs a piece, and a move seen, so that a watch blind to the moves cannot pass.
    await eventually {
      (places.origins.count >= 2 * FractionalPieces.count && places.moved) || Task.isCancelled
    }
    try Task.checkCancellation()
    for _ in 0..<Self.watchedFrameEnds { try await frameEnds() }
    places.changes = 0
    for _ in 0..<Self.watchedFrameEnds { try await frameEnds() }
    #expect(places.changes == 0)
  }

  /// Textual crashes on a double tap where it has no text to select, as on a rule. An image and an indented code block
  /// have something to touch without a word of prose: a report page's images are links, and code is selected and
  /// scrolled sideways.
  @Test(arguments: [("---", false), ("![Picture](picture.png)", true), ("    \(longCommand)", true)])
  func aPieceTakesTouchesOnlyWhereItHasSomethingToTouch(markdown: String, takesTouches: Bool) async throws {
    let picture = UIGraphicsImageRenderer(size: CGSize(width: 120, height: 72)).image { _ in }
    // An image's piece is short of the image's height until that is loaded.
    let (hosted, piece) = try await shown(
      MarkdownView(markdown, imageLoader: { _ in picture }),
      height: markdown.hasPrefix("!") ? picture.size.height : 0.5)
    // The window is hidden once its host is gone.
    defer { withExtendedLifetime(hosted) {} }

    /// Whether a touch near the piece's leading edge gets to a view that selects its text or scrolls it.
    func reached() -> Bool {
      touched(hosted.window, at: CGPoint(x: piece.rect.minX + 20, y: piece.rect.midY))
        .contains { isTextual($0) || $0 is UIScrollView }
    }
    if takesTouches {
      await eventually { reached() || Task.isCancelled }
      try Task.checkCancellation()
    }
    #expect(reached() == takesTouches)
  }

  /// Code that is all the text a piece has is selected by itself: a double tap beside it, on the quote's bar or left of
  /// the list's marker, would crash the app if Textual took it for the piece around the code.
  @Test(
    arguments: ["> ```\n> \(longCommand)\n> ```", "- ```\n  \(longCommand)\n  ```"],
    [ClientSettings.MarkdownStyle.tailwind, .github])
  func codeThatIsAPiecesOnlyTextTakesTouchesOnItselfAndNotBesideIt(
    markdown: String, style: ClientSettings.MarkdownStyle
  ) async throws {
    let (hosted, piece) = try await shown(MarkdownView(markdown, style: style))
    // The window is hidden once its host is gone.
    defer { withExtendedLifetime(hosted) {} }

    func reachesSelection(atX x: CGFloat) -> Bool {
      touched(hosted.window, at: CGPoint(x: x, y: piece.rect.midY)).contains(where: isTextual)
    }
    // On the code first: the touch beside it says something only once the code takes touches.
    await eventually { reachesSelection(atX: piece.rect.midX) || Task.isCancelled }
    try Task.checkCancellation()
    try await frameEnds()
    #expect(!reachesSelection(atX: piece.rect.minX + 2))
  }

  /// Foundation's parser keeps nothing of a linked image without a description, which a report page draws all the same.
  @Test func aReportPagesLinkedImageWithoutADescriptionTakesTouches() async throws {
    let size = CGSize(width: 120, height: 72)
    let png = UIGraphicsImageRenderer(size: size).pngData { _ in }
    let (hosted, piece) = try await shown(
      ReportMarkdown(text: "[![](data:image/png;base64,\(png.base64EncodedString()))](https://example.com/build)"),
      height: size.height)
    // The window is hidden once its host is gone.
    defer { withExtendedLifetime(hosted) {} }

    await eventually {
      touched(hosted.window, at: CGPoint(x: piece.rect.minX + 20, y: piece.rect.midY)).contains(where: isTextual)
        || Task.isCancelled
    }
    try Task.checkCancellation()
  }

  /// `view` alone in a window, and where it is there, once it is at least `height` tall: no document is before its text
  /// is filled in.
  private func shown(_ view: some View, height: CGFloat = 0.5) async throws -> (HostedView, PieceFrame) {
    let piece = PieceFrame()
    let hosted = HostedView(
      view.onGeometryChange(for: CGRect.self) {
        $0.frame(in: .global)
      } action: {
        piece.rect = $0
      }, side: 360)
    await eventually { piece.rect.height >= height || Task.isCancelled }
    try Task.checkCancellation()
    try await frameEnds()
    try await frameEnds()
    return (hosted, piece)
  }

  /// The views a touch at `point` gets to: the one hit and those around it.
  private func touched(_ window: UIWindow, at point: CGPoint) -> [UIView] {
    var view = window.hitTest(point, with: nil)
    var reached: [UIView] = []
    while let current = view {
      reached.append(current)
      view = current.superview
    }
    return reached
  }

  private func isTextual(_ view: UIView) -> Bool {
    String(describing: type(of: view)) == "UITextInteractionView"
  }

  /// Textual's views in the window.
  private func textViews(_ window: UIWindow) -> [UIView] {
    views(window).filter { isTextual($0) && $0.responds(to: Self.tapped) }
  }

  /// Textual's view once it holds a text with `words` in it, and the frame that gave it the text has ended.
  private func textView(holding words: String, in window: UIWindow) async throws -> UIView {
    var found: UIView?
    await eventually {
      found = textViews(window).first { text(of: $0).contains(words) }
      return found != nil || Task.isCancelled
    }
    try Task.checkCancellation()
    try await frameEnds()
    return try #require(found)
  }

  private func text(of view: UIView) -> String {
    // Asking a view without a text for its range is what crashes.
    guard let input = view as? any UITextInput, input.hasText,
      let range = input.textRange(from: input.beginningOfDocument, to: input.endOfDocument)
    else { return "" }
    return input.text(in: range) ?? ""
  }

  /// A tap near the start of the line at `height`.
  private func tap(_ view: UIView, atHeight height: CGFloat) {
    view.perform(Self.tapped, with: Tap(at: CGPoint(x: 10, y: height)))
  }
}

@MainActor @Observable private final class ShownDocument {
  /// Nil while the column is not open.
  var text: String?
  var id = 0
  var followed: [URL] = []
}

private struct BesideColumn: View {
  let document: ShownDocument

  var body: some View {
    HStack {
      Text(verbatim: "Beside")
      if let text = document.text {
        MarkdownView(text, onOpenLink: { document.followed.append($0) }).id(document.id)
      }
    }
  }
}

@MainActor private final class PieceFrame {
  var rect = CGRect.zero
}

@MainActor @Observable private final class PiecesColumn {
  var shown = false
}

/// Where the paragraphs of `FractionalPieces` are, as seen from outside them. Not observable: it is written while a
/// view is evaluated, which unlike an `onChange` sees every place, however many come in one frame.
@MainActor private final class Places {
  private(set) var origins: [CGPoint] = []
  var changes = 0
  /// Whether a paragraph was seen to shift by less than a tenth of a point.
  private(set) var moved = false

  func see(_ new: [CGPoint]) {
    // Anything under a thousandth of a point is rounding, not a move.
    let shifts = zip(new, origins).map { max(abs($0.x - $1.x), abs($0.y - $1.y)) }
    guard new.count != origins.count || shifts.contains(where: { $0 > 0.001 }) else { return }
    changes += 1
    if new.count == origins.count, shifts.contains(where: { $0 > 0.001 && $0 < 0.1 }) { moved = true }
    origins = new
  }
}

private struct FractionalPieces: View {
  static let count = 30
  let column: PiecesColumn
  let places: Places

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if column.shown {
          ForEach(0..<Self.count, id: \.self) { index in
            MarkdownView("Piece \(index).\n\nIts second paragraph.")
              .padding(.leading, CGFloat(index) * 0.37)
              .padding(.top, CGFloat(index) * 0.13)
          }
        }
      }
      .overlayPreferenceValue(Text.LayoutKey.self) { layouts in
        GeometryReader { geometry in
          let _ = places.see(layouts.map { geometry[$0.origin] })
          Color.clear
        }
        .allowsHitTesting(false)
      }
    }
  }
}
