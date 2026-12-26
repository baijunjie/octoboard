import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The selected task owns its draft and history selection even when the window switches navigation layouts.
@MainActor
@Observable
final class TaskEditor {
  enum Tab: Hashable { case settings, runs }
  var view = Tab.settings
  var draft: TaskDraft?
  var leaving: UnsavedLeave?
}

/// A saved task under its header, ported from the desktop window's `ScheduledTaskPage.tsx`: its name, whether it is
/// off, what it starts and its schedule, Run now, when it next and last ran; then Settings (the form, with Save and
/// Revert, and Delete) and Run history, switched under it. The draft survives a look at the run history.
struct ScheduledTaskDetail: View {
  let client: DeviceClient
  let taskID: String
  @Binding var navigation: NavigationState
  var onOpenSession: () -> Void

  @Bindable var editor: TaskEditor

  @Environment(\.localizer) private var l
  @Environment(\.usesHomeColumns) private var usesHomeColumns
  @State private var deleting: ControlOutput.ScheduledTask?
  @State private var failure: DialogFailure?
  @State private var clock = nowMilliseconds()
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
    .dialogFailure($failure)
    .onReceive(Timer.publish(every: 30, on: .main, in: .common).autoconnect()) { _ in clock = nowMilliseconds() }
  }

  @ViewBuilder
  private func content(_ task: ControlOutput.ScheduledTask) -> some View {
    let zone = TaskZone(daemon: tasks.timeZone)
    let draft =
      editor.draft
      ?? TaskDraft(
        task: task, workspace: task.workspaceId, zone: zone.zone, paths: client.store.hostPaths, store: client.store)
    let settled = draft.settled(
      store: client.store, now: clock, defaultName: l.shared("settings.accounts.defaultName"))
    let dirty = draft.dirty(settled.choice)
    ScrollViewReader { proxy in
      // Not a `Form`: with this many sections, a `Form` crashes UIKit's focus system on an iPad with a hardware
      // keyboard while it scrolls (its section focus container guides, see `GroupedSections`).
      GroupedSections {
        header(task, zone: zone)
        Section {
          Picker(selection: $editor.view) {
            Text(verbatim: l.shared("scheduledTasks.view.settings")).tag(TaskEditor.Tab.settings)
            Text(verbatim: l.shared("scheduledTasks.view.runs")).tag(TaskEditor.Tab.runs)
          } label: {
            Text(verbatim: l.shared("scheduledTasks.view.label"))
          }
          .pickerStyle(.segmented)
          .systemPickerTint()
        }
        .ungrouped()
        switch editor.view {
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
            .disabled(ConfirmedActions.of(client).isRunning(.deleteScheduledTask(task.id)))
            .taskDeletion(client: client, task: task, deleting: $deleting, failure: $failure)
          }
        case .runs:
          TaskRunsSections(client: client, task: task, zone: zone, loading: runsLoading, busy: draft.busy) { session in
            // Leaving the page for the session asks first while the form holds changes, as Back does.
            editor.leaving = UnsavedLeave {
              navigation.selectSession(session)
              onOpenSession()
            }
          }
        }
      }
      .toolbar {
        if editor.view == .settings {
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
    .task(id: editor.view == .runs ? "\(task.id)/\(runsLoading.attempt)" : "") {
      if editor.view == .runs { await runsLoading.load(task.id, client: client) }
    }
    .confirmingUnsavedChanges(dirty, busy: draft.busy, leaving: $editor.leaving, showsBack: !usesHomeColumns) {
      draft.revert(to: task, zone: zone.zone)
    }
    .onAppear { if editor.draft == nil { editor.draft = draft } }
    // Showing the runs again lists them afresh, not under the failure of the last time.
    .onChange(of: editor.view) { _, now in if now == .runs { runsLoading.failure = nil } }
    .onChange(of: task) { _, now in draft.follow(now, zone: zone.zone, settled: settled.choice) }
  }

  @ViewBuilder
  private func header(_ task: ControlOutput.ScheduledTask, zone: TaskZone) -> some View {
    let target = client.store.taskTarget(workspace: task.workspaceId, project: task.projectId, l)
    let when = ScheduleText.words(task.schedule, locale: l.locale, zone: zone, l.words)
    let name = client.store.name(of: task)
    Section {
      VStack(alignment: .leading, spacing: 6) {
        let title = Text(verbatim: name).font(.title3.weight(.semibold))
        if task.atWork(sessions: client.store.sessions) {
          // Beside a name of one line only, so that one that wraps keeps the whole width.
          ViewThatFits(in: .horizontal) {
            HStack {
              title
              RunningBadge()
            }
            VStack(alignment: .leading, spacing: 6) {
              title
              RunningBadge()
            }
          }
        } else {
          title
        }
        Label {
          Text(verbatim: [target.name, when].compactMap { $0 }.joined(separator: " · "))
        } icon: {
          (task.projectId == nil ? LucideIcon.squareTerminal : .folder).view(size: 17)
        }
        .labelStyle(.compactInline)
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .accessibilityLabel(Text(verbatim: [target.words, when].compactMap { $0 }.joined(separator: " · ")))
      }
      Button {
        TaskCommands.runNow(task, client: client, l, failure: $failure)
      } label: {
        Label(l.shared("scheduledTasks.runNow"), lucide: .play).labelStyle(.compactInline)
      }
      .disabled(tasks.runsAsked.contains(task.id))
      .accessibilityLabel(Text(verbatim: l.shared("scheduledTasks.runNowLabel", l.isolated(name))))
      FittingLabeledContent { alignment in
        if !task.enabled {
          Text(verbatim: l.shared("scheduledTasks.row.off"))
        } else if let next = task.nextRunAt {
          VStack(alignment: alignment, spacing: 2) {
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
          VStack(alignment: alignment, spacing: 2) {
            HStack(alignment: .firstLineCenter, spacing: 4) {
              Text(verbatim: RelativeTime.text(last, now: Date(epochMilliseconds: clock), l))
                .firstLineCenterGuide()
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
      LucideIcon.circleCheck.view(size: 17).foregroundStyle(SemanticForeground.successMark.color)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: l.shared("scheduledTasks.header.lastRun.started")))
    case .conditionNotMet?:
      LucideIcon.circleMinus.view(size: 17).foregroundStyle(SemanticForeground.muted.color)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: l.shared("scheduledTasks.runs.conditionNotMet")))
    case .failed?:
      LucideIcon.circleAlert.view(size: 17).foregroundStyle(SemanticForeground.dangerMark.color)
        .accessibilityElement(children: .ignore)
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
        draft.take(tasks.task(task.id), zone: zone.zone, settled: settled)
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
  let workspaceID: String?
  @Binding var draft: TaskDraft?
  let onCancel: () -> Void
  var onCreated: (String) -> Void

  @Environment(\.localizer) private var l
  @State private var failure: DialogFailure?
  @State private var clock = nowMilliseconds()
  @FocusState private var promptFocused: Bool

  var body: some View {
    let store = client.store
    let zone = TaskZone(daemon: client.scheduledTasks.timeZone)
    let start = workspaceID.flatMap { store.workspaces[$0]?.id } ?? store.orderedWorkspaces.first?.id ?? ""
    let draft = draft ?? TaskDraft(task: nil, workspace: start, zone: zone.zone, paths: store.hostPaths, store: store)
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
            // Automatic names no agent or account, so it needs none that can be picked.
            .disabled(
              draft.busy
                || (settled.choice == nil && !(draft.automatic && store.workspaces[draft.fields.workspaceID] != nil)))
        }
      }
    }
    .navigationTitle(Text(verbatim: l.shared("scheduledTasks.new")))
    .navigationBarTitleDisplayModeInline()
    .navigationBarBackButtonHidden()
    .toolbar {
      ToolbarItem(placement: .cancellationAction) {
        CloseButton(title: l.shared("common.cancel"), action: onCancel)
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
