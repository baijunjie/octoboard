import Foundation
import OctoboardClient
import Testing

@testable import OctoboardFeatures

/// The case table of the issue report (`apps/ios/scripts/issue-report-cases.json`), which a test of the app's scripts
/// (`issue-report.test.mjs`) checks against the desktop window's own functions, and whose pinned patterns it holds to
/// both sides' sources: the app's port cleans every text, classifies and takes the raw text of every failure, and
/// prefills every report as the desktop does.
@Suite struct IssueReportCaseTests {
  private struct Table: Decodable {
    struct Context: Decodable {
      var names: [String]
      var homeDir: String?
    }

    struct Environment: Decodable {
      struct Host: Decodable { var os: String }

      var version: String?
      var daemonVersion: String?
      var daemonHost: Host?
      var language: String?
    }

    struct Sanitize: Decodable {
      var context: String
      var text: String
      var expected: String
    }

    struct Report: Decodable {
      struct Failure: Decodable {
        var code: String
        var params: [String: String]
        var message: String
        var classification: ErrorClassificationCaseTests.Classification
        var rawText: String?
      }

      var failures: [Failure]
      var environment: String
      var context: String
      var expected: String
    }

    var baseUrl: String
    var contexts: [String: Context]
    var environments: [String: Environment]
    var sanitize: [Sanitize]
    var urls: [Report]
  }

  private let english = Localizer(daemonLanguage: "en")

  private func table() throws -> Table {
    let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("scripts/issue-report-cases.json")
    return try JSONDecoder().decode(Table.self, from: Data(contentsOf: file))
  }

  private func context(_ name: String, in table: Table) -> IssueReport.Context {
    let context = table.contexts[name]
    return IssueReport.Context(names: context?.names ?? [], homeDir: context?.homeDir)
  }

  @Test func cleansEveryTextAsTheDesktopDoes() throws {
    let table = try table()
    for entry in table.sanitize {
      #expect(IssueReport.sanitize(entry.text, context: context(entry.context, in: table)) == entry.expected)
    }
  }

  @Test func prefillsEveryReportAsTheDesktopDoes() throws {
    let table = try table()
    for entry in table.urls {
      let label = "\(entry.failures.map(\.code)) \(entry.environment) \(entry.context)"
      let failures = entry.failures.map { failure in
        let error = DaemonError(code: failure.code, params: failure.params, message: failure.message)
        let classification = english.classification(error)
        let shape: ErrorClassificationCaseTests.Classification =
          switch classification {
          case .actionable(let recovery): .init(kind: "actionable", recovery: recovery)
          case .unexpected: .init(kind: "unexpected", recovery: nil)
          }
        #expect(shape == failure.classification, "\(label): classification")
        #expect(english.rawFailureText(error) == failure.rawText, "\(label): raw text")
        return IssueReport.Failure(
          classification: classification, code: error.code, paramKeys: Array(error.params.keys),
          rawText: english.rawFailureText(error))
      }
      let environment = table.environments[entry.environment]
      let url = IssueReport.url(
        table.baseUrl, failures: failures,
        environment: IssueReport.Environment(
          version: environment?.version, daemonVersion: environment?.daemonVersion,
          daemonHost: environment?.daemonHost?.os, language: environment?.language),
        context: context(entry.context, in: table), appName: "Octoboard")
      #expect(url == entry.expected, "\(label)")
    }
  }
}
