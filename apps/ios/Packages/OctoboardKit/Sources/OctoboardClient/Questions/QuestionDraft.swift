import Foundation
import OctoboardProtocol

extension SessionComposer {
  /// Restore a question's editor when it returns to the screen.
  public func restoreQuestionAttachments(_ items: [ComposerAttachment]) {
    attachments = items
  }
}

public struct QuestionDraft: Equatable, Sendable {
  public let set: ControlOutput.QuestionSet
  public var attachments: [String: [ComposerAttachment]] = [:]
  private let allPages: [QuestionPage]
  private var fields: [String: ControlOutput.Component] = [:]
  private var owners: [String: String] = [:]
  private var values: [String: JSONValue] = [:]
  private var position = 0
  private var edited = false
  var checks: [String: PatternCheck] = [:]

  public init(_ set: ControlOutput.QuestionSet, previous: Self? = nil) {
    self.set = set
    allPages = QuestionPage.all(in: set)
    for field in allPages.flatMap(\.fields) {
      guard let name = field.questionName else { continue }
      fields[name] = field
      values[name] = field.initialValue
      if field.isDecision {
        owners[name + "_note"] = name
        owners[name + "_answer"] = name
      }
    }
    guard let previous, previous.set.sessionId == set.sessionId else { return }
    let anchor = previous.currentPage?.id
    position = allPages.firstIndex { $0.id == anchor } ?? min(previous.position, max(0, allPages.count - 1))
    guard previous.edited || !previous.attachments.isEmpty else { return }
    edited = true
    var kept = Set<String>()
    for (name, field) in fields where owners[name] == nil {
      guard previous.fields[name]?.tag == field.tag, let old = previous.values[name],
        let value = field.carry(old)
      else { continue }
      values[name] = value
      kept.insert(name)
    }
    for (name, owner) in owners where kept.contains(owner) && previous.owners[name] == owner {
      guard case .textarea = fields[name], case .textarea = previous.fields[name] else { continue }
      values[name] = previous.values[name]
      kept.insert(name)
    }
    attachments = previous.attachments.filter { kept.contains($0.key) }
  }

  /// A choice has one editor, submitted under whichever name is shown.
  public func editorName(_ name: String) -> String { owners[name].map { $0 + "_note" } ?? name }

  public subscript(text name: String) -> String {
    get {
      if case .string(let text) = values[editorName(name)] { return text }
      return ""
    }
    set {
      edited = true
      checks[name] = nil
      values[editorName(name)] = .string(newValue)
    }
  }

  public subscript(toggle name: String) -> Bool {
    get { values[name] == .bool(true) }
    set {
      edited = true
      values[name] = .bool(newValue)
    }
  }

  public func selections(_ name: String) -> [String] {
    if case .array(let items) = values[name] {
      return items.compactMap {
        if case .string(let value) = $0 { return value }; return nil
      }
    }
    let value = self[text: name]
    return value.isEmpty ? [] : [value]
  }

  public mutating func choose(_ value: String, for name: String) {
    guard let field = fields[name] else { return }
    if case .select(let select) = field {
      if value.isEmpty || select.options.contains(where: { $0.value == value }) { self[text: name] = value }
      return
    }
    guard let option = field.options.first(where: { $0.value == value }) else { return }
    if case .radio = field {
      self[text: name] = value
      return
    }
    let selected = selections(name)
    let choices = field.options.filter { item in
      if item.value == value { return !selected.contains(value) }
      return option.other != true && item.other != true && selected.contains(item.value)
    }
    edited = true
    values[name] = .array(choices.map { .string($0.value) })
  }

  func sentValue(_ name: String) -> JSONValue? {
    switch fields[name] {
    case .number, .slider: return Self.number(self[text: name]).map(JSONValue.number)
    case .textarea:
      return .string(ComposerDraft.expanded(self[text: name], attachments: attachments[editorName(name)] ?? []))
    default: return values[name]
    }
  }

  /// Conditions only refer to earlier fields. Hidden values stay in the draft but never enter this lookup.
  private var visible: [(index: Int, page: QuestionPage)] {
    var shown = Set<String>()
    func matches(_ condition: ControlOutput.VisibleWhen?) -> Bool {
      guard let condition else { return true }
      guard shown.contains(condition.field) else { return false }
      let value = sentValue(condition.field)
      switch condition.equals {
      case .number(let n): return value == .number(n)
      case .bool(let b): return value == .bool(b)
      case .string(let s):
        if case .array(let items) = value { return items.contains(.string(s)) }
        return value == .string(s)
      }
    }
    var result: [(Int, QuestionPage)] = []
    for (index, original) in allPages.enumerated() where matches(original.condition) {
      var page = original
      page.fields = original.fields.filter { field in
        guard let name = field.questionName, matches(field.condition) else { return false }
        if let owner = owners[name] {
          guard shown.contains(owner), let choice = fields[owner] else { return false }
          let other = name == owner + "_answer"
          let selected = selections(owner)
          guard choice.options.contains(where: { ($0.other == true) == other && selected.contains($0.value) })
          else { return false }
        }
        shown.insert(name)
        return true
      }
      result.append((index, page))
    }
    return result
  }

  public var pages: [QuestionPage] { visible.map(\.page) }

  private func nearest(_ indexes: [Int]) -> Int {
    indexes.indices.min { abs(indexes[$0] - position) < abs(indexes[$1] - position) } ?? 0
  }

  public var pageIndex: Int {
    get { nearest(visible.map(\.index)) }
    set {
      let indexes = visible.map(\.index)
      if !indexes.isEmpty { position = indexes[min(max(newValue, 0), indexes.count - 1)] }
    }
  }

  public var currentPage: QuestionPage? {
    let shown = visible
    return shown.isEmpty ? nil : shown[nearest(shown.map(\.index))].page
  }
}

extension ControlOutput.Component {
  fileprivate var initialValue: JSONValue {
    switch self {
    case .text(let f): .string(f.default ?? "")
    case .textarea(let f): .string(ComposerDraft.plain(f.default ?? ""))
    case .number(let f): .string(f.default.map { String($0) } ?? "")
    case .date(let f): .string(f.default ?? "")
    case .time(let f): .string(f.default ?? "")
    case .datetime(let f): .string(f.default ?? "")
    case .select(let f): .string(f.default ?? "")
    case .slider(let f): .string(String(f.default ?? f.min))
    case .toggle(let f): .bool(f.default ?? false)
    case .radio(let f): .string(f.default ?? recommendations.first ?? "")
    case .checkboxes(let f):
      .array((f.default ?? Array(recommendations.prefix(max(0, f.maxSelected ?? Int.max)))).map(JSONValue.string))
    default: .null
    }
  }

  private var recommendations: [String] { options.filter { $0.recommended == true && $0.other != true }.map(\.value) }

  fileprivate func carry(_ old: JSONValue) -> JSONValue? {
    switch (self, old) {
    case (.checkboxes(let field), .array(let items)):
      return .array(field.options.map { JSONValue.string($0.value) }.filter(items.contains))
    case (.radio(let field), .string(let value)):
      return value.isEmpty || field.options.contains { $0.value == value } ? old : nil
    case (.select(let field), .string(let value)):
      return value.isEmpty || field.options.contains { $0.value == value } ? old : nil
    case (.slider(let field), .string(let value)):
      guard let n = QuestionDraft.number(value), n >= field.min, n <= field.max else { return nil }
      return old
    default: return old
    }
  }
}
