import Foundation
import OctoboardClient
import OctoboardProtocol

@testable import OctoboardFeatures

#if DEBUG
  /// A scripted connection to ask the demo laptop on, as the app's client asks it, with the events the demo delivered
  /// read back decoded, in order.
  @MainActor final class DemoWire {
    let link = ScriptedLink(deviceID: "demo")
    let connection: ScriptedConnection
    /// The number in the id of the last request made (`r<n>`).
    private(set) var lastID = 0
    private var received: [ControlOutput.Event] = []
    private var read = 0
    private var reader: Task<Void, Never>?

    init() {
      link.connect()
      connection = link.current!
      let events = connection.events
      reader = Task { [weak self] in
        do {
          for try await event in events { self?.received.append(event) }
        } catch {}
      }
    }

    /// Ends the reading of the connection's events.
    func stop() {
      reader?.cancel()
      reader = nil
    }

    /// A request of `body`, with the next id.
    func request(_ body: ControlInput.RequestBody) -> ControlInput.Request {
      lastID += 1
      return ControlInput.Request(body: body, id: "r\(lastID)")
    }

    /// The refusal `event` is, nil for any other event.
    func refusal(_ event: ControlOutput.Event) -> ControlOutput.Event.Error? {
      if case .error(let error) = event { error } else { nil }
    }

    /// The next event the demo delivered, waiting for it.
    func next() async -> ControlOutput.Event {
      while read == received.count { await Task.yield() }
      defer { read += 1 }
      return received[read]
    }
  }
#endif
