import OctoboardClient
import OctoboardProtocol
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// The sidebar of one device ("Sidebar" in `docs/product/sidebar.md`): the console switcher and the way back to the
/// device list at the top, then the shown console's console sessions and its projects with their sessions, each with
/// its status glyph. The same view docks in a wide window and slides in over the session view in a narrow one.
struct SidebarView: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  /// Called after a session was selected, so a narrow window closes the sidebar.
  var onSelect: () -> Void = {}
  var onShowDevices: () -> Void

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.clientSettings) private var clientSettings
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let store = client.store
    let focus = navigation.shownFocus(projects: store.projects, sessions: store.sessions)
    VStack(spacing: 0) {
      // A focus mode replaces the whole sidebar, its own header included.
      if let focus {
        FocusSidebar(client: client, focus: focus, navigation: $navigation, onSelect: onSelect)
      } else {
        header(store)
        Divider()
        if let consoleID = navigation.consoleID, store.consoles[consoleID] != nil {
          list(store.content(console: consoleID, order: clientSettings?.settings.sessionOrder ?? .standard))
        } else {
          ContentUnavailableView(l.app("console.none.title"), systemImage: "square.stack.3d.up.slash")
            .frame(maxHeight: .infinity)
        }
        Divider()
        SidebarFooter(client: client, navigation: $navigation, onSelect: onSelect)
      }
    }
    .background(.background)
    // What was in focus is gone (a project removed, a console session deleted or archived): it is forgotten, so that
    // reopening it does not put the sidebar back into its focus mode.
    .onChange(of: navigation.currentFocus != nil && focus == nil) { _, stale in
      if stale { navigation.leaveFocus() }
    }
  }

  private func header(_ store: DeviceStore) -> some View {
    HStack(spacing: 8) {
      Button(action: onShowDevices) {
        Label(l.shared("remoteDevices.label"), systemImage: "chevron.backward")
          .labelStyle(.iconOnly)
          .frame(width: 32, height: 32)
          .touchTarget()
      }
      .accessibilityLabel(l.shared("remoteDevices.label"))
      .paneFocus(.entry)
      ConsoleSwitcher(client: client, navigation: $navigation)
      Spacer(minLength: 0)
      if let consoleID = navigation.consoleID, let console = store.consoles[consoleID] {
        Button {
          sheets?.present(
            SessionDialogs.newSession(
              client: client, navigation: $navigation, console: consoleID, project: nil, owner: nil))
        } label: {
          Image(systemName: "plus")
            .frame(width: 32, height: 32)
            .touchTarget()
        }
        .accessibilityLabel(l.shared("sidebar.consoleSessions.new"))
        Menu {
          ConsoleMenu(client: client, console: console, navigation: $navigation)
        } label: {
          Image(systemName: "ellipsis.circle")
            .frame(width: 32, height: 32)
            .touchTarget()
        }
        .accessibilityLabel(l.shared("sidebar.console.actions", l.isolated(console.name)))
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
  }

  private func list(_ content: ConsoleContent) -> some View {
    List {
      Section {
        if content.consoleSessions.isEmpty {
          Text(verbatim: l.shared("sidebar.consoleSessions.empty")).foregroundStyle(.secondary)
        }
        ForEach(content.consoleSessions) { row in
          sessionRow(row)
        }
      } header: {
        Text(verbatim: l.shared("sidebar.consoleSessions.headingWithCount", l.number(content.consoleSessions.count)))
      }
      Section {
        if content.projects.isEmpty {
          Text(verbatim: l.shared("sidebar.noProjects")).foregroundStyle(.secondary)
        }
        ForEach(content.projects) { entry in
          let collapsed = navigation.isCollapsed(entry)
          ProjectRow(entry: entry, collapsed: collapsed, badge: ProjectBadge(client: client, project: entry.project)) {
            withAnimation(reduceMotion ? nil : .snappy) { navigation.setCollapsed(!collapsed, entry) }
          }
          .contextMenu {
            ProjectMenu(client: client, project: entry.project, navigation: $navigation)
          }
          if !collapsed {
            if entry.rows.isEmpty {
              Text(verbatim: l.shared("sidebar.noSessions"))
                .foregroundStyle(.secondary)
                .padding(.leading, 24)
            }
            ForEach(entry.rows) { row in
              sessionRow(row).padding(.leading, 16)
            }
          }
        }
      } header: {
        Text(verbatim: l.shared("sidebar.projects.headingWithCount", l.number(content.projects.count)))
      }
    }
    .listStyle(.sidebar)
  }

  private func sessionRow(_ row: NestedSession) -> some View {
    let statuses = client.store.statuses
    return SessionRow(
      session: row.session, status: statuses.shown(row.session), nested: row.under != nil,
      selected: navigation.selectedSession == row.id, provider: client.store.provider(row.session.agent)
    ) {
      SessionSelection.select(row.session, client: client, navigation: $navigation, localizer: l)
      onSelect()
    }
    .contextMenu {
      SessionMenu(client: client, session: row.session, navigation: $navigation)
    }
  }
}

/// The console switcher: the shown console's name, and a menu of every console in the order they were created, each
/// marked with its avatar's badge (`DeviceStore.badge`), as the desktop's rail marks its avatars.
private struct ConsoleSwitcher: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets

  var body: some View {
    let store = client.store
    let consoles = store.orderedConsoles
    let current = navigation.consoleID.flatMap { store.consoles[$0] }
    // The one mark of the other consoles the closed switcher can carry is the raised hand: a count says nothing
    // that asks for the user.
    let othersWaiting = consoles.contains { $0.id != current?.id && store.badge(console: $0.id) == .waiting }
    Menu {
      ForEach(consoles, id: \.id) { console in
        let badge = store.badge(console: console.id)
        Button {
          navigation.showConsole(console.id, sessions: store.sessions)
        } label: {
          // A menu item's second text is its subtitle, which VoiceOver reads; its image it does not. The current
          // console is told by the switcher's own value.
          if console.id == current?.id {
            Label(console.name, systemImage: "checkmark")
          } else if badge == .waiting {
            Text(verbatim: console.name)
            Text(verbatim: l.shared(ShownStatus.waitingUser.labelKey))
            Image(systemName: "hand.raised.fill")
          } else {
            Text(verbatim: console.name)
            if case .count(let count) = badge { Text(verbatim: l.countBadge(count)) }
          }
        }
      }
      Divider()
      Button {
        sheets?.present(ConsoleDialogs.newConsole(client: client, navigation: $navigation))
      } label: {
        Label(l.shared("rail.newConsole"), systemImage: "plus")
      }
    } label: {
      HStack(spacing: 8) {
        ConsoleAvatar(name: current?.name ?? "", badge: current.flatMap { store.badge(console: $0.id) })
        Text(verbatim: current?.name ?? "")
          .font(.headline)
          .lineLimit(1)
        Image(systemName: "chevron.up.chevron.down")
          .font(.caption.weight(.semibold))
          .foregroundStyle(.secondary)
        if othersWaiting {
          Circle().fill(Color.orange).frame(width: 7, height: 7)
        }
      }
      .touchTarget()
    }
    .foregroundStyle(.primary)
    .accessibilityLabel(l.app("console.switch"))
    // The dot is told with the shown console's name, so VoiceOver hears what a glance at it says.
    .accessibilityValue(
      l.phrases([current?.name, othersWaiting ? l.app("console.switch.othersWaiting") : nil].compactMap { $0 }))
  }
}

/// A console's avatar: its initial on a tile, with its badge at the top trailing corner, where the desktop's rail puts
/// it: the waving hand on orange, or the count of its unarchived sessions on green, each in a dark foreground as the
/// desktop's badges are.
private struct ConsoleAvatar: View {
  var name: String
  var badge: ConsoleBadge?
  @Environment(\.localizer) private var l
  @Environment(\.layoutDirection) private var direction

  var body: some View {
    Text(verbatim: name.first.map { String($0).uppercased() } ?? "")
      .font(.subheadline.weight(.semibold))
      .foregroundStyle(.white)
      .frame(width: 28, height: 28)
      .background(Color.accentColor.gradient, in: RoundedRectangle(cornerRadius: 7))
      .overlay(alignment: .topTrailing) {
        if let badge {
          mark(badge)
            .overlay(Capsule().stroke(Color(white: 1, opacity: 0.9), lineWidth: 1.5))
            .offset(x: direction == .rightToLeft ? -5 : 5, y: -5)
            .accessibilityHidden(true)
        }
      }
  }

  /// The dark foreground of a badge on its bright fill.
  private static let foreground = Color.black.opacity(0.85)

  @ViewBuilder private func mark(_ badge: ConsoleBadge) -> some View {
    switch badge {
    case .waiting:
      // The status glyph's own hand, which waves as it does and stands still under reduced motion.
      StatusGlyph(.waitingUser, small: true, tint: Self.foreground)
        .scaleEffect(0.75)
        .frame(width: 14, height: 14)
        .background(Color.orange, in: Circle())
    case .count(let count):
      Text(verbatim: l.countBadge(count))
        .font(.system(size: 9, weight: .bold).monospacedDigit())
        .foregroundStyle(Self.foreground)
        .lineLimit(1)
        .fixedSize()
        .padding(.horizontal, 3.5)
        .frame(minWidth: 14, minHeight: 14)
        .background(Color.green, in: Capsule())
        // The overflow label is a number followed by a sign, read in that order in any language.
        .environment(\.layoutDirection, .leftToRight)
    }
  }
}

/// A project's row: its name, a chevron that folds it, and while folded the marker of its sessions' top status.
private struct ProjectRow<Badge: View>: View {
  var entry: ProjectEntry
  var collapsed: Bool
  var badge: Badge
  var toggle: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    // The git badge sits beside the row's button rather than in its label, so its failure mark stays an element
    // VoiceOver reaches; a tap anywhere else on the row folds it as the button does.
    HStack(spacing: 8) {
      Button(action: toggle) {
        HStack(spacing: 8) {
          DisclosureChevron(expanded: !collapsed)
          Image(systemName: "folder")
            .foregroundStyle(.secondary)
          Text(verbatim: entry.project.name)
            .fontWeight(.medium)
            .lineLimit(1)
          if entry.project.pinned {
            Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary)
          }
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(
        [entry.project.name, collapsed ? entry.top.map { l.shared($0.labelKey) } : nil].compactMap { $0 }
          .joined(separator: ", ")
      )
      .accessibilityExpanded(!collapsed)
      .accessibilityAddTraits(.isHeader)
      badge
      Spacer(minLength: 4)
      if collapsed, let top = entry.top {
        StatusGlyph(top, small: true).accessibilityHidden(true)
      }
    }
    .contentShape(Rectangle())
    .onTapGesture(perform: toggle)
  }
}

/// A session's row: its status glyph, its agent's mark, its title; selecting it shows the session.
struct SessionRow: View {
  var session: ControlOutput.Session
  var status: ShownStatus
  var nested: Bool
  var selected: Bool
  var provider: ControlOutput.ProviderInfo?
  var select: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    Button(action: select) {
      HStack(spacing: 8) {
        if nested {
          Image(systemName: "arrow.turn.down.right")
            .font(.caption2)
            .foregroundStyle(.tertiary)
            .flipsForRightToLeftLayoutDirection(true)
        }
        StatusGlyph(status)
        AgentMark(agent: session.agent, provider: provider)
        Text(verbatim: SessionFormat.title(session))
          .lineLimit(1)
        Spacer(minLength: 4)
        if session.pinned {
          Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary)
        }
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .listRowBackground(selected ? Color.accentColor.opacity(0.15) : nil)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(
      [SessionFormat.title(session), provider?.label ?? session.agent, l.shared(status.labelKey)]
        .joined(separator: ", ")
    )
    .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
  }
}

/// An agent's mark, drawn from the brand assets for the built-in agents; an agent the app has no mark for shows the
/// first letter of the short name the daemon serves for it.
struct AgentMark: View {
  var agent: String
  var provider: ControlOutput.ProviderInfo?
  var size: CGFloat = 14

  var body: some View {
    if Self.hasMark(agent) {
      Image("AgentMark/\(agent)", bundle: .main)
        .resizable()
        .scaledToFit()
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    } else {
      Text(verbatim: String((provider?.shortName ?? agent).prefix(1)).uppercased())
        .font(.system(size: size * 0.7, weight: .bold))
        .foregroundStyle(.secondary)
        .frame(width: size, height: size)
        .background(.quaternary, in: RoundedRectangle(cornerRadius: 3))
        .accessibilityHidden(true)
    }
  }

  static func hasMark(_ agent: String) -> Bool {
    #if canImport(UIKit)
      UIImage(named: "AgentMark/\(agent)") != nil
    #else
      false
    #endif
  }
}
