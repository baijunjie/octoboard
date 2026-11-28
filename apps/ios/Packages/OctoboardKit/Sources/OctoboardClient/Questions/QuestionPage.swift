import OctoboardProtocol

public struct QuestionPage: Identifiable, Equatable, Sendable {
  public let id: String
  public let title: String?
  public let description: String?
  public let images: [ControlOutput.QuestionImage]
  public internal(set) var fields: [ControlOutput.Component]
  public var names: [String] { fields.compactMap(\.questionName) }
  let condition: ControlOutput.VisibleWhen?

  static func all(in set: ControlOutput.QuestionSet) -> [Self] {
    let body = set.content.body
    var written: [String: ControlOutput.Component] = [:]
    for case .textarea(let field) in body { written[field.name] = .textarea(field) }
    return body.compactMap { component in
      let fields: [ControlOutput.Component]
      var title: String?
      var description: String?
      if case .section(let section) = component {
        guard let heading = section.heading else { return nil }
        title = heading
        if case .markdown(let markdown) = section.children.first { description = markdown.text }
        fields = section.children.filter { $0.questionName != nil }
      } else if component.isDecision, let name = component.questionName {
        fields = [component, written[name + "_note"], written[name + "_answer"]].compactMap { $0 }
      } else {
        return nil
      }
      guard let id = fields.first?.questionName else { return nil }
      return Self(
        id: id, title: title, description: description, images: set.images?[id] ?? [],
        fields: fields, condition: component.condition)
    }
  }
}

extension ControlOutput.Component {
  public var questionName: String? {
    switch self {
    case .text(let field): field.name
    case .textarea(let field): field.name
    case .number(let field): field.name
    case .date(let field): field.name
    case .time(let field): field.name
    case .datetime(let field): field.name
    case .radio(let field): field.name
    case .select(let field): field.name
    case .checkboxes(let field): field.name
    case .toggle(let field): field.name
    case .slider(let field): field.name
    default: nil
    }
  }

  var condition: ControlOutput.VisibleWhen? {
    switch self {
    case .section(let field): field.visibleWhen
    case .text(let field): field.visibleWhen
    case .textarea(let field): field.visibleWhen
    case .number(let field): field.visibleWhen
    case .date(let field): field.visibleWhen
    case .time(let field): field.visibleWhen
    case .datetime(let field): field.visibleWhen
    case .radio(let field): field.visibleWhen
    case .select(let field): field.visibleWhen
    case .checkboxes(let field): field.visibleWhen
    case .toggle(let field): field.visibleWhen
    case .slider(let field): field.visibleWhen
    default: nil
    }
  }

  var options: [ControlOutput.FieldOption] {
    switch self {
    case .radio(let field): field.options
    case .checkboxes(let field): field.options
    default: []
    }
  }

  var isDecision: Bool { options.contains { $0.other == true } }
}
