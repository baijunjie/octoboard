import Foundation
import Observation
import OctoboardProtocol

/// Why a configuration file could not be used, before anything was sent to the daemon.
public enum ConfigurationFileFailure: Error, Equatable, Sendable {
  /// The file is larger than the file-read limit.
  case tooLarge
  /// The file is not UTF-8 text.
  case notText
  /// The file is text but not JSON.
  case notJSON
}

/// The file an import starts from: read whole and refused, before the daemon is asked, when it is larger than 64 MiB
/// or not UTF-8 text ("The file" in `docs/product/configuration-export-and-import-dialogs.md`).
public enum ConfigurationFile {
  public static let sizeLimit = 64 * 1024 * 1024

  /// The document `data` holds, as the JSON a client reads from a file and sends to be inspected.
  public static func document(_ data: Data) throws(ConfigurationFileFailure) -> JSONValue {
    guard data.count <= sizeLimit else { throw .tooLarge }
    guard String(data: data, encoding: .utf8) != nil else { throw .notText }
    guard let document = try? JSONDecoder().decode(JSONValue.self, from: data) else { throw .notJSON }
    return document
  }
}

/// An import of one configuration file, from its inspection to its result ("Importing" in
/// `docs/product/configuration-export-and-import.md`): the review the user makes of what the daemon found, the request
/// that applies it with its progress events, and the settings this client holds, applied from what the daemon says it
/// applied. Nothing is sent that the review did not show, and the document goes back unchanged.
@MainActor
@Observable
public final class ConfigurationImportFlow: Identifiable, Hashable {
  public enum Stage {
    case review
    case importing
    case result(ControlOutput.Event.ConfigurationImported)
  }

  /// How an import that the daemon refused ended.
  public enum Refusal: Error {
    /// A setting it would write changed after the file was read: the file is to be chosen and read again.
    case conflict
    case failed(RequestError)
  }

  public nonisolated let id = UUID()
  public let fileName: String
  public let document: JSONValue
  public var review: ImportReviewState
  public private(set) var stage = Stage.review
  public private(set) var progress = ImportProgress()
  /// The values of this client's own settings the daemon said it applied, which were applied here.
  public private(set) var appliedHere = ClientSettingsDocument.Values()

  @ObservationIgnored private let client: DeviceClient

  init(client: DeviceClient, fileName: String, document: JSONValue, inspection: ImportReviewState.Inspection) {
    self.client = client
    self.fileName = fileName
    self.document = document
    review = ImportReviewState(inspection)
  }

  nonisolated public static func == (lhs: ConfigurationImportFlow, rhs: ConfigurationImportFlow) -> Bool {
    lhs.id == rhs.id
  }

  nonisolated public func hash(into hasher: inout Hasher) { hasher.combine(id) }

  /// Sends `document` to the daemon to be inspected; the review starts from what it answers.
  public static func inspect(client: DeviceClient, fileName: String, document: JSONValue) async throws(RequestError)
    -> ConfigurationImportFlow
  {
    let reply = try await client.request(.inspectConfiguration(.init(document: document)))
    guard case .configurationInspected(let inspection) = reply else { throw .connectionLost }
    return ConfigurationImportFlow(client: client, fileName: fileName, document: document, inspection: inspection)
  }

  /// Applies the document for the choices made, following the daemon's progress events while the request runs, which
  /// with clones can be long. On success the result replaces the review and the settings this client holds are applied
  /// from what the daemon reports applied (`settings` is where they are kept); on a refusal the review is back with
  /// every choice as it was.
  public func apply(settings: ClientSettingsStore?) async throws(Refusal) {
    guard case .review = stage, !review.nothingToImport else { return }
    let importId = ImportProgress.newID()
    progress = ImportProgress()
    stage = .importing
    let observer = client.addObserver { [weak self] event in
      if case .configurationImportProgress(let reported) = event, reported.importId == importId {
        self?.progress.apply(reported)
      }
    }
    defer { client.removeObserver(observer) }
    do throws(RequestError) {
      let reply = try await client.request(
        .importConfiguration(review.request(document: document, importId: importId)))
      guard case .configurationImported(let result) = reply else { throw .connectionLost }
      // The daemon applied the settings it knows and echoed the ones it passes through, which are this client's own to
      // apply: it does so only for what the daemon says it applied.
      appliedHere = ClientSettingsDocument.values(applied: result.settingsApplied)
      if let settings { ClientSettingsDocument.apply(appliedHere, to: &settings.settings) }
      stage = .result(result)
    } catch {
      stage = .review
      if case .daemon(let refused) = error, refused.code == "write_conflict" { throw .conflict }
      throw .failed(error)
    }
  }
}
