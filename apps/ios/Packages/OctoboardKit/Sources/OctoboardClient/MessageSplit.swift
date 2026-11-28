import Foundation

/// Splits a localized message around the place its one argument goes, for a line drawn in pieces that give way in turn.
public enum MessageSplit {
  private static let marker = "\u{E000}"
  private static let spaces: Set<Character> = [" ", "\u{00A0}"]

  /// The text before and after the place `build` puts its argument (given as a marker); nil where the message places it
  /// anywhere but exactly once. The white space on either side of the argument becomes no-break spaces, so that a piece
  /// drawn on its own keeps the space that separates it from the next, whichever way its renderer measures a trailing or
  /// leading space.
  public static func around(_ build: (String) -> String) -> (before: String, after: String)? {
    let parts = build(marker).components(separatedBy: marker)
    guard parts.count == 2 else { return nil }
    let before = parts[0]
    let after = parts[1]
    let trailing = before.reversed().prefix { spaces.contains($0) }.count
    let leading = after.prefix { spaces.contains($0) }.count
    return (
      String(before.dropLast(trailing)) + String(repeating: "\u{00A0}", count: trailing),
      String(repeating: "\u{00A0}", count: leading) + String(after.dropFirst(leading))
    )
  }
}
