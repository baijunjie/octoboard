import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The agent accounts of a file in the review ("Agent accounts in the review" in
/// `docs/product/configuration-export-and-import-dialogs.md`): the three switches of the agent account settings, which
/// belong to no agent, and a section for each agent the file brings something for, whose checkbox imports or leaves out
/// everything of that agent, with a row for each of its accounts. An agent's provider settings and tags are applied
/// with the agent but not listed here.
struct ImportAccountsReview: View {
  let client: DeviceClient
  @Binding var review: ImportReviewState
  var attempted: Bool
  @Environment(\.localizer) private var l

  var body: some View {
    if let accounts = review.inspection.accounts {
      if let settings = accounts.agentSettings {
        Section {
          ForEach(Self.switches(settings), id: \.field.rawValue) { entry in
            SettingLineRow(line: .toggle(entry.field, file: entry.file, current: entry.current))
          }
        } header: {
          Text(verbatim: l.shared("configuration.import.agentSettings.heading"))
        }
      }
      ForEach(cards(accounts), id: \.agent) { card in
        Section {
          Toggle(isOn: imported(card.agent)) {
            Text(verbatim: l.providerLabel(card.agent, client.store.providers)).fontWeight(.medium)
          }
          if review.isImported(agent: card.agent) {
            if accounts.agentsToAdd.contains(card.agent) {
              Text(verbatim: l.shared("configuration.import.accounts.agentWillBeAdded")).font(.footnote)
            }
            if let listed = card.listed {
              defaults(listed)
              ForEach(listed.accounts.indices, id: \.self) { index in
                AccountReviewRow(
                  client: client, review: $review, agentIndex: card.index!, account: index, attempted: attempted)
              }
            }
          }
        }
      }
      if loginNote(accounts) {
        Section {
          Text(verbatim: l.shared("configuration.import.accounts.note")).font(.footnote).foregroundStyle(.secondary)
        }
      }
    }
  }

  /// The agents a card is drawn for: the ones the file gives accounts or default-account changes, in its order, then
  /// the ones it adds to the agent list.
  private func cards(_ accounts: ControlOutput.InspectedAccounts) -> [(
    agent: String, index: Int?, listed: ControlOutput.InspectedAgentAccounts?
  )] {
    var cards = accounts.agents.enumerated().map { (agent: $1.agent, index: Optional($0), listed: Optional($1)) }
    for agent in accounts.agentsToAdd where !cards.contains(where: { $0.agent == agent }) {
      cards.append((agent, nil, nil))
    }
    return cards
  }

  /// What importing does to the agent's default account, where it does anything.
  @ViewBuilder
  private func defaults(_ listed: ControlOutput.InspectedAgentAccounts) -> some View {
    if listed.defaultNameApplies, let name = listed.defaultName {
      Text(verbatim: l.shared("configuration.import.accounts.defaultAccountNamed", l.isolated(name))).font(.footnote)
    }
    if listed.defaultDisabledApplies, let disabled = listed.defaultDisabled {
      Text(
        verbatim: l.shared(
          disabled
            ? "configuration.import.accounts.defaultAccountDisabled"
            : "configuration.import.accounts.defaultAccountEnabled")
      ).font(.footnote)
    }
  }

  /// Whether an account that would be created, of an agent imported, makes the note that it is to be logged in.
  private func loginNote(_ accounts: ControlOutput.InspectedAccounts) -> Bool {
    accounts.agents.enumerated().contains { agentIndex, agent in
      review.isImported(agent: agent.agent)
        && agent.accounts.enumerated().contains {
          $1.status == .new && review.accounts[agentIndex][$0].choice != .leaveOut
            || ($1.status == .directoryInUse || $1.status == .invalid)
              && review.accounts[agentIndex][$0].choice == .directory
        }
    }
  }

  private func imported(_ agent: String) -> Binding<Bool> {
    Binding {
      review.isImported(agent: agent)
    } set: {
      review.setImported(agent: agent, $0)
    }
  }

  /// The three switches of the agent account settings with the file's value and the one set now.
  private static func switches(_ settings: ControlOutput.InspectedAgentSettings) -> [(
    field: DaemonSwitch, file: Bool, current: Bool
  )] {
    [
      (.autoSelectAccount, settings.autoSelectAccount, settings.currentAutoSelectAccount),
      (.autoSwitchOnUsageLimit, settings.autoSwitchOnUsageLimit, settings.currentAutoSwitchOnUsageLimit),
      (.autoStartQuotaWindows, settings.autoStartQuotaWindows, settings.currentAutoStartQuotaWindows),
    ]
  }
}

/// One account of the file: its name and what the import would do with it, what is wrong where it cannot be created as
/// the file has it, the choice of what to do and the directory typed for another one.
private struct AccountReviewRow: View {
  let client: DeviceClient
  @Binding var review: ImportReviewState
  var agentIndex: Int
  var account: Int
  var attempted: Bool
  @Environment(\.localizer) private var l

  var body: some View {
    let inspected = review.inspection.accounts!.agents[agentIndex].accounts[account]
    let row = review.accounts[agentIndex][account]
    let choices = ImportReviewState.choices(for: inspected)
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(verbatim: inspected.name).fontWeight(.medium)
        if let badge = badge(inspected) {
          Text(verbatim: badge).font(.caption).foregroundStyle(.secondary)
        }
        if inspected.disabled {
          Text(verbatim: l.shared("configuration.import.accounts.badge.disabled")).font(.caption)
            .foregroundStyle(.secondary)
        }
      }
      if inspected.status == .directoryInUse || inspected.status == .invalid {
        warning(inspected)
      }
      if !choices.isEmpty {
        Picker(selection: choice) {
          ForEach(choices, id: \.self) { value in
            Text(verbatim: label(value)).tag(value)
          }
        } label: {
          Text(verbatim: l.shared("configuration.import.accounts.choice.label", l.isolated(inspected.name)))
        }
        .pickerStyle(.menu)
      }
      if inspected.status != .existing && row.choice != .directory {
        VStack(alignment: .leading, spacing: 0) {
          Text(verbatim: l.shared("configuration.import.accounts.field.directory")).font(.caption).foregroundStyle(
            .secondary)
          Text(verbatim: inspected.directory).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
        }
      }
      if row.choice == .directory {
        VStack(alignment: .leading, spacing: 4) {
          TextField(
            l.shared("configuration.import.directory.visibleLabel"), text: directory,
            prompt: Text(verbatim: l.shared("configuration.import.directory.placeholder"))
          )
          .plainTextInput()
          .fieldName(l.shared("configuration.import.accounts.directory.label", l.isolated(inspected.name)))
          if attempted,
            let problem = ImportReviewState.problem(row.typed, windows: client.store.hostPaths.windows)
          {
            Text(
              verbatim: problem == .empty
                ? l.shared("configuration.import.accounts.directory.required")
                : l.shared("configuration.import.directory.notAbsolute", l.isolated("~/"))
            ).font(.footnote).foregroundStyle(.red)
          }
        }
      }
    }
    .padding(.vertical, 2)
  }

  private func badge(_ account: ControlOutput.InspectedAccount) -> String? {
    switch account.status {
    case .new: l.shared("configuration.import.accounts.status.new")
    case .existing: l.shared("configuration.import.accounts.status.existing")
    default: nil
    }
  }

  private func label(_ choice: AccountRow.Choice) -> String {
    switch choice {
    case .create: l.shared("configuration.import.accounts.choice.create")
    case .directory: l.shared("configuration.import.choice.directory")
    case .leaveOut: l.shared("configuration.import.choice.skip")
    }
  }

  /// Why the account cannot be created as the file has it, and that it is left out unless another directory is chosen.
  private func warning(_ account: ControlOutput.InspectedAccount) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Label {
        Text(verbatim: reason(account))
      } icon: {
        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
      }
      Text(
        verbatim: ImportReviewState.hasNameProblem(account)
          ? l.shared("configuration.import.accounts.status.leftOut")
          : l.shared("configuration.import.accounts.status.remedy"))
      FailureDetails(
        account.error.flatMap { l.unwordedText(DaemonError(code: $0.code, params: $0.params, message: $0.message)) })
    }
    .font(.footnote)
  }

  private func reason(_ account: ControlOutput.InspectedAccount) -> String {
    if ImportReviewState.hasForeignDirectoryProblem(account) {
      return l.shared("configuration.import.accounts.status.foreignDirectory")
    }
    if account.status == .directoryInUse {
      return l.shared("configuration.import.accounts.status.directoryInUse", l.isolated(account.inUseBy ?? ""))
    }
    guard let error = account.error else { return l.shared("configuration.import.accounts.status.invalid") }
    return l.shared(
      "configuration.import.accounts.status.invalidReason",
      l.message(DaemonError(code: error.code, params: error.params, message: error.message)))
  }

  private var choice: Binding<AccountRow.Choice> {
    Binding {
      review.accounts[agentIndex][account].choice
    } set: {
      review.accounts[agentIndex][account].choice = $0
    }
  }

  private var directory: Binding<String> {
    Binding {
      review.accounts[agentIndex][account].directory
    } set: {
      review.accounts[agentIndex][account].directory = $0
    }
  }
}
