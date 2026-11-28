import Foundation
import OctoboardProtocol

/// The forms of a session request's sheet, ported from the UI's `dialogs/SessionRequestForms.tsx`: a request to switch
/// a session's account or hand it off lets the user change what the call asked for before approving ("The user's
/// approval of an owner's switch" in `docs/product/switching-session-accounts.md`, "The user's approval of an owner's
/// handoff" in `docs/product/handing-off-sessions.md`). The other kinds of request are approved or refused as they
/// stand.
public enum RequestForms {
  /// Whether the request's sheet has a form whose values an approval carries to the daemon.
  public static func isEditable(_ action: ControlOutput.SessionRequestAction) -> Bool {
    action == .switch || action == .handoff
  }

  /// What a form ended on, as `answer_session_request` carries it: each value absent where the request's own stands,
  /// `null` for the agent's own default (and, for `account`, the agent's default account).
  public struct Edits: Equatable, Sendable {
    public var agent: String?
    public var account: Tristate<String> = .absent
    public var overrides = LaunchRules.Overrides()

    public init(agent: String? = nil, account: Tristate<String> = .absent, overrides: LaunchRules.Overrides = .init()) {
      self.agent = agent
      self.account = account
      self.overrides = overrides
    }
  }

  /// The edit that names `account`, `nil` for the agent's default account.
  private static func accountEdit(_ id: String?) -> Tristate<String> { id.map { .value($0) } ?? .null }

  /// `answer_session_request` for `request`. A refusal carries nothing else; an approval carries the form's `edits`
  /// where the request is one of the two with a form.
  public static func answer(
    _ request: ControlOutput.Event.SessionRequest, approve: Bool, edits: Edits?
  ) -> ControlInput.RequestBody {
    guard approve, isEditable(request.action), let edits else {
      return PromptFailures.answer(request, approve: approve)
    }
    let compatibility = edits.overrides.compatibility
    return .answerSessionRequest(
      ControlInput.RequestBody.AnswerSessionRequest(
        requestId: request.requestId, approve: true, agent: edits.agent, account: edits.account,
        model: edits.overrides.model, effort: edits.overrides.effort,
        compatibility: compatibility.isEmpty ? nil : compatibility))
  }

  // MARK: - Switch

  /// What is wrong with the account a switch form is on, which is the field's error.
  public enum SwitchFieldProblem: Equatable, Sendable {
    /// The account asked for no longer exists.
    case accountGone
    /// The session is on this account already.
    case alreadyOn(name: String)
    case account(AccountProblem)
  }

  /// What a switch form shows and whether Confirm has to wait.
  public struct SwitchCheck: Equatable, Sendable {
    public var field: SwitchFieldProblem?
    /// A lasting hold on the session itself (an account switch running, its own account's sharing changing), which is
    /// not about the field and is said above it.
    public var hold: AccountSwitching.Block?
    /// The session is still starting, which the menu does not offer Switch account for either.
    public var sessionStarting: Bool
    public var unavailable: Bool
  }

  /// The accounts a switch form lists, the one asked for included even where it is turned off.
  public static func switchEntries(
    session: ControlOutput.Session, account: String?, context: LaunchContext, defaultName: String
  ) -> [AccountSwitching.Entry] {
    AccountSwitching.entries(session: session, context: context, defaultName: defaultName, keeping: [account])
  }

  /// Judges `account` for `session` among `entries` (`switchEntries`), by the rules of the Switch account submenu: an
  /// account whose quota is used up, that is not logged in or whose sharing is being changed cannot be chosen, nor one
  /// that is turned off unless it is the session's own.
  public static func switchCheck(
    session: ControlOutput.Session, account: String?, entries: [AccountSwitching.Entry]
  ) -> SwitchCheck {
    let switching = session.switchingAccount == true
    let ownChanging = entries.contains { $0.current && $0.changingSharing }
    let chosen = entries.first { $0.account == account }
    let block = chosen.flatMap { AccountSwitching.block($0, switching: switching, ownChanging: ownChanging) }
    let turnedOff = chosen.map { $0.disabled && !$0.current } ?? false
    let sharing = block == .sharingChange
    let starting = session.status == .starting
    var field: SwitchFieldProblem?
    if let chosen {
      if chosen.current {
        field = .alreadyOn(name: chosen.name)
      } else if turnedOff {
        field = .account(.disabled(name: chosen.name))
      } else if block == .signedOut {
        field = .account(.signedOut(name: chosen.name, agent: session.agent, account: chosen.account))
      } else if let window = chosen.exhaustedBy {
        field = .account(.usedUp(name: chosen.name, window: window, agent: session.agent))
      } else if sharing {
        field = .account(.changingSharing(name: chosen.name))
      }
    } else {
      field = .accountGone
    }
    let held = !turnedOff && (block == .switching || block == .ownSharingChange) ? block : nil
    let unavailable =
      starting || chosen == nil || chosen?.current == true || chosen?.exhaustedBy != nil || block != nil || turnedOff
    return SwitchCheck(field: field, hold: held, sessionStarting: starting, unavailable: unavailable)
  }

  /// What a switch form's model, effort and switches start on: the session's own launch over what its project or
  /// console gives it, with `inherited` and `display` for the pickers.
  public static func switchStart(
    session: ControlOutput.Session, console: ControlOutput.Console, project: ControlOutput.Project?,
    providers: [ControlOutput.ProviderInfo]
  ) -> (launch: ControlOutput.Launch, inherited: ControlOutput.Launch, display: ControlOutput.ModelDisplay?) {
    let display = providers.first { $0.id == session.agent }?.modelDisplay
    let inherited = LaunchRules.inherited(
      console: console, project: project, agent: session.agent, display: display,
      projectSession: session.kind == .project)
    var own = LaunchRules.Overrides()
    own.model = session.model
    own.effort = session.effort
    let launched = LaunchRules.applying(inherited, own)
    return (
      ControlOutput.Launch(
        model: LaunchRules.shownModel(display, launched.model), effort: launched.effort,
        compatibility: session.compatibility), inherited, display
    )
  }

  /// A switch form's edits: the account, always, and the model, effort and switches the user changed from `start`.
  public static func switchEdits(
    account: String?, picked: LaunchRules.Overrides, start: ControlOutput.Launch
  ) -> Edits {
    Edits(account: accountEdit(account), overrides: LaunchRules.changed(from: start, picked: picked))
  }

  // MARK: - Handoff

  /// Why a session cannot be handed off, which the Hand off menu item refuses for the same reasons.
  public enum HandoffHold: Equatable, Sendable {
    case locked, working, switching, ownSharingChange, starting

    /// The shared message saying it.
    public var messageKey: String {
      switch self {
      case .locked: "accountChoice.handoff.locked"
      case .working: "accountChoice.handoff.working"
      case .switching: "accountChoice.switching.detail"
      case .ownSharingChange: "accountChoice.ownSharingChange.detail"
      case .starting: "accountChoice.handoff.starting"
      }
    }

    /// Whether the hold lasts until the person acts (locked, at its turn), rather than ending on its own: a menu shows
    /// the reason of a lasting one only.
    public var isLasting: Bool { self == .locked || self == .working }
  }

  /// What keeps `session` from being handed off now, checked in the order of the desktop window's `handoffBlock`: the
  /// lasting holds (locked, at its turn) first, the ones that end on their own after. Sessions at work under it and
  /// work left running in the background do not keep it.
  public static func handoffHold(_ session: ControlOutput.Session, switching: Bool, ownChanging: Bool) -> HandoffHold? {
    if session.locked { return .locked }
    if SessionRules.stopsAHandoff(session) { return .working }
    if switching { return .switching }
    if ownChanging { return .ownSharingChange }
    if session.status == .starting { return .starting }
    return nil
  }

  /// Where a handoff form's pickers start: the agent and account the call asked for and the model, effort and switches
  /// it named.
  public static func handoffPicks(_ request: ControlOutput.Event.SessionRequest) -> LaunchPicks {
    var picks = LaunchPicks()
    picks.pick(AccountChoice(agent: request.agent, account: request.account))
    var overrides = LaunchRules.Overrides()
    overrides.model = request.model
    overrides.effort = request.effort
    overrides.compatibility = request.compatibility.mapValues { .some($0) }
    if !overrides.isEmpty { picks.overrides[request.agent] = overrides }
    return picks
  }

  /// Whether the agent the handoff asked for can no longer be picked, or its account is no longer among that agent's
  /// accounts, with nothing picked since: the form then says so and cannot be confirmed, rather than showing a fallback
  /// the user never chose. `excluding` is the session's own agent, which a handoff never goes to.
  public static func handoffPresetGone(
    _ request: ControlOutput.Event.SessionRequest, touched: Bool, context: LaunchContext, defaultName: String,
    excluding: String?
  ) -> Bool {
    guard !touched else { return false }
    let group = context.groups(defaultName: defaultName).filter { $0.agent != excluding }.first {
      $0.agent == request.agent
    }
    guard let group else { return true }
    let selectable = group.selectable && group.entries.contains { !$0.disabled }
    return !selectable || !group.entries.contains { $0.account == request.account }
  }

  /// Whether a handoff form cannot be confirmed: no agent can take the session, the account chosen cannot run it, the
  /// session cannot be handed off, or what was asked for is gone and nothing has been picked.
  public static func handoffUnavailable(resolved: LaunchChoice, hold: HandoffHold?, presetGone: Bool) -> Bool {
    resolved.blocked || resolved.problem != nil || hold != nil || presetGone
  }

  /// A handoff form's edits: the agent and account it ended on and what the user set or kept of the call's own values.
  public static func handoffEdits(_ resolved: LaunchChoice) -> Edits {
    Edits(
      agent: resolved.choice.agent, account: accountEdit(resolved.choice.account), overrides: resolved.overrides)
  }
}
