import Foundation
import OctoboardProtocol
@_exported import OctoboardTestSupport

@testable import OctoboardClient

// MARK: - Time in tests
//
// A test never waits for a clock. Where the code under test has a timer, the timer is injected (`ManualTime`) and the
// test moves the time itself; where the code finishes on its own, the test waits on the state it asserts
// (`eventually`). A test that waits takes a `.timeLimit` trait, which bounds a hang; there is no deadline inside the
// wait, so a machine under load only makes a test slower, never wrong (`docs/standards/tests.md`, "Time in tests").

/// Lets the work already queued on the main actor run, for a test that asserts that something did NOT happen and has
/// nothing to order itself against (no frame or request sent afterwards to wait for). The code under test moves on the
/// main actor, whose queue runs in order, so work its last call queued has run once the yields below have; this is the
/// one place such a window is made, and it spends no time. Where a later frame, request or state can be waited for,
/// wait for that instead: everything queued before it has happened by then.
@MainActor
func afterQueuedWork() async {
  for _ in 0..<32 { await Task.yield() }
}

extension HeartbeatPolicy {
  /// A heartbeat that does not act within a test: no ping, and no silence long enough to close a connection.
  static let idle = HeartbeatPolicy(pingInterval: .seconds(3600), silenceTimeout: .seconds(7200))
}

/// A record of the schema decoded from fixture fields.
func decoded<T: Decodable>(_ fields: ProtocolFixtures.Fields) throws -> T {
  try JSONDecoder().decode(T.self, from: Data(ProtocolFixtures.frame(fields).utf8))
}

func account(_ id: String, agent: String = "claude", name: String? = nil, disabled: Bool = false) throws
  -> ControlOutput.Account
{
  try decoded([
    "id": id, "agent": agent, "name": name ?? id, "config_dir": "/home/dev/.\(id)", "share_default_config": false,
    "share_default_config_incomplete": false, "disabled": disabled, "versions": ProtocolFixtures.Fields(),
  ])
}

func window(
  _ kind: String, used: Double, resetsAt: Int? = nil, minutes: Int? = nil, label: String? = nil
) -> ProtocolFixtures.Fields {
  [
    "kind": kind, "label": label.map { $0 as any Sendable } ?? NSNull(), "used_percent": used,
    "resets_at": resetsAt.map { $0 as any Sendable } ?? NSNull(),
    "window_minutes": minutes.map { $0 as any Sendable } ?? NSNull(),
  ]
}

func quota(
  _ agent: String = "claude", account: String?, email: String? = nil, windows: [ProtocolFixtures.Fields] = [],
  unavailableCode: String? = nil
) throws -> ControlOutput.AccountQuota {
  try decoded([
    "agent": agent, "account": account.map { $0 as any Sendable } ?? NSNull(), "fetched_at": 0, "plan": NSNull(),
    "email": email.map { $0 as any Sendable } ?? NSNull(), "windows": windows,
    "unavailable":
      (unavailableCode.map {
        ["code": $0, "params": ProtocolFixtures.Fields(), "message": "x"] as ProtocolFixtures.Fields
      } as (any Sendable)?)
      ?? NSNull(),
  ])
}

func provider(_ id: String, settings: [ProtocolFixtures.Fields] = []) throws -> ControlOutput.ProviderInfo {
  try decoded(ProtocolFixtures.merged(ProtocolFixtures.provider(id: id, label: id), ["settings": settings]))
}

func workspace(_ fields: ProtocolFixtures.Fields = [:]) throws -> ControlOutput.Workspace {
  try decoded(ProtocolFixtures.workspace(id: "c1", name: "Work", fields))
}

func project(_ fields: ProtocolFixtures.Fields = [:]) throws -> ControlOutput.Project {
  try decoded(ProtocolFixtures.project(id: "p1", workspace: "c1", name: "api", fields))
}

func session(
  _ id: String, project: String? = "p1", status: String = "idle", _ fields: ProtocolFixtures.Fields = [:]
) throws -> ControlOutput.Session {
  try decoded(ProtocolFixtures.session(id: id, workspace: "c1", project: project, title: id, status: status, fields))
}

/// A provider whose capabilities and quota windows differ from the fixture's defaults.
func servedProvider(
  _ id: String, owned: Bool = true, loginFlow: Bool = true, kinds: [String] = ["session", "weekly"],
  creditPeriod: String? = nil, configDir: String = ""
) throws -> ControlOutput.ProviderInfo {
  var fields = ProtocolFixtures.provider(id: id, label: id)
  var capabilities = fields["capabilities"] as? ProtocolFixtures.Fields ?? [:]
  capabilities["owned_accounts"] = owned
  capabilities["login_flow"] = loginFlow
  fields["capabilities"] = capabilities
  var naming: ProtocolFixtures.Fields = ["kinds": kinds, "session_window": "session", "weekly_all_models": false]
  if let creditPeriod { naming["credit_period"] = creditPeriod }
  fields["quota_windows"] = naming
  fields["default_config_dir"] = configDir
  return try decoded(fields)
}
