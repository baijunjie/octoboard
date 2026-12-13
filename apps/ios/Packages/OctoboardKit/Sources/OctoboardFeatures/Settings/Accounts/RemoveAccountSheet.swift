import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Confirms removing an account the user owns (`RemoveAccountDialog.tsx`). Its directory stays on disk unless the user
/// opts in to moving it to the host's trash, which the daemon does before removing the account and refuses (keeping the
/// account) when it cannot. With the option on, the sessions of the account that are open or starting are listed and
/// Remove is held until none is left, as the daemon refuses the removal while any is: they run on that directory. The
/// daemon is asked each time the option is turned on whether the directory may go, and Remove is held while that is out
/// and while it says no (or could not say), with the reason under the option: the removal is prevented rather than
/// refused. The refusals the daemon still answers with are for what changed since.
struct RemoveAccountSheet: View {
  let client: DeviceClient
  var account: ControlOutput.Account
  var onClose: () -> Void

  @Environment(\.localizer) private var l
  @State private var trash = false
  @State private var inspecting = false
  @State private var outcome: ControlOutput.AccountTrashOutcome?
  @State private var inspectionFailure: DaemonError?
  @State private var busy = false
  @State private var failure: DialogFailure?

  private var store: DeviceStore { client.store }

  var body: some View {
    let running = AccountRemoval.running(of: account, in: store)
    let refusal = trash ? AccountRemoval.refusal(outcome) : nil
    let missing = trash && outcome == .missing
    let host = AccountRemoval.hostWord(store.host)
    let blocked = trash && !running.isEmpty
    let problem = trash && (refusal != nil || inspectionFailure != nil)
    AccountsSheet(
      title: l.shared("settings.accounts.removeTitle"), confirmLabel: l.shared("common.remove"), destructive: true,
      confirmDisabled: busy || blocked || problem || (trash && inspecting), dismissLabel: l.shared("common.cancel"),
      onDismiss: onClose, onConfirm: remove
    ) {
      Section {
        Text(verbatim: l.shared("settings.accounts.removeSubject", l.isolated(account.name))).font(.headline)
        let agent = l.providerLabel(account.agent, store.providers)
        Text(
          verbatim: trash && !missing
            ? l.app("settings.accounts.removeMessageTrash.\(host)", l.isolated(agent))
            : l.shared("settings.accounts.removeMessage", l.isolated(agent)))
      }
      Section {
        Toggle(l.app("settings.accounts.removeTrash.\(host)"), isOn: $trash)
        Footnote(text: l.app("settings.accounts.\(missing ? "removeTrashHintMissing" : "removeTrashHint").\(host)"))
        if let refusal {
          Label {
            Text(verbatim: refusalText(refusal, host: host))
          } icon: {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
          }
        }
        if let inspectionFailure {
          Text(verbatim: l.app("settings.accounts.removeTrashInspectFailed.\(host)")).foregroundStyle(.red)
          Footnote(text: l.message(inspectionFailure))
          FailureDetailLine(l.unwordedText(inspectionFailure))
          Button(l.shared("error.tryAgain")) { Task { await inspect() } }
        }
        if inspecting { ProgressView() }
      }
      if blocked {
        Section {
          ForEach(running, id: \.id) { session in Text(verbatim: sessionDisplayTitle(session)) }
        } header: {
          Text(verbatim: l.shared("settings.accounts.removeRunning", running.count)).textCase(nil)
        }
      }
    }
    .dialogFailure($failure)
    .task(id: trash) { if trash { await inspect() } else { reset() } }
  }

  private func refusalText(_ refusal: AccountRemoval.Refusal, host: String) -> String {
    let key = "settings.accounts.removeTrashRefused.\(refusal.key).\(host)"
    switch refusal {
    case .sharedAccount(let agent, let name): return l.app(key, l.isolated(agent), l.isolated(name))
    case .sharedProject(let name): return l.app(key, l.isolated(name))
    case .sharedDefaultAccount(let agent): return l.app(key, l.isolated(agent))
    default: return l.app(key)
    }
  }

  private func reset() {
    outcome = nil
    inspectionFailure = nil
    inspecting = false
  }

  /// Asks what removing the account with its directory moved would be let or refused now, afresh each time it is
  /// called.
  private func inspect() async {
    inspecting = true
    inspectionFailure = nil
    outcome = nil
    do {
      let reply = try await client.request(AccountRequests.inspectTrash(account: account.id))
      guard trash, !Task.isCancelled else { return }
      if case .accountTrashInspected(let found) = reply { outcome = found.outcome }
    } catch RequestError.daemon(let error) {
      guard trash, !Task.isCancelled else { return }
      inspectionFailure = error
    } catch {
    }
    inspecting = false
  }

  private func remove() {
    busy = true
    Task {
      do {
        _ = try await client.request(AccountRequests.delete(account: account.id, trashDirectory: trash))
        busy = false
        onClose()
      } catch RequestError.daemon(let error) {
        busy = false
        failure = DialogFailure(
          title: l.shared("settings.accounts.removeFailedTitle"), error: error)
        if trash && AccountRemoval.asksAgain(error) { await inspect() }
      } catch {
        busy = false
      }
    }
  }
}
