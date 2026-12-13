import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Settings' Memory section, ported from the desktop window's `MemorySection.tsx`: whether Octoboard's memory is on,
/// with the agents whose own memory such sessions turn off or leave as set; and the memory removed projects left
/// behind, which is there whatever the switch says, since turning memory off deletes nothing.
struct MemorySettings: View {
  let client: DeviceClient
  @Environment(\.localizer) private var l
  @State private var orphaned = OrphanedMemoryModel()

  var body: some View {
    let native = NativeMemory.agents(providers: client.store.providers, added: client.store.settings?.addedAgents)
    Section {
      DaemonSwitchRow(client: client, field: .memoryEnabled)
    } footer: {
      VStack(alignment: .leading, spacing: 4) {
        if !native.turnedOff.isEmpty {
          Text(verbatim: l.shared("settings.memory.enabled.nativeMemory.turnedOff", agents(native.turnedOff)))
        }
        if !native.kept.isEmpty {
          Text(verbatim: l.shared("settings.memory.enabled.nativeMemory.kept", agents(native.kept)))
        }
      }
    }
    Section {
      NavigationLink {
        OrphanedMemoryScreen(client: client, model: orphaned)
      } label: {
        LabeledContent {
          switch orphaned.status {
          case .ready where !orphaned.places.isEmpty:
            Text(verbatim: l.shared("settings.memory.leftBehind.count", orphaned.places.count))
          case .failed:
            Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
              .accessibilityLabel(Text(verbatim: l.shared("settings.memory.leftBehind.listFailed")))
          default:
            EmptyView()
          }
        } label: {
          SettingLabel(
            label: l.shared("settings.memory.leftBehind.title"),
            description: l.shared("settings.memory.leftBehind.description"))
        }
      }
      .id("memory.leftBehind")
    }
    .task { await orphaned.follow(client) }
  }

  private func agents(_ ids: [String]) -> String {
    l.isolatedList(ids.map { l.providerLabel($0, client.store.providers) })
  }
}

/// The memory removed projects left behind, one place to a row, each deleted after asking, or all at once. The list
/// follows deletions made here or elsewhere, and says when nothing is left.
private struct OrphanedMemoryScreen: View {
  let client: DeviceClient
  let model: OrphanedMemoryModel
  @Environment(\.localizer) private var l
  @State private var deleting: ControlOutput.OrphanedMemory?
  @State private var deletingAll = false
  @State private var failure: DialogFailure?

  var body: some View {
    Group {
      switch model.status {
      case .loading:
        ProgressView()
      case .failed:
        ContentUnavailableView {
          Label(l.shared("settings.memory.leftBehind.listFailed"), systemImage: "exclamationmark.triangle")
        } description: {
          Text(verbatim: model.failure.map { l.sentence($0) } ?? l.shared("connection.disconnected"))
          FailureDetails(model.failure.flatMap { l.unwordedText($0) })?.inUnavailableView()
        } actions: {
          Button(l.shared("error.tryAgain")) { Task { await model.list(client) } }
        }
      case .ready:
        if model.places.isEmpty {
          ContentUnavailableView(l.shared("settings.memory.leftBehind.empty"), systemImage: "brain")
        } else {
          List(model.places, id: \.key) { place in
            row(place)
              .swipeActions {
                Button(role: .destructive) {
                  deleting = place
                } label: {
                  Label(l.shared("common.delete"), systemImage: "trash")
                }
              }
          }
        }
      }
    }
    .navigationTitle(Text(verbatim: l.shared("settings.memory.leftBehind.title")))
    .navigationBarTitleDisplayModeInline()
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Button(l.shared("settings.memory.leftBehind.deleteAll"), role: .destructive) {
          deletingAll = true
        }
        .disabled(model.places.isEmpty)
      }
    }
    .confirmationDialog(
      l.shared("settings.memory.leftBehind.deleteTitle"),
      isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
      titleVisibility: .visible, presenting: deleting
    ) { place in
      Button(l.shared("common.delete"), role: .destructive) {
        deleting = nil
        send(
          .deleteOrphanedMemory(.init(hostId: place.hostId, path: place.path)),
          title: l.shared("settings.memory.leftBehind.deleteFailedTitle"))
      }
      Button(l.shared("common.cancel"), role: .cancel) { deleting = nil }
    } message: { place in
      Text(
        verbatim: l.shared("settings.memory.leftBehind.deleteSubject", l.isolated(place.path), l.isolated(host(place)))
          + "\n"
          + l.shared("settings.memory.leftBehind.deleteMessage", place.entries))
    }
    .typeToConfirmDeletion(
      isPresented: $deletingAll, title: l.shared("settings.memory.leftBehind.deleteAllTitle"),
      confirmLabel: l.shared("settings.memory.leftBehind.deleteAll"),
      message: l.shared("settings.memory.leftBehind.deleteAllSubject", model.places.count) + "\n"
        + l.shared("settings.memory.leftBehind.deleteAllMessage", model.places.reduce(0) { $0 + $1.entries })
    ) {
      send(.deleteOrphanedMemories, title: l.shared("settings.memory.leftBehind.deleteFailedTitle"))
    }
    .dialogFailure($failure)
  }

  /// The name the daemon knows the place's machine by, or a neutral word for one it does not list.
  private func host(_ place: ControlOutput.OrphanedMemory) -> String {
    client.store.hosts.first { $0.id == place.hostId }?.name ?? l.shared("settings.memory.leftBehind.unknownHost")
  }

  private func row(_ place: ControlOutput.OrphanedMemory) -> some View {
    TimelineView(.periodic(from: .now, by: 30)) { context in
      let justNow = abs(context.date.timeIntervalSince(Date(epochMilliseconds: place.updatedAt))) < 60
      VStack(alignment: .leading, spacing: 2) {
        // A path reads left to right whatever the interface's direction, cut in its middle where it is long.
        Text(verbatim: HostPath.display(place.path, paths: client.store.hostPaths))
          .font(.body.monospaced())
          .lineLimit(1)
          .truncationMode(.middle)
          .environment(\.layoutDirection, .leftToRight)
        Text(
          verbatim: justNow
            ? l.shared("settings.memory.leftBehind.detailsNow", l.isolated(host(place)), place.entries)
            : l.shared(
              "settings.memory.leftBehind.details", l.isolated(host(place)), place.entries,
              RelativeTime.text(place.updatedAt, now: context.date, l))
        )
        .font(.caption)
        .foregroundStyle(.secondary)
      }
    }
  }

  private func send(_ body: ControlInput.RequestBody, title: String) {
    Task {
      do {
        _ = try await client.request(body)
      } catch {
        failure = l.failure(error, title: title)
      }
    }
  }
}

extension ControlOutput.OrphanedMemory {
  /// What tells places apart: the machine and the path.
  var key: String { "\(hostId)\u{0}\(path)" }
}
