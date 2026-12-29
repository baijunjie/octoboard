import Foundation
import Observation
import OctoboardProtocol

/// What tells one standing notice of a session from every other (the UI's `standingNoticeKey`): its session, code,
/// `detail` param and the time it was raised. A notice raised again, by a later launch or with a new reading, has a new
/// time, so a dismissal of the earlier one does not hide it.
public struct StandingNoticeKey: Hashable, Sendable {
  public var session: String
  public var code: String
  public var detail: String?
  public var at: Int

  public init(session: String, notice: ControlOutput.StandingNotice) {
    self.session = session
    code = notice.code
    detail = notice.at < 0 ? nil : notice.params["detail"]
    at = notice.at
  }
}

/// A session's banner combines waiting messages, the composer's send refusal and notices, and
/// the record's standing notices. Dismissals stay in this app. The composer owns its own warnings,
/// while the other items can return on reconnect and need dismissal keys for the app's lifetime.
@MainActor
@Observable
public final class StandingNotices {
  private(set) var dismissed: Set<BannerItemKey> = []

  public init() {}

  /// Waiting messages in write order, then the last refusal, composer notices and standing notices,
  /// newest first in each group. When each wait is known, omit its legacy notice.
  public func shown(
    _ session: ControlOutput.Session, waiting: [WaitingMessage] = [], waitsTold: Bool = false,
    composer: SessionComposer? = nil
  )
    -> [BannerItem]
  {
    guard session.status != .archived else { return [] }
    let waits = waiting.enumerated().map { index, message in
      BannerItem.wait(message, sendsOthers: waiting[..<index].contains { $0.wait.reason != .sending })
    }
    let notices = (session.standingNotices ?? []).reversed().filter {
      !(waitsTold && $0.code == "message_waits_on_input")
    }
    let local = composer?.session == session.id ? composer?.bannerItems ?? [] : []
    let visible = notices.map(BannerItem.notice).filter { !dismissed.contains($0.key(in: session.id)) }
    return waits.filter { !dismissed.contains($0.key(in: session.id)) } + local + visible
  }

  /// Hides `items` of `session` in this app.
  public func dismiss(_ items: [BannerItem], of session: String, composer: SessionComposer? = nil) {
    let keys = Set(items.map { $0.key(in: session) })
    let local = keys.filter(\.isComposerNotice)
    dismissed.formUnion(keys.subtracting(local))
    if composer?.session == session { composer?.dismissBannerItems(local) }
  }

  /// Forgets the dismissals of the queue's messages whose wait is over (`isOver`, by session and message): one sent
  /// again that waits again is a new item, though its id is the same.
  func forgetWaits(where isOver: (String, String) -> Bool) {
    let kept = dismissed.withoutWaits(where: isOver)
    if kept.count < dismissed.count { dismissed = kept }
  }

  /// Forgets the dismissals of a session that is gone.
  func forget(session: String) {
    dismissed = dismissed.filter { $0.session != session }
  }
}

extension Set<BannerItemKey> {
  /// The keys but those of the queue's messages for which `isOver` holds.
  func withoutWaits(where isOver: (String, String) -> Bool) -> Self {
    filter { if case .queued(let session, let message) = $0 { !isOver(session, message) } else { true } }
  }
}

/// A standing notice in the app's words (the UI's `daemonMessage` for the standing codes): the notice worded as any
/// daemon failure is (`Words.failure`, the screens' `Localizer.message`), from its code, the variant its `cause`
/// selects and its params, its nested `reason` in that failure's own words (by the generic sentence for a failure the
/// app has no words for) and an account the daemon calls `Default` by its localized name; a notice of a code the app
/// has no words for is the daemon's own English text, as the desktop's banner shows it.
public enum StandingNoticeText {
  /// How the text looks things up: `failure` words a daemon failure (its code, params and English text) whole,
  /// `summary` words it for a screen that shows its remedy and details apart (the screens' `Localizer.summary`), and
  /// `words` says whether the app words a failure itself rather than showing the daemon's English.
  public struct Words: Sendable {
    public var failure: @Sendable (DaemonError) -> String
    public var summary: @Sendable (DaemonError) -> String
    public var words: @Sendable (DaemonError) -> Bool

    public init(
      failure: @escaping @Sendable (DaemonError) -> String, summary: @escaping @Sendable (DaemonError) -> String,
      words: @escaping @Sendable (DaemonError) -> Bool
    ) {
      self.failure = failure
      self.summary = summary
      self.words = words
    }
  }

  /// The notice as a daemon failure, as it is worded.
  public static func failure(_ notice: ControlOutput.StandingNotice) -> DaemonError {
    DaemonError(code: notice.code, params: notice.params, message: notice.message)
  }

  /// Whether the app words `notice` itself; one it does not is the daemon's English text, in that text's own
  /// direction.
  public static func isWorded(_ notice: ControlOutput.StandingNotice, _ words: Words) -> Bool {
    words.words(failure(notice))
  }

  /// `notice`'s whole sentence, its remedy and details included, as it is announced on arrival; the daemon's English
  /// text for a notice the app does not word.
  public static func sentence(_ notice: ControlOutput.StandingNotice, _ words: Words) -> String {
    isWorded(notice, words) ? words.failure(failure(notice)) : notice.message
  }

  /// `notice`'s summary, as the banner's line and the head of its entry in the list show it: the sentence without its
  /// remedy or details, a failure it nests worded by that failure's summary. A code the app has no words for is the
  /// daemon's English text, as in `sentence`.
  public static func summary(_ notice: ControlOutput.StandingNotice, _ words: Words) -> String {
    isWorded(notice, words) ? words.summary(failure(notice)) : sentence(notice, words)
  }

  /// Multiple items, waiting messages, composer warnings and automatic switches always have a list.
  /// For other notices it opens only when there is more to show than the summary.
  public static func offersList(
    _ items: [BannerItem], _ words: Words,
    parts: (ControlOutput.StandingNotice) -> StandingNoticeParts,
    unworded: (ControlOutput.StandingNotice) -> String? = { _ in nil }
  ) -> Bool {
    guard let first = items.first else { return false }
    guard items.count == 1, case .notice(let notice) = first else { return true }
    // A session title and a send failure can each run to several screens. Keep the full text
    // reachable in the scrolling list without consuming the space for the terminal and keyboard.
    if notice.at < 0 || notice.code == "account_switched_automatically" { return true }
    guard isWorded(notice, words) else { return false }
    return notice.skipped?.isEmpty == false || !parts(notice).isEmpty || details(notice) != nil
      || unworded(notice) != nil
  }

  /// The diagnostic details `notice` carries beside its sentence (what the agent wrote, a path), shown as a failure's
  /// details are; nil with none.
  public static func details(_ notice: ControlOutput.StandingNotice) -> String? {
    guard let detail = notice.params["detail"]?.trimmingCharacters(in: .whitespacesAndNewlines), !detail.isEmpty
    else { return nil }
    return detail
  }
}

/// What a standing notice's entry in the banner's list shows beside its summary and details, as the desktop's
/// `StandingNoticeEntry` lays a failure out (`FailureBody`): the remedy line its code words (`DaemonWording.remedy`:
/// the code's own, else the remedy of the failure it nests where that stands for it), the failure it nests (where its
/// sentence does not already carry it as its `reason`), its own further explanation, and the nested failure's
/// details. Only text: no remedy acts on the daemon's machine here.
public struct StandingNoticeParts: Equatable, Sendable {
  /// A line in the shared table's words: its key and the failure whose params fill it by name, shaped as the
  /// failure's sentence shapes them (its code's record says which name an account, say).
  public struct Line: Equatable, Sendable {
    public var key: String
    public var failure: DaemonError

    public init(key: String, failure: DaemonError) {
      self.key = key
      self.failure = failure
    }
  }

  /// The remedy line, filled from the failure it belongs to.
  public var remedy: Line?
  /// The failure the notice nests (`DaemonWording.nestedFailure`), when the sentence does not already say it.
  public var nested: DaemonError?
  /// The notice's further explanation, which its summary leaves out (`DaemonWording.detailsKey`).
  public var ownDetails: Line?
  /// The nested failure's details, as the desktop's entry shows them after its remedy: the command a shell-environment
  /// timeout did not finish, or the further explanation the shared table has for its message (`<key>.details`).
  public var nestedDetails: Line?

  /// Whether the entry shows nothing beside its summary but, perhaps, the notice's own details.
  public var isEmpty: Bool { remedy == nil && nested == nil && ownDetails == nil && nestedDetails == nil }

  /// The parts of `notice`, given each code's record (`record`), the host's operating system a variant is chosen for,
  /// what the shared table has (`has`) and the argument names of its sentence's key (`sentenceArguments`).
  public init(
    _ notice: ControlOutput.StandingNotice, record: (String) -> DaemonCodeRecord?, os: String = DaemonWording.defaultOS,
    has: (String) -> Bool, sentenceArguments: [String]
  ) {
    let failure = StandingNoticeText.failure(notice)
    remedy = DaemonWording.remedy(of: failure, record: record, os: os, has: has).map {
      Line(key: $0.key, failure: $0.failure)
    }
    ownDetails = DaemonWording.detailsKey(failure, record: record(notice.code), os: os, has: has).map {
      Line(key: $0, failure: failure)
    }
    guard let inner = DaemonWording.nestedFailure(of: failure, record: record(notice.code)) else { return }
    if !sentenceArguments.contains("reason") { nested = inner }
    if DaemonWording.hasShellTimeoutDetails(inner) {
      nestedDetails = Line(
        key: "daemon.\(DaemonWording.shellTimeoutCode).command", failure: DaemonWording.shellTimeoutCommand(inner))
    } else {
      nestedDetails = DaemonWording.detailsKey(inner, record: record(inner.code), os: os, has: has).map {
        Line(key: $0, failure: inner)
      }
    }
  }
}
