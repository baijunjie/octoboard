import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The Scheduled tasks page ("Scheduled tasks" in `docs/product/scheduled-tasks.md`): the device's tasks, each leading
/// to its header, its settings as a form and its run history, and a new task's form. Opened from the sidebar's foot,
/// as the desktop window opens it from its rail.
public enum ScheduledTaskDialogs {
  @MainActor
  public static func page(client: DeviceClient, navigation: Binding<NavigationState>, task: String? = nil)
    -> SheetRoute
  {
    SheetRoute(id: "scheduled-tasks") {
      ScheduledTasksScreen(client: client, navigation: navigation, initial: task.map { [.task($0)] } ?? [])
    }
  }
}

/// A place in the page's navigation stack.
enum TaskRoute: Hashable {
  case task(String)
  case new
}

extension DeviceStore {
  /// What a task starts a session in: its project's name where it has one, else its console's, and the same as a
  /// sentence part.
  func taskTarget(console: String, project: String?, _ l: Localizer) -> (name: String, words: String) {
    let consoleName = consoles[console]?.name ?? ""
    if let project {
      let name = projects[project]?.name ?? ""
      return (name, l.shared("scheduledTasks.form.target.project", l.isolated(name)))
    }
    return (consoleName, l.shared("scheduledTasks.form.target.console", l.isolated(consoleName)))
  }
}

struct ScheduledTasksScreen: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  @State var path: [TaskRoute]

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @State private var deleting: ControlOutput.ScheduledTask?
  @State private var failure: DialogFailure?

  init(client: DeviceClient, navigation: Binding<NavigationState>, initial: [TaskRoute]) {
    self.client = client
    _navigation = navigation
    _path = State(initialValue: initial)
  }

  private var tasks: ScheduledTaskStore { client.scheduledTasks }
  private var canAdd: Bool { !client.store.consoles.isEmpty }

  var body: some View {
    NavigationStack(path: $path) {
      content
        .navigationTitle(Text(verbatim: l.shared("scheduledTasks.label")))
        .navigationBarTitleDisplayModeInline()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button(l.shared("common.close")) { sheets?.dismiss() }
          }
          ToolbarItem(placement: .primaryAction) {
            Button {
              path.append(.new)
            } label: {
              Label(l.shared("scheduledTasks.new"), systemImage: "plus")
            }
            .disabled(!canAdd || tasks.tasks == nil)
          }
        }
        .navigationDestination(for: TaskRoute.self) { route in
          switch route {
          case .task(let id):
            ScheduledTaskDetail(client: client, taskID: id, navigation: $navigation)
          case .new:
            NewTaskScreen(client: client, consoleID: navigation.consoleID) { created in
              path = [.task(created)]
            }
          }
        }
    }
    .taskActions(client: client, deleting: $deleting, failure: $failure)
  }

  @ViewBuilder private var content: some View {
    if let list = tasks.tasks {
      if list.isEmpty {
        ContentUnavailableView {
          Label(l.shared(canAdd ? "scheduledTasks.empty" : "welcome.heading"), systemImage: "clock")
        } description: {
          Text(
            verbatim: l.shared(canAdd ? "scheduledTasks.empty.description" : "scheduledTasks.noConsoles.description"))
        } actions: {
          if canAdd {
            Button(l.shared("scheduledTasks.new")) { path.append(.new) }
              .buttonStyle(.borderedProminent)
          } else {
            // A task starts its session in a console, so there is nothing to make until there is one. The page comes
            // back once the console dialog closes, which takes the device's one sheet meanwhile.
            Button {
              let client = client
              let navigation = $navigation
              sheets?.present(
                ConsoleDialogs.newConsole(client: client, navigation: navigation).returning {
                  ScheduledTaskDialogs.page(client: client, navigation: navigation)
                })
            } label: {
              Label(l.shared("rail.newConsole"), systemImage: "plus")
            }
            .buttonStyle(.borderedProminent)
          }
        }
      } else {
        TimelineView(.everyMinute) { context in
          List(list, id: \.id) { task in
            NavigationLink(value: TaskRoute.task(task.id)) {
              TaskRow(client: client, task: task, now: context.date.epochMilliseconds)
            }
            .contextMenu { TaskMenu(client: client, task: task, deleting: $deleting, failure: $failure) }
            .swipeActions {
              Button(role: .destructive) {
                deleting = task
              } label: {
                Label(l.shared("common.delete"), systemImage: "trash")
              }
            }
          }
        }
      }
    } else if let failure = tasks.failure {
      ContentUnavailableView {
        Label(l.shared("scheduledTasks.listFailedTitle"), systemImage: "exclamationmark.triangle")
      } description: {
        Text(verbatim: l.sentence(failure))
        FailureDetails(l.unwordedText(failure))?.inUnavailableView()
      } actions: {
        Button(l.shared("error.tryAgain")) { Task { await tasks.refresh(client) } }
      }
    } else {
      ProgressView()
        .task { await tasks.refresh(client) }
    }
  }
}

/// One task's row: its name (muted while it is off) with a small spinner while it is running, and under it its schedule
/// in a few words with what it starts, and how long until it next runs, or that it is off. Running is read as part of
/// the row's description.
private struct TaskRow: View {
  let client: DeviceClient
  let task: ControlOutput.ScheduledTask
  let now: Int
  @Environment(\.localizer) private var l

  var body: some View {
    let tasks = client.scheduledTasks
    let zone = TaskZone(daemon: tasks.timeZone)
    let target = client.store.taskTarget(console: task.consoleId, project: task.projectId, l)
    let short = ScheduleText.short(task.schedule, locale: l.locale, zone: zone, l.words)
    let meta = short.map { l.shared("scheduledTasks.row.meta", $0, l.isolated(target.name)) } ?? target.name
    let when: String? =
      !task.enabled
      ? l.shared("scheduledTasks.row.off")
      : task.nextRunAt.map { ScheduleText.countdown(to: $0, now: now, units: 1, locale: l.locale, l.words) }
    let running = task.atWork(sessions: client.store.sessions)
    VStack(alignment: .leading, spacing: 2) {
      HStack(spacing: 6) {
        Text(verbatim: client.store.name(of: task))
          .fontWeight(.medium)
          .foregroundStyle(task.enabled ? .primary : .secondary)
          .lineLimit(1)
        if running { ProgressView().controlSize(.mini).accessibilityHidden(true) }
      }
      HStack(alignment: .firstTextBaseline) {
        Text(verbatim: meta).lineLimit(1)
          .accessibilityLabel(
            Text(verbatim: running ? l.shared("scheduledTasks.row.detailRunning", meta) : meta))
        Spacer(minLength: 8)
        if let when { Text(verbatim: when).monospacedDigit() }
      }
      .font(.caption)
      .foregroundStyle(.secondary)
    }
    .accessibilityElement(children: .combine)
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
      Label(l.shared("scheduledTasks.runNow"), systemImage: "play")
    }
    // Not again while its own request is awaiting its answer.
    .disabled(client.scheduledTasks.runsAsked.contains(task.id))
    Button {
      TaskCommands.setEnabled(task, !task.enabled, client: client, l, failure: $failure)
    } label: {
      Label(
        l.shared(task.enabled ? "scheduledTasks.disable" : "scheduledTasks.enable"),
        systemImage: task.enabled ? "pause.circle" : "play.circle")
    }
    Divider()
    Button(role: .destructive) {
      deleting = task
    } label: {
      Label(l.shared("common.delete"), systemImage: "trash")
    }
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
  /// The confirmation before deleting a task, and the alert of a refused action.
  func taskActions(
    client: DeviceClient, deleting: Binding<ControlOutput.ScheduledTask?>, failure: Binding<DialogFailure?>
  ) -> some View {
    modifier(TaskActionsModifier(client: client, deleting: deleting, failure: failure))
  }
}

private struct TaskActionsModifier: ViewModifier {
  let client: DeviceClient
  @Binding var deleting: ControlOutput.ScheduledTask?
  @Binding var failure: DialogFailure?
  @Environment(\.localizer) private var l

  func body(content: Content) -> some View {
    content
      .confirmationDialog(
        l.shared("scheduledTasks.deleteTitle"),
        isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
        titleVisibility: .visible, presenting: deleting
      ) { task in
        Button(l.shared("common.delete"), role: .destructive) {
          deleting = nil
          Task {
            do {
              _ = try await client.request(.deleteScheduledTask(.init(task: task.id)))
            } catch {
              failure = l.failure(error, title: l.shared("scheduledTasks.deleteFailedTitle"))
            }
          }
        }
        Button(l.shared("common.cancel"), role: .cancel) { deleting = nil }
      } message: { task in
        Text(
          verbatim: l.shared("scheduledTasks.deleteSubject", l.isolated(client.store.name(of: task))) + "\n"
            + l.shared("scheduledTasks.deleteMessage"))
      }
      .dialogFailure($failure)
  }
}
