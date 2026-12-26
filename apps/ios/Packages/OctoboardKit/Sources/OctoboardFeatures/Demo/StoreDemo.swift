#if DEBUG
  import Foundation
  import OctoboardClient

  /// Store scenes reuse the scripted connection. The manifests stay outside the app bundle.
  enum StoreDemo {
    typealias Fields = ProtocolFixtures.Fields
    private static let content: Fields? = {
      guard let value = ProcessInfo.processInfo.environment["DEMO_STORE"] else { return nil }
      return try? JSONSerialization.jsonObject(with: Data(value.utf8)) as? Fields
    }()

    static var computers: [String]? {
      guard let names = content?["computers"] as? [String], names.count == 2 else { return nil }
      return names
    }
    static var tasks: [String] { content?["tasks"] as? [String] ?? [] }

    static var report: Fields? { content?["report"] as? Fields }

    static func localize(_ record: Fields) -> Fields {
      guard let titles = content?["titles"] as? [String: String], let id = record["id"] as? String,
        let title = titles[id]
      else { return record }
      var result = record
      result["title"] = title
      if id == "s-coord" {
        result["default_title"] = title
        result["status"] = "working"
      } else if id != "s-sync" {
        result["bound_to"] = "s-coord"
      }
      if id == "s-docs" { result["status"] = "working" }
      if id == "s-sidebar" {
        result["branches"] = ["feat/offline"]
        result["agent"] = "codex"
      }
      if id == "s-release" { result["agent"] = "codex" }
      return result
    }

    static var terminal: String? {
      guard let lines = content?["conversation"] as? [String] else { return nil }
      return lines.joined(separator: "\r\n")
    }
  }
#endif
