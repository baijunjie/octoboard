import Foundation
import OctoboardProtocol

/// Which items a session's menu offers and which of them are disabled, with the shared string saying why; the
/// rules of "Session rows" in `docs/product/sidebar-session-rows.md` and `sidebar/menus.tsx` in the desktop window.
/// Nothing that opens something on the daemon's machine is offered: no "Open in the agent's app".
public struct SessionMenuModel: Equatable, Sendable {
  /// An item that is offered, and whether it can be used now.
  public struct Item: Equatable, Sendable {
    public var disabledReasonKey: String?
    public var isEnabled: Bool { disabledReasonKey == nil }

    static let enabled = Item(disabledReasonKey: nil)
    static func disabled(_ key: String) -> Item { Item(disabledReasonKey: key) }
    /// Disabled without a reason to give: a hold that ends on its own, or an empty archive.
    static let busy = Item(disabledReasonKey: "")
  }

  public enum Removal: Equatable, Sendable {
    case archive
    case delete
  }

  /// An archived session's menu: Reopen, Copy session ID and Delete.
  public var isArchived: Bool
  /// Whether the session's agent says anything this build can act on about its status.
  public var knowsStatus: Bool
  public var locked: Bool
  public var pinned: Bool
  /// Pin / Unpin: not for an archived session, nor for a console session's own card in its focus mode.
  public var offersPin: Bool
  /// The focus mode its Focus mode item enters, which only the selected live session outside a focus mode offers.
  public var focusTarget: NavigationState.Focus?
  /// View archive, for a console session: the archive of the sessions under it, disabled while it is empty.
  public var viewArchive: Item?
  public var changeModel: Item?
  /// Switch account, offered only where the agent has another account that is turned on to go to: at least two
  /// entries, the session's own and the other turned-on ones (`switchAccountSubmenu` in the desktop window).
  public var offersSwitchAccount: Bool
  public var handoff: Item?
  /// Bind to: the owners the session can be bound to; nil when it cannot be bound at all.
  public var bind: BindItem?
  public var unbind: Item?
  public var removal: Removal
  public var removalItem: Item

  public struct BindItem: Equatable, Sendable {
    public var owners: SessionRules.BindOwners
    /// Disabled while the session is still starting or switching account, which the daemon refuses.
    public var item: Item
  }

  /// `selected` is whether the session is the one on screen, `inFocusMode` whether the sidebar is in a focus mode,
  /// `isOwnCard` whether the menu is of a console session's own card in its focus mode.
  @MainActor
  public init(
    session: ControlOutput.Session, store: DeviceStore, selected: Bool = false, inFocusMode: Bool = false,
    isOwnCard: Bool = false
  ) {
    let all = Array(store.sessions.values)
    let hasBound = SessionRules.hasBoundSessions(all, owner: session.id)
    let archived = session.status == .archived
    let known: Bool
    switch session.status {
    case .unrecognized: known = false
    default: known = true
    }
    let starting = session.status == .starting
    let switching = session.switchingAccount == true
    isArchived = archived
    knowsStatus = known
    locked = session.locked
    pinned = session.pinned
    offersPin = !archived && !isOwnCard
    focusTarget =
      selected && !inFocusMode && !archived
      ? NavigationState.focusTarget(for: session, projects: store.projects, sessions: store.sessions) : nil
    let underIt = SessionRules.boundArchived(all, owner: session.id)
    viewArchive = session.kind == .console && !archived ? (underIt.isEmpty ? .busy : .enabled) : nil
    changeModel = known && !archived ? (starting || switching ? .busy : .enabled) : nil
    // Only which accounts are listed is read, never their quota, so the time they are judged at does not matter; nor
    // does the default account's name.
    let entries = AccountSwitching.entries(session: session, context: store.launchContext(now: 0), defaultName: "")
    offersSwitchAccount = known && !archived && !starting && entries.count >= 2
    handoff =
      known && !archived
      ? Self.handoff(session, store: store, switching: switching) : nil
    if known && !archived, let owners = SessionRules.bindableOwners(all, session: session) {
      bind = BindItem(owners: owners, item: starting || switching ? .busy : .enabled)
    } else {
      bind = nil
    }
    unbind = known && !archived && session.boundTo != nil ? (starting || switching ? .busy : .enabled) : nil
    removal = SessionRules.offersDelete(session, hasBoundSessions: hasBound) ? .delete : .archive
    removalItem =
      session.locked
      ? .disabled(removal == .delete ? "sidebar.session.deleteLocked" : "sidebar.session.archiveLocked") : .enabled
  }

  /// Hand off is disabled for the reasons of `RequestForms.handoffHold` (the desktop window's `handoffBlock`), and while
  /// no other agent could take the session over. A lasting hold (locked, at its turn, no other agent) shows its reason
  /// and wins over one that ends on its own (an account switch, its own account's sharing change, starting), which
  /// shows none.
  @MainActor
  private static func handoff(
    _ session: ControlOutput.Session, store: DeviceStore, switching: Bool
  ) -> Item {
    let ownChanging = store.accountSharing[session.accountId ?? ""]?.progress != nil
    let hold = RequestForms.handoffHold(session, switching: switching, ownChanging: ownChanging)
    if let hold, hold.isLasting { return .disabled(hold.messageKey) }
    let others = DialogAgents.pickable(
      providers: store.providers, added: store.settings?.addedAgents, availability: store.agentAvailability
    ).filter { $0 != session.agent }
    if others.isEmpty { return .disabled("sidebar.session.handoffNoTarget") }
    return hold == nil ? .enabled : .busy
  }
}
