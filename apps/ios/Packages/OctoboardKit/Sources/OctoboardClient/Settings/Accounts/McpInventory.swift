import Foundation
import Observation
import OctoboardProtocol

/// The MCP inventory of one account, read when the screen opens and again, with the refresh flag, on request, with the
/// sign-ins and sign-outs of its servers, ported from `useAccountMcpInventory.tsx`. The last answer stays while a later
/// reading runs, which for Claude Code can take over a minute; one reading at a time. The daemon answers every reading
/// within its own deadline, so there is no ceiling here. It also runs the sign-ins and sign-outs of the account's
/// servers, one per server: a failure of one, or a refusal, goes to the error center, even after the screen has gone,
/// and a success reads the inventory again, the server's run going on, settling, until that reading has answered, so
/// its control does not flicker back to the old state.
@MainActor
@Observable
public final class McpInventoryModel {
  /// What the last reading came to: an inventory (which may say the account could not be read), or the request's own
  /// refusal (nil when the connection was lost).
  public enum Answer: Equatable, Sendable {
    case inventory(ControlOutput.AccountMcpInventory)
    case failure(DaemonError?)
  }

  public enum Action: Equatable, Sendable { case signIn, signOut }

  /// The sign-in to or sign-out of a server that the screen has asked for and not yet seen end.
  public struct Run: Equatable, Sendable {
    public var action: Action
    /// The answer is in and has succeeded; the inventory is being read again for the new state.
    public var settling = false
    /// A cancel of the sign-in is out.
    public var cancelling = false
  }

  /// The words of what the model reports itself, which the screen supplies in its language.
  public struct Words {
    public var signInFailedTitle: String
    public var signOutFailedTitle: String
    public var cancelFailedTitle: String
    /// The sentence of a sign-in or sign-out that did not finish: for the action, whether it timed out, and the server.
    public var summary: (Action, Bool, String) -> String

    public init(
      signInFailedTitle: String, signOutFailedTitle: String, cancelFailedTitle: String,
      summary: @escaping (Action, Bool, String) -> String
    ) {
      self.signInFailedTitle = signInFailedTitle
      self.signOutFailedTitle = signOutFailedTitle
      self.cancelFailedTitle = cancelFailedTitle
      self.summary = summary
    }
  }

  /// How long a reading takes to count as slow: connecting to servers that do not answer can keep the account's CLI
  /// waiting for tens of seconds.
  public static let slowReading = Duration.seconds(15)

  public private(set) var answer: Answer?
  public private(set) var reading = false
  public private(set) var slow = false
  /// How many answers have arrived, so a failure that repeats in the same words can be told from the one before.
  public private(set) var attempt = 0
  public private(set) var runs: [String: Run] = [:]

  @ObservationIgnored private let client: DeviceClient
  @ObservationIgnored private let agent: String
  @ObservationIgnored private let account: String?
  @ObservationIgnored private let words: Words
  @ObservationIgnored private var busy = false
  @ObservationIgnored private var rereadQueued = false
  @ObservationIgnored private var started = false

  public init(client: DeviceClient, agent: String, account: String?, words: Words) {
    self.client = client
    self.agent = agent
    self.account = account
    self.words = words
  }

  /// Reads the inventory, once, as the screen opens.
  public func start() {
    guard !started else { return }
    started = true
    read(refresh: false)
  }

  /// Reads again with the refresh flag, unless a reading is under way.
  public func refresh() { read(refresh: true) }

  public func signIn(_ server: String) { beginAuth(server, .signIn) }
  public func signOut(_ server: String) { beginAuth(server, .signOut) }

  /// Ends the sign-in to `server` that is running.
  public func cancelSignIn(_ server: String) {
    runs[server]?.cancelling = true
    Task {
      do {
        _ = try await client.request(AccountRequests.mcpCancelSignIn(agent: agent, account: account, server: server))
      } catch RequestError.daemon(let error) {
        runs[server]?.cancelling = false
        // The sign-in ended as the cancel went out, and its own answer is on its way.
        if error.code != "mcp_sign_in_not_running" { client.report(error, title: words.cancelFailedTitle) }
      } catch {
        runs[server]?.cancelling = false
      }
    }
  }

  private func read(refresh: Bool) {
    guard !busy else { return }
    busy = true
    reading = true
    ask(refresh: refresh)
  }

  private func ask(refresh: Bool) {
    let slowTimer = Task {
      try? await Task.sleep(for: Self.slowReading)
      if !Task.isCancelled { slow = true }
    }
    Task {
      let next: Answer
      do {
        let reply = try await client.request(AccountRequests.readMcp(agent: agent, account: account, refresh: refresh))
        if case .accountMcpInventoryRead(let read) = reply {
          next = .inventory(read.inventory)
        } else {
          next = .failure(nil)
        }
      } catch RequestError.daemon(let error) {
        next = .failure(error)
      } catch {
        next = .failure(nil)
      }
      slowTimer.cancel()
      settle(next)
    }
  }

  private func settle(_ next: Answer) {
    slow = false
    answer = next
    attempt += 1
    if rereadQueued {
      rereadQueued = false
      ask(refresh: true)
      return
    }
    busy = false
    reading = false
    runs = runs.filter { !$0.value.settling }
  }

  private func beginAuth(_ server: String, _ action: Action) {
    guard runs[server] == nil else { return }
    runs[server] = Run(action: action)
    let body =
      action == .signIn
      ? AccountRequests.mcpSignIn(agent: agent, account: account, server: server)
      : AccountRequests.mcpSignOut(agent: agent, account: account, server: server)
    Task {
      do {
        let reply = try await client.request(body)
        if case .accountMcpServerAuthEnded(let ended) = reply {
          authEnded(server, action, ended.outcome)
        } else {
          runs[server] = nil
        }
      } catch RequestError.daemon(let error) {
        // A request the daemon refused is over for the screen, and nothing is read again.
        runs[server] = nil
        client.report(error, title: title(action))
      } catch {
        runs[server] = nil
      }
    }
  }

  private func title(_ action: Action) -> String {
    action == .signIn ? words.signInFailedTitle : words.signOutFailedTitle
  }

  private func authEnded(_ server: String, _ action: Action, _ outcome: ControlOutput.McpServerAuthOutcome) {
    switch outcome.status {
    case .succeeded:
      runs[server]?.settling = true
      if busy { rereadQueued = true } else { read(refresh: true) }
    case .cancelled:
      runs[server] = nil
    default:
      runs[server] = nil
      let timedOut = outcome.status == .timedOut && action == .signIn
      let summary = words.summary(action, timedOut, server)
      let message = outcome.detail.map { "\(summary)\n\($0)" } ?? summary
      // Raised worded already: the code is listed in `DaemonWording.appWordedCodes`.
      client.report(DaemonError(code: "mcp_server_auth_failed", message: message), title: title(action))
    }
  }
}
