import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// What a request for a scheduled task shows under its sentence, ported from the desktop window's
/// `ScheduledTaskRequestMessage.tsx` and `ScheduledTaskLaunchRows.tsx`: for a delete, what is not affected; for an
/// update, which parts change; for a create and for an update's new values, the schedule in the page's words, whether
/// it starts on, whether it archives its sessions, how long a missed run is made up (not for Manual only), its script
/// step (the file and its arguments in full, the condition and the timeout, or that it is removed) and the launch
/// settings the task names (a setting left open is left out, but for the agent: it is Automatic where each run picks it,
/// and that of the account where the task names an account alone, and the account of a named agent, which is Automatic
/// where the task names none; where an automatic launch holds a model, effort or
/// switch, a note says only the default agent takes them);
/// and the prompt and an inline script's text the requesting session wrote, each behind a disclosure, which the user
/// can read in full before approving.
struct TaskRequestSections: View {
  let client: DeviceClient
  let request: ControlOutput.Event.SessionRequest

  @Environment(\.localizer) private var l
  @State private var showsPrompt = false
  @State private var showsScript = false

  private var store: DeviceStore { client.store }

  var body: some View {
    let tasks = client.scheduledTasks
    let changes = TaskRequests.changedParts(request, tasks: tasks).map { l.shared($0) }
    if request.action == .deleteScheduledTask {
      Section { Text(verbatim: l.shared("scheduledTasks.deleteMessage")) }
    }
    if !changes.isEmpty {
      Section {
        Text(verbatim: l.shared("dialog.sessionRequest.task.changes", ListWording.joined(changes, locale: l.locale)))
      }
    }
    let rows = rows(zone: TaskZone(daemon: tasks.timeZone))
    if !rows.isEmpty {
      Section {
        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
          switch row {
          case .text(let label, let value):
            LabeledContent(label, value: value)
          case .code(let label, let items):
            // A path or the arguments, each argument in a box of its own, so one holding spaces or a line break, or an
            // empty one, shows where it begins and ends; one with nothing to read is named for VoiceOver.
            LabeledContent {
              VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                  Text(verbatim: item)
                    .font(.callout.monospaced())
                    .frame(minWidth: 16, minHeight: 18, alignment: .leading)
                    .padding(.horizontal, 4)
                    .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(.secondary.opacity(0.5)))
                    .textSelection(.enabled)
                    .accessibilityLabel(
                      Text(
                        verbatim: item.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                          ? l.app("scheduledTasks.request.blankArgument") : item))
                }
              }
              .environment(\.layoutDirection, .leftToRight)
            } label: {
              Text(verbatim: label)
            }
          }
        }
      } footer: {
        if let launch = request.scheduledTask?.launch, TaskLaunch(launch).holdsDefaultAgentSettings {
          Text(verbatim: l.shared("scheduledTasks.launch.defaultAgentOnly"))
        }
      }
    }
    if let prompt = TaskRequests.prompt(request), !prompt.isEmpty {
      Section {
        DisclosureGroup(isExpanded: $showsPrompt) {
          Text(verbatim: prompt).font(.callout).textSelection(.enabled)
        } label: {
          Text(verbatim: l.shared("dialog.sessionRequest.prompt.prompt"))
        }
        .groupedRowDisclosure()
      }
    }
    if case .value(let script) = TaskRequests.script(request), case .inline(let inline) = script.source {
      Section {
        DisclosureGroup(isExpanded: $showsScript) {
          Text(verbatim: inline.text).font(.callout.monospaced()).environment(\.layoutDirection, .leftToRight)
            .frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
        } label: {
          Text(verbatim: l.shared("dialog.sessionRequest.script.text"))
        }
        .groupedRowDisclosure()
      }
    }
  }

  /// A row of a create's or an update's values: a label and its value, or, for a script's file path and arguments, the
  /// items written in a monospaced face, one to a line.
  private enum Row {
    case text(String, String)
    case code(String, [String])
  }

  private func rows(zone: TaskZone) -> [Row] {
    let asked = request.scheduledTask
    guard request.action == .createScheduledTask || request.action == .updateScheduledTask else { return [] }
    var rows: [Row] = []
    if request.action == .updateScheduledTask,
      let title = asked?.launch?.title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty
    {
      rows.append(.text(l.shared("common.name"), title))
    }
    if let schedule = asked?.schedule, let when = ScheduleText.words(schedule, locale: l.locale, zone: zone, l.words) {
      rows.append(.text(l.shared("scheduledTasks.form.schedule"), when))
    }
    if request.action == .createScheduledTask {
      rows.append(
        .text(
          l.shared("scheduledTasks.form.enabled"),
          l.shared(
            asked?.enabled == true ? "dialog.sessionRequest.task.enabled.on" : "dialog.sessionRequest.task.enabled.off")
        ))
    }
    if let archive = asked?.autoArchive {
      rows.append(
        .text(
          l.shared("scheduledTasks.form.autoArchive"),
          l.shared(archive ? "dialog.sessionRequest.task.enabled.on" : "dialog.sessionRequest.task.enabled.off")
        ))
    }
    // A request that carries the window comes from a daemon that has it, whatever tasks are listed.
    if let hours = asked?.catchUpHours, TaskRequests.catchUpApplies(request, tasks: client.scheduledTasks) {
      rows.append(
        .text(
          l.shared("scheduledTasks.form.catchUp"),
          hours == 0 ? l.shared("scheduledTasks.form.catchUp.off") : l.catchUpWindowWords(hours)))
    }
    // A prompt an update clears is told here, since there is no text for the disclosure.
    if request.action == .updateScheduledTask, TaskRequests.prompt(request) == "" {
      rows.append(.text(l.shared("scheduledTasks.form.prompt"), l.shared("dialog.sessionRequest.task.removed")))
    }
    switch TaskRequests.script(request) {
    case .null:
      rows.append(
        .text(l.shared("scheduledTasks.form.section.script"), l.shared("dialog.sessionRequest.task.removed")))
    case .value(let script):
      if case .file(let file) = script.source {
        rows.append(
          .code(
            l.shared("scheduledTasks.form.script.path"), [TaskScriptRules.shownPath(file.path, paths: store.hostPaths)]
          ))
        if !file.args.isEmpty { rows.append(.code(l.shared("scheduledTasks.form.script.args"), file.args)) }
      }
      if let condition = TaskScriptRules.labelKey(script.condition) {
        rows.append(.text(l.shared("scheduledTasks.form.script.condition"), l.shared(condition)))
      }
      rows.append(
        .text(l.shared("scheduledTasks.form.script.timeout"), l.timeoutWords(script.timeoutSeconds)))
    case .absent:
      break
    }
    if let launch = asked?.launch {
      rows += launchRows(launch, projectTask: request.project != nil).map { .text($0.label, $0.value) }
    }
    return rows
  }

  /// The launch settings a task names, as the session dialogs show them; a setting left open is left out but the
  /// agent's (Automatic, or the named account's) and a named agent's account (Automatic), and an id the store cannot name is shown as it is.
  private func launchRows(
    _ launch: ControlOutput.ScheduledTaskLaunch, projectTask: Bool
  ) -> [(label: String, value: String)] {
    var rows: [(label: String, value: String)] = []
    let named = TaskLaunch(launch)
    let agent = launch.agent ?? TaskLaunchRules.accountsAgent(named, store.settings?.accounts ?? [])
    let unknown = l.shared("session.modelEffort.unknownItem")
    if named.isAutomatic {
      rows.append((l.shared("dialog.session.agent"), l.shared("scheduledTasks.agent.automatic")))
    }
    if let agent { rows.append((l.shared("dialog.session.agent"), l.providerLabel(agent, store.providers))) }
    switch launch.account {
    case .absent:
      if named.takesAutomaticAccount {
        rows.append((l.shared("session.agentTooltip.account"), l.shared("scheduledTasks.account.automatic")))
      }
    case .null:
      // The default account is the agent's, so without an agent it is only called the default.
      let name =
        agent.map { agent in
          store.settings?.defaultAccountNames[agent].flatMap {
            $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0
          } ?? l.shared("settings.accounts.defaultName")
        } ?? unknown
      rows.append((l.shared("session.agentTooltip.account"), name))
    case .value(let id):
      rows.append(
        (l.shared("session.agentTooltip.account"), store.settings?.accounts.first { $0.id == id }?.name ?? id))
    }
    let display = agent.flatMap { store.provider($0)?.modelDisplay }
    switch launch.model {
    case .absent: break
    case .null: rows.append((l.shared("session.agentTooltip.model"), unknown))
    case .value(let model):
      rows.append((l.shared("session.agentTooltip.model"), RunningLaunch.displayName(model, display)))
    }
    switch launch.effort {
    case .absent: break
    case .null: rows.append((l.shared("dialog.agentSettings.effort"), unknown))
    case .value(let effort): rows.append((l.shared("dialog.agentSettings.effort"), effort))
    }
    // A workspace task has no session to report to.
    if let owner = launch.boundTo, projectTask {
      rows.append(
        (l.shared("scheduledTasks.form.reportTo"), store.sessions[owner].map(sessionDisplayTitle) ?? owner))
    }
    // The provider's declared order, then any it does not declare.
    let declared = agent.map { LaunchRules.compatibilitySettings(store.providers, $0).map(\.id) } ?? []
    let held = launch.compatibility
    let ordered = declared.filter { held[$0] != nil } + held.keys.filter { !declared.contains($0) }.sorted()
    for setting in ordered {
      let key = agent.map { "provider.\($0).setting.\(setting).heading" }
      let label = key.flatMap { l.hasShared($0) ? l.shared($0) : nil } ?? setting
      let on = held[setting] == true
      rows.append(
        (label, l.shared(on ? "dialog.agentSettings.compatibilityOn" : "dialog.agentSettings.compatibilityOff")))
    }
    return rows
  }
}
