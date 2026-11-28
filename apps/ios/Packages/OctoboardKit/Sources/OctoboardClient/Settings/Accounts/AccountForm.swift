import Foundation
import OctoboardProtocol

/// The add and edit form of an account, ported from `AccountDialog.tsx` and `settings/accounts/agentAccounts.ts`.
public enum AccountForm {
  /// What a typed account name collides with.
  public enum Collision: Equatable, Sendable {
    /// Another account of the same agent, by its stored name.
    case account(String)
    /// The agent's default account, under the name it is shown by.
    case defaultAccount(String)
    /// The word the daemon reserves for the default account, as typed.
    case reserved(String)
  }

  /// The daemon's language-independent key for the default account, which no other account may take.
  static let reservedName = "Default"

  /// Compared trimmed and case-insensitively as the daemon does; `lowercased()` and not a locale-aware variant,
  /// deliberately, to match the daemon's locale-independent lowercasing.
  private static func key(_ name: String) -> String {
    name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  }

  /// The account name `typed` collides with within `agent`. `editing` is the account being edited, which does not
  /// collide with itself. `defaultName` is nil when the default account's own name is being edited: it only collides
  /// with the accounts then, not with itself.
  public static func collision(
    _ typed: String, agent: String, accounts: [ControlOutput.Account], defaultName: String?, editing: String? = nil
  ) -> Collision? {
    let wanted = key(typed)
    if let defaultName {
      if wanted == key(defaultName) { return .defaultAccount(defaultName) }
      if wanted == key(reservedName) { return .reserved(typed.trimmingCharacters(in: .whitespacesAndNewlines)) }
    }
    return accounts.first { $0.agent == agent && $0.id != editing && key($0.name) == wanted }.map { .account($0.name) }
  }

  /// The first `<base>-<number>` no directory in `occupied` has, as the form proposes it for a new account.
  public static func nextConfigDir(base: String, occupied: [String], paths: HostPaths) -> String {
    func normalize(_ path: String) -> String {
      var full = path.trimmingCharacters(in: .whitespacesAndNewlines)
      if let home = paths.home, HostPath.isHomeRelative(full, windows: paths.windows) {
        full = home + full.dropFirst()
      }
      while full.count > 1, let last = full.last, last == "/" || (paths.windows && last == "\\") { full.removeLast() }
      return paths.windows ? full.replacingOccurrences(of: "/", with: "\\").lowercased() : full
    }
    let taken = Set(occupied.map(normalize))
    var number = 1
    while taken.contains(normalize("\(base)-\(number)")) { number += 1 }
    return "\(base)-\(number)"
  }

  /// Whether `path` is absolute or starts with `~`, which the daemon expands.
  public static func isAbsoluteOrHome(_ path: String, paths: HostPaths) -> Bool {
    let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
    return HostPath.isAbsolute(trimmed, windows: paths.windows)
      || HostPath.isHomeRelative(trimmed, windows: paths.windows)
  }

  /// The default config directory of a provider as the form proposes it: its own, under the host's home.
  public static func defaultConfigDir(_ provider: ControlOutput.ProviderInfo?) -> String? {
    provider.map { "~/\($0.defaultConfigDir)" }
  }

  /// The fields of an account the form edits, as the form holds them.
  public struct Draft: Equatable, Sendable {
    public var name: String
    public var configDir: String

    public init(name: String, configDir: String) {
      self.name = name
      self.configDir = configDir
    }

    public init(_ account: ControlOutput.Account) { self.init(name: account.name, configDir: account.configDir) }
  }

  public static func create(agent: String, _ draft: Draft) -> ControlInput.RequestBody {
    .createAccount(.init(agent: agent, name: draft.name, configDir: draft.configDir))
  }

  /// The edit of `account`: only a field the user changed is sent, so a change another client made to the other one is
  /// neither overwritten nor in conflict. Nil when nothing changed.
  public static func update(
    account: String, draft: Draft, read: Draft, versions: [String: Int]
  ) -> ControlInput.RequestBody? {
    var request = ControlInput.RequestBody.UpdateAccount(account: account)
    var changed: [String] = []
    if draft.name != read.name {
      request.name = draft.name
      changed.append("name")
    }
    if draft.configDir != read.configDir {
      request.configDir = draft.configDir
      changed.append("config_dir")
    }
    guard !changed.isEmpty else { return nil }
    request.baseVersions = ConcurrentEdit.baseVersions(versions, for: changed)
    return .updateAccount(request)
  }

  /// Renames the agent's default account; a blank name clears it back to the client's own word.
  public static func renameDefault(agent: String, name: String) -> ControlInput.RequestBody {
    .setDefaultAccountName(.init(agent: agent, name: name))
  }

  /// Takes what the record holds now into the form, as `ProjectForm.follow` does: a field that changed elsewhere shows
  /// the current value, and the form is based on the new versions. Returns the fields the user had edited that were
  /// replaced.
  public static func follow(
    _ draft: inout Draft, read: inout Draft, versions: inout [String: Int], stored: ControlOutput.Account
  ) -> [String] {
    var follow = EditFollow(versions: versions, current: stored.versions)
    follow.take("name", &draft.name, &read.name, stored.name)
    follow.take("config_dir", &draft.configDir, &read.configDir, stored.configDir)
    follow.rebaseRest()
    versions = follow.versions
    return follow.edited
  }
}
