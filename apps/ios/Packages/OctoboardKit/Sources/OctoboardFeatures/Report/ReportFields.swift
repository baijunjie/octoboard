import Foundation
import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// An input field: its label, description, control and any validation error. While the page is
/// locked (a history page, a submitted page, a submission under way) the control is drawn as the value to read.
struct ReportFieldView: View {
  var input: ReportInput
  @Environment(\.reportForm) private var form
  @Environment(\.localizer) private var l

  private var value: ReportFieldValue { form?.values[input.name] ?? input.defaultValue }
  private var locked: Bool { form?.locked ?? true }
  /// The label as the system draws or reads it by itself.
  private var name: String { TextMarkdown.withoutMarks(input.label) }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if showsSeparateLabel {
        // A text field (`fieldName`) carries the title as its own name, so VoiceOver reads it once.
        InlineMarkdownText(input.label).font(.subheadline.weight(.medium))
          .accessibilityHidden(namesItsField)
      }
      if describesChoices { descriptionText }
      control
      if !describesChoices { descriptionText }
      if let issue = form?.issues[input.name] {
        Text(verbatim: ReportIssueWording.text(issue, l)).font(.caption).foregroundStyle(
          SemanticForeground.fieldError.color)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .id(input.name)
    .accessibilityElement(children: .contain)
  }

  private var describesChoices: Bool {
    switch input.kind {
    case .radio, .checkboxes: true
    default: false
    }
  }

  @ViewBuilder private var descriptionText: some View {
    if let description = input.description {
      DescriptionView(description, codeScale: 12 / 13).font(.caption)
    }
  }

  private var showsSeparateLabel: Bool {
    switch input.kind {
    case .toggle: false
    case .select: locked
    default: true
    }
  }

  /// Whether the control is a text field, which carries the label as its own name.
  private var namesItsField: Bool {
    switch input.kind {
    case .text, .textarea, .number: !locked
    default: false
    }
  }

  private func set(_ value: ReportFieldValue) { form?.setValue(value, input.name) }

  private var text: Binding<String> {
    Binding(get: { value.text ?? "" }, set: { set(.text($0)) })
  }

  @ViewBuilder private var control: some View {
    switch input.kind {
    case .text(let placeholder, _, _, _):
      if locked {
        readOnly(value.text ?? "")
      } else {
        // Named by the field's label, its placeholder only a prompt, so VoiceOver has a name whatever it holds.
        TextField(name, text: text, prompt: Text(verbatim: TextMarkdown.withoutMarks(placeholder ?? "")))
          .fieldName(name)
          .textFieldStyle(.roundedBorder)
          .submitLabel(.send)
          .onSubmit { pressFirstSubmit() }
      }
    case .textarea(let placeholder, _, _, let rows):
      if locked {
        readOnly(value.text ?? "")
      } else {
        MultilineInput(
          name: name, text: text, prompt: TextMarkdown.linesWithoutInlineMarks(placeholder ?? ""), height: .fixed(rows)
        )
        .textFieldStyle(.roundedBorder)
      }
    case .number:
      if locked {
        readOnly(value.text ?? "")
      } else {
        TextField(name, text: text, prompt: Text(verbatim: ""))
          .fieldName(name)
          .reportNumericKeyboard()
          .textFieldStyle(.roundedBorder)
          .onSubmit { pressFirstSubmit() }
      }
    case .temporal(let kind, let min, let max):
      ReportTemporalField(kind: kind, min: min, max: max, required: input.required, text: text, locked: locked)
    case .radio(let options):
      // Each option is a 44 pt row, which spaces them.
      VStack(alignment: .leading, spacing: 0) {
        ForEach(options, id: \.value) { option in
          RadioRow(label: InlineMarkdownText(option.label), chosen: value.text == option.value) {
            set(.text(option.value))
          }
        }
      }
      .disabled(locked)
    case .select(let options, let placeholder):
      if locked {
        readOnly(options.first { $0.value == value.text }?.label ?? "", marked: true)
      } else {
        LabeledPicker(selection: text) {
          Text(verbatim: placeholder.map(TextMarkdown.withoutMarks) ?? l.shared("report.selectPlaceholder")).tag("")
          ForEach(options, id: \.value) { option in
            Text(verbatim: TextMarkdown.withoutMarks(option.label)).tag(option.value)
          }
        } label: {
          Text(verbatim: name)
        }
      }
    case .checkboxes(let options, _, _):
      VStack(alignment: .leading, spacing: 0) {
        ForEach(options, id: \.value) { option in
          let chosen = isChosen(option.value)
          Button {
            toggle(option.value)
          } label: {
            HStack(spacing: 8) {
              (chosen ? LucideIcon.squareCheck : .square).view()
                .foregroundStyle(chosen ? Color.accentColor : .secondary)
              InlineMarkdownText(option.label).foregroundStyle(.primary)
              Spacer(minLength: 0)
            }
            .frame(minHeight: touchTargetSide)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(locked)
          .accessibilityAddTraits(chosen ? .isSelected : [])
        }
      }
    case .toggle:
      Toggle(
        isOn: Binding(get: { value == .flag(true) }, set: { set(.flag($0)) })
      ) {
        Text(verbatim: name).font(.subheadline.weight(.medium))
      }
      .disabled(locked)
    case .slider(let min, let max, let step):
      let amount = { () -> Double in if case .amount(let amount) = value { amount } else { min } }()
      VStack(alignment: .leading, spacing: 2) {
        let binding = Binding(get: { amount }, set: { set(.amount($0)) })
        if let step, step > 0 {
          Slider(value: binding, in: min...max, step: step)
        } else {
          Slider(value: binding, in: min...max)
        }
        Text(verbatim: ReportTable.text(of: .number(amount), locale: l.locale, yes: "", no: ""))
          .font(.caption).monospacedDigit().foregroundStyle(.secondary)
      }
      .disabled(locked)
    }
  }

  private func isChosen(_ option: String) -> Bool {
    if case .selection(let chosen) = value { return chosen.contains(option) }
    return false
  }

  private func toggle(_ option: String) {
    var chosen: [String] = []
    if case .selection(let held) = value { chosen = held }
    if let index = chosen.firstIndex(of: option) { chosen.remove(at: index) } else { chosen.append(option) }
    set(.selection(chosen))
  }

  /// A value to read: at full strength and selectable, taking no press. `marked`: it is an option's label, whose Markdown
  /// is drawn; what someone typed is shown as typed.
  private func readOnly(_ text: String, marked: Bool = false) -> some View {
    Group {
      if marked { InlineMarkdownText(text) } else { Text(verbatim: text) }
    }
    .textSelection(.enabled)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(8)
    .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
  }

  /// Return in a single-line field presses the page's first shown `submit` button, as a browser's form does.
  private func pressFirstSubmit() {
    guard let form else { return }
    let buttons = reportComponents(in: form.content.body).enumerated().compactMap {
      _, component -> ControlOutput.Component.Submit? in
      if case .submit(let button) = component, form.shows(component) { return button }
      return nil
    }
    guard let button = buttons.first else { return }
    let place = ReportForm.submitButtons(of: form.content).firstIndex(of: button) ?? 0
    form.press(ReportForm.submitKey(place: place), ReportForm.submitter(of: button))
  }
}

/// A date, a time or a date and time with the system's own control. An optional one starts empty, shown as a button
/// that sets it, with a way to clear it again.
private struct ReportTemporalField: View {
  var kind: ReportInput.Temporal
  var min: String?
  var max: String?
  var required: Bool
  var text: Binding<String>
  var locked: Bool
  @Environment(\.localizer) private var l

  var body: some View {
    let current = ReportTemporal.date(text.wrappedValue, kind)
    HStack {
      if let current {
        if locked {
          Text(verbatim: current.formatted(display)).frame(maxWidth: .infinity, alignment: .leading)
        } else {
          DatePicker(
            "", selection: Binding(get: { current }, set: { text.wrappedValue = ReportTemporal.string($0, kind) }),
            in: range, displayedComponents: components
          )
          .systemPickerTint()
          .labelsHidden()
          if !required {
            Button {
              text.wrappedValue = ""
            } label: {
              LucideIcon.x.actionIcon(size: 17)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(l.shared("common.clear"))
          }
          Spacer(minLength: 0)
        }
      } else if locked {
        Text(verbatim: "").frame(maxWidth: .infinity, alignment: .leading)
      } else {
        Button(placeholder) {
          let start = ReportTemporal.date(min, kind) ?? Date()
          text.wrappedValue = ReportTemporal.string(
            Swift.min(Swift.max(Date(), start), ReportTemporal.date(max, kind) ?? .distantFuture), kind)
        }
        .buttonStyle(.bordered)
        Spacer(minLength: 0)
      }
    }
  }

  private var placeholder: String {
    switch kind {
    case .date: l.app("report.date.choose")
    case .time: l.app("report.time.choose")
    case .datetime: l.app("report.datetime.choose")
    }
  }

  private var components: DatePickerComponents {
    switch kind {
    case .date: .date
    case .time: .hourAndMinute
    case .datetime: [.date, .hourAndMinute]
    }
  }

  private var display: Date.FormatStyle {
    switch kind {
    case .date: Date.FormatStyle(date: .long, time: .omitted, locale: l.locale)
    case .time: Date.FormatStyle(date: .omitted, time: .shortened, locale: l.locale)
    case .datetime: Date.FormatStyle(date: .long, time: .shortened, locale: l.locale)
    }
  }

  private var range: ClosedRange<Date> {
    let low = ReportTemporal.date(min, kind) ?? .distantPast
    let high = ReportTemporal.date(max, kind) ?? .distantFuture
    return low <= high ? low...high : .distantPast ... .distantFuture
  }
}

/// A field's date and time text (`YYYY-MM-DD`, `HH:MM`, `YYYY-MM-DDTHH:MM`, local) as a `Date` and back.
enum ReportTemporal {
  private static func formatter(_ kind: ReportInput.Temporal) -> DateFormatter {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.calendar = Calendar(identifier: .gregorian)
    formatter.timeZone = .current
    formatter.dateFormat =
      switch kind {
      case .date: "yyyy-MM-dd"
      case .time: "HH:mm"
      case .datetime: "yyyy-MM-dd'T'HH:mm"
      }
    return formatter
  }

  static func date(_ text: String?, _ kind: ReportInput.Temporal) -> Date? {
    guard let text, !text.isEmpty else { return nil }
    return formatter(kind).date(from: text)
  }

  static func string(_ date: Date, _ kind: ReportInput.Temporal) -> String {
    formatter(kind).string(from: date)
  }
}

/// The words of what is wrong with a field, in the UI's language.
enum ReportIssueWording {
  static func text(_ issue: ReportFieldIssue, _ l: Localizer) -> String {
    func number(_ value: Double) -> String { ReportTable.text(of: .number(value), locale: l.locale, yes: "", no: "") }
    switch issue {
    case .required: return l.shared("report.invalid.required")
    case .requiredChoice: return l.shared("report.invalid.requiredChoice")
    case .requiredSelection: return l.shared("report.invalid.requiredSelection")
    case .pattern: return l.shared("report.invalid.pattern")
    case .patternUnchecked: return l.shared("report.invalid.patternUnchecked")
    case .notANumber: return l.shared("report.invalid.number")
    case .minLength(let count): return l.shared("report.invalid.minLength", count)
    case .maxLength(let count): return l.shared("report.invalid.maxLength", count)
    case .minSelected(let count): return l.shared("report.invalid.minSelected", l.number(count))
    case .maxSelected(let count): return l.shared("report.invalid.maxSelected", l.number(count))
    case .min(let limit): return l.shared("report.invalid.min", number(limit))
    case .max(let limit): return l.shared("report.invalid.max", number(limit))
    case .notBefore(let limit): return l.shared("report.invalid.notBefore", l.isolated(limit))
    case .notAfter(let limit): return l.shared("report.invalid.notAfter", l.isolated(limit))
    case .step(let step): return l.shared("report.invalid.step", number(step))
    }
  }
}

/// A `submit` button: pending while its press is out, the others unavailable, and once the page is locked drawn
/// plain, the one that sent the submission staying highlighted.
struct ReportSubmitButton: View {
  var button: ControlOutput.Component.Submit
  var component: ControlOutput.Component
  @Environment(\.reportForm) private var form
  @Environment(\.localizer) private var l

  var body: some View {
    if let form {
      let place = ReportForm.submitButtons(of: form.content).firstIndex(of: button) ?? 0
      let key = ReportForm.submitKey(place: place)
      let submitter = ReportForm.submitter(of: button)
      let pending = form.pendingKey == key
      // After a submission the button that sent it is the one drawn as pressed; with none named, they all are.
      let sent =
        form.submission.map { sub in submitter.map { sub[$0.name] == .string($0.value) } ?? true } ?? false
      Button {
        form.press(key, submitter)
      } label: {
        HStack(spacing: 8) {
          if pending { LoadingIndicator.inlineOnFill() }
          InlineMarkdownText(button.label ?? l.shared("report.submit"))
        }
        .frame(maxWidth: .infinity)
      }
      .buttonStyle(.primary(fill: form.locked && !sent && !pending ? .gray : .accentColor))
      .disabled(form.locked && !pending)
      .accessibilityAddTraits(form.locked && sent ? .isSelected : [])
    }
  }
}

/// A `choices` component: a row of buttons, each of which submits the form with one press.
struct ReportChoices: View {
  var choices: ControlOutput.Component.Choices
  @Environment(\.reportForm) private var form

  var body: some View {
    if let form {
      VStack(alignment: .leading, spacing: 6) {
        if let label = choices.label { InlineMarkdownText(label).font(.subheadline.weight(.medium)) }
        FlowLayout(alignment: .top) {
          ForEach(choices.options, id: \.value) { option in
            let key = ReportForm.choiceKey(name: choices.name, value: option.value)
            let pending = form.pendingKey == key
            let sent = form.submission?[choices.name] == .string(option.value)
            Button {
              form.press(key, ReportSubmitter(name: choices.name, value: option.value))
            } label: {
              HStack(spacing: 6) {
                if pending { LoadingIndicator.inlineOnFill() }
                InlineMarkdownText(option.label ?? option.value)
              }
            }
            .buttonStyle(.primary(fill: sent || !form.locked || pending ? .accentColor : .gray))
            .disabled(form.locked && !pending)
            .accessibilityAddTraits(sent ? .isSelected : [])
          }
        }
      }
    }
  }
}

extension View {
  /// The decimal pad for a number field, where the platform has one.
  fileprivate func reportNumericKeyboard() -> some View {
    #if canImport(UIKit)
      keyboardType(.decimalPad)
    #else
      self
    #endif
  }
}
