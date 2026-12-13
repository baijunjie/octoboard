import Foundation
import OctoboardClient

extension Localizer {
  /// A daemon failure's words, as the desktop's `daemonMessage` words it: the shared message of the variant the code's
  /// rule chooses from its params and the daemon host's operating system, else of its code, else the code's summary
  /// (`DaemonWording.keys`), filled by name from its `params` and the host's words (`hostWord`); else the English
  /// message the daemon sent. A key whose message names a value the failure does not carry is passed over for the
  /// next, since the daemon's English names everything it knows. Each value is shown as the desktop shows it
  /// (`shown`): an `agent` by the provider's label, an account the daemon calls `Default` by the default account's
  /// localized name, a record's id never (the daemon's English, which names the record, stands instead), a count as
  /// the number that picks a plural message's form (elsewhere in the language's digits), a limit or size in the
  /// language's digits, the reason of a failure that nests another (`reason_code`) in that failure's own words, and
  /// every other value isolated in its own direction (`isolated`). With `summaryFirst`, for a screen that shows apart
  /// what the full message would add, a message's summary is tried before it (`DaemonWording.keys`).
  func message(_ error: DaemonError, summaryFirst: Bool = false) -> String {
    worded(error, summaryFirst: summaryFirst, remediesApart: false)
  }

  /// `message` for a screen that shows a failure's remedy line and the system's text apart: by its summary where its
  /// code words it so (`DaemonWording.summarizes`), and a nested failure, its `reason`, by that failure's summary in
  /// turn, so its remedy is not said in the sentence as well as on its own line.
  func summary(_ error: DaemonError) -> String {
    worded(
      error, summaryFirst: DaemonWording.summarizes(error, record: Self.daemonCodes[error.code]), remediesApart: true)
  }

  /// A line the screen shows beside a failure's sentence (a remedy line, the details of a nested failure), the shared
  /// message `key` filled from `failure`'s params as the sentence's values are (`shown`), and from the host's words;
  /// a value the message names but the failure lacks stays as its placeholder, as `shared(_:named:)` leaves it.
  func daemonLine(key: String, failure: DaemonError) -> String {
    let record = Self.daemonCodes[failure.code]
    let names = sharedArgumentNames(key)
    let plural = isPlural(key)
    var values: [String: any CVarArg] = [:]
    for name in names {
      if let value = failure.params[name] { values[name] = shown(name, value, record: record, plural: plural) }
    }
    return shared(key, values: values)
  }

  /// `message` or `summary`: `remediesApart` words a nested failure by its summary.
  private func worded(_ error: DaemonError, summaryFirst: Bool, remediesApart: Bool) -> String {
    if isUncatalogued(error) { return shared(DaemonWording.uncataloguedSummaryKey(error)) }
    let record = Self.daemonCodes[error.code]
    for key in DaemonWording.keys(error, record: record, os: hostOS, summaryFirst: summaryFirst) where hasShared(key) {
      let names = sharedArgumentNames(key)
      guard
        let values = values(
          of: error, record: record, for: names, plural: isPlural(key), remediesApart: remediesApart)
      else { continue }
      return shared(key, values: values)
    }
    return error.message
  }

  /// Whether the app words `error` from its own message rather than showing the daemon's English: never a failure it
  /// has no words for (`isUncatalogued`), which `message` words by a generic sentence.
  func words(_ error: DaemonError) -> Bool {
    !isUncatalogued(error)
      && DaemonWording.keys(error, record: Self.daemonCodes[error.code], os: hostOS).contains(where: hasShared)
  }

  /// Whether the app has no message of its own for `error` (`DaemonWording.isUncatalogued`), so `message` words it by
  /// the generic sentence the desktop opens such a failure with, its English text left to `unwordedText`.
  func isUncatalogued(_ error: DaemonError) -> Bool {
    DaemonWording.isUncatalogued(error, record: Self.daemonCodes[error.code], os: hostOS, has: hasShared)
  }

  /// The daemon's English text that `error`'s words leave out because the app has none for it, for a detail line of
  /// its own (`docs/conventions/error-codes.md`): the failure's own text where the app has no words for it, else the
  /// text of a cause its sentence says only by a generic reason (`DaemonWording.unwordedReason`), at whatever depth of
  /// nesting; nil where the words leave nothing out, or the text is empty.
  func unwordedText(_ error: DaemonError) -> String? {
    let record = { (code: String) in Self.daemonCodes[code] }
    let text: String?
    if isUncatalogued(error) {
      text = error.message
    } else if let reason = DaemonWording.unwordedReason(of: error, record: record, os: hostOS, has: hasShared) {
      text = reason
    } else {
      text = DaemonWording.nestedFailure(of: error, record: record(error.code)).flatMap(unwordedText)
    }
    guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
    return text
  }

  /// The raw text a failure's details show, as the desktop's `rawFailureText` takes it: the system's text a code
  /// carries apart (`detail` of a `detailBlock` code, such as what an agent's CLI said of a failed login), else the
  /// English text its words leave out (`unwordedText`); nil with neither.
  func rawFailureText(_ error: DaemonError) -> String? {
    if Self.daemonCodes[error.code]?.detailBlock == true, let detail = error.params["detail"],
      !detail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    {
      return detail
    }
    return unwordedText(error)
  }

  /// Whether the desktop's alert would treat `error` as unexpected: a failure the app has no words for whose system
  /// text names no cause (`SystemFailureCause.other`), which the alert titles "Unexpected error" and asks to report.
  // TODO(docs/plans/20261213-ios-app-level-with-0.2.1/07b-recovery-guidance-and-issue-report.md):
  // unexpected only for a failure the app has no words for; the desktop also counts a coded failure whose remedy
  // records give none.
  func isUnexpected(_ error: DaemonError) -> Bool {
    isUncatalogued(error) && SystemFailureCause(daemon: error) == .other
  }

  /// The line an alert adds after the sentence of a failure the app has no words for, as the desktop's alert body
  /// does (`ErrorAlertBody`): the remedy for the cause its system text names (`SystemFailureCause.remedyKey`), else the
  /// guidance to report it (`reportGuidance`); nil for any other failure.
  // TODO(docs/plans/20261213-ios-app-level-with-0.2.1/07b-recovery-guidance-and-issue-report.md):
  // guidance, the full-disk and denied-access remedies included, only for a failure the app has no words for.
  func uncataloguedGuidance(_ error: DaemonError, issueURL: String) -> String? {
    guard isUncatalogued(error) else { return nil }
    if let key = SystemFailureCause(daemon: error).remedyKey { return shared(key) }
    return reportGuidance(issueURL: issueURL)
  }

  /// The guidance to report an unexpected failure as an Issue: pointing at the alert's Report issue button
  /// (`issueReportURL`), or, where `issueURL` cannot be opened as a link, naming the address; nil while no address is
  /// known.
  func reportGuidance(issueURL: String) -> String? {
    if Self.reportLink(issueURL) != nil {
      return shared("error.unexpected.prefilledReportGuidance", named: ["report": shared("error.issue.report")])
    }
    return issueURL.isEmpty ? nil : shared("error.unexpected.manualReportGuidance", isolated(issueURL))
  }

  /// Where the alert's Report issue button opens the Issue page for `errors`, the failures an alert says: the address
  /// `issueURL`, where one of them is unexpected (`isUnexpected`); nil otherwise, and where the address is no web link.
  // TODO(docs/plans/20261213-ios-app-level-with-0.2.1/07b-recovery-guidance-and-issue-report.md):
  // the bare address, the page not prefilled with a description of the failures.
  func issueReportURL(_ errors: [DaemonError], issueURL: String) -> URL? {
    errors.contains(where: isUnexpected) ? Self.reportLink(issueURL) : nil
  }

  /// `issueReportURL` for an alert saying one failure.
  func issueReportURL(_ error: DaemonError, issueURL: String) -> URL? {
    issueReportURL([error], issueURL: issueURL)
  }

  /// `address` as a link that can be opened: an http or https URL with a host.
  private static func reportLink(_ address: String) -> URL? {
    guard let url = URL(string: address), let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
      url.host?.isEmpty == false
    else { return nil }
    return url
  }

  /// `error` worded whole for an alert, which has no Details of its own, in the desktop's order: its `message`, the
  /// guidance a failure the app has no words for takes (`uncataloguedGuidance`), the caller's own lines (`adding`: a
  /// hint, a further remedy, the device), then, last, the daemon's English text the message leaves out
  /// (`unwordedText`), each on a line of its own.
  func alertText(_ error: DaemonError, issueURL: String, adding lines: [String] = []) -> String {
    ([message(error), uncataloguedGuidance(error, issueURL: issueURL)] + lines + [unwordedText(error)])
      .compactMap { $0 }.joined(separator: "\n\n")
  }

  /// A request's failure as a sentence alone, for a surface that shows the daemon's text apart (`failureDetail`) or
  /// not at all.
  func failureSentence(_ error: RequestError) -> String {
    switch error {
    case .daemon(let error): message(error)
    case .connectionLost: shared("connection.error.connectionClosed")
    case .notConnected: shared("connection.disconnected")
    }
  }

  /// The daemon's English text a request's failure leaves out of its sentence (`unwordedText`), for the detail line of
  /// a surface the desktop shows with Details; nil with none.
  func failureDetail(_ error: RequestError) -> String? {
    guard case .daemon(let error) = error else { return nil }
    return unwordedText(error)
  }

  /// The values a message naming `names` takes from `error`, shaped for display; nil when one of them is missing.
  private func values(
    of error: DaemonError, record: DaemonCodeRecord?, for names: [String], plural: Bool, remediesApart: Bool
  ) -> [String: any CVarArg]? {
    var values: [String: any CVarArg] = [:]
    for name in names {
      if name == "reason", let nested = DaemonWording.nestedFailure(of: error, record: record) {
        if isUncatalogued(nested) {
          // The generic sentence in the reason's place; the daemon's text is the failure's detail line.
          values[name] = shared(DaemonWording.uncataloguedSummaryKey(nested))
        } else if DaemonWording.hasShellTimeoutDetails(nested) {
          values[name] = remediesApart ? timedOutCause : timedOutReason(nested)
        } else {
          values[name] = remediesApart ? summary(nested) : message(nested)
        }
        continue
      }
      if name == "reason", let code = error.params["reason_code"], hasShared("daemon.trust_reason.\(code)") {
        values[name] = shared("daemon.trust_reason.\(code)", named: error.params)
        continue
      }
      // A trust reason the app has no words for is said generically; its English account is the detail line.
      if name == "reason", DaemonWording.hasUnwordedTrustReason(error, has: hasShared) {
        values[name] = shared(DaemonWording.unexpectedTrustReasonKey)
        continue
      }
      // The timeout a script was stopped at, in the unit that holds it in whole numbers ("10 minutes").
      if name == "timeout", error.code == "script_timed_out",
        let seconds = error.params["timeout_seconds"].flatMap(Int.init),
        seconds >= 0
      {
        values[name] = timeoutWords(seconds)
        continue
      }
      // The window a used-up account reached, worded from its structured params; without them, as a limit of its
      // English `window` name.
      if name == "quota", error.code == "account_quota_exhausted" {
        if let refused = QuotaWording.refusedWindow(error.params, providers: providers) {
          values[name] = windowPhrase(refused.window, naming: refused.naming, windows: refused.windows)
        } else if let window = error.params["window"] {
          values[name] = shared("quota.windowPhrase.named", isolated(window))
        } else {
          return nil
        }
        continue
      }
      // The time left until a used-up account's quota resets, counted from when the message is worded.
      if name == "time", error.code == "account_quota_exhausted",
        let resetsAt = error.params["resets_at"].flatMap(Int.init)
      {
        values[name] = countdown(until: resetsAt, now: nowMilliseconds())
        continue
      }
      // A record's id is shown by the record's name on the desktop, which this sentence cannot look up: the daemon's
      // own words, which name it, stand instead.
      if record?.recordIds.contains(name) == true { return nil }
      if let value = error.params[name] {
        values[name] = shown(name, value, record: record, plural: plural)
      } else if let word = hostWord(name) {
        values[name] = word
      } else {
        return nil
      }
    }
    return values
  }

  /// Why a shell environment capture probably timed out, as a summary words a timed-out capture it nests: what did not
  /// finish is its details.
  private var timedOutCause: String { shared("daemon.\(DaemonWording.shellTimeoutCode).cause") }

  /// A timed-out shell environment capture as the reason of a failure that nests it (the desktop's
  /// `timedOutSnapshotReason`): what did not finish in time and its likely cause, without what the timeout's own
  /// message says the app will not do, which the nesting failure says in its own way.
  private func timedOutReason(_ timeout: DaemonError) -> String {
    let command = daemonLine(
      key: "daemon.\(DaemonWording.shellTimeoutCode).command", failure: DaemonWording.shellTimeoutCommand(timeout))
    return command + shared("common.sentenceSeparator") + timedOutCause
  }

  /// One param as the sentence shows it; `plural` says whether the message has a form per count.
  private func shown(_ name: String, _ value: String, record: DaemonCodeRecord?, plural: Bool) -> any CVarArg {
    if name == "count", let count = Int(value) { return plural ? count : count.formatted(.number.locale(locale)) }
    if DaemonWording.numberParams.contains(name), let number = Int(value) {
      return number.formatted(.number.locale(locale))
    }
    if record?.defaultAccountParams.contains(name) == true, value == DaemonWording.defaultAccountName {
      return shared("settings.accounts.defaultName")
    }
    if name == "agent" { return isolated(providerLabel(value, [])) }
    return isolated(value)
  }

  /// What the generator read of each daemon code from the desktop's `codes.ts` (`DaemonCodes.json`).
  static var daemonCodes: [String: DaemonCodeRecord] { DaemonCodeRecord.bundled }

  /// The title of a failure's alert, in the desktop's order (`errorAlertParts`): the code's own where it has one, the
  /// variant the failure is worded under first (`daemon.<code>.<variant>.alertTitle`, a draft cleared only in part),
  /// then the code's (`alertTitle` in `codes.ts`), unless the caller keeps its own (`keepTitle`, a dialog's submit or
  /// confirmation); else the one the action that failed gave it; else "Unexpected error" for an unexpected failure
  /// (`isUnexpected`), as the desktop titles one, and the generic one for any other.
  func alertTitle(of failure: PresentedError) -> String {
    if !failure.keepTitle, let key = codeTitleKey(failure.error) { return shared(key) }
    return failure.title ?? shared(isUnexpected(failure.error) ? "error.unexpected.title" : "error.title")
  }

  /// The key of the alert title `error`'s code gives it, nil for a code with none.
  private func codeTitleKey(_ error: DaemonError) -> String? {
    let record = Self.daemonCodes[error.code]
    if let variant = record?.variant?.variant(for: error.params, os: hostOS) {
      let key = "daemon.\(error.code).\(variant).alertTitle"
      if hasShared(key) { return key }
    }
    return record?.alertTitle == true ? "daemon.\(error.code).alertTitle" : nil
  }
}
