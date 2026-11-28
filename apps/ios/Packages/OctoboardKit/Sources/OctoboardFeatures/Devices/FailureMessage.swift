import Foundation
import OctoboardClient
import OctoboardTransport

/// What a failed connection says: a title, the sentences that explain it, and what the transport reported.
struct FailureMessage: Equatable {
  var title: String
  var paragraphs: [String] = []
  var detail: String?
  /// Whether the failure is cured by setting where `octoboardd` is.
  var offersPath = false

  /// The explanation without the title: each paragraph, then the transport's detail.
  var text: String {
    (paragraphs + [detail].compactMap { $0 }).joined(separator: "\n\n")
  }
}

extension Localizer {
  /// Each failure's own words. `name` is how the user knows the device, `address` where it is reached.
  func failureMessage(_ failure: LinkFailure, name: String, address: String) -> FailureMessage {
    let name = isolated(name)
    switch failure {
    case .unreachable(let detail):
      return FailureMessage(
        title: shared("remoteDaemons.error.unreachable.title"),
        paragraphs: [shared("remoteDaemons.error.unreachable.body", isolated(address))], detail: present(detail))
    case .hostKeyChanged(let expected, let actual):
      return FailureMessage(
        title: shared("remoteDaemons.error.hostKeyMismatch.title"),
        paragraphs: [
          shared("remoteDaemons.error.hostKeyMismatch.body"), shared("remoteDaemons.error.hostKeyMismatch.remedy"),
          shared("remoteDaemons.error.hostKeyMismatch.details", isolated(expected), isolated(actual)),
        ])
    case .hostKeyNotConfirmed(let fingerprint):
      return FailureMessage(
        title: app("devices.error.hostKeyNotConfirmed.title"),
        paragraphs: [app("devices.error.hostKeyNotConfirmed.body")], detail: present(fingerprint))
    case .authenticationFailed(let detail):
      return FailureMessage(
        title: shared("remoteDaemons.error.authFailed.title"),
        paragraphs: [app("devices.error.authFailed.body"), app("devices.error.authFailed.keyboardInteractive")],
        detail: present(detail))
    case .passwordNeeded:
      return FailureMessage(
        title: app("devices.error.passwordNeeded.title"), paragraphs: [app("devices.error.passwordNeeded.body")])
    case .passwordSignInNotOffered:
      return FailureMessage(
        title: app("devices.error.passwordSignInNotOffered.title"),
        paragraphs: [app("devices.error.passwordSignInNotOffered.body")])
    case .octoboarddNotFound(let tried):
      var paragraphs = [shared("remoteDaemons.notFound.description", isolated("octoboardd"))]
      if !tried.isEmpty {
        paragraphs.append(([shared("remoteDaemons.notFound.tried")] + tried.map(isolated)).joined(separator: "\n"))
      }
      return FailureMessage(
        title: shared("remoteDaemons.notFound.title"), paragraphs: paragraphs, offersPath: true)
    case .noDaemon:
      return FailureMessage(
        title: shared("remoteDaemons.noDaemon.title"),
        paragraphs: [shared("remoteDaemons.noDaemon.subject", name), shared("remoteDaemons.noDaemon.message")])
    case .applicationNotRunning(let detail):
      return FailureMessage(
        title: shared("remoteDaemons.applicationNotRunning.title"),
        paragraphs: [
          shared("remoteDaemons.applicationNotRunning.subject", name),
          shared("remoteDaemons.applicationNotRunning.message"),
        ], detail: present(detail))
    case .noOwnerEndpoint(let detail):
      return FailureMessage(
        title: shared("remoteDaemons.error.noOwnerEndpoint.title"),
        paragraphs: [shared("remoteDaemons.error.noOwnerEndpoint.body")], detail: present(detail))
    case .endpointUnreachable(let detail):
      return FailureMessage(
        title: shared("remoteDaemons.error.endpointUnreachable.title"),
        paragraphs: [shared("remoteDaemons.error.endpointUnreachable.body")], detail: present(detail))
    case .startFailed(let detail):
      return FailureMessage(
        title: shared("remoteDaemons.error.startFailed.title"),
        paragraphs: [shared("remoteDaemons.error.startFailed.body")], detail: present(detail))
    case .generationMismatch(let daemon, let appGeneration):
      return mismatch(
        name: name, daemonVersion: daemon.daemonVersion, daemonGeneration: daemon.generation,
        appGeneration: appGeneration)
    case .keyRefused:
      return FailureMessage(
        title: app("devices.error.keyRefused.title"), paragraphs: [app("devices.error.keyRefused.body")])
    case .failed(let detail):
      return FailureMessage(title: shared("remoteDaemons.error.failed.title"), detail: present(detail))
    }
  }

  /// A daemon of another protocol generation: both versions and both generations, and which side to update.
  func mismatch(name: String, daemonVersion: String, daemonGeneration: Int, appGeneration: Int) -> FailureMessage {
    let appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    return FailureMessage(
      title: shared("remoteDaemons.mismatch.title"),
      paragraphs: [
        shared("remoteDaemons.mismatch.subject", name, isolated(daemonVersion), isolated(appVersion)),
        shared(daemonGeneration < appGeneration ? "remoteDaemons.mismatch.older" : "remoteDaemons.mismatch.newer"),
        app("devices.error.generations", number(daemonGeneration), number(appGeneration)),
      ])
  }

  /// Why a connection ended or could not be made.
  func failureMessage(_ problem: ConnectionProblem, name: String, address: String) -> FailureMessage {
    switch problem {
    case .closed: FailureMessage(title: shared("connection.error.connectionClosed"))
    case .silent: FailureMessage(title: app("connection.failure.silent"))
    case .link(let failure): failureMessage(failure, name: name, address: address)
    }
  }

  /// The sentences that explain a failed connection, or its title when it has none.
  func reason(_ problem: ConnectionProblem, name: String, address: String) -> String {
    let message = failureMessage(problem, name: name, address: address)
    return message.text.isEmpty ? message.title : message.text
  }

  private func present(_ detail: String) -> String? {
    detail.isEmpty ? nil : detail
  }
}
