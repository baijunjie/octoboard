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
    detail = notice.params["detail"]
    at = notice.at
  }
}

/// The standing notices a session's banner shows (`docs/product/standing-session-notices.md`): those on its record
/// (`Session.standing_notices`) that the user has not dismissed in this app, in the order the daemon raised them (the
/// newest last). A dismissal is the app's own, held for as long as the app runs and sent nowhere: another window keeps
/// showing the notice, and so does this app after a restart. Archived sessions show none: their history covers the
/// terminal.
@MainActor
@Observable
public final class StandingNotices {
  private(set) var dismissed: Set<StandingNoticeKey> = []

  public init() {}

  /// The notices `session`'s banner shows, oldest first.
  public func shown(_ session: ControlOutput.Session) -> [ControlOutput.StandingNotice] {
    guard session.status != .archived, let notices = session.standingNotices, !notices.isEmpty else { return [] }
    return notices.filter { !dismissed.contains(StandingNoticeKey(session: session.id, notice: $0)) }
  }

  /// Hides `notice` of `session` in this app.
  public func dismiss(_ notice: ControlOutput.StandingNotice, of session: String) {
    dismissed.insert(StandingNoticeKey(session: session, notice: notice))
  }

  /// Forgets the dismissals of a session that is gone.
  func forget(session: String) {
    dismissed = dismissed.filter { $0.session != session }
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

  /// Whether the banner offers the list of `notices` (oldest first): always while there are several (All notices),
  /// and for a lone notice (Details) only where its entry holds more than the summary the banner's line already shows,
  /// a remedy line, a failure it nests or details (`parts` gives its parts, and `unworded` the daemon's English text of
  /// a cause its sentence says only by a generic reason). A code with no words here is its text alone.
  public static func offersList(
    _ notices: [ControlOutput.StandingNotice], _ words: Words,
    parts: (ControlOutput.StandingNotice) -> StandingNoticeParts,
    unworded: (ControlOutput.StandingNotice) -> String? = { _ in nil }
  ) -> Bool {
    guard let newest = notices.last else { return false }
    if notices.count > 1 { return true }
    guard isWorded(newest, words) else { return false }
    return !parts(newest).isEmpty || details(newest) != nil || unworded(newest) != nil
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
/// sentence does not already carry it as its `reason`), and that failure's details. Only text: no remedy acts on the
/// daemon's machine here.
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
  /// The nested failure's details, as the desktop's entry shows them after its remedy: the command a shell-environment
  /// timeout did not finish, or the further explanation the shared table has for its message (`<key>.details`).
  public var nestedDetails: Line?

  /// Whether the entry shows nothing beside its summary but, perhaps, the notice's own details.
  public var isEmpty: Bool { remedy == nil && nested == nil && nestedDetails == nil }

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
    guard let inner = DaemonWording.nestedFailure(of: failure, record: record(notice.code)) else { return }
    if !sentenceArguments.contains("reason") { nested = inner }
    if DaemonWording.hasShellTimeoutDetails(inner) {
      nestedDetails = Line(
        key: "daemon.\(DaemonWording.shellTimeoutCode).command", failure: DaemonWording.shellTimeoutCommand(inner))
    } else {
      // The message's key and the code's own, without the summary the keys end with.
      let keys = DaemonWording.keys(inner, record: record(inner.code), os: os).dropLast()
      nestedDetails = keys.map { "\($0).details" }.first(where: has).map { Line(key: $0, failure: inner) }
    }
  }
}
