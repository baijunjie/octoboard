#if os(iOS)
  import Observation
  import OctoboardClient
  import SwiftTerm
  import UIKit
  import UniformTypeIdentifiers

  /// The terminal's colours: the desktop window's two palettes (`packages/ui/src/terminal/xtermThemes.ts`), one per
  /// appearance, each with ANSI colours checked for contrast against its own background.
  struct TerminalPalette {
    var foreground: String
    var background: String
    var cursor: String
    var selection: String
    var ansi: [String]

    static let dark = TerminalPalette(
      foreground: "#e4e4e6", background: "#1e1f22", cursor: "#808080", selection: "#3a3b40",
      ansi: [
        "#45474d", "#e06c75", "#98c379", "#d19a66", "#61afef", "#c678dd", "#56b6c2", "#c9ccd1",
        "#767b87", "#ef7983", "#a9d68c", "#e0ad7d", "#7ec1f5", "#d892e8", "#6fcdda", "#ffffff",
      ])
    static let light = TerminalPalette(
      foreground: "#383a42", background: "#fafafa", cursor: "#808080", selection: "#d4d6db",
      ansi: [
        "#383a42", "#d6265a", "#1d7a2e", "#986801", "#2765c4", "#a325ac", "#0b7285", "#6e7076",
        "#8a8d93", "#e4335f", "#2a9d3f", "#b6861a", "#3d7fe0", "#c13ecb", "#1596ab", "#1b1c1f",
      ])

    /// The background of the palette in use, for what continues the terminal around it.
    static let surface = UIColor { traits in
      let palette: TerminalPalette = traits.userInterfaceStyle == .dark ? .dark : .light
      return TerminalPalette.color(palette.background)
    }

    static func hex(_ value: String) -> (red: UInt16, green: UInt16, blue: UInt16) {
      let number = UInt32(value.dropFirst(), radix: 16) ?? 0
      return (UInt16((number >> 16) & 0xff), UInt16((number >> 8) & 0xff), UInt16(number & 0xff))
    }

    static func color(_ value: String) -> UIColor {
      let (red, green, blue) = hex(value)
      return UIColor(red: CGFloat(red) / 255, green: CGFloat(green) / 255, blue: CGFloat(blue) / 255, alpha: 1)
    }
  }

  /// SwiftTerm's view, kept behind `TerminalSurface`: what the emulator answers while parsing goes to the stream as an
  /// answer, an image pasted with no text goes to the surface's image handler.
  final class EngineView: TerminalView {
    weak var stream: TerminalStream?
    /// Takes an image the person pastes with no text, as the pasteboard holds it; nil for a terminal that takes no
    /// image (a shell's).
    var onPasteImage: ((Data) -> Void)?
    /// Runs on each layout pass, which a scroll is too: the links follow the rows shown.
    var onLayout: (() -> Void)?
    /// The editing menu's Quote, offered while text is selected: its title and what takes the selection. Nil for a
    /// terminal that offers none (a shell's).
    var quote: (title: String, take: (String) -> Void)?
    /// Whether the program asked for mouse clicks. SwiftTerm then spends a tap on an unfocused terminal only on the
    /// click, so the surface raises the keyboard itself after it.
    private(set) var programTakesClicks = false
    /// The emulator behind the view, which the view keeps to itself and hands only to its callbacks.
    private nonisolated let emulator = Emulator()

    var focusChanged: (() -> Void)?

    override func becomeFirstResponder() -> Bool {
      let accepted = super.becomeFirstResponder()
      if accepted { focusChanged?() }
      return accepted
    }

    override func resignFirstResponder() -> Bool {
      let accepted = super.resignFirstResponder()
      if accepted { focusChanged?() }
      return accepted
    }

    nonisolated override func mouseModeChanged(source: Terminal) {
      super.mouseModeChanged(source: source)
      let takesClicks = source.mouseMode.sendButtonPress()
      if Thread.isMainThread {
        MainActor.assumeIsolated { programTakesClicks = takesClicks }
      } else {
        DispatchQueue.main.async { [weak self] in self?.programTakesClicks = takesClicks }
      }
    }

    // Runs as the surface first gives the view its font, which resets the emulator: so it is held before any output.
    nonisolated override func showCursor(source: Terminal) {
      super.showCursor(source: source)
      emulator.take(source)
    }

    /// The address of the OSC 8 hyperlink in each cell of the screen's rows `rows` (0-based), nil for a cell with none:
    /// SwiftTerm's own tap opens one only under a hovering pointer, which a finger has not.
    func hyperlinks(rows: Range<Int>, cols: Range<Int>) -> [[String?]] {
      guard let terminal = emulator.terminal else { return rows.map { _ in cols.map { _ in nil } } }
      return terminal.terminalLock.withLock {
        rows.map { row in
          cols.map { terminal.link(at: .screen(Position(col: $0, row: row)), mode: .explicitOnly) }
        }
      }
    }

    /// Where the first row on screen stands in the scrolled content, in rows. A snapshot numbers its rows from the first
    /// one ever printed, so once the scrollback is full and drops its oldest, that number is further on than the place.
    var firstShownRow: Int {
      guard let terminal = emulator.terminal else { return 0 }
      return terminal.terminalLock.withLock { terminal.getTopVisibleRow() }
    }

    /// The row numbered `number` as a snapshot numbers them, counted from the first one ever printed; nil for one the
    /// scrollback has dropped or not printed yet.
    func row(_ number: Int) -> TerminalRow? {
      guard let terminal = emulator.terminal else { return nil }
      return terminal.terminalLock.withLock {
        guard let line = terminal.getScrollInvariantLine(row: number) else { return nil }
        let cells = (0..<min(terminal.cols, line.count)).map { col in
          let cell = line[col]
          return TerminalRow.cellText(cell.getText(), width: Int(cell.width))
        }
        return TerminalRow(cells: cells, wrapped: line.isWrapped)
      }
    }

    // The editing menu is the system's: Quote joins Copy, Paste and Select all there while text is selected.
    override func buildMenu(with builder: any UIMenuBuilder) {
      super.buildMenu(with: builder)
      guard builder.system == .context, let quote, hasActiveSelection else { return }
      let action = UIAction(title: quote.title, image: LucideIcon.textQuote.uiImage) { [weak self] _ in
        self?.quoteSelection()
      }
      builder.insertChild(UIMenu(options: .displayInline, children: [action]), atEndOfMenu: .standardEdit)
    }

    /// Hands the selection to Quote and clears it, as Copy does.
    private func quoteSelection() {
      guard let quote, let text = getSelection(), !text.isEmpty else { return }
      clearSelection()
      quote.take(text)
    }

    // Output can grow the scrollback without moving the row being read. Synchronize the
    // history range on the next layout, outside SwiftTerm's buffer lock.
    override var contentSize: CGSize {
      didSet {
        if oldValue.height != contentSize.height { setNeedsLayout() }
      }
    }

    nonisolated override func selectionChanged(source: Terminal) {
      super.selectionChanged(source: source)
      DispatchQueue.main.async { [weak self] in self?.setNeedsLayout() }
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      onLayout?()
    }

    // The emulator's answers to the program (and the reports it sends by itself) come here rather than through the
    // view delegate's `send`, which carries what the person typed. While a feed runs they are answers; the stream
    // tells the two apart by whether one runs.
    nonisolated override func send(source: Terminal, data: ArraySlice<UInt8>) {
      let bytes = Data(data)
      if Thread.isMainThread {
        MainActor.assumeIsolated { stream?.answered(bytes) }
      } else {
        DispatchQueue.main.async { [weak self] in self?.stream?.answered(bytes) }
      }
    }

    override func paste(_ sender: Any?) {
      let board = PasteClipboard.board
      // The image in its own format where the daemon takes it, so it is not re-encoded on the way.
      if let onPasteImage, !board.hasStrings,
        let type = ImageConversion.pasteboardType(
          among: board.types, isImage: { UTType($0)?.conforms(to: .image) == true }),
        let data = board.data(forPasteboardType: type)
      {
        onPasteImage(data)
        return
      }
      super.paste(sender)
    }
  }

  /// Holds the emulator a view's callbacks hand over, which run on whichever thread feeds it.
  private final class Emulator: @unchecked Sendable {
    private let lock = NSLock()
    private weak var held: Terminal?

    var terminal: Terminal? { lock.withLock { held } }

    func take(_ terminal: Terminal) { lock.withLock { held = terminal } }
  }

  /// The terminal's surface, the `TerminalEngine` a stream draws into: SwiftTerm's view inside a zooming scroll view.
  /// The engine is laid out at the size the stream says (the daemon's, while watching), drawn at the client-held font
  /// size; a terminal wider than the surface is scaled to fit and can be zoomed into and scrolled. The
  /// surface reports the grid it fits at that font (the phone's grid, which taking over asks for) and the display it
  /// draws with.
  final class TerminalSurface: UIView, TerminalEngine, UIScrollViewDelegate, TerminalViewDelegate {
    private let fade = NativeScrollEdgeFade()
    let scroll = UIScrollView()
    let canvas = UIView()
    let engine: EngineView

    @Observable final class ShortcutMode {
      var flags: KittyKeyboardFlags = []
    }
    let shortcutMode = ShortcutMode()

    weak var stream: TerminalStream? {
      didSet {
        if oldValue !== stream, oldValue?.engine === self { oldValue?.engine = nil }
        engine.stream = stream
        bindMountedEngine()
      }
    }
    /// Opens a web address the person tapped.
    var openURL: ((URL) -> Void)?
    private(set) var fontSize: CGFloat = 15
    private var grid = TerminalGrid(cols: 80, rows: 24)
    private var palette = TerminalPalette.dark
    /// Settled feeds whose copies may still arrive: SwiftTerm hands an OSC 52 copy to the main queue, so a marker
    /// queued after each settled feed tells its copies from later ones.
    private var settledFeeds = 0
    private var userZoomed = false
    /// The underlines of the links on screen, over the rows shown.
    private let linkOverlay = LinkOverlay()
    private var linksScheduled = false
    /// The rows on screen as one element for VoiceOver (and UI tests), labelled by the view showing the terminal.
    private lazy var screenElement = TerminalScreenElement(surface: self)
    /// The links on screen, one element each, after the rows: VoiceOver reaches and opens each one, and a UI test
    /// can tell text has become a link.
    private var linkElements = ShownTerminalLinkElements<LinkElement>()

    override init(frame: CGRect) {
      engine = EngineView(
        frame: CGRect(x: 0, y: 0, width: 320, height: 240),
        options: TerminalOptions(scrollback: TerminalStream.scrollbackRows))
      super.init(frame: frame)
      engine.terminalDelegate = self
      engine.optionAsMetaKey = true
      engine.minimumContrastRatio = 4.5
      engine.inputAccessoryView = nil
      engine.font = Self.font(fontSize)
      NativeScrollEdgeFade.replaceNativeEffects(in: scroll)
      NativeScrollEdgeFade.replaceNativeEffects(in: engine)
      scroll.delegate = self
      scroll.bouncesZoom = true
      scroll.showsHorizontalScrollIndicator = true
      scroll.contentInsetAdjustmentBehavior = .never
      scroll.addSubview(canvas)
      canvas.addSubview(engine)
      addSubview(scroll)
      let press = UITapGestureRecognizer(target: self, action: #selector(pressed))
      press.cancelsTouchesInView = false
      press.delegate = self
      engine.addGestureRecognizer(press)
      // Recognised with the engine's own single tap, once the engine's double tap has failed: raising the keyboard
      // after the engine's click depends on it.
      let focusTap = UITapGestureRecognizer(target: self, action: #selector(tappedToFocus))
      focusTap.cancelsTouchesInView = false
      focusTap.delegate = self
      let double = engine.gestureRecognizers?.first {
        ($0 as? UITapGestureRecognizer)?.numberOfTapsRequired == 2
      }
      assert(double != nil, "SwiftTerm's view has no double tap to wait for")
      if let double { focusTap.require(toFail: double) }
      engine.addGestureRecognizer(focusTap)
      self.focusTap = focusTap
      let linkTap = UITapGestureRecognizer(target: self, action: #selector(tappedLink(_:)))
      linkTap.delegate = self
      engine.addGestureRecognizer(linkTap)
      self.linkTap = linkTap
      // The surface around a grid scaled to fit (a terminal held at another client's size, or one not yet sized to
      // this view) is no part of the engine: a tap there takes the input as a tap on the screen does.
      let besideTap = UITapGestureRecognizer(target: self, action: #selector(tappedBeside))
      besideTap.delegate = self
      scroll.addGestureRecognizer(besideTap)
      self.besideTap = besideTap
      engine.addSubview(linkOverlay)
      engine.onLayout = { [weak self] in
        self?.updateHistory()
        self?.placeLinkOverlay()
        self?.followShownRows()
        self?.updateFade()
      }
      applyPalette()
    }

    private weak var linkTap: UITapGestureRecognizer?
    private weak var focusTap: UITapGestureRecognizer?
    /// Whether the engine opened a web link since the tap began: a tap on one only opens it.
    private var openedWebLink = false
    private weak var besideTap: UITapGestureRecognizer?

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    static func font(_ size: CGFloat) -> UIFont {
      UIFont.monospacedSystemFont(ofSize: size, weight: .regular)
    }

    // A pushed panel temporarily removes the session from its window. Its mounted engine still owns
    // the stream until SwiftUI dismantles the surface, so returning does not replay the terminal.
    var coveredByPanel = false

    override func didMoveToWindow() {
      super.didMoveToWindow()
      let center = NotificationCenter.default
      center.removeObserver(self, name: UIScene.didActivateNotification, object: nil)
      if let window {
        center.addObserver(
          self, selector: #selector(sceneActivated), name: UIScene.didActivateNotification, object: window.windowScene)
        bindMountedEngine()
      } else if !coveredByPanel, stream?.engine === self {
        stream?.engine = nil
      }
    }

    /// SwiftUI can create a surface to measure it without ever mounting it. Only a mounted surface owns the stream.
    private func bindMountedEngine() {
      guard window != nil, let stream, stream.engine !== self else { return }
      stream.engine = self
      stream.onCopy = { copyToPasteboard($0) }
      stream.engineReplaced()
      setNeedsLayout()
    }

    // MARK: TerminalEngine

    func feed(_ data: Data, settled: Bool) {
      if settled { settledFeeds += 1 }
      engine.feed(byteArray: ArraySlice(data))
      let flags = engine.keyboardEnhancementFlags
      if shortcutMode.flags != flags { shortcutMode.flags = flags }
      scheduleLinks()
      if settled { DispatchQueue.main.async { [weak self] in self?.settledFeeds -= 1 } }
    }

    func layOut(cols: Int, rows: Int) {
      let next = TerminalGrid(cols: cols, rows: rows)
      guard next != grid else { return }
      if next.cols != grid.cols { userZoomed = false }
      grid = next
      placeEngine()
    }

    func paste(_ text: String) {
      engine.pasteText(text)
    }

    func linksChanged() {
      scheduleLinks()
    }

    // MARK: Links

    /// Reads the links on screen again once the output, the scroll or an answer has settled for a moment.
    private func scheduleLinks() {
      guard !linksScheduled else { return }
      linksScheduled = true
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
        guard let self else { return }
        linksScheduled = false
        updateFade()
        drawLinks()
      }
    }

    /// Reads the links again when the engine shows other rows than they were drawn for: scrolled by a finger, it reports
    /// no scroll to its delegate.
    private func followShownRows() {
      if engine.firstShownRow != linkOverlay.place { scheduleLinks() }
    }

    /// The rows the engine shows, as the link finder reads them: 1-based lines counted from the first one printed, those
    /// the scrollback has dropped included, and the line at the top of the screen. A row around those shown, which a
    /// line, a table or an address can run onto, is read as the finder asks for it: copying all the rows down to the
    /// live screen would hold the main thread far back in a long history.
    private func readRows() -> (rowAt: (Int) -> TerminalRow?, top: Int, height: Int)? {
      guard let viewport = engine.terminalContentSnapshot(region: .viewport) else { return nil }
      var shown: [Int: TerminalRow] = [:]
      for row in viewport.rows {
        let cells = row.cells.map { cell in TerminalRow.cellText(cell.text, width: Int(cell.width)) }
        shown[row.absoluteRow + 1] = TerminalRow(cells: cells, wrapped: row.isWrapped)
      }
      let rowAt = { [engine] line in shown[line] ?? engine.row(line - 1) }
      return (rowAt, viewport.capturedRange.lowerBound + 1, viewport.rows.count)
    }

    private func drawLinks() {
      let read = readRows()
      let shown = read.map { links(on: $0) } ?? []
      linkOverlay.update(
        segments: ShownTerminalLink.segments(of: shown), top: read?.top ?? 1, place: engine.firstShownRow,
        cell: cell)
      placeLinkOverlay()
      exposeLinks(shown)
    }

    /// The links on the rows shown, as they are drawn and as a tap opens them: OSC 8 hyperlinks, then web addresses in
    /// the text, then the paths the daemon found.
    private func links(on read: (rowAt: (Int) -> TerminalRow?, top: Int, height: Int)) -> [ShownTerminalLink] {
      guard read.height > 0 else { return [] }
      let rowAt = read.rowAt
      let last = read.top + read.height - 1
      let cols = engine.terminalDimensions.cols
      let addresses = engine.hyperlinks(rows: 0..<read.height, cols: 0..<cols)
      let hyperlinks = WebLinks.hyperlinks(from: read.top, to: last, cols: cols) { y, col in
        addresses[y - read.top][col]
      }
      return ShownTerminalLink.layered([
        ShownTerminalLink.web(hyperlinks, rowAt, from: read.top, to: last),
        ShownTerminalLink.web(WebLinks.matches(rowAt, from: read.top, to: last), rowAt, from: read.top, to: last),
        stream?.pathLinks?.links(rowAt, from: read.top, to: last) ?? [],
      ])
    }

    /// Keeps one accessibility element per link on screen, a link still shown keeping its own, so VoiceOver's focus
    /// stays on it; VoiceOver is told when links come or go.
    private func exposeLinks(_ shown: [ShownTerminalLink]) {
      let changed = linkElements.update(
        shown, make: { LinkElement(link: $0, surface: self) }, refresh: { $0.link = $1 })
      if changed, UIAccessibility.isVoiceOverRunning {
        UIAccessibility.post(notification: .layoutChanged, argument: nil)
      }
    }

    /// Where a link's cells stand on screen, one rectangle per row it covers.
    private func screenRects(of link: ShownTerminalLink) -> [CGRect] {
      link.segments.map { UIAccessibility.convertToScreenCoordinates(linkOverlay.rect(of: $0), in: linkOverlay) }
    }

    /// Where a link's cells stand on screen, for its accessibility element: the rows it covers, from its first cell
    /// to its last.
    fileprivate func screenFrame(of link: ShownTerminalLink) -> CGRect {
      let rects = screenRects(of: link)
      guard let first = rects.first else { return .zero }
      return rects.dropFirst().reduce(first) { $0.union($1) }
    }

    /// Opens a link VoiceOver activated, as a tap on it does.
    fileprivate func open(_ link: ShownTerminalLink) {
      open(link.target)
    }

    private func open(_ target: TerminalLinkTarget) {
      switch target {
      case .path(let path): stream?.pathLinks?.open?(path)
      case .web(let url): openURL?(url)
      }
    }

    /// Lays the overlay over the rows it was drawn for, at their place in the content: the engine is a little taller than
    /// its rows, so its scroll offset does not fall on the top of one.
    private func placeLinkOverlay() {
      let frame = CGRect(origin: CGPoint(x: 0, y: linkOverlay.offset), size: engine.bounds.size)
      if linkOverlay.frame != frame { linkOverlay.frame = frame }
      engine.bringSubviewToFront(linkOverlay)
    }

    /// The link under a point of the engine.
    func linkTarget(at point: CGPoint) -> TerminalLinkTarget? {
      guard let read = readRows() else { return nil }
      let cell = cell
      let y = read.top + Int(floor(point.y / cell.height)) - engine.firstShownRow
      let col = Int(floor(point.x / cell.width))
      return links(on: read).first { $0.covers(y: y, col: col) }?.target
    }

    @objc private func tappedLink(_ recognizer: UITapGestureRecognizer) {
      guard let target = linkTarget(at: recognizer.location(in: engine)) else { return }
      open(target)
    }

    // MARK: Appearance

    func setFontSize(_ size: CGFloat) {
      guard size != fontSize else { return }
      fontSize = size
      engine.font = Self.font(size)
      placeEngine()
      reportGrid()
      reportDisplay()
    }

    func setDark(_ dark: Bool) {
      let next = dark ? TerminalPalette.dark : TerminalPalette.light
      guard next.background != palette.background else { return }
      palette = next
      applyPalette()
      reportDisplay()
    }

    private func applyPalette() {
      engine.installColors(
        palette.ansi.map {
          let (red, green, blue) = TerminalPalette.hex($0)
          return SwiftTerm.Color(red: red * 257, green: green * 257, blue: blue * 257)
        })
      engine.nativeForegroundColor = TerminalPalette.color(palette.foreground)
      engine.nativeBackgroundColor = TerminalPalette.color(palette.background)
      engine.caretColor = TerminalPalette.color(palette.cursor)
      engine.selectedTextBackgroundColor = TerminalPalette.color(palette.selection)
      backgroundColor = TerminalPalette.color(palette.background)
      scroll.backgroundColor = backgroundColor
    }

    // MARK: Layout

    /// A cell's size at the font drawn with, read back from the engine's own measure.
    private var cell: CGSize {
      let dimensions = engine.terminalDimensions
      let frame = engine.getOptimalFrameSize()
      guard dimensions.cols > 0, dimensions.rows > 0, frame.width > 0 else { return CGSize(width: 9, height: 18) }
      return CGSize(width: frame.width / CGFloat(dimensions.cols), height: frame.height / CGFloat(dimensions.rows))
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      placeEngine()
      reportGrid()
      reportDisplay()
    }

    /// Sizes the engine for the grid at the font drawn with (a little over, so its own rounding down lands on the
    /// grid), and fits it to the surface.
    private func placeEngine() {
      let cell = cell
      let size = CGSize(
        width: CGFloat(grid.cols) * cell.width + cell.width / 4,
        height: CGFloat(grid.rows) * cell.height + cell.height / 4)
      // Capture the old viewport before UIKit clamps its offset on expansion. A shorter viewport
      // follows the last line only when both the live screen and SwiftTerm's history were at the end.
      let offset = scroll.contentOffset
      let scale = scroll.zoomScale
      let atBottom = offset.y + scroll.bounds.height >= scroll.contentSize.height - 0.5
      let atTail = engine.contentOffset.y + engine.bounds.height >= engine.contentSize.height - 0.5
      placing = true
      defer {
        placing = false
        updateScrolling()
      }
      scroll.frame = bounds
      if engine.bounds.size != size || canvas.bounds.size != size {
        scroll.zoomScale = 1
        engine.frame = CGRect(origin: .zero, size: size)
        canvas.frame = CGRect(origin: .zero, size: size)
        engine.layoutIfNeeded()
        // The engine has resized its grid: other rows can be shown, as when the keyboard comes up, or the same text at
        // other cells. It reports no scroll for that, and what was drawn is wrong until the links are read again.
        drawLinks()
        scroll.contentSize = size
      }
      guard bounds.width > 0, bounds.height > 0 else { return }
      // The daemon can keep its row count while watching or while a resize is in flight.
      // Let those rows scroll vertically without changing the width of a character.
      let fit = min(1, bounds.width / size.width)
      scroll.minimumZoomScale = fit
      scroll.maximumZoomScale = 1
      let zoom = userZoomed ? min(max(scale, fit), 1) : fit
      scroll.zoomScale = zoom
      let bottom = max(0, scroll.contentSize.height - bounds.height)
      let right = max(0, scroll.contentSize.width - bounds.width)
      scroll.contentOffset = CGPoint(
        x: min(right, max(0, offset.x * zoom / scale)),
        y: atBottom && atTail ? bottom : min(bottom, max(-scroll.contentInset.top, offset.y * zoom / scale)))
    }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
      updateScrolling()
    }

    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
      userZoomed = scale > scrollView.minimumZoomScale + 0.001
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { canvas }

    private var placing = false
    private var historyRows = 0
    /// How many rows above the live grid the canvas stands, and the engine shows from.
    private var rowsBehind = 0
    /// The zoom the history was laid out at.
    private var historyZoom: CGFloat = 1
    /// What UIKit's rounding to display pixels took off the pan as it last followed the engine.
    private var panRemainder: CGFloat = 0

    /// Use a single pan for the visible grid and history whenever the grid overflows.
    /// Otherwise SwiftTerm handles its own scrollback. Pinch zoom keeps the usual canvas pan.
    private func updateScrolling() {
      guard !placing else { return }
      let fit = scroll.zoomScale <= scroll.minimumZoomScale + 0.001
      engine.isScrollEnabled = fit && scroll.contentSize.height <= scroll.bounds.height + 0.5
      updateHistory()
      placeHistory()
      updateFade()
    }

    /// Negative offsets are history, zero is the top of the live grid. Extend the pan range
    /// above the canvas without allocating a view the size of the entire buffer.
    private func updateHistory() {
      guard !placing, !engine.isScrollEnabled || historyRows > 0 else { return }
      let zoom = scroll.zoomScale
      let combined = !engine.isScrollEnabled && zoom <= scroll.minimumZoomScale + 0.001
      let height = cell.height
      let rows = combined ? max(0, Int((engine.contentSize.height / height).rounded()) - grid.rows) : 0
      followEngine(rangeKept: rows == historyRows)
      let inset = CGFloat(rows) * height * zoom
      guard rows != historyRows || scroll.contentInset.top != inset else {
        historyZoom = zoom
        placeHistory()
        return
      }
      placing = true
      historyZoom = zoom
      historyRows = rows
      scroll.contentInset.top = inset
      if rows == 0 {
        rowsBehind = 0
        canvas.frame.origin.y = 0
        scroll.contentOffset.y = max(0, scroll.contentOffset.y)
      } else if engine.contentOffset.y + engine.bounds.height < engine.contentSize.height - 0.5 {
        scroll.contentOffset.y = max(-inset, engine.contentOffset.y * zoom - inset)
      }
      placing = false
      placeHistory()
    }

    /// Moves the pan with the engine where that moved by itself, or the pan's next move would show other rows: once the
    /// history is full, output drops its oldest rows without changing the pan range, and SwiftTerm moves the row being
    /// read up with its text; typing returns it to its end. Under another range (`rangeKept` false), as after a resize,
    /// the row alone does not tell rows dropped.
    private func followEngine(rangeKept: Bool = true) {
      guard !placing, historyRows > 0, rowsBehind > 0, scroll.zoomScale == historyZoom else { return }
      let row = engine.firstShownRow
      let dropped = historyRows - rowsBehind - row
      let offset: CGFloat
      if row >= historyRows {
        rowsBehind = 0
        offset = max(0, scroll.contentSize.height - scroll.bounds.height)
      } else if rangeKept, dropped > 0 {
        rowsBehind += dropped
        // With what rounding took off the last move, which would otherwise add up to rows.
        offset = max(
          -scroll.contentInset.top,
          scroll.contentOffset.y + panRemainder - CGFloat(dropped) * cell.height * historyZoom)
      } else {
        return
      }
      placing = true
      if rowsBehind == 0 { canvas.frame.origin.y = 0 }
      scroll.contentOffset.y = offset
      placing = false
      panRemainder = offset - scroll.contentOffset.y
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
      followEngine()
      placeHistory()
      updateFade()
    }

    private func updateFade() {
      guard !placing else { return }
      // When the grid fits, scrollback ends at the engine's last row, above any spare space.
      // Otherwise the outer pan owns the zoomed grid and its negative history offsets.
      let target: UIScrollView = engine.isScrollEnabled ? engine : scroll
      fade.clear(engine.isScrollEnabled ? scroll : engine)
      guard !engine.hasActiveSelection else {
        fade.clear(target)
        return
      }
      let caret = engine.convert(engine.caretFrame, to: target)
      fade.update(target, horizontal: engine.isScrollEnabled ? nil : scroll, vertical: target, protecting: [caret])
    }

    private func placeHistory() {
      // UIKit reports a zoom as a scroll first, with the history still laid out at the zoom before it.
      guard !placing, historyRows > 0, scroll.zoomScale == historyZoom else { return }
      let line = cell.height * scroll.zoomScale
      let behind = min(historyRows, max(0, Int(ceil((-scroll.contentOffset.y - 0.5) / line))))
      let origin = -CGFloat(behind) * line
      // UIKit rounds offsets to display pixels. Moving the canvas by whole rows leaves the
      // fractional distance to the pan and keeps links and taps on their original cells.
      guard behind != rowsBehind || abs(canvas.frame.origin.y - origin) > 0.5 else { return }
      rowsBehind = behind
      canvas.frame.origin.y = origin
      engine.scrollTo(row: historyRows - behind, notifyAccessibility: false)
    }

    @objc private func sceneActivated() {
      setNeedsLayout()
    }

    private func reportGrid() {
      guard let stream, stream.engine === self, bounds.width > 0, bounds.height > 0 else { return }
      // While the app is inactive the app lock's cover takes the keyboard, and the room that leaves is not a size to run
      // the program at. The layout as the scene is active again reports what holds then.
      if let scene = window?.windowScene, scene.activationState != .foregroundActive { return }
      let cell = cell
      // The engine is sized a quarter cell over its grid (`placeEngine`), which must still fit.
      stream.setGrid(
        TerminalGrid(
          cols: Int((bounds.width - cell.width / 4) / cell.width),
          rows: Int((bounds.height - cell.height / 4) / cell.height)))
    }

    private func reportDisplay() {
      guard let stream, stream.engine === self, let window else { return }
      let scale = window.screen.scale
      let cell = cell
      stream.setDisplay(
        TerminalDisplay(
          foreground: palette.foreground, background: palette.background, cursor: palette.cursor,
          cellWidth: Int((cell.width * scale).rounded()), cellHeight: Int((cell.height * scale).rounded())))
    }

    // MARK: Accessibility

    /// The terminal's element's label (`terminal.input`).
    var inputLabel: String? {
      get { screenElement.accessibilityLabel }
      set { screenElement.accessibilityLabel = newValue }
    }

    /// The surface holds the rows on screen as one element and each link as its own after it, rather than being
    /// one element itself, whose parts VoiceOver would not reach.
    override var isAccessibilityElement: Bool {
      get { false }
      set {}
    }

    override var accessibilityElements: [Any]? {
      get { accessibilityElementsHidden ? [] : [screenElement] + linkElements.elements }
      set {}
    }

    /// Touch exploration finds the link under the finger, on the cells it fills, and the rows anywhere else: the rows'
    /// element covers the links' too.
    override func accessibilityHitTest(_ point: CGPoint, event: UIEvent?) -> Any? {
      guard !accessibilityElementsHidden else { return nil }
      guard bounds.contains(point) else { return super.accessibilityHitTest(point, event: event) }
      let onScreen = UIAccessibility.convertToScreenCoordinates(CGRect(origin: point, size: .zero), in: self).origin
      let link = linkElements.elements.first { element in
        screenRects(of: element.link).contains { $0.contains(onScreen) }
      }
      return link ?? screenElement
    }

    /// Activating the rows does what a tap off a link does, and raises the keyboard.
    fileprivate func activateInput() {
      pressed()
      focus()
    }

    /// The rows on screen, top to bottom, for VoiceOver (and UI tests) to read: SwiftTerm draws its cells and exposes
    /// no text of its own.
    fileprivate var screenText: String? {
      guard let viewport = engine.terminalContentSnapshot(region: .viewport) else { return nil }
      return viewport.rows.map { row in
        var line = row.cells.map { cell in TerminalRow.cellText(cell.text, width: Int(cell.width)) }.joined()
        while line.last == " " { line.removeLast() }
        return line
      }
      .joined(separator: "\n")
    }

    /// A tap on the grid, as it ends (and the input taken by VoiceOver or by a tap beside the grid): the stream is told
    /// the person is here, and the tap has opened no web link yet.
    @objc private func pressed() {
      openedWebLink = false
      stream?.activate()
    }

    /// A tap on the grid of a program that takes clicks, while the keyboard is down: the engine then only sends the
    /// click. Like a click in the desktop window's terminal, the tap takes the input as well, but only after the
    /// engine's own single tap, recognised in the same pass, has reported the click where it was tapped: the keyboard
    /// shrinks the grid, which would move a click reported after it. A tap on a link only opens it, one the
    /// engine opens itself in that same pass (under a hovering pointer) too.
    @objc private func tappedToFocus() {
      DispatchQueue.main.async { [weak self] in
        guard let self, !openedWebLink else { return }
        focus()
      }
    }

    @objc private func tappedBeside() {
      activateInput()
    }

    // MARK: TerminalViewDelegate

    func sizeChanged(source: TerminalView, newCols: Int, newRows: Int) {}
    func setTerminalTitle(source: TerminalView, title: String) {}
    func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}
    func scrolled(source: TerminalView, position: Double) { scheduleLinks() }
    func bell(source: TerminalView) {}
    func iTermContent(source: TerminalView, content: ArraySlice<UInt8>) {}
    func rangeChanged(source: TerminalView, startY: Int, endY: Int) {}
    func clipboardRead(source: TerminalView) -> Data? { nil }

    func send(source: TerminalView, data: ArraySlice<UInt8>) {
      stream?.typed(Data(data))
    }

    func requestOpenLink(source: TerminalView, link: String, params: [String: String]) {
      openedWebLink = true
      guard let url = WebLinks.url(link) else { return }
      openURL?(url)
    }

    func clipboardCopy(source: TerminalView, content: Data) {
      guard settledFeeds == 0, let text = String(data: content, encoding: .utf8) else { return }
      stream?.programCopied(text)
    }

    func focus() {
      _ = engine.becomeFirstResponder()
    }
  }

  extension TerminalSurface: UIGestureRecognizerDelegate {
    func gestureRecognizer(
      _ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
    ) -> Bool {
      // A long press on a link selects text: the finger lifting after it must not open the link too.
      ![gestureRecognizer, other].contains { $0 === linkTap }
        || ![gestureRecognizer, other].contains { $0 is UILongPressGestureRecognizer }
    }

    /// A tap opens a link only on one; anywhere else on the grid it is the engine's (focus, a click for the
    /// program), and also raises the keyboard after the click where the program takes clicks (`focusTap`, not on a
    /// link); beside the grid it takes the input.
    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
      if gestureRecognizer === besideTap {
        return !engine.bounds.contains(gestureRecognizer.location(in: engine))
      }
      if gestureRecognizer === focusTap {
        return engine.programTakesClicks && !engine.isFirstResponder
          && linkTarget(at: gestureRecognizer.location(in: engine)) == nil
      }
      guard gestureRecognizer === linkTap else { return true }
      // With text selected, a tap clears the selection, wherever it lands.
      return !engine.hasActiveSelection && linkTarget(at: gestureRecognizer.location(in: engine)) != nil
    }

    /// The engine's own single tap waits for the link tap to fail, so a tap on a link neither raises the keyboard nor
    /// reaches the program.
    func gestureRecognizer(
      _ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
    ) -> Bool {
      guard gestureRecognizer === linkTap, let tap = other as? UITapGestureRecognizer else { return false }
      return tap.view === engine && tap.numberOfTapsRequired == 1 && tap.delegate !== self
    }
  }

  /// The underlines of the links on the rows shown, in the link colour, drawn over the text: SwiftTerm can mark only the
  /// links its own rules find, which are neither the desktop's nor the daemon's paths.
  final class LinkOverlay: UIView {
    private var segments: [LinkSegment] = []
    private var top = 1
    /// The row of the engine's content the first row drawn stands on.
    private(set) var place = 0
    private var cell = CGSize(width: 9, height: 18)

    override init(frame: CGRect) {
      super.init(frame: frame)
      isUserInteractionEnabled = false
      backgroundColor = .clear
      // Resized with the engine, as when the keyboard comes up, it would stretch what it drew off the rows.
      contentMode = .redraw
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    /// Draws `segments`, on rows of which the first shown is line `top` and stands `place` rows into the content.
    func update(segments: [LinkSegment], top: Int, place: Int, cell: CGSize) {
      self.place = place
      guard segments != self.segments || top != self.top || cell != self.cell else { return }
      self.segments = segments
      self.top = top
      self.cell = cell
      setNeedsDisplay()
    }

    override func tintColorDidChange() {
      super.tintColorDidChange()
      setNeedsDisplay()
    }

    /// Where the first of the rows drawn stands in the engine's content.
    var offset: CGFloat { CGFloat(place) * cell.height }

    /// The cells of a segment on the rows shown, in the overlay's space.
    func rect(of segment: LinkSegment) -> CGRect {
      CGRect(
        x: CGFloat(segment.col) * cell.width, y: CGFloat(segment.y - top) * cell.height,
        width: CGFloat(segment.width) * cell.width, height: cell.height)
    }

    override func draw(_ rect: CGRect) {
      guard let context = UIGraphicsGetCurrentContext() else { return }
      context.setFillColor(tintColor.cgColor)
      let thickness = max(1, cell.height / 14)
      for segment in segments {
        let cells = self.rect(of: segment)
        context.fill(CGRect(x: cells.minX, y: cells.maxY - thickness - 1, width: cells.width, height: thickness))
      }
    }
  }

  /// The terminal's rows on screen as one accessibility element, over the whole surface: activating it takes the
  /// terminal's input, which raises the keyboard, rather than tapping its centre, where a link may stand.
  final class TerminalScreenElement: UIAccessibilityElement {
    private weak var surface: TerminalSurface?

    init(surface: TerminalSurface) {
      self.surface = surface
      super.init(accessibilityContainer: surface)
    }

    override var accessibilityValue: String? {
      get { surface?.screenText }
      set {}
    }

    override var accessibilityFrameInContainerSpace: CGRect {
      get { surface?.bounds ?? .zero }
      set {}
    }

    override func accessibilityActivate() -> Bool {
      surface?.activateInput()
      return surface != nil
    }
  }

  /// A link on screen as an accessibility element: read as the text it shows, a link, over its cells; activating
  /// it opens it as a tap does. Kept while its link stays on screen, taking the link as each reading finds it.
  final class LinkElement: UIAccessibilityElement {
    var link: ShownTerminalLink {
      didSet { accessibilityLabel = link.text }
    }
    private weak var surface: TerminalSurface?

    init(link: ShownTerminalLink, surface: TerminalSurface) {
      self.link = link
      self.surface = surface
      super.init(accessibilityContainer: surface)
      accessibilityLabel = link.text
      accessibilityTraits = .link
    }

    override var accessibilityFrame: CGRect {
      get { surface?.screenFrame(of: link) ?? .zero }
      set {}
    }

    override func accessibilityActivate() -> Bool {
      surface?.open(link)
      return surface != nil
    }
  }

#endif
