import Foundation
import OctoboardProtocol

/// How a question an agent's login asks is worded and answered (`AccountLoginDialog.tsx`, `loginQuestionKeys`,
/// `secretLoginQuestionKeys`, `choiceLoginQuestionKeys`): in the provider's own words,
/// `provider.<id>.loginQuestion.<question>`, with `.yes` and `.no` for a yes/no question, `.field` and `.submit` for one
/// that takes masked text, or `.submit` and one `.option.<option>` label each (with an optional
/// `.option.<option>.description`) for one that offers options. A question the shared table has no words for, or of an
/// answer kind this build does not know, is not offered for an answer.
public enum LoginQuestions {
  public enum Wording: Equatable, Sendable {
    /// A yes/no question: the keys of the question and of its two answers.
    case yesNo(question: String, yes: String, no: String)
    /// A question that takes masked text: the keys of the question, the field's label and the submit button.
    case secret(question: String, field: String, submit: String)
    /// A question that offers options, in the order the daemon gave them: the keys of the question and of the submit
    /// button, and each option's value with its label's key and its description's key where the provider words one.
    case options(question: String, submit: String, options: [Option])
    /// No words here: the login waits for an answer that cannot be given on this device.
    case unworded
  }

  /// One option of a question that offers options.
  public struct Option: Equatable, Sendable {
    public let value: String
    public let label: String
    public let description: String?

    public init(value: String, label: String, description: String?) {
      self.value = value
      self.label = label
      self.description = description
    }
  }

  /// The wording of `question` for provider `agent`, `has` saying whether the shared table holds a key.
  public static func wording(
    agent: String, question: ControlOutput.LoginQuestion, has: (String) -> Bool
  ) -> Wording {
    let key = "provider.\(agent).loginQuestion.\(question.id)"
    switch question.answerKind {
    case nil:
      let (yes, no) = ("\(key).yes", "\(key).no")
      return has(key) && has(yes) && has(no) ? .yesNo(question: key, yes: yes, no: no) : .unworded
    case .secretText?:
      let (field, submit) = ("\(key).field", "\(key).submit")
      return has(key) && has(field) && has(submit) ? .secret(question: key, field: field, submit: submit) : .unworded
    case .choice?:
      // Every option needs a label; a description is optional. A question offering none cannot be answered.
      let submit = "\(key).submit"
      let offered = (question.options ?? []).map { value in
        (value: value, label: "\(key).option.\(value)", description: "\(key).option.\(value).description")
      }
      guard has(key), has(submit), !offered.isEmpty, offered.allSatisfy({ has($0.label) }) else { return .unworded }
      return .options(
        question: key, submit: submit,
        options: offered.map {
          Option(value: $0.value, label: $0.label, description: has($0.description) ? $0.description : nil)
        })
    case .unrecognized?:
      return .unworded
    }
  }

  /// The question a waiting login asks, if any.
  public static func asked(_ login: ControlOutput.AccountLogin?) -> ControlOutput.LoginQuestion? {
    guard let login, login.status == .waiting else { return nil }
    return login.question
  }

  /// Whether a refusal of an answer only says the login no longer waits for it (another client answered first, or the
  /// login ended): not a failure, since the login's own updates show where it is.
  public static func isStale(_ code: String) -> Bool {
    code == "login_question_not_open" || code == "login_not_running"
  }

  /// A yes/no answer.
  public static func answer(_ yes: Bool) -> ControlInput.LoginAnswer {
    .string(yes ? .yes : .no)
  }

  /// The answer choosing `option` among a question's options.
  public static func answer(choice option: String) -> ControlInput.LoginAnswer {
    .choice(.init(choice: option))
  }

  /// A masked-text answer.
  public static func answer(secret: String) -> ControlInput.LoginAnswer {
    .secretText(.init(secretText: secret))
  }
}

extension AccountRequests {
  /// The user's answer to the question `question` (its `id`) of an account's login.
  public static func answerLoginQuestion(
    agent: String, account: String?, question: String, answer: ControlInput.LoginAnswer
  ) -> ControlInput.RequestBody {
    .answerAccountLoginQuestion(
      .init(agent: agent, account: account.map { .value($0) } ?? .null, question: question, answer: answer))
  }
}
