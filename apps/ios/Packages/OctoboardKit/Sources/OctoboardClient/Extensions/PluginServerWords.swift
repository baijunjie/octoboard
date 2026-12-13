import Foundation
import OctoboardProtocol

/// What the Connectors tab asks of the MCP servers the installed plugins declare, ported from the desktop window's
/// `connectorWords.ts`, `InstalledConnectors.tsx` and `ServerAttention.tsx`.
public enum PluginServerWords {
  /// One MCP server of an installed plugin, as a row of From plugins.
  public struct Row: Identifiable, Equatable, Sendable {
    public var plugin: ControlOutput.ExtensionPackage
    public var server: ControlOutput.PluginServer

    public var id: String { LibraryServer.key(plugin.id, server.name) }
  }

  /// The MCP servers the installed plugins declare, sorted by plugin and then by name, those that match `query` by
  /// name, target or plugin name.
  public static func rows(_ packages: [ControlOutput.ExtensionPackage], query: String) -> [Row] {
    let plugins = packages.filter { $0.kind == .plugin }.sorted {
      $0.name.localizedCompare($1.name) == .orderedAscending
    }
    return plugins.flatMap { plugin in
      (plugin.pluginServers ?? []).sorted { $0.name.localizedCompare($1.name) == .orderedAscending }.map {
        Row(plugin: plugin, server: $0)
      }
    }.filter { ExtensionModel.textMatches(query, $0.server.name, $0.plugin.name, target($0.server)) }
  }

  /// The definition of a plugin's MCP server where this build can show it; nil for one that could not be read or is of
  /// a kind a newer daemon sent.
  public static func knownDefinition(_ server: ControlOutput.PluginServer) -> ControlOutput.ConnectorServer? {
    guard let definition = server.definition, ConnectorWords.isKnown(definition) else { return nil }
    return definition
  }

  /// The target of a plugin's server as a row shows it; empty where its definition cannot be shown.
  public static func target(_ server: ControlOutput.PluginServer) -> String {
    knownDefinition(server).map(ConnectorWords.target) ?? ""
  }

  /// Whether a plugin's MCP server has a value of the secret kind that is not set (one given to a variable, an
  /// environment variable or a header, or its OAuth client secret): a launch leaves such a server out.
  public static func hasUnsetSecret(_ server: ControlOutput.PluginServer) -> Bool {
    func unset(_ value: ControlOutput.ConnectorValue?) -> Bool {
      if case .secret(let secret) = value { return !secret.set }
      return false
    }
    return [server.variables, server.env, server.headers].contains { ($0 ?? [:]).values.contains(where: unset) }
      || unset(server.oauth?.clientSecret)
  }

  /// The variables a plugin server's URL names that nothing gives a value yet, by name: those a sign-in waits for.
  public static func urlVariablesMissing(_ server: ControlOutput.PluginServer) -> [String] {
    let missing = server.missingVariables ?? []
    return (server.namedVariables ?? []).filter { $0.places.contains(.url) && missing.contains($0.name) }.map(\.name)
  }

  /// The places the plugin's definition names the variable `name` in, in the protocol's order; none once it names it
  /// no more.
  public static func places(_ server: ControlOutput.PluginServer, _ name: String) -> [ControlOutput.PluginServerPlace] {
    server.namedVariables?.first { $0.name == name }?.places ?? []
  }

  /// The message key of a place a variable is named in; nil for a place this build does not know, which is left out.
  public static func placeKey(_ place: ControlOutput.PluginServerPlace) -> String? {
    switch place {
    case .command: "settings.extensions.pluginServer.place.command"
    case .args: "settings.extensions.pluginServer.place.args"
    case .url: "settings.extensions.pluginServer.place.url"
    case .env: "settings.extensions.pluginServer.place.env"
    case .headers: "settings.extensions.pluginServer.place.headers"
    case .unrecognized: nil
    }
  }

  /// The plugin's MCP server `name` as the library holds it now; nil once it is gone (the plugin, or the server in its
  /// current version).
  public static func server(
    _ packages: [ControlOutput.ExtensionPackage], plugin: String, name: String
  ) -> (plugin: ControlOutput.ExtensionPackage, server: ControlOutput.PluginServer)? {
    guard let pkg = packages.first(where: { $0.id == plugin }),
      let server = pkg.pluginServers?.first(where: { $0.name == name })
    else { return nil }
    return (pkg, server)
  }
}
