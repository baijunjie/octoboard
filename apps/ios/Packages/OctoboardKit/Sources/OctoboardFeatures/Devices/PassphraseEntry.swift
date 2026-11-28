/// A passphrase being typed in a sheet, which is kept out of its field while the sheet may be leaving. It is held in
/// memory only, and the copy kept back goes as soon as it is given back or the sheet closes.
struct PassphraseEntry: Equatable {
  /// What the field holds.
  var shown = ""
  private var withheld = ""

  /// What was typed, whether or not the field holds it at the moment; nil where nothing was.
  var typed: String? {
    let text = shown.isEmpty ? withheld : shown
    return text.isEmpty ? nil : text
  }

  /// Empties the field and keeps what it held.
  mutating func withhold() {
    guard !shown.isEmpty else { return }
    withheld = shown
    shown = ""
  }

  /// Puts back what `withhold` kept, unless something else was entered since.
  mutating func giveBack() {
    if shown.isEmpty { shown = withheld }
    withheld = ""
  }

  mutating func clear() {
    shown = ""
    withheld = ""
  }
}
