import Foundation
import Observation

/// The uploads one device connection may have in flight. The daemon holds at most two attachment uploads, and apart
/// from them two pasted-image uploads, per connection ("Attaching a file" in `apps/daemon/PROTOCOL.md`), so every
/// upload on a device's connection takes a slot of its kind before it starts, and waits its turn, in order, while both
/// are taken: each composer's attachments (`SessionComposer.attach`) and an image pasted into a terminal
/// (`TerminalImagePaste`).
@MainActor
@Observable
public final class UploadSlots {
  /// The kinds of upload the daemon counts apart.
  public enum Kind: Hashable, Sendable {
    /// A pasted image (`create_pasted_image_upload`).
    case image
    /// An attachment (`create_attachment_upload`).
    case attachment
  }

  /// The uploads of each kind a connection may hold at once.
  public static let perKind = 2

  private var taken: [Kind: Int] = [:]
  @ObservationIgnored private var waiting: [Kind: [(id: UUID, resume: CheckedContinuation<Bool, Never>)]] = [:]

  public init() {}

  /// How many uploads of `kind` are in flight.
  public func inFlight(_ kind: Kind) -> Int { taken[kind] ?? 0 }

  /// How many uploads of each kind wait for a slot, kept observable as the queue changes.
  private var waitingCount: [Kind: Int] = [:]

  /// How many uploads of `kind` wait for a slot.
  public func waiters(_ kind: Kind) -> Int { waitingCount[kind] ?? 0 }

  /// Takes a slot of `kind`, waiting for one to be released while all are taken. Returns false, holding no slot, when
  /// the task is cancelled before it gets one.
  public func acquire(_ kind: Kind) async -> Bool {
    if Task.isCancelled { return false }
    if inFlight(kind) < Self.perKind {
      taken[kind, default: 0] += 1
      return true
    }
    let id = UUID()
    return await withTaskCancellationHandler {
      await withCheckedContinuation { continuation in
        waiting[kind, default: []].append((id, continuation))
        counted(kind)
      }
    } onCancel: {
      Task { @MainActor in self.giveUp(id, kind) }
    }
  }

  /// Releases a slot of `kind`, handing it to the first upload waiting for one.
  public func release(_ kind: Kind) {
    if var queue = waiting[kind], !queue.isEmpty {
      let next = queue.removeFirst()
      waiting[kind] = queue
      counted(kind)
      next.resume.resume(returning: true)
      return
    }
    taken[kind] = max(0, inFlight(kind) - 1)
  }

  private func giveUp(_ id: UUID, _ kind: Kind) {
    guard let index = waiting[kind]?.firstIndex(where: { $0.id == id }) else { return }
    let waiter = waiting[kind]!.remove(at: index)
    counted(kind)
    waiter.resume.resume(returning: false)
  }

  private func counted(_ kind: Kind) {
    waitingCount[kind] = waiting[kind]?.count ?? 0
  }
}
