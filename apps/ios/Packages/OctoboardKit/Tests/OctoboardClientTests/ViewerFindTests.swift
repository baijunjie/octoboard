import Foundation
import Testing

@testable import OctoboardClient

private func found(
  _ text: String, _ query: String, _ options: ViewerFindOptions = ViewerFindOptions()
) -> [String] {
  ViewerFind.search(text, query: query, options: options).matches.map { String(text[$0]) }
}

@Suite struct ViewerFindTests {
  @Test func anEmptyQueryFindsNothing() {
    #expect(ViewerFind.search("abc", query: "", options: ViewerFindOptions()) == .empty)
  }

  @Test func aPlainQueryIsLiteralAndIgnoresCaseUnlessAsked() {
    #expect(found("Foo foo FOO", "foo") == ["Foo", "foo", "FOO"])
    #expect(found("Foo foo FOO", "foo", ViewerFindOptions(matchCase: true)) == ["foo"])
    #expect(found("a.b axb", "a.b") == ["a.b"])
  }

  @Test func wholeWordRefusesAMatchFlankedByWordCharacters() {
    let options = ViewerFindOptions(wholeWord: true)
    #expect(found("cat concat cat_ cats cat", "cat", options).count == 2)
    #expect(found("naïve café", "caf", options) == [])
    #expect(found("(cat)", "cat", options) == ["cat"])
  }

  @Test func regularExpressionsAnchorAtEachLine() {
    let options = ViewerFindOptions(regex: true)
    #expect(found("ab\nac\nab", "^a.$", options).count == 3)
    #expect(found("ab\nac", "b$", options) == ["b"])
    #expect(ViewerFind.search("x", query: "(", options: options).invalid)
    #expect(!ViewerFind.search("x", query: "(", options: ViewerFindOptions()).invalid)
  }

  @Test func aMatchOfNoCharactersIsNotCounted() {
    #expect(ViewerFind.search("bbb", query: "a*", options: ViewerFindOptions(regex: true)).matches.isEmpty)
  }

  @Test func matchesAreRangesIntoTheText() {
    let text = "héllo wörld, héllo"
    let result = ViewerFind.search(text, query: "héllo", options: ViewerFindOptions())
    #expect(result.matches.count == 2)
    #expect(text.distance(from: text.startIndex, to: result.matches[1].lowerBound) == 13)
  }

  @Test func matchesStopAtTheCap() {
    let text = String(repeating: "a", count: ViewerFind.maxMatches + 10)
    let result = ViewerFind.search(text, query: "a", options: ViewerFindOptions())
    #expect(result.matches.count == ViewerFind.maxMatches)
    #expect(result.capped)
    let exact = ViewerFind.search(
      String(repeating: "a", count: ViewerFind.maxMatches), query: "a", options: ViewerFindOptions())
    #expect(!exact.capped)
  }

  @Test func steppingGoesRoundBothWays() {
    #expect(ViewerFind.step(0, count: 3, forward: true) == 1)
    #expect(ViewerFind.step(2, count: 3, forward: true) == 0)
    #expect(ViewerFind.step(0, count: 3, forward: false) == 2)
    #expect(ViewerFind.step(0, count: 0, forward: true) == 0)
  }

  @Test func aLineIsFoundWithoutItsEnding() {
    let text = "one\r\ntwo\n\nfour\n"
    func line(_ number: Int) -> String? { ViewerLines.range(ofLine: number, in: text).map { String(text[$0]) } }
    #expect(line(1) == "one")
    #expect(line(2) == "two")
    #expect(line(3) == "")
    #expect(line(4) == "four")
    #expect(line(5) == nil)
    #expect(line(0) == nil)
    #expect(ViewerLines.range(ofLine: 1, in: "") == nil)
    #expect(ViewerLines.range(ofLine: 1, in: "x").map { "x"[$0] } == "x")
  }
}
