#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol

  /// The demo daemon's synthetic 6 MiB file `logs/huge.log`: past the budget of a read, which refuses it as too large,
  /// and served in parts by `read_file_range`, so the viewer's save and share with progress can be tried.
  enum DemoFileRanges {
    private typealias F = ProtocolFixtures

    static let path = "logs/huge.log"
    static let size = 6 * 1024 * 1024
    static let version = "huge-1"

    /// Answers a read of the huge file or a range of it; false for any other request.
    static func answer(_ request: ControlInput.BrowseRequest, on connection: ScriptedConnection) -> Bool {
      switch request.body {
      case .readProjectFile(let read) where read.path == path && (read.from == nil || read.from == .live):
        reply(
          F.error(
            id: request.id, code: "limit_exceeded", message: "The file is too large to read.",
            params: ["limit": "file_bytes", "max": "4194304", "size": "\(size)"]), on: connection)
        return true
      case .readFileRange(let read):
        guard case .project(let file) = read.file, file.path == path else { return false }
        let start = min(max(read.offset, 0), size)
        let end = min(size, start + min(max(read.length, 0), 1024 * 1024))
        let data = Data((start..<end).map { UInt8(truncatingIfNeeded: $0 % 61 + 32) })
        var fields: F.Fields = [
          "type": "file_range", "offset": start, "size": size, "version": version,
          "data": data.base64EncodedString(),
        ]
        if let id = request.id { fields["id"] = id }
        reply(F.frame(fields), on: connection)
        return true
      default:
        return false
      }
    }

    private static func reply(_ frame: String, on connection: ScriptedConnection) {
      Task {
        try? await Task.sleep(for: .milliseconds(Int.random(in: 250...500)))
        connection.deliver(frame)
      }
    }
  }
#endif
