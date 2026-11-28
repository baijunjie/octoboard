import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The archive view over the session view, for `target` ("The archive view" in `docs/product/archive-view.md`): every
/// archived session of a project, of a console session or of a console, most recently archived first, 30 rows at a
/// time, with Reopen and Delete on each row, Delete all in the header and Close. It covers the session area only;
/// selecting a row shows that session, still archived, and closes the view.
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
    VStack(spacing: 0) {
      header(scope: scope, count: archived.count)
      Divider()
      if archived.isEmpty {
        ContentUnavailableView(l.shared("sidebar.archive.empty"), systemImage: "archivebox")
          .frame(maxHeight: .infinity)
      } else {
        List {
          ForEach(rows.prefix(shown)) { row in
            ArchiveRow(
              client: client, session: row.session, nested: row.under != nil,
              selected: navigation.selectedSession == row.id, navigation: $navigation
            )
          }
          if rows.count > shown {
            HStack {
              Spacer()
              ProgressView()
              Spacer()
            }
            .accessibilityLabel(l.shared("archive.loadingMore"))
            // The end came into view: 30 more rows.
            .onAppear { shown += ArchiveRows.pageSize }
          }
        }
        .listStyle(.plain)
      }
    }
    .background(.background)
    // What the view is for no longer exists (a project removed, a console session deleted): it closes by itself.
    .onChange(of: scope == nil, initial: true) { _, gone in if gone { navigation.closeArchive() } }
    .onChange(of: target) { shown = ArchiveRows.pageSize }
  }

  private func header(scope: ArchiveScope?, count: Int) -> some View {
    HStack(alignment: .firstTextBaseline) {
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: l.shared("sidebar.focus.sessions", l.number(count))).font(.caption).foregroundStyle(.secondary)
        Text(verbatim: l.shared(ArchiveRows.headingKey(target))).font(.headline)
      }
      Spacer(minLength: 8)
      if count > 0, let scope {
        Button(role: .destructive) {
          sheets?.present(SessionActionDialogs.deleteArchived(client: client, scope: scope))
        } label: {
          Text(verbatim: l.shared("archive.deleteAll")).touchTarget()
        }
      }
      Button {
        navigation.closeArchive()
      } label: {
        Text(verbatim: l.shared("common.close")).touchTarget()
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
  }
}

/// One archived session's row: its agent's mark, title and model line, the dates, and Reopen and Delete, which show
/// at all times since a touch screen cannot hover.
private struct ArchiveRow: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  let nested: Bool
  let selected: Bool
  @Binding var navigation: NavigationState
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets

  var body: some View {
    let title = SessionFormat.title(session)
    HStack(spacing: 8) {
      if nested {
        Image(systemName: "arrow.turn.down.right").font(.caption2).foregroundStyle(.tertiary)
          .flipsForRightToLeftLayoutDirection(true)
      }
      Button {
        SessionSelection.select(session, client: client, navigation: $navigation, localizer: l, resume: false)
      } label: {
        HStack(alignment: .top, spacing: 8) {
          AgentMark(agent: session.agent, provider: client.store.provider(session.agent)).padding(.top, 3)
          VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: title).lineLimit(1)
            if let line = SessionFormat.modelLine(session) {
              Text(verbatim: line).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            dates
          }
          Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      Button {
        SessionSelection.select(session, client: client, navigation: $navigation, localizer: l, resume: false)
        SessionSelection.requestResume(session, client: client, localizer: l)
      } label: {
        Image(systemName: "arrow.counterclockwise").frame(width: 32, height: 32).touchTarget()
      }
      .buttonStyle(.bordered)
      .accessibilityLabel(l.shared("sidebar.session.reopenItem", l.isolated(title)))
      Button(role: .destructive) {
        remove()
      } label: {
        Image(systemName: "trash").frame(width: 32, height: 32).touchTarget()
      }
      .buttonStyle(.bordered)
      .disabled(session.locked)
      .accessibilityLabel(l.shared("sidebar.session.deleteItem", l.isolated(title)))
    }
    .listRowBackground(selected ? Color.accentColor.opacity(0.15) : nil)
    .padding(.leading, nested ? 16 : 0)
    .contextMenu { SessionMenu(client: client, session: session, navigation: $navigation) }
    .accessibilityElement(children: .contain)
  }

  private var dates: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let ended = session.endedAt {
        Text(verbatim: l.shared("session.meta.archived", SessionFormat.date(ended, l)))
      }
      Text(verbatim: l.shared("session.meta.created", SessionFormat.date(session.startedAt, l)))
    }
    .font(.caption2)
    .foregroundStyle(.secondary)
  }

  /// Deleting an archived session never used goes at once; otherwise through its confirmation.
  private func remove() {
    let hasBound = SessionRules.hasBoundSessions(client.store.sessions.values, owner: session.id)
    if SessionRules.isUnused(session, hasBoundSessions: hasBound) {
      SessionSelection.send(SessionActionRequests.deleteUnused(session), client: client, localizer: l)
    } else {
      sheets?.present(SessionActionDialogs.delete(client: client, session: session))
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
          + (scope.project == nil && scope.consoleSession == nil && all.count > direct.count
            ? [l.app("archiveView.deleteAll.alsoUnder", l.number(all.count - direct.count))] : [])),
      confirmLabel: l.shared("dialog.deleteArchived.confirm"), destructive: true, holding: options.isHolding(ids)
    ) {
      DeletionChoices(client: client, options: options, many: true)
    } onConfirm: {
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
