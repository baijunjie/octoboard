import Foundation

/// How the window lays the right pane out, which decides what opening a panel does: whether it floats over the session
/// view (a narrow window) or joins the stack (a wide one) and, in a wide one, whether the right group docks.
public struct PaneLayout: Equatable, Sendable {
  public var narrow: Bool
  /// Whether the right group docks beside the session view with the cards open now; meaningful in a wide window only.
  public var docked: Bool
  /// The window's width in points, which decides whether a group of more cards still docks; nil where it is not
  /// known, when `docked` stands for any number of cards.
  public var width: Double?
  /// Whether the sidebar is docked, which takes width from the right group.
  public var sidebarDocked: Bool

  public init(narrow: Bool, docked: Bool = true, width: Double? = nil, sidebarDocked: Bool = true) {
    self.narrow = narrow
    self.docked = docked
    self.width = width
    self.sidebarDocked = sidebarDocked
  }

  /// Whether a right group of `cards` open cards docks ("Docking capacity" in `docs/product/pane-docking.md`).
  public func docks(cards: Int) -> Bool {
    guard !narrow, let width else { return docked }
    return Docking.rightGroupDocks(width: width, sidebarDocked: sidebarDocked, cards: cards)
  }
}

/// Opening a panel from a project's action menu ("Opening a panel from a project's action menu" in
/// `docs/product/right-pane-panels.md`, "What the right pane shows" in `docs/product/window-layout.md`).
extension NavigationState {
  /// The panels a project's Open panel submenu holds, in its order. The Report panel is not offered there.
  public static let projectMenuPanels: [PanelKind] = [.terminal, .files, .processes]

  /// Whether `panel` of `project` is on screen: the project owns the right pane and its panel floats over the session
  /// view (narrow), or is open and docked or in the revealed floating group (wide).
  public func isOnScreen(_ panel: PanelKind, of project: String, layout: PaneLayout) -> Bool {
    guard owner == .project(project) else { return false }
    if layout.narrow { return overlay == .panel(panel) }
    return (stacks[.project] ?? []).contains(panel) && (layout.docked || floatingGroupRevealed)
  }

  /// The entries of `project`'s Open panel submenu: each panel that is not on screen already. Empty leaves the submenu
  /// out.
  public func panelsToOffer(for project: String, layout: PaneLayout) -> [PanelKind] {
    Self.projectMenuPanels.filter { !isOnScreen($0, of: project, layout: layout) }
  }

  /// Gives the right pane to `project` and opens `panel`, selecting no session: a narrow window floats it in place of
  /// whatever floats (the sidebar included); a wide one adds it to the project's stack in stacking order and puts the
  /// group on screen, revealing it when, with the panel added, it floats instead of docking.
  public mutating func openPanel(_ panel: PanelKind, for project: String, layout: PaneLayout) {
    owner = .project(project)
    open(panel, in: .project, layout: layout)
  }

  /// Opens `panel` in the stack of `kind`, the owner already set: see `openPanel(_:for:layout:)`.
  mutating func open(_ panel: PanelKind, in kind: PaneOwner.Kind, layout: PaneLayout) {
    lastShown[kind] = panel
    if layout.narrow {
      overlay = .panel(panel)
      return
    }
    overlay = nil
    var stack = stacks[kind] ?? []
    if !stack.contains(panel) {
      stack.append(panel)
      stack.sort(by: PanelKind.stackingOrder)
      stacks[kind] = stack
    }
    floatingGroupRevealed = !layout.docks(cards: stack.count)
  }
}

extension PanelKind {
  /// Whether `a` stacks before `b`: the top bar's order of toggles.
  public static func stackingOrder(_ a: PanelKind, _ b: PanelKind) -> Bool {
    allCases.firstIndex(of: a)! < allCases.firstIndex(of: b)!
  }
}
