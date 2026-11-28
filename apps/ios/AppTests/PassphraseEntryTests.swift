import Testing

@testable import OctoboardFeatures

/// What a swipe that may close the private key prompt does to the passphrase typed there.
@Suite struct PassphraseEntryTests {
  private func entry(_ text: String) -> PassphraseEntry {
    var entry = PassphraseEntry()
    entry.shown = text
    return entry
  }

  @Test func whatIsWithheldLeavesTheFieldAndCountsAsTypedUntilItIsGivenBack() {
    var entry = entry("first")
    entry.withhold()
    #expect(entry.shown.isEmpty)
    #expect(entry.typed == "first")
    // The sheet can start to leave again before it is back.
    entry.withhold()
    #expect(entry.typed == "first")
    entry.giveBack()
    #expect(entry.shown == "first")
    // Nothing is kept once it is back in the field.
    entry.shown = ""
    entry.giveBack()
    #expect(entry.typed == nil)
  }

  @Test func whatWasEnteredMeanwhileIsNotReplaced() {
    var entry = entry("first")
    entry.withhold()
    entry.shown = "second"
    #expect(entry.typed == "second")
    entry.giveBack()
    #expect(entry.shown == "second")
    entry.shown = ""
    #expect(entry.typed == nil)
  }

  @Test func clearingLeavesNothingToGiveBack() {
    var entry = entry("first")
    entry.withhold()
    entry.clear()
    #expect(entry.typed == nil)
    entry.giveBack()
    #expect(entry.shown.isEmpty)
  }
}
