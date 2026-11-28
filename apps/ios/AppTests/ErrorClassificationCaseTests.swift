import Foundation
import OctoboardClient
import Testing

@testable import OctoboardFeatures

/// The case table of the failure classification (`apps/ios/scripts/error-classification-cases.json`), generated from the
/// desktop window's own functions (`error-cases.mjs`, held to a fresh run by `error-cases.test.mjs`): the app's port,
/// read with the generated code records and the shared table, classifies every failure, names the remedy said after it
/// and the system's cause, tells a warning from a failure, and gives every call-site remedy, as the desktop does.
@Suite struct ErrorClassificationCaseTests {
  struct Classification: Decodable, Equatable {
    var kind: String
    var recovery: String?
  }

  private struct Table: Decodable {
    struct Classify: Decodable {
      var code: String
      var params: [String: String]
      var message: String
      var recovery: String?
      var expected: Classification
      var additional: String?
      var systemCause: String?
      var acknowledged: Bool
    }

    struct Helper: Decodable {
      var code: String
      var params: [String: String]
      var message: String
      var expected: [String: Classification?]

      private enum CodingKeys: String, CodingKey { case code, params, message, expected }

      init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        code = try container.decode(String.self, forKey: .code)
        params = try container.decode([String: String].self, forKey: .params)
        message = try container.decode(String.self, forKey: .message)
        // A helper's remedy is a name or null; the classification with it an object.
        let raw = try container.decode([String: Value].self, forKey: .expected)
        expected = raw.mapValues { value in
          switch value {
          case .name(let name): Classification(kind: "name", recovery: name)
          case .none: nil
          case .classification(let classification): classification
          }
        }
      }
    }

    var classify: [Classify]
    var helpers: [Helper]
  }

  private enum Value: Decodable {
    case name(String)
    case none
    case classification(Classification)

    init(from decoder: any Decoder) throws {
      let container = try decoder.singleValueContainer()
      if container.decodeNil() {
        self = .none
      } else if let name = try? container.decode(String.self) {
        self = .name(name)
      } else {
        self = .classification(try container.decode(Classification.self))
      }
    }
  }

  private let classifier = Localizer(language: "en").classifier

  private func table() throws -> Table {
    let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("scripts/error-classification-cases.json")
    return try JSONDecoder().decode(Table.self, from: Data(contentsOf: file))
  }

  private func shape(_ classification: ErrorClassification) -> Classification {
    switch classification {
    case .actionable(let recovery): Classification(kind: "actionable", recovery: recovery)
    case .unexpected: Classification(kind: "unexpected", recovery: nil)
    }
  }

  /// The desktop's name of the remedy a system cause gives (`ErrorRecovery`).
  private func name(_ cause: SystemFailureCause?) -> String? {
    switch cause {
    case .diskSpace: "diskSpace"
    case .access: "access"
    case .other: "other"
    case nil: nil
    }
  }

  @Test func classifiesEveryFailureAsTheDesktopDoes() throws {
    for entry in try table().classify {
      let error = DaemonError(code: entry.code, params: entry.params, message: entry.message)
      let label = "\(entry.code) \(entry.params) \(entry.recovery ?? "")"
      #expect(shape(classifier.classify(error, recovery: entry.recovery)) == entry.expected, "\(label)")
      #expect(classifier.additionalRecovery(error) == entry.additional, "\(label): additional remedy")
      #expect(name(classifier.namedSystemCause(error)) == entry.systemCause, "\(label): system cause")
      #expect(classifier.isAcknowledged(error) == entry.acknowledged, "\(label): warning or failure")
    }
  }

  @Test func givesEveryCallSiteRemedyAsTheDesktopDoes() throws {
    let helpers: [(String, (DaemonError) -> String?)] = [
      ("appDataRecovery", classifier.appDataRecovery), ("modelChangeRecovery", classifier.modelChangeRecovery),
      ("hostPathRecovery", classifier.hostPathRecovery), ("pathLinkRecovery", classifier.pathLinkRecovery),
    ]
    for entry in try table().helpers {
      let error = DaemonError(code: entry.code, params: entry.params, message: entry.message)
      for (helper, remedy) in helpers {
        let value = remedy(error)
        let expected = entry.expected[helper] ?? nil
        #expect(value == expected?.recovery, "\(entry.code) \(entry.params): \(helper)")
        let classified = entry.expected["\(helper)Classified"] ?? nil
        #expect(shape(classifier.classify(error, recovery: value)) == classified, "\(entry.code): \(helper) classified")
      }
    }
  }
}
