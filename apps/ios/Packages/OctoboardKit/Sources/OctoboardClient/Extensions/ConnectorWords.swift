import Foundation
import OctoboardProtocol

/// How the Connectors tab words a connector's server and its sign-in, ported from the desktop window's
/// `settings/extensions/connectorWords.ts` and `useConnectorSignIns.tsx`.
public enum ConnectorWords {
  /// Whether `server` is of a type this build knows how to show and edit; a newer daemon's other types are shown
  /// neutrally.
  public static func isKnown(_ server: ControlOutput.ConnectorServer) -> Bool {
    switch server {
    case .local, .remote: true
    case .unrecognized: false
    }
  }

  /// Whether `server` is a local command (true) or a remote server (false); nil for a type this build does not know.
  public static func isLocal(_ server: ControlOutput.ConnectorServer) -> Bool? {
    switch server {
    case .local: true
    case .remote: false
    case .unrecognized: nil
    }
  }

  /// What a connector's server reaches, in one line: its command line, or the URL; empty for a type this build does not
  /// know.
  public static func target(_ server: ControlOutput.ConnectorServer) -> String {
    switch server {
    case .local(let local): commandLine(local.command, local.args)
    case .remote(let remote): remote.url
    case .unrecognized: ""
    }
  }

  /// Whether the server has a value of the secret kind that is not set (an environment variable, a header or an OAuth
  /// client secret): a launch leaves such a connector out, so sessions do not get it.
  public static func hasUnsetSecret(_ server: ControlOutput.ConnectorServer) -> Bool {
    func unset(_ value: ControlOutput.ConnectorValue?) -> Bool {
      if case .secret(let secret) = value { return !secret.set }
      return false
    }
    switch server {
    case .local(let local): return local.env.values.contains(where: unset)
    case .remote(let remote):
      return remote.headers.values.contains(where: unset) || unset(remote.oauth?.clientSecret)
    case .unrecognized: return false
    }
  }

  /// Whether `connector`'s server signs in with OAuth.
  public static func signsInWithOAuth(_ connector: ControlOutput.ExtensionPackage) -> Bool {
    if case .remote(let remote) = connector.connector { return remote.oauth != nil }
    return false
  }

  /// Where a sign-in stands, an unknown state (or none) read as signed out.
  public static func signInState(_ signIn: ControlOutput.ConnectorSignIn?) -> ControlOutput.ConnectorSignInState {
    switch signIn?.state {
    case .signedIn: .signedIn
    case .expired: .expired
    default: .signedOut
    }
  }

  /// Whether a browser sign-in waits now, as the daemon's listing says: started on the daemon's computer, since the app
  /// never starts one.
  public static func signInWaits(_ signIn: ControlOutput.ConnectorSignIn?) -> Bool {
    signIn?.waitingRun != nil
  }

  /// The sign-in actions a connector's or plugin server's row offers in the app: Cancel while a sign-in waits, Sign out
  /// while signed in, held (shown pending and not pressable) while a sign-in waits, as the desktop window's
  /// `ConnectorSignIn.tsx` holds it. Signing in is never offered: the sign-in page returns to the daemon's computer,
  /// where it is done.
  public struct SignInActions: Equatable, Sendable {
    public var cancel: Bool
    public var signOut: Bool
    public var signOutHeld: Bool

    public init(cancel: Bool, signOut: Bool, signOutHeld: Bool = false) {
      self.cancel = cancel
      self.signOut = signOut
      self.signOutHeld = signOutHeld
    }
  }

  /// The sign-in actions of a server that signs in with OAuth (`oauth`) whose sign-in is `signIn`.
  public static func signInActions(oauth: Bool, signIn: ControlOutput.ConnectorSignIn?) -> SignInActions {
    guard oauth else { return SignInActions(cancel: false, signOut: false) }
    let waits = signInWaits(signIn)
    let signedIn = signInState(signIn) == .signedIn
    return SignInActions(cancel: waits, signOut: signedIn, signOutHeld: signedIn && waits)
  }

  /// The agents that start a local server in the connector's working directory, in the daemon's order: the editor's
  /// note names them, and says the other agents leave a connector with a working directory out.
  public static func cwdAgents(_ providers: [ControlOutput.ProviderInfo]) -> [String] {
    providers.filter(\.capabilities.connectorCwd).map(\.id)
  }

  /// Whether a Cancel's refusal says the sign-in had already ended, which its own end answers.
  public static func isSignInOver(_ error: RequestError) -> Bool {
    if case .daemon(let error) = error { return error.code == "connector_sign_in_not_running" }
    return false
  }

  /// The connectors of the library that match `query` by name, description or target, in the library's order.
  public static func connectors(_ packages: [ControlOutput.ExtensionPackage], query: String)
    -> [ControlOutput.ExtensionPackage]
  {
    packages.filter { pkg in
      pkg.kind == .connector
        && ExtensionModel.textMatches(query, pkg.name, pkg.description, pkg.connector.map(target))
    }
  }

  /// The command line a local server starts: the command with its arguments, each quoted as a JSON string where it is
  /// empty or holds whitespace, a quote or a backslash, so the line reads as the command it starts (the UI's
  /// `commandLine` in `settings/extensions/connectorWords.ts`).
  public static func commandLine(_ command: String, _ args: [String]) -> String {
    ([command] + args).map { part in
      let plain =
        !part.isEmpty
        && !part.unicodeScalars.contains { isRegexSpace($0) || "\"'\\".unicodeScalars.contains($0) }
      return plain ? part : quoted(part)
    }.joined(separator: " ")
  }

  /// Whether `scalar` is a space of JavaScript's `\s`: a space separator and tab, vertical tab, form feed, line feed,
  /// carriage return, U+2028, U+2029 and U+FEFF.
  private static func isRegexSpace(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.value {
    case 0x09...0x0D, 0x2028, 0x2029, 0xFEFF: true
    default: scalar.properties.generalCategory == .spaceSeparator
    }
  }

  /// `text` as a JSON string, written as `JSON.stringify` writes it.
  private static func quoted(_ text: String) -> String {
    var result = "\""
    for scalar in text.unicodeScalars {
      switch scalar {
      case "\"": result += "\\\""
      case "\\": result += "\\\\"
      case "\n": result += "\\n"
      case "\r": result += "\\r"
      case "\t": result += "\\t"
      case "\u{08}": result += "\\b"
      case "\u{0C}": result += "\\f"
      default:
        if scalar.value < 0x20 {
          result += String(format: "\\u%04x", scalar.value)
        } else {
          result.unicodeScalars.append(scalar)
        }
      }
    }
    return result + "\""
  }
}
