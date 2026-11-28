import OctoboardTransport

extension Localizer {
  /// What a device that got no key of its own is left with, after why where the host's file was locked.
  func keyNotAddedText(_ notice: KeyNotAddedNotice) -> String {
    let device = notice.device
    var paragraphs = notice.lock.map { keyFileLockedText($0, user: device.user, host: device.host) } ?? []
    paragraphs.append(
      notice.borrowed
        ? app("devices.borrow.notAdded.body", isolated("\(device.user)@\(device.host)"))
        : app("devices.deviceKey.notAdded.next"))
    if notice.lineMayRemain, let mark = device.deviceKey.mark {
      paragraphs.append(app("devices.borrow.notAdded.lineMayRemain", isolated(mark)))
    }
    return paragraphs.joined(separator: "\n\n")
  }

  /// That another change held the host's authorized keys, and, on a host where one that was cut off leaves its lock,
  /// what to look at should they stay locked. The lock may be in use, so nothing here says to delete it.
  private func keyFileLockedText(_ lock: KeyFileLock, user: String, host: String) -> [String] {
    [app("devices.keyFile.locked.body", isolated("\(user)@\(host)"))]
      + (lock.folder.map { [app("devices.keyFile.locked.leftover", isolated($0))] } ?? [])
  }

  /// What taking a device's key back left behind, as the desktop tells it (`remoteDaemons/deviceKeyRemoval.tsx`): the
  /// line that may still be on the host, or the file that may be incomplete, and the private key where the keychain
  /// kept it; what the host or the keychain said follows. The host named is the one the key was taken back from, which
  /// the address saved for the device may not be.
  func keyRemovalText(_ outcome: DeviceKeyRemoval.Outcome, device: Device) -> String {
    var paragraphs: [String] = []
    var details: [String] = []
    let host = isolated(device.keyTarget.host)
    let user = isolated(device.keyTarget.user)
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
    if let lock = outcome.lock {
      paragraphs += keyFileLockedText(lock, user: device.keyTarget.user, host: device.keyTarget.host)
    }
    if outcome.privateKeyKept { paragraphs.append(app("devices.deviceKey.privateKeyKept")) }
    if let left = outcome.privateKeyLeft {
      paragraphs.append(app("devices.deviceKey.privateKeyLeft.body", user, host))
      details.append(left)
    }
    return (paragraphs + details.filter { !$0.isEmpty }).joined(separator: "\n\n")
  }
}
