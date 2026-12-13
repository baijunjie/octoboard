import Observation
import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The Processes panel's list for one owner, kept while its card is off screen (`docs/product/processes-panel.md`):
/// the trees as last read, whether the first reading failed or a later one did, and the session filter.
@MainActor
@Observable
final class ProcessesModel {
  enum Phase: Equatable {
    case loading
    /// The first reading failed; nothing is read again until Try again.
    case failed
    case loaded
  }

  var phase: Phase = .loading
  /// Why the first reading failed, for its pane's Error details.
  var failure: RequestError?
  var trees: [ControlOutput.ProcessTree] = []
  /// A reading after the first failed: the list shown may be out of date.
  var refreshFailed = false
  /// The session filtered on, in a project's panel.
  var filter: String?
  /// The sidebar selection the filter last followed.
  @ObservationIgnored var followedSelection: String?
  /// Trees confirmed away, left out until the next reading.
  var removed: Set<String> = []

  /// The key the model of `owner`'s list is kept under in `PanelModels`.
  static func key(_ owner: PaneOwner) -> String { "processes:\(owner)" }

  /// Reads the list once for `project` or `session`.
  func read(client: DeviceClient, project: String?, session: String?) async {
    do {
      let reply = try await client.request(ProcessList.request(project: project, session: session))
      guard case .processesListed(let listed) = reply else { return }
      trees = listed.trees
      removed = []
      phase = .loaded
      refreshFailed = false
    } catch .daemon(let error) where error.code == "session_not_running" {
      // A console session with no process lists none.
      trees = []
      phase = .loaded
      refreshFailed = false
    } catch {
      if phase == .loaded {
        refreshFailed = true
      } else {
        failure = error
        phase = .failed
      }
    }
  }
}

extension EnvironmentValues {
  /// The session selected in the sidebar, which a project's Processes panel filters on.
  @Entry var selectedSessionID: String? = nil
}

/// The content of the Processes panel of a project or a console session: the trees it follows, grouped by session
/// with the project's own processes after them, each with Stop and, on a project session's tree, Keep. Read again every
/// 3 seconds while on screen.
struct ProcessesPanel: View {
  let client: DeviceClient
  var owner: PaneOwner
  @Environment(\.panelModels) private var panelModels
  @Environment(\.selectedSessionID) private var selectedSession
  @Environment(\.localizer) private var l

  private var project: String? {
    if case .project(let project) = owner { project } else { nil }
  }

  private var consoleSession: String? {
    if case .consoleSession(let session) = owner { session } else { nil }
  }

  var body: some View {
    let model = panelModels?.model(ProcessesModel.key(owner)) { ProcessesModel() } ?? ProcessesModel()
    VStack(spacing: 0) {
      if let project {
        SessionFilter(client: client, project: project, model: model)
        Divider()
      }
      if model.refreshFailed {
        Label(l.shared("processes.refreshFailed"), systemImage: "exclamationmark.triangle.fill")
          .font(.footnote)
          .foregroundStyle(.orange)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 14)
          .padding(.vertical, 6)
      }
      content(model)
    }
    .task(id: "\(owner)") {
      followSelection(model)
      while !Task.isCancelled {
        if model.phase != .failed {
          await model.read(client: client, project: project, session: model.filter ?? consoleSession)
        }
        try? await Task.sleep(for: .seconds(3))
      }
    }
    .onChange(of: selectedSession) { followSelection(model) }
    .onChange(of: model.filter) {
      Task { await model.read(client: client, project: project, session: model.filter ?? consoleSession) }
    }
    .onChange(of: client.state) { _, state in
      if state == .connected {
        Task { await model.read(client: client, project: project, session: model.filter ?? consoleSession) }
      }
    }
  }

  @ViewBuilder
  private func content(_ model: ProcessesModel) -> some View {
    switch model.phase {
    case .loading:
      ProgressView { Text(verbatim: l.shared("processes.loading")) }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    case .failed:
      ContentUnavailableView {
        Label(l.shared("processes.listFailedTitle"), systemImage: "exclamationmark.triangle")
      } description: {
        Text(verbatim: l.shared("processes.listFailed"))
        // The desktop's pane keeps the failure's own text behind Details, under its fixed summary.
        FailureDetails(model.failure.flatMap { l.failureDetail($0) })?.inUnavailableView()
      } actions: {
        Button(l.shared("error.tryAgain")) {
          model.phase = .loading
          Task { await model.read(client: client, project: project, session: model.filter ?? consoleSession) }
        }
      }
    case .loaded:
      let trees = model.trees.filter { !model.removed.contains($0.id) }
      let sections = ProcessList.sections(trees, filter: project == nil ? nil : model.filter)
      if sections.isEmpty {
        ContentUnavailableView {
          Label(l.shared("processes.empty"), systemImage: "waveform.path.ecg.rectangle")
        } description: {
          Text(
            verbatim: l.shared(
              project != nil && model.filter == nil ? "processes.empty.allSessions" : "processes.empty.session"))
        }
      } else {
        list(sections, model: model)
      }
    }
  }

  private func list(_ sections: ProcessList.Sections, model: ProcessesModel) -> some View {
    let grouped = project != nil && model.filter == nil
    return List {
      if !sections.sessions.isEmpty {
        Section {
          ForEach(sections.sessions, id: \.session) { group in
            if grouped {
              Text(verbatim: sessionName(group.session))
                .font(.subheadline.weight(.medium))
                .lineLimit(1)
                .listRowSeparator(.hidden)
            }
            ForEach(group.trees, id: \.id) { tree in
              ProcessCard(
                client: client, tree: tree, offersKeep: ProcessList.offersKeep(tree, inProjectPanel: project != nil)
              ) {
                model.removed.insert(tree.id)
                Task { await model.read(client: client, project: project, session: model.filter ?? consoleSession) }
              }
            }
          }
        } header: {
          SectionNote(
            heading: grouped ? l.shared("processes.sessions") : nil, note: l.shared("processes.panelMessage"))
        }
      }
      if !sections.project.isEmpty {
        Section {
          ForEach(sections.project, id: \.id) { tree in
            ProcessCard(client: client, tree: tree, offersKeep: false) {
              model.removed.insert(tree.id)
              Task { await model.read(client: client, project: project, session: model.filter ?? consoleSession) }
            }
          }
        } header: {
          SectionNote(heading: l.shared("processes.project"), note: l.shared("processes.project.note"))
        }
      }
    }
    .listStyle(.plain)
  }

  private func sessionName(_ id: String) -> String {
    client.store.sessions[id].map(SessionFormat.title) ?? l.shared("processes.sessionUnknown")
  }

  private func followSelection(_ model: ProcessesModel) {
    guard let project, model.followedSelection != selectedSession else { return }
    model.followedSelection = selectedSession
    model.filter = ProcessList.filter(following: selectedSession, project: project, sessions: client.store.sessions)
  }
}

/// A category's heading and note, which stay at the top of the list while the category scrolls through it.
private struct SectionNote: View {
  var heading: String?
  var note: String

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      if let heading {
        Text(verbatim: heading).font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
      }
      Text(verbatim: note).font(.footnote).foregroundStyle(.secondary)
    }
    .textCase(nil)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// A project's session filter: all sessions, or one of the project's sessions that are not archived.
private struct SessionFilter: View {
  let client: DeviceClient
  var project: String
  @Bindable var model: ProcessesModel
  @Environment(\.localizer) private var l

  var body: some View {
    let choices = ProcessList.filterChoices(project: project, sessions: client.store.sessions, filter: model.filter)
    HStack {
      Text(verbatim: l.shared("processes.sessionFilter.label")).foregroundStyle(.secondary)
      Spacer(minLength: 8)
      Picker(selection: $model.filter) {
        Text(verbatim: l.shared("processes.allSessions")).tag(String?.none)
        ForEach(choices, id: \.id) { session in
          Text(verbatim: SessionFormat.title(session)).tag(String?.some(session.id))
        }
      } label: {
        Text(verbatim: l.shared("processes.sessionFilter"))
      }
      .pickerStyle(.menu)
      .lineLimit(1)
    }
    .font(.subheadline)
    .padding(.leading, 14)
    .padding(.trailing, 4)
    .padding(.vertical, 2)
  }
}

/// A tree's card: its command, its working directory, a line of facts, and Keep and Stop, each asking first.
private struct ProcessCard: View {
  let client: DeviceClient
  var tree: ControlOutput.ProcessTree
  var offersKeep: Bool
  var onDone: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      ProcessSummary(tree: tree, wrapsCommand: false)
      HStack(alignment: .firstTextBaseline) {
        TimelineView(.periodic(from: .now, by: 30)) { context in
          Text(verbatim: ProcessFacts.line(tree, now: context.date, l))
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }
        Spacer(minLength: 8)
        if offersKeep {
          let unkeepable = ProcessList.unkeepableKey(tree)
          Button {
            confirm(.keep)
          } label: {
            Text(verbatim: l.shared("processes.keep")).touchTarget()
          }
          .disabled(unkeepable != nil)
          .accessibilityLabel(l.shared("processes.keepNamed", l.isolated(command)))
          .accessibilityHint(unkeepable.map { l.shared($0) } ?? "")
        }
        Button(role: .destructive) {
          confirm(.stop)
        } label: {
          Text(verbatim: l.shared("processes.stop")).touchTarget()
        }
        .foregroundStyle(.red)
        .accessibilityLabel(l.shared("processes.stopNamed", l.isolated(command)))
      }
      .buttonStyle(.borderless)
      .font(.subheadline)
      if offersKeep, let unkeepable = ProcessList.unkeepableKey(tree) {
        Text(verbatim: l.shared(unkeepable)).font(.caption2).foregroundStyle(.secondary)
      }
    }
    .padding(10)
    .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
    .listRowSeparator(.hidden)
    .listRowInsets(EdgeInsets(top: 4, leading: 10, bottom: 4, trailing: 10))
  }

  private var command: String {
    tree.command.isEmpty ? l.shared("processes.commandUnknown") : tree.command
  }

  private func confirm(_ action: ProcessConfirmation.Action) {
    sheets?.present(
      SheetRoute(id: "process-\(action)-\(tree.id)") {
        ProcessConfirmation(client: client, tree: tree, action: action, onDone: onDone)
      })
  }
}

/// A tree's command and working directory.
private struct ProcessSummary: View {
  var tree: ControlOutput.ProcessTree
  var wrapsCommand: Bool
  var stopping = false
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Label {
        Text(verbatim: tree.command.isEmpty ? l.shared("processes.commandUnknown") : tree.command)
          .font(.subheadline.monospaced())
          .lineLimit(wrapsCommand ? nil : 1)
          .truncationMode(.tail)
          .textSelection(.enabled)
      } icon: {
        Image(systemName: stopping ? "play.slash.fill" : "play.fill")
          .foregroundStyle(stopping ? .red : .green)
      }
      Label {
        HStack(spacing: 6) {
          Text(verbatim: tree.cwd.map(WirePath.displayed) ?? l.shared("processes.cwdUnknown"))
            .font(.caption)
            .lineLimit(1)
            .truncationMode(.head)
          if tree.cwdMissing {
            SoftBadge(l.shared("processes.cwdDeleted"), tint: .orange)
          }
        }
      } icon: {
        Image(systemName: tree.cwd == nil ? "folder.badge.minus" : "folder")
      }
      .foregroundStyle(.secondary)
    }
  }
}

/// The facts of a tree, worded as the desktop window words them (`process/processFacts.ts`).
enum ProcessFacts {
  static func line(_ tree: ControlOutput.ProcessTree, now: Date, _ l: Localizer) -> String {
    var facts = [
      l.shared("processes.memory", l.size(tree.memoryBytes))
    ]
    if !tree.ports.isEmpty {
      facts.append(l.shared("processes.ports", l.isolatedList(tree.ports.map(String.init)), tree.ports.count))
    }
    let started = Date(epochMilliseconds: tree.startedAt)
    if now.timeIntervalSince(started) < 60 {
      facts.append(l.shared("processes.startedNow"))
    } else {
      let formatter = RelativeDateTimeFormatter()
      formatter.locale = l.locale
      formatter.unitsStyle = .full
      facts.append(l.shared("processes.started", formatter.localizedString(for: started, relativeTo: now)))
    }
    if tree.processCount > 1 {
      facts.append(l.shared("processes.childCount", tree.processCount - 1))
    }
    return facts.joined(separator: " · ")
  }
}

/// Stop process or Keep process: the tree whole, what will happen, and the button that does it. A failure is shown
/// over it and keeps it open; once done the tree leaves the list and a toast says so.
private struct ProcessConfirmation: View {
  enum Action: String {
    case stop
    case keep
  }

  let client: DeviceClient
  var tree: ControlOutput.ProcessTree
  var action: Action
  var onDone: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts
  @State private var failure: DialogFailure?

  var body: some View {
    ConfirmSheet(
      title: l.shared(action == .stop ? "processes.stopTitle" : "processes.keepTitle"),
      subject: l.shared(action == .stop ? "processes.stopMessage" : "processes.keepMessage"), message: nil,
      confirmLabel: l.shared(action == .stop ? "processes.stop" : "processes.keep"),
      destructive: action == .stop, failure: $failure,
      extra: {
        Section {
          ProcessSummary(tree: tree, wrapsCommand: true, stopping: action == .stop)
          Text(verbatim: ProcessFacts.line(tree, now: .now, l)).font(.caption).foregroundStyle(.secondary)
        }
      },
      onConfirm: { await perform() }
    )
  }

  private func perform() async -> Bool {
    let title = l.shared(action == .stop ? "processes.stopFailedTitle" : "processes.keepFailedTitle")
    do {
      let reply = try await client.request(
        action == .stop ? .stopProcesses(.init(ids: [tree.id])) : .keepProcesses(.init(ids: [tree.id])))
      if case .processesStopped(let stopped) = reply, let left = stopped.notStopped?.first {
        failure = DialogFailure(title: title, message: l.shared(ProcessList.notStoppedKey(left)))
        return false
      }
      let done =
        switch reply {
        case .processesStopped(let stopped): stopped.ids.contains(tree.id)
        case .processesKept(let kept): kept.ids.contains(tree.id)
        default: false
        }
      onDone()
      // A tree that had already gone raises no notice.
      if done { toasts?.show(kind: "process", l.shared(action == .stop ? "processes.stopped" : "processes.kept")) }
      return true
    } catch .daemon(let error) {
      failure = DialogFailure(title: title, error: error)
      return false
    } catch {
      failure = DialogFailure(title: title, message: l.shared("connection.error.connectionClosed"))
      return false
    }
  }
}
