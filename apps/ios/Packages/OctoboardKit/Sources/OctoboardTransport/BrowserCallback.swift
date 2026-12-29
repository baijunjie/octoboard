import Foundation

/// Receives one OAuth redirect on the exact loopback port in the redirect URI. The redirect is submitted
/// through the control connection, so a direct connection needs no SSH forward.
public actor BrowserCallback {
  private var listener: LoopbackListeners?
  private var connections: [UUID: LocalConnection] = [:]
  private var consumed = false
  private let port: Int
  private let path: String
  private let state: String
  private let submit: @Sendable (String) async -> Void

  public init(port: Int, path: String, state: String, submit: @escaping @Sendable (String) async -> Void) {
    self.port = port
    self.path = path
    self.state = state
    self.submit = submit
  }

  public func listen() async throws {
    guard !consumed else { return }
    await listener?.close()
    guard !consumed else { return }
    let bound = try await LoopbackListeners.bind(exactly: port) { [weak self] connection in
      Task { await self?.receive(connection) }
    }
    if consumed { await bound.close() } else { listener = bound }
  }

  public func stop() async {
    consumed = true
    for connection in connections.values { connection.close() }
    await listener?.close()
    listener = nil
  }

  private func receive(_ connection: LocalConnection) async {
    defer { connection.close() }
    guard !consumed, connections.count < 8 else { return }
    let id = UUID()
    connections[id] = connection
    let deadline = Task {
      do { try await Task.sleep(for: .seconds(5)) } catch { return }
      connection.close()
    }
    defer {
      deadline.cancel()
      connections[id] = nil
    }
    var buffer = Data()
    while let chunk = try? await connection.read() {
      buffer.append(chunk)
      guard buffer.count <= 32768, !consumed else { return }
      guard buffer.range(of: Data("\r\n\r\n".utf8)) != nil else { continue }
      guard let address = address(for: String(decoding: buffer, as: UTF8.self)) else { return }
      consumed = true
      let response = "HTTP/1.1 204 No Content\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
      try? await connection.write(Data(response.utf8))
      await submit(address)
      return
    }
  }

  func address(for request: String) -> String? {
    let lines = request.components(separatedBy: "\r\n").prefix { !$0.isEmpty }
    guard let first = lines.first else { return nil }
    let fields = first.split(separator: " ")
    let host = "127.0.0.1:\(port)"
    guard fields.count == 3, fields[0] == "GET", fields[1].hasPrefix(path + "?"),
      lines.map({ $0.lowercased() }).filter({ $0.hasPrefix("host:") }) == ["host: " + host]
    else { return nil }
    let address = "http://\(host)\(fields[1])"
    guard let parts = URLComponents(string: address), parts.fragment == nil,
      parts.queryItems?.filter({ $0.name == "state" }).map(\.value) == [state]
    else { return nil }
    return address
  }
}
