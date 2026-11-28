import Testing

@testable import OctoboardClient

@Suite struct SourceMatchedTests {
  @Test func aResultIsShownOnlyForTheSourceItWasWorkedOutFrom() {
    let highlighted = SourceMatched(source: "let a = 1", value: "coloured")
    #expect(highlighted.value(for: "let a = 1") == "coloured")
    // The text streamed on (or the file was read again): plain until its own result is in.
    #expect(highlighted.value(for: "let a = 12") == nil)
  }
}
