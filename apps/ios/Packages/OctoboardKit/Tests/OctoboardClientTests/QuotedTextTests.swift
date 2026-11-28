import Testing

@testable import OctoboardClient

@Suite struct QuotedTextTests {
  @Test func everyLineGoesBehindTheMarkAndALineBreakFollows() {
    #expect(QuotedText.quoted("one\ntwo") == "> one\n> two\n")
  }

  @Test func blankLinesAroundAreDroppedAndOneInsideStaysAsTheMarkAlone() {
    #expect(QuotedText.quoted("\n  \nfirst   \n\nsecond\n\n") == "> first\n>\n> second\n")
    #expect(QuotedText.quoted("a\r\nb\rc") == "> a\n> b\n> c\n")
  }

  @Test func blanksAloneQuoteNothing() {
    #expect(QuotedText.quoted(" \n\t\n") == "")
    #expect(QuotedText.appending("  ", to: "draft") == "draft")
  }

  @Test func aQuoteStartsOnALineOfItsOwnAfterText() {
    #expect(QuotedText.appending("x", to: "") == "> x\n")
    #expect(QuotedText.appending("x", to: "see") == "see\n> x\n")
    #expect(QuotedText.appending("x", to: "see\n") == "see\n> x\n")
    #expect(QuotedText.appending("y", to: "> x\n") == "> x\n> y\n")
    // A draft of blanks alone is replaced.
    #expect(QuotedText.appending("x", to: " \n") == "> x\n")
  }

  @MainActor @Test func aQuoteGoesIntoTheDraftUnsentAndAsksForFocus() {
    let composer = SessionComposer(session: "s1")
    composer.draft = "look"
    composer.quote("line")
    #expect(composer.draft == "look\n> line\n")
    #expect(composer.focusRequests == 1)
    #expect(!composer.sending)

    composer.quote("   ")
    #expect(composer.draft == "look\n> line\n")
    #expect(composer.focusRequests == 1)
  }
}
