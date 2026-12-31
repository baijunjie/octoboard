import OctoboardClient
import OctoboardProtocol
import SwiftUI

struct ArchiveView: View {
  let client: DeviceClient
  let target: NavigationState.ArchiveTarget
  @Binding var navigation: NavigationState

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @State private var shown = ArchiveRows.pageSize

  var body: some View {
    let store = client.store
    let scope = store.archiveScope(for: target)
    let archived = scope.map { store.archivedSessions(in: $0) } ?? []
    let rows = ArchiveRows.rows(archived)
    Group {
      if archived.isEmpty {
        EmptyStateView(
          lucide: .archive, title: Text(verbatim: l.shared("sidebar.archive.empty")),
          message: Text(verbatim: l.emptyMessage("archive.sessions")))
      } else {
        List {
          Section {
            ForEach(rows.prefix(shown)) { row in
              ArchiveRow(client: client, session: row.session, nested: row.under != nil, navigation: $navigation)
            }
            if rows.count > shown {
              LoadingIndicator()
                .frame(maxWidth: .infinity)
                .accessibilityLabel(l.shared("archive.loadingMore"))
                .onAppear { shown += ArchiveRows.pageSize }
            }
          } header: {
            HStack {
              Text(verbatim: scopeName).textCase(nil)
              Spacer()
              Text(verbatim: l.shared("sidebar.focus.sessions", l.number(archived.count)))
            }
          }
        }
        .scrollEdgeFade()
        #if os(iOS)
          .listStyle(.insetGrouped)
        #endif
      }
    }
    .groupedPageBackground()
    .navigationTitle(Text(verbatim: l.shared(ArchiveRows.headingKey(target))))
    .toolbar {
      if !archived.isEmpty, let scope {
        ToolbarItem(placement: .primaryAction) {
          Button(role: .destructive) {
            sheets?.present(SessionActionDialogs.deleteArchived(client: client, scope: scope))
          } label: {
            Label(l.shared("archive.deleteAll"), lucide: .trash2)
          }
          .tint(.red)
          .disabled(archived.contains(where: \.locked))
        }
      }
    }
    .onChange(of: scope == nil, initial: true) { _, gone in if gone { navigation.closeArchive() } }
    .onChange(of: target) { shown = ArchiveRows.pageSize }
  }

  private var scopeName: String {
    switch target {
    case .project(let id): client.store.projects[id]?.name ?? ""
    case .workspace(let id): client.store.workspaces[id]?.name ?? ""
    }
  }
}

private struct ArchiveRow: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  let nested: Bool
  @Binding var navigation: NavigationState
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @ScaledMetric(relativeTo: .body) private var chevronSide: CGFloat = DisclosureChevron.defaultSize
  private(set) var columns = SidebarIconColumns()

  private static let spacing: CGFloat = 10
  private static let inset: CGFloat = 4

  var body: some View {
    let title = SessionFormat.title(session)
    let context = SessionContextUsage(session.context)
    // As in a session's row, the largest text sizes put the marks on a line of their own below the text.
    let stacked = dynamicTypeSize.isAccessibilitySize && (session.locked || context != nil)
    Button {
      select()
    } label: {
      VStack(spacing: 0) {
        HStack(spacing: Self.spacing) {
          if nested {
            LucideIcon.cornerDownRight.view(size: 14).foregroundStyle(.secondary)
              .flipsForRightToLeftLayoutDirection(true)
              .accessibilityHidden(true)
          }
          AgentMark(agent: session.agent, provider: client.store.provider(session.agent))
            .accessibilityHidden(true)
          VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: title).lineLimit(2)
            if let line = SessionFormat.modelLine(session) {
              Text(verbatim: line).font(.subheadline).foregroundStyle(.secondary)
            }
            if let ended = session.endedAt {
              Text(verbatim: l.shared("session.meta.archived", SessionFormat.date(ended, l)))
                .font(.caption).foregroundStyle(.secondary)
            }
          }
          Spacer(minLength: 0)
          if !stacked { marks(ring: context != nil) }
          DisclosureChevron(expanded: false)
        }
        if stacked {
          HStack(spacing: Self.spacing) { marks(ring: context != nil) }
            .frame(maxWidth: .infinity, minHeight: context != nil ? touchTargetSide : nil, alignment: .trailing)
        }
      }
      .padding(.leading, nested ? 16 : 0)
      .padding(.vertical, Self.inset)
      .contentShape(Rectangle())
    }
    .buttonStyle(RowTapStyle())
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isButton)
    .accessibilityAction { select() }
    .overlay(alignment: stacked ? .bottomTrailing : .trailing) {
      if let context {
        SessionContextMark(session: session.id, usage: context, hasRoomBefore: true)
          .padding(.trailing, stacked ? 0 : chevronSide + Self.spacing)
          .padding(.bottom, stacked ? Self.inset : 0)
      }
    }
    .sidebarRow()
    .modifier(
      ReopenSwipe(accessibilityLabel: l.shared("sidebar.session.reopenItem", l.isolated(title))) {
        select()
        SessionSelection.requestResume(session, client: client, localizer: l)
      }
    )
    .deleteSwipe(
      l.shared("common.delete"), available: !session.locked,
      accessibilityLabel: l.shared("sidebar.session.deleteItem", l.isolated(title)), ask: remove
    )
    // An archived session is bound to nothing it could be released from.
    .contextMenu {
      SessionMenu(client: client, session: session, navigation: $navigation, unbinding: .constant(nil))
    }
  }

  @ViewBuilder
  private func marks(ring: Bool) -> some View {
    if session.locked {
      LucideIcon.lock.view(size: 15).foregroundStyle(SemanticForeground.warningMark.color)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(l.app("session.mark.locked"))
    }
    if ring {
      // The ring's column. The ring itself lies over the row, beside its button for taps and VoiceOver.
      Color.clear.frame(width: columns.width, height: 0)
    }
  }

  private func select() {
    SessionSelection.select(session, client: client, navigation: $navigation, localizer: l, resume: false)
  }

  /// Deleting an archived session never used goes at once; otherwise through its confirmation.
  private func remove() {
    let hasBound = SessionRules.hasBoundSessions(client.store.sessions.values, owner: session.id)
    if SessionRules.isUnused(session, hasBoundSessions: hasBound) {
      SessionSelection.deleteUnused(session, client: client, localizer: l)
    } else {
      sheets?.present(SessionActionDialogs.delete(client: client, session: session))
    }
  }
}

/// The swipe that reopens an archived session. The system draws a swipe action's symbol white on its tint, whatever the
/// style of its label, so the symbol comes in its color already.
private struct ReopenSwipe: ViewModifier {
  let accessibilityLabel: String
  let reopen: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.self) private var environment

  func body(content: Content) -> some View {
    content.swipeActions(edge: .leading, allowsFullSwipe: false) {
      Button(action: reopen) {
        Label {
          Text(verbatim: l.shared("sidebar.session.reopen"))
        } icon: {
          LucideIcon.rotateCcw.image(colored: ContrastingInk.ink(on: .accentColor).resolve(in: environment))
        }
      }
      .tint(.accentColor)
      .accessibilityLabel(accessibilityLabel)
    }
  }
}

/// The confirmation of Delete all: how many archived sessions the view's scope holds, read live, so that the sessions
/// it covers when confirmed are the ones then archived; it closes by itself once the scope has none left.
struct DeleteArchivedSheet: View {
  let client: DeviceClient
  let scope: ArchiveScope
  @State private var options = SessionDeletionOptions()
  @Environment(\.sheets) private var sheets
  @Environment(\.localizer) private var l

  var body: some View {
    let store = client.store
    let direct = store.archivedSessions(in: scope)
    let all = store.deletedWithArchive(of: scope)
    let ids = all.map(\.id)
    ConfirmSheet(
      title: l.shared("dialog.deleteArchived.title"),
      subject: l.app("archiveView.deleteAll.message"),
      message: l.sentences(
        [l.shared("sidebar.focus.archived", l.number(direct.count))]
          + (scope.project == nil && all.count > direct.count
            ? [l.app("archiveView.deleteAll.alsoUnder", l.number(all.count - direct.count))] : [])),
      confirmLabel: l.shared("dialog.deleteArchived.confirm"), destructive: true,
      holding: options.isHolding(ids) || direct.contains(where: \.locked), client: client,
      details: deletionLines(options, many: true, store: store, l)
    ) {
      DeletionChoices(client: client, options: options, many: true)
    } onConfirm: {
      guard !store.archivedSessions(in: scope).contains(where: \.locked) else { return false }
      let request = SessionActionRequests.deleteArchived(
        scope: scope, trashRecords: options.movesRecords, cleanup: options.cleanup)
      await client.performAndWait(request.body, failureTitle: l.shared(request.failureTitleKey), keepTitle: true)
      // A refusal shows through the error center: the sheet closes either way.
      return true
    }
    .task(id: ids.sorted()) { await options.inspect(client: client, ids: ids.sorted()) }
    // Nothing left to delete: everything was deleted or reopened from elsewhere.
    .onChange(of: direct.isEmpty) { _, empty in if empty { sheets?.dismiss() } }
  }
}
