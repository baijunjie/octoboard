import Foundation
import Observation
import OctoboardProtocol

/// The answer form of a session's pending interaction (`docs/product/pending-interactions.md`), as its card in the
/// conversation holds it: the options ticked and the text written for each question, and the text that may go with a
/// permission choice. A form belongs to one sighting of the prompt (its `id`); a new sighting starts a new form.
public struct InteractionForm: Equatable, Sendable {
  /// What the card offers for the prompt.
  public enum Kind: Equatable, Sendable {
    case permission(ControlOutput.InteractionPrompt.Permission)
    case question(ControlOutput.InteractionPrompt.Question)
    /// A prompt the app has no form for (a kind it does not know, or one with nothing to choose): answered in the
    /// terminal.
    case terminalOnly
  }

  public let interaction: ControlOutput.PendingInteraction
  /// The options ticked, by index, one set per question.
  public var selections: [Set<Int>]
  /// The person's own answer, one per question.
  public var texts: [String]
  /// The text that goes with a permission choice that takes it.
  public var note = ""

  public init(_ interaction: ControlOutput.PendingInteraction) {
    self.interaction = interaction
    let count: Int
    if case .question(let question) = interaction.body { count = question.questions.count } else { count = 0 }
    selections = Array(repeating: [], count: count)
    texts = Array(repeating: "", count: count)
  }

  public var id: String { interaction.id }

  public var kind: Kind {
    switch interaction.body {
    case .permission(let permission) where !permission.choices.isEmpty: .permission(permission)
    case .question(let question) where !question.questions.isEmpty: .question(question)
    default: .terminalOnly
    }
  }

  /// Whether any permission choice takes text.
  public var takesNote: Bool {
    guard case .permission(let permission) = kind else { return false }
    return permission.choices.contains { $0.text == .optional }
  }

  /// How a question takes a written answer; nil where it takes none (or in a way this build does not know).
  public static func freeText(of question: ControlOutput.Question) -> ControlOutput.FreeText? {
    switch question.freeText {
    case .instead: .instead
    case .with: .with
    default: nil
    }
  }

  /// Ticks or clears option `option` of question `index`: one of a question that takes a single option replaces the
  /// one ticked before.
  public mutating func toggle(_ option: Int, of index: Int) {
    guard case .question(let prompt) = kind, prompt.questions.indices.contains(index),
      prompt.questions[index].options.indices.contains(option)
    else { return }
    if selections[index].contains(option) {
      selections[index].remove(option)
    } else if prompt.questions[index].multiSelect {
      selections[index].insert(option)
    } else {
      selections[index] = [option]
    }
  }

  /// The answer to each question, in order; nil until every question has one. A written answer that is taken
  /// `instead` of the options replaces the options ticked; one taken `with` them goes beside them.
  public var answers: [ControlInput.QuestionAnswer]? {
    guard case .question(let prompt) = kind else { return nil }
    var answers: [ControlInput.QuestionAnswer] = []
    for (index, question) in prompt.questions.enumerated() {
      let selected = selections[index].sorted()
      let text = texts[index].trimmingCharacters(in: .whitespacesAndNewlines)
      switch Self.freeText(of: question) {
      case .instead where !text.isEmpty:
        answers.append(.init(text: text))
      case .with where !text.isEmpty:
        answers.append(.init(selected: selected.isEmpty ? nil : selected, text: text))
      default:
        guard !selected.isEmpty else { return nil }
        answers.append(.init(selected: selected))
      }
    }
    return answers
  }

  /// The request that answers with permission choice `choice`, with the note where the choice takes text.
  public func choose(_ choice: ControlOutput.PermissionChoice, session: String) -> ControlInput.RequestBody {
    let note = note.trimmingCharacters(in: .whitespacesAndNewlines)
    return .answerInteraction(
      .init(
        session: session, interaction: id, choice: choice.id,
        text: choice.text == .optional && !note.isEmpty ? note : nil))
  }

  /// The request that submits the questions' answers; nil until every question has one.
  public func submit(session: String) -> ControlInput.RequestBody? {
    answers.map { .answerInteraction(.init(session: session, interaction: id, answers: $0)) }
  }

  /// The request that declines dismissible questions.
  public func dismiss(session: String) -> ControlInput.RequestBody {
    .answerInteraction(.init(session: session, interaction: id, dismiss: true))
  }
}

/// A session's pending interaction as its card shows it: the form of the prompt up, the answer being pressed, and why
/// the last answer failed. The card goes when the daemon withdraws the prompt, and at once when the daemon says the
/// prompt is no longer waiting.
@MainActor
@Observable
public final class InteractionCardState {
  public let session: String
  public var form: InteractionForm?
  public private(set) var answering = false
  /// The action the answer under way was given by (a permission choice's id, or the question card's submit or
  /// dismiss), whose button shows the progress.
  public private(set) var pressed: String?
  /// Why the last answer to the prompt up did not go through (refused, or the connection dropped); the prompt is then
  /// left to the terminal.
  public private(set) var failure: RequestError?
  /// The sighting the daemon said is no longer waiting, whose card is not shown again.
  private var dropped: String?

  public init(session: String) {
    self.session = session
  }

  /// The form shown: the prompt up, unless it was answered elsewhere.
  public var shown: InteractionForm? {
    guard let form, form.id != dropped else { return nil }
    return form
  }

  /// Follows the session's interaction: a new sighting gets a new form, and no interaction takes the card away.
  public func update(_ interaction: ControlOutput.PendingInteraction?) {
    guard let interaction else {
      form = nil
      failure = nil
      answering = false
      pressed = nil
      return
    }
    guard interaction.id != form?.id else { return }
    form = InteractionForm(interaction)
    failure = nil
  }

  /// Whether the prompt the session waits on, as the session's record holds it, is answered in the terminal: none
  /// recorded, or one the app has no form for. Worked out from the record alone, so it holds in the render that brings
  /// the record, before a card's state has caught up with it.
  public static func leavesAnswerToTerminal(_ interaction: ControlOutput.PendingInteraction?) -> Bool {
    guard let interaction else { return true }
    return InteractionForm(interaction).kind == .terminalOnly
  }

  /// `leavesAnswerToTerminal(_:)` for the record's `interaction`, and also while the card of that same sighting shows
  /// an answer that did not go through, which is then left to the terminal.
  public func leavesAnswerToTerminal(_ interaction: ControlOutput.PendingInteraction?) -> Bool {
    if Self.leavesAnswerToTerminal(interaction) { return true }
    return shown?.id == interaction?.id && failure != nil
  }

  /// The daemon's code of the failure the card shows, which the composer then does not show again as a notice.
  public var failureCode: String? {
    guard shown != nil, case .daemon(let error) = failure else { return nil }
    return error.code
  }

  /// Sends `body`, an answer to the prompt up given by `action`, through `request`. The daemon acknowledges once the
  /// prompt is seen gone, and its withdrawal takes the card away; a prompt no longer waiting drops the card; any other
  /// refusal, and a dropped connection, stays on the card.
  public func answer(
    _ body: ControlInput.RequestBody, action: String? = nil,
    request: (ControlInput.RequestBody) async throws(RequestError) -> ControlOutput.Event
  ) async {
    guard !answering, let id = form?.id else { return }
    answering = true
    pressed = action
    failure = nil
    defer {
      answering = false
      pressed = nil
    }
    do {
      _ = try await request(body)
    } catch .daemon(let error) where error.code == "interaction_not_waiting" {
      dropped = id
    } catch {
      if form?.id == id { failure = error }
    }
  }

  /// The row a card is shown under: the tool call the prompt belongs to where the list holds it; nil puts the card at
  /// the end of the list.
  public static func anchor(of interaction: ControlOutput.PendingInteraction?, in rows: [ConversationRow]) -> String? {
    guard let call = interaction?.callId, !call.isEmpty else { return nil }
    let id = ConversationRow.id(ofCall: call)
    return rows.contains { $0.id == id } ? id : nil
  }
}
