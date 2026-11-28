import Foundation
import JavaScriptCore
import OctoboardProtocol
import Synchronization

extension QuestionDraft {
  struct PatternCheck: Equatable, Sendable {
    let text: String
    let issue: QuestionIssue?
  }

  public func checkingPatterns(for name: String? = nil) async -> Self {
    var result = self
    for case .text(let input) in pages.flatMap(\.fields) {
      guard name == nil || input.name == name, let pattern = input.pattern else { continue }
      let text = self[text: input.name]
      guard !text.isBlankAnswer else { continue }
      let issue = await QuestionPatterns.check(pattern, text)
      result.checks[input.name] = PatternCheck(text: text, issue: issue)
    }
    return result
  }

  public mutating func mergeChecks(from checked: Self) {
    guard set == checked.set else { return }
    for (name, check) in checked.checks where self[text: name].utf8.elementsEqual(check.text.utf8) {
      checks[name] = check
    }
  }
}

private enum QuestionPatterns {
  private static let queue = DispatchQueue(label: "app.octoboard.question-patterns", qos: .userInitiated)

  /// Keep session-provided patterns off the main thread. A late result cannot replace a timeout.
  static func check(_ pattern: String, _ text: String) async -> QuestionIssue? {
    await withCheckedContinuation { continuation in
      let pending = Mutex<CheckedContinuation<QuestionIssue?, Never>?>(continuation)
      @Sendable func finish(_ issue: QuestionIssue?) {
        pending.withLock { callback in
          callback?.resume(returning: issue)
          callback = nil
        }
      }
      DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(100)) { finish(.patternUnchecked) }
      queue.async {
        guard pending.withLock({ $0 != nil }) else { return }
        // Pass both strings as values. Only the fixed matching function is evaluated as source.
        guard let context = JSContext(),
          let test = context.evaluateScript(
            """
            (function(pattern, text) {
              for (const flags of ['v', 'u', '']) {
                let re;
                try { re = new RegExp('^(?:' + pattern + ')$', flags); }
                catch { continue; }
                return re.test(text);
              }
              return true;
            })
            """),
          let answer = test.call(withArguments: [pattern, text]), answer.isBoolean
        else { return finish(.patternUnchecked) }
        finish(answer.toBool() ? nil : .pattern)
      }
    }
  }
}
