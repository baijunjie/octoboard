import Foundation
import Observation
import OctoboardTransport

/// The page of a device's own loopback open in the in-app browser, one at a time for the whole app, and the forward it
/// is reached through, which lasts as long as the browser is up.
@MainActor
@Observable
public final class LoopbackPages {
  /// A page on screen.
  public struct Page: Identifiable, Equatable, Sendable {
    public let id = UUID()
    /// Its address on this phone.
    public let url: URL
  }

  /// Why a page did not open, or had to be closed.
  public struct Failure: Equatable, Sendable {
    public enum Reason: Equatable, Sendable {
      case unreachable(LoopbackFailure)
      /// Another app took the page's port on this phone while this app was in the background.
      case portTaken, directUnsupported
    }

    public let reason: Reason
    /// Whether the page was open and had to be closed, rather than never opened.
    public let closedPage: Bool
    /// The device's name and the port on it.
    public let device: String
    public let port: Int
  }

  /// Whether a page is on its way: the device's port is being tried.
  public private(set) var isOpening = false
  public private(set) var page: Page?
  /// What to tell the user, until they acknowledge it.
  public private(set) var failure: Failure?
  /// The device `failure` is about.
  public private(set) var failedClient: DeviceClient?

  @ObservationIgnored private var forward: LoopbackForward?
  @ObservationIgnored private var opened: (client: DeviceClient, port: Int)?
  @ObservationIgnored private var following: Task<Void, Never>?
  @ObservationIgnored private var attempt = 0
  private let patience: LoopbackForward.Patience

  public init(patience: LoopbackForward.Patience = .init()) {
    self.patience = patience
  }

  /// Opens `address` of `client`'s machine. Another asked for while one is on its way or on screen is left out.
  public func open(_ address: LoopbackAddress, on client: DeviceClient) async {
    guard !isOpening, page == nil else { return }
    guard !client.link.usesDirect else {
      tell(.directUnsupported, of: client, port: address.target.port, closedPage: false)
      return
    }
    isOpening = true
    attempt += 1
    let current = attempt
    defer { if attempt == current { isOpening = false } }
    let port = address.target.port
    let forward = LoopbackForward(link: client.link, target: address.target, patience: patience)
    do {
      let local = try await forward.start()
      guard attempt == current else { return await forward.stop() }
      self.forward = forward
      opened = (client, port)
      page = Page(url: address.through(port: local))
      follow(client.link)
    } catch {
      guard attempt == current else { return }
      tell(.unreachable(error), of: client, port: port, closedPage: false)
    }
  }

  /// Ends the page, or gives up the one on its way: its port on this phone is let go and what passes through it is cut.
  public func close() {
    attempt += 1
    isOpening = false
    page = nil
    following?.cancel()
    following = nil
    opened = nil
    guard let forward else { return }
    self.forward = nil
    Task { await forward.stop() }
  }

  /// The user acknowledged `failure`.
  public func acknowledgeFailure() {
    failure = nil
    failedClient = nil
  }

  /// The app is back from the background, where the system may have taken its listening sockets away.
  public func returnedToForeground() async {
    guard let forward, let page else { return }
    let outcome = await forward.listenAgain()
    guard self.page == page else { return }
    switch outcome {
    case .listening: break
    case .portTaken: end(.portTaken)
    case .failed(let detail): end(.unreachable(.failed(detail: detail)))
    }
  }

  /// Closes the browser once the device's link has given up: a link that is reconnecting may yet serve the page.
  private func follow(_ link: any DaemonLink) {
    following = Task { [weak self] in
      for await state in link.states() {
        guard !Task.isCancelled else { return }
        switch state {
        case .disconnected, .stopped:
          self?.end(.unreachable(.disconnected))
          return
        case .connecting, .connected, .waitingToRetry: break
        }
      }
    }
  }

  private func end(_ reason: Failure.Reason) {
    guard let opened else { return }
    close()
    tell(reason, of: opened.client, port: opened.port, closedPage: true)
  }

  private func tell(_ reason: Failure.Reason, of client: DeviceClient, port: Int, closedPage: Bool) {
    failedClient = client
    failure = Failure(reason: reason, closedPage: closedPage, device: client.name, port: port)
  }
}
