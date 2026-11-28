import Foundation

/// Tests a text field's `pattern` ("A text field's `pattern`" in `docs/product/report-page-components.md`): a regular
/// expression the whole value must match, tested as `^(?:pattern)$`. The pattern is the session's, so a test has
/// `timeout` to finish; one that does not, or a pattern the regex engine cannot compile, counts as unchecked, which the
/// form words as "could not be checked against the expected format" and treats as not matching.
public enum ReportPattern {
  public enum Result: Equatable, Sendable {
    case match
    case mismatch
    case unchecked
  }

  /// How long a test may take.
  public static let timeout: TimeInterval = 0.1

  /// Whether `text` as a whole matches `pattern`. Blocks for at most `timeout`: call it off the main actor.
  public static func test(_ pattern: String, against text: String, timeout: TimeInterval = timeout) -> Result {
    guard let expression = try? NSRegularExpression(pattern: "^(?:\(pattern))$") else { return .unchecked }
    let deadline = Date().addingTimeInterval(timeout)
    var matched = false
    var timedOut = false
    expression.enumerateMatches(
      in: text, options: [.reportProgress], range: NSRange(text.startIndex..., in: text)
    ) { match, _, stop in
      if match != nil {
        matched = true
        stop.pointee = true
      } else if Date() > deadline {
        timedOut = true
        stop.pointee = true
      }
    }
    if matched { return .match }
    return timedOut ? .unchecked : .mismatch
  }

  /// `test` on a background task.
  public static func check(_ pattern: String, against text: String) async -> Result {
    await Task.detached { test(pattern, against: text) }.value
  }
}
