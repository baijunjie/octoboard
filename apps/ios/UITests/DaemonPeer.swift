import Foundation

/// A second client of a scratch daemon, run in the test's own process: it speaks the control protocol over a WebSocket
/// to the daemon's loopback port, so an acceptance test compares what the app shows with what another client reads, and
/// makes the changes the app has to follow. The daemon's key stays in the connection and is never part of a message.
final class DaemonPeer: @unchecked Sendable {
  typealias Record = [String: Any]

  struct Refusal: Error, CustomStringConvertible {
    let description: String
    /// The daemon's code, for a request it refused.
    var code: String?
  }

  /// The lists of the snapshot this client follows, with the field that identifies an entry and the messages that
  /// replace or remove one.
  private static let lists: [(list: String, id: String, upsert: String, field: String, deletion: String?)] = [
    ("workspaces", "id", "workspace_upserted", "workspace", "workspace_deleted"),
    ("projects", "id", "project_upserted", "project", "project_deleted"),
    ("sessions", "id", "session_upserted", "session", "session_deleted"),
    ("shell_terminals", "id", "shell_terminal_upserted", "shell_terminal", "shell_terminal_deleted"),
    ("git_statuses", "project", "project_git_status", "status", nil),
  ]

  private let socket: URLSessionWebSocketTask
  private let changed = NSCondition()
  private var records: [String: [String: Record]] = [:]
  private var replies: [String: Record] = [:]
  private var notices: [Record] = []
  private var hasSnapshot = false
  private var failure: String?
  private var count = 0

  init(port: Int, key: String) throws {
    socket = URLSession(configuration: .ephemeral).webSocketTask(with: Self.address(port, "control", key: key))
    // A file read whole, 4 MiB before its encoding, is the largest reply asked for here.
    socket.maximumMessageSize = 16 << 20
    socket.resume()
    receive()
    try wait("the daemon's snapshot") { self.hasSnapshot ? true : nil }
  }

  deinit { socket.cancel(with: .goingAway, reason: nil) }

  static func address(_ port: Int, _ path: String, key: String) -> URL {
    var components = URLComponents()
    components.scheme = "ws"
    components.host = "127.0.0.1"
    components.port = port
    components.path = "/ws/\(path)"
    components.queryItems = [URLQueryItem(name: "key", value: key)]
    return components.url!
  }

  // MARK: Reading

  /// The entries of `list` as last broadcast.
  func all(_ list: String) -> [Record] { locked { Array((records[list] ?? [:]).values) } }

  func record(_ list: String, _ id: String) -> Record? { locked { records[list]?[id] } }

  /// The first entry of `list` that `matches`, waited for: a broadcast can follow the reply to the request behind it.
  func first(_ list: String, where matches: (Record) -> Bool) throws -> Record {
    try wait("an entry of \(list)") { self.records[list]?.values.first(where: matches) }
  }

  /// The notices of `session` with `code` received so far.
  func notices(_ session: String, code: String) -> [Record] {
    locked { notices.filter { $0["session"] as? String == session && $0["code"] as? String == code } }
  }

  // MARK: Asking

  /// Sends `type` with `fields` and returns the reply, throwing what the daemon refuses.
  @discardableResult
  func ask(_ type: String, _ fields: Record = [:], timeout: TimeInterval = 30) throws -> Record {
    let id = locked {
      count += 1
      return "peer-\(count)"
    }
    var body = fields
    body["type"] = type
    body["id"] = id
    let data = try JSONSerialization.data(withJSONObject: body)
    socket.send(.string(String(decoding: data, as: UTF8.self))) { [weak self] error in
      if error != nil { self?.fail("The peer could not send \(type)") }
    }
    let reply = try wait("a reply to \(type)", timeout: timeout) { self.replies.removeValue(forKey: id) }
    if reply["type"] as? String == "error" {
      let code = reply["code"] as? String
      throw Refusal(description: "\(type) was refused: \(code ?? "?"): \(reply["message"] ?? "")", code: code)
    }
    return reply
  }

  // MARK: The connection

  private func receive() {
    socket.receive { [weak self] result in
      guard let self else { return }
      guard case .success(let message) = result else { return fail("The peer's connection to the daemon ended") }
      if case .string(let text) = message,
        let record = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? Record
      {
        locked {
          take(record)
          changed.broadcast()
        }
      }
      receive()
    }
  }

  private func take(_ message: Record) {
    let type = message["type"] as? String
    if let id = message["id"] as? String, id.hasPrefix("peer-") { replies[id] = message }
    if type == "session_notice" { notices.append(message) }
    if type == "session_message_queue", let session = message["session"] as? String {
      records["message_queues", default: [:]][session] = message
    }
    if type == "snapshot" {
      for kind in Self.lists {
        let entries = message[kind.list] as? [Record] ?? []
        records[kind.list] = Dictionary(
          entries.compactMap { entry in (entry[kind.id] as? String).map { ($0, entry) } }, uniquingKeysWith: { $1 })
      }
      hasSnapshot = true
    }
    for kind in Self.lists {
      if type == kind.upsert, let entry = message[kind.field] as? Record, let id = entry[kind.id] as? String {
        records[kind.list, default: [:]][id] = entry
      }
      if type == kind.deletion, let id = message[kind.field] as? String { records[kind.list]?[id] = nil }
    }
  }

  private func fail(_ message: String) {
    locked {
      failure = failure ?? message
      changed.broadcast()
    }
  }

  private func locked<T>(_ body: () throws -> T) rethrows -> T {
    changed.lock()
    defer { changed.unlock() }
    return try body()
  }

  @discardableResult
  private func wait<T>(_ what: String, timeout: TimeInterval = 30, _ value: () -> T?) throws -> T {
    let deadline = Date().addingTimeInterval(timeout)
    return try locked {
      while true {
        if let value = value() { return value }
        if let failure { throw Refusal(description: failure) }
        if !changed.wait(until: deadline) { throw Refusal(description: "Timed out waiting for \(what)") }
      }
    }
  }
}

/// A second client's attachment to one terminal: what the program wrote to it and the size the daemon publishes.
final class TerminalPeer: @unchecked Sendable {
  struct Size: Equatable {
    var columns: Int
    var rows: Int
    /// Whether some attached client asks for a size of its own.
    var held: Bool
  }

  private let socket: URLSessionWebSocketTask
  private let lock = NSLock()
  private var output = Data()
  private var published: Size?

  init(port: Int, key: String, terminal: String) {
    let address = DaemonPeer.address(port, "term/\(terminal)", key: key)
    socket = URLSession(configuration: .ephemeral).webSocketTask(with: address)
    socket.maximumMessageSize = 16 << 20
    socket.resume()
    receive()
  }

  deinit { socket.cancel(with: .goingAway, reason: nil) }

  var size: Size? { lock.withLock { published } }
  var text: String { lock.withLock { String(decoding: output, as: UTF8.self) } }

  /// Types `text` into the program. A client that has asked for no size leaves the terminal's size alone.
  func type(_ text: String) { socket.send(.data(Data(text.utf8))) { _ in } }

  /// Asks for a size, as a client that shows the terminal at its own does.
  func resize(columns: Int, rows: Int) { control(["type": "resize", "cols": columns, "rows": rows]) }

  /// Goes back to watching.
  func watch() { control(["type": "watch"]) }

  private func control(_ frame: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: frame) else { return }
    socket.send(.string(String(decoding: data, as: UTF8.self))) { _ in }
  }

  private func receive() {
    socket.receive { [weak self] result in
      guard let self, case .success(let message) = result else { return }
      switch message {
      case .data(let data):
        lock.withLock { output.append(data) }
        control(["type": "ack", "bytes": data.count])
      case .string(let text):
        if let frame = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
          frame["type"] as? String == "size", let columns = frame["cols"] as? Int, let rows = frame["rows"] as? Int
        {
          lock.withLock { published = Size(columns: columns, rows: rows, held: frame["held"] as? Bool ?? false) }
        }
      @unknown default: break
      }
      receive()
    }
  }
}
