import Foundation
import Observation
import OctoboardProtocol

/// One device's terminals: a `TerminalStream` per target (a session or a shell terminal), kept while the views that
/// show them come and go, each session's composer, and the notices the
/// daemon addresses to a session's messages, which the composer shows in place. A notice about a session that shows no
/// composer (an archived one, or an interrupted one on a daemon without the queue) is shown as the desktop shows every
/// session notice instead, so it is not lost: a failure (an archived session's dropped queued message) or a notice to
/// acknowledge as an alert, any other as a toast.
@MainActor
@Observable
public final class DeviceTerminals {
  @ObservationIgnored public let client: DeviceClient
  @ObservationIgnored private var streams: [String: TerminalStream] = [:]
  @ObservationIgnored private var composers: [String: SessionComposer] = [:]
  /// The upload slots of the device's connection, which the daemon counts per connection, shared by its composers.
  @ObservationIgnored public let uploadSlots = UploadSlots()
  /// The items of the sessions' banners, and those this app dismissed, of every session of the device.
  @ObservationIgnored public let standingNotices = StandingNotices()
  /// The items of the sessions' banners assistive technology has heard, of every session of the device.
  @ObservationIgnored public let standingNoticeArrivals = StandingNoticeArrivals()

  /// What wording and routing each daemon code needs (`DaemonCodeRecord`): which notices are raised as alerts,
  /// as failures or as warnings to acknowledge, and which hand back text the user wrote.
  @ObservationIgnored private let codeRecords: [String: DaemonCodeRecord]

  private static let registry = PerDevice { DeviceTerminals(client: $0) }

  /// The terminals of `client`'s device, made on first use and kept until the device is removed.
  public static func of(_ client: DeviceClient) -> DeviceTerminals { registry.of(client) }

  public init(client: DeviceClient, codeRecords: [String: DaemonCodeRecord] = DaemonCodeRecord.bundled) {
    self.client = client
    self.codeRecords = codeRecords
    // Kept as long as the device's client: the observer goes with it.
    client.addObserver { [weak self] event in self?.handle(event) }
  }

  /// The stream of `target`, made on first use.
  public func stream(_ target: String) -> TerminalStream {
    if let stream = streams[target] { return stream }
    let stream = TerminalStream(target: target, link: client.link)
    let client = client
    stream.pathLinks = TerminalPathLinks(
      probe: { paths in try await client.probePathLinks(paths, of: target) },
      windows: { client.store.hostPaths.windows })
    streams[target] = stream
    return stream
  }

  /// The composer of `session`, made on first use.
  public func composer(_ session: String) -> SessionComposer {
    if let composer = composers[session] { return composer }
    let composer = SessionComposer(session: session, slots: uploadSlots)
    composers[session] = composer
    return composer
  }

  /// The composer that text from elsewhere (Quote, Add as context) goes into: that of `session`, the one the screen
  /// shows, where it shows a composer and, for a `project`'s files, belongs to that project; nil otherwise.
  public func inputComposer(_ session: String?, project: String? = nil) -> SessionComposer? {
    guard let session, showsComposer(session) else { return nil }
    if let project, client.store.sessions[session]?.projectId != project { return nil }
    return composer(session)
  }

  /// Drops the stream of a target that is gone (a deleted session, a closed shell terminal).
  public func forget(_ target: String) {
    streams.removeValue(forKey: target)?.detach()
    composers.removeValue(forKey: target)?.discard()
  }

  /// Whether the session `id` shows a composer, as the device's store holds it.
  private func showsComposer(_ id: String) -> Bool {
    guard let session = client.store.sessions[id] else { return false }
    return SessionStatuses.offersComposer(session, queueOffered: client.store.queueOffered)
  }

  /// Codes the daemon takes back when the message turns out to have been sent. The composer's line goes with the
  /// withdrawal, while an alert would stay and invite sending the message again.
  private static let withdrawnOnceSent: Set<String> = ["message_not_delivered", "message_not_taken"]

  /// Whether a session notice is shown as an alert where it has no place of its own, as the desktop shows it: a failure,
  /// or a warning to acknowledge.
  private static func isAlert(_ notice: DaemonError, record: DaemonCodeRecord) -> Bool {
    record.failureNotice || record.isAcknowledged(notice.params)
  }

  /// Whether `notice` hands back text the user would otherwise lose, which only the alert shows and copies. A message
  /// back in its queue (`queue: "back"`) is kept on its row.
  private static func handsBackText(_ notice: DaemonError, record: DaemonCodeRecord) -> Bool {
    isAlert(notice, record: record) && record.detailLabel && notice.params["queue"] != "back"
      && !withdrawnOnceSent.contains(notice.code)
  }

  /// Raises a notice as an alert, with the text it hands back to copy.
  private func alert(_ notice: DaemonError, record: DaemonCodeRecord, session: String) {
    client.report(notice, title: nil, content: record.detailLabel ? notice.params["detail"] : nil, session: session)
  }

  /// The messages of `queue` delivery has.
  private static func delivered(_ queue: [ControlOutput.QueuedMessage]) -> Set<String> {
    Set(queue.filter { $0.state == .sending }.map(\.id))
  }

  /// Forgets, dismissed or heard, the queue's messages whose wait on the input box is over.
  private func forgetWaits(where isOver: (String, String) -> Bool) {
    standingNotices.forgetWaits(where: isOver)
    standingNoticeArrivals.forgetWaits(where: isOver)
  }

  func handle(_ event: ControlOutput.Event) {
    switch event {
    case .snapshot(let snapshot):
      // A fresh snapshot is a chance to recover a terminal that gave up.
      for stream in streams.values { stream.retryIfGivenUp() }
      for (session, composer) in composers {
        composer.queueChanged(snapshot.messageQueues?.first { $0.session == session }?.messages ?? [])
      }
      let delivered = Dictionary(
        (snapshot.messageQueues ?? []).map { ($0.session, Self.delivered($0.messages)) },
        uniquingKeysWith: { _, last in last })
      forgetWaits { session, message in delivered[session]?.contains(message) != true }
    case .sessionMessageQueue(let queue):
      composers[queue.session]?.queueChanged(queue.messages)
      let delivered = Self.delivered(queue.messages)
      forgetWaits { session, message in session == queue.session && !delivered.contains(message) }
    case .sessionNotice(let notice):
      // A standing notice is drawn from the session's record as its banner, the same for an app that connects later.
      guard notice.standing != true else { return }
      let error = DaemonError(code: notice.code, params: notice.params, message: notice.message)
      let record = codeRecords[notice.code]
      if !showsComposer(notice.session) {
        // No composer to show it in (the session was archived, which the daemon publishes before the notices it
        // sends with it, or it shows none on this daemon).
        if let record, Self.isAlert(error, record: record) {
          alert(error, record: record, session: notice.session)
        } else {
          client.showNotice(error, session: notice.session)
        }
        return
      }
      if let record, Self.handsBackText(error, record: record) {
        alert(error, record: record, session: notice.session)
        return
      }
      composer(notice.session).noticed(notice)
    case .sessionNoticeWithdrawn(let withdrawn):
      composers[withdrawn.session]?.withdrawn(code: withdrawn.code)
    case .sessionDeleted(let deleted):
      forget(deleted.session)
      standingNotices.forget(session: deleted.session)
      standingNoticeArrivals.forget(session: deleted.session)
    case .shellTerminalDeleted(let deleted):
      forget(deleted.shellTerminal)
    default:
      break
    }
  }
}
