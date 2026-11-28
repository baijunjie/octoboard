import Foundation
import OctoboardProtocol
import OctoboardTransport
import SwiftTerm
import Testing
import UIKit

@testable import OctoboardClient
@testable import OctoboardFeatures

/// A recognizer of the surface's own, made to say where its touch was, which a test cannot put there. It adds no stored
/// property, so the instance the surface knows can be given this class and stays the one it knows.
private final class TouchedTap: UITapGestureRecognizer {
  static var point = CGPoint.zero

  override func location(in view: UIView?) -> CGPoint { Self.point }
}

/// A terminal's stream that delivers one paint and stays open.
private final class PaintedConnection: TerminalConnection {
  let frames: AsyncThrowingStream<TerminalFrame, any Error>
  private let continuation: AsyncThrowingStream<TerminalFrame, any Error>.Continuation

  init(paint: Data) {
    (frames, continuation) = AsyncThrowingStream.makeStream()
    continuation.yield(.output(paint))
  }

  func send(input: Data) async throws {}
  func send(_ control: TerminalInput.TermControl) async throws {}
  func close() async { continuation.finish() }
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct TerminalSurfaceTests {
  private func surface(cols: Int, rows: Int) -> TerminalSurface {
    let surface = TerminalSurface(frame: CGRect(x: 0, y: 0, width: 390, height: 700))
    surface.layOut(cols: cols, rows: rows)
    surface.layoutIfNeeded()
    return surface
  }

  private func resize(_ surface: TerminalSurface, height: CGFloat) {
    surface.frame.size.height = height
    surface.layoutIfNeeded()
  }

  /// A cell's size, read back from the engine's own measure as the surface does.
  private func cell(of surface: TerminalSurface) -> CGSize {
    let frame = surface.engine.getOptimalFrameSize()
    let dimensions = surface.engine.terminalDimensions
    return CGSize(width: frame.width / CGFloat(dimensions.cols), height: frame.height / CGFloat(dimensions.rows))
  }

  /// The middle of a cell in the engine's content coordinates, as a tap there reports it. `row` counts from the oldest
  /// row the engine still keeps: it draws a row at that number times the cell's height, wherever it is scrolled.
  private func middle(of surface: TerminalSurface, col: Int, row: Int) -> CGPoint {
    let cell = cell(of: surface)
    return CGPoint(x: (CGFloat(col) + 0.5) * cell.width, y: (CGFloat(row) + 0.5) * cell.height)
  }

  /// Shows the last screen of the buffer at the offset the engine follows output at, which with no window a feed alone
  /// does not give it: it is not on a row's top, the engine being a little taller than its rows.
  private func follow(_ surface: TerminalSurface) {
    surface.engine.scrollTo(row: 0, notifyAccessibility: false)
    surface.engine.scrollTo(row: .max, notifyAccessibility: false)
  }

  /// The rows the engine keeps, those on screen and its scrollback: the oldest are dropped once that is full.
  private func kept(_ surface: TerminalSurface) -> Int {
    Int((surface.engine.contentSize.height / cell(of: surface).height).rounded())
  }

  /// Every row kept, those on screen last, as text without the blanks after it.
  private func rows(_ surface: TerminalSurface) throws -> [String] {
    let snapshot = try #require(
      surface.engine.terminalContentSnapshot(region: .history(maximumScrollbackRows: .max)))
    return snapshot.rows.map { $0.text.trimmingCharacters(in: .whitespaces) }
  }

  /// The first row shown, as text without the blanks after it.
  private func firstShown(_ surface: TerminalSurface) throws -> String {
    let snapshot = try #require(surface.engine.terminalContentSnapshot(region: .viewport))
    return try #require(snapshot.rows.first).text.trimmingCharacters(in: .whitespaces)
  }

  private func numbered(_ rows: ClosedRange<Int>) -> [String] { rows.map { "Row \($0)" } }

  private func mount(_ surface: TerminalSurface) throws -> UIWindow {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.rootViewController = UIViewController()
    window.rootViewController?.view.addSubview(surface)
    window.isHidden = false
    return window
  }

  /// A mounted surface shorter than its grid of 120 columns, scaled to fit, reading row 4999 of a full history.
  private func readingAScaledGrid() async throws -> (TerminalSurface, UIWindow) {
    let surface = surface(cols: 120, rows: 10)
    resize(surface, height: 40)
    let window = try mount(surface)
    surface.feed(
      Data(numbered(1...(TerminalStream.scrollbackRows + 10)).joined(separator: "\r\n").utf8), settled: false)
    let scroll = surface.scroll
    try #require(scroll.zoomScale < 1)
    let line = cell(of: surface).height * scroll.zoomScale
    await eventually { scroll.contentInset.top >= CGFloat(TerminalStream.scrollbackRows) * line - 0.5 }
    scroll.contentOffset.y = -CGFloat(TerminalStream.scrollbackRows - 4998) * line
    try #require(try firstShown(surface) == "Row 4999")
    return (surface, window)
  }

  /// Prints the `number`th row after a full history, and lays the engine out as a frame does.
  private func printRow(_ number: Int, on surface: TerminalSurface) {
    surface.feed(Data("\r\nRow \(TerminalStream.scrollbackRows + 10 + number)".utf8), settled: false)
    surface.engine.setNeedsLayout()
    surface.engine.layoutIfNeeded()
  }

  private func linkElements(_ surface: TerminalSurface) -> [LinkElement] {
    surface.accessibilityElements?.compactMap { $0 as? LinkElement } ?? []
  }

  /// Expects `element` to stand on `cells`, a rectangle of the engine's content.
  private func expect(
    _ element: LinkElement, on cells: CGRect, of surface: TerminalSurface,
    sourceLocation: SourceLocation = #_sourceLocation
  ) throws {
    let overlay = try #require(surface.engine.subviews.compactMap { $0 as? LinkOverlay }.first)
    // Taken to the screen from the overlay, as the element's own frame is: until something turns the simulator's
    // accessibility on, UIKit converts nothing here, and the two compare only from the same view.
    let expected = UIAccessibility.convertToScreenCoordinates(overlay.convert(cells, from: surface.engine), in: overlay)
    let frame = element.accessibilityFrame
    #expect(abs(frame.minX - expected.minX) < 0.5, sourceLocation: sourceLocation)
    #expect(abs(frame.minY - expected.minY) < 0.5, sourceLocation: sourceLocation)
    #expect(abs(frame.width - expected.width) < 0.5, sourceLocation: sourceLocation)
    #expect(abs(frame.height - expected.height) < 0.5, sourceLocation: sourceLocation)
  }

  /// The surface's link tap and the tap that raises the keyboard, told apart by what its delegate answers for each,
  /// and the engine's own single tap.
  private func taps(of surface: TerminalSurface) throws -> (
    link: UITapGestureRecognizer, focus: UITapGestureRecognizer, own: UITapGestureRecognizer
  ) {
    let taps = (surface.engine.gestureRecognizers ?? []).compactMap { $0 as? UITapGestureRecognizer }
    let own = try #require(taps.first { $0.numberOfTapsRequired == 1 && $0.delegate !== surface })
    let ours = taps.filter { $0.delegate === surface }
    let link = try #require(ours.first { surface.gestureRecognizer($0, shouldBeRequiredToFailBy: own) })
    // The other that may not begin, on a surface whose program takes no clicks.
    let focus = try #require(ours.first { $0 !== link && !surface.gestureRecognizerShouldBegin($0) })
    return (link, focus, own)
  }

  private func target(_ surface: TerminalSurface, col: Int, row: Int) -> TerminalLinkTarget? {
    surface.linkTarget(at: middle(of: surface, col: col, row: row))
  }

  private func web(_ url: String) -> TerminalLinkTarget? { URL(string: url).map(TerminalLinkTarget.web) }

  private func hyperlink(_ address: String, _ label: String) -> String {
    "\u{1B}]8;;\(address)\u{1B}\\\(label)\u{1B}]8;;\u{1B}\\"
  }

  @Test func aTapOnAPlainTextAddressFindsItAndOneBesideItNothing() {
    let surface = surface(cols: 40, rows: 10)
    surface.feed(Data("see http://a.dev/x now".utf8), settled: false)
    #expect(target(surface, col: 4, row: 0) == web("http://a.dev/x"))
    #expect(target(surface, col: 17, row: 0) == web("http://a.dev/x"))
    #expect(target(surface, col: 3, row: 0) == nil)
    #expect(target(surface, col: 18, row: 0) == nil)
    #expect(target(surface, col: 4, row: 1) == nil)
  }

  @Test func aTapOnEitherRowOfAnAddressTheProgramBrokeFindsItAndTheIndentNothing() {
    let surface = surface(cols: 24, rows: 10)
    surface.feed(Data("see http://a.dev/sel-\r\n  account&x=1 more".utf8), settled: false)
    let url = web("http://a.dev/sel-account&x=1")
    #expect(target(surface, col: 4, row: 0) == url)
    #expect(target(surface, col: 12, row: 1) == url)
    #expect(target(surface, col: 1, row: 1) == nil)
    #expect(target(surface, col: 13, row: 1) == nil)
  }

  /// What is not drawn opens nothing: the address a hyperlink covers part of gives way to it.
  @Test func aTapFindsOnlyTheLinksDrawn() {
    let surface = surface(cols: 40, rows: 10)
    surface.feed(Data(("http://a.dev/" + hyperlink("https://target.dev/", "abc")).utf8), settled: false)
    #expect(target(surface, col: 13, row: 0) == web("https://target.dev/"))
    #expect(target(surface, col: 0, row: 0) == nil)
  }

  /// A program that sets no mode and never hides the cursor, so nothing it writes hands the surface the emulator.
  @Test func aTapOnAHyperlinkFindsItsTargetRatherThanItsTextAndNoneOfAnotherScheme() {
    let surface = surface(cols: 40, rows: 10)
    let output = hyperlink("https://target.dev/page", "http://shown.dev") + " " + hyperlink("file:///tmp/x", "notes")
    surface.feed(Data(output.utf8), settled: false)
    #expect(target(surface, col: 0, row: 0) == web("https://target.dev/page"))
    #expect(target(surface, col: 15, row: 0) == web("https://target.dev/page"))
    #expect(target(surface, col: 16, row: 0) == nil)
    #expect(target(surface, col: 17, row: 0) == nil)
  }

  @Test func aTapFindsLinksOnAProgramThatTakesClicks() {
    let surface = surface(cols: 40, rows: 10)
    let output =
      "\u{1B}[?1000h\u{1B}[?1006hhttp://a.dev/x\r\n" + hyperlink("https://target.dev/page", "docs")
    surface.feed(Data(output.utf8), settled: false)
    #expect(surface.engine.programTakesClicks)
    #expect(target(surface, col: 0, row: 0) == web("http://a.dev/x"))
    #expect(target(surface, col: 0, row: 1) == web("https://target.dev/page"))
  }

  @Test func aTapFindsTheLinksOfTheRowsScrolledBackTo() {
    let surface = surface(cols: 40, rows: 10)
    let later = (1...40).map { "Row \($0)" }.joined(separator: "\r\n")
    let output = "http://old.dev/a\r\n" + hyperlink("https://target.dev/page", "docs") + "\r\n" + later
    surface.feed(Data(output.utf8), settled: false)
    surface.engine.scrollTo(row: 0, notifyAccessibility: false)
    #expect(target(surface, col: 0, row: 0) == web("http://old.dev/a"))
    #expect(target(surface, col: 0, row: 1) == web("https://target.dev/page"))
    #expect(target(surface, col: 0, row: 2) == nil)
  }

  @Test(arguments: [0, 40, TerminalStream.scrollbackRows + 200])
  func aTapJustInsideEitherEdgeOfALinksRowFindsIt(above: Int) {
    let surface = surface(cols: 40, rows: 10)
    // The link is on the third row shown, with `above` rows printed before the first one shown.
    let lines = (0..<(above + 2)).map { "Row \($0)" } + ["http://a.dev/x"] + (0..<7).map { "After \($0)" }
    surface.feed(Data(lines.joined(separator: "\r\n").utf8), settled: false)
    follow(surface)
    let cell = cell(of: surface)
    // Seven rows follow it.
    let place = kept(surface) - 8
    if above > TerminalStream.scrollbackRows { #expect(kept(surface) < lines.count) }
    let top = CGFloat(place) * cell.height
    let bottom = top + cell.height
    if above > 0 {
      let first = CGFloat(place - 2) * cell.height
      #expect(surface.engine.contentOffset.y < first)
      #expect(surface.engine.contentOffset.y > first - cell.height)
    }
    func found(_ y: CGFloat) -> TerminalLinkTarget? {
      surface.linkTarget(at: CGPoint(x: cell.width / 2, y: y))
    }
    #expect(found(top + 0.5) == web("http://a.dev/x"))
    #expect(found(bottom - 0.5) == web("http://a.dev/x"))
    #expect(found(top - 0.5) == nil)
    #expect(found(bottom + 0.5) == nil)
  }

  /// The element's frame is the underline's cells: both are placed by the overlay.
  @Test(arguments: [0, 40, TerminalStream.scrollbackRows + 200])
  func aLinksElementStandsOnItsRowAndOpensItsAddress(above: Int) async throws {
    let surface = surface(cols: 40, rows: 10)
    let window = try mount(surface)
    defer { window.isHidden = true }
    var opened: [URL] = []
    surface.openURL = { opened.append($0) }
    let lines = (0..<(above + 2)).map { "Row \($0)" } + ["http://a.dev/x"] + (0..<7).map { "After \($0)" }
    surface.feed(Data(lines.joined(separator: "\r\n").utf8), settled: false)
    follow(surface)
    await eventually { !linkElements(surface).isEmpty }
    let element = try #require(linkElements(surface).first)
    let cell = cell(of: surface)
    if above > TerminalStream.scrollbackRows { #expect(kept(surface) < lines.count) }
    let top = CGFloat(kept(surface) - 8) * cell.height
    let cells = CGRect(x: 0, y: top, width: 14 * cell.width, height: cell.height)
    try expect(element, on: cells, of: surface)
    #expect(element.accessibilityActivate())
    #expect(opened.map(\.absoluteString) == ["http://a.dev/x"])
  }

  /// The surface resizes the overlay, as when the keyboard comes up: what it drew before would be stretched off the rows.
  @Test func theLinkOverlayDrawsAgainWhenResizedButNotWhenMoved() {
    let overlay = LinkOverlay(frame: CGRect(x: 0, y: 0, width: 360, height: 180))
    overlay.layer.setNeedsDisplay()
    overlay.layer.displayIfNeeded()
    #expect(!overlay.layer.needsDisplay())
    overlay.frame.origin.y = 18
    #expect(!overlay.layer.needsDisplay())
    overlay.frame.size.height = 90
    #expect(overlay.layer.needsDisplay())
  }

  /// With less output than the screen, a shorter grid, as when the keyboard comes up, shows other rows, and no output
  /// or scroll is reported: the surface draws the links again as it resizes the engine.
  @Test func theLinkOverlayMovesToTheRowsShownWhenTheGridShrinks() async throws {
    let surface = surface(cols: 40, rows: 10)
    let window = try mount(surface)
    defer { window.isHidden = true }
    let lines = (0..<7).map { "Row \($0)" } + ["http://a.dev/x"]
    surface.feed(Data(lines.joined(separator: "\r\n").utf8), settled: false)
    // The drawing the output asked for is done before the grid changes.
    await eventually { !linkElements(surface).isEmpty }
    let overlay = try #require(surface.engine.subviews.compactMap { $0 as? LinkOverlay }.first)
    surface.layOut(cols: 40, rows: 5)
    #expect(surface.engine.firstShownRow == 3)
    let cell = cell(of: surface)
    #expect(abs(overlay.frame.minY - 3 * cell.height) < 0.5)
    let element = try #require(linkElements(surface).first)
    let cells = CGRect(x: 0, y: 7 * cell.height, width: 14 * cell.width, height: cell.height)
    try expect(element, on: cells, of: surface)
    #expect(overlay.frame.insetBy(dx: -0.5, dy: -0.5).contains(cells))
  }

  /// Dragged by a finger, the engine moves the row it shows without telling its delegate of a scroll: its layout does.
  @Test func aScrollTheEngineDoesNotReportDrawsTheLinksOfTheRowsThenShown() async throws {
    let surface = surface(cols: 40, rows: 10)
    let window = try mount(surface)
    defer { window.isHidden = true }
    let lines = (0..<40).map { "Row \($0)" } + ["http://a.dev/x"]
    surface.feed(Data(lines.joined(separator: "\r\n").utf8), settled: false)
    await eventually { !linkElements(surface).isEmpty }
    surface.engine.scrollTo(row: 0, notifyAccessibility: false)
    // The drawings the output and the scroll asked for are done once the link is gone: none is left pending.
    await eventually { linkElements(surface).isEmpty }
    let engine = surface.engine
    engine.contentOffset.y = engine.contentSize.height - engine.bounds.height + engine.adjustedContentInset.bottom
    #expect(engine.firstShownRow == lines.count - 10)
    engine.setNeedsLayout()
    engine.layoutIfNeeded()
    await eventually { !linkElements(surface).isEmpty }
  }

  @Test func anAddressRunningOffTheScreenKeepsItsWholeTargetFarBack() {
    let surface = surface(cols: 40, rows: 10)
    // It starts on the tenth row, the last shown at the top of the scrollback, and wraps below it; then follow
    // more rows than are read around those shown at a time.
    let url = "http://a.dev/" + String(repeating: "a", count: 40)
    let lines = (0..<9).map { "Row \($0)" } + [url] + (0..<450).map { "After \($0)" }
    surface.feed(Data(lines.joined(separator: "\r\n").utf8), settled: false)
    surface.engine.scrollTo(row: 0, notifyAccessibility: false)
    #expect(target(surface, col: 0, row: 9) == web(url))
  }

  @Test func aTapOnALinkOfAProgramThatTakesClicksOpensItRatherThanRaisingTheKeyboard() throws {
    let surface = surface(cols: 40, rows: 10)
    let taps = try taps(of: surface)
    surface.feed(Data("\u{1B}[?1000h\u{1B}[?1006hhttp://a.dev/x".utf8), settled: false)
    object_setClass(taps.link, TouchedTap.self)
    object_setClass(taps.focus, TouchedTap.self)
    TouchedTap.point = middle(of: surface, col: 0, row: 0)
    #expect(surface.gestureRecognizerShouldBegin(taps.link))
    #expect(!surface.gestureRecognizerShouldBegin(taps.focus))
    TouchedTap.point = middle(of: surface, col: 20, row: 0)
    #expect(!surface.gestureRecognizerShouldBegin(taps.link))
    #expect(surface.gestureRecognizerShouldBegin(taps.focus))
    // With text selected a tap clears the selection, on a link too.
    TouchedTap.point = middle(of: surface, col: 0, row: 0)
    surface.engine.selectAll(nil)
    #expect(surface.engine.hasActiveSelection)
    #expect(!surface.gestureRecognizerShouldBegin(taps.link))
  }

  /// A long press selects text: the finger lifting after it opens no link.
  @Test func theLinkTapAloneDoesNotRecognizeWithALongPress() throws {
    let surface = surface(cols: 40, rows: 10)
    let taps = try taps(of: surface)
    let long = UILongPressGestureRecognizer()
    #expect(!surface.gestureRecognizer(taps.link, shouldRecognizeSimultaneouslyWith: long))
    #expect(!surface.gestureRecognizer(long, shouldRecognizeSimultaneouslyWith: taps.link))
    #expect(surface.gestureRecognizer(taps.link, shouldRecognizeSimultaneouslyWith: taps.own))
    #expect(surface.gestureRecognizer(taps.focus, shouldRecognizeSimultaneouslyWith: long))
    #expect(surface.gestureRecognizer(long, shouldRecognizeSimultaneouslyWith: taps.focus))
  }

  /// A watched screen keeps the daemon's size. A phone-sized screen also keeps its old rows
  /// until the daemon answers the resize, even if the keyboard has already risen.
  @Test(arguments: [40, 120])
  func heightAloneNeverShrinksTheGrid(cols: Int) {
    let surface = surface(cols: cols, rows: 36)
    let scroll = surface.scroll
    let width = surface.canvas.frame.width
    let zoom = scroll.zoomScale
    #expect(abs(width - min(surface.engine.bounds.width, surface.bounds.width)) < 0.5)
    for height: CGFloat in [160, 110, 180, 700] {
      resize(surface, height: height)
      #expect(abs(surface.canvas.frame.width - width) < 0.5)
      #expect(abs(scroll.zoomScale - zoom) < 0.001)
      #expect(surface.engine.terminalDimensions.cols == cols)
      #expect(surface.engine.terminalDimensions.rows == 36)
      #expect(abs(scroll.contentOffset.y - max(0, scroll.contentSize.height - height)) < 0.5)
      #expect(surface.engine.isScrollEnabled == (scroll.contentSize.height <= height + 0.5))
    }
  }

  @Test func onePanCanCrossTheLiveGridAndHistoryInBothDirections() async throws {
    let surface = surface(cols: 40, rows: 36)
    resize(surface, height: 240)
    let scroll = surface.scroll
    // SwiftTerm only presents a feed and updates its scroll range while mounted.
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.rootViewController = UIViewController()
    window.rootViewController?.view.addSubview(surface)
    window.isHidden = false
    defer { window.isHidden = true }
    let output = (1...240).map { "Row \($0)" }.joined(separator: "\r\n")
    surface.feed(Data(output.utf8), settled: false)
    for _ in 0..<50 where scroll.contentInset.top == 0 {
      try await Task.sleep(for: .milliseconds(10))
      surface.engine.layoutIfNeeded()
    }
    try #require(scroll.contentInset.top > 0)
    let bottom = scroll.contentSize.height - scroll.bounds.height
    let tail = surface.engine.contentOffset.y
    scroll.contentOffset.y = -120
    let earlier = surface.engine.contentOffset.y
    #expect(earlier < tail)
    resize(surface, height: 200)
    #expect(abs(scroll.contentOffset.y + 120) < 0.5)
    #expect(abs(surface.engine.contentOffset.y - earlier) < 0.5)
    scroll.contentOffset.y = -scroll.contentInset.top
    #expect(abs(surface.engine.contentOffset.y) < 0.5)
    let history = scroll.contentInset.top
    surface.feed(Data("\r\nRow 241".utf8), settled: false)
    for _ in 0..<50 where scroll.contentInset.top <= history {
      try await Task.sleep(for: .milliseconds(10))
    }
    #expect(scroll.contentInset.top > history)
    #expect(abs(surface.engine.contentOffset.y) < 0.5)
    scroll.contentOffset.y = bottom + 40
    #expect(surface.engine.contentOffset.y > tail)
    #expect(abs(surface.canvas.frame.origin.y) < 0.5)
  }

  /// The history the daemon is asked for is what the engine keeps, through a reconnect, another font size and a turn
  /// of the device: no row is lost or comes twice.
  @Test func theWholeHistoryAskedForIsKeptThroughAReconnectAndAResize() async throws {
    let surface = surface(cols: 40, rows: 10)
    let window = try mount(surface)
    defer { window.isHidden = true }
    let printed = numbered(1...(TerminalStream.scrollbackRows + 10))
    let paint = Data(("\u{1B}c" + printed.joined(separator: "\r\n")).utf8)
    let stream = TerminalStream(target: "s1", open: { _, _ in PaintedConnection(paint: paint) })
    surface.stream = stream
    stream.attach(userInitiated: false)
    await eventually { stream.painted }
    #expect(try rows(surface) == printed)

    surface.engine.scrollTo(row: 100, notifyAccessibility: false)
    stream.attach(userInitiated: false)
    #expect(!stream.painted)
    await eventually { stream.painted }
    #expect(try rows(surface) == printed)

    surface.setFontSize(11)
    surface.frame.size = CGSize(width: 700, height: 390)
    surface.layOut(cols: 90, rows: 10)
    surface.layoutIfNeeded()
    #expect(try rows(surface) == printed)
    surface.frame.size = CGSize(width: 390, height: 700)
    surface.layOut(cols: 40, rows: 10)
    surface.layoutIfNeeded()
    #expect(try rows(surface) == printed)
    stream.detach()
  }

  /// Output that arrives with the history full drops its oldest rows: the rows being read stay on screen, and the next
  /// scroll goes on from them, whether the engine scrolls its history itself or the surface's pan does (`height`
  /// shorter than the grid).
  @Test(arguments: [CGFloat(700), 100])
  func readingAFullHistoryKeepsItsPlaceAndItsLinksAsOutputDropsRows(height: CGFloat) async throws {
    let surface = surface(cols: 40, rows: 10)
    resize(surface, height: height)
    let window = try mount(surface)
    defer { window.isHidden = true }
    let kept = TerminalStream.scrollbackRows + 10
    var lines = numbered(1...kept)
    lines[5000] = "http://a.dev/x"
    surface.feed(Data(lines.joined(separator: "\r\n").utf8), settled: false)
    let scroll = surface.scroll
    let ownPan = height == 100
    #expect(surface.engine.isScrollEnabled == !ownPan)
    let line = cell(of: surface).height * scroll.zoomScale
    if ownPan {
      await eventually { scroll.contentInset.top >= CGFloat(TerminalStream.scrollbackRows) * line - 0.5 }
      scroll.contentOffset.y = -CGFloat(TerminalStream.scrollbackRows - 4998) * line
    } else {
      surface.engine.scrollTo(row: 4998, notifyAccessibility: false)
    }
    #expect(try firstShown(surface) == "Row 4999")
    #expect(target(surface, col: 0, row: 5000) == web("http://a.dev/x"))

    let offset = scroll.contentOffset.y
    surface.feed(Data(("\r\n" + numbered((kept + 1)...(kept + 30)).joined(separator: "\r\n")).utf8), settled: false)
    #expect(try rows(surface).count == kept)
    #expect(try firstShown(surface) == "Row 4999")
    #expect(target(surface, col: 0, row: 4970) == web("http://a.dev/x"))
    await eventually { linkElements(surface).count == 1 }
    let element = try #require(linkElements(surface).first)
    if ownPan {
      await eventually { abs(scroll.contentOffset.y - (offset - 30 * line)) < 1 }
      scroll.contentOffset.y -= line
    } else {
      surface.engine.scrollTo(row: surface.engine.firstShownRow - 1, notifyAccessibility: false)
    }
    #expect(try firstShown(surface) == "Row 4998")
    await eventually { linkElements(surface).first === element }
    let cells = CGRect(
      x: 0, y: 4970 * cell(of: surface).height, width: 14 * cell(of: surface).width, height: cell(of: surface).height)
    await eventually {
      surface.engine.subviews.compactMap { $0 as? LinkOverlay }.first?.place == surface.engine.firstShownRow
    }
    try expect(element, on: cells, of: surface)
  }

  /// A row of a grid scaled to fit is no whole number of pixels high, which the pan is rounded to: moving with the rows
  /// dropped a few at a time must not add that up.
  @Test func readingAFullHistoryOfAScaledGridDoesNotDriftAsOutputDropsRows() async throws {
    let (surface, window) = try await readingAScaledGrid()
    defer { window.isHidden = true }
    let read = try firstShown(surface)
    let offset = surface.scroll.contentOffset.y
    for row in 1...300 { printRow(row, on: surface) }
    #expect(try firstShown(surface) == read)
    let line = cell(of: surface).height * surface.scroll.zoomScale
    #expect(abs(surface.scroll.contentOffset.y - (offset - 300 * line)) < 1)
  }

  /// A drag of less than a point between two rows dropped still adds up.
  @Test func aSlowDragThroughAFullHistoryMovesOnWhileOutputDropsRows() async throws {
    let (surface, window) = try await readingAScaledGrid()
    defer { window.isHidden = true }
    let scroll = surface.scroll
    let offset = scroll.contentOffset.y
    let step = 1 / window.screen.scale
    for row in 1...100 {
      scroll.contentOffset.y -= step
      printRow(row, on: surface)
    }
    let line = cell(of: surface).height * scroll.zoomScale
    #expect(abs(scroll.contentOffset.y - (offset - 100 * step - 100 * line)) < 1)
  }

  @Test func aPinchFarBackInTheHistoryKeepsTheRowsBeingRead() async throws {
    let (surface, window) = try await readingAScaledGrid()
    defer { window.isHidden = true }
    let scroll = surface.scroll
    let read = try firstShown(surface)
    let offset = scroll.contentOffset.y
    let fit = scroll.minimumZoomScale
    for scale in [fit * 1.01, fit * 1.5, fit * 1.2, fit] {
      scroll.zoomScale = scale
      #expect(try firstShown(surface) == read)
    }
    #expect(abs(scroll.contentOffset.y - offset) < 1)
    scroll.contentOffset.y -= cell(of: surface).height * scroll.zoomScale
    #expect(try firstShown(surface) == "Row 4998")
  }

  /// Typing returns the engine to its end: the surface's pan goes with it, so the next drag starts from there.
  @Test func typingWhileReadingTheHistoryTakesThePanToTheEnd() async throws {
    let (surface, window) = try await readingAScaledGrid()
    defer { window.isHidden = true }
    let scroll = surface.scroll
    surface.engine.insertText("a")
    surface.engine.layoutIfNeeded()
    let end = TerminalStream.scrollbackRows
    #expect(surface.engine.firstShownRow == end)
    #expect(abs(scroll.contentOffset.y - (scroll.contentSize.height - scroll.bounds.height)) < 1)
    #expect(abs(surface.canvas.frame.origin.y) < 0.5)
    scroll.contentOffset.y = -cell(of: surface).height * scroll.zoomScale
    #expect(surface.engine.firstShownRow == end - 1)
  }

  /// Another client widening the terminal joins its wrapped rows: fewer rows of history are not rows dropped, which
  /// would send the pan further back.
  @Test func wrappedRowsJoinedByAWiderGridDoNotSendThePanFurtherBack() async throws {
    let surface = surface(cols: 40, rows: 10)
    surface.frame.size = CGSize(width: 900, height: 100)
    surface.layoutIfNeeded()
    let window = try mount(surface)
    defer { window.isHidden = true }
    let wrapped = String(repeating: "x", count: 60)
    surface.feed(Data(Array(repeating: wrapped, count: 1000).joined(separator: "\r\n").utf8), settled: false)
    let scroll = surface.scroll
    let line = cell(of: surface).height
    #expect(scroll.zoomScale == 1)
    await eventually { scroll.contentInset.top >= 1990 * line - 0.5 }
    scroll.contentOffset.y = -200 * line
    surface.layOut(cols: 80, rows: 10)
    surface.layoutIfNeeded()
    #expect(scroll.zoomScale == 1)
    // SwiftTerm leaves the line the cursor is on wrapped.
    #expect(abs(scroll.contentInset.top - 991 * line) < 1)
    #expect(scroll.contentOffset.y > -201 * line)
    #expect(surface.engine.firstShownRow >= 790)
  }

  @Test func aRowCountChangePreservesAnExplicitPinchZoom() {
    let surface = surface(cols: 120, rows: 36)
    let scroll = surface.scroll
    scroll.zoomScale = 0.75
    surface.scrollViewDidEndZooming(scroll, with: surface.canvas, atScale: scroll.zoomScale)
    resize(surface, height: 150)
    surface.layOut(cols: 120, rows: 24)
    #expect(abs(scroll.zoomScale - 0.75) < 0.001)
    #expect(!surface.engine.isScrollEnabled)
    #expect(scroll.contentSize.width > surface.bounds.width)
  }

  @Test func readingEarlierRowsKeepsTheirPositionAndReturningToTheEndResumesFollowing() {
    let surface = surface(cols: 40, rows: 36)
    let scroll = surface.scroll
    resize(surface, height: 240)
    scroll.contentOffset.y = 80
    resize(surface, height: 150)
    #expect(abs(scroll.contentOffset.y - 80) < 0.5)
    scroll.contentOffset.y = scroll.contentSize.height - scroll.bounds.height
    resize(surface, height: 100)
    #expect(abs(scroll.contentOffset.y + 100 - scroll.contentSize.height) < 0.5)
    surface.layOut(cols: 40, rows: 4)
    #expect(scroll.contentOffset.y == 0)
    #expect(scroll.zoomScale == 1)
  }
}

/// In the app lock gate's suite, which is serialized: the gates on the scene hear the notification this posts.
extension AppLockGateTests {
  /// A surface reports no grid while its scene is inactive, so it lays out again as the scene is active.
  @Test func aSceneBecomingActiveLaysATerminalOutToReportItsGrid() throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    try #require(scene.activationState == .foregroundActive)
    let window = UIWindow(windowScene: scene)
    window.rootViewController = UIViewController()
    let surface = TerminalSurface(frame: CGRect(x: 0, y: 0, width: 390, height: 700))
    window.rootViewController?.view.addSubview(surface)
    window.isHidden = false
    defer { window.isHidden = true }
    // Never attached, so it lays the surface out at whatever grid it is told of.
    let stream = TerminalStream(target: "s1", open: { _, _ in throw CancellationError() })
    surface.stream = stream
    surface.layoutIfNeeded()
    let fitting = surface.engine.terminalDimensions.rows

    stream.setGrid(TerminalGrid(cols: 20, rows: 5))
    surface.layoutIfNeeded()
    // Nothing has asked the surface to lay out again.
    #expect(surface.engine.terminalDimensions.rows == 5)
    NotificationCenter.default.post(name: UIScene.didActivateNotification, object: scene)
    surface.layoutIfNeeded()
    #expect(surface.engine.terminalDimensions.rows == fitting)
    #expect(surface.stream === stream)
  }
}
