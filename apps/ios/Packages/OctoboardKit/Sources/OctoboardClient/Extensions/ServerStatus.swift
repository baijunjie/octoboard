import Foundation
import OctoboardProtocol

/// One MCP server of the Connectors tab, a connector's or one a plugin declares, as its row, its status badge and its
/// details see it: ported from the facts the desktop window's `InstalledConnectors.tsx` and `PluginServerRow.tsx` hand
/// `ServerStatusBadge.tsx`.
public struct LibraryServer: Equatable, Sendable {
  /// The connector's id, or the plugin's.
  public var `extension`: String
  /// The plugin's server name; nil for a connector.
  public var server: String?
  /// The name the row shows and the details are about.
  public var name: String
  /// The server is turned off, or its plugin is.
  public var off: Bool
  public var secretNotSet: Bool
  /// The variables the login shell's environment does not set, as the daemon last captured it.
  public var missingVariables: [String]
  /// Whether the app signs in to the server with OAuth.
  public var oauth: Bool
  public var signIn: ControlOutput.ConnectorSignIn?
  /// The latest connection test, as the library lists it.
  public var connection: ControlOutput.ConnectionCheck?
  /// The agents that run their own server of this name instead.
  public var overriddenBy: [ControlOutput.ServerOverriddenBy]
  /// Whether the server's definition can be shown, and so edited (Edit) or configured (Configure).
  public var known: Bool

  /// The server of the connector `connector`.
  public init(connector: ControlOutput.ExtensionPackage) {
    let known = connector.connector.map(ConnectorWords.isKnown) ?? false
    self.extension = connector.id
    self.server = nil
    self.name = connector.name
    self.off = !connector.enabled
    self.secretNotSet = known && connector.connector.map(ConnectorWords.hasUnsetSecret) == true
    self.missingVariables = connector.connectorMissingVariables ?? []
    self.oauth = ConnectorWords.signsInWithOAuth(connector)
    self.signIn = connector.connectorSignIn
    self.connection = connector.connection
    self.overriddenBy = connector.overriddenBy ?? []
    self.known = known
  }

  /// The MCP server `server` of the plugin `plugin`.
  public init(plugin: ControlOutput.ExtensionPackage, server: ControlOutput.PluginServer) {
    self.extension = plugin.id
    self.server = server.name
    self.name = server.name
    self.off = !ExtensionModel.serverEnabled(plugin, server.name)
    self.secretNotSet = PluginServerWords.hasUnsetSecret(server)
    self.missingVariables = server.missingVariables ?? []
    self.oauth = server.oauth != nil
    self.signIn = server.signIn
    self.connection = server.connection
    self.overriddenBy = server.overriddenBy ?? []
    self.known = PluginServerWords.knownDefinition(server) != nil
  }

  /// Whether the server is a plugin's, whose off state and missing values are worded in a plugin server's terms.
  public var pluginServer: Bool { server != nil }

  /// What the app keeps per server (a connection test under way): the extension's id, with the plugin server's name.
  public var key: String { Self.key(`extension`, server) }

  public static func key(_ extension: String, _ server: String?) -> String {
    server.map { "\(`extension`)\u{0}\($0)" } ?? `extension`
  }

  /// Where the sign-in stands, for a server the app signs in to; nil for any other.
  public var signInState: ControlOutput.ConnectorSignInState? {
    oauth ? ConnectorWords.signInState(signIn) : nil
  }

  /// Whether a browser sign-in to the server waits now, as the daemon's listing says: started on the daemon's computer,
  /// since the app never starts one.
  public var signingIn: Bool { oauth && ConnectorWords.signInWaits(signIn) }

  /// The one status the row shows.
  public var status: ServerStatus {
    ServerStatus(
      off: off, secretNotSet: secretNotSet, missingVariables: missingVariables, signingIn: signingIn,
      signIn: signInState, connection: connection, overridden: !overriddenBy.isEmpty)
  }

  /// The sign-in actions the row offers.
  public var signInActions: ConnectorWords.SignInActions {
    ConnectorWords.signInActions(oauth: oauth, signIn: signIn)
  }
}

/// How a status reads: the colour of its badge.
public enum StatusTone: Sendable {
  case neutral, warning, danger, accent, success
}

/// The one status of a connector's or plugin server's row, the most pressing of what is known winning, ported from the
/// desktop window's `settings/extensions/mainStatus.ts`: turned off, then a secret or variables not set, then a sign-in
/// that waits for the browser, is missing or has expired, then a connection test that did not connect (needs
/// credentials, unreachable, failed, not tried), then an agent's own server in its place, then connected (with its tool
/// count), then signed in. A server nothing is known of reads as not tested, so that its row always has a status to
/// open the details from.
public enum ServerStatus: Equatable, Sendable {
  case disabled, secretNotSet, variablesNotSet, valuesNotSet, signingIn, expired, signedOut
  case authRequired, unreachable, failed, leftOut, overridden
  case connected(tools: Int?)
  case signedIn, notTested

  public init(
    off: Bool, secretNotSet: Bool, missingVariables: [String], signingIn: Bool,
    signIn: ControlOutput.ConnectorSignInState?, connection: ControlOutput.ConnectionCheck?, overridden: Bool
  ) {
    let variables = !missingVariables.isEmpty
    let result = connection.map(ConnectionWords.result)
    if off {
      self = .disabled
    } else if secretNotSet || variables {
      self = secretNotSet && variables ? .valuesNotSet : secretNotSet ? .secretNotSet : .variablesNotSet
    } else if signingIn {
      self = .signingIn
    } else if signIn == .expired {
      self = .expired
    } else if signIn == .signedOut {
      self = .signedOut
    } else if result == .authRequired {
      self = .authRequired
    } else if result == .unreachable {
      self = .unreachable
    } else if result == .failed {
      self = .failed
    } else if result == .leftOut {
      self = .leftOut
    } else if overridden {
      self = .overridden
    } else if result == .connected {
      self = .connected(tools: connection?.tools)
    } else if signIn == .signedIn {
      self = .signedIn
    } else {
      self = .notTested
    }
  }

  public var tone: StatusTone {
    switch self {
    case .disabled, .leftOut, .notTested: .neutral
    case .secretNotSet, .variablesNotSet, .valuesNotSet, .signedOut, .authRequired, .overridden: .warning
    case .expired, .unreachable, .failed: .danger
    case .signingIn: .accent
    case .connected, .signedIn: .success
    }
  }

  /// The message key of the status's words.
  public var wordsKey: String {
    switch self {
    case .disabled: "settings.extensions.disabled.badge"
    case .secretNotSet: "settings.extensions.serverStatus.secretNotSet"
    case .variablesNotSet: "settings.extensions.serverStatus.variablesNotSet"
    case .valuesNotSet: "settings.extensions.serverStatus.valuesNotSet"
    case .signingIn: "settings.extensions.serverStatus.signingIn"
    case .expired: "settings.extensions.connector.signIn.expired"
    case .signedOut: "settings.extensions.connector.signIn.signedOut"
    case .signedIn: "settings.extensions.connector.signIn.signedIn"
    case .authRequired: ConnectionWords.resultKey(.authRequired)
    case .unreachable: ConnectionWords.resultKey(.unreachable)
    case .failed: ConnectionWords.resultKey(.failed)
    case .leftOut: ConnectionWords.resultKey(.leftOut)
    case .overridden: "settings.extensions.overridden.badge"
    case .connected: ConnectionWords.resultKey(.connected)
    case .notTested: "settings.extensions.serverStatus.notTested"
    }
  }

  /// The tools a connected server listed, for the badge after the status: none at zero or where no count is known.
  public var toolBadge: Int? {
    if case .connected(let tools?) = self, tools > 0 { return tools }
    return nil
  }
}

/// How the result of a connection test reads, ported from the desktop window's `connectionResult.ts` and
/// `connectionTests.tsx`: one normaliser and one set of words for the row's status and its details.
public enum ConnectionWords {
  /// How a test ended; a result this build does not know (a newer daemon's) reads as failed, which says only that the
  /// server did not connect.
  public static func result(_ connection: ControlOutput.ConnectionCheck) -> ControlOutput.ConnectionResult {
    if case .unrecognized = connection.result { return .failed }
    return connection.result
  }

  public static func resultKey(_ result: ControlOutput.ConnectionResult) -> String {
    switch result {
    case .connected: "settings.extensions.connection.connected"
    case .authRequired: "settings.extensions.connection.authRequired"
    case .unreachable: "settings.extensions.connection.unreachable"
    case .leftOut: "settings.extensions.connection.leftOut"
    case .failed, .unrecognized: "settings.extensions.connection.failed"
    }
  }

  public static func tone(_ result: ControlOutput.ConnectionResult) -> StatusTone {
    switch result {
    case .connected: .success
    case .authRequired: .warning
    case .leftOut: .neutral
    case .unreachable, .failed, .unrecognized: .danger
    }
  }

  /// A message key with its arguments.
  public struct Words: Equatable, Sendable {
    public var key: String
    public var arguments: [String]

    public init(_ key: String, _ arguments: [String] = []) {
      self.key = key
      self.arguments = arguments
    }
  }

  /// The short account of why a test ended as it did, in the app's words: the reason a launch would leave the server
  /// out for (a code this build does not know is named as it is), else what a test that did not connect found, with the
  /// number it names. Nil where the result's own words say all there is: a connected server, or a finding this build
  /// does not know.
  public static func note(_ connection: ControlOutput.ConnectionCheck) -> Words? {
    if let reason = connection.reason {
      switch reason {
      case .noServer: return Words("settings.extensions.connection.reason.noServer")
      case .variableNotSet: return Words("settings.extensions.connection.reason.variableNotSet")
      case .secretNotSet: return Words("settings.extensions.connection.reason.secretNotSet")
      case .definitionUnreadable: return Words("settings.extensions.connection.reason.definitionUnreadable")
      case .givenUnreadable: return Words("settings.extensions.connection.reason.givenUnreadable")
      case .unrecognized(let code): return Words("settings.extensions.connection.reason.unknown", [code])
      }
    }
    guard let failure = connection.failure else { return nil }
    let prefix = "settings.extensions.connection.failure."
    switch failure {
    case .httpStatus:
      return connection.status.map { Words(prefix + "httpStatus", [String($0)]) } ?? Words(prefix + "httpStatusNoCode")
    case .processExited:
      return connection.exitCode.map { Words(prefix + "processExitedCode", [String($0)]) }
        ?? Words(prefix + "processExited")
    case .signInNeeded: return Words(prefix + "signInNeeded")
    case .timedOut: return Words(prefix + "timedOut")
    case .connectFailed: return Words(prefix + "connectFailed")
    case .transportFailed: return Words(prefix + "transportFailed")
    case .requestRefused: return Words(prefix + "requestRefused")
    case .sessionEnded: return Words(prefix + "sessionEnded")
    case .noAnswer: return Words(prefix + "noAnswer")
    case .answerNotJson: return Words(prefix + "answerNotJson")
    case .toolsNotAList: return Words(prefix + "toolsNotAList")
    case .outputTooLarge: return Words(prefix + "outputTooLarge")
    case .noSseEndpoint: return Words(prefix + "noSseEndpoint")
    case .commandNotFound: return Words(prefix + "commandNotFound")
    case .startFailed: return Words(prefix + "startFailed")
    case .serverError: return Words(prefix + "serverError")
    case .internalError: return Words(prefix + "internalError")
    case .unrecognized: return nil
    }
  }

  /// The server's own words or the system's text about why, which the daemon passes on as they came: a detail beside
  /// the note in the app's words, never in its place, and none beside a reason a launch would leave the server out for.
  public static func detail(_ connection: ControlOutput.ConnectionCheck) -> String? {
    guard connection.reason == nil, let message = connection.message, !message.isEmpty else { return nil }
    return message
  }

  /// The tools a connected server listed, for the details' own badge (zero included); nil for any other result or where
  /// no count is known.
  public static func tools(_ connection: ControlOutput.ConnectionCheck) -> Int? {
    result(connection) == .connected ? connection.tools : nil
  }
}

/// Why an expired sign-in expired and what to do, in the app's words, ported from the desktop window's
/// `signInExpiryWords` (`ConnectorSignIn.tsx`): the daemon's code for it (the server's address moved, and for a
/// plugin's server what moved it), else the plain statement that it expired, which the daemon's or the server's own
/// words in `error` may go with.
public enum SignInWords {
  public static func expiryKey(_ signIn: ControlOutput.ConnectorSignIn?, pluginServer: Bool) -> String {
    if case .addressChanged? = signIn?.expiry {
      guard pluginServer else { return "settings.extensions.connector.signIn.expiredAddress" }
      switch signIn?.addressChangedThrough {
      case .variable?: return "settings.extensions.pluginServer.signIn.expiredVariable"
      case .update?: return "settings.extensions.pluginServer.signIn.expiredUpdate"
      case .environment?: return "settings.extensions.pluginServer.signIn.expiredEnvironment"
      default: return "settings.extensions.pluginServer.signIn.expiredAddress"
      }
    }
    return pluginServer
      ? "settings.extensions.pluginServer.signIn.expiredNoWhy" : "settings.extensions.connector.signIn.expiredNoWhy"
  }

  /// That sessions cannot use the server until it is signed in, in a connector's or a plugin server's terms.
  public static func signedOutKey(pluginServer: Bool) -> String {
    pluginServer
      ? "settings.extensions.pluginServer.signIn.signedOutNote" : "settings.extensions.connector.signIn.signedOutNote"
  }
}

/// Which agents run their own MCP server of a library server's name in its place, and where theirs comes from, ported
/// from the desktop window's `OverriddenNote.tsx`.
public enum OverrideWords {
  /// Where one agent's server comes from, with the account or project named where the device holds it.
  public enum Source: Equatable, Sendable {
    case account
    case accountNamed(String)
    case project(String)
    case projectGone
    /// A source this build does not know (a newer daemon's), said neutrally.
    case unknown
  }

  public static func source(
    _ entry: ControlOutput.ServerOverriddenBy, accountName: String?, projectName: String?
  ) -> Source {
    switch entry.source {
    case .accountConfig: accountName.map(Source.accountNamed) ?? .account
    case .projectConfig: projectName.map(Source.project) ?? .projectGone
    case .unrecognized: .unknown
    }
  }

  /// The message key of a source's line, which takes the agent first and the account or project after it.
  public static func lineKey(_ source: Source) -> String {
    switch source {
    case .account: "settings.extensions.overridden.account"
    case .accountNamed: "settings.extensions.overridden.accountNamed"
    case .project: "settings.extensions.overridden.project"
    case .projectGone: "settings.extensions.overridden.projectGone"
    case .unknown: "settings.extensions.overridden.unknownSource"
    }
  }
}
