import Foundation
import Testing

@testable import OctoboardClient

/// `FileCopies` in a directory of the test's own.
@Suite struct FileCopiesTests {
  private let directory = FileManager.default.temporaryDirectory.appending(
    path: "file-copies-tests-\(UUID().uuidString)", directoryHint: .isDirectory)

  private func exists(_ url: URL) -> Bool { FileManager.default.fileExists(atPath: url.path) }

  private func touch(_ url: URL, _ date: Date) throws {
    try FileManager.default.setAttributes([.modificationDate: date], ofItemAtPath: url.path)
  }

  /// A copy as another run of the app would leave it, its file and folder last changed at the dates given.
  private func leftBehind(in directory: URL, file: Date = .now, folder: Date = .now) throws -> URL {
    let parent = directory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
    let url = parent.appending(path: "main.rs", directoryHint: .notDirectory)
    try Data("a".utf8).write(to: url)
    try touch(url, file)
    try touch(parent, folder)
    return url
  }

  @Test func aCopyHoldsTheBytesUnderItsNameAndIsDiscardedWithItsFolder() throws {
    defer { try? FileManager.default.removeItem(at: directory) }
    let url = try FileCopies.write(Data("a".utf8), named: "main.rs", in: directory)
    let other = try FileCopies.write(Data("b".utf8), named: "main.rs", in: directory)
    #expect(try Data(contentsOf: url) == Data("a".utf8))
    #expect(url.lastPathComponent == "main.rs")
    // Nil where the volume keeps no protection class.
    let protection = try FileManager.default.attributesOfItem(atPath: url.path)[.protectionKey] as? FileProtectionType
    #expect(protection == nil || protection == .completeUnlessOpen)
    FileCopies.discard(url, in: directory)
    #expect(!exists(url.deletingLastPathComponent()))
    #expect(exists(other))
  }

  @Test func aCopyThatCannotBeWrittenLeavesNothing() throws {
    defer { try? FileManager.default.removeItem(at: directory) }
    #expect(throws: (any Error).self) {
      try FileCopies.write(Data("a".utf8), named: "missing/main.rs", in: directory)
    }
    #expect(try FileManager.default.contentsOfDirectory(atPath: directory.path) == [])
  }

  @Test func discardingLeavesWhatIsNotACopyInTheDirectory() throws {
    defer { try? FileManager.default.removeItem(at: directory) }
    let copies = directory.appending(path: "copies", directoryHint: .isDirectory)
    // Named as a copy, but beside the directory of the copies.
    let outside = try leftBehind(in: directory)
    let stray = copies.appending(path: "other.txt")
    try FileManager.default.createDirectory(at: copies, withIntermediateDirectories: true)
    try Data("a".utf8).write(to: stray)
    let link = copies.appending(path: UUID().uuidString, directoryHint: .notDirectory)
    try FileManager.default.createSymbolicLink(at: link, withDestinationURL: outside.deletingLastPathComponent())
    let linkedCopies = directory.appending(path: "linked", directoryHint: .notDirectory)
    try FileManager.default.createSymbolicLink(at: linkedCopies, withDestinationURL: directory)
    let behindLinkedCopies = linkedCopies.appending(path: outside.deletingLastPathComponent().lastPathComponent)

    FileCopies.discard(outside, in: copies)
    FileCopies.discard(stray, in: copies)
    FileCopies.discard(link.appending(path: "main.rs"), in: copies)
    FileCopies.discard(behindLinkedCopies.appending(path: "main.rs"), in: linkedCopies)

    #expect(exists(outside))
    #expect(exists(stray))
    #expect(exists(link))
  }

  @Test func onlyCopiesAnEarlierRunLeftLongAgoAreLeftovers() throws {
    defer { try? FileManager.default.removeItem(at: directory) }
    let copies = directory.appending(path: "copies", directoryHint: .isDirectory)
    let now = Date.now
    let old = now.addingTimeInterval(-FileCopies.leftoverAge - 60)
    let recent = now.addingTimeInterval(-FileCopies.leftoverAge + 60)
    let leftover = try leftBehind(in: copies, file: old, folder: old)
    let shared = try leftBehind(in: copies, file: recent, folder: recent)
    let writtenLater = try leftBehind(in: copies, file: recent, folder: old)
    // Made by this run: its share sheet may still be open.
    let stillOpen = try FileCopies.write(named: "main.rs", in: copies)
    try touch(stillOpen, old)
    try touch(stillOpen.deletingLastPathComponent(), old)
    let strayFile = copies.appending(path: UUID().uuidString, directoryHint: .notDirectory)
    try Data("a".utf8).write(to: strayFile)
    try touch(strayFile, old)
    let otherFolder = copies.appending(path: "other", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: otherFolder, withIntermediateDirectories: false)
    try touch(otherFolder, old)
    let outside = try leftBehind(in: directory, file: old, folder: old)
    let link = copies.appending(path: UUID().uuidString, directoryHint: .notDirectory)
    try FileManager.default.createSymbolicLink(at: link, withDestinationURL: outside.deletingLastPathComponent())

    FileCopies.removeLeftovers(in: copies, now: now)

    #expect(!exists(leftover.deletingLastPathComponent()))
    for kept in [shared, writtenLater, stillOpen, strayFile, otherFolder, outside, link] { #expect(exists(kept)) }
  }
}
