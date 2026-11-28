import Foundation
import OctoboardProtocol

/// What a Find in files search asks for ("The query and its options" in `docs/product/finding-in-files.md`).
public struct ContentSearchQuery: Equatable, Sendable {
  public var query = ""
  public var matchCase = false
  public var wholeWord = false
  public var regex = false
  public var fileMask = ""
  public var includeIgnored = false
  /// The folder searched, as a wire path, for Find in folder; nil searches the whole project.
  public var directory: String?

  public init(directory: String? = nil) {
    self.directory = directory
  }

  /// An empty query searches nothing and shows nothing.
  public var isEmpty: Bool { query.isEmpty }

  /// The request that starts the search named `search`.
  public func request(project: String, search: String) -> ControlInput.BrowseBody.SearchProjectContent {
    let mask = fileMask.trimmingCharacters(in: .whitespaces)
    return .init(
      project: project, search: search, query: query, matchCase: matchCase ? true : nil,
      wholeWord: wholeWord ? true : nil, regex: regex ? true : nil, fileMask: mask.isEmpty ? nil : mask,
      includeIgnored: includeIgnored ? true : nil, directory: directory)
  }
}

/// What a search found so far: its matches, in the order they arrive, and how it ended.
public struct ContentSearchResults: Equatable, Sendable {
  public enum Phase: Equatable, Sendable {
    /// Asked, not yet acknowledged.
    case starting
    case running
    case ended(complete: Bool, stoppedBy: ControlOutput.ContentSearchStop?)
    case failed(BrowseFailure)
  }

  public var phase: Phase = .starting
  public private(set) var matches: [ControlOutput.ContentMatch] = []
  private var fileSet: Set<String> = []
  public private(set) var matchCount = 0

  public init() {}

  public mutating func append(_ batch: [ControlOutput.ContentMatch]) {
    matches += batch
    for match in batch {
      fileSet.insert(match.path)
      matchCount += max(match.ranges.count, 1)
    }
  }

  /// How many files hold a match.
  public var fileCount: Int { fileSet.count }

  public var isRunning: Bool {
    switch phase {
    case .starting, .running: true
    default: false
    }
  }

  /// Whether the search did not look at every file.
  public var isIncomplete: Bool {
    if case .ended(let complete, _) = phase { !complete } else { false }
  }

  /// The shared message that says why the search is incomplete: the bound it stopped at, else unreadable files.
  public var incompleteKey: String? {
    guard case .ended(false, let stop) = phase else { return nil }
    switch stop {
    case .time: return "contentSearch.partial.time"
    case .matches: return "contentSearch.partial.matches"
    case .bytesRead: return "contentSearch.partial.bytesRead"
    case .resultBytes: return "contentSearch.partial.resultBytes"
    default: return "contentSearch.partial.unreadable"
    }
  }
}

/// A matching line as a result row shows it: its indentation left out and the match ranges in what is left.
public struct ContentMatchLine: Equatable, Sendable {
  public var text: String
  /// UTF-16 offsets into `text`, `end` exclusive.
  public var ranges: [Range<Int>]
  /// Whether the line is cut at its start (a leading ellipsis) or end (a trailing one).
  public var clippedStart: Bool
  public var clippedEnd: Bool

  public init(_ match: ControlOutput.ContentMatch) {
    let units = Array(match.text.utf16)
    var lead = 0
    // The indentation of the whole line is left out; a clipped start was already cut before the first match.
    if match.textStart == 0 {
      while lead < units.count, units[lead] == 0x20 || units[lead] == 0x09 { lead += 1 }
    }
    text = String(decoding: units[lead...], as: UTF16.self)
    ranges = match.ranges.compactMap { range in
      let start = range.start - match.textStart - lead
      let end = range.end - match.textStart - lead
      guard end > 0, start < units.count - lead else { return nil }
      return max(start, 0)..<min(end, units.count - lead)
    }
    clippedStart = match.textStart > 0
    clippedEnd = match.clippedEnd
  }
}
