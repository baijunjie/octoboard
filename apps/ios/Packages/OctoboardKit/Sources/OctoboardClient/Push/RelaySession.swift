import Foundation

/// Sends the relay's requests over a session that keeps nothing on disk and refuses every redirect. Nothing in the app
/// makes one while remote notifications are off.
public final class RelaySession: NSObject, URLSessionTaskDelegate {
  private let session: URLSession

  public init(configuration: URLSessionConfiguration = .ephemeral) {
    configuration.timeoutIntervalForRequest = 15
    configuration.httpShouldSetCookies = false
    configuration.urlCache = nil
    session = URLSession(configuration: configuration)
  }

  @Sendable public func send(_ request: URLRequest) async throws -> (body: Data, response: HTTPURLResponse) {
    let (body, response) = try await session.data(for: request, delegate: self)
    guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    return (body, response)
  }

  public func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}
