import OctoboardTransport

extension Localizer {
  /// What taking a device's key back left behind, as the desktop tells it (`remoteDaemons/deviceKeyRemoval.tsx`): the
  /// line that may still be on the host, or the file that may be incomplete, and the private key where the keychain
  /// kept it; what the host or the keychain said follows. The take-back notice and the clean-up's result both word it
  /// so. `device` is the device as it was; nil for a private key of a device no longer saved, which only the keychain
  /// can have kept.
  func keyRemovalText(_ outcome: DeviceKeyRemoval.Outcome, device: Device?) -> String {
    var paragraphs: [String] = []
    var details: [String] = []
    let host = device.map { isolated($0.host) } ?? ""
    let user = device.map { isolated($0.user) } ?? ""
    switch outcome.line {
    case .leftOnHost(let mark, let file, let detail):
      var text =
        file.map { app("devices.deviceKey.left.body", host, isolated(mark), isolated($0), user) }
        ?? app("devices.deviceKey.left.body.unknownFile", host, isolated(mark), user)
      if outcome.privateKeyLeft == nil && !outcome.privateKeyKept {
        text = sentences([text, app("devices.deviceKey.left.privateKeyRemoved")])
      }
      paragraphs.append(text)
      details.append(detail)
    case .fileIncomplete(let copy, let detail):
      paragraphs.append(app("devices.deviceKey.incomplete.body", host, user, isolated(copy)))
      details.append(detail)
    case .notInstalled, .removed:
      break
    }
    if outcome.privateKeyKept { paragraphs.append(app("devices.deviceKey.privateKeyKept")) }
    if let left = outcome.privateKeyLeft {
      paragraphs.append(
        device == nil
          ? app("settings.uninstall.reason.privateKey") : app("devices.deviceKey.privateKeyLeft.body", user, host))
      details.append(left)
    }
    return (paragraphs + details.filter { !$0.isEmpty }).joined(separator: "\n\n")
  }
}
