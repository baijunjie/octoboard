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
    if isUncatalogued(error) { return shared(uncataloguedSummaryKey(error)) }
    // Its summary names no account, while the daemon's text says each and why, so that text stands without a list.
    if error.code == "no_usable_account", unusableAccountRows(error) == nil { return error.message }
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

  /// What a `no_usable_account` passed over, each in the words of why; nil for any other failure and without a list
  /// naming each.
  func unusableAccountRows(_ error: DaemonError) -> [String]? {
    guard error.code == "no_usable_account", let unusable = UnusableAccount.list(error.params["accounts"]) else {
      return nil
    }
    return unusable.map { entry in
      var named = ["agent": entry.agent]
      if let account = entry.account {
        named["account"] =
          account == DaemonWording.defaultAccountName ? shared("settings.accounts.defaultName") : account
      }
      return shared(entry.cause.phraseKey, named: named)
    }
  }

  /// `error` in a few words, for a notification: a `no_usable_account` without its accounts, else `message`.
  func briefMessage(_ error: DaemonError) -> String {
    unusableAccountRows(error) == nil ? message(error) : shared("daemon.no_usable_account.summary")
  }

  /// `error` as a surface with room for a list says it: a `no_usable_account` as its summary, then what it passed over,
  /// one to a line; else `sentence`.
  func listedSentence(_ error: DaemonError) -> String {
    guard let rows = unusableAccountRows(error) else { return sentence(error) }
    return ([briefMessage(error)] + rows).joined(separator: "\n")
  }

  /// The remedy lines under a scheduled task run's reason, as an alert gives them (`guidance`); none for an unexpected
  /// failure, whose guidance to report it belongs to an alert.
  func runGuidance(_ error: DaemonError, signInHint: String? = nil) -> [String] {
    isUnexpected(error) ? [] : guidance(error, issueURL: "", signInHint: signInHint)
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
  /// its own (`docs/standards/error-codes.md`): the failure's own text where the app has no words for it, else the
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

  /// The raw text a failure's Error details show: the system's text a code carries apart (`detail` of a `detailBlock`
  /// code, such as what an agent's CLI said of a failed login), else the English text its words leave out
  /// (`unwordedText`, a nested cause's included); nil with neither. Unlike the desktop's `rawFailureText`
  /// (`rawFailureText` here), it says a worded failure's unworded cause too, which the desktop's details hold apart.
  func detailsText(_ error: DaemonError) -> String? {
    if Self.daemonCodes[error.code]?.detailBlock == true, let detail = error.params["detail"],
      !detail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    {
      return detail
    }
    return unwordedText(error)
  }

  /// How the desktop's alert classifies a failure (`ErrorClassifier`), with the codes' records, the host's operating
  /// system and the shared table.
  var classifier: ErrorClassifier {
    ErrorClassifier(record: { Self.daemonCodes[$0] }, os: hostOS, has: hasShared)
  }

  /// How the desktop's alert treats `error` (`classifyError`): a failure the user can act on, with its remedy, or an
  /// unexpected one; `recovery` is the remedy the surface that failed names for it (`PresentedError.recovery`).
  func classification(_ error: DaemonError, recovery: String? = nil) -> ErrorClassification {
    classifier.classify(error, recovery: recovery)
  }

  /// The remedy a surface writing the application's own data names for its failure
  /// (`ErrorClassifier.appDataRecovery`), as a value the request helpers take.
  var appDataRecovery: @Sendable (DaemonError) -> String? {
    { [self] error in classifier.appDataRecovery(error) }
  }

  /// The shared key of the generic sentence a failure the app has no words for opens with, by how it is classified
  /// (`DaemonWording.uncataloguedSummaryKey`).
  func uncataloguedSummaryKey(_ error: DaemonError) -> String {
    DaemonWording.uncataloguedSummaryKey(classification(error))
  }

  /// Whether the desktop's alert treats `error` as unexpected (`classification`), which it titles "Unexpected error"
  /// and asks to report.
  func isUnexpected(_ error: DaemonError, recovery: String? = nil) -> Bool {
    classification(error, recovery: recovery) == .unexpected
  }

  /// `error`'s sentence (`message`) with the cause the system's text names after it where `error` states only its
  /// cause (`withSystemCause`): a failure's sentence wherever the desktop draws it through `DaemonErrorMessage`.
  func sentence(_ error: DaemonError, summaryFirst: Bool = false) -> String {
    withSystemCause(message(error, summaryFirst: summaryFirst), of: error)
  }

  /// `sentence`, the sentence of `error`, followed by the cause the system's text names where `error` states only its
  /// cause (`ErrorClassifier.namedSystemCause`), as the desktop's `DaemonErrorMessage` draws a sentence, whole or in a
  /// summary.
  func withSystemCause(_ sentence: String, of error: DaemonError) -> String {
    guard let cause = classifier.namedSystemCause(error) else { return sentence }
    return sentence + shared("common.sentenceSeparator") + shared(cause.summaryKey)
  }

  /// The words of the remedy `recovery` (the desktop's `RecoveryGuidance`): a provider's own remedy filled from
  /// `error`'s params as its message is; else `error.recovery.<recovery>`, the controls and literals it names filled as
  /// the desktop's `recoveryParams` fills them. Nil for `none` and for a remedy the shared table has no words for.
  func recoveryText(_ recovery: String, error: DaemonError) -> String? {
    if recovery.hasPrefix("provider.") { return hasShared(recovery) ? daemonLine(key: recovery, failure: error) : nil }
    let key = "error.recovery.\(recovery == "trash" ? "trashRetry" : recovery)"
    guard recovery != "none", hasShared(key) else { return nil }
    return shared(key, values: recoveryValues)
  }

  /// The controls and literals a remedy names (the desktop's `recoveryParams`), each isolated in its own direction.
  private var recoveryValues: [String: any CVarArg] {
    let values = [
      "git": "Git", "pathVar": "PATH", "enter": "Enter", "terminal": shared("common.terminal"),
      "reopen": shared("sidebar.session.reopen"), "viewArchive": shared("sidebar.archive.hubSessions"),
      "newSession": shared("sidebar.focus.newSession"), "retry": shared("connection.retry"),
      "browse": shared("common.browse"), "unlock": shared("sidebar.session.unlock"),
      "changeModel": shared("sidebar.session.changeModel"),
      "shareDefaultConfig": shared("settings.accounts.sharing.label"),
      "accountsPath": pathText([shared("settings.title"), shared("settings.section.accounts")]),
      "worktreeList": "git worktree list", "branchList": "git branch",
    ]
    return values.mapValues { isolated($0) }
  }

  /// The lines an alert adds after a failure's sentence, as the desktop's alert body does (`ErrorAlertBody`): for an
  /// unexpected failure, the guidance to report it (`reportGuidance`); for one the user can act on, its remedy
  /// (`recoveryText`), unless its sentence already carries its remedy line (`DaemonWording.remedy`) or it has none, a
  /// provider's own way to log in (`signInHint`) standing in for the advice to log in; then the remedy that goes with
  /// the failure's own as well (`ErrorClassifier.additionalRecovery`). `recovery` is the remedy the surface names.
  func guidance(_ error: DaemonError, issueURL: String, signInHint: String? = nil, recovery explicit: String? = nil)
    -> [String]
  {
    let classification = classification(error, recovery: explicit)
    var lines: [String?] = []
    switch classification {
    case .unexpected:
      lines.append(reportGuidance(issueURL: issueURL))
    case .actionable(let recovery):
      // The desktop's `remedyInBody` (`hasErrorRemedy` of the default body): whether the message already says a remedy
      // line. `DaemonWording.remedy` finds the same line the message draws (the code's own, a nested failure's that
      // stands for it, the shell timeout's), which `message` includes whenever it is found, as every alert here draws
      // the default body.
      let inBody =
        DaemonWording.remedy(of: error, record: { Self.daemonCodes[$0] }, os: hostOS, has: hasShared) != nil
      if !inBody {
        lines.append(
          recovery == "accountNotSignedIn" && signInHint != nil ? signInHint : recoveryText(recovery, error: error))
      }
    }
    if ErrorRemedy.needsHostAccounts(classification.recovery), signInHint == nil {
      lines.append(app("accounts.configureOnHost"))
    }
    if let also = classifier.additionalRecovery(error), also != classification.recovery {
      lines.append(recoveryText(also, error: error))
    }
    return lines.compactMap { $0 }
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

  /// Where the alert's Report issue button opens the Issue page for `errors`, the failures an alert says, where one of
  /// them is unexpected (`isUnexpected`): `info`'s Issue address prefilled with a description of them and of where
  /// they happened on `device`, from which the user's personal information is removed (`IssueReport`), as the
  /// desktop's `useIssueReport` prefills it; the bare address where a prefilled one is no link. Nil where none is
  /// unexpected, and where the address is no web link. `recovery` is the remedy the surface names, which an alert of
  /// one failure carries.
  @MainActor func issueReportURL(
    _ errors: [DaemonError], info: AppInfo, device: DeviceClient?, recovery: String? = nil
  ) -> URL? {
    let classified = errors.map { (error: $0, classification: classification($0, recovery: recovery)) }
    guard classified.contains(where: { $0.classification == .unexpected }), let bare = Self.reportLink(info.issueURL)
    else { return nil }
    let failures = classified.map { error, classification in
      IssueReport.Failure(
        classification: classification, code: error.code, paramKeys: Array(error.params.keys),
        rawText: rawFailureText(error))
    }
    let context = IssueReport.Context(
      names: device.map { IssueReport.recordNames($0.store) } ?? [], homeDir: device?.store.homeDir)
    let address = IssueReport.url(
      info.issueURL, failures: failures, environment: issueEnvironment(info: info, device: device), context: context,
      appName: info.name)
    return URL(string: address) ?? bare
  }

  /// `issueReportURL` for an alert saying one failure.
  @MainActor func issueReportURL(
    _ error: DaemonError, info: AppInfo, device: DeviceClient?, recovery: String? = nil
  ) -> URL? {
    issueReportURL([error], info: info, device: device, recovery: recovery)
  }

  /// The raw text of a failure, as the desktop's `rawFailureText` takes it (the text an Issue report quotes): the
  /// system's text a code carries apart (`detail` of a `detailBlock` code), else the daemon's text of a failure the app
  /// has no words for, without its direction isolates; nil with neither.
  func rawFailureText(_ error: DaemonError) -> String? {
    let raw: String?
    if Self.daemonCodes[error.code]?.detailBlock == true, let detail = error.params["detail"], !detail.isEmpty {
      raw = detail
    } else {
      raw = isUncatalogued(error) ? error.message : nil
    }
    return raw.map { text in String(text.unicodeScalars.filter { !(0x2066...0x2069).contains($0.value) }) }
  }

  /// What an Issue report says of where a failure happened: the app's version, the release of `device`'s daemon, that
  /// it is the iOS app and on which system, the daemon host's operating system, and the interface language's tag.
  @MainActor private func issueEnvironment(info: AppInfo, device: DeviceClient?) -> IssueReport.Environment {
    let version = ProcessInfo.processInfo.operatingSystemVersion
    let numbers =
      [version.majorVersion, version.minorVersion] + (version.patchVersion == 0 ? [] : [version.patchVersion])
    #if os(iOS)
      let system = "iOS"
    #else
      let system = "macOS"
    #endif
    return IssueReport.Environment(
      version: info.version, daemonVersion: device?.daemon?.daemonVersion, platform: "iOS app",
      os: "\(system) \(numbers.map(String.init).joined(separator: "."))", daemonHost: host?.os.rawValue,
      language: Self.languageTag(language))
  }

  /// The UI's tag of Apple's localization identifier, the reverse of `appleLocalization`.
  static func languageTag(_ localization: String) -> String {
    switch localization {
    case "zh-Hans": "zh-CN"
    case "zh-Hant": "zh-TW"
    default: localization
    }
  }

  /// `address` as a link that can be opened: an http or https URL with a host.
  private static func reportLink(_ address: String) -> URL? {
    guard let url = URL(string: address), let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
      url.host?.isEmpty == false
    else { return nil }
    return url
  }

  /// `error` worded whole for an alert, which has no Details of its own, in the desktop's order: its `message` (a
  /// `no_usable_account` listed, `listedSentence`), after which a failure that states only its cause names the cause the system's text gives (`withSystemCause`), the
  /// guidance the alert adds (`guidance`, with `signInHint` and the surface's `recovery`), the caller's own lines
  /// (`adding`: a further remedy, the device), then, last, the daemon's English text the message leaves out
  /// (`unwordedText`), each on a line of its own.
  func alertText(
    _ error: DaemonError, issueURL: String, signInHint: String? = nil, recovery: String? = nil,
    adding lines: [String] = []
  ) -> String {
    let sentence = listedSentence(error)
    let guidance = guidance(error, issueURL: issueURL, signInHint: signInHint, recovery: recovery)
    return ([sentence] + guidance + lines + [unwordedText(error)]).compactMap { $0 }.joined(separator: "\n\n")
  }

  /// A request's failure as a sentence alone, for a surface that shows the daemon's text apart (`failureDetail`) or
  /// not at all, with the cause the system's text names after a sentence that states only its cause
  /// (`withSystemCause`), as the desktop's `DaemonErrorMessage` draws every failure's sentence.
  func failureSentence(_ error: RequestError) -> String {
    switch error {
    case .daemon(let error): sentence(error)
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
    // A decimal can match the variant rule yet overflow the integer argument required by the plural format.
    if plural, error.params["count"].flatMap(Int.init) == nil { return nil }
    var values: [String: any CVarArg] = [:]
    for name in names {
      if name == "reason", let nested = DaemonWording.nestedFailure(of: error, record: record) {
        if isUncatalogued(nested) {
          // The generic sentence in the reason's place; the daemon's text is the failure's detail line.
          values[name] = shared(uncataloguedSummaryKey(nested))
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
      // The accounts a session found none of usable (`unusableAccountRows`), listed as the language lists phrases;
      // without a list naming each, the daemon's own words stand.
      if name == "accounts", error.code == "no_usable_account" {
        guard let rows = unusableAccountRows(error) else { return nil }
        values[name] = phrases(rows)
        continue
      }
      // The time left until a used-up account's quota resets, counted from when the message is worded.
      if name == "time", error.code == "account_quota_exhausted",
        let resetsAt = error.params["resets_at"].flatMap(Int.init)
      {
        values[name] = countdown(until: resetsAt, now: nowMilliseconds())
        continue
      }
      // Only the banner knows its session's title. Never substitute a raw record id for a missing name.
      if record?.recordIds.contains(name) == true {
        guard name == "session", let namedSession, namedSession.id == error.params[name] else { return nil }
        values[name] = isolated(namedSession.title)
        continue
      }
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
    return failure.title
      ?? shared(isUnexpected(failure.error, recovery: failure.recovery) ? "error.unexpected.title" : "error.title")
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
