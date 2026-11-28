import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// An account's Share default configuration switch, for an account the user owns whose provider can share it
/// (`AccountSharingSwitch.tsx`). A change is carried out at once, so the switch is either free or locked, and a change
/// that runs shows its progress from the daemon's `account_sharing` event on every window. A change that did not finish
/// is marked, and the switch shows the position it had before, so turning it is the retry.
struct AccountSharingRows: View {
  let client: DeviceClient
  var account: ControlOutput.Account
  @Environment(\.localizer) private var l
  @State private var busy = false

  var body: some View {
    let store = client.store
    let state = AccountSharingState(
      account: account, record: store.accountSharing[account.id], hostCanLink: store.host?.fileLinks != false,
      busy: busy)
    let defaultName = AccountRecords.defaultName(
      store.settings, agent: account.agent, fallback: l.shared("settings.accounts.defaultName"))
    Toggle(isOn: Binding(get: { state.shown }, set: { ask($0, state) })) {
      SettingLabel(
        label: l.shared("settings.accounts.sharing.label"),
        description: state.progress == nil && !state.isUnfinished
          ? l.shared(
            account.shareDefaultConfig
              ? "settings.accounts.sharing.describeOnAccount" : "settings.accounts.sharing.describeOffAccount",
            l.isolated(defaultName))
          : nil)
    }
    .disabled(state.isLocked)
    .id("sharing.\(account.id)")
    if let inUse = state.inUse {
      if inUse.sessions > 0 {
        Footnote(text: l.shared("settings.accounts.sharing.inUseSessions", inUse.sessions))
      }
      if inUse.signingIn {
        Footnote(text: l.shared("settings.accounts.sharing.inUseSigningIn"))
      }
    }
    if let progress = state.progress {
      SharingProgressView(progress: progress)
    }
    if state.isUnfinished {
      unfinished(state)
    }
    Footnote(text: help(state))
  }

  /// The change that did not finish, whether it failed just now or the daemon restarted in the middle of it: what did
  /// not finish, the way to try again, and what the daemon said.
  @ViewBuilder
  private func unfinished(_ state: AccountSharingState) -> some View {
    let failure = state.failure
    let guidance =
      state.defaultMoved
      ? "settings.accounts.sharing.guidanceMoved"
      : account.shareDefaultConfig ? "settings.accounts.sharing.guidanceOn" : "settings.accounts.sharing.guidanceOff"
    VStack(alignment: .leading, spacing: 4) {
      Label {
        Text(
          verbatim: l.shared(
            failure != nil
              ? (account.shareDefaultConfig
                ? "settings.accounts.sharing.failedOn" : "settings.accounts.sharing.failedOff")
              : (account.shareDefaultConfig
                ? "settings.accounts.sharing.incompleteOn" : "settings.accounts.sharing.incompleteOff")))
      } icon: {
        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
      }
      if failure != nil { Footnote(text: l.shared("settings.accounts.sharing.failedSummary")) }
      Footnote(text: l.shared(guidance))
      if let detail = failure?.detail, !detail.isEmpty {
        Text(verbatim: detail).font(.caption.monospaced()).foregroundStyle(.secondary)
          .environment(\.layoutDirection, .leftToRight)
      }
    }
    .accessibilityElement(children: .combine)
  }

  /// What turning sharing on and off does, behind the label's help on the desktop.
  private func help(_ state: AccountSharingState) -> String {
    var lines = [l.shared("settings.accounts.sharing.helpShared")]
    lines.append(
      ProviderCopy.text(l, "provider.\(account.agent).sharingNeverShared")
        ?? l.shared("settings.accounts.sharing.helpNever"))
    lines.append(l.shared("settings.accounts.sharing.helpOff"))
    if state.idleSessions > 0 { lines.append(l.shared("settings.accounts.sharing.idleSessions", state.idleSessions)) }
    return lines.joined(separator: " ")
  }

  private func ask(_ share: Bool, _ state: AccountSharingState) {
    guard !state.isLocked else { return }
    busy = true
    Task {
      _ = await client.performAndWait(
        AccountRequests.setSharing(account: account.id, share),
        failureTitle: l.shared("settings.accounts.sharing.failedTitle"))
      busy = false
    }
  }
}

/// A running sharing change: the entries done out of the total with the entry being processed under it, or an
/// indeterminate bar while the daemon waits for short background reads.
private struct SharingProgressView: View {
  var progress: ControlOutput.SharingProgress
  @Environment(\.localizer) private var l

  var body: some View {
    let entries = progress.phase == .changing && progress.item != nil
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(
          verbatim: l.shared(
            progress.share ? "settings.accounts.sharing.progressOn" : "settings.accounts.sharing.progressOff"))
        Spacer()
        Footnote(
          text: entries
            ? l.shared("settings.accounts.sharing.progressCount", String(progress.done), String(progress.total))
            : l.shared(Self.waitKey(progress.phase)))
      }
      if entries {
        ProgressView(value: Double(progress.done), total: Double(max(progress.total, 1)))
        if let item = progress.item {
          Text(verbatim: l.shared("settings.accounts.sharing.current", l.isolated(item))).font(.footnote)
        }
      } else {
        ProgressView()
      }
    }
  }

  private static func waitKey(_ phase: ControlOutput.SharingPhase) -> String {
    switch phase {
    case .waiting: "settings.accounts.sharing.phaseWaiting"
    case .stopping: "settings.accounts.sharing.phaseStopping"
    case .resuming: "settings.accounts.sharing.phaseResuming"
    default: "settings.accounts.sharing.waiting"
    }
  }
}
