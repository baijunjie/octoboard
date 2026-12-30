#if os(iOS)
  import SwiftUI
  import UIKit

  /// The line that marks a column's edge while it is held.
  private enum HeldEdge {
    static let width: CGFloat = 2
    static let color = UIColor.systemGray.withAlphaComponent(0.8)
  }

  private final class QuickEdgeDrag: UIPanGestureRecognizer {}

  /// The pan with which the split resizes its sidebar.
  @MainActor
  enum SidebarResize {
    /// The split's pan among the recognizers that take `touch`: the one on a view that holds both columns. It takes
    /// touches on the columns' content close to the edge too. A touch's recognizers are complete only once the first
    /// of them has begun.
    static func pan(taking touch: UITouch, in split: UISplitViewController) -> UIPanGestureRecognizer? {
      guard #available(iOS 26, *), split.displayMode != .secondaryOnly else { return nil }
      return touch.gestureRecognizers?.lazy.compactMap { $0 as? UIPanGestureRecognizer }.first {
        isResizePan($0, in: split)
      }
    }

    static func isResizePan(_ pan: UIGestureRecognizer, in split: UISplitViewController) -> Bool {
      guard pan is UIPanGestureRecognizer, !(pan is QuickEdgeDrag), !(pan is UIScreenEdgePanGestureRecognizer),
        let view = pan.view, view.isDescendant(of: split.view)
      else { return false }
      let columns = columns(of: split)
      return columns.count == 2 && columns.allSatisfy { $0 !== view && $0.isDescendant(of: view) }
    }

    static func takes(_ touch: UITouch) -> Bool {
      let responders = sequence(first: touch.view as UIResponder?, next: { $0?.next })
      guard let owner = responders.lazy.compactMap({ $0 as? UIViewController }).first,
        let split = owner as? UISplitViewController ?? owner.splitViewController
      else { return false }
      return pan(taking: touch, in: split) != nil
    }

    static func columns(of split: UISplitViewController) -> [UIView] {
      [.primary, .secondary].compactMap { split.viewController(for: $0)?.viewIfLoaded }
    }
  }

  /// Whether the line shows during one touch that the split's resize pan takes.
  struct EdgeHold {
    /// What the split's pan makes of the touch.
    enum Resize { case possible, active, over }

    /// How long a touch on a column's content rests before it counts as holding the edge, so that a tap on a row or a
    /// scroll does not flash the line.
    static let contentDelay: TimeInterval = 0.15
    /// How far a touch on content moves up or down before it scrolls.
    static let scrollSlop: CGFloat = 10

    let onContent: Bool
    private(set) var showsLine: Bool
    private var scrolls = false

    /// Between the columns there is nothing else to press, so the line shows at once.
    init(onContent: Bool) {
      self.onContent = onContent
      showsLine = !onContent
    }

    /// The touch has rested for `contentDelay`.
    mutating func rested(_ resize: Resize) { update(resize, afterRest: true) }

    mutating func moved(dy: CGFloat, _ resize: Resize) {
      if abs(dy) > Self.scrollSlop { scrolls = true }
      update(resize, afterRest: false)
    }

    private mutating func update(_ resize: Resize, afterRest: Bool) {
      if resize == .active {
        showsLine = true
      } else if onContent {
        if resize == .over || scrolls { showsLine = false } else if afterRest { showsLine = true }
      }
    }
  }

  /// Keeps quick drags from resizing the sidebar and marks the held edge while UIKit handles the resize.
  @MainActor
  final class SidebarEdge: NSObject, UIGestureRecognizerDelegate {
    private weak var split: UISplitViewController?
    private weak var touch: UITouch?
    private weak var resize: UIPanGestureRecognizer?
    private var press: UILongPressGestureRecognizer?
    private var quickDrag: UIPanGestureRecognizer?
    private var downTime: TimeInterval = 0
    private var hold: EdgeHold?
    private var start = CGPoint.zero
    private var delay: Task<Void, Never>?
    private var line: UIView?

    func watch(_ split: UISplitViewController) {
      guard press == nil || self.split !== split else { return }
      stop()
      let press = UILongPressGestureRecognizer(target: self, action: #selector(pressed))
      press.minimumPressDuration = 0
      press.cancelsTouchesInView = false
      press.delaysTouchesEnded = false
      press.delegate = self
      // Only the split's resize pan waits for this recognizer. Scrolling and row actions stay independent.
      let quick = QuickEdgeDrag()
      quick.cancelsTouchesInView = false
      quick.delaysTouchesEnded = false
      quick.delegate = self
      split.view.addGestureRecognizer(quick)
      quickDrag = quick
      split.view.addGestureRecognizer(press)
      self.split = split
      self.press = press
    }

    func stop() {
      if let press { press.view?.removeGestureRecognizer(press) }
      if let quickDrag { quickDrag.view?.removeGestureRecognizer(quickDrag) }
      quickDrag = nil
      press = nil
      release()
    }

    @objc private func pressed(_ press: UILongPressGestureRecognizer) {
      switch press.state {
      case .began: begin(at: press.location(in: nil))
      case .changed:
        hold?.moved(dy: press.location(in: nil).y - start.y, resizeState)
        drawLine()
      case .ended, .cancelled, .failed: release()
      default: break
      }
    }

    private func begin(at point: CGPoint) {
      release()
      guard let split, let touch, let resize = SidebarResize.pan(taking: touch, in: split) else { return }
      self.resize = resize
      start = point
      let onContent = touch.view.map { view in SidebarResize.columns(of: split).contains { view.isDescendant(of: $0) } }
      hold = EdgeHold(onContent: onContent ?? false)
      drawLine()
      guard hold?.onContent == true else { return }
      delay = Task { [weak self] in
        try? await Task.sleep(for: .seconds(EdgeHold.contentDelay))
        guard !Task.isCancelled, let self else { return }
        hold?.rested(resizeState)
        drawLine()
      }
    }

    private var resizeState: EdgeHold.Resize {
      switch resize?.state {
      case .possible: .possible
      case .began, .changed: .active
      default: .over
      }
    }

    private func release() {
      delay?.cancel()
      delay = nil
      resize = nil
      hold = nil
      drawLine()
    }

    private func drawLine() {
      guard hold?.showsLine == true else {
        line?.removeFromSuperview()
        line = nil
        return
      }
      guard line == nil, let split, let window = split.view.window,
        let sidebar = split.viewController(for: .primary)?.viewIfLoaded, sidebar.isDescendant(of: split.view)
      else { return }
      let line = UIView()
      line.backgroundColor = HeldEdge.color
      line.isUserInteractionEnabled = false
      line.translatesAutoresizingMaskIntoConstraints = false
      split.view.addSubview(line)
      // The side the finger is on is the inner one in either layout direction.
      let frame = sidebar.convert(sidebar.bounds, to: nil)
      let edge = abs(start.x - frame.maxX) < abs(start.x - frame.minX) ? sidebar.rightAnchor : sidebar.leftAnchor
      NSLayoutConstraint.activate([
        line.centerXAnchor.constraint(equalTo: edge),
        line.widthAnchor.constraint(equalToConstant: HeldEdge.width),
        line.topAnchor.constraint(equalTo: window.topAnchor),
        line.bottomAnchor.constraint(equalTo: window.bottomAnchor),
      ])
      self.line = line
    }

    func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
      if recognizer === quickDrag { downTime = touch.timestamp }
      self.touch = touch
      return true
    }

    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
      guard recognizer === quickDrag else { return true }
      guard let touch, let split, SidebarResize.pan(taking: touch, in: split) != nil else { return false }
      return touch.timestamp - downTime < EdgeHold.contentDelay
    }

    func gestureRecognizer(
      _ recognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
    ) -> Bool {
      guard recognizer === quickDrag, let split else { return false }
      return SidebarResize.isResizePan(other, in: split)
    }

    func gestureRecognizer(
      _ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
    ) -> Bool {
      true
    }
  }

  /// The shadow the session casts on the panel beside it, as wide and as strong as the one the system's floating sidebar
  /// casts on the session, so that the session lies above both.
  struct SessionShadow: View {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.layoutDirection) private var direction

    /// What draws as dark as the system's shadow does at the sidebar's edge. On a dark terminal that shadow is two steps
    /// of a color channel, rounded down, which takes more here.
    private var strength: Double { scheme == .dark ? 0.071 : 0.046 }
    /// How the sidebar's shadow fades, as measured from its edge.
    private static let fade: [Gradient.Stop] = [
      (0, 1), (0.11, 0.78), (0.22, 0.61), (0.33, 0.44), (0.42, 0.35), (0.5, 0.26), (0.67, 0.17), (0.78, 0.09),
      (0.94, 0),
    ].map { Gradient.Stop(color: .black.opacity($0.1), location: $0.0) }

    var body: some View {
      let mirrored = direction == .rightToLeft
      LinearGradient(
        stops: Self.fade, startPoint: mirrored ? .init(x: 1, y: 0.5) : .init(x: 0, y: 0.5),
        endPoint: mirrored ? .init(x: 0, y: 0.5) : .init(x: 1, y: 0.5)
      )
      .opacity(strength)
      .frame(width: 36)
      .ignoresSafeArea(edges: .vertical)
      .allowsHitTesting(false)
      .accessibilityHidden(true)
    }
  }

  /// The session list and the detail keep independent navigation stacks on iPadOS 27.
  struct SidebarGrip: View {
    let width: CGFloat
    let windowWidth: CGFloat
    let limits: ClosedRange<CGFloat>
    let resize: (CGFloat) -> Void
    @Environment(\.localizer) private var l
    @Environment(\.layoutDirection) private var direction
    @GestureState private var start: CGFloat?

    private func setWidth(_ value: CGFloat) {
      resize(min(limits.upperBound, max(limits.lowerBound, value)))
    }

    var body: some View {
      Rectangle().fill(Color(uiColor: HeldEdge.color).opacity(start == nil ? 0 : 1))
        .frame(width: HeldEdge.width)
        .frame(width: 24)
        .scrollsSideways()
        .contentShape(Rectangle())
        .gesture(
          LongPressGesture(minimumDuration: EdgeHold.contentDelay, maximumDistance: EdgeHold.scrollSlop)
            .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .global))
            .updating($start) { value, initial, _ in
              if case .second(true, _) = value, initial == nil { initial = width }
            }
            .onChanged { value in
              guard case .second(true, let drag?) = value, let start else { return }
              setWidth(start + drag.translation.width * (direction == .rightToLeft ? -1 : 1))
            }
        )
        .ignoresSafeArea(.container, edges: .vertical)
        .accessibilityElement()
        .accessibilityLabel(Text(verbatim: l.shared("pane.resizeSidebar")))
        .accessibilityValue(
          Text(verbatim: Double(width / windowWidth).formatted(.percent.precision(.fractionLength(0)).locale(l.locale)))
        )
        .accessibilityAdjustableAction { adjustment in
          switch adjustment {
          case .increment: setWidth(width + PanelEdge.step)
          case .decrement: setWidth(width - PanelEdge.step)
          @unknown default: break
          }
        }
        .transaction { $0.animation = nil }
    }
  }

  /// Resizes the panel by its leading edge, which shows only while it is held.
  struct PanelEdge: ViewModifier {
    let panelWidth: CGFloat
    /// What the session and the panel share.
    let available: CGFloat
    let windowWidth: CGFloat
    let resizePanel: (CGFloat) -> Void
    @Environment(\.localizer) private var l
    @Environment(\.layoutDirection) private var direction
    @GestureState private var startWidth: CGFloat?

    /// How far one VoiceOver adjustment moves the edge.
    static let step: CGFloat = 40

    private var pressed: Bool { startWidth != nil }

    private var resize: some Gesture {
      LongPressGesture(minimumDuration: EdgeHold.contentDelay, maximumDistance: EdgeHold.scrollSlop)
        .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .global))
        .updating($startWidth) { value, start, _ in
          guard case .second(true, _) = value else { return }
          if start == nil { start = panelWidth }
        }
        .onChanged { value in
          guard case .second(true, let drag?) = value, let startWidth else { return }
          let delta = drag.translation.width * (direction == .rightToLeft ? -1 : 1)
          resize(to: startWidth - delta)
        }
    }

    private func resize(to width: CGFloat) {
      resizePanel(PanelColumns.panelWidth(width, available: available))
    }

    func body(content: Content) -> some View {
      if #available(iOS 26, *) {
        content
          .overlay(alignment: .leading) { SessionShadow() }
          .overlay(alignment: .trailing) {
            if panelWidth > 0 {
              // Reserve the same strip for feedback and for excluding panel swipes during a resize.
              let width: CGFloat = 24
              // The strip leaves the last points of its far side to the button at the start of the panel's bar.
              let spared: CGFloat = 2
              Rectangle().fill(Color(uiColor: HeldEdge.color).opacity(pressed ? 1 : 0))
                .frame(width: HeldEdge.width)
                .frame(width: width)
                .padding(.trailing, -spared)
                .scrollsSideways()
                .contentShape(Rectangle())
                .gesture(resize)
                .ignoresSafeArea(.container, edges: .vertical)
                .frame(width: panelWidth + width / 2, alignment: .leading)
                .accessibilityElement()
                .accessibilityLabel(Text(verbatim: l.shared("pane.resizeAside")))
                .accessibilityValue(
                  Text(
                    verbatim: Double(panelWidth / windowWidth)
                      .formatted(.percent.precision(.fractionLength(0)).locale(l.locale)))
                )
                .accessibilityAdjustableAction { direction in
                  switch direction {
                  case .increment: resize(to: panelWidth + Self.step)
                  case .decrement: resize(to: panelWidth - Self.step)
                  @unknown default: break
                  }
                }
                .transaction { $0.animation = nil }
            }
          }
      } else {
        content
      }
    }
  }
#endif
