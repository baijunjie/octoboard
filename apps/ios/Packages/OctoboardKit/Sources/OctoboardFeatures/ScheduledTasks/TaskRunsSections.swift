import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The Run history of a task, ported from the desktop window's `ScheduledTaskRuns.tsx`: its kept runs, most recent
/// first, each with when it ran, what started it and what came of it: the session it started, which opens it
/// (`onOpenSession`, leaving the page), that its script's condition was not met (not a failure), or why it could not;
/// and, for a task with a script, what the script came to (`RunScriptResult`). Listed when shown, and kept by the
/// daemon's broadcasts.
struct TaskRunsSections: View {
  let client: DeviceClient
  let task: ControlOutput.ScheduledTask
  let zone: TaskZone
  /// What listing the runs came to, which `ScheduledTaskDetail` holds and loads from its own `.task`: a
  /// modifier on the section would run once for each of its rows.
  let loading: RunsLoading
  /// A save of the form is under way, which the page is not left during: the runs' sessions cannot be opened.
  var busy = false
  var onOpenSession: (ControlOutput.Session) -> Void

  @Environment(\.localizer) private var l

  var body: some View {
    Section {
      if let runs = client.scheduledTasks.runs[task.id] {
        if runs.isEmpty {
          Text(verbatim: l.shared("scheduledTasks.runs.empty")).foregroundStyle(.secondary)
        }
        ForEach(runs, id: \.id) { run in
          RunRow(client: client, run: run, zone: zone, busy: busy, onOpenSession: onOpenSession)
        }
      } else if let failure = loading.failure {
        VStack(alignment: .leading, spacing: 6) {
          Label(l.shared("scheduledTasks.runs.listFailedTitle"), systemImage: "exclamationmark.triangle")
            .foregroundStyle(.red)
          Text(verbatim: l.failureSentence(failure)).font(.footnote)
          FailureDetailLine(l.failureDetail(failure))
          Button {
            loading.attempt += 1
          } label: {
            Text(verbatim: l.shared("error.tryAgain")).touchTarget()
          }
          .buttonStyle(.borderless)
        }
      } else {
        ProgressView()
      }
    }
  }
}

/// How listing a task's runs went and how many times it was tried.
@Observable @MainActor
final class RunsLoading {
  var failure: RequestError?
  var attempt = 0

  /// Lists the runs of `task`, as many times as `attempt` has been raised.
  func load(_ task: String, client: DeviceClient) async {
    do {
      try await client.scheduledTasks.refreshRuns(task, client: client)
      failure = nil
    } catch {
      failure = error as? RequestError ?? .connectionLost
    }
  }
}

private struct RunRow: View {
  let client: DeviceClient
  let run: ControlOutput.ScheduledTaskRun
  let zone: TaskZone
  let busy: Bool
  var onOpenSession: (ControlOutput.Session) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      mark.frame(width: 18)
      VStack(alignment: .leading, spacing: 4) {
        HStack(alignment: .firstTextBaseline) {
          Text(verbatim: ScheduleText.instant(l.locale, run.ranAt, zone: zone)).fontWeight(.medium)
          if let trigger { Text(verbatim: trigger).foregroundStyle(.secondary) }
        }
        .font(.subheadline)
        outcome.font(.footnote)
        if let script {
          RunScriptResult(script: script, showCondition: !isConditionNotMet).font(.footnote)
        }
      }
    }
  }

  @ViewBuilder private var mark: some View {
    switch run.outcome {
    case .started: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityHidden(true)
    case .conditionNotMet:
      Image(systemName: "minus.circle.fill").foregroundStyle(.secondary).accessibilityHidden(true)
    case .failed: Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red).accessibilityHidden(true)
    case .unrecognized: Color.clear
    }
  }

  /// What the run's script came to, for a task with one.
  private var script: ControlOutput.ScriptOutcome? {
    switch run.outcome {
    case .started(let started): started.script
    case .conditionNotMet(let notMet): notMet.script
    case .failed(let failed): failed.script
    case .unrecognized: nil
    }
  }

  private var isConditionNotMet: Bool {
    if case .conditionNotMet = run.outcome { true } else { false }
  }

  private var trigger: String? {
    switch run.trigger {
    case .scheduled: l.shared("scheduledTasks.runs.trigger.scheduled")
    case .catchUp: l.shared("scheduledTasks.runs.trigger.catchUp")
    case .runNow: l.shared("scheduledTasks.runs.trigger.runNow")
    case .unrecognized: nil
    }
  }

  @ViewBuilder private var outcome: some View {
    switch run.outcome {
    case .started(let started):
      VStack(alignment: .leading, spacing: 2) {
        // An archived session is still held, and shows its history; a removed one is not.
        if let session = client.store.sessions[started.session] {
          Button {
            onOpenSession(session)
          } label: {
            Text(verbatim: l.shared("scheduledTasks.runs.started", l.isolated(sessionDisplayTitle(session))))
          }
          .buttonStyle(.borderless)
          .disabled(busy)
        } else {
          Text(verbatim: l.shared("scheduledTasks.runs.startedGone")).foregroundStyle(.secondary)
        }
        if started.startedIndependent {
          Text(verbatim: l.shared("scheduledTasks.runs.startedIndependent")).foregroundStyle(.secondary)
        }
      }
    case .conditionNotMet:
      Text(verbatim: l.shared("scheduledTasks.runs.conditionNotMet")).fontWeight(.medium)
    case .failed(let failed):
      // The reason is behind Details, as the desktop window's run history has it.
      let error = DaemonError(code: failed.code, params: failed.params, message: failed.message)
      DisclosureGroup {
        VStack(alignment: .leading, spacing: 4) {
          Text(verbatim: l.message(error))
            .foregroundStyle(.secondary)
            .textSelection(.enabled)
          FailureDetailLine(l.unwordedText(error))
        }
      } label: {
        HStack(alignment: .firstTextBaseline) {
          Text(verbatim: l.shared("scheduledTasks.runs.failed"))
          Spacer(minLength: 8)
          Text(verbatim: l.shared("error.details")).foregroundStyle(.tint)
        }
        .frame(minHeight: touchTargetSide)
      }
    case .unrecognized:
      EmptyView()
    }
  }
}
