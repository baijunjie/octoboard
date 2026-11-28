import Foundation
import OctoboardClient
import OctoboardSSH
import OctoboardTransport

/// The key this installation signs its requests to the push service with, kept as the device keys are: readable only on
/// this phone while it is unlocked, and never synced.
struct KeychainInstallationKey: InstallationKeyStore {
  private let keys = KeychainDeviceKeys(service: "dev.octoboard.ios.installation-key")
  private let account = Device.ID(rawValue: "installation")

  func load() throws -> Data? { try keys.key(for: account) }
  func save(_ key: Data) throws { try keys.save(key, for: account) }
  func delete() throws { try keys.delete(for: account) }
}
