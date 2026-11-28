import Foundation
import Testing

@testable import OctoboardClient

@Suite struct ShownTerminalLinksTests {
  private func web(_ url: String, _ segments: [LinkSegment]) -> ShownTerminalLink {
    ShownTerminalLink(target: .web(URL(string: url)!), segments: segments, text: url)
  }

  private func path(_ name: String, _ segments: [LinkSegment]) -> ShownTerminalLink {
    ShownTerminalLink(
      target: .path(PathLinkTarget(path: name, answer: .init(kind: .file))), segments: segments, text: name)
  }

  @Test func aLinkSharingACellWithOneOfAnEarlierLayerIsDroppedAndTheRestReadTopToBottom() {
    let hyperlink = web("https://target.dev", [LinkSegment(y: 2, col: 4, width: 6)])
    // The address the hyperlink's own label spells.
    let label = web("https://label.dev", [LinkSegment(y: 2, col: 4, width: 6)])
    let address = web("https://a.dev", [LinkSegment(y: 1, col: 0, width: 10)])
    let sharing = path("a.dev/x", [LinkSegment(y: 1, col: 9, width: 4)])
    let touching = path("b/c", [LinkSegment(y: 1, col: 10, width: 3)])
    // Only its second row meets the hyperlink, and none of it stays.
    let wrapped = path("d/e", [LinkSegment(y: 1, col: 20, width: 4), LinkSegment(y: 2, col: 0, width: 5)])
    let below = path("f/g", [LinkSegment(y: 3, col: 0, width: 3)])
    let shown = ShownTerminalLink.layered([[hyperlink], [label, address], [sharing, wrapped, below, touching]])
    #expect(shown == [address, touching, hyperlink, below])
  }

  @Test func aWebLinkIsShownOnTheRowsAskedForUnderTheTextOfAllItsCells() {
    let rows = [
      TerminalRow(text: "see http://a.dev/", cols: 17), TerminalRow(text: "docs now", cols: 17, wrapped: true),
    ]
    let read: (Int) -> TerminalRow? = { (1...2).contains($0) ? rows[$0 - 1] : nil }
    let found = WebLinks.matches(read, from: 2, to: 2)
    let shown = ShownTerminalLink.web(found, read, from: 2, to: 2)
    #expect(shown.map(\.target) == [.web(URL(string: "http://a.dev/docs")!)])
    #expect(shown.map(\.segments) == [[LinkSegment(y: 2, col: 0, width: 4)]])
    #expect(shown.map(\.text) == ["http://a.dev/docs"])
    #expect(shown.first?.origin == LinkSegment(y: 1, col: 4, width: 13))
    #expect(ShownTerminalLink.web(found, read, from: 3, to: 4).isEmpty)
  }
}

@MainActor
@Suite struct ShownTerminalLinkElementsTests {
  final class Element {
    var link: ShownTerminalLink
    init(_ link: ShownTerminalLink) { self.link = link }
  }

  private func link(_ path: String, line: Int? = nil, row: Int, context: String = "") -> ShownTerminalLink {
    ShownTerminalLink(
      target: .path(PathLinkTarget(path: path, line: line, answer: .init(kind: .file))),
      segments: [LinkSegment(y: row, col: 0, width: path.count)], text: path, context: context)
  }

  private func update(_ held: inout ShownTerminalLinkElements<Element>, _ links: [ShownTerminalLink]) -> Bool {
    held.update(links, make: Element.init, refresh: { $0.link = $1 })
  }

  @Test func aLinkStillShownKeepsItsElementUpdatedInPlace() {
    var held = ShownTerminalLinkElements<Element>()
    #expect(update(&held, [link("a", row: 1), link("b", row: 2)]))
    let before = held.elements
    // New output moved both links down a row.
    #expect(!update(&held, [link("a", row: 3), link("b", row: 4)]))
    #expect(held.elements.count == 2)
    #expect(held.elements[0] === before[0] && held.elements[1] === before[1])
    #expect(held.elements.map(\.link.segments.first?.y) == [3, 4])
  }

  @Test func onlyNewLinksGetElementsAndOnlyGoneOnesLoseThem() {
    var held = ShownTerminalLinkElements<Element>()
    _ = update(&held, [link("a", row: 1), link("b", row: 2)])
    let b = held.elements[1]
    #expect(update(&held, [link("b", row: 2), link("c", row: 3)]))
    #expect(held.elements.map(\.link.text) == ["b", "c"])
    #expect(held.elements[0] === b)
    #expect(update(&held, []))
    #expect(held.elements.isEmpty)
  }

  @Test func theSamePathTwiceIsTwoLinksKeptInTheirOrder() {
    var held = ShownTerminalLinkElements<Element>()
    _ = update(&held, [link("a", row: 1), link("a", row: 2), link("a", line: 4, row: 3)])
    let first = held.elements
    #expect(held.elements.count == 3)
    #expect(update(&held, [link("a", row: 1), link("a", line: 4, row: 3)]))
    #expect(held.elements[0] === first[0] && held.elements[1] === first[2])
  }

  @Test func linksSharingAPathKeepTheirOwnElementsWhenTheTopOneScrollsOff() {
    var held = ShownTerminalLinkElements<Element>()
    _ = update(&held, [link("a", row: 10), link("a", row: 12), link("a", row: 14)])
    let first = held.elements
    // New output scrolled the first off the rows read; the others keep their buffer rows.
    #expect(update(&held, [link("a", row: 12), link("a", row: 14), link("a", row: 16)]))
    #expect(held.elements[0] === first[1] && held.elements[1] === first[2])
    #expect(held.elements[2] !== first[0])
    #expect(held.elements.map(\.link.segments.first?.y) == [12, 14, 16])
  }

  @Test func aFullScrollbackShiftsRowsAndTheUniquelyNamedLinksShowByHowMuch() {
    var held = ShownTerminalLinkElements<Element>()
    _ = update(&held, [link("a", row: 10), link("b", row: 11), link("a", row: 12), link("a", row: 14)])
    let first = held.elements
    // The scrollback dropped its two oldest rows, so every row now counts two lower, and the top `a` went with them.
    #expect(update(&held, [link("b", row: 9), link("a", row: 10), link("a", row: 12)]))
    #expect(held.elements[0] === first[1])
    #expect(held.elements[1] === first[2] && held.elements[2] === first[3])
  }

  @Test func withNoUniquelyNamedLinkAMovedSharedOneGetsANewElementRatherThanAnothers() {
    var held = ShownTerminalLinkElements<Element>()
    _ = update(&held, [link("a", row: 10), link("a", row: 12)])
    let first = held.elements
    #expect(update(&held, [link("a", row: 9), link("a", row: 11)]))
    #expect(!held.elements.contains { element in first.contains { $0 === element } })
  }

  @Test func aShiftAsLongAsTheSpacingOfSharedLinksGivesNewElementsNotEachOthers() {
    var held = ShownTerminalLinkElements<Element>()
    _ = update(
      &held, [link("a", row: 10, context: "x"), link("a", row: 12, context: "y"), link("a", row: 14, context: "z")])
    let first = held.elements
    // A full scrollback renumbered every row two lower and dropped the top one: the row numbers alone pair each link
    // with the one that stood above it.
    #expect(update(&held, [link("a", row: 10, context: "y"), link("a", row: 12, context: "z")]))
    #expect(!held.elements.contains { element in first.contains { $0 === element } })
  }

  @Test func aUniquelyNamedLinkThatMovedOtherwiseKeepsItsElementAndIsLeftOutOfTheShift() {
    var held = ShownTerminalLinkElements<Element>()
    let named = [link("a", row: 10), link("b", row: 11), link("c", row: 12)]
    _ = update(&held, named + [link("s", row: 14), link("s", row: 16), link("footer", row: 20)])
    let first = held.elements
    // The rest moved two up; the live footer stayed at the bottom, two rows lower than the shift would put it.
    let moved = [link("a", row: 8), link("b", row: 9), link("c", row: 10), link("s", row: 12), link("s", row: 14)]
    #expect(!update(&held, moved + [link("footer", row: 20)]))
    #expect(zip(held.elements, first).allSatisfy { $0 === $1 })
  }

  @Test func aConfirmedShiftPairsSharedLinksByPlaceAloneThoughTheTextAboutThemChanged() {
    var held = ShownTerminalLinkElements<Element>()
    _ = update(&held, [link("b", row: 5), link("a", row: 10, context: "x"), link("a", row: 12, context: "y")])
    let first = held.elements
    // The text about the links changed (a redraw), but `b` confirms nothing moved.
    #expect(!update(&held, [link("b", row: 5), link("a", row: 10, context: "x2"), link("a", row: 12, context: "y2")]))
    #expect(zip(held.elements, first).allSatisfy { $0 === $1 })
  }

  @Test func aWebLinkKeepsItsElementByItsAddress() {
    func web(_ url: String, row: Int) -> ShownTerminalLink {
      ShownTerminalLink(target: .web(URL(string: url)!), segments: [LinkSegment(y: row, col: 0, width: 5)], text: url)
    }
    var held = ShownTerminalLinkElements<Element>()
    #expect(update(&held, [web("https://a.dev", row: 1), web("https://b.dev", row: 2)]))
    let before = held.elements
    // The two changed places, so only the address tells which is which.
    #expect(!update(&held, [web("https://b.dev", row: 1), web("https://a.dev", row: 2)]))
    #expect(held.elements[0] === before[1])
    #expect(held.elements[1] === before[0])
    // Another address where one stood is another link.
    #expect(update(&held, [web("https://c.dev", row: 1), web("https://a.dev", row: 2)]))
    #expect(held.elements[0] !== before[1])
    #expect(held.elements[1] === before[0])
  }

  @Test func tiedMovesPreferTheUpwardOneThenTheSmaller() {
    func pair(_ from: Int, _ to: Int) -> (held: ShownTerminalLink, shown: ShownTerminalLink) {
      (link("p\(from)", row: from), link("p\(from)", row: to))
    }
    #expect(ShownTerminalLinkElements<Element>.shift([pair(10, 12), pair(20, 18)]) == -2)
    #expect(ShownTerminalLinkElements<Element>.shift([pair(10, 11), pair(20, 17)]) == -3)
    #expect(ShownTerminalLinkElements<Element>.shift([pair(10, 9), pair(20, 17)]) == -1)
    #expect(ShownTerminalLinkElements<Element>.shift([pair(10, 12), pair(20, 22), pair(30, 28)]) == 2)
    #expect(ShownTerminalLinkElements<Element>.shift([]) == nil)
  }
}
