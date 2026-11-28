import Foundation
import OctoboardProtocol

/// The report page's components as the panel reads them. The wire decoder (`ControlOutput.Component`) already types
/// every kind and keeps one it does not know as `.unrecognized(type)`, so a page never loses a component; this file
/// adds what the panel needs on top of it: where a component's children are, its condition, and an input field as one
/// value.
extension ControlOutput.Component {
  /// The condition the component is shown under, if it has one. A component this build does not know carries none.
  public var visibleWhen: ControlOutput.VisibleWhen? {
    switch self {
    case .section(let value): value.visibleWhen
    case .markdown(let value): value.visibleWhen
    case .text(let value): value.visibleWhen
    case .textarea(let value): value.visibleWhen
    case .number(let value): value.visibleWhen
    case .date(let value): value.visibleWhen
    case .time(let value): value.visibleWhen
    case .datetime(let value): value.visibleWhen
    case .radio(let value): value.visibleWhen
    case .select(let value): value.visibleWhen
    case .checkboxes(let value): value.visibleWhen
    case .toggle(let value): value.visibleWhen
    case .slider(let value): value.visibleWhen
    case .submit(let value): value.visibleWhen
    case .choices(let value): value.visibleWhen
    case .columns(let value): value.visibleWhen
    case .tabs(let value): value.visibleWhen
    case .divider(let value): value.visibleWhen
    case .callout(let value): value.visibleWhen
    case .keyValues(let value): value.visibleWhen
    case .stat(let value): value.visibleWhen
    case .code(let value): value.visibleWhen
    case .diff(let value): value.visibleWhen
    case .copyable(let value): value.visibleWhen
    case .table(let value): value.visibleWhen
    case .chart(let value): value.visibleWhen
    case .unrecognized: nil
    }
  }

  /// The components a container holds (a section's, a column layout's, every tab's, in order), none for any other kind.
  public var children: [ControlOutput.Component] {
    switch self {
    case .section(let value): value.children
    case .columns(let value): value.children
    case .tabs(let value): value.tabs.flatMap(\.children)
    default: []
    }
  }

  /// The component as an input field, `nil` for every other kind.
  public var input: ReportInput? { ReportInput(self) }
}

/// The components of `list` and of the containers inside them, parents before the children they hold.
public func reportComponents(in list: [ControlOutput.Component]) -> [ControlOutput.Component] {
  list.flatMap { [$0] + reportComponents(in: $0.children) }
}

/// One option of a choice: the value is what is submitted, the label what is shown (the value where there is none).
public struct ReportOption: Equatable, Hashable, Sendable {
  public var value: String
  public var label: String

  public init(_ option: ControlOutput.FieldOption) {
    value = option.value
    label = option.label ?? option.value
  }

  public init(_ option: ControlOutput.ChoiceOption) {
    value = option.value
    label = option.label ?? option.value
  }
}

/// What a field holds while the user edits it. A number is held as the text typed, so a half-typed value is not lost;
/// `ReportForm.submittedValue` makes the number of it.
public enum ReportFieldValue: Equatable, Sendable {
  /// The text of a text-like field, a number's typed text, a date or time's `YYYY-MM-DD`-style text, a chosen value.
  case text(String)
  case flag(Bool)
  case amount(Double)
  case selection([String])

  public var text: String? { if case .text(let text) = self { text } else { nil } }
}

/// An input field of a page, whatever its kind: the properties every kind has, and the rest by kind.
public struct ReportInput: Equatable, Sendable {
  public enum Temporal: Equatable, Sendable {
    /// `YYYY-MM-DD`.
    case date
    /// `HH:MM`.
    case time
    /// `YYYY-MM-DDTHH:MM`, local.
    case datetime
  }

  public enum Kind: Equatable, Sendable {
    case text(placeholder: String?, pattern: String?, minLength: Int?, maxLength: Int?)
    case textarea(placeholder: String?, minLength: Int?, maxLength: Int?, rows: Int)
    case number(min: Double?, max: Double?, step: Double?)
    case temporal(Temporal, min: String?, max: String?)
    case radio(options: [ReportOption])
    case select(options: [ReportOption], placeholder: String?)
    case checkboxes(options: [ReportOption], minSelected: Int?, maxSelected: Int?)
    case toggle
    case slider(min: Double, max: Double, step: Double?)
  }

  public var name: String
  public var label: String
  public var description: String?
  /// Whether a value is required; never for a toggle or a slider.
  public var required: Bool
  public var visibleWhen: ControlOutput.VisibleWhen?
  public var kind: Kind
  /// What the field holds before the user has touched it: the component's own default, or empty.
  public var defaultValue: ReportFieldValue

  public init?(_ component: ControlOutput.Component) {
    switch component {
    case .text(let c):
      self.init(
        c.name, c.label, c.description, c.required, c.visibleWhen,
        .text(placeholder: c.placeholder, pattern: c.pattern, minLength: c.minLength, maxLength: c.maxLength),
        .text(c.default ?? ""))
    case .textarea(let c):
      self.init(
        c.name, c.label, c.description, c.required, c.visibleWhen,
        .textarea(placeholder: c.placeholder, minLength: c.minLength, maxLength: c.maxLength, rows: c.rows ?? 4),
        .text(c.default ?? ""))
    case .number(let c):
      self.init(
        c.name, c.label, c.description, c.required, c.visibleWhen,
        .number(min: c.min, max: c.max, step: c.step), .text(c.default.map(ReportForm.plain) ?? ""))
    case .date(let c):
      self.init(
        c.name, c.label, c.description, c.required, c.visibleWhen, .temporal(.date, min: c.min, max: c.max),
        .text(c.default ?? ""))
    case .time(let c):
      self.init(
        c.name, c.label, c.description, c.required, c.visibleWhen, .temporal(.time, min: c.min, max: c.max),
        .text(c.default ?? ""))
    case .datetime(let c):
      self.init(
        c.name, c.label, c.description, c.required, c.visibleWhen, .temporal(.datetime, min: c.min, max: c.max),
        .text(c.default ?? ""))
    case .radio(let c):
      self.init(
        c.name, c.label, c.description, c.required, c.visibleWhen, .radio(options: c.options.map(ReportOption.init)),
        .text(c.default ?? ""))
    case .select(let c):
      self.init(
        c.name, c.label, c.description, c.required, c.visibleWhen,
        .select(options: c.options.map(ReportOption.init), placeholder: c.placeholder), .text(c.default ?? ""))
    case .checkboxes(let c):
      self.init(
        c.name, c.label, c.description, c.required, c.visibleWhen,
        .checkboxes(options: c.options.map(ReportOption.init), minSelected: c.minSelected, maxSelected: c.maxSelected),
        .selection(c.default ?? []))
    case .toggle(let c):
      self.init(c.name, c.label, c.description, false, c.visibleWhen, .toggle, .flag(c.default ?? false))
    case .slider(let c):
      self.init(
        c.name, c.label, c.description, false, c.visibleWhen, .slider(min: c.min, max: c.max, step: c.step),
        .amount(c.default ?? c.min))
    default:
      return nil
    }
  }

  private init(
    _ name: String, _ label: String, _ description: String?, _ required: Bool?,
    _ visibleWhen: ControlOutput.VisibleWhen?,
    _ kind: Kind, _ defaultValue: ReportFieldValue
  ) {
    self.name = name
    self.label = label
    self.description = description
    self.required = required ?? false
    self.visibleWhen = visibleWhen
    self.kind = kind
    self.defaultValue = defaultValue
  }

  /// The options of a choice, empty for any other kind.
  public var options: [ReportOption] {
    switch kind {
    case .radio(let options), .select(let options, _), .checkboxes(let options, _, _): options
    default: []
    }
  }
}
