#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardTransport

  /// The loopback of the demo machines: a small page on port 5173, which the demo report links to, and nothing on any
  /// other port. With `-demoLoopback nothing|refused|disconnected|failed` a page opens on no port, for that reason.
  enum DemoLoopback {
    private static let port = 5173

    static func open(_ host: LoopbackHost, _ port: Int) throws -> any LoopbackChannel {
      switch UserDefaults.standard.string(forKey: "demoLoopback") {
      case "nothing": throw LoopbackFailure.nothingListening
      case "refused": throw LoopbackFailure.forwardingRefused
      case "disconnected": throw LoopbackFailure.disconnected
      case "failed": throw LoopbackFailure.failed(detail: "channel open failed: resource shortage")
      default: break
      }
      guard port == Self.port, host == .ipv4 else { throw LoopbackFailure.nothingListening }
      return ScriptedLoopback { _, connection in
        connection.deliver(response)
        connection.finish()
      }
    }

    /// The same answer to every request, each on a connection of its own.
    private static var response: Data {
      let page = """
        <!doctype html>
        <html lang="en">
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>Demo preview</title>
        <style>
        :root { color-scheme: light dark; font: 17px/1.5 -apple-system, sans-serif }
        body { margin: 2rem 1.25rem }
        </style>
        <h1>Demo preview</h1>
        <p>This page stands in for one a development server on the device would serve.</p>
        </html>
        """
      let body = Data(page.utf8)
      let head =
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
      return Data(head.utf8) + body
    }
  }
#endif
