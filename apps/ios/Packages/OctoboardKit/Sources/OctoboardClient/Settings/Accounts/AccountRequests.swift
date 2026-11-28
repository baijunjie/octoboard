import Foundation
import OctoboardProtocol

/// The requests of the agent accounts section, each built from what a control holds. They are plain values so that
/// what is sent is tested without a connection.
public enum AccountRequests {
  /// An account on the wire: its id, or `null` for the agent's default account.
  private static func reference(_ account: String?) -> Tristate<String> {
    account.map { Tristate<String>.value($0) } ?? .null
  }

  public static func addAgent(_ agent: String) -> ControlInput.RequestBody { .addAgent(.init(agent: agent)) }

  public static func removeAgent(_ agent: String) -> ControlInput.RequestBody { .removeAgent(.init(agent: agent)) }

  public static func reorderAgents(_ agents: [String]) -> ControlInput.RequestBody {
    .reorderAgents(.init(agents: agents))
  }

  /// The whole new order of the agent's accounts, the default account being `nil`.
  public static func reorderAccounts(agent: String, _ order: [String?]) -> ControlInput.RequestBody {
    .reorderAccounts(.init(agent: agent, accounts: order))
  }

  /// A move of `id` by `step` places in `order`; nil when it would not move.
  public static func moved(_ order: [String?], _ id: String?, by step: Int) -> [String?]? {
    guard let from = order.firstIndex(of: id) else { return nil }
    let to = from + step
    guard to >= 0, to < order.count, to != from else { return nil }
    var next = order
    next.remove(at: from)
    next.insert(id, at: to)
    return next
  }

  public static func setDisabled(agent: String, account: String?, _ disabled: Bool) -> ControlInput.RequestBody {
    .setAccountDisabled(.init(agent: agent, account: account, disabled: disabled))
  }

  public static func setSharing(account: String, _ share: Bool) -> ControlInput.RequestBody {
    .setAccountSharing(.init(account: account, share: share))
  }

  public static func startLogin(agent: String, account: String?) -> ControlInput.RequestBody {
    .startAccountLogin(.init(agent: agent, account: reference(account)))
  }

  public static func cancelLogin(agent: String, account: String?) -> ControlInput.RequestBody {
    .cancelAccountLogin(.init(agent: agent, account: reference(account)))
  }

  public static func inspectTrash(account: String) -> ControlInput.RequestBody {
    .inspectAccountTrash(.init(account: account))
  }

  public static func delete(account: String, trashDirectory: Bool) -> ControlInput.RequestBody {
    .deleteAccount(.init(account: account, trashDirectory: trashDirectory))
  }

  /// A provider setting's new value; nil clears the choice (a switch goes back to its default, a choice follows each
  /// account's own configuration).
  public static func setProviderSetting(
    agent: String, setting: String, _ value: ControlInput.SettingValue?
  ) -> ControlInput.RequestBody {
    .setProviderSetting(.init(agent: agent, setting: setting, value: value))
  }

  public static func checkCLIs() -> ControlInput.RequestBody { .checkAgentClis(.init()) }

  public static func updateCLI(_ agent: String) -> ControlInput.RequestBody { .updateAgentCli(.init(agent: agent)) }

  public static func refreshQuotas() -> ControlInput.RequestBody { .refreshAccountQuotas(.init()) }

  /// The checked write of an agent's tags, replacing the list: the daemon trims them, drops empty and repeated ones.
  public static func tags(agent: String, _ tags: [String]) -> ControlInput.RequestBody.UpdateSettings {
    ControlInput.RequestBody.UpdateSettings(agentTags: [agent: tags])
  }

  /// The versioned path an agent's tags are written under.
  public static func tagsPath(_ agent: String) -> String { "agent_tags.\(agent)" }

  public static func readMcp(agent: String, account: String?, refresh: Bool) -> ControlInput.RequestBody {
    .readAccountMcpInventory(
      .init(agent: agent, account: reference(account), refresh: refresh ? true : nil))
  }

  public static func mcpSignIn(agent: String, account: String?, server: String) -> ControlInput.RequestBody {
    .signInAccountMcpServer(.init(agent: agent, account: reference(account), server: server))
  }

  public static func mcpSignOut(agent: String, account: String?, server: String) -> ControlInput.RequestBody {
    .signOutAccountMcpServer(.init(agent: agent, account: reference(account), server: server))
  }

  public static func mcpCancelSignIn(agent: String, account: String?, server: String) -> ControlInput.RequestBody {
    .cancelAccountMcpSignIn(.init(agent: agent, account: reference(account), server: server))
  }

  /// Reads a local MCP server's definition from the account's configuration, for Copy to Connectors.
  public static func mcpServerDefinition(agent: String, account: String?, server: String) -> ControlInput.RequestBody {
    .readAccountMcpServer(.init(agent: agent, account: reference(account), server: server))
  }
}

/// The tags the whole application offers to pick from: the distinct tags across the agents' lists, tags that differ
/// only in case being one, shown in the spelling met first (`components/form/tagVocabulary.ts`).
public enum TagVocabulary {
  public static func offered(_ lists: [[String]]) -> [String] {
    var seen: [String: String] = [:]
    for tags in lists {
      for tag in tags where seen[tag.lowercased()] == nil { seen[tag.lowercased()] = tag }
    }
    return seen.values.sorted { $0.localizedCompare($1) == .orderedAscending }
  }
}
