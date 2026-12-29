import Foundation
import OctoboardTestSupport
import OctoboardTransport
import Synchronization
import Testing

private final class Submissions: Sendable {
  let addresses = Mutex<[String]>([])
}

@Suite(.timeLimit(.minutes(1))) struct BrowserCallbackTests {
  @Test func onlyOneMatchingRedirectReachesTheSubmitter() async throws {
    let port = freeLoopbackPort()
    let submitted = Submissions()
    let callback = BrowserCallback(port: port, path: "/callback", state: "run+state") { address in
      submitted.addresses.withLock { $0.append(address) }
    }
    try await callback.listen()
    do {
      for (path, host) in [
        ("/other?state=run%2Bstate", "127.0.0.1:\(port)"),
        ("/callback?state=wrong", "127.0.0.1:\(port)"),
        ("/callback?state=run%2Bstate&state=wrong", "127.0.0.1:\(port)"),
        ("/callback?state=run%2Bstate", "127.0.0.1:1"),
      ] {
        _ = try await redirect(path, host: host, port: port)
      }
      #expect(submitted.addresses.withLock { $0.isEmpty })

      let path = "/callback?code=granted%2Fcode&state=run%2Bstate"
      let host = "127.0.0.1:\(port)"
      let reply = try await redirect(path, host: host, port: port)
      #expect(!reply.isEmpty)
      // The second GET either finds the port already closed or closes without submitting again.
      _ = try? await redirect(path, host: host, port: port)
      #expect(submitted.addresses.withLock { $0 } == ["http://\(host)\(path)"])
    } catch {
      await callback.stop()
      throw error
    }
    await callback.stop()
    #expect(!(await takesConnections(port)))
  }

  private func redirect(_ path: String, host: String, port: Int) async throws -> Data {
    let browser = try await LoopbackClient.connect(port)
    defer { browser.close() }
    try await browser.send(Data("GET \(path) HTTP/1.1\r\nHost: \(host)\r\n\r\n".utf8))
    return await browser.readToEnd()
  }
}
