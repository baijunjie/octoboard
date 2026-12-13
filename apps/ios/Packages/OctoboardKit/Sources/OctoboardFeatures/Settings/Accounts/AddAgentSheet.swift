import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Every served agent with whether it is installed, to add the installed ones that are not added yet: the dialog stays
/// open for more, and an agent added shows as such in place. An agent that is not installed offers its provider's
/// install page instead of the button; one whose installation is not yet determined, or any while the daemon has not
/// decided the list, cannot be added yet (`AddAgentDialog.tsx`).
struct AddAgentSheet: View {
  let client: DeviceClient
  var onClose: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.openURL) private var openURL
  @State private var pending: String?

  var body: some View {
    let store = client.store
    let added = store.settings?.addedAgents
    let rows = AgentList.addRows(providers: store.providers, added: added, availability: store.agentAvailability)
    AccountsSheet(
      title: l.shared("settings.accounts.addAgent"), dismissLabel: l.shared("common.close"), onDismiss: onClose
    ) {
      Section {
        ForEach(rows) { row in
          let label = l.providerLabel(row.id, store.providers)
          HStack(spacing: 12) {
            AgentMark(agent: row.id, provider: store.provider(row.id), size: 22)
              .opacity(row.status == .installed ? 1 : 0.6)
            VStack(alignment: .leading, spacing: 2) {
              Text(verbatim: label).foregroundStyle(row.status == .installed ? .primary : .secondary)
              Footnote(text: l.shared("settings.addAgent.\(Self.statusKey(row.status))"))
            }
            Spacer()
            trailing(row, label: label, added: added)
          }
        }
      } footer: {
        Text(verbatim: l.shared("settings.addAgent.description"))
      }
    }
  }

  @ViewBuilder
  private func trailing(_ row: AgentList.AddRow, label: String, added: [String]?) -> some View {
    switch row.status {
    case .notInstalled:
      if let url = row.installURL {
        Button(l.shared("settings.addAgent.install")) { openURL(url) }
          .buttonStyle(.borderless)
          .accessibilityLabel(l.shared("settings.addAgent.installLabel", l.isolated(label)))
      }
    case .added:
      EmptyView()
    default:
      if pending == row.id {
        ProgressView()
      } else {
        Button(l.shared("common.add")) { add(row.id) }
          .buttonStyle(.borderless)
          .disabled(!row.canAdd(added: added) || pending != nil)
          .accessibilityLabel(l.shared("settings.addAgent.addLabel", l.isolated(label)))
      }
    }
  }

  private static func statusKey(_ status: AgentList.AddStatus) -> String {
    switch status {
    case .added: "added"
    case .installed: "installed"
    case .notInstalled: "notInstalled"
    case .checking: "checking"
    }
  }

  private func add(_ agent: String) {
    pending = agent
    Task {
      _ = await client.performAndWait(
        AccountRequests.addAgent(agent), failureTitle: l.shared("settings.accounts.addAgentFailedTitle"),
        keepTitle: true, recovery: l.appDataRecovery)
      pending = nil
    }
  }
}
