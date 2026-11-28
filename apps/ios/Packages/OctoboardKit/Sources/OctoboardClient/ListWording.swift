import Foundation

/// Words joined into one list as the language writes one ("Mon, Wed, and Fri"), the one place the app joins a list of
/// names or parts for a sentence.
public enum ListWording {
  public static func joined(_ parts: [String], locale: Locale) -> String {
    let formatter = ListFormatter()
    formatter.locale = locale
    return formatter.string(from: parts) ?? parts.joined(separator: ", ")
  }
}
