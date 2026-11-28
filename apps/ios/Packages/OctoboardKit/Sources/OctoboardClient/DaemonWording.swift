import Foundation

/// What wording a daemon code needs beyond its message, as the generator reads it from the desktop UI's
/// `errors/codes.ts` into `DaemonCodes.json`.
public struct DaemonCodeRecord: Decodable, Equatable, Sendable {
  /// The rule choosing the code's message variant (`daemon.<code>.<variant>`), nil for a code with none.
  public var variant: DaemonVariantRule?
  /// The params that name an account, which show the default account by its localized name.
  public var defaultAccountParams: [String]
  /// Whether the code's `reason_code` names a failure whose own words are its `reason`.
  public var nested: Bool
  /// Whether the nested failure's remedy line stands for the code's own (`nested: "failureAndRemedy"` in `codes.ts`).
  public var failureAndRemedy: Bool
  /// Whether the code has a remedy line of its own (`<message key>.recovery`).
  public var recoveryLine: Bool
  /// Whether a failure of the code is always worded by its summary where its details are shown apart: they
  /// (`<message key>.details`) hold part of what its message says (`detailsApart`).
  public var detailsApart: Bool
  /// Whether a failure of the code that carries the system's text (`detail`), shown apart, is worded by its summary
  /// (`detailBlock` in `codes.ts`, unless `summaryForDetail` is false).
  public var summaryForDetail: Bool
  /// Whether the failure's `detail` is the system's text, which its details show (`detailBlock` in `codes.ts`).
  public var detailBlock: Bool
  /// Command output whose final lines explain the failure.
  public var detailFromEnd: Bool
  /// The params that hold a record's id, which the desktop shows by the record's name.
  public var recordIds: [String]
  /// Whether a session notice of the code is a failure, which the desktop shows as an error alert (`failureNotice`).
  public var failureNotice: Bool
  /// Whether the code has an alert title of its own (`daemon.<code>.alertTitle`), which wins over the caller's unless
  /// the caller keeps its own (`PresentedError.keepTitle`, a dialog's submit or confirmation).
  public var alertTitle: Bool
  /// Whether the failure's `detail` is text the user wrote, handed back under the label `daemon.<code>.detailLabel`.
  public var detailLabel: Bool
  /// The remedy the desktop's alert gives a failure of the code (`recovery` in `codes.ts`, read by `classifyError`):
  /// worded by `error.recovery.<recovery>`, or by a provider's own `provider.<id>.<code>.remedy`; `none` for a code
  /// whose sentence is all there is to it; nil for a code with none.
  public var recovery: String?
  /// Whether the code states only its cause, with no remedy, after which the alert names the cause the system's text
  /// gives (`causeOnly`).
  public var causeOnly: Bool
  /// Whether a session notice of the code is no failure but a notice to acknowledge (`acknowledgedNotice`).
  public var acknowledgedNotice: Bool
  /// The message variants that are notices to acknowledge where the code itself is a failure (`variants` in
  /// `codes.ts`).
  public var acknowledgedVariants: [String]
  /// Whether the code says a file or folder is gone, which an action on the project's files finds again there
  /// (`hostPathGone`, read by `ErrorClassifier.hostPathRecovery`).
  public var hostPathGone: Bool

  public init(
    variant: DaemonVariantRule? = nil, defaultAccountParams: [String] = [], nested: Bool = false,
    failureAndRemedy: Bool = false, recoveryLine: Bool = false, detailsApart: Bool = false,
    summaryForDetail: Bool = false, detailBlock: Bool = false, detailFromEnd: Bool = false,
    recordIds: [String] = [], failureNotice: Bool = false, alertTitle: Bool = false, detailLabel: Bool = false,
    recovery: String? = nil, causeOnly: Bool = false, acknowledgedNotice: Bool = false,
    acknowledgedVariants: [String] = [], hostPathGone: Bool = false
  ) {
    self.variant = variant
    self.defaultAccountParams = defaultAccountParams
    self.nested = nested
    self.failureAndRemedy = failureAndRemedy
    self.recoveryLine = recoveryLine
    self.detailsApart = detailsApart
    self.summaryForDetail = summaryForDetail
    self.detailBlock = detailBlock
    self.detailFromEnd = detailFromEnd
    self.recordIds = recordIds
    self.failureNotice = failureNotice
    self.alertTitle = alertTitle
    self.detailLabel = detailLabel
    self.recovery = recovery
    self.causeOnly = causeOnly
    self.acknowledgedNotice = acknowledgedNotice
    self.acknowledgedVariants = acknowledgedVariants
    self.hostPathGone = hostPathGone
  }

  enum CodingKeys: String, CodingKey {
    case variant, defaultAccountParams, nested, failureAndRemedy, recoveryLine, summaryForDetail, recordIds
    case failureNotice, alertTitle, detailLabel, detailsApart, detailBlock, detailFromEnd
    case recovery, causeOnly, acknowledgedNotice, acknowledgedVariants, hostPathGone
  }

  /// Whether a notice or refusal of the code with `params` is one to acknowledge, a warning rather than a failure (the
  /// desktop's `isAcknowledgedNotice`): it says that nothing certainly failed or was lost.
  public func isAcknowledged(_ params: [String: String], os: String = DaemonWording.defaultOS) -> Bool {
    if acknowledgedNotice { return true }
    guard !acknowledgedVariants.isEmpty, let chosen = variant?.variant(for: params, os: os) else { return false }
    return acknowledgedVariants.contains(chosen)
  }

  /// What the generator read of each daemon code from the desktop's `codes.ts`, as the app's bundle holds it
  /// (`DaemonCodes.json`); none where the bundle has no such file (the package's tests).
  public static let bundled: [String: DaemonCodeRecord] = {
    guard let url = Bundle.main.url(forResource: "DaemonCodes", withExtension: "json"),
      let data = try? Data(contentsOf: url),
      let records = try? JSONDecoder().decode([String: DaemonCodeRecord].self, from: data)
    else { return [:] }
    return records
  }()

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    variant = try container.decodeIfPresent(DaemonVariantRule.self, forKey: .variant)
    defaultAccountParams = try container.decodeIfPresent([String].self, forKey: .defaultAccountParams) ?? []
    nested = try container.decodeIfPresent(Bool.self, forKey: .nested) ?? false
    failureAndRemedy = try container.decodeIfPresent(Bool.self, forKey: .failureAndRemedy) ?? false
    recoveryLine = try container.decodeIfPresent(Bool.self, forKey: .recoveryLine) ?? false
    detailsApart = try container.decodeIfPresent(Bool.self, forKey: .detailsApart) ?? false
    summaryForDetail = try container.decodeIfPresent(Bool.self, forKey: .summaryForDetail) ?? false
    detailBlock = try container.decodeIfPresent(Bool.self, forKey: .detailBlock) ?? false
    detailFromEnd = try container.decodeIfPresent(Bool.self, forKey: .detailFromEnd) ?? false
    recordIds = try container.decodeIfPresent([String].self, forKey: .recordIds) ?? []
    failureNotice = try container.decodeIfPresent(Bool.self, forKey: .failureNotice) ?? false
    alertTitle = try container.decodeIfPresent(Bool.self, forKey: .alertTitle) ?? false
    detailLabel = try container.decodeIfPresent(Bool.self, forKey: .detailLabel) ?? false
    recovery = try container.decodeIfPresent(String.self, forKey: .recovery)
    causeOnly = try container.decodeIfPresent(Bool.self, forKey: .causeOnly) ?? false
    acknowledgedNotice = try container.decodeIfPresent(Bool.self, forKey: .acknowledgedNotice) ?? false
    acknowledgedVariants = try container.decodeIfPresent([String].self, forKey: .acknowledgedVariants) ?? []
    hostPathGone = try container.decodeIfPresent(Bool.self, forKey: .hostPathGone) ?? false
  }
}

/// The desktop's choice of a code's message variant (`variantOf` in `codes.ts`) as data: a decision tree over the
/// classes of the failure's params and the daemon host's operating system, which the generator derives by running the
/// function (`apps/ios/scripts/variant-rules.mjs`).
public struct DaemonVariantRule: Decodable, Equatable, Sendable {
  /// One step of the tree: a variant (nil for the code's own message), or a choice by one param's class.
  public indirect enum Node: Decodable, Equatable, Sendable {
    case leaf(String?)
    case choice(param: String, branches: [String: Node], otherwise: Node)

    enum CodingKeys: String, CodingKey { case variant, param, branches, `else` }

    public init(from decoder: any Decoder) throws {
      let container = try decoder.container(keyedBy: CodingKeys.self)
      if let param = try container.decodeIfPresent(String.self, forKey: .param) {
        self = .choice(
          param: param, branches: try container.decode([String: Node].self, forKey: .branches),
          otherwise: try container.decode(Node.self, forKey: .else))
      } else {
        self = .leaf(try container.decodeIfPresent(String.self, forKey: .variant))
      }
    }
  }

  /// The name the host's operating system stands under among the tree's params.
  public static let osParam = "$os"

  /// The strings the code's rule compares a param with.
  public var literals: [String]
  public var tree: Node

  public init(literals: [String], tree: Node) {
    self.literals = literals
    self.tree = tree
  }

  /// The class of a param's `value`, as the generator classed the values it ran the rule with: absent, empty, one of
  /// the rule's literals, a run of zeros, a whole number with leading zeros, a positive whole number, or other text.
  public func classify(_ value: String?) -> String {
    guard let value else { return "absent" }
    if value.isEmpty { return "empty" }
    if literals.contains(value) { return "=\(value)" }
    if value.allSatisfy({ $0 == "0" }) { return "zero" }
    if value.first == "0", value.allSatisfy(\.isASCIIDigitCharacter) { return "padded" }
    if let first = value.first, first != "0", value.allSatisfy(\.isASCIIDigitCharacter) { return "number" }
    return "other"
  }

  /// The variant the rule chooses for `params` on a host running `os` (`macos`, `linux`, `windows`), nil for the
  /// code's own message.
  public func variant(for params: [String: String], os: String) -> String? {
    var node = tree
    while case .choice(let param, let branches, let otherwise) = node {
      let cls = param == Self.osParam ? os : classify(params[param])
      node = branches[cls] ?? otherwise
    }
    guard case .leaf(let variant) = node else { return nil }
    return variant
  }
}

extension Character {
  fileprivate var isASCIIDigitCharacter: Bool { ("0"..."9").contains(self) }
}

/// How a daemon failure is looked up in the shared table, ported from the desktop UI's `daemonMessage`, `messageCode`
/// and `daemonParams` (`packages/ui/src/errors/`): the pure part, which the screens' `Localizer.message` fills in.
public enum DaemonWording {
  /// The fixed English name the daemon gives the default account, which the app shows by its localized name.
  public static let defaultAccountName = "Default"

  /// The params that are numbers the interface writes in its language's digits.
  public static let numberParams: Set<String> = ["limit", "limit_mib", "bytes"]

  /// The host operating system a variant is chosen for while the daemon has announced none: macOS, whose words the
  /// catalogs were written in, as the desktop's.
  public static let defaultOS = "macos"

  /// The code a failure of `code` is worded under (the desktop's `messageCode` in `errors/daemonMessage.ts`):
  /// `<code>.<variant>` where `record`'s rule chooses a variant for `params` on a host running `os`, with the desktop's
  /// own cases on top: a project folder that could not be trashed and is offered for the trash again
  /// (`project_directory_shared`, and `project_directory_trash_failed`'s `unanswered` and `unreadable` variants) is
  /// worded under `.retryTrash`, and a shell-environment timeout carrying its shell, command and timeout under
  /// `.refused`, since a launch no longer waits on the snapshot and what the timeout refuses is the request that needed
  /// it.
  public static func messageCode(
    _ code: String, params: [String: String], record: DaemonCodeRecord?, os: String = defaultOS
  ) -> String {
    let variant = record?.variant?.variant(for: params, os: os)
    let message = variant.map { "\(code).\($0)" } ?? code
    if code == "project_directory_shared"
      || (code == "project_directory_trash_failed" && (variant == "unanswered" || variant == "unreadable"))
    {
      return "\(message).retryTrash"
    }
    if code == shellTimeoutCode, ["shell", "command", "timeout"].allSatisfy({ params[$0]?.isEmpty == false }) {
      return "\(code).refused"
    }
    return message
  }

  /// The keys to try for `error`, in order: the code it is worded under (`messageCode`: the variant `record`'s rule
  /// chooses for its params on a host running `os`, `daemon.<code>.<variant>`), then the code's own message, then its
  /// summary. A provider's own code
  /// (`provider.<id>.<code>`) is its own key. With `summaryFirst`, for a screen that shows what the full message would
  /// add apart (the system's text, a remedy line), a message's summary comes before the message itself, as the
  /// desktop's `richMessageCode` words such a failure; a variant, more precise, still comes before the code's own.
  public static func keys(
    _ error: DaemonError, record: DaemonCodeRecord?, os: String = defaultOS, summaryFirst: Bool = false
  ) -> [String] {
    let base = error.code.hasPrefix("provider.") ? error.code : "daemon.\(error.code)"
    let worded = messageCode(error.code, params: error.params, record: record, os: os)
    let variant = worded == error.code ? nil : base + worded.dropFirst(error.code.count)
    guard summaryFirst else { return [variant, base, "\(base).summary"].compactMap { $0 } }
    guard let variant else { return ["\(base).summary", base] }
    return ["\(variant).summary", variant, "\(base).summary", base]
  }

  /// The codes the app raises itself with a message already in the language shown, which are its own wording (as the
  /// desktop's codes of `client` origin are), never a failure it has no words for. Each raise site names this list; a
  /// code raised so must be added here.
  public static let appWordedCodes: Set<String> = ["image_unconvertible", "image_too_large", "mcp_server_auth_failed"]

  /// The codes whose message is whatever the system said: a failure the daemon did not foresee, and one the app's own
  /// transport could not make sense of.
  public static let systemTextCodes: Set<String> = ["internal_error", "unexpected_error"]

  /// Whether the app has no message of its own for `error`, so the only words it has are the daemon's English text
  /// (the desktop's `isUncataloguedFailure`): a code whose message (that of the variant its rule chooses, else its
  /// own) the shared table lacks, or one whose message is the system's text (`systemTextCodes`). Such a failure is
  /// worded by the generic sentence `uncataloguedSummaryKey` gives it, its English text on a detail line. A code the
  /// app raises itself (`appWordedCodes`) is its own wording. `has` says whether the shared table holds a key.
  public static func isUncatalogued(
    _ error: DaemonError, record: DaemonCodeRecord?, os: String = defaultOS, has: (String) -> Bool
  ) -> Bool {
    if error.code.isEmpty || appWordedCodes.contains(error.code) { return false }
    if systemTextCodes.contains(error.code) { return true }
    return !keys(error, record: record, os: os).prefix(1).contains(where: has)
  }

  /// The shared key of the sentence a failure the app has no words for opens with, by how it is classified (the
  /// desktop's `uncataloguedSummaryKey`): "Something unexpected went wrong." for an unexpected one; for one the user can
  /// act on, the cause its remedy names, a full disk or a denied access, else only that the operation did not complete.
  public static func uncataloguedSummaryKey(_ classification: ErrorClassification) -> String {
    switch classification.recovery {
    case nil: SystemFailureCause.other.summaryKey
    case "diskSpace": SystemFailureCause.diskSpace.summaryKey
    case "access": SystemFailureCause.access.summaryKey
    default: "error.systemFailure.other"
    }
  }

  /// The trust failures whose `reason_code` names a trust reason of their own (`daemon.trust_reason.<code>`), not a
  /// failure they nest.
  public static let trustReasonCodes: Set<String> = ["trust_answer_failed", "trust_not_carried_over"]

  /// The shared key of a trust reason the app has no words for (`daemon.trust_reason.<code>` missing).
  public static let unexpectedTrustReasonKey = "daemon.trust_reason.unexpected"

  /// Whether `error` is a trust failure whose reason the app has no words for: it carries the daemon's English
  /// account of it (`reason`) and the shared table has no `daemon.trust_reason.<code>` for its `reason_code`. Its
  /// sentence then says the reason by `unexpectedTrustReasonKey`, the English text on a detail line.
  public static func hasUnwordedTrustReason(_ error: DaemonError, has: (String) -> Bool) -> Bool {
    guard trustReasonCodes.contains(error.code), error.params["reason"]?.isEmpty == false else { return false }
    return !has("daemon.trust_reason.\(error.params["reason_code"] ?? "")")
  }

  /// The daemon's English text of a cause the app has no words for, which `error`'s sentence says only by a generic
  /// reason (the desktop's `unwordedReason`): the failure a nesting code names, where the app has no words for it
  /// (`isUncatalogued`), or a trust failure's reason whose code has no `daemon.trust_reason.<code>`. Nil where the
  /// cause is worded. `record` gives a code's record and `has` says whether the shared table holds a key.
  public static func unwordedReason(
    of error: DaemonError, record: (String) -> DaemonCodeRecord?, os: String = defaultOS, has: (String) -> Bool
  ) -> String? {
    if let nested = nestedFailure(of: error, record: record(error.code)) {
      return isUncatalogued(nested, record: record(nested.code), os: os, has: has) ? nested.message : nil
    }
    return hasUnwordedTrustReason(error, has: has) ? error.params["reason"] : nil
  }

  /// The failure a nesting code's `reason_code` names, as a failure of its own (the desktop's `nestedFailure` in
  /// `errors/errorRecovery.ts`): its `reason` as the message and its own params (`nestedFailureParams`). Nil where it
  /// names no failure or itself. Whether the code nests one at all is for its record to say
  /// (`nestedFailure(of:record:)`); the classification reads every `reason_code`, as the desktop's does.
  public static func nestedFailure(of error: DaemonError) -> DaemonError? {
    guard let code = error.params["reason_code"], !code.isEmpty, code != error.code else { return nil }
    return DaemonError(
      code: code, params: nestedFailureParams(code: code, error.params), message: error.params["reason"] ?? "")
  }

  /// `nestedFailure(of:)` for a code whose record says it nests a failure (`nested`), whose message falls back on the
  /// system's text (`detail`) where the daemon sent no `reason`. Nil for any other code.
  public static func nestedFailure(of error: DaemonError, record: DaemonCodeRecord?) -> DaemonError? {
    guard record?.nested == true, var nested = nestedFailure(of: error) else { return nil }
    if error.params["reason"] == nil { nested.message = error.params["detail"] ?? "" }
    return nested
  }

  /// The params of the failure `code` another message nests, as that failure carries them itself (the desktop's
  /// `nestedFailureParams`): the params that arrive beside it, except that where the failure nests one in turn
  /// (`inner_reason_code`), its own `reason` and `reason_code` are the inner one's, for it to word in turn.
  public static func nestedFailureParams(code: String, _ params: [String: String]) -> [String: String] {
    guard params["reason_code"] == code, let inner = params["inner_reason_code"] else { return params }
    var nested = params
    nested["reason"] = params["inner_reason"] ?? ""
    nested["reason_code"] = inner
    return nested
  }

  /// Whether `error` is worded by its summary where what its full message adds is shown apart (`richMessageCode`): a
  /// code with a remedy line of its own or with details that hold part of its message, or one carrying the system's
  /// text (`detail`) it sets apart.
  public static func summarizes(_ error: DaemonError, record: DaemonCodeRecord?) -> Bool {
    record?.recoveryLine == true || record?.detailsApart == true
      || (record?.summaryForDetail == true && error.params["detail"]?.isEmpty == false)
  }

  /// The code whose failure, with its shell, command and timeout, the desktop lays out on its own: its remedy line
  /// and the command that did not finish (`hasShellTimeoutDetails`).
  public static let shellTimeoutCode = "shell_environment_timeout"

  /// Whether `error` is the shell-environment timeout with its command (`hasShellTimeoutDetails`).
  public static func hasShellTimeoutDetails(_ error: DaemonError) -> Bool {
    error.code == shellTimeoutCode && ["shell", "command", "timeout"].allSatisfy { error.params[$0]?.isEmpty == false }
  }

  /// What fills the line saying which command of the shell-environment timeout `error` did not finish in time
  /// (`daemon.shell_environment_timeout.command`): the whole command line the daemon ran, and the timeout.
  public static func shellTimeoutCommand(_ error: DaemonError) -> DaemonError {
    let params = error.params
    let command = "\(params["shell"] ?? "") -l -i -c '\(params["command"] ?? "")'"
    return DaemonError(
      code: error.code, params: ["command": command, "timeout": params["timeout"] ?? ""], message: error.message)
  }

  /// The shared key of the further explanation of `error` in the app's own words (the desktop's `furtherKey`): the
  /// `.details` of the message its rule chooses, else of its code's own message; nil where the shared table, which
  /// `has` asks, holds neither.
  public static func detailsKey(
    _ error: DaemonError, record: DaemonCodeRecord?, os: String = defaultOS, has: (String) -> Bool
  ) -> String? {
    // The message's key and the code's own, without the summary the keys end with.
    keys(error, record: record, os: os).dropLast().map { "\($0).details" }.first(where: has)
  }

  /// The remedy line of `error`, as the desktop's failure body adds it (`DaemonErrorMessage`): the code's own
  /// (`recoveryLine`, under the key of the message its rule chooses, or the shell-environment timeout's), else, for a
  /// code whose nested failure's remedy is its own (`failureAndRemedy`), that failure's; a shared key with the failure
  /// whose params fill it. `record` gives a code's record and `has` says whether the shared table holds a key.
  public static func remedy(
    of error: DaemonError, record: (String) -> DaemonCodeRecord?, os: String = defaultOS, has: (String) -> Bool
  ) -> (key: String, failure: DaemonError)? {
    let own = record(error.code)
    if hasShellTimeoutDetails(error) { return ("daemon.\(shellTimeoutCode).recovery", error) }
    if own?.recoveryLine == true, let key = keys(error, record: own, os: os).first.map({ "\($0).recovery" }), has(key) {
      return (key, error)
    }
    guard own?.failureAndRemedy == true, let nested = nestedFailure(of: error, record: own) else { return nil }
    return remedy(of: nested, record: record, os: os, has: has)
  }
}
