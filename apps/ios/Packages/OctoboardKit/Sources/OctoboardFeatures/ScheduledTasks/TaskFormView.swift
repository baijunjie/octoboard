import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The task form's sections, ported from the desktop window's `ScheduledTaskForm.tsx`: the task name, where the session
/// starts (workspace, project), agent and account, the hub session a project task reports to, the prompt, whether
/// its sessions are archived automatically and the launch settings, then its script step, the schedule and whether the
/// task is on. Times are entered in the daemon's time zone. The agent picker offers Automatic ahead of the agents, which
/// leaves the agent to each run and shows neither the account nor the launch settings; an agent's account picker offers
/// Automatic ahead of its accounts, which leaves the account to each run.
struct TaskFormSections: View {
  let client: DeviceClient
  @Bindable var draft: TaskDraft
  let settled: LaunchChoice?
  /// No agent can be picked, which the form says in place of the agent's sections.
  let blocked: Bool
  let context: LaunchContext
  var promptFocused: FocusState<Bool>.Binding

  @Environment(\.localizer) private var l
  @State private var advanced = false

  private var store: DeviceStore { client.store }

  var body: some View {
    let zone = TaskZone(daemon: client.scheduledTasks.timeZone)
    let problems = draft.attempted ? draft.problems(now: nowMilliseconds()) : []
    let workspaces = store.orderedWorkspaces
    let workspace = store.workspaces[draft.fields.workspaceID]
    let projects = store.projects.values.filter { $0.workspaceId == draft.fields.workspaceID }
      .sorted { ($0.name, $0.id) < ($1.name, $1.id) }
    Section {
      TextField(
        text: $draft.fields.name,
        prompt: Text(
          verbatim: l.shared(
            "session.defaultName",
            draft.fields.projectID.flatMap { store.projects[$0]?.name } ?? workspace?.name ?? ""))
      ) {
        Text(verbatim: l.shared("common.name"))
      }
      .fieldName(l.shared("common.name"))
    } header: {
      Text(verbatim: l.shared("common.name"))
    } footer: {
      Text(verbatim: l.shared("scheduledTasks.form.name.description"))
    }
    Section {
      LabeledPicker(selection: Binding(get: { draft.fields.workspaceID }, set: { draft.fields.setWorkspace($0) })) {
        ForEach(workspaces, id: \.id) { Text(verbatim: $0.name).tag($0.id) }
      } label: {
        Text(verbatim: l.shared("scheduledTasks.form.workspace"))
      }
      LabeledPicker(selection: $draft.fields.projectID) {
        Text(verbatim: l.shared("scheduledTasks.form.project.none")).tag(String?.none)
        ForEach(projects, id: \.id) { Text(verbatim: $0.name).tag($0.id) }
      } label: {
        Text(verbatim: l.shared("scheduledTasks.form.project"))
      }
    } header: {
      Text(verbatim: l.shared("scheduledTasks.form.section.session"))
    }
    if workspace != nil {
      AgentAccountSection(
        store: store, context: context, choice: settled, agentLabel: l.shared("dialog.session.agent"),
        automatic: AutomaticAgent(isSelected: draft.automatic, onPick: { draft.pickAutomatic() }),
        accountAutomatic: settled.map { settled in
          AutomaticAccount(
            isSelected: draft.takesAutomaticAccount(settled.choice.agent), explains: !gone(settled),
            onPick: { draft.pickAutomaticAccount(settled.choice.agent) })
        },
        // An account not logged in or used up is accepted: whether it can run is decided when the task runs.
        allowSignedOut: true,
        onPickAgent: { draft.pickAgent($0) },
        onPickAccount: { draft.pickAccount($0) })
      if let settled, gone(settled) {
        Section {
          Text(verbatim: l.shared("scheduledTasks.form.agent.gone")).foregroundStyle(
            SemanticForeground.fieldError.color)
        }
      }
    }
    if blocked {
      Section {
        Text(verbatim: l.shared("dialog.session.noAgent")).foregroundStyle(SemanticForeground.fieldError.color)
      }
    }
    if draft.fields.projectID != nil {
      reportTo
    }
    Section {
      MultilineInput(
        name: l.shared("scheduledTasks.form.prompt"), text: $draft.fields.prompt,
        prompt: l.shared("scheduledTasks.form.prompt.placeholder"), height: .lines(4...12)
      )
      .focused(promptFocused)
      .id(TaskFieldProblem.promptMissing.anchor)
    } header: {
      Text(verbatim: l.shared("scheduledTasks.form.prompt"))
    } footer: {
      if problems.contains(.promptMissing) {
        Text(verbatim: l.shared(TaskFieldProblem.promptMissing.messageKey)).foregroundStyle(
          SemanticForeground.fieldError.color)
      } else {
        Text(
          verbatim: l.shared(
            draft.fields.promptOptional
              ? "scheduledTasks.form.prompt.descriptionOptional" : "scheduledTasks.form.prompt.description"))
      }
    }
    Section {
      Toggle(isOn: $draft.fields.autoArchive) {
        SettingLabel(
          label: l.shared("scheduledTasks.form.autoArchive"),
          description: l.shared(
            draft.fields.autoArchive
              ? "scheduledTasks.form.autoArchive.descriptionOn" : "scheduledTasks.form.autoArchive.descriptionOff"),
          hasHelp: true)
      }
      .fieldHelp(
        FieldHelp(
          title: l.shared("scheduledTasks.form.autoArchive.helpLabel"),
          message: l.shared("scheduledTasks.form.autoArchive.help")))
    }
    if let settled, !draft.automatic {
      AdvancedLaunchSection(
        client: client, store: store, agent: settled.choice.agent, account: settled.choice.account,
        display: settled.display, inherited: settled.inherited, model: settled.effective.model,
        effort: settled.effective.effort,
        heldSwitches: settled.overrides.compatibility.compactMapValues { $0 },
        followKey: draft.fields.projectID != nil
          ? "dialog.agentSettings.sameAsProject" : "dialog.agentSettings.sameAsWorkspace",
        note: l.shared(
          draft.fields.projectID != nil
            ? "dialog.session.launchInheritanceNote" : "dialog.hubSession.launchInheritanceNote"),
        expanded: $advanced,
        onModel: {
          draft.adjustedSettings = true
          draft.picks.setModel($0, agent: settled.choice.agent)
        },
        onEffort: {
          draft.adjustedSettings = true
          draft.picks.setEffort($0, agent: settled.choice.agent)
        },
        onSwitch: {
          draft.adjustedSettings = true
          draft.picks.setSwitch($0, $1, agent: settled.choice.agent)
        }
      )
      .disabled(gone(settled))
    }
    TaskScriptSection(draft: draft, problems: problems)
    ScheduleSection(draft: draft, zone: zone, problems: problems)
  }

  /// Whether the saved task's agent (its account's, where it names an account alone) can no longer be picked and none
  /// has been picked since.
  private func gone(_ settled: LaunchChoice) -> Bool {
    guard !draft.pickedIdentity, let launch = draft.saved.map({ TaskLaunch($0.launch) }),
      let agent = launch.agent ?? TaskLaunchRules.accountsAgent(launch, store.settings?.accounts ?? [])
    else { return false }
    return !settled.agentOptions.contains { $0.agent == agent && $0.badge == nil }
  }

  /// Report to of a project task: none, then the workspace's hub sessions that may take one, and a saved choice
  /// that is no longer among them while it is the value.
  private var reportTo: some View {
    let owners = OwnerChoices.offered(store.sessions, workspace: draft.fields.workspaceID)
    let held = draft.fields.boundTo.flatMap { id in owners.contains { $0.id == id } ? nil : store.sessions[id] }
    let listed = owners + (held.map { [$0] } ?? [])
    return Section {
      LabeledPicker(
        selection: Binding(
          get: { listed.contains { $0.id == draft.fields.boundTo } ? draft.fields.boundTo : nil },
          set: { draft.fields.boundTo = $0 })
      ) {
        Text(verbatim: l.shared("dialog.session.reportDirectlyToUser")).tag(String?.none)
        ForEach(listed, id: \.id) { owner in
          let title = sessionDisplayTitle(owner)
          let status = owner.status == .archived ? l.shared("session.status.archived") : nil
          pickerOption(name: title, detail: status, value: status.map { "\(l.isolated(title)) · \($0)" })
            .tag(Optional(owner.id))
        }
      } label: {
        Text(verbatim: l.shared("scheduledTasks.form.reportTo"))
      }
    }
  }
}

/// The schedule's kind and its time, the days of a weekly schedule, the day of a monthly one, the month and day of a
/// yearly one, how long a missed run is made up, and whether the task is on. A kind this
/// build does not know shows no value and no further field.
private struct ScheduleSection: View {
  @Bindable var draft: TaskDraft
  let zone: TaskZone
  let problems: Set<TaskFieldProblem>
  @Environment(\.localizer) private var l

  private static let utc = TimeZone(identifier: "UTC")!

  var body: some View {
    Section {
      LabeledPicker(selection: $draft.fields.kind) {
        ForEach(ScheduleKind.allCases, id: \.self) { kind in
          Text(verbatim: l.shared(kind.labelKey)).tag(Optional(kind))
        }
      } label: {
        Text(verbatim: l.shared("scheduledTasks.form.schedule"))
      }
      .id(TaskFieldProblem.runAtPast.anchor)
      switch draft.fields.kind {
      case .once:
        DatePicker(
          selection: Binding(
            get: { Date(epochMilliseconds: draft.fields.runAt) },
            set: { draft.fields.runAt = $0.epochMilliseconds })
        ) {
          Text(verbatim: l.shared("scheduledTasks.form.runAt"))
        }
        .systemPickerTint()
        .environment(\.timeZone, zone.zone)
      case .hourly:
        Stepper(value: $draft.fields.minute, in: 0...59) {
          LabeledContent(l.shared("scheduledTasks.form.minute"), value: l.number(draft.fields.minute))
        }
        .accessibilityLabel(Text(verbatim: l.shared("scheduledTasks.form.minute")))
        .accessibilityValue(Text(verbatim: l.number(draft.fields.minute)))
      case .daily, .weekdays, .weekly, .monthly, .yearly:
        DatePicker(selection: timeBinding, displayedComponents: .hourAndMinute) {
          Text(verbatim: l.shared("scheduledTasks.form.time"))
        }
        .systemPickerTint()
        .environment(\.timeZone, Self.utc)
      case .manual, nil:
        EmptyView()
      }
      if draft.fields.kind == .monthly {
        Stepper(value: $draft.fields.day, in: 1...31) {
          LabeledContent(l.shared("scheduledTasks.form.day"), value: l.number(draft.fields.day))
        }
        .accessibilityLabel(Text(verbatim: l.shared("scheduledTasks.form.day")))
        .accessibilityValue(Text(verbatim: l.number(draft.fields.day)))
      }
      if draft.fields.kind == .yearly {
        LabeledPicker(selection: Binding(get: { draft.fields.month }, set: { draft.fields.setMonth($0) })) {
          ForEach(1...12, id: \.self) { Text(verbatim: ScheduleText.monthName(l.locale, $0)).tag($0) }
        } label: {
          Text(verbatim: l.shared("scheduledTasks.form.month"))
        }
        Stepper(value: yearlyDay, in: 1...lastDay) {
          LabeledContent(l.shared("scheduledTasks.form.dayYearly"), value: l.number(yearlyDay.wrappedValue))
        }
        .accessibilityLabel(Text(verbatim: l.shared("scheduledTasks.form.dayYearly")))
        .accessibilityValue(Text(verbatim: l.number(yearlyDay.wrappedValue)))
      }
    } header: {
      Text(verbatim: l.shared("scheduledTasks.form.section.schedule"))
    } footer: {
      // Nothing at all while there is nothing to say, so the section has no footer gap.
      if problems.contains(.runAtPast) || monthEndNote || leapNote || zoneNote {
        VStack(alignment: .leading, spacing: 4) {
          if problems.contains(.runAtPast) {
            Text(verbatim: l.shared(TaskFieldProblem.runAtPast.messageKey)).foregroundStyle(
              SemanticForeground.fieldError.color)
          }
          if monthEndNote {
            Text(verbatim: l.shared("scheduledTasks.form.day.description"))
          }
          if leapNote {
            Text(
              verbatim: l.shared(
                "scheduledTasks.form.day.descriptionLeap",
                ScheduleText.monthDay(l.locale, month: 2, day: 29, long: true),
                ScheduleText.monthDay(l.locale, month: 2, day: 28, long: true)))
          }
          if zoneNote {
            Text(verbatim: l.shared("scheduledTasks.form.zoneDescription", l.isolated(zone.zone.identifier)))
          }
        }
      }
    }
    if draft.fields.kind == .weekly {
      Section {
        ForEach(ScheduleText.weekdays, id: \.self) { day in
          Toggle(
            isOn: Binding(get: { draft.fields.days.contains(day) }, set: { draft.fields.setDay(day, $0) })
          ) {
            Text(verbatim: ScheduleText.weekdayName(l.locale, day, long: true) ?? day.rawValue)
          }
          .id(day == ScheduleText.weekdays.first ? TaskFieldProblem.daysMissing.anchor : "task.day.\(day.rawValue)")
        }
      } header: {
        Text(verbatim: l.shared("scheduledTasks.form.days"))
      } footer: {
        if problems.contains(.daysMissing) {
          Text(verbatim: l.shared(TaskFieldProblem.daysMissing.messageKey)).foregroundStyle(
            SemanticForeground.fieldError.color)
        }
      }
    }
    // A Manual only task has no run to miss, and a kind this build does not know has no window to show.
    if draft.fields.kind != nil && draft.fields.kind != .manual {
      Section {
        LabeledPicker(selection: $draft.fields.catchUpHours) {
          ForEach(catchUpOptions, id: \.self) { hours in
            Text(verbatim: hours == 0 ? l.shared("scheduledTasks.form.catchUp.off") : l.catchUpWindowWords(hours))
              .tag(hours)
          }
        } label: {
          Text(verbatim: l.shared("scheduledTasks.form.catchUp"))
        }
      } footer: {
        Text(verbatim: l.shared("scheduledTasks.form.catchUp.description"))
      }
    }
    Section {
      Toggle(isOn: $draft.fields.enabled) {
        SettingLabel(
          label: l.shared("scheduledTasks.form.enabled"),
          description: l.shared(
            draft.fields.enabled
              ? "scheduledTasks.form.enabled.descriptionOn" : "scheduledTasks.form.enabled.descriptionOff"))
      }
    }
  }

  private var monthEndNote: Bool { draft.fields.kind == .monthly && draft.fields.day >= 29 }

  /// Whether the yearly schedule is on 29 February, which runs on 28 February in a year without it.
  private var leapNote: Bool { draft.fields.kind == .yearly && draft.fields.month == 2 && yearlyDay.wrappedValue == 29 }

  /// The most days the yearly schedule's month ever has.
  private var lastDay: Int { ScheduleText.maxDayOfMonth(draft.fields.month) }

  /// The yearly schedule's day as saved, held to its month's last day.
  private var yearlyDay: Binding<Int> {
    Binding(get: { min(draft.fields.day, lastDay) }, set: { draft.fields.day = $0 })
  }

  /// The windows the picker lists: the ones this build knows, and one a newer daemon allows while it is the value.
  private var catchUpOptions: [Int] {
    TaskFields.catchUpWindows.contains(draft.fields.catchUpHours)
      ? TaskFields.catchUpWindows : TaskFields.catchUpWindows + [draft.fields.catchUpHours]
  }

  private var zoneNote: Bool { zone.named && timed }

  /// Whether the kind picked has a time the daemon's zone reads.
  private var timed: Bool {
    switch draft.fields.kind {
    case .once, .daily, .weekdays, .weekly, .monthly, .yearly: true
    default: false
    }
  }

  /// The time of day as a date in UTC, which the picker shows in UTC, so the wall-clock time is the one entered.
  private var timeBinding: Binding<Date> {
    Binding(
      get: {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = Self.utc
        return calendar.date(
          from: DateComponents(year: 2000, month: 1, day: 1, hour: draft.fields.hour, minute: draft.fields.timeMinute))
          ?? Date()
      },
      set: { date in
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = Self.utc
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        draft.fields.hour = parts.hour ?? 0
        draft.fields.timeMinute = parts.minute ?? 0
      })
  }
}
