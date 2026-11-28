import Testing

@testable import OctoboardClient

@Suite struct MessageSplitTests {
  @Test func aMessageThatPlacesItsArgumentOnceIsSplitAroundIt() throws {
    let parts = try #require(MessageSplit.around { "<\($0)>" })
    #expect(parts.before == "<")
    #expect(parts.after == ">")
  }

  @Test func theSpacesAroundTheArgumentSurviveAsNoBreakSpaces() throws {
    let parts = try #require(MessageSplit.around { "Sesión de \($0)  ok" })
    #expect(parts.before == "Sesión de\u{00A0}")
    #expect(parts.after == "\u{00A0}\u{00A0}ok")
  }

  @Test func aMessageThatDoesNotPlaceItsArgumentExactlyOnceIsNotSplit() {
    #expect(MessageSplit.around { _ in "no argument" } == nil)
    #expect(MessageSplit.around { "\($0) and \($0)" } == nil)
  }
}
