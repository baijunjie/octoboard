import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The processes overview (`docs/product/processes-on-the-rail.md`) as a sheet: the running process trees counted per
/// console session and per project, each row leading to the Processes panel that lists them. It lists no process itself
/// and offers no Stop or Keep: those are the panel's. It closes by itself when the last counted tree goes.
struct ProcessesOverviewScreen: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  let layout: PaneLayout
  @State private var model: ProcessCountsModel
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets

  init(
    client: DeviceClient, navigation: Binding<NavigationState>, layout: PaneLayout,
    counts: [ControlOutput.ProcessCount]?
  ) {
    self.client = client
    _navigation = navigation
    self.layout = layout
    _model = State(initialValue: ProcessCountsModel(counts: counts))
  }

  var body: some View {
    let overview = model.counts.map { ProcessOverview(counts: $0, store: client.store) }
    NavigationStack {
      List {
        Section {
          Text(verbatim: l.shared("processes.global.openPanelDescription"))
            .font(.subheadline)
            .foregroundStyle(.secondary)
          if let overview, !overview.isEmpty {
            Text(verbatim: l.shared("processes.global.totalMemory", values: ["size": l.size(overview.totalMemory)]))
              .font(.subheadline)
              .foregroundStyle(.secondary)
              .monospacedDigit()
          }
          if let error = model.error { refreshFailure(error) }
        }
        if let overview {
          group(
            overview.consoleSessions,
            heading: l.shared("processes.global.consoleSessionsWithCount", l.number(overview.consoleSessions.count)))
          group(
            overview.projects,
            heading: l.shared("processes.global.projectsWithCount", l.number(overview.projects.count)))
        } else {
          HStack {
            Spacer()
            ProgressView()
            Spacer()
          }
        }
      }
      .navigationTitle(l.shared("panel.processes.name"))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button {
            sheets?.dismiss()
          } label: {
            Text(verbatim: l.shared("common.close"))
          }
        }
      }
      .refreshable { await model.refresh(client) }
      .onChange(of: overview?.isEmpty) { _, empty in
        if empty == true { sheets?.dismiss() }
      }
    }
    // Read every 3 seconds while the overview is open.
    .task { await model.run(client, pace: ProcessCountsModel.live) }
  }

  @ViewBuilder
  private func group(_ rows: [ProcessRow], heading: String) -> some View {
    if !rows.isEmpty {
      Section {
        ForEach(rows) { row in
          Button {
            open(row)
          } label: {
            ProcessRowLabel(row: row).contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel(label(row))
        }
      } header: {
        Text(verbatim: heading)
      }
    }
  }

  /// A row's name for assistive technology: where it is, how many processes run there and their memory, as shown.
  private func label(_ row: ProcessRow) -> String {
    var values: [String: any CVarArg] = [
      "name": l.isolated(row.title), "count": row.trees, "size": l.size(row.memoryBytes),
    ]
    guard let console = row.console else { return l.shared("processes.global.showWithMemory", values: values) }
    values["console"] = l.isolated(console)
    return l.shared("processes.global.showInWithMemory", values: values)
  }

  /// A reading that failed keeps the last counts; the warning says so, with why where the app has words for it.
  private func refreshFailure(_ error: DaemonError) -> some View {
    let known = l.words(error)
    // The daemon's text the words leave out, or all of it where the app has no words for the failure.
    let detail = l.unwordedText(error) ?? (known ? nil : error.message)
    let text =
      known
      ? l.sentences([l.message(error), l.shared("processes.global.refreshFailed")])
      : l.shared("processes.global.refreshFailed")
    return VStack(alignment: .leading, spacing: 4) {
      Label {
        Text(verbatim: l.shared("processes.refreshFailedTitle")).fontWeight(.medium)
      } icon: {
        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
      }
      Text(verbatim: text).font(.subheadline)
      // The daemon's own text, which the app has no words for, stays behind a disclosure as a failure's details do.
      if let detail {
        DisclosureGroup {
          Text(verbatim: detail).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
            .environment(\.layoutDirection, .leftToRight)
        } label: {
          Text(verbatim: l.shared("error.diagnostics")).font(.caption)
        }
      }
    }
  }

  /// Closes the overview and opens the row's Processes panel; a row whose project or console session is gone opens
  /// nothing.
  private func open(_ row: ProcessRow) {
    let opened = navigation.openProcesses(of: row.owner, store: client.store, layout: layout)
    if opened { sheets?.dismiss() }
  }
}

/// A row of the overview: the owner's name and its console's, then the trees' memory, which is never cut, and their
/// count. At an accessibility text size the memory and the count go on a line of their own under the names, which
/// would otherwise be squeezed to nothing beside them.
private struct ProcessRowLabel: View {
  let row: ProcessRow
  @Environment(\.localizer) private var l
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    HStack(spacing: 8) {
      if dynamicTypeSize.isAccessibilitySize {
        VStack(alignment: .leading, spacing: 4) {
          names
          HStack(spacing: 8) { facts }
        }
        Spacer(minLength: 8)
      } else {
        names
        Spacer(minLength: 8)
        facts
      }
      Image(systemName: "chevron.forward").font(.footnote).foregroundStyle(.tertiary)
    }
  }

  private var names: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(verbatim: row.title).font(.body.weight(.semibold)).lineLimit(1)
      if let console = row.console {
        Text(verbatim: console).font(.caption).foregroundStyle(.secondary).lineLimit(1)
      }
    }
  }

  @ViewBuilder private var facts: some View {
    Text(verbatim: l.size(row.memoryBytes))
      .font(.caption)
      .foregroundStyle(.secondary)
      .monospacedDigit()
      .lineLimit(1)
      .fixedSize()
    CountBadge(count: row.trees)
  }
}
