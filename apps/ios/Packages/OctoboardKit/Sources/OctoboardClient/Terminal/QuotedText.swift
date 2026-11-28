import Foundation

/// Text quoted into a session's composer (the UI's `quotedText`, "What Quote writes" in
/// `docs/product/terminal-copy-paste-and-selection.md`): a Markdown block quote for the user to go on typing under.
public enum QuotedText {
  /// `text` as a block quote: every line behind `> `, a blank line inside it as `>` alone, then a line break, so what
  /// the user types next starts on a line of its own under the quote. Blank lines around the text are dropped, as a
  /// selection dragged past the end of a line carries them, and so are the spaces ending each line. Empty for text with
  /// nothing but blanks.
  public static func quoted(_ text: String) -> String {
    let lines = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
      .split(separator: "\n", omittingEmptySubsequences: false)
      .map { line in String(line.reversed().drop(while: \.isWhitespace).reversed()) }
    guard let first = lines.firstIndex(where: { !$0.isEmpty }),
      let last = lines.lastIndex(where: { !$0.isEmpty })
    else { return "" }
    return lines[first...last].map { $0.isEmpty ? ">" : "> \($0)" }.joined(separator: "\n") + "\n"
  }

  /// `draft` with the quote of `text` added at its end: on a line of its own where the draft already holds text that
  /// does not end in a line break, replacing a draft of blanks alone. The draft as it was for text with nothing to
  /// quote.
  public static func appending(_ text: String, to draft: String) -> String {
    let quote = quoted(text)
    guard !quote.isEmpty else { return draft }
    return appendingLine(quote, to: draft)
  }

  /// `draft` with `text` added at its end, on a line of its own where the draft already holds text that does not end in
  /// a line break, replacing a draft of blanks alone (the UI's `appendToComposer`).
  public static func appendingLine(_ text: String, to draft: String) -> String {
    if draft.allSatisfy(\.isWhitespace) { return text }
    return draft + (draft.hasSuffix("\n") ? "" : "\n") + text
  }
}
