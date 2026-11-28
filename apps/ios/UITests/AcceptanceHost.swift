import Network
import XCTest

/// A scratch machine `scripts/acceptance/host.mjs` runs on the Mac, for the tests against a real daemon. The path of its
/// connection file comes from the test runner's environment (`TEST_RUNNER_<variable>` when running `test:ui`), never
/// what the file holds.
struct AcceptanceHost: Decodable {
  let name: String
  let sshPort: Int
  let user: String
  let password: String
  let privateKeyFile: String
  /// The same key encrypted with `passphrase`.
  let encryptedKeyFile: String
  let passphrase: String
  let hostKeyFingerprint: String
  let home: String
  let octoboardd: String

  private var keyFolder: URL { URL(fileURLWithPath: home).appendingPathComponent(".ssh") }
  /// The folder that locks the host's authorized keys, which another change to them holds.
  var keyFileLock: URL { keyFolder.appendingPathComponent("authorized_keys.octoboard-lock") }

  /// What the lines of the app's keys on the host are marked with.
  func appKeyMarks() throws -> [String] {
    let file = keyFolder.appendingPathComponent("authorized_keys")
    guard FileManager.default.fileExists(atPath: file.path) else { return [] }
    return try String(contentsOf: file, encoding: .utf8).split(separator: "\n").compactMap {
      let fields = $0.split(separator: " ", maxSplits: 2)
      return fields.count == 3 && fields[2].hasPrefix("Octoboard on ") ? String(fields[2]) : nil
    }
  }

  /// Takes the lines of the app's keys out of the host's file, where the app can sign in no more to do it.
  func dropAppKeys() throws {
    let file = keyFolder.appendingPathComponent("authorized_keys")
    let lines = try String(contentsOf: file, encoding: .utf8).split(separator: "\n", omittingEmptySubsequences: false)
    try Data(lines.filter { !$0.contains(" Octoboard on ") }.joined(separator: "\n").utf8).write(to: file)
  }

  static func file(_ variable: String) throws -> String {
    guard let file = ProcessInfo.processInfo.environment[variable], !file.isEmpty else {
      throw XCTSkip("Set TEST_RUNNER_\(variable) to the connection file of a running acceptance host.")
    }
    return file
  }

  static func read(_ variable: String) throws -> AcceptanceHost {
    try JSONDecoder().decode(Self.self, from: Data(contentsOf: URL(fileURLWithPath: file(variable))))
  }

  /// Gives the host of `variable` one of `host.mjs`'s commands and returns what it answers, failing where it fails.
  @discardableResult
  static func tell(_ variable: String, _ words: String...) throws -> String {
    let folder = URL(fileURLWithPath: try file(variable)).deletingLastPathComponent()
    let reply = try AcceptanceControl.ask(words, at: folder.appendingPathComponent("control.sock").path)
    if let failed = reply.failed {
      XCTFail("\(words.joined(separator: " ")): \(failed)")
    }
    return reply.said ?? ""
  }
}

/// Another address of a scratch host: a loopback port that leads to the one the host listens on, until it is closed.
final class LoopbackAddress: @unchecked Sendable {
  let port: Int
  private let listener: NWListener
  private let queue: DispatchQueue
  /// Used on `queue` alone.
  private var connections: [NWConnection] = []

  init(leadingTo target: Int) throws {
    let queue = DispatchQueue(label: "loopback-address")
    let parameters = NWParameters.tcp
    parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
    let listener = try NWListener(using: parameters)
    let settled = DispatchSemaphore(value: 0)
    listener.stateUpdateHandler = { state in
      switch state {
      case .ready, .failed, .cancelled: settled.signal()
      default: break
      }
    }
    let handler = Handler()
    listener.newConnectionHandler = { handler.take?($0) }
    listener.start(queue: queue)
    _ = settled.wait(timeout: .now() + 10)
    guard let port = listener.port, port != .any else { throw POSIXError(.EADDRNOTAVAIL) }
    self.port = Int(port.rawValue)
    self.listener = listener
    self.queue = queue
    queue.sync {
      handler.take = { [weak self] in self?.lead($0, to: target) }
    }
  }

  /// Stops answering and drops every connection.
  func close() {
    queue.sync {
      listener.cancel()
      connections.forEach { $0.cancel() }
      connections = []
    }
  }

  /// Takes the connections once the address is set up; used on the listener's queue alone.
  private final class Handler: @unchecked Sendable {
    var take: ((NWConnection) -> Void)?
  }

  private func lead(_ incoming: NWConnection, to target: Int) {
    let outgoing = NWConnection(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: UInt16(target))!, using: .tcp)
    connections += [incoming, outgoing]
    for connection in [incoming, outgoing] { connection.start(queue: queue) }
    pump(from: incoming, to: outgoing)
    pump(from: outgoing, to: incoming)
  }

  private func pump(from source: NWConnection, to destination: NWConnection) {
    source.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] data, _, ended, error in
      if let data { destination.send(content: data, completion: .contentProcessed { _ in }) }
      if ended || error != nil {
        // What is on its way still arrives: the end follows it.
        destination.send(
          content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in })
      } else {
        self?.pump(from: source, to: destination)
      }
    }
  }
}
