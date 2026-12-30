import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The folder, title and Git summary form the disclosure target. Row actions stay beside it so they receive their own taps.
struct SidebarProjectRow: View {
  nonisolated static let horizontalInset: CGFloat = 16
  nonisolated static let verticalInset: CGFloat = 6
  static let iconSpacing: CGFloat = 8

  let entry: ProjectEntry
  let collapsed: Bool
  let client: DeviceClient
  @Binding var navigation: NavigationState
  /// The project whose changes are asked about, held by the list since its rows come and go.
  @Binding var restoring: ControlOutput.Project?
  let canOpen: Bool
  let newSession: () -> Void
  let toggle: () -> Void

  @Environment(\.localizer) private var l
  @ScaledMetric(relativeTo: .subheadline) private var iconSize: CGFloat = 16
  private(set) var columns = SidebarIconColumns()

  var body: some View {
    let badge = GitBadgeModel(client.store.gitStatuses[entry.id])
    HStack(spacing: 0) {
      disclosure(badge)
      controls(badge?.glyph == .failed ? badge : nil)
    }
    .confirmingRestore($restoring, project: entry.project, client: client)
    .listRowInsets(
      EdgeInsets(
        top: Self.verticalInset, leading: Self.horizontalInset, bottom: Self.verticalInset,
        trailing: Self.horizontalInset - columns.menuOverhang)
    )
  }

  private func disclosure(_ badge: GitBadgeModel?) -> some View {
    Button(action: toggle) {
      VStack(alignment: .leading, spacing: 3) {
        HStack(alignment: .firstTextBaseline, spacing: Self.iconSpacing) {
          folderIcon
            .foregroundStyle(.secondary)
            .frame(width: iconSize, height: iconSize)
            .alignmentGuide(.firstTextBaseline) { $0.height * 0.8 }
            .accessibilityHidden(true)
          SidebarText(entry.project.name)
            .font(.subheadline)
            .fontWeight(.medium)
            .foregroundStyle(entry.isActive ? .primary : .secondary)
            .layoutPriority(1)
        }
        if let badge {
          ProjectBadge(badge: badge, iconSize: iconSize)
        }
      }
      .padding(.vertical, 8)
      .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
      .contentShape(Rectangle())
    }
    .buttonStyle(RowTapStyle())
    .accessibilityAction { toggle() }
    .accessibilityLabel(
      l.phrases(
        [spokenName, entry.top.map { l.shared($0.labelKey) }, badge.map { ProjectBadge.label($0, l) }]
          .compactMap { $0 })
    )
    .accessibilityExpanded(!collapsed)
    .accessibilityAddTraits(.isHeader)
    .accessibilityIdentifier("project-fold-\(entry.id)")
    .contextMenu { projectMenu }
  }

  private var spokenName: String {
    entry.project.pinned
      ? l.shared("sidebar.project.ariaLabelPinned", l.isolated(entry.project.name))
      : entry.project.name
  }

  private var folderIcon: some View {
    Image(lucide: collapsed ? .folder : .folderOpen)
      .resizable()
      .flipsForRightToLeftLayoutDirection(true)
  }

  private func controls(_ failure: GitBadgeModel?) -> some View {
    let pinned = entry.project.pinned
    let adjacent = failure != nil && !pinned
    let overhang = columns.menuOverhang
    return HStack(spacing: 0) {
      if collapsed, let top = entry.top {
        StatusGlyph(top, small: true)
          .frame(width: columns.width)
          .accessibilityHidden(true)
          .ignoresTaps()
          .padding(.trailing, failure != nil || !pinned ? -overhang : 0)
          .zIndex(1)
      }
      if let failure {
        ProjectGitFailureButton(client: client, project: entry.project, badge: failure)
          .padding(.trailing, pinned ? -overhang : 0)
      }
      if pinned {
        LucideIcon.pin.view(size: 14)
          .frame(width: columns.width)
          .foregroundStyle(SemanticForeground.muted.color)
          .accessibilityHidden(true)
          .ignoresTaps()
          .zIndex(1)
      }
      DimmingTapButton(name: l.shared("sidebar.focus.newSessionIn", l.isolated(entry.project.name)), action: newSession)
      {
        // Adjacent actions meet halfway between glyphs. Only decorative marks can share their empty margins.
        ListActionIcon(lucide: .plus)
          .frame(width: columns.menuWidth)
          .padding(.leading, adjacent ? -overhang : 0)
          .contentShape(Rectangle())
      }
      .padding(.leading, pinned ? -overhang : 0)
      .disabled(!canOpen)
      .accessibilityIdentifier("project-new-session-\(entry.id)")
    }
    .fixedSize(horizontal: true, vertical: false)
  }

  private var projectMenu: some View {
    ProjectMenu(
      client: client, project: entry.project, navigation: $navigation, restoring: $restoring)
  }
}
