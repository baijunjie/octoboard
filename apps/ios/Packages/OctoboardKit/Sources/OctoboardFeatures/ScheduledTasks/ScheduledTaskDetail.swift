import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A saved task under its header, ported from the desktop window's `ScheduledTaskPage.tsx`: its name, whether it is
/// off, what it starts and its schedule, Run now, when it next and last ran; then Settings (the form, with Save and
/// Revert, and Delete) and Run history, switched under it. The draft survives a look at the run history.
struct ScheduledTaskDetail: View {
  let client: DeviceClient
  let taskID: String
  @Binding var navigation: NavigationState

  private enum Tab: Hashable { case settings, runs }

  @Environment(\.localizer) private var l
  @Environment(\.dismiss) private var dismiss
  @Environment(\.sheets) private var sheets
  @State private var view = Tab.settings
  @State private var draft: TaskDraft?
  @State private var deleting: ControlOutput.ScheduledTask?
  @State private var failure: DialogFailure?
  @State private var clock = nowMilliseconds()
  @State private var leaving: UnsavedLeave?
  @State private var runsLoading = RunsLoading()
  @FocusState private var promptFocused: Bool

  private var tasks: ScheduledTaskStore { client.scheduledTasks }

  var body: some View {
    Group {
      if let task = tasks.task(taskID) {
        content(task)
      } else {
        // Deleted here or elsewhere: the page goes back to the list.
        Color.clear
      }
    }
    .navigationTitle(Text(verbatim: tasks.task(taskID).map(client.store.name(of:)) ?? ""))
    .navigationBarTitleDisplayModeInline()
    .taskActions(client: client, deleting: $deleting, failure: $failure)
    .onChange(of: tasks.task(taskID) == nil, initial: true) { _, gone in
      // Only once the list is held: a task not listed yet is not gone.
      if gone, tasks.tasks != nil { dismiss() }
    }
    .onReceive(Timer.publish(every: 30, on: .main, in: .common).autoconnect()) { _ in clock = nowMilliseconds() }
  }

  @ViewBuilder
  private func content(_ task: ControlOutput.ScheduledTask) -> some View {
    let zone = TaskZone(daemon: tasks.timeZone)
    let draft = draft ?? TaskDraft(task: task, console: task.consoleId, zone: zone.zone, paths: client.store.hostPaths)
    let settled = draft.settled(
      store: client.store, now: clock, defaultName: l.shared("settings.accounts.defaultName"))
    let dirty = draft.dirty(settled.choice)
    ScrollViewReader { proxy in
      // Not a `Form`: with this many sections, a `Form` crashes UIKit's focus system on an iPad with a hardware
      // keyboard while it scrolls (its section focus container guides, see `GroupedSections`).
      GroupedSections {
        header(task, zone: zone)
        Section {
          Picker(selection: $view) {
            Text(verbatim: l.shared("scheduledTasks.view.settings")).tag(Tab.settings)
            Text(verbatim: l.shared("scheduledTasks.view.runs")).tag(Tab.runs)
          } label: {
            Text(verbatim: l.shared("scheduledTasks.view.label"))
          }
          .pickerStyle(.segmented)
        }
        .ungrouped()
        switch view {
        case .settings:
          TaskFormSections(
            client: client, draft: draft, settled: settled.choice, blocked: settled.blocked, context: settled.context,
            promptFocused: $promptFocused)
          Section {
            Button(role: .destructive) {
              deleting = task
            } label: {
              Text(verbatim: l.shared("scheduledTasks.deleteTitle"))
            }
          }
        case .runs:
          TaskRunsSections(client: client, task: task, zone: zone, loading: runsLoading, busy: draft.busy) { session in
            // Leaving the page for the session asks first while the form holds changes, as Back does.
            leaving = UnsavedLeave {
              navigation.select(session)
              sheets?.dismiss()
            }
          }
        }
      }
      .toolbar {
        if view == .settings {
          ToolbarItem(placement: .confirmationAction) {
            Button(l.shared("common.save")) {
              save(draft, task: task, settled: settled.choice, zone: zone, proxy: proxy)
            }
            .disabled(draft.busy || !dirty)
          }
          ToolbarItem(placement: .secondaryAction) {
            // The task as the store holds it now, which a save the daemon refused part of has changed.
            Button(l.shared("scheduledTasks.form.revert")) { draft.revert(to: task, zone: zone.zone) }
              .disabled(draft.busy || !dirty)
          }
        }
      }
    }
    // Listed while the runs are shown, once for the page rather than for each row of the section.
    .task(id: view == .runs ? "\(task.id)/\(runsLoading.attempt)" : "") {
      if view == .runs { await runsLoading.load(task.id, client: client) }
    }
    .confirmingUnsavedChanges(dirty, busy: draft.busy, leaving: $leaving) { draft.revert(to: task, zone: zone.zone) }
    .onAppear { if self.draft == nil { self.draft = draft } }
    // Showing the runs again lists them afresh, not under the failure of the last time.
    .onChange(of: view) { _, now in if now == .runs { runsLoading.failure = nil } }
    .onChange(of: task) { _, now in draft.follow(now, zone: zone.zone, settled: settled.choice) }
  }

  @ViewBuilder
  private func header(_ task: ControlOutput.ScheduledTask, zone: TaskZone) -> some View {
    let target = client.store.taskTarget(console: task.consoleId, project: task.projectId, l)
    let when = ScheduleText.words(task.schedule, locale: l.locale, zone: zone, l.words)
    let name = client.store.name(of: task)
    Section {
      VStack(alignment: .leading, spacing: 6) {
        HStack(alignment: .firstTextBaseline) {
          Text(verbatim: name).font(.title3.weight(.semibold))
          if !task.enabled { SoftBadge(l.shared("scheduledTasks.row.off")) }
          if task.atWork(sessions: client.store.sessions) { RunningBadge() }
        }
        Label {
          Text(verbatim: [target.name, when].compactMap { $0 }.joined(separator: " · "))
        } icon: {
          Image(systemName: task.projectId == nil ? "terminal" : "folder")
        }
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .accessibilityLabel(Text(verbatim: [target.words, when].compactMap { $0 }.joined(separator: " · ")))
      }
      Button {
        TaskCommands.runNow(task, client: client, l, failure: $failure)
      } label: {
        Label(l.shared("scheduledTasks.runNow"), systemImage: "play")
      }
      .disabled(tasks.runsAsked.contains(task.id))
      .accessibilityLabel(Text(verbatim: l.shared("scheduledTasks.runNowLabel", l.isolated(name))))
      FittingLabeledContent { alignment in
        if !task.enabled {
          Text(verbatim: l.shared("scheduledTasks.row.off"))
        } else if let next = task.nextRunAt {
          VStack(alignment: alignment) {
            Text(verbatim: ScheduleText.countdown(to: next, now: clock, locale: l.locale, l.words))
              .monospacedDigit()
              .accessibilityHidden(true)
            Text(verbatim: ScheduleText.instant(l.locale, next, zone: zone)).font(.caption)
          }
        } else {
          Text(verbatim: l.shared("scheduledTasks.header.noNextRun"))
        }
      } label: {
        Text(verbatim: l.shared("scheduledTasks.header.nextRun"))
      }
      FittingLabeledContent { alignment in
        if let last = task.lastRunAt {
          VStack(alignment: alignment) {
            HStack(spacing: 4) {
              Text(verbatim: RelativeTime.text(last, now: Date(epochMilliseconds: clock), l))
                .accessibilityHidden(true)
              lastOutcome(task)
            }
            Text(verbatim: ScheduleText.instant(l.locale, last, zone: zone)).font(.caption)
          }
        } else {
          Text(verbatim: l.shared("scheduledTasks.header.neverRun"))
        }
      } label: {
        Text(verbatim: l.shared("scheduledTasks.header.lastRun"))
      }
    } footer: {
      if zone.named {
        Text(verbatim: l.shared("scheduledTasks.header.zone", l.isolated(zone.zone.identifier)))
      }
    }
  }

  /// A mark of what came of the last run, where the runs have been listed.
  @ViewBuilder
  private func lastOutcome(_ task: ControlOutput.ScheduledTask) -> some View {
    switch tasks.runs[task.id]?.first?.outcome {
    case .started?:
      Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
        .accessibilityLabel(Text(verbatim: l.shared("scheduledTasks.header.lastRun.started")))
    case .conditionNotMet?:
      Image(systemName: "minus.circle.fill").foregroundStyle(.secondary)
        .accessibilityLabel(Text(verbatim: l.shared("scheduledTasks.runs.conditionNotMet")))
    case .failed?:
      Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
        .accessibilityLabel(Text(verbatim: l.shared("scheduledTasks.runs.failed")))
    default:
      EmptyView()
    }
  }

  /// Sends what the form changed: the definition, then whether it is on. Once answered, the form reads the task as the
  /// store holds it; a refusal leaves the edits in place over the task as the store now holds it. A save with
  /// something wrong brings the first problem into view and says it.
  private func save(
    _ draft: TaskDraft, task: ControlOutput.ScheduledTask, settled: LaunchChoice?, zone: TaskZone,
    proxy: ScrollViewProxy
  ) {
    draft.attempted = true
    let problems = draft.problems(now: nowMilliseconds())
    guard problems.isEmpty else {
      showFirst(problems, proxy: proxy, focus: $promptFocused, l)
      return
    }
    let change = draft.changes(settled)
    draft.busy = true
    Task {
      do {
        for request in change.requests(task: task.id) { _ = try await client.request(request) }
        draft.busy = false
        draft.revert(to: tasks.task(task.id), zone: zone.zone)
      } catch {
        draft.busy = false
        draft.take(tasks.task(task.id), zone: zone.zone)
        failure = l.failure(error, title: l.shared("scheduledTasks.form.saveFailedTitle"))
      }
    }
  }
}

/// Brings the first of `problems` into view, puts focus in the prompt where it is the one, and announces it, as the
/// desktop window moves focus to the first invalid field. Where focus moved, the announcement waits a moment, so
/// VoiceOver reading the focused field does not cut it off.
@MainActor
func showFirst(
  _ problems: Set<TaskFieldProblem>, proxy: ScrollViewProxy, focus: FocusState<Bool>.Binding, _ l: Localizer
) {
  guard let first = TaskFieldProblem.ordered.first(where: problems.contains) else { return }
  // The weekdays' error is under the last of them: the first is scrolled to the top so the error is likely shown too.
  withAnimation(motion()) { proxy.scrollTo(first.anchor, anchor: first == .daysMissing ? .top : .center) }
  guard first == .promptMissing else {
    AccessibilityNotification.Announcement(l.shared(first.messageKey)).post()
    return
  }
  focus.wrappedValue = true
  // Queued at low priority, so it follows VoiceOver reading the focused field instead of interrupting it.
  var message = AttributedString(l.shared(first.messageKey))
  message.accessibilitySpeechAnnouncementPriority = .low
  let announcement = AccessibilityNotification.Announcement(message)
  Task {
    try? await Task.sleep(for: .milliseconds(500))
    announcement.post()
  }
}

extension TaskFieldProblem {
  /// The order the fields come in on the form.
  static let ordered: [TaskFieldProblem] = [
    .promptMissing, .scriptTextMissing, .scriptPathMissing, .runAtPast, .daysMissing,
  ]

  /// The id of the form's row that holds the field: the prompt, the script's text or path, the schedule's kind, the
  /// first weekday.
  var anchor: String {
    switch self {
    case .promptMissing: "task.prompt"
    case .scriptTextMissing: "task.script.text"
    case .scriptPathMissing: "task.script.path"
    case .runAtPast: "task.schedule"
    case .daysMissing: "task.days"
    }
  }
}

/// A new task's form, titled New scheduled task, with Save and Cancel; once created, the page shows the new task.
struct NewTaskScreen: View {
  let client: DeviceClient
  let consoleID: String?
  var onCreated: (String) -> Void

  @Environment(\.localizer) private var l
  @Environment(\.dismiss) private var dismiss
  @State private var draft: TaskDraft?
  @State private var failure: DialogFailure?
  @State private var clock = nowMilliseconds()
  @FocusState private var promptFocused: Bool

  var body: some View {
    let store = client.store
    let zone = TaskZone(daemon: client.scheduledTasks.timeZone)
    let start = consoleID.flatMap { store.consoles[$0]?.id } ?? store.orderedConsoles.first?.id ?? ""
    let draft = draft ?? TaskDraft(task: nil, console: start, zone: zone.zone, paths: store.hostPaths)
    let settled = draft.settled(store: store, now: clock, defaultName: l.shared("settings.accounts.defaultName"))
    ScrollViewReader { proxy in
      // Not a `Form`, for the reason given in `ScheduledTaskDetail`: the same sections.
      GroupedSections {
        TaskFormSections(
          client: client, draft: draft, settled: settled.choice, blocked: settled.blocked, context: settled.context,
          promptFocused: $promptFocused)
      }
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button(l.shared("common.save")) { create(draft, settled: settled.choice, proxy: proxy) }
            .disabled(draft.busy || settled.choice == nil)
        }
      }
    }
    .navigationTitle(Text(verbatim: l.shared("scheduledTasks.new")))
    .navigationBarTitleDisplayModeInline()
    .navigationBarBackButtonHidden()
    .toolbar {
      ToolbarItem(placement: .cancellationAction) {
        Button(l.shared("common.cancel")) { dismiss() }
      }
    }
    // Cancel drops the new task without asking; a swipe does not drop one with edits.
    .interactiveDismissDisabled(draft.busy || draft.edited)
    .dialogFailure($failure)
    .onAppear { if self.draft == nil { self.draft = draft } }
    // A used-up account's note and countdown in the account picker follow the time, as on the task's own page.
    .onReceive(Timer.publish(every: 30, on: .main, in: .common).autoconnect()) { _ in clock = nowMilliseconds() }
  }

  private func create(_ draft: TaskDraft, settled: LaunchChoice?, proxy: ScrollViewProxy) {
    draft.attempted = true
    let problems = draft.problems(now: nowMilliseconds())
    guard problems.isEmpty else {
      showFirst(problems, proxy: proxy, focus: $promptFocused, l)
      return
    }
    guard let request = TaskSave.create(fields: draft.fields, launch: draft.launch(settled), paths: draft.paths) else {
      return
    }
    draft.busy = true
    Task {
      defer { draft.busy = false }
      do {
        if case .scheduledTaskSaved(let saved) = try await client.request(request) { onCreated(saved.task.id) }
      } catch {
        failure = l.failure(error, title: l.shared("scheduledTasks.form.saveFailedTitle"))
      }
    }
  }
}
