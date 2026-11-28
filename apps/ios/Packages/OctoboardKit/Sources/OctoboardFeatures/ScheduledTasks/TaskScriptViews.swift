import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The task form's Script section, ported from the desktop window's `ScheduledTaskForm.tsx` ("The form" in
/// `docs/product/scheduled-tasks-page.md`): the source (none, script text or a file with its arguments), and for a
/// source the condition that starts the session and the timeout. What was typed in each source is kept while another
/// is picked. A source or a condition this build does not know shows none picked and is kept until one is picked.
struct TaskScriptSection: View {
  @Bindable var draft: TaskDraft
  let problems: Set<TaskFieldProblem>
  @Environment(\.localizer) private var l
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    Section {
      LabeledPicker(selection: $draft.fields.scriptKind) {
        Text(verbatim: l.shared("scheduledTasks.form.script.kind.none")).tag(ScriptKind.none)
        Text(verbatim: l.shared("scheduledTasks.form.script.kind.inline")).tag(ScriptKind.inline)
        Text(verbatim: l.shared("scheduledTasks.form.script.kind.file")).tag(ScriptKind.file)
      } label: {
        Text(verbatim: l.shared("scheduledTasks.form.script"))
      }
      switch draft.fields.scriptKind {
      case .inline:
        LabelledField(title: l.shared("scheduledTasks.form.script.text")) {
          MultilineInput(
            name: l.shared("scheduledTasks.form.script.text"), text: $draft.fields.scriptText,
            prompt: l.shared("common.example", l.shared("scheduledTasks.form.script.text.example")),
            height: .lines(3...12)
          )
          .font(.callout.monospaced())
          // Read left to right once it holds text, as a path is.
          .environment(\.layoutDirection, draft.fields.scriptText.isEmpty ? l.layoutDirection : .leftToRight)
          .plainTextInput()
          note(
            problem: .scriptTextMissing, description: l.shared("scheduledTasks.form.script.text.description"))
        }
        .id(TaskFieldProblem.scriptTextMissing.anchor)
      case .file:
        LabelledField(title: l.shared("scheduledTasks.form.script.path")) {
          TextField(
            text: $draft.fields.scriptPath,
            prompt: Text(
              verbatim: l.shared("common.example", l.shared("scheduledTasks.form.script.path.example")))
          ) {
            Text(verbatim: l.shared("scheduledTasks.form.script.path"))
          }
          .fieldName(l.shared("scheduledTasks.form.script.path"))
          .font(.callout.monospaced())
          // A path is read left to right once it holds text.
          .environment(\.layoutDirection, draft.fields.scriptPath.isEmpty ? l.layoutDirection : .leftToRight)
          .plainTextInput()
          note(
            problem: .scriptPathMissing, description: l.shared("scheduledTasks.form.script.path.description"))
        }
        .id(TaskFieldProblem.scriptPathMissing.anchor)
        LabelledField(title: l.shared("scheduledTasks.form.script.args")) {
          MultilineInput(
            name: l.shared("scheduledTasks.form.script.args"), text: $draft.fields.scriptArgs,
            prompt: l.shared("scheduledTasks.form.script.args.placeholder"), height: .lines(2...8)
          )
          .font(.callout.monospaced())
          .environment(\.layoutDirection, draft.fields.scriptArgs.isEmpty ? l.layoutDirection : .leftToRight)
          .plainTextInput()
          Text(verbatim: l.shared("scheduledTasks.form.script.args.description"))
            .font(.footnote).foregroundStyle(.secondary)
        }
      case .none, .unknown:
        EmptyView()
      }
      if draft.fields.scriptKind == .inline || draft.fields.scriptKind == .file {
        LabeledPicker(selection: $draft.fields.scriptCondition) {
          ForEach(TaskScriptRules.conditions, id: \.self) { condition in
            Text(verbatim: TaskScriptRules.labelKey(condition).map { l.shared($0) } ?? "").tag(condition)
          }
        } label: {
          Text(verbatim: l.shared("scheduledTasks.form.script.condition"))
        }
        timeout
      }
    } header: {
      Text(verbatim: l.shared("scheduledTasks.form.section.script"))
    }
  }

  /// The timeout's number and unit, and what it does. The number is held between 1 and the most its unit allows within
  /// a day; changing the unit keeps it, lowered to that most where it is over it.
  @ViewBuilder private var timeout: some View {
    let unit = draft.fields.scriptTimeoutUnit
    let range = TaskScriptRules.minTimeoutSeconds...TaskScriptRules.maxTimeout(unit)
    VStack(alignment: .leading, spacing: 4) {
      let value = Binding(
        get: { draft.fields.scriptTimeout },
        set: { draft.fields.scriptTimeout = min(max($0, range.lowerBound), range.upperBound) })
      // The field stands beside the stepper rather than in its label, where VoiceOver would not reach it. The label
      // goes above them at the accessibility type sizes, as a word is not broken.
      let name = Text(verbatim: l.shared("scheduledTasks.form.script.timeout")).accessibilityHidden(true)
      let controls = HStack {
        TimeoutField(value: value, label: l.shared("scheduledTasks.form.script.timeout"))
        Stepper(value: value, in: range) {
          Text(verbatim: l.shared("scheduledTasks.form.script.timeout"))
        }
        .labelsHidden()
        // Its label is hidden: VoiceOver adjusting it hears the timeout it now holds, in its unit.
        .accessibilityValue(Text(verbatim: l.duration(draft.fields.scriptTimeout, unit)))
      }
      // One place for the field in either arrangement, so it keeps its text and the number pad as the size changes.
      let stacked = typeSize.isAccessibilitySize
      let layout =
        stacked
        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
        : AnyLayout(HStackLayout(spacing: 8))
      layout {
        name
        if !stacked { Spacer(minLength: 8) }
        controls
      }
      Text(verbatim: l.shared("scheduledTasks.form.script.timeout.description"))
        .font(.footnote).foregroundStyle(.secondary)
    }
    LabeledPicker(
      selection: Binding(get: { draft.fields.scriptTimeoutUnit }, set: { draft.fields.setTimeoutUnit($0) })
    ) {
      ForEach(TimeoutUnit.allCases, id: \.self) { unit in
        Text(verbatim: l.shared(unit.labelKey)).tag(unit)
      }
    } label: {
      Text(verbatim: l.shared("scheduledTasks.form.script.unit"))
    }
  }

  /// What is wrong with a field once a save was pressed, else what the field is for.
  private func note(problem: TaskFieldProblem, description: String) -> some View {
    Group {
      if problems.contains(problem) {
        Text(verbatim: l.shared(problem.messageKey)).foregroundStyle(SemanticForeground.fieldError.color)
      } else {
        Text(verbatim: description).foregroundStyle(.secondary)
      }
    }
    .font(.footnote)
  }
}

/// The timeout's number, typed: what is typed is kept as text and written to `value` as it is typed (a number held to
/// its bounds), so a Save pressed with the number pad still up saves it; leaving the field shows the value held.
/// The number is written and read in the language shown, so its digits are the ones the exit code is shown in.
private struct TimeoutField: View {
  @Binding var value: Int
  let label: String
  @Environment(\.localizer) private var l
  @State private var text = ""
  @FocusState private var focused: Bool
  @ScaledMetric(relativeTo: .body) private var width = 64

  private var style: IntegerFormatStyle<Int> { IntegerFormatStyle<Int>(locale: l.locale).grouping(.never) }

  /// The number `typed` holds: read in the language shown, else as ASCII digits; nil for no number.
  private func number(_ typed: String) -> Int? {
    let trimmed = typed.trimmingCharacters(in: .whitespaces)
    return (try? style.parseStrategy.parse(trimmed)) ?? Int(trimmed.filter(\.isASCII).filter(\.isNumber))
  }

  var body: some View {
    TextField(label, text: $text, prompt: Text(verbatim: ""))
      .fieldName(label)
      .multilineTextAlignment(.trailing)
      .monospacedDigit()
      .plainTextInput(.number)
      .frame(minWidth: width)
      .fixedSize()
      .focused($focused)
      // UIKit's text field takes focus only from a tap on its own text line: the rest of the 44 pt target is a view
      // behind it that focuses it.
      .frame(minHeight: touchTargetSide)
      .background {
        Color.clear.contentShape(Rectangle()).onTapGesture { focused = true }.accessibilityHidden(true)
      }
      .onAppear { text = value.formatted(style) }
      .onChange(of: text) { _, typed in
        if let number = number(typed) { value = number }
      }
      .onChange(of: value) { _, held in
        if !focused || number(text) != held { text = held.formatted(style) }
      }
      .onChange(of: focused) { _, now in if !now { text = value.formatted(style) } }
  }
}

/// The Running badge a task carries while it is at work (`ControlOutput.ScheduledTask.atWork`): a small spinner and
/// the word, read as the word.
struct RunningBadge: View {
  @Environment(\.localizer) private var l

  var body: some View {
    SoftBadge(l.shared("scheduledTasks.running"), tint: .accentColor, spinner: true)
  }
}

/// What a run's script came to, under the run's own outcome, ported from the desktop window's `RunScriptResult.tsx`:
/// one quiet line saying how it ended and, for a script that exited, whether its condition held (`showCondition`, left
/// out where the run's own words already say it did not); then, where there is anything to read, a disclosure folded
/// away to begin with holding the reason a script could not start and each stream it wrote to, as the tail the daemon
/// kept, in a bounded block that scrolls on its own and copies whole. Shown as written, plain. Lines of the run's own
/// stack, which spaces them, and none where there is nothing to say.
struct RunScriptResult: View {
  let script: ControlOutput.ScriptOutcome
  let showCondition: Bool
  let expandedFailureCode: String?
  @Environment(\.localizer) private var l
  @State private var expanded = false

  var body: some View {
    let reason: String? =
      if case .couldNotStart(let failed) = script.end,
        !failed.message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      {
        failed.message
      } else {
        nil
      }
    let streams = [
      (label: l.shared("scheduledTasks.runs.script.stdout"), tail: script.stdoutTail, cut: script.stdoutCut),
      (label: l.shared("scheduledTasks.runs.script.stderr"), tail: script.stderrTail, cut: script.stderrCut),
    ].filter { !$0.tail.isEmpty }
    let summary = summary
    Group {
      if let line = summary { Text(verbatim: line).foregroundStyle(.secondary) }
      if !streams.isEmpty || reason != nil {
        DisclosureGroup(isExpanded: $expanded) {
          VStack(alignment: .leading, spacing: NestedDisclosureStyle.compactSpacing) {
            if let reason { OutputBlock(text: reason, name: l.shared("scheduledTasks.runs.script.reason"), wrap: true) }
            ForEach(Array(streams.enumerated()), id: \.offset) { _, stream in
              VStack(alignment: .leading, spacing: NestedDisclosureStyle.compactSpacing) {
                Text(verbatim: stream.label).font(.caption.weight(.semibold)).foregroundStyle(.primary)
                if stream.cut {
                  Text(verbatim: l.shared("scheduledTasks.runs.script.cut")).font(.caption).foregroundStyle(.secondary)
                }
                OutputBlock(text: stream.tail, name: stream.label)
              }
            }
          }
        } label: {
          Text(
            verbatim: l.shared(
              reason != nil ? "scheduledTasks.runs.script.reason" : "scheduledTasks.runs.script.output")
          )
        }
        // Its tap area takes in the summary above, and what is under it: the row's end or, open, a stream's heading.
        // Without a summary the failure's selectable text is right above, and a reason under it is selectable too:
        // the area stops at either, short of 44 pt.
        .disclosureGroupStyle(
          NestedDisclosureStyle(
            compact: TouchReach(
              above: summary == nil ? NestedDisclosureStyle.compactSpacing : .infinity,
              below: expanded && reason != nil
                ? NestedDisclosureStyle.compactSpacing : NestedDisclosureStyle.rowEnd)))
      }
    }
  }

  /// How the script ended, with whether its condition held for one that exited; nil for an end this build does not
  /// know.
  private var summary: String? {
    let ended: String
    switch script.end {
    case .exited(let exited):
      ended =
        exited.code.map {
          l.shared("scheduledTasks.runs.script.exited", $0.formatted(.number.grouping(.never).locale(l.locale)))
        }
        ?? l.shared("scheduledTasks.runs.script.signal")
      guard showCondition else { return ended }
      let held = l.shared(
        script.conditionHeld
          ? "scheduledTasks.runs.script.conditionHeld" : "scheduledTasks.runs.script.conditionNotHeld")
      return l.shared("scheduledTasks.runs.script.summary", ended, held)
    case .timedOut:
      return expandedFailureCode == "script_timed_out" ? nil : l.shared("scheduledTasks.runs.script.timedOut")
    case .couldNotStart:
      return expandedFailureCode == "script_could_not_start"
        ? nil : l.shared("scheduledTasks.runs.script.couldNotStart")
    case .unrecognized: return nil
    }
  }
}

/// Keep each output line intact so columns line up. Only a system explanation wraps.
private struct OutputBlock: View {
  let text: String
  /// What the text is (Standard output), which names its copy button.
  let name: String
  var wrap = false
  /// The text's own height, which the block takes up to its bound.
  @State private var height: CGFloat = 0

  var body: some View {
    let axes: Axis.Set = wrap ? .vertical : [.horizontal, .vertical]
    CopyBox(text: text, copyName: name, firstLineFont: .caption.monospaced()) {
      ScrollView(axes) {
        Text(verbatim: copyBoxDisplayText(text))
          .font(.caption.monospaced())
          .textSelection(.enabled)
          .fixedSize(horizontal: !wrap, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding([.leading, .vertical], copyBoxInset)
          .onGeometryChange(for: CGFloat.self) {
            $0.size.height
          } action: {
            height = $0
          }
      }
      .scrollEdgeFade(axes)
      .defaultScrollAnchor(.topLeading)
      .scrollBounceBehavior(.basedOnSize, axes: [.horizontal, .vertical])
      .frame(height: min(max(height, 24), 240))
    }
    .environment(\.layoutDirection, .leftToRight)
  }
}
