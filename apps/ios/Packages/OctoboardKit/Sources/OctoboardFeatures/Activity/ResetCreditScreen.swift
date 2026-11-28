import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The confirmation of redeeming one of an account's usage limit resets (`docs/product/usage-limit-resets.md`): it
/// names the credit that would be used, when it expires, and that it resets the account's eligible usage windows now,
/// over the account's meters as they are. A use that worked keeps the screen: the meters hold their values until a
/// newer reading arrives, then show the new ones, and Done is the only action. A use that finds nothing to reset says
/// so in a toast and closes; a refusal is an alert with the screen still open.
struct ResetCreditScreen: View {
  let client: DeviceClient
  let target: RedeemTarget
  @State private var stage = ResetCreditFlow.Stage.ask
  /// The reading the confirm was pressed on: the daemon takes a used credit out of the held reading before it replies,
  /// and what the screen asks and says meanwhile must not follow that.
  @State private var pressed: ControlOutput.AccountQuota?
  @State private var busy = false
  @State private var failure: DialogFailure?
  @State private var clock = nowMilliseconds()
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts
  @Environment(\.dismiss) private var dismiss

  private var quota: ControlOutput.AccountQuota? {
    client.store.accountQuotas.first { $0.agent == target.agent && $0.account == target.account }
  }

  var body: some View {
    let asked = pressed ?? quota
    let credits = asked?.resetCredits
    let credit = credits.flatMap { QuotaPresentation.nextResetCredit($0, now: clock) }
    let asking = stage == .ask
    Form {
      Section {
        Text(verbatim: subject(asking: asking, hasCredits: credits != nil)).font(.headline)
        if asking, let credit {
          if let title = credit.title, !title.isEmpty { Text(verbatim: title).fontWeight(.medium) }
          if let description = credit.description, !description.isEmpty {
            Text(verbatim: description).foregroundStyle(.secondary)
          }
          if let expiresAt = credit.expiresAt {
            Text(verbatim: l.expiryLine(expiresAt, now: clock)).foregroundStyle(.secondary)
          }
        }
      }
      if let shown = shownQuota(), !QuotaPresentation.known(shown.windows).isEmpty {
        Section {
          QuotaMeters(
            windows: shown.windows, naming: client.store.provider(target.agent)?.quotaWindows, now: clock)
          if !asking {
            Text(verbatim: statusText()).font(.subheadline).foregroundStyle(.secondary)
          }
        }
      }
      if asking, credits != nil {
        Section {
          Text(verbatim: l.shared("quota.resetCredits.confirm.effect"))
        }
      }
      Section {
        Button {
          asking ? confirm() : dismiss()
        } label: {
          HStack {
            Spacer()
            Text(verbatim: l.shared(asking ? "quota.resetCredits.confirm.action" : "quota.resetCredits.doneAction"))
              .fontWeight(.semibold)
            Spacer()
          }
        }
        .disabled(busy || (asking && credits == nil))
      }
    }
    .navigationTitle(l.shared(asking ? "quota.resetCredits.confirm.title" : "quota.resetCredits.doneTitle"))
    .navigationBarTitleDisplayModeInline()
    .navigationBarBackButtonHidden(!asking)
    .dialogFailure($failure)
    .onReceive(Timer.publish(every: 30, on: .main, in: .common).autoconnect()) { _ in clock = nowMilliseconds() }
    // The reading after the use is the first one newer than the one held when the use was answered, or a failure of the
    // next attempt, which keeps the older windows and marks them.
    .onChange(of: quota) { _, quota in stage = ResetCreditFlow.stage(stage, reading: quota) }
    .task(id: isWaiting) {
      guard isWaiting else { return }
      try? await Task.sleep(for: ResetCreditFlow.readingWait)
      if !Task.isCancelled { stage = ResetCreditFlow.timedOut(stage) }
    }
  }

  private var isWaiting: Bool {
    if case .waiting = stage { true } else { false }
  }

  /// The meters keep the values they had at the confirm until the new reading arrives, and after a wait that ended
  /// without one.
  private func shownQuota() -> ControlOutput.AccountQuota? {
    switch stage {
    case .ask: quota
    case .waiting(let frozen, _): frozen
    case .done(let updated, let frozen): updated ? quota : frozen
    }
  }

  private func subject(asking: Bool, hasCredits: Bool) -> String {
    if !asking { return l.shared("quota.resetCredits.done", l.isolated(target.name)) }
    return l.shared(
      hasCredits ? "quota.resetCredits.confirm.subject" : "quota.resetCredits.confirm.none", l.isolated(target.name))
  }

  private func statusText() -> String {
    switch stage {
    case .waiting: l.shared("quota.resetCredits.updating")
    case .done(let updated, _): l.shared(updated ? "quota.resetCredits.updated" : "quota.resetCredits.updateFailed")
    case .ask: ""
    }
  }

  private func confirm() {
    // Confirm is held while no reading holds a credit, so there is a reading to freeze.
    guard let held = quota else { return }
    pressed = held
    busy = true
    Task {
      defer { busy = false }
      do throws(RequestError) {
        guard
          case .resetCreditUsed(let used) = try await client.request(
            ResetCreditFlow.request(agent: target.agent, account: target.account))
        else { return }
        switch ResetCreditFlow.next(after: used.outcome) {
        case .wait:
          let baseline = quota ?? held
          stage = .waiting(frozen: held, baseline: baseline)
        case .notice(let key):
          toasts?.show(kind: "reset-credit", l.shared(key, l.isolated(target.name)))
          dismiss()
        case .close:
          dismiss()
        }
      } catch {
        pressed = nil
        failure = l.failure(error, title: l.shared("quota.resetCredits.failedTitle"))
      }
    }
  }
}
