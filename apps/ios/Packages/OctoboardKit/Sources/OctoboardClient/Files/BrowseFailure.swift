import Foundation
import OctoboardProtocol

/// Why something the Files panel reads could not be shown, kept with what is on screen so it can be worded and
/// retried ("Failures shown on the screen" in `docs/product/error-alerts.md`): none of these opens an error alert.
public enum BrowseFailure: Error, Equatable, Sendable {
  /// The daemon refused the read.
  case daemon(DaemonError)
  /// The connection was lost, or there was none; the read is made again once it is back.
  case connectionLost
  /// The reply could not be read.
  case unreadable

  public init(_ error: BrowseError) {
    switch error {
    case .request(.daemon(let refusal)): self = .daemon(refusal)
    case .request: self = .connectionLost
    case .unreadableReply: self = .unreadable
    case .superseded: self = .unreadable
    }
  }

  /// The code the daemon gave, when it refused.
  public var code: String? {
    if case .daemon(let error) = self { error.code } else { nil }
  }

  /// A worktree found gone: the read is no failure to show, the worktrees are read again.
  public var isWorktreeGone: Bool { code == "worktree_unavailable" }

  /// A read that saw its subject change under it, after the daemon's own retries: shown as "kept changing".
  public var isChanging: Bool { code == "source_changed" }
}

extension DeviceClient {
  /// `browse(_:slot:askedByPerson:progress:)` with a failure as a value; nil for a request a newer one in its slot
  /// replaced, which shows nothing.
  func fetch(
    _ body: ControlInput.BrowseBody, slot: String? = nil, askedByPerson: Bool? = nil,
    progress: (@MainActor (BrowseProgress) -> Void)? = nil
  ) async -> Result<ControlOutput.Event, BrowseFailure>? {
    do throws(BrowseError) {
      return .success(try await browse(body, slot: slot, askedByPerson: askedByPerson, progress: progress))
    } catch .superseded {
      return nil
    } catch {
      return .failure(BrowseFailure(error))
    }
  }
}
