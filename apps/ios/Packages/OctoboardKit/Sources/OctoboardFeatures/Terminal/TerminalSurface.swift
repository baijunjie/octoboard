#if os(iOS)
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
    /// Runs on each layout pass, which a scroll is too: the path links follow the rows shown.
    var onLayout: (() -> Void)?
    /// The editing menu's Quote, offered while text is selected: its title and what takes the selection. Nil for a
    /// terminal that offers none (a shell's).
    var quote: (title: String, take: (String) -> Void)?
    /// Whether the program asked for mouse clicks. SwiftTerm then spends a tap on an unfocused terminal only on the
    /// click, so the surface raises the keyboard itself after it.
    private(set) var programTakesClicks = false

    nonisolated override func mouseModeChanged(source: Terminal) {
      super.mouseModeChanged(source: source)
      let takesClicks = source.mouseMode.sendButtonPress()
      if Thread.isMainThread {
        MainActor.assumeIsolated { programTakesClicks = takesClicks }
      } else {
        DispatchQueue.main.async { [weak self] in self?.programTakesClicks = takesClicks }
      }
    }

    // The editing menu is the system's: Quote joins Copy, Paste and Select all there while text is selected.
    override func buildMenu(with builder: any UIMenuBuilder) {
      super.buildMenu(with: builder)
      guard builder.system == .context, let quote, hasActiveSelection else { return }
      let action = UIAction(title: quote.title, image: UIImage(systemName: "text.quote")) { [weak self] _ in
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
      let board = UIPasteboard.general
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

  /// The terminal's surface, the `TerminalEngine` a stream draws into: SwiftTerm's view inside a zooming scroll view.
  /// The engine is laid out at the size the stream says (the daemon's, while watching), drawn at the client-held font
  /// size; a terminal wider or taller than the surface is scaled to fit and can be zoomed into and scrolled. The
  /// surface reports the grid it fits at that font (the phone's grid, which taking over asks for) and the display it
  /// draws with.
  final class TerminalSurface: UIView, TerminalEngine, UIScrollViewDelegate, TerminalViewDelegate {
    let scroll = UIScrollView()
    let canvas = UIView()
    let engine: EngineView
    weak var stream: TerminalStream? {
      didSet { engine.stream = stream }
    }
    /// Opens a web address the person tapped.
    var openURL: ((URL) -> Void)?
    /// Turns the next letter typed into its control character (the accessory row's Control).
    var controlArmed = false {
      didSet { accessory.controlArmed = controlArmed }
    }

    private(set) var fontSize: CGFloat = 15
    private var grid = TerminalGrid(cols: 80, rows: 24)
    private var palette = TerminalPalette.dark
    /// Settled feeds whose copies may still arrive: SwiftTerm hands an OSC 52 copy to the main queue, so a marker
    /// queued after each settled feed tells its copies from later ones.
    private var settledFeeds = 0
    private var userZoomed = false
    private lazy var accessory = KeyAccessoryBar(surface: self)
    /// The underlines of the path links on screen, over the rows shown.
    private let linkOverlay = PathLinkOverlay()
    private var linksScheduled = false
    /// The rows on screen as one element for VoiceOver (and UI tests), labelled by the view showing the terminal.
    private lazy var screenElement = TerminalScreenElement(surface: self)
    /// The path links on screen, one element each, after the rows: VoiceOver reaches and opens each one, and a UI test
    /// can tell a path has become a link.
    private var linkElements = ShownPathLinkElements<PathLinkElement>()

    override init(frame: CGRect) {
      engine = EngineView(frame: CGRect(x: 0, y: 0, width: 320, height: 240))
      super.init(frame: frame)
      engine.terminalDelegate = self
      engine.optionAsMetaKey = true
      engine.minimumContrastRatio = 4.5
      engine.inputAccessoryView = accessory
      engine.font = Self.font(fontSize)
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
      linkOverlay.isUserInteractionEnabled = false
      linkOverlay.backgroundColor = .clear
      engine.addSubview(linkOverlay)
      engine.onLayout = { [weak self] in self?.placeLinkOverlay() }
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

    // MARK: TerminalEngine

    func feed(_ data: Data, settled: Bool) {
      if settled { settledFeeds += 1 }
      engine.feed(byteArray: ArraySlice(data))
      scheduleLinks()
      if settled { DispatchQueue.main.async { [weak self] in self?.settledFeeds -= 1 } }
    }

    func layOut(cols: Int, rows: Int) {
      let next = TerminalGrid(cols: cols, rows: rows)
      guard next != grid else { return }
      grid = next
      userZoomed = false
      placeEngine()
    }

    func paste(_ text: String) {
      engine.pasteText(text)
    }

    func linksChanged() {
      scheduleLinks()
    }

    // MARK: Path links

    /// Reads the links on screen again once the output, the scroll or an answer has settled for a moment.
    private func scheduleLinks() {
      guard !linksScheduled else { return }
      linksScheduled = true
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
        guard let self else { return }
        linksScheduled = false
        drawLinks()
      }
    }

    /// The rows the engine shows and those around them, as the link finder reads them: 1-based buffer lines counted
    /// from the top of the scrollback, and the line at the top of the screen.
    private func readRows() -> (rows: [Int: TerminalRow], top: Int, height: Int)? {
      guard let viewport = engine.terminalContentSnapshot(region: .viewport) else { return nil }
      let top = viewport.capturedRange.lowerBound
      var snapshot = viewport
      // The rows around those shown, so a line or a table that runs off the screen reads the same; the live screen
      // and what lies just above the rows shown. Scrolled far back, only the rows shown are read.
      let behind = viewport.liveTopRow - top
      if behind >= 0, behind <= 400,
        let around = engine.terminalContentSnapshot(region: .history(maximumScrollbackRows: behind + 60))
      {
        snapshot = around
      }
      var rows: [Int: TerminalRow] = [:]
      for row in snapshot.rows {
        let cells = row.cells.map { cell in TerminalRow.cellText(cell.text, width: Int(cell.width)) }
        rows[row.absoluteRow + 1] = TerminalRow(cells: cells, wrapped: row.isWrapped)
      }
      return (rows, top + 1, viewport.rows.count)
    }

    private func drawLinks() {
      guard let links = stream?.pathLinks, let read = readRows(), read.height > 0 else {
        linkOverlay.update(segments: [], top: 0, cell: cell, color: tintColor)
        exposeLinks([])
        return
      }
      let rows = read.rows
      let shown = links.links({ rows[$0] }, from: read.top, to: read.top + read.height - 1)
      linkOverlay.update(
        segments: TerminalPathLinks.segments(of: shown), top: read.top, cell: cell, color: tintColor)
      placeLinkOverlay()
      exposeLinks(shown)
    }

    /// Keeps one accessibility element per link on screen, a link still shown keeping its own, so VoiceOver's focus
    /// stays on it; VoiceOver is told when links come or go.
    private func exposeLinks(_ shown: [ShownPathLink]) {
      let changed = linkElements.update(
        shown, make: { PathLinkElement(link: $0, surface: self) }, refresh: { $0.link = $1 })
      if changed, UIAccessibility.isVoiceOverRunning {
        UIAccessibility.post(notification: .layoutChanged, argument: nil)
      }
    }

    /// Where a link's cells stand on screen, one rectangle per row it covers.
    private func screenRects(of link: ShownPathLink) -> [CGRect] {
      link.segments.map { UIAccessibility.convertToScreenCoordinates(linkOverlay.rect(of: $0), in: linkOverlay) }
    }

    /// Where a link's cells stand on screen, for its accessibility element: the rows it covers, from its first cell
    /// to its last.
    fileprivate func screenFrame(of link: ShownPathLink) -> CGRect {
      let rects = screenRects(of: link)
      guard let first = rects.first else { return .zero }
      return rects.dropFirst().reduce(first) { $0.union($1) }
    }

    /// Opens a link VoiceOver activated, as a tap on it does.
    fileprivate func open(_ link: ShownPathLink) {
      stream?.pathLinks?.open?(link.target)
    }

    /// Keeps the overlay over the rows shown, which move with the engine's own scroll.
    private func placeLinkOverlay() {
      let frame = CGRect(origin: CGPoint(x: 0, y: engine.contentOffset.y), size: engine.bounds.size)
      if linkOverlay.frame != frame { linkOverlay.frame = frame }
      engine.bringSubviewToFront(linkOverlay)
    }

    /// The path link under a point of the engine, if the daemon found one there.
    private func linkTarget(at point: CGPoint) -> PathLinkTarget? {
      guard let links = stream?.pathLinks, let read = readRows() else { return nil }
      let cell = cell
      let visibleRow = Int(floor((point.y - engine.contentOffset.y) / cell.height))
      let col = Int(floor(point.x / cell.width))
      guard visibleRow >= 0, visibleRow < read.height, col >= 0 else { return nil }
      let rows = read.rows
      return links.target({ rows[$0] }, y: read.top + visibleRow, col: col)
    }

    @objc private func tappedLink(_ recognizer: UITapGestureRecognizer) {
      guard let target = linkTarget(at: recognizer.location(in: engine)) else { return }
      stream?.pathLinks?.open?(target)
    }

    // MARK: Appearance

    func setFontSize(_ size: CGFloat) {
      guard size != fontSize else { return }
      fontSize = size
      engine.font = Self.font(size)
      placeEngine()
      reportGrid()
      reportDisplay()
      scheduleLinks()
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
      scroll.frame = bounds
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
      let scale = scroll.zoomScale
      scroll.zoomScale = 1
      engine.frame = CGRect(origin: .zero, size: size)
      canvas.frame = CGRect(origin: .zero, size: size)
      engine.layoutIfNeeded()
      scroll.contentSize = size
      guard bounds.width > 0, bounds.height > 0 else { return }
      let fit = min(1, bounds.width / size.width, bounds.height / size.height)
      scroll.minimumZoomScale = fit
      scroll.maximumZoomScale = max(1, fit)
      scroll.zoomScale = userZoomed ? min(max(scale, fit), 1) : fit
      updateScrolling()
    }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
      updateScrolling()
    }

    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
      userZoomed = scale > scrollView.minimumZoomScale + 0.001
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { canvas }

    /// Scaled to fit, a vertical pan scrolls the scrollback; zoomed in, it moves the zoomed screen.
    private func updateScrolling() {
      engine.isScrollEnabled = scroll.zoomScale <= scroll.minimumZoomScale + 0.001
    }

    private func reportGrid() {
      guard bounds.width > 0, bounds.height > 0 else { return }
      let cell = cell
      // The engine is sized a quarter cell over its grid (`placeEngine`), which must still fit.
      stream?.setGrid(
        TerminalGrid(
          cols: Int((bounds.width - cell.width / 4) / cell.width),
          rows: Int((bounds.height - cell.height / 4) / cell.height)))
    }

    private func reportDisplay() {
      let scale = window?.screen.scale ?? traitCollection.displayScale
      let cell = cell
      stream?.setDisplay(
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

    /// The surface holds the rows on screen as one element and each path link as its own after it, rather than being
    /// one element itself, whose parts VoiceOver would not reach.
    override var isAccessibilityElement: Bool {
      get { false }
      set {}
    }

    override var accessibilityElements: [Any]? {
      get { [screenElement] + linkElements.elements }
      set {}
    }

    /// Touch exploration finds the link under the finger, on the cells it fills, and the rows anywhere else: the rows'
    /// element covers the links' too.
    override func accessibilityHitTest(_ point: CGPoint, event: UIEvent?) -> Any? {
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
    /// shrinks the grid, which would move a click reported after it. A tap on a web link (which the engine opens in that
    /// same pass) or a path link only opens it.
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

    /// What the person typed: the accessory row's Control turns the next letter into its control character.
    func send(source: TerminalView, data: ArraySlice<UInt8>) {
      var bytes = Data(data)
      if controlArmed, bytes.count == 1, let control = Self.control(bytes[bytes.startIndex]) {
        bytes = Data([control])
        controlArmed = false
      }
      stream?.typed(bytes)
    }

    func requestOpenLink(source: TerminalView, link: String, params: [String: String]) {
      openedWebLink = true
      guard let url = URL(string: link), let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme)
      else { return }
      openURL?(url)
    }

    func clipboardCopy(source: TerminalView, content: Data) {
      guard settledFeeds == 0, let text = String(data: content, encoding: .utf8) else { return }
      stream?.programCopied(text)
    }

    /// The control character of a letter or one of `@[\]^_?`, as a terminal's Control key makes it.
    static func control(_ byte: UInt8) -> UInt8? {
      switch byte {
      case UInt8(ascii: "a")...UInt8(ascii: "z"): byte - 0x60
      case UInt8(ascii: "@")...UInt8(ascii: "_"): byte - 0x40
      case UInt8(ascii: "?"): 0x7f
      case UInt8(ascii: " "): 0
      default: nil
      }
    }

    // MARK: The accessory row

    func sendKey(_ key: KeyAccessoryBar.Key) {
      switch key {
      case .escape: stream?.typed(Data([0x1b]))
      case .tab: stream?.typed(Data([0x09]))
      case .control: controlArmed.toggle()
      case .up: engine.sendKeyUp()
      case .down: engine.sendKeyDown()
      case .left: engine.sendKeyLeft()
      case .right: engine.sendKeyRight()
      case .hideKeyboard: _ = engine.resignFirstResponder()
      }
    }

    func setKeyLabels(_ label: (KeyAccessoryBar.Key) -> String) {
      accessory.setLabels(label)
    }

    func focus() {
      _ = engine.becomeFirstResponder()
    }
  }

  extension TerminalSurface: UIGestureRecognizerDelegate {
    func gestureRecognizer(
      _ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
    ) -> Bool { true }

    /// A tap opens a path link only on one; anywhere else on the grid it is the engine's (focus, a click for the
    /// program), and also raises the keyboard after the click where the program takes clicks (`focusTap`, not on a
    /// path link); beside the grid it takes the input.
    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
      if gestureRecognizer === besideTap {
        return !engine.bounds.contains(gestureRecognizer.location(in: engine))
      }
      if gestureRecognizer === focusTap {
        return engine.programTakesClicks && !engine.isFirstResponder
          && linkTarget(at: gestureRecognizer.location(in: engine)) == nil
      }
      guard gestureRecognizer === linkTap else { return true }
      return linkTarget(at: gestureRecognizer.location(in: engine)) != nil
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

  /// The underlines of the path links on the rows shown, in the link colour: SwiftTerm draws its own web links, and
  /// offers no way to colour other cells, so the cells a path link covers are underlined over the text instead.
  final class PathLinkOverlay: UIView {
    private var segments: [LinkSegment] = []
    private var top = 0
    private var cell = CGSize(width: 9, height: 18)
    private var color: UIColor = .tintColor

    func update(segments: [LinkSegment], top: Int, cell: CGSize, color: UIColor) {
      guard segments != self.segments || top != self.top || cell != self.cell || color != self.color else { return }
      self.segments = segments
      self.top = top
      self.cell = cell
      self.color = color
      setNeedsDisplay()
    }

    /// The cells of a segment on the rows shown, in the overlay's space.
    func rect(of segment: LinkSegment) -> CGRect {
      CGRect(
        x: CGFloat(segment.col) * cell.width, y: CGFloat(segment.y - top) * cell.height,
        width: CGFloat(segment.width) * cell.width, height: cell.height)
    }

    override func draw(_ rect: CGRect) {
      guard let context = UIGraphicsGetCurrentContext() else { return }
      context.setFillColor(color.cgColor)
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

  /// A path link on screen as an accessibility element: read as the text it shows, a link, over its cells; activating
  /// it opens it as a tap does. Kept while its link stays on screen, taking the link as each reading finds it.
  final class PathLinkElement: UIAccessibilityElement {
    var link: ShownPathLink {
      didSet { accessibilityLabel = link.text }
    }
    private weak var surface: TerminalSurface?

    init(link: ShownPathLink, surface: TerminalSurface) {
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

  /// The row above the keyboard with the keys a phone keyboard lacks: Escape, Tab, Control (held for the next key),
  /// the arrows, and hiding the keyboard.
  final class KeyAccessoryBar: UIInputView {
    enum Key: CaseIterable {
      case escape, tab, control, left, up, down, right, hideKeyboard

      var symbol: String {
        switch self {
        case .escape: "escape"
        case .tab: "arrow.right.to.line"
        case .control: "control"
        case .left: "arrow.left"
        case .up: "arrow.up"
        case .down: "arrow.down"
        case .right: "arrow.right"
        case .hideKeyboard: "keyboard.chevron.compact.down"
        }
      }

      var labelKey: String { "terminal.key.\(self)" }
    }

    weak var surface: TerminalSurface?
    var controlArmed = false {
      didSet { controlButton?.isSelected = controlArmed }
    }
    private var controlButton: UIButton?
    private var buttons: [Key: UIButton] = [:]

    init(surface: TerminalSurface) {
      self.surface = surface
      super.init(frame: CGRect(x: 0, y: 0, width: 320, height: 44), inputViewStyle: .keyboard)
      allowsSelfSizing = true
      let stack = UIStackView()
      stack.axis = .horizontal
      stack.distribution = .fillEqually
      stack.spacing = 6
      // The keys stand in a keyboard's order whatever the interface's direction: the arrows are directions on screen.
      stack.semanticContentAttribute = .forceLeftToRight
      stack.translatesAutoresizingMaskIntoConstraints = false
      for key in Key.allCases {
        var configuration = UIButton.Configuration.gray()
        configuration.image = UIImage(systemName: key.symbol)
        configuration.cornerStyle = .medium
        // The key fills the bar's 44 pt height, so all of it takes touches; it is drawn 34 pt tall, as before.
        configuration.background.backgroundInsets = NSDirectionalEdgeInsets(top: 5, leading: 0, bottom: 5, trailing: 0)
        let button = KeyButton(configuration: configuration)
        button.configurationUpdateHandler = { button in
          var configuration = button.configuration
          configuration?.baseBackgroundColor = button.isSelected ? .tintColor : nil
          configuration?.baseForegroundColor = button.isSelected ? .white : .label
          button.configuration = configuration
        }
        button.addAction(UIAction { [weak self] _ in self?.surface?.sendKey(key) }, for: .touchUpInside)
        if key == .control { controlButton = button }
        buttons[key] = button
        stack.addArrangedSubview(button)
      }
      addSubview(stack)
      NSLayoutConstraint.activate([
        stack.leadingAnchor.constraint(equalTo: layoutMarginsGuide.leadingAnchor),
        stack.trailingAnchor.constraint(equalTo: layoutMarginsGuide.trailingAnchor),
        stack.topAnchor.constraint(equalTo: topAnchor),
        stack.bottomAnchor.constraint(equalTo: bottomAnchor),
        heightAnchor.constraint(equalToConstant: 44),
      ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    /// Names each key for VoiceOver in the language shown.
    func setLabels(_ label: (Key) -> String) {
      for (key, button) in buttons { button.accessibilityLabel = label(key) }
    }
  }

  /// A key of the bar: as tall as the bar, so the bar's 44 pt height takes its touches, and reaching half the gap to
  /// its neighbours where it is narrower than 44 pt. A touch outside the bar never reaches it, since the bar's own hit
  /// test stops at its edges.
  private final class KeyButton: UIButton {
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
      let dx = min(3, max(0, (44 - bounds.width) / 2))
      return bounds.insetBy(dx: -dx, dy: 0).contains(point)
    }
  }
#endif
