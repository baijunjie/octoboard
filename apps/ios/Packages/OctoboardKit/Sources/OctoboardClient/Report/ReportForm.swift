import Foundation
import OctoboardProtocol

/// What the user has entered into a page's form, by field name.
public typealias ReportValues = [String: ReportFieldValue]

/// What is wrong with a field's value, as data for the catalog to word (the `report.invalid.*` messages).
public enum ReportFieldIssue: Equatable, Sendable {
  case required
  case requiredChoice
  case requiredSelection
  case pattern
  case patternUnchecked
  case notANumber
  case minLength(Int)
  case maxLength(Int)
  case minSelected(Int)
  case maxSelected(Int)
  case min(Double)
  case max(Double)
  case notBefore(String)
  case notAfter(String)
  case step(Double)
}

/// The submitter a press names: `name: value` joins the submission where it has one.
public struct ReportSubmitter: Equatable, Sendable {
  public var name: String
  public var value: String

  public init(name: String, value: String) {
    self.name = name
    self.value = value
  }
}

/// What testing a text field's `pattern` against the value it held came to.
public struct ReportPatternFinding: Equatable, Sendable {
  public var value: String
  public var result: ReportPattern.Result

  public init(value: String, result: ReportPattern.Result) {
    self.value = value
    self.result = result
  }
}

/// The result of pressing a submitter.
public enum ReportPress: Equatable, Sendable {
  /// Every shown field is right: what to send.
  case submit([String: ControlOutput.SubmittedValue])
  /// A field is wrong: the first of them, in the order the fields are drawn.
  case invalid(first: String)
}

/// The form a page's components make: the values its input fields hold, which components are shown, what is wrong with
/// a value, and the submission the values come to ("Checking a form before it is sent" in
/// `docs/product/report-page-components.md`). Pure, so each rule is tested without a view.
public enum ReportForm {
  /// The page's input fields in the order they are drawn.
  public static func inputs(of content: ControlOutput.PageContent) -> [ReportInput] {
    reportComponents(in: content.body).compactMap(\.input)
  }

  /// What every field holds before the user has touched it.
  public static func defaultValues(of content: ControlOutput.PageContent) -> ReportValues {
    Dictionary(inputs(of: content).map { ($0.name, $0.defaultValue) }, uniquingKeysWith: { first, _ in first })
  }

  /// The values a stored submission shows: what each field was submitted with, and for a field it left out (an empty
  /// optional one, or a hidden one) the empty value.
  public static func values(
    of content: ControlOutput.PageContent, submission: [String: ControlOutput.SubmittedValue]
  ) -> ReportValues {
    var values: ReportValues = [:]
    for input in inputs(of: content) {
      let submitted = submission[input.name]
      switch input.kind {
      case .number:
        if case .number(let number) = submitted {
          values[input.name] = .text(plain(number))
        } else {
          values[input.name] = .text("")
        }
      case .slider(let min, _, _):
        if case .number(let number) = submitted {
          values[input.name] = .amount(number)
        } else {
          values[input.name] = .amount(min)
        }
      case .toggle:
        values[input.name] = .flag(submitted == .bool(true))
      case .checkboxes:
        if case .array(let chosen) = submitted {
          values[input.name] = .selection(chosen)
        } else {
          values[input.name] = .selection([])
        }
      default:
        if case .string(let text) = submitted {
          values[input.name] = .text(text)
        } else {
          values[input.name] = .text("")
        }
      }
    }
    return values
  }

  /// A number as plain text: no trailing `.0` on a whole one.
  public static func plain(_ number: Double) -> String {
    if number.isFinite, number == number.rounded(), abs(number) < 1e15 { return String(Int64(number)) }
    return String(number)
  }

  public enum ParsedNumber: Equatable, Sendable {
    case empty
    case invalid
    case value(Double)
  }

  /// A number as the user types it: `,` stands in for the decimal point when there is no `.`.
  public static func parseNumber(_ text: String) -> ParsedNumber {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return .empty }
    var normalised = trimmed
    if !trimmed.contains("."), trimmed.split(separator: ",", omittingEmptySubsequences: false).count == 2 {
      normalised = trimmed.replacingOccurrences(of: ",", with: ".")
    }
    guard normalised.wholeMatch(of: /(?i)[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/) != nil, let number = Double(normalised)
    else { return .invalid }
    return .value(number)
  }

  // MARK: - Conditional display

  /// Which components are shown for the values held ("Conditional display" in
  /// `docs/product/report-page-components.md`): a component is shown while the field its `visible_when` names is shown
  /// and holds the value named, and a field is shown while every container around it is and its own condition holds. A
  /// field that is hidden holds no value, so what depends on it is hidden too, and a condition that leads back to
  /// itself is never met.
  public struct Visibility: Sendable {
    private struct Field {
      var input: ReportInput
      /// The conditions of the containers around the field, outermost first.
      var around: [ControlOutput.VisibleWhen]
    }

    private var fields: [String: Field] = [:]
    private let values: ReportValues

    public init(content: ControlOutput.PageContent, values: ReportValues) {
      self.values = values
      index(content.body, around: [])
    }

    private mutating func index(_ list: [ControlOutput.Component], around: [ControlOutput.VisibleWhen]) {
      for component in list {
        if let input = component.input { fields[input.name] = Field(input: input, around: around) }
        index(component.children, around: around + (component.visibleWhen.map { [$0] } ?? []))
      }
    }

    /// Whether the condition holds (always, for none): the field it names is shown and has the value it names. The
    /// containers around a component are the caller's to check, as it walks down through them.
    public func holds(_ condition: ControlOutput.VisibleWhen?) -> Bool {
      guard let condition else { return true }
      var visiting: Set<String> = []
      return holds(condition, &visiting)
    }

    /// Whether the field is shown.
    public func isShown(field name: String) -> Bool {
      var visiting: Set<String> = []
      return shown(name, &visiting)
    }

    private func shown(_ name: String, _ visiting: inout Set<String>) -> Bool {
      guard let field = fields[name], visiting.insert(name).inserted else { return false }
      defer { visiting.remove(name) }
      for condition in field.around + (field.input.visibleWhen.map { [$0] } ?? []) where !holds(condition, &visiting) {
        return false
      }
      return true
    }

    private func holds(_ condition: ControlOutput.VisibleWhen, _ visiting: inout Set<String>) -> Bool {
      guard let field = fields[condition.field], shown(condition.field, &visiting) else { return false }
      let value = values[field.input.name]
      switch (field.input.kind, condition.equals) {
      case (.checkboxes, .string(let wanted)):
        if case .selection(let chosen) = value { return chosen.contains(wanted) }
        return false
      case (.toggle, .bool(let wanted)):
        return value == .flag(wanted)
      case (.number, .number(let wanted)):
        if case .text(let text) = value, case .value(let parsed) = parseNumber(text) { return parsed == wanted }
        return false
      case (.slider, .number(let wanted)):
        return value == .amount(wanted)
      case (.checkboxes, _), (.toggle, _), (.number, _), (.slider, _):
        return false
      case (_, .string(let wanted)):
        return value == .text(wanted)
      default:
        return false
      }
    }
  }

  // MARK: - Checking

  /// The first thing wrong with `value` as the value of `input`, if anything. An empty optional field is never wrong; a
  /// text of only blanks counts as empty. `found` is what testing the field's `pattern` came to, where it was tested.
  public static func issue(
    of input: ReportInput, value: ReportFieldValue?, found: ReportPattern.Result? = nil
  ) -> ReportFieldIssue? {
    switch input.kind {
    case .text(_, _, let minLength, let maxLength), .textarea(_, let minLength, let maxLength, _):
      let text = value?.text ?? ""
      if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return input.required ? .required : nil }
      if found == .mismatch { return .pattern }
      if found == .unchecked { return .patternUnchecked }
      let length = text.unicodeScalars.count
      if let minLength, length < minLength { return .minLength(minLength) }
      if let maxLength, length > maxLength { return .maxLength(maxLength) }
      return nil
    case .number(let min, let max, let step):
      switch parseNumber(value?.text ?? "") {
      case .empty: return input.required ? .required : nil
      case .invalid: return .notANumber
      case .value(let number):
        if let min, number < min { return .min(min) }
        if let max, number > max { return .max(max) }
        if let step {
          let steps = (number - (min ?? 0)) / step
          if abs(steps - steps.rounded()) > 1e-9 * Swift.max(1, abs(steps)) { return .step(step) }
        }
        return nil
      }
    case .temporal(_, let min, let max):
      // `YYYY-MM-DD`, `HH:MM` and `YYYY-MM-DDTHH:MM` order as text as they do in time.
      let text = value?.text ?? ""
      if text.isEmpty { return input.required ? .required : nil }
      if let min, text < min { return .notBefore(min) }
      if let max, text > max { return .notAfter(max) }
      return nil
    case .radio, .select:
      return input.required && (value?.text ?? "").isEmpty ? .requiredChoice : nil
    case .checkboxes(_, let minSelected, let maxSelected):
      var chosen = 0
      if case .selection(let selection) = value { chosen = selection.count }
      if chosen == 0 && input.required { return .requiredSelection }
      if let minSelected, chosen > 0, chosen < minSelected { return .minSelected(minSelected) }
      if let maxSelected, chosen > maxSelected { return .maxSelected(maxSelected) }
      return nil
    case .toggle, .slider:
      return nil
    }
  }

  /// What is wrong with each shown field, in the order the fields are drawn. `findings` hold what testing the fields'
  /// `pattern` came to, each good for the value it was found for.
  public static func issues(
    of content: ControlOutput.PageContent, values: ReportValues, visibility: Visibility,
    findings: [String: ReportPatternFinding] = [:]
  ) -> [(name: String, issue: ReportFieldIssue)] {
    var found: [(name: String, issue: ReportFieldIssue)] = []
    for input in inputs(of: content) where visibility.isShown(field: input.name) {
      let value = values[input.name]
      let finding = findings[input.name].flatMap { $0.value == value?.text ? $0.result : nil }
      if let issue = issue(of: input, value: value, found: finding) { found.append((input.name, issue)) }
    }
    return found
  }

  /// The shown single-line text fields that have a `pattern` and hold a value: what the format check tests.
  public static func patternTargets(
    of content: ControlOutput.PageContent, values: ReportValues, visibility: Visibility
  ) -> [String: (pattern: String, text: String)] {
    var targets: [String: (pattern: String, text: String)] = [:]
    for input in inputs(of: content) where visibility.isShown(field: input.name) {
      guard case .text(_, let pattern?, _, _) = input.kind, let text = values[input.name]?.text,
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      else { continue }
      targets[input.name] = (pattern, text)
    }
    return targets
  }

  // MARK: - Submitting

  /// What a field is submitted with, or nil for an empty optional field (a text of only blanks is empty), which is left
  /// out of the submission. A multiple choice is in the order of its options, whatever order it was ticked in.
  public static func submittedValue(of input: ReportInput, value: ReportFieldValue?) -> ControlOutput.SubmittedValue? {
    switch input.kind {
    case .number:
      if case .value(let number) = parseNumber(value?.text ?? "") { return .number(number) }
      return nil
    case .slider(let min, _, _):
      if case .amount(let amount) = value { return .number(amount) }
      return .number(min)
    case .toggle:
      return .bool(value == .flag(true))
    case .checkboxes:
      guard case .selection(let chosen) = value else { return nil }
      let ordered = input.options.map(\.value).filter { chosen.contains($0) }
      return ordered.isEmpty ? nil : .array(ordered)
    default:
      guard let text = value?.text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
      return .string(text)
    }
  }

  /// The submission: each shown field's value and, for a pressed submitter that has a name, `name: value`. A hidden
  /// field is not in it.
  public static func submission(
    of content: ControlOutput.PageContent, values: ReportValues, visibility: Visibility,
    submitter: ReportSubmitter? = nil
  ) -> [String: ControlOutput.SubmittedValue] {
    var submission: [String: ControlOutput.SubmittedValue] = [:]
    for input in inputs(of: content) where visibility.isShown(field: input.name) {
      if let value = submittedValue(of: input, value: values[input.name]) { submission[input.name] = value }
    }
    if let submitter { submission[submitter.name] = .string(submitter.value) }
    return submission
  }

  /// What pressing a submitter comes to once the format checks (`findings`) are in: the submission, or the first wrong
  /// field.
  public static func press(
    on content: ControlOutput.PageContent, values: ReportValues, findings: [String: ReportPatternFinding] = [:],
    submitter: ReportSubmitter?
  ) -> ReportPress {
    let visibility = Visibility(content: content, values: values)
    if let first = issues(of: content, values: values, visibility: visibility, findings: findings).first {
      return .invalid(first: first.name)
    }
    return .submit(submission(of: content, values: values, visibility: visibility, submitter: submitter))
  }

  /// The `submit_page` request for a submission.
  public static func request(
    page: String, contentRevision: Int? = nil, data: [String: ControlOutput.SubmittedValue]
  ) -> ControlInput.RequestBody {
    var object: [String: JSONValue] = [:]
    for (key, value) in data {
      switch value {
      case .string(let text): object[key] = .string(text)
      case .bool(let flag): object[key] = .bool(flag)
      case .number(let number): object[key] = .number(number)
      case .array(let list): object[key] = .array(list.map(JSONValue.string))
      }
    }
    return .submitPage(.init(page: page, contentRevision: contentRevision, data: .object(object)))
  }

  // MARK: - Submitters

  /// The key of a `submit` button: its place among the page's `submit` buttons, shown or not, counted from 0. A button
  /// with no name has nothing but its place to be told from another by, which also holds when the page is listed anew.
  public static func submitKey(place: Int) -> String { "submit:\(place)" }

  /// The key of one button of a `choices` component.
  public static func choiceKey(name: String, value: String) -> String { "choice:\(name)\u{1F}\(value)" }

  /// The `submit` buttons of the page, in the order they are drawn.
  public static func submitButtons(of content: ControlOutput.PageContent) -> [ControlOutput.Component.Submit] {
    reportComponents(in: content.body).compactMap { if case .submit(let button) = $0 { button } else { nil } }
  }

  /// The submitter a `submit` button presses: with `name` and `value` both, else none.
  public static func submitter(of button: ControlOutput.Component.Submit) -> ReportSubmitter? {
    guard let name = button.name, let value = button.value else { return nil }
    return ReportSubmitter(name: name, value: value)
  }

  /// Whether the page has a form at all: a page with no submitter takes no submission.
  public static func hasSubmitter(_ content: ControlOutput.PageContent) -> Bool {
    reportComponents(in: content.body).contains {
      switch $0 {
      case .submit, .choices: true
      default: false
      }
    }
  }
}

/// A page takes one submission, and only while it is its session's newest ("A page takes one submission" in
/// `docs/product/report-panel.md`).
public enum ReportSubmitRule {
  /// Whether the page's form is locked: a history page, a submitted page, or one whose submission is under way (or
  /// whose format checks are).
  public static func isLocked(isNewest: Bool, submitted: Bool, pending: Bool) -> Bool {
    !isNewest || submitted || pending
  }
}
