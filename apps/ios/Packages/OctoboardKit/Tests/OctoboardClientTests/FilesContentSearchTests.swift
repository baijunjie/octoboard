import Foundation
import OctoboardProtocol
import Synchronization
import Testing

@testable import OctoboardClient

/// Content searches of two projects on one device, against a scripted daemon.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct ContentSearchNamesTests {
  @Test func searchesOfTwoProjectsOnOneDeviceGoUnderDifferentNames() async {
    let names = Mutex<[String]>([])
    let link = ScriptedLink(deviceID: "d") { connection in
      connection.deliver(ProtocolFixtures.snapshot())
      connection.setOnBrowse { request, connection in
        if case .searchProjectContent(let search) = request.body { names.withLock { $0.append(search.search) } }
        connection.deliver(ProtocolFixtures.ack(id: request.id))
      }
    }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter())
    client.start()
    await eventually { client.state == .connected }
    for project in ["p1", "p2"] {
      let model = ContentSearchModel(client: client, project: project)
      model.query.query = "needle"
      await model.start()
    }
    let sent = names.withLock { $0 }
    #expect(sent.count == 2)
    #expect(Set(sent).count == 2)
  }
}

@Suite struct FilesContentSearchTests {
  @Test func theRequestCarriesOnlyTheOptionsThatAreOn() {
    var query = ContentSearchQuery()
    query.query = "needle"
    var request = query.request(project: "p1", search: "cs1")
    #expect(request.matchCase == nil && request.wholeWord == nil && request.regex == nil)
    #expect(request.fileMask == nil && request.includeIgnored == nil && request.directory == nil)
    query.matchCase = true
    query.regex = true
    query.fileMask = "  *.swift, !*Tests.swift "
    query.includeIgnored = true
    query.directory = "src"
    request = query.request(project: "p1", search: "cs2")
    #expect(request.matchCase == true && request.regex == true && request.wholeWord == nil)
    #expect(request.fileMask == "*.swift, !*Tests.swift")
    #expect(request.includeIgnored == true && request.directory == "src")
    #expect(request.search == "cs2")
  }

  @Test func anEmptyQuerySearchesNothing() {
    #expect(ContentSearchQuery().isEmpty)
  }

  @Test func everyMatchOfALineCountsAndFilesAreCountedOnce() throws {
    var results = ContentSearchResults()
    try results.append([
      FilesFixture.matchEntry(path: "a.swift", text: "foo foo", ranges: [(0, 3), (4, 7)]),
      FilesFixture.matchEntry(path: "a.swift", line: 2, text: "foo", ranges: [(0, 3)]),
      FilesFixture.matchEntry(path: "b.swift", text: "foo", ranges: [(0, 3)]),
    ])
    #expect(results.matchCount == 4)
    #expect(results.fileCount == 2)
    #expect(results.isRunning)
  }

  @Test func anIncompleteSearchSaysWhyByTheBoundItStoppedAt() {
    var results = ContentSearchResults()
    results.phase = .ended(complete: false, stoppedBy: .time)
    #expect(results.isIncomplete && results.incompleteKey == "contentSearch.partial.time")
    results.phase = .ended(complete: false, stoppedBy: nil)
    #expect(results.incompleteKey == "contentSearch.partial.unreadable")
    results.phase = .ended(complete: true, stoppedBy: nil)
    #expect(!results.isIncomplete && results.incompleteKey == nil)
  }

  @Test func aResultRowDropsTheIndentationAndMovesTheRangesWithIt() throws {
    let match = try FilesFixture.matchEntry(text: "    let value = 1", ranges: [(8, 13)])
    let line = ContentMatchLine(match)
    #expect(line.text == "let value = 1")
    #expect(line.ranges == [4..<9])
    #expect(!line.clippedStart && !line.clippedEnd)
  }

  @Test func aClippedLineKeepsItsTextAndPlacesTheRangesFromWhereItStarts() throws {
    let match = try FilesFixture.matchEntry(
      text: "   the match is here and more", textStart: 100, ranges: [(104, 109), (500, 510)], clippedEnd: true)
    let line = ContentMatchLine(match)
    #expect(line.text == "   the match is here and more")
    #expect(line.ranges == [4..<9])
    #expect(line.clippedStart && line.clippedEnd)
  }
}
