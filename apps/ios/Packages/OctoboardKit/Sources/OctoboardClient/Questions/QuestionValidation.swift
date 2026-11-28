import Foundation
import OctoboardProtocol

public enum QuestionIssue: Equatable, Sendable {
  case required, requiredChoice, requiredSelection, pattern, patternUnchecked, number, attaching
  case minLength(Int), maxLength(Int), minSelected(Int), maxSelected(Int)
  case min(Double), max(Double), step(Double)
  case notBefore(String), notAfter(String)
}

extension QuestionDraft {
  public var issues: [String: QuestionIssue] {
    var found: [String: QuestionIssue] = [:]
    for field in pages.flatMap(\.fields) {
      if let name = field.questionName { found[name] = issue(field, name: name) }
    }
    return found
  }

  public var firstInvalidPage: Int? {
    let found = issues
    return pages.firstIndex { $0.names.contains { found[$0] != nil } }
  }

  public func submission() -> ControlInput.RequestBody.SubmitQuestionSet? {
    let shown = pages
    guard !shown.isEmpty, issues.isEmpty else { return nil }
    var data: [String: JSONValue] = [:]
    var segments: [String: [ControlInput.MessageSegment]] = [:]
    for field in shown.flatMap(\.fields) {
      guard let name = field.questionName, let value = sentValue(name) else { continue }
      if case .string(let text) = value, text.isBlankAnswer { continue }
      if case .array(let items) = value, items.isEmpty { continue }
      if case .text(let input) = field, input.pattern != nil, checks[name] == nil { return nil }
      if case .textarea = field {
        let parts = ComposerDraft.segments(of: self[text: name], attachments: attachments[editorName(name)] ?? [])
        if !parts.isEmpty { segments[name] = parts }
      }
      data[name] = value
    }
    return .init(questionSet: set.id, data: .object(data), segments: segments.isEmpty ? nil : segments)
  }

  static func number(_ text: String) -> Double? {
    let decimal = text.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: ",", with: ".")
    guard decimal.utf8.allSatisfy({ "0123456789+-.Ee".utf8.contains($0) }),
      let value = Double(decimal), value.isFinite
    else { return nil }
    return value
  }

  private func issue(_ field: ControlOutput.Component, name: String) -> QuestionIssue? {
    let raw = self[text: name]
    func length(_ count: Int, minimum: Int?, maximum: Int?) -> QuestionIssue? {
      if let minimum, count < minimum { return .minLength(minimum) }
      if let maximum, count > maximum { return .maxLength(maximum) }
      return nil
    }
    func numeric(_ minimum: Double?, _ maximum: Double?, _ step: Double?) -> QuestionIssue? {
      guard let value = Self.number(raw) else { return .number }
      if let minimum, value < minimum { return .min(minimum) }
      if let maximum, value > maximum { return .max(maximum) }
      if let step {
        let steps = (value - (minimum ?? 0)) / step
        if !steps.isFinite || abs(steps - steps.rounded()) > 1e-9 * max(1, abs(steps)) { return .step(step) }
      }
      return nil
    }
    func calendar(_ required: Bool?, _ minimum: String?, _ maximum: String?, format: String) -> QuestionIssue? {
      if raw.isEmpty { return required == true ? .required : nil }
      let parser = DateFormatter()
      parser.locale = Locale(identifier: "en_US_POSIX")
      parser.timeZone = TimeZone(secondsFromGMT: 0)
      parser.dateFormat = format
      guard let date = parser.date(from: raw), parser.string(from: date) == raw else { return .pattern }
      if let minimum, raw < minimum { return .notBefore(minimum) }
      if let maximum, raw > maximum { return .notAfter(maximum) }
      return nil
    }
    switch field {
    case .text(let f):
      if raw.isBlankAnswer { return f.required == true ? .required : nil }
      if let issue = checks[name]?.issue { return issue }
      return length(raw.unicodeScalars.count, minimum: f.minLength, maximum: f.maxLength)
    case .textarea(let f):
      let files = attachments[editorName(name)] ?? []
      var count = 0
      for piece in ComposerDraft.pieces(of: raw) {
        switch piece {
        case .text(let text): count += text.unicodeScalars.count
        case .token(.attachment(let id)):
          if !files.contains(where: { $0.id == id && $0.path != nil }) { return .attaching }
        case .token(.mention): break
        }
      }
      if ComposerDraft.expanded(raw, attachments: files).isBlankAnswer { return f.required == true ? .required : nil }
      return length(count, minimum: f.minLength, maximum: f.maxLength)
    case .number(let f):
      if raw.isBlankAnswer { return f.required == true ? .required : nil }
      return numeric(f.min, f.max, f.step)
    case .slider(let f): return numeric(f.min, f.max, f.step)
    case .date(let f): return calendar(f.required, f.min, f.max, format: "yyyy-MM-dd")
    case .time(let f): return calendar(f.required, f.min, f.max, format: "HH:mm")
    case .datetime(let f): return calendar(f.required, f.min, f.max, format: "yyyy-MM-dd'T'HH:mm")
    case .radio(let f):
      if raw.isEmpty && f.required != true { return nil }
      return f.options.contains { $0.value == raw } ? nil : .requiredChoice
    case .select(let f):
      if raw.isEmpty && f.required != true { return nil }
      return f.options.contains { $0.value == raw } ? nil : .requiredChoice
    case .checkboxes(let f):
      let count = selections(name).count
      if count == 0 { return f.required == true ? .requiredSelection : nil }
      if let min = f.minSelected, count < min { return .minSelected(min) }
      if let max = f.maxSelected, count > max { return .maxSelected(max) }
      return nil
    default: return nil
    }
  }
}

extension String {
  var isBlankAnswer: Bool { trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
}
