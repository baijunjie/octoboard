import Foundation
import OctoboardProtocol

/// The Import MCP JSON dialog's rules, ported from the desktop window's `ImportMcpJsonDialog.tsx`.
public enum McpJsonImport {
  /// Whether a parsed server can be created: it has a definition of a type this build knows, and the daemon gave no
  /// reason to skip it. A server of a type a newer daemon knows is shown skipped, never created.
  public static func creatable(_ parsed: ControlOutput.ParsedMcpServer) -> Bool {
    guard let server = parsed.server else { return false }
    return ConnectorWords.isKnown(server) && parsed.skip == nil
  }

  /// The message key of why a server would be skipped, and the field it names for an invalid field; a reason this build
  /// does not know reads as a form a launch cannot give.
  public static func skipKey(_ skip: ControlOutput.McpJsonSkip?) -> (key: String, field: String?) {
    if skip?.reason == .invalidField, let field = skip?.field {
      return ("settings.extensions.mcpJson.skip.fieldNamed", field)
    }
    let reason: String =
      switch skip?.reason {
      case .nameTaken: "name_taken"
      case .nameInvalid: "name_invalid"
      case .noCommandOrUrl: "no_command_or_url"
      case .invalidField: "invalid_field"
      default: "unsupported_transport"
      }
    return ("settings.extensions.mcpJson.skip.\(reason)", nil)
  }

  /// The names of the servers chosen as the list is shown: every one that can be created.
  public static func initiallyChosen(_ servers: [ControlOutput.ParsedMcpServer]) -> Set<String> {
    Set(servers.filter(creatable).map(\.name))
  }

  /// The servers Create creates, in the JSON's order: those chosen that can be created.
  public static func picked(_ servers: [ControlOutput.ParsedMcpServer], chosen: Set<String>)
    -> [ControlOutput.ParsedMcpServer]
  {
    servers.filter { creatable($0) && chosen.contains($0.name) }
  }

  /// Whether a read's refusal says the text is no MCP JSON, which is said under the field.
  public static func isInvalid(_ error: RequestError) -> Bool {
    if case .daemon(let error) = error { return error.code == "mcp_json_invalid" }
    return false
  }

  /// What came of creating the chosen servers one after another: how many were created, and the refusal that stopped
  /// it, if one did.
  public struct Outcome: Sendable {
    public var created: Int
    public var failure: RequestError?
  }

  /// Creates `picked` one after another, stopping at the first refusal.
  @MainActor
  public static func create(_ picked: [ControlOutput.ParsedMcpServer], client: DeviceClient) async -> Outcome {
    var created = 0
    for parsed in picked {
      guard let server = parsed.server.flatMap(ConnectorDraft.serverInput(of:)) else { continue }
      do {
        _ = try await client.request(.createConnector(.init(name: parsed.name, server: server)))
        created += 1
      } catch {
        return Outcome(created: created, failure: error)
      }
    }
    return Outcome(created: created, failure: nil)
  }
}
