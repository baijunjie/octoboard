import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A place in the page's navigation stack.
private enum TaskRoute: Hashable {
  case task(String)
  case new
}

extension DeviceStore {
  /// What a task starts a session in: its project's name where it has one, else its workspace's, and the same as a
  /// sentence part.
  func taskTarget(workspace: String, project: String?, _ l: Localizer) -> (name: String, words: String) {
    let workspaceName = workspaces[workspace]?.name ?? ""
    if let project {
      let name = projects[project]?.name ?? ""
      return (name, l.shared("scheduledTasks.form.target.project", l.isolated(name)))
    }
    return (workspaceName, l.shared("scheduledTasks.form.target.hub", l.isolated(workspaceName)))
  }
}

struct ScheduledTasksScreen: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  @State private var path: [TaskRoute] = []
  @Environment(\.homeWindowWidth) private var windowWidth
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.usesHomeColumns) private var usesHomeColumns
  @Environment(\.homePicker) private var homePicker
  @State private var editor = TaskEditor()
  @State private var newDraft: TaskDraft?
  let isActive: Bool
  let onOpenSession: () -> Void

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @State private var deleting: ControlOutput.ScheduledTask?
  @State private var failure: DialogFailure?

  private var tasks: ScheduledTaskStore { client.scheduledTasks }
  private var canAdd: Bool { !client.store.workspaces.isEmpty }

  var body: some View {
    ZStack {
      if usesHomeColumns {
        HomeSplitView {
          taskList.disabled(path.last == .new)
        } detail: {
          if let route = path.last {
            NavigationStack {
              destination(route).id(route)
            }
          } else {
            content.groupedPageBackground()
          }
        }
      } else {
        NavigationStack(path: $path) {
          taskList.navigationDestination(for: TaskRoute.self, destination: destination)
        }
      }
    }
    #if os(iOS)
      .homeTabBar(.scheduledTasks, hidden: usesHomeColumns ? homePicker != nil : !path.isEmpty)
    #endif
    .dialogFailure($failure)
    .task(id: client.store.snapshots) {
      guard client.store.hasSnapshot else { return }
      await tasks.refresh(client)
    }
    .onChange(of: tasks.tasks?.map(\.id), initial: true) { _, ids in
      guard let ids else { return }
      if case .task(let id) = path.first, !ids.contains(id) {
        path.removeFirst()
      }
      selectFirstIfNeeded()
    }
    .onChange(of: usesHomeColumns) { selectFirstIfNeeded() }
    .onChange(of: path) { _, path in
      if path.last != .new { newDraft = nil }
      if path.isEmpty {
        editor = TaskEditor()
        selectFirstIfNeeded()
      }
    }
    .onChange(of: readyTaskRequest, initial: true) { _, task in
      guard let task else { return }
      client.taskPageRequest = nil
      if tasks.task(task) != nil { open(.task(task)) }
    }
  }

  private var taskList: some View {
    Group {
      if usesHomeColumns {
        taskRows.listStyle(.sidebar)
          .homeSidebarTitle(l.tasksTitle)
      } else {
        content.groupedPageBackground()
          .navigationTitle(l.tasksTitle.navigationTitle(width: windowWidth, size: typeSize, large: false))
          .navigationBarTitleDisplayModeInline()
      }
    }
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Button {
          open(.new)
        } label: {
          Label(l.shared("scheduledTasks.new"), lucide: .plus)
        }
        .disabled(!canAdd || tasks.tasks == nil)
      }
    }
  }

  @ViewBuilder private func destination(_ route: TaskRoute) -> some View {
    switch route {
    case .task(let id):
      ScheduledTaskDetail(
        client: client, taskID: id, navigation: $navigation, onOpenSession: onOpenSession, editor: editor
      )
    case .new:
      NewTaskScreen(
        client: client, workspaceID: navigation.workspaceID, draft: $newDraft,
        onCancel: { if path.last == .new { path.removeLast() } }
      ) {
        select(.task($0))
      }
    }
  }

  private func selectFirstIfNeeded() {
    guard usesHomeColumns, path.isEmpty, let first = tasks.tasks?.first else { return }
    let requested = readyTaskRequest.flatMap { tasks.task($0) }
    select(.task(requested?.id ?? first.id))
  }

  private func select(_ route: TaskRoute) {
    if route == .new {
      path.append(route)
    } else {
      editor = TaskEditor()
      path = [route]
    }
  }

  private func open(_ route: TaskRoute) {
    guard path.last != route else { return }
    #if os(iOS)
      // Finish marked text before checking the draft and keep the input candidates off the discard popover.
      if usesHomeColumns, case .task = path.last {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
      }
    #endif
    if case .task = path.last, editor.draft != nil {
      editor.leaving = UnsavedLeave { select(route) }
    } else {
      select(route)
    }
  }

  private var readyTaskRequest: String? {
    guard isActive, tasks.tasks != nil, sheets?.current == nil, let task = client.taskPageRequest else { return nil }
    guard path.last != .new, editor.draft?.busy != true else { return nil }
    return usesHomeColumns || path.isEmpty || path.first == .task(task) ? task : nil
  }

  @ViewBuilder private var content: some View {
    if let list = tasks.tasks {
      if list.isEmpty {
        EmptyStateView(
          lucide: .clock, title: Text(verbatim: l.shared(canAdd ? "scheduledTasks.empty" : "welcome.heading")),
          message: Text(
            verbatim: l.shared(canAdd ? "scheduledTasks.empty.description" : "scheduledTasks.noWorkspaces.description"))
        ) {
          if canAdd {
            EmptyStateActionButton(action: { open(.new) }) {
              Label(l.shared("scheduledTasks.new"), lucide: .plus)
            }
          } else {
            // A task starts its session in a workspace, so there is nothing to make until there is one. The page comes
            // back once the workspace dialog closes, which takes the device's one sheet meanwhile.
            EmptyStateActionButton(action: addWorkspace) {
              Label(l.shared("rail.newWorkspace"), lucide: .plus)
            }
          }
        }
      } else if !usesHomeColumns {
        taskRows
      }
    } else if let failure = tasks.failure {
      ContentUnavailableView {
        Label(l.shared("scheduledTasks.listFailedTitle"), lucide: .circleAlert)
      } description: {
        Text(verbatim: l.sentence(failure))
        FailureDetails(l.unwordedText(failure))?.inUnavailableView()
      } actions: {
        Button(l.shared("error.tryAgain")) { Task { await tasks.refresh(client) } }
      }
    } else {
      LoadingIndicator()
    }
  }

  private var selection: Binding<TaskRoute?> {
    Binding(get: { path.last }, set: { if let route = $0 { open(route) } })
  }

  private var taskRows: some View {
    TimelineView(.everyMinute) { context in
      List(selection: usesHomeColumns ? selection : nil) {
        ForEach(tasks.tasks ?? [], id: \.id) { task in
          HomeDestinationRow(route: TaskRoute.task(task.id)) {
            TaskRow(client: client, task: task, now: context.date.epochMilliseconds) { open(.task(task.id)) }
          }
          .contextMenu { TaskMenu(client: client, task: task, deleting: $deleting, failure: $failure) }
          .deleteSwipe(
            l.shared("common.delete"),
            available: !ConfirmedActions.of(client).isRunning(.deleteScheduledTask(task.id))
          ) { deleting = task }
          .taskDeletion(client: client, task: task, deleting: $deleting, failure: $failure)
        }
      }
      .scrollEdgeFade()
    }
  }

  private func addWorkspace() {
    sheets?.present(WorkspaceDialogs.newWorkspace(client: client, navigation: $navigation))
  }
}

/// One task's row: its state's icon, its name on one line, and under it its schedule in a few words with what it starts,
/// and how long until it next runs, or that it is off. VoiceOver reads the state as the row's value.
private struct TaskRow: View {
  let client: DeviceClient
  let task: ControlOutput.ScheduledTask
  let now: Int
  let select: () -> Void
  @Environment(\.usesHomeColumns) private var usesHomeColumns
  @Environment(\.localizer) private var l

  var body: some View {
    let tasks = client.scheduledTasks
    let zone = TaskZone(daemon: tasks.timeZone)
    let target = client.store.taskTarget(workspace: task.workspaceId, project: task.projectId, l)
    let short = ScheduleText.short(task.schedule, locale: l.locale, zone: zone, l.words)
    let meta = short.map { l.shared("scheduledTasks.row.meta", $0, l.isolated(target.name)) } ?? target.name
    let when: String? =
      !task.enabled
      ? l.shared("scheduledTasks.row.off")
      : task.nextRunAt.map { ScheduleText.countdown(to: $0, now: now, units: 1, locale: l.locale, l.words) }
    let running = task.atWork(sessions: client.store.sessions)
    let state: TaskStateGlyph.Kind = running ? .running : task.enabled ? .enabled : .off
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      TaskStateGlyph(kind: state)
        .alignmentGuide(.firstTextBaseline) { $0.height * 0.8 }
      VStack(alignment: .leading, spacing: 2) {
        // The colors, since the hierarchical styles would take the accent of a selected row.
        SidebarText(client.store.name(of: task), onTap: select)
          .fontWeight(.medium)
          .foregroundStyle(Color.primary)
        HStack(alignment: .firstTextBaseline) {
          Text(verbatim: meta).lineLimit(usesHomeColumns ? 2 : 1)
          Spacer(minLength: 8)
          // The row's value says Off, unless it says the task is running.
          if let when { Text(verbatim: when).monospacedDigit().accessibilityHidden(state == .off) }
        }
        .font(.caption)
        .foregroundStyle(Color.secondary)
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityValue(Text(verbatim: l.shared(state.labelKey)))
  }
}

/// A task's actions: Run now, Enable or Disable, Delete.
struct TaskMenu: View {
  let client: DeviceClient
  let task: ControlOutput.ScheduledTask
  @Binding var deleting: ControlOutput.ScheduledTask?
  @Binding var failure: DialogFailure?
  @Environment(\.localizer) private var l

  var body: some View {
    Button {
      TaskCommands.runNow(task, client: client, l, failure: $failure)
    } label: {
      Label(l.shared("scheduledTasks.runNow"), lucide: .play)
    }
    // Not again while its own request is awaiting its answer.
    .disabled(client.scheduledTasks.runsAsked.contains(task.id))
    Button {
      TaskCommands.setEnabled(task, !task.enabled, client: client, l, failure: $failure)
    } label: {
      Label(
        l.shared(task.enabled ? "scheduledTasks.disable" : "scheduledTasks.enable"),
        lucide: task.enabled ? .powerOff : .power)
    }
    Divider()
    Button(role: .destructive) {
      deleting = task
    } label: {
      Label(l.shared("common.delete"), lucide: .trash2)
    }
    .tint(.red)
    .disabled(ConfirmedActions.of(client).isRunning(.deleteScheduledTask(task.id)))
  }
}

/// The requests of a task's actions, each refusal shown over the page.
@MainActor
enum TaskCommands {
  static func runNow(
    _ task: ControlOutput.ScheduledTask, client: DeviceClient, _ l: Localizer, failure: Binding<DialogFailure?>
  ) {
    Task {
      do {
        try await client.scheduledTasks.runNow(task.id, client: client)
      } catch {
        failure.wrappedValue = l.failure(error, title: l.shared("scheduledTasks.runFailedTitle"))
      }
    }
  }

  static func setEnabled(
    _ task: ControlOutput.ScheduledTask, _ enabled: Bool, client: DeviceClient, _ l: Localizer,
    failure: Binding<DialogFailure?>
  ) {
    send(
      .setScheduledTaskEnabled(.init(task: task.id, enabled: enabled)), client: client,
      title: l.shared(enabled ? "scheduledTasks.enableFailedTitle" : "scheduledTasks.disableFailedTitle"), l,
      failure: failure)
  }

  static func send(
    _ body: ControlInput.RequestBody, client: DeviceClient, title: String, _ l: Localizer,
    failure: Binding<DialogFailure?>
  ) {
    Task {
      do {
        _ = try await client.request(body)
      } catch {
        failure.wrappedValue = l.failure(error, title: title)
      }
    }
  }
}

extension View {
  func taskDeletion(
    client: DeviceClient, task: ControlOutput.ScheduledTask, deleting: Binding<ControlOutput.ScheduledTask?>,
    failure: Binding<DialogFailure?>
  ) -> some View {
    modifier(TaskDeletion(client: client, task: task, deleting: deleting, failure: failure))
  }
}

private struct TaskDeletion: ViewModifier {
  let client: DeviceClient
  let task: ControlOutput.ScheduledTask
  @Binding var deleting: ControlOutput.ScheduledTask?
  @Binding var failure: DialogFailure?
  @Environment(\.localizer) private var l

  func body(content: Content) -> some View {
    content
      .lentConfirmationDialog(
        l.shared("scheduledTasks.deleteTitle"),
        isPresented: $deleting.presentingQuestion(about: task, by: \.id), on: client, presenting: deleting
      ) { task in
        LentDialog(
          message: l.shared("scheduledTasks.deleteSubject", l.isolated(client.store.name(of: task))) + "\n"
            + l.shared("scheduledTasks.deleteMessage"),
          subject: task.id,
          buttons: [
            LentButton(label: l.shared("common.delete"), role: .destructive, effect: .destroy) { delete(task) },
            .dismiss(l.shared("common.cancel")) { deleting = nil },
          ])
      }
  }

  private func delete(_ task: ControlOutput.ScheduledTask) {
    deleting = nil
    Task {
      await ConfirmedActions.of(client).run(.deleteScheduledTask(task.id)) {
        do {
          _ = try await client.request(.deleteScheduledTask(.init(task: task.id)))
        } catch {
          failure = l.failure(error, title: l.shared("scheduledTasks.deleteFailedTitle"))
        }
      }
    }
  }
}
