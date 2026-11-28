import Foundation
import Observation
import OctoboardProtocol

/// Find in files for one project ("Finding in files" in `docs/product/finding-in-files.md`): the query and its options,
/// kept while the panel is, and the results of the search run for them as they stream in.
@MainActor
@Observable
public final class ContentSearchModel {
  public var query: ContentSearchQuery
  public private(set) var results = ContentSearchResults()

  @ObservationIgnored private let client: DeviceClient
  public let project: String
  @ObservationIgnored private var observer: UUID?
  /// The name the search on screen was started under; events naming another are dropped.
  @ObservationIgnored private var current: String?
  @ObservationIgnored private var debounce: Task<Void, Never>?

  public init(client: DeviceClient, project: String) {
    self.client = client
    self.project = project
    query = ContentSearchQuery()
  }

  /// Searches the whole project, or only `directory` for Find in folder, starting from an empty query.
  public func open(directory: String?) {
    let same = query.directory == directory
    if !same {
      var fresh = ContentSearchQuery(directory: directory)
      fresh.includeIgnored = query.includeIgnored
      query = fresh
      results = ContentSearchResults()
      current = nil
    }
  }

  /// A change to the query or the mask searches once the last keystroke is 250 ms old; a toggle searches at once.
  public func changed(immediately: Bool = false) {
    debounce?.cancel()
    guard !query.isEmpty else {
      current = nil
      results = ContentSearchResults()
      return
    }
    debounce = Task {
      if !immediately { try? await Task.sleep(for: .milliseconds(250)) }
      if Task.isCancelled { return }
      await start()
    }
  }

  /// Starts the search for the query now, replacing the one before, which the daemon stops.
  public func start() async {
    guard !query.isEmpty else { return }
    follow()
    // Unique on the device: the client follows a search by its name across every project's model.
    let name = "cs-\(UUID().uuidString)"
    current = name
    results = ContentSearchResults()
    do {
      try await client.searchContent(query.request(project: project, search: name), slot: FilesSlot.contentSearch)
      if current == name, results.phase == .starting { results.phase = .running }
    } catch .superseded {
      return
    } catch {
      guard current == name else { return }
      results.phase = .failed(BrowseFailure(error))
    }
  }

  /// A search lost with the connection is made again once it is back.
  public func reconnected() async {
    guard !query.isEmpty, current != nil else { return }
    await start()
  }

  private func follow() {
    guard observer == nil else { return }
    observer = client.addObserver { [weak self] event in
      guard let self else { return }
      switch event {
      case .projectContentMatches(let batch) where batch.search == self.current && batch.project == self.project:
        if self.results.phase == .starting { self.results.phase = .running }
        self.results.append(batch.matches)
      case .projectContentSearchEnded(let ended) where ended.search == self.current && ended.project == self.project:
        self.results.phase = .ended(complete: ended.complete, stoppedBy: ended.stoppedBy)
      default:
        break
      }
    }
  }
}
