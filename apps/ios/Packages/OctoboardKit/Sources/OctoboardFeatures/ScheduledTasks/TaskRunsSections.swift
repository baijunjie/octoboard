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
          Label(l.shared("scheduledTasks.runs.empty"), lucide: .listX)
            .labelStyle(.compactInline)
            .foregroundStyle(.secondary)
        }
        ForEach(runs, id: \.id) { run in
          RunRow(client: client, run: run, zone: zone, busy: busy, onOpenSession: onOpenSession)
        }
      } else if let failure = loading.failure {
        VStack(alignment: .leading, spacing: 6) {
          Label {
            Text(verbatim: l.shared("scheduledTasks.runs.listFailedTitle")).foregroundStyle(
              SemanticForeground.dangerText.color)
          } icon: {
            Image(lucide: .circleAlert).foregroundStyle(SemanticForeground.dangerMark.color)
          }
          .labelStyle(.compactInline)
          Text(verbatim: l.failureSentence(failure)).font(.footnote)
            .fixedSize(horizontal: false, vertical: true)
          FailureDetails(l.failureDetail(failure))
          Button {
            loading.attempt += 1
          } label: {
            Text(verbatim: l.shared("error.tryAgain")).touchTarget()
          }
          .buttonStyle(.borderless)
        }
      } else {
        LoadingIndicator()
      }
    } footer: {
      if client.scheduledTasks.runs[task.id]?.isEmpty == true {
        Text(verbatim: l.emptyMessage("tasks.runs"))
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

/// One run. Its lines are evenly spaced whatever came of it, folded or open: the disclosures among them are compact.
struct RunRow: View {
  let client: DeviceClient
  let run: ControlOutput.ScheduledTaskRun
  let zone: TaskZone
  let busy: Bool
  var onOpenSession: (ControlOutput.Session) -> Void
  @Environment(\.localizer) private var l

  @State private var showingDetails = false

  var body: some View {
    HStack(alignment: .firstLineCenter, spacing: 10) {
      mark.frame(minWidth: 18)
      VStack(alignment: .leading, spacing: NestedDisclosureStyle.compactSpacing) {
        ViewThatFits(in: .horizontal) {
          HStack(alignment: .firstTextBaseline) { runTimeAndTrigger }
            .fixedSize(horizontal: true, vertical: false)
          VStack(alignment: .leading, spacing: NestedDisclosureStyle.compactSpacing) { runTimeAndTrigger }
        }
        .font(.subheadline)
        // In front of the script's result, whose tap area gives way to the outcome's button or selectable text where
        // the two would meet.
        outcome.font(.footnote).zIndex(1)
        if let script {
          RunScriptResult(
            script: script, showCondition: !isConditionNotMet, expandedFailureCode: expandedFailureCode
          )
          .font(.footnote)
        }
      }
      .lineLimit(nil)
      .fixedSize(horizontal: false, vertical: true)
    }
  }

  @ViewBuilder private var runTimeAndTrigger: some View {
    Text(verbatim: ScheduleText.instant(l.locale, run.ranAt, zone: zone))
      .fontWeight(.medium)
      .firstLineCenterGuide()
    if let trigger { Text(verbatim: trigger).foregroundStyle(.secondary) }
  }

  private var expandedFailureCode: String? {
    guard showingDetails, case .failed(let failure) = run.outcome else { return nil }
    return failure.code
  }

  @ViewBuilder private var mark: some View {
    switch run.outcome {
    case .started:
      LucideIcon.circleCheck.view(size: 17).foregroundStyle(SemanticForeground.successMark.color).accessibilityHidden(
        true)
    case .conditionNotMet:
      LucideIcon.circleMinus.view(size: 17).foregroundStyle(SemanticForeground.muted.color).accessibilityHidden(true)
    case .failed:
      LucideIcon.circleAlert.view(size: 17).foregroundStyle(SemanticForeground.dangerMark.color).accessibilityHidden(
        true)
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
      VStack(alignment: .leading, spacing: NestedDisclosureStyle.compactSpacing) {
        // An archived session is still held, and shows its history; a removed one is not.
        if let session = client.store.sessions[started.session] {
          Button {
            onOpenSession(session)
          } label: {
            Text(verbatim: l.shared("scheduledTasks.runs.started", l.isolated(sessionDisplayTitle(session))))
              .multilineTextAlignment(.leading)
              .foregroundStyle(.tint)
              .touchTarget(TouchReach(below: NestedDisclosureStyle.compactSpacing))
          }
          .buttonStyle(.plain)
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
      DisclosureGroup(isExpanded: $showingDetails) {
        VStack(alignment: .leading, spacing: NestedDisclosureStyle.compactSpacing) {
          Text(verbatim: l.listedSentence(error))
            .foregroundStyle(.secondary)
            .textSelection(.enabled)
          ForEach(l.runGuidance(error, signInHint: l.signInHint(of: error, device: client)), id: \.self) { line in
            Text(verbatim: line)
          }
          FailureDetailLine(l.unwordedText(error))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
      } label: {
        HStack(alignment: .firstTextBaseline) {
          Text(verbatim: l.shared("scheduledTasks.runs.failed"))
          Spacer(minLength: 8)
          Text(verbatim: l.shared("error.details"))
        }
        .foregroundStyle(SemanticForeground.dangerText.color)
      }
      // Its tap area takes in the time above it.
      .disclosureGroupStyle(NestedDisclosureStyle(compact: TouchReach(below: NestedDisclosureStyle.compactSpacing)))
    case .unrecognized:
      EmptyView()
    }
  }
}
