import Foundation
import Synchronization

/// The temporary copies of the daemon's files made on this device to be saved or shared: each in a folder of its own,
/// named by a UUID, under one directory that holds nothing else, so that what is left over can be told from any other
/// temporary file.
///
/// A copy is discarded once the app is told it was used. It is not always told: the system never says when it is done
/// with a file a `Transferable` gave it, a share sheet can go without reporting back, and the app can be ended with a
/// copy under way. Those are removed by a later run of the app, by age (`removeLeftovers`), as the receiver may still be
/// reading a recent one.
public enum FileCopies {
  /// Where the copies are.
  public static var directory: URL {
    FileManager.default.temporaryDirectory.appending(path: "FileCopies", directoryHint: .isDirectory)
  }

  /// How long after it was last written to a copy counts as left over: far longer than a share takes.
  static let leftoverAge: TimeInterval = 24 * 60 * 60

  /// The folders of the copies this run of the app made, which a share sheet may hold open for however long.
  private static let made = Mutex<Set<String>>([])

  /// Writes `data` to a new copy called `name`; a failure leaves nothing behind. While the device is locked the copy
  /// can still be made, and written or read by whoever has it open, but not opened.
  public static func write(_ data: Data = Data(), named name: String, in directory: URL = directory) throws -> URL {
    let id = UUID().uuidString
    _ = made.withLock { $0.insert(id) }
    let folder = directory.appending(path: id, directoryHint: .isDirectory)
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let url = folder.appending(path: name, directoryHint: .notDirectory)
      try data.write(to: url, options: .completeFileProtectionUnlessOpen)
      return url
    } catch {
      try? FileManager.default.removeItem(at: folder)
      throw error
    }
  }

  /// Removes a copy `write` made in `directory`, with its folder; a file anywhere else is left alone.
  public static func discard(_ url: URL, in directory: URL = directory) {
    let folder = url.standardizedFileURL.deletingLastPathComponent()
    guard isCopyFolder(folder, of: directory) else { return }
    try? FileManager.default.removeItem(at: folder)
  }

  /// Removes the copies an earlier run of the app left and that were not written to for `leftoverAge`. What is not a
  /// copy's folder, or whose age cannot be read, is left alone.
  public static func removeLeftovers(in directory: URL = directory, now: Date = .now) {
    guard isRealDirectory(directory) else { return }
    for name in (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? [] {
      let folder = directory.appending(path: name, directoryHint: .isDirectory)
      guard isCopyFolder(folder, of: directory), !made.withLock({ $0.contains(name) }) else { continue }
      guard let files = contents(of: folder) else { continue }
      // A file written in parts moves its own date, not its folder's.
      let isLeftover = ([folder] + files).allSatisfy { url in
        guard let date = try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
        else { return false }
        return now.timeIntervalSince(date) > leftoverAge
      }
      guard isLeftover else { continue }
      try? FileManager.default.removeItem(at: folder)
    }
  }

  private static func contents(of directory: URL) -> [URL]? {
    try? FileManager.default.contentsOfDirectory(
      at: directory, includingPropertiesForKeys: [.contentModificationDateKey])
  }

  /// Whether `folder` is a copy's: named by a UUID and directly in `directory`, neither of them a symbolic link.
  private static func isCopyFolder(_ folder: URL, of directory: URL) -> Bool {
    UUID(uuidString: folder.lastPathComponent) != nil
      && folder.standardizedFileURL.deletingLastPathComponent().path == directory.standardizedFileURL.path
      && isRealDirectory(directory) && isRealDirectory(folder)
  }

  /// Whether a directory is at `url` itself, not behind a symbolic link there.
  private static func isRealDirectory(_ url: URL) -> Bool {
    let type = try? FileManager.default.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType
    return type == .typeDirectory
  }
}
