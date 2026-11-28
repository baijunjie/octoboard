import Foundation
import Observation

/// The questions a device's screen asks in system dialogs, outside its one sheet. It knows which are open, so that what
/// opens by itself waits for them, and holds what a pull asks once the daemon has answered: by then the row that
/// started it may be gone, or something else may be open.
@MainActor
@Observable
public final class ScreenQuestions {
  /// How long a dialog still counts as open after its answer, while the system takes it off the screen: another put up
  /// before that may not appear.
  public static let settling = Duration.milliseconds(500)
  /// How often a waiting merge looks again whether it can be asked. What can be in its way (a photo picker, a menu, a
  /// sheet still closing) is not all told to the app, so it is looked for.
  public static let looking = Duration.milliseconds(500)
  /// How many looks a merge gets to appear in before it counts as not shown.
  public static let looksToAppear = 4

  /// A pull that found the branch of `project` diverged from its upstream, by `ahead` commits of its own and `behind`
  /// new ones, which asks whether to merge.
  public struct Merge: Identifiable, Equatable, Sendable {
    public let id = UUID()
    public let project: String
    public let name: String
    /// The branch the numbers are of; nil where it is not known.
    public let branch: String?
    public let ahead: Int
    public let behind: Int

    public init(project: String, name: String, branch: String?, ahead: Int, behind: Int) {
      self.project = project
      self.name = name
      self.branch = branch
      self.ahead = ahead
      self.behind = behind
    }
  }

  /// The dialogs open now, those still going away among them.
  private var open: Set<UUID> = []
  @ObservationIgnored private var closing: [UUID: Task<Void, Never>] = [:]
  /// The merge asked about last, which its dialog still names as it closes.
  public private(set) var merge: Merge?
  public private(set) var showsMerge = false
  public private(set) var waiting: [Merge] = []
  /// The merges the system once left out, which may never come up.
  private var leftOut: Set<UUID> = []
  /// Whether the merge asked about has been seen on screen.
  @ObservationIgnored private var appeared = false
  @ObservationIgnored private let sleep: @Sendable (Duration) async -> Void

  public init(sleep: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }) {
    self.sleep = sleep
  }

  /// Whether a question is on screen, or still going away.
  public var isAsking: Bool { !open.isEmpty }

  public func opened(_ id: UUID) {
    closing.removeValue(forKey: id)?.cancel()
    open.insert(id)
  }

  public func closed(_ id: UUID) {
    guard open.contains(id), closing[id] == nil else { return }
    closing[id] = Task {
      await sleep(Self.settling)
      guard !Task.isCancelled else { return }
      closing[id] = nil
      open.remove(id)
    }
  }

  // MARK: Merges

  /// Asks about `merge` once nothing else is open. It takes the place of an earlier one of its project still waiting,
  /// and changes nothing while its project's is on screen or `merging`, confirmed and under way.
  public func ask(_ merge: Merge, merging: Bool = false) {
    guard !merging, !(showsMerge && self.merge?.project == merge.project) else { return }
    waiting.removeAll { $0.project == merge.project }
    waiting.append(merge)
  }

  /// Whether a merge waits or is on screen.
  public var hasMerges: Bool { showsMerge || !waiting.isEmpty }

  /// Whether a merge is about to come up, which another thing opening by itself lets go first. One the system left out
  /// before is tried again when it can be, and nothing waits for it.
  public var expectsMerge: Bool { waiting.contains { !leftOut.contains($0.id) } }

  /// Asks about the merges in turn, each once `isFree` says nothing else is up, until none is left or the task is
  /// cancelled. The system can leave out an alert it has no place for, without a word: one that is not `isOnScreen`
  /// soon after it was put up goes back to waiting, so that it is asked later and holds back nothing else meanwhile.
  public func offerMerges(isFree: () -> Bool, isOnScreen: () -> Bool) async {
    var looks = 0
    while hasMerges, !Task.isCancelled {
      if showsMerge {
        if !appeared {
          appeared = isOnScreen()
          looks += 1
          if !appeared, looks > Self.looksToAppear { putBack() }
        }
      } else if !isAsking, isFree() {
        showNextMerge()
        looks = 0
      }
      await sleep(Self.looking)
    }
  }

  private func putBack() {
    guard showsMerge, let merge else { return }
    mergeClosed()
    leftOut.insert(merge.id)
    waiting.insert(merge, at: 0)
  }

  /// Shows the merge that has waited longest, unless a question is open.
  func showNextMerge() {
    guard !isAsking, !waiting.isEmpty else { return }
    let next = waiting.removeFirst()
    merge = next
    showsMerge = true
    appeared = false
    opened(next.id)
  }

  /// The merge on screen was answered or dismissed.
  public func mergeClosed() {
    guard showsMerge, let merge else { return }
    showsMerge = false
    closed(merge.id)
  }

  /// Whether a merge, waiting or on screen, matches `condition`.
  public func hasMerge(where condition: (Merge) -> Bool) -> Bool {
    waiting.contains(where: condition) || (showsMerge && merge.map(condition) == true)
  }

  /// Drops the merges, waiting or on screen, that are `gone`.
  public func dropMerges(where gone: (Merge) -> Bool) {
    waiting.removeAll(where: gone)
    if showsMerge, let merge, gone(merge) { mergeClosed() }
  }
}

extension DeviceClient {
  /// Whether what a pull found still holds: the device is connected, and the project there, on the branch pulled.
  public func holds(_ merge: ScreenQuestions.Merge) -> Bool { state == .connected && store.holds(merge) }
}

extension DeviceStore {
  func holds(_ merge: ScreenQuestions.Merge) -> Bool {
    guard projects[merge.project] != nil else { return false }
    guard let asked = merge.branch, let now = gitStatuses[merge.project]?.branch else { return true }
    return asked == now
  }
}
