import Foundation
import OctoboardClient
import Testing
import UniformTypeIdentifiers

@testable import OctoboardFeatures

/// The file `ShareLink` offers, asked for as a receiver of the share sheet does.
@Suite struct ViewerSharedFileTests {
  @Test func theReceiverGetsTheFileUnderItsNameFromTheCopiesThatAreCleared() async throws {
    let name = "\(UUID().uuidString).rs"
    let provider = NSItemProvider()
    provider.register(ViewerSharedFile(name: name, data: Data("fn main() {}".utf8)))
    let received: (name: String, data: Data)? = await withCheckedContinuation { continuation in
      _ = provider.loadFileRepresentation(forTypeIdentifier: UTType.data.identifier) { url, _ in
        // The file is there only until this returns.
        continuation.resume(
          returning: url.flatMap { url in (try? Data(contentsOf: url)).map { (url.lastPathComponent, $0) } })
      }
    }
    #expect(received?.name == name)
    #expect(received?.data == Data("fn main() {}".utf8))

    let folders = try FileManager.default.contentsOfDirectory(
      at: FileCopies.directory, includingPropertiesForKeys: nil)
    let copy = try #require(
      folders.map { $0.appending(path: name) }.first { FileManager.default.fileExists(atPath: $0.path) })
    FileCopies.discard(copy)
    #expect(!FileManager.default.fileExists(atPath: copy.path))
  }
}
