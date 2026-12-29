import Foundation
import Observation
import OctoboardProtocol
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
      case portTaken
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
  @ObservationIgnored private var authorization: BrowserCallback?
  @ObservationIgnored private var confirmPresentation: (() -> Void)?
  @ObservationIgnored private var listenerFailed: (() -> Void)?
  @ObservationIgnored private var finishAuthorization: ((Bool) -> Void)?
  private let patience: LoopbackForward.Patience

  public init(patience: LoopbackForward.Patience = .init()) {
    self.patience = patience
  }

  /// Opens `address` of `client`'s machine. Another asked for while one is on its way or on screen is left out.
  public func open(_ address: LoopbackAddress, on client: DeviceClient) async {
    guard !isOpening, page == nil else { return }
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

  /// The sheet that approved the request is already gone when the daemon replies.
  /// Keep the callback and the browser together until this run ends or the user closes it.
  public func authorize(
    _ run: ControlOutput.Event.ConnectorSignInStarted, on client: DeviceClient, name: String,
    words: RequestSentence.Words
  ) async {
    let failureTitle = words.shared(
      run.server == nil
        ? "settings.extensions.connector.signIn.failedTitle" : "settings.extensions.pluginServer.signIn.failedTitle", []
    )
    let openFailed = words.shared("settings.signInPage.openFailed", [])
    let failed = words.shared("settings.extensions.connector.signIn.failed", [words.isolate(name)])
    let timedOut = words.shared("settings.extensions.connector.signIn.timedOut", [words.isolate(name)])
    let cancel = ControlInput.RequestBody.cancelConnectorSignIn(
      .init(extension: run.extension, server: run.server, run: run.run))
    guard !isOpening, page == nil, let callback = run.callback, callback.scheme == "http",
      callback.host == "127.0.0.1", (1...65535).contains(callback.port), callback.path.hasPrefix("/"),
      let parts = URLComponents(string: run.authorizationUrl), parts.scheme?.lowercased() == "https",
      parts.user == nil, parts.password == nil, parts.host != nil, let url = parts.url,
      let state = parts.queryItems?.first(where: { $0.name == "state" })?.value, !state.isEmpty
    else {
      client.report(DaemonError(code: "", message: failed), title: openFailed)
      _ = try? await client.request(cancel)
      return
    }
    attempt += 1
    let current = attempt
    isOpening = true
    let listener = BrowserCallback(port: callback.port, path: callback.path, state: state) { [weak self] address in
      do {
        _ = try await client.request(
          .submitConnectorSignInCallback(.init(extension: run.extension, server: run.server, address: address)))
      } catch {
        await self?.failedAuthorization(current, client: client, title: failureTitle, message: failed)
      }
    }
    authorization = listener
    listenerFailed = { [weak self] in
      self?.failedAuthorization(current, client: client, title: failureTitle, message: failed)
    }
    let token = client.addObserver { [weak self] event in
      guard let self, self.attempt == current else { return }
      switch event {
      case .snapshot:
        Task { [weak self] in
          guard let reply = try? await client.request(.listExtensions),
            case .extensionList(let list) = reply, let self, self.attempt == current
          else { return }
          let package = list.extensions.first { $0.id == run.extension }
          let waiting: Int?
          if let server = run.server {
            waiting = package?.pluginServers?.first { $0.name == server }?.signIn?.waitingRun
          } else {
            waiting = package?.connectorSignIn?.waitingRun
          }
          if waiting != run.run { self.close(cancelSignIn: false) }
        }
        return
      case .extensionList(let list)
      where list.id == nil && !list.extensions.contains(where: { $0.id == run.extension }):
        self.close(cancelSignIn: false)
        return
      default: break
      }
      guard case .connectorSignInEnded(let ended) = event,
        ended.extension == run.extension, ended.server == run.server, ended.run == run.run
      else { return }
      self.close(cancelSignIn: false)
      if ended.outcome == .failed || ended.outcome == .timedOut {
        client.report(
          DaemonError(code: "", message: ended.outcome == .timedOut ? timedOut : failed), title: failureTitle)
      }
    }
    following = Task { [weak self] in
      do { try await Task.sleep(for: .seconds(660)) } catch { return }
      self?.failedAuthorization(current, client: client, title: failureTitle, message: timedOut)
    }
    finishAuthorization = { cancelSignIn in
      client.removeObserver(token)
      Task {
        await listener.stop()
        if cancelSignIn { _ = try? await client.request(cancel) }
      }
    }
    do {
      try await listener.listen()
      guard attempt == current else { return }
      page = Page(url: url)
      isOpening = false
      if run.confirmBrowserOpen == true {
        confirmPresentation = { [weak self] in
          Task {
            guard self?.attempt == current else { return }
            do throws(RequestError) {
              _ = try await client.request(
                .confirmConnectorSignInOpen(.init(extension: run.extension, server: run.server, run: run.run)))
            } catch {
              guard self?.attempt == current else { return }
              if ConnectorWords.isSignInOver(error) {
                self?.close(cancelSignIn: false)
              } else {
                self?.listenerFailed?()
              }
            }
          }
        }
      }
    } catch {
      failedAuthorization(current, client: client, title: openFailed, message: failed)
    }
  }

  public func browserPresented(_ id: UUID) {
    guard page?.id == id else { return }
    confirmPresentation?()
    confirmPresentation = nil
  }

  private func failedAuthorization(_ current: Int, client: DeviceClient, title: String, message: String) {
    guard attempt == current else { return }
    close()
    client.report(DaemonError(code: "", message: message), title: title)
  }

  /// Ends the page, or gives up the one on its way: its port on this phone is let go and what passes through it is cut.
  public func close() { close(cancelSignIn: true) }

  private func close(cancelSignIn: Bool) {
    finishAuthorization?(cancelSignIn)
    finishAuthorization = nil
    authorization = nil
    listenerFailed = nil
    confirmPresentation = nil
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
    if let authorization, page != nil {
      do { try await authorization.listen() } catch {
        if self.authorization === authorization { listenerFailed?() }
      }
      return
    }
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
        let effective = state == .disconnected && link.usesDirect ? await link.loopbackState : state
        guard !Task.isCancelled else { return }
        switch effective {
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
