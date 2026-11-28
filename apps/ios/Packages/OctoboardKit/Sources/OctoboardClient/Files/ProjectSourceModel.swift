import Foundation
import Observation
import OctoboardProtocol

/// Where a project's files are read from, as `get_project_source` reports it: its directory and, when it is in a Git
/// repository, the repository and its worktrees. Shared by the Files and Git modes.
@MainActor
@Observable
public final class ProjectSourceModel {
  public enum State: Equatable, Sendable {
    case loading
    case loaded(ControlOutput.ProjectSourceInfo)
    case failed(BrowseFailure)
  }

  public let project: String
  public private(set) var state: State = .loading
  /// When the source was last read, for coming back to the panel.
  public private(set) var readAt: Date?
  /// When the request the loaded source answers was sent, which tells a read made since an event from one made before.
  public private(set) var sentAt: Date?
  @ObservationIgnored private let client: DeviceClient

  public init(client: DeviceClient, project: String) {
    self.client = client
    self.project = project
  }

  public var info: ControlOutput.ProjectSourceInfo? {
    if case .loaded(let info) = state { info } else { nil }
  }

  /// The repository holding the project's directory; nil outside one or when Git could not read it.
  public var git: ControlOutput.GitSourceInfo? { info?.git }

  /// Reads the source; a loaded one stays on screen while it is read again, and a failure of the new read.
  public func refresh(askedByPerson: Bool = false) async {
    if case .failed = state { state = .loading }
    let sent = Date()
    let result = await client.fetch(
      FilesRequests.source(project), slot: FilesSlot.list(project, "source"), askedByPerson: askedByPerson ? true : nil)
    switch result {
    case .success(.projectSource(let reply)) where reply.source.project == project:
      readAt = Date()
      sentAt = sent
      state = .loaded(reply.source)
    case .success: break
    case .failure(let failure):
      if failure == .connectionLost, info != nil { return }
      state = .failed(failure)
    case nil: break
    }
  }
}
