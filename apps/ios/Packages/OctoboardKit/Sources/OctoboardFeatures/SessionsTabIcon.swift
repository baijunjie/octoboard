import OctoboardClient
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

extension EnvironmentValues {
  @Entry var sessionsTabIcon: SessionsTabIconSource?
}

/// The icon for the environment, which holds a reference: an environment value that changes as sessions start and stop
/// waiting would replace every open menu below it.
@Observable @MainActor final class SessionsTabIconSource {
  var icon: SessionsTabIcon?

  nonisolated init() {}
}

/// The native label always has a correctly coloured still, including when motion is disabled.
struct SessionsTabIcon: Equatable {
  let tab: HomeTab?
  let scheme: ColorScheme
  let accent: ClientSettings.Accent
  let waiting: Bool
  let locked: Bool
  let inline: Bool

  @MainActor var still: Image {
    #if canImport(UIKit)
      if waiting, let frame = frame(angle: 0, bar: nil) {
        return Image(uiImage: frame).renderingMode(.original)
      }
    #endif
    return Image(lucide: .messageSquare)
  }
}

/// The shared iPad bar uses the same cutout and motion as the compact tab.
struct SessionsTabMark: View {
  let selected: Bool
  @Environment(\.sessionsTabIcon) private var source
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @ScaledMetric private var size: CGFloat = 20

  var body: some View {
    #if canImport(UIKit)
      if let icon = source?.icon, let hand = SessionsTabIcon.layer {
        let moving = !reduceMotion && !icon.locked
        // In the stacked tab's picture the bubble is 20 pt wide. The hand sits 13 pt to its right and 4 pt above it.
        let unit = size / 20
        let box = CGRect(x: 13 * unit, y: -4 * unit, width: 14 * unit, height: 14 * unit)
        LucideIcon.messageSquare.view(fixed: size)
          .foregroundStyle(Color(icon.bubbleTint(selected: selected)))
          .mask { hole(around: box, hand: hand, motion: moving ? SessionsTabIcon.motion : nil) }
          .overlay(alignment: .topLeading) {
            StatusGlyphLayer(layer: hand, side: box.width, moving: moving).offset(x: box.minX, y: box.minY)
          }
          // The picture is the same in either reading direction.
          .environment(\.layoutDirection, .leftToRight)
      } else {
        LucideIcon.messageSquare.view()
      }
    #else
      LucideIcon.messageSquare.view()
    #endif
  }

  #if canImport(UIKit)
    /// What the hand leaves of the bubble: a sheet that turns about the wrist with the hand, with a hole around it. It
    /// is wide enough to cover the bubble at any angle of the wave.
    @ViewBuilder
    private func hole(around box: CGRect, hand: StatusGlyphDescription.Layer, motion: LoopingMotion?) -> some View {
      let side = size * 3
      let sheet = CGRect(x: box.midX - side / 2, y: box.midY - side / 2, width: side, height: side)
      let wrist = CGPoint(x: box.minX + hand.anchor[0] * box.width, y: box.minY + hand.anchor[1] * box.height)
      let gap = (box.width + size / 20) / side
      Color.clear.overlay(alignment: .topLeading) {
        Group {
          if let motion {
            MovingMask(
              name: "SessionsTabHole", side: side, motion: motion,
              anchor: UnitPoint(x: (wrist.x - sheet.minX) / side, y: (wrist.y - sheet.minY) / side)
            ) { SheetWithHole(gap: gap).fill(style: FillStyle(eoFill: true)) }
          } else {
            SheetWithHole(gap: gap).fill(style: FillStyle(eoFill: true)).frame(width: side, height: side)
          }
        }
        .offset(x: sheet.minX, y: sheet.minY)
      }
    }
  #endif
}

/// A square with a round hole in its center, `gap` of its width across.
private struct SheetWithHole: Shape {
  let gap: CGFloat

  func path(in rect: CGRect) -> Path {
    var path = Path(rect)
    let hole = rect.width * gap
    path.addEllipse(in: CGRect(x: rect.midX - hole / 2, y: rect.midY - hole / 2, width: hole, height: hole))
    return path
  }
}

#if canImport(UIKit)
  extension View {
    /// Use the same visibility decision for navigation and the animation's lifetime.
    func homeTabBar(_ tab: HomeTab, hidden: Bool) -> some View {
      toolbar(hidden ? .hidden : .automatic, for: .tabBar)
        .environment(\.homeTabOwner, tab)
        .background {
          SessionsTabWave(tab: tab, hidden: hidden)
        }
    }
  }

  private struct SessionsTabWave: View {
    let tab: HomeTab
    let hidden: Bool
    @Environment(\.sessionsTabIcon) private var source
    @Environment(\.homePicker) private var picker
    @Environment(\.usesHomeColumns) private var usesHomeColumns
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    private var needsHostWhileHidden: Bool {
      // A compact window can launch directly into a detail, before any tab bar has appeared.
      if #available(iOS 26, *) { return true }
      return false
    }

    var body: some View {
      if let icon = source?.icon, usesHomeColumns || (icon.tab == tab && (!hidden || needsHostWhileHidden)) {
        // Keep the controller attached in both layouts. Removing it on iPad makes the split sidebar
        // reserve the top tab bar's height twice. The overlay draws its own hand.
        WaveHost(
          icon: icon, host: picker,
          animate: !hidden && !usesHomeColumns && icon.waiting && !icon.locked && !reduceMotion && scenePhase == .active
        )
        // A returning compact bar needs its static icon refreshed even when the last waiting session
        // finished while the bar was hidden.
        .id(!usesHomeColumns && hidden)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
      }
    }
  }

  /// Update the native tab directly. SwiftUI can keep a tab's original label image when its contents change.
  private struct WaveHost: UIViewControllerRepresentable {
    let icon: SessionsTabIcon
    let host: HomeTabHost?
    let animate: Bool

    func makeUIViewController(context: Context) -> Controller { Controller() }

    func updateUIViewController(_ controller: Controller, context: Context) {
      controller.host = host
      controller.configure(icon, animate: animate)
    }

    static func dismantleUIViewController(_ controller: Controller, coordinator: ()) {
      controller.stop()
    }

    final class Controller: UIViewController {
      // Reuse the existing child controller. Adding another one inside the picker changes
      // the split view's safe area and displaces the session toolbar.
      weak var host: HomeTabHost? {
        didSet { if visible { host?.controller = tabBarController } }
      }

      private var icon: SessionsTabIcon?
      private var animate = false
      private var visible = false
      private var animation: Task<Void, Never>?

      func configure(_ icon: SessionsTabIcon, animate: Bool) {
        guard self.icon != icon || self.animate != animate else { return }
        let wasWaiting = self.icon?.waiting == true
        self.icon = icon
        self.animate = animate
        if visible, wasWaiting || icon.waiting { refresh() }
      }

      override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        // The presentation already dims the page with its scrim. Inheriting a second tint change makes
        // the navigation controls flash and invalidates the content under the glass during dismissal.
        if #available(iOS 26, *) {
          tabBarController?.view.tintAdjustmentMode = .normal
        }
      }

      override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        visible = true
        host?.controller = tabBarController
        refresh()
      }

      override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        stop()
      }

      func stop() {
        visible = false
        animation?.cancel()
        animation = nil
      }

      private func refresh() {
        animation?.cancel()
        animation = nil
        guard animate, SessionsTabIcon.motion != nil else {
          display(angle: 0)
          return
        }
        animation = Task { [weak self] in
          while !Task.isCancelled, self != nil {
            self?.display(angle: SessionsTabIcon.angle(at: Date()))
            do {
              try await Task.sleep(for: .milliseconds(40))
            } catch { return }
          }
        }
      }

      private func display(angle: Int) {
        guard let icon, let controller = tabBarController, !controller.isTabBarHidden else { return }
        let frame = icon.waiting ? icon.frame(angle: angle, bar: controller.tabBar) : LucideIcon.messageSquare.uiImage
        guard let frame else { return }
        // The four fixed tabs are declared in HomeTab order. UIKit also supports controller-backed items.
        let index = HomeTab.sessions.rawValue
        if controller.tabs.count == HomeTab.allCases.count {
          let tab = controller.tabs[index]
          if tab.image !== frame { tab.image = frame }
        }
        // Keep the displayed item in sync even when the host supplied a separate selected image.
        if let items = controller.tabBar.items, items.count == HomeTab.allCases.count {
          let item = items[index]
          if item.image !== frame { item.image = frame }
          let selected = icon.waiting ? frame : nil
          if item.selectedImage !== selected { item.selectedImage = selected }
        }
      }
    }
  }

  @MainActor
  extension SessionsTabIcon {
    fileprivate static let layer = StatusGlyphDescription.bundled?.glyph(.waitingUser, small: true)?.layers.first
    fileprivate static let motion = layer?.motion.flatMap { StatusGlyphDescription.bundled?.motions[$0] }
    fileprivate static let bubble = LucideIcon.messageSquare.uiImage
    fileprivate static let hand = layer?.image.flatMap { UIImage(named: "StatusGlyph/\($0)") }
    fileprivate static let tone = layer.flatMap { UIColor(named: "StatusGlyph/\($0.tone)") }

    fileprivate struct FrameStyle: Equatable {
      let inline: Bool
      let bubble: UIColor
      let hand: UIColor
    }

    fileprivate static var frameStyle: FrameStyle?
    fileprivate static var frames: [Int: UIImage] = [:]

    fileprivate static func angle(at date: Date) -> Int {
      Int(motion?.pose(at: date.timeIntervalSinceReferenceDate).rotate.rounded() ?? 0)
    }

    /// The bubble's color in a bar whose other icons are `normal`, or the system's own.
    fileprivate func bubbleTint(selected: Bool, normal: UIColor? = nil) -> UIColor {
      if selected { return UIColor(accent.color(in: scheme)) }
      if #available(iOS 26, *) { return normal ?? .label } else { return normal ?? .secondaryLabel }
    }

    func frame(angle: Int, bar: UITabBar?) -> UIImage? {
      guard let bubble = Self.bubble, let layer = Self.layer, let hand = Self.hand,
        let tone = Self.tone
      else { return nil }
      let traits = UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)
      let normal = bar?.unselectedItemTintColor ?? bar?.standardAppearance.stackedLayoutAppearance.normal.iconColor
      let tint = bubbleTint(selected: tab == .sessions, normal: normal)
      let style = FrameStyle(
        inline: inline, bubble: tint.resolvedColor(with: traits), hand: tone.resolvedColor(with: traits))
      if Self.frameStyle != style {
        Self.frameStyle = style
        Self.frames.removeAll(keepingCapacity: true)
      }
      if let frame = Self.frames[angle] { return frame }

      // Inline tabs measure the image beside the title. Keep the entire wave inside the
      // ordinary icon width so the title stays in place when the hand appears.
      let margin: CGFloat = inline ? 0 : 9
      let inset = UIEdgeInsets(top: 5, left: margin, bottom: 5, right: margin)
      let size = CGSize(width: 20 + 2 * margin, height: 30)
      let frame = UIGraphicsImageRenderer(size: size).image { renderer in
        bubble.withTintColor(style.bubble, renderingMode: .alwaysOriginal)
          .draw(in: CGRect(origin: .zero, size: size).inset(by: inset))
        let context = renderer.cgContext
        let box =
          inline
          ? CGRect(x: 7, y: 1, width: 11, height: 11)
          : CGRect(x: 22, y: 1, width: 14, height: 14)
        let wrist = CGPoint(x: box.minX + layer.anchor[0] * box.width, y: box.minY + layer.anchor[1] * box.height)
        context.translateBy(x: wrist.x, y: wrist.y)
        context.rotate(by: CGFloat(angle) * .pi / 180)
        context.translateBy(x: -wrist.x, y: -wrist.y)
        context.setBlendMode(.clear)
        context.fillEllipse(in: box.insetBy(dx: -0.5, dy: -0.5))
        context.setBlendMode(.normal)
        hand.withTintColor(style.hand, renderingMode: .alwaysOriginal).draw(in: box)
      }.withAlignmentRectInsets(inset).withRenderingMode(.alwaysOriginal)
      Self.frames[angle] = frame
      return frame
    }
  }
#endif
