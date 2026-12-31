import Foundation
import OctoboardClient
import OctoboardTransport
import Testing

@testable import OctoboardFeatures

/// Adding a device that signs in the first time with a saved one's key: what the form accepts, and what the saved list
/// keeps of it, which is nothing on disk.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct BorrowedKeyDeviceTests {
  private let studio = Device(
    name: "Studio", user: "me", host: "studio.invalid", fingerprint: "SHA256:host", authentication: .deviceKey,
    deviceKey: DeviceKeyRecord(
      file: "~/.ssh/authorized_keys", mark: "Octoboard on Phone",
      accepted: DeviceKeyTarget(user: "me", host: "studio.invalid", port: 22, fingerprint: "SHA256:host")))
  private let away = Device(name: "Studio away", user: "me", host: "studio.tailnet.invalid")
  private let key = Data([1])

  private func model(_ devices: [Device], keys: HeldKeys) throws -> (SavedDevices, DeviceRepository) {
    let repository = DeviceRepository(
      file: FileManager.default.temporaryDirectory.appendingPathComponent("devices-\(UUID().uuidString).json"),
      keys: keys)
    try repository.save(devices)
    let saved = SavedDevices(
      connected: ConnectedDevices(), repository: repository, connector: Unreachable(), appName: "Octoboard")
    return (saved, repository)
  }

  private func holding() throws -> HeldKeys {
    let keys = HeldKeys()
    try keys.save(key, for: studio.id)
    return keys
  }

  @Test func onlyADeviceThatSignsInWithAKeyHeldHereLends() throws {
    let keys = try holding()
    var unpinned = studio
    unpinned.id = .make()
    unpinned.fingerprint = nil
    try keys.save(key, for: unpinned.id)
    var keyless = studio
    keyless.id = .make()
    let password = Device(user: "me", host: "box.invalid", fingerprint: "SHA256:host")
    try keys.save(key, for: password.id)
    var unproven = studio
    unproven.id = .make()
    unproven.deviceKey.accepted = nil
    try keys.save(key, for: unproven.id)
    let (saved, _) = try model([studio, unpinned, keyless, password, unproven], keys: keys)
    #expect(saved.lenders() == [studio])
  }

  @Test func theLoanIsNotSavedAndTheNewDeviceIsAPasswordOne() throws {
    let keys = try holding()
    let (saved, repository) = try model([studio], keys: keys)
    let lent = try #require(studio.lendableKey)
    #expect(saved.save(away, borrowing: lent))
    #expect(saved.borrowings == [away.id: lent])
    #expect(try repository.load() == [studio, away])
    #expect(try repository.load().last?.authentication == .password)
    #expect(try keys.storedDevices() == [studio.id])
    // The app started again knows no loan.
    let again = SavedDevices(
      connected: ConnectedDevices(), repository: repository, connector: Unreachable(), appName: "Octoboard")
    #expect(again.borrowings.isEmpty)
  }

  @Test func aLoanThatDoesNotHoldSavesNothing() throws {
    let keys = try holding()
    let (saved, _) = try model([studio], keys: keys)
    let lent = try #require(studio.lendableKey)
    var other = away
    other.user = "root"
    #expect(!saved.save(other, borrowing: lent))
    #expect(saved.lends(lent))
    try keys.delete(for: studio.id)
    #expect(!saved.lends(lent))
    #expect(!saved.save(away, borrowing: lent))
    saved.remove(studio)
    #expect(!saved.save(away, borrowing: lent))
    #expect(saved.devices.isEmpty)
  }

  @Test func aCorrectedAddressKeepsTheLoanAndAnotherAccountMethodOrADisconnectEndsIt() throws {
    let keys = try holding()
    let lent = try #require(studio.lendableKey)
    let changes: [(Bool, (inout Device) -> Void)] = [
      (true, { $0.host = "studio.other.invalid" }), (true, { $0.name = "Renamed" }),
      (false, { $0.user = "root" }), (false, { $0.authentication = .privateKeyText }),
      (false, { $0.fingerprint = "SHA256:other" }),
    ]
    for (keeps, change) in changes {
      let (saved, _) = try model([studio], keys: keys)
      #expect(saved.save(away, borrowing: lent))
      var edited = away
      change(&edited)
      #expect(saved.save(edited))
      #expect((saved.borrowings[away.id] != nil) == keeps)
    }
    let (saved, _) = try model([studio], keys: keys)
    #expect(saved.save(away, borrowing: lent))
    saved.connect(away)
    saved.disconnect(away)
    #expect(saved.borrowings.isEmpty)
    #expect(saved.devices == [studio, away])
    #expect(try keys.key(for: studio.id) == key)
  }

  @Test func removingEitherDeviceLeavesTheOtherAndItsKey() async throws {
    let keys = try holding()
    var own = away
    own.fingerprint = "SHA256:host"
    own.authentication = .deviceKey
    own.deviceKey = DeviceKeyRecord(file: "~/.ssh/authorized_keys", mark: "Octoboard on Phone (3f9a12bc)")
    try keys.save(Data([2]), for: own.id)
    let (saved, _) = try model([studio, own], keys: keys)
    #expect(saved.sharesAccount(studio))
    #expect(saved.sharesAccount(own))
    saved.remove(studio)
    #expect(saved.devices == [own])
    // The key is taken back after the removal, from a host that does not answer here.
    while try keys.key(for: studio.id) != nil { await Task.yield() }
    #expect(try keys.key(for: own.id) == Data([2]))
    #expect(!saved.sharesAccount(own))
  }

  @Test func aLockedFileIsToldWithoutAskingForItsLockToBeDeleted() {
    let l = Localizer(language: "en")
    let folder = "~/.ssh/authorized_keys.octoboard-lock"
    let lock = KeyFileLock(folder: folder)
    let line = DeviceKeyRemoval.Line.leftOnHost(mark: "m", file: "f", detail: "")
    let texts = [
      l.keyNotAddedText(KeyNotAddedNotice(device: away, borrowed: true, lock: lock)),
      l.keyNotAddedText(KeyNotAddedNotice(device: away, borrowed: false, lock: lock)),
      l.keyRemovalText(DeviceKeyRemoval.Outcome(line: line, lock: lock), device: away),
    ]
    let lockBody = l.app("devices.keyFile.locked.body", l.isolated("\(away.user)@\(away.host)"))
    let leftover = l.app("devices.keyFile.locked.leftover", l.isolated(folder))
    for text in texts {
      let paragraphs = text.components(separatedBy: "\n\n")
      #expect(paragraphs.contains(lockBody))
      #expect(paragraphs.contains(leftover))
    }
    // The Windows outcome reports the contention without asking anyone to check an on-disk lock.
    let windows = l.keyNotAddedText(KeyNotAddedNotice(device: away, borrowed: true, lock: KeyFileLock(folder: nil)))
    let next = l.app("devices.borrow.notAdded.body", l.isolated("\(away.user)@\(away.host)"))
    #expect(windows.components(separatedBy: "\n\n") == [lockBody, next])
    #expect(l.keyNotAddedText(KeyNotAddedNotice(device: away, borrowed: true)) == next)
  }

  @Test func theFormNamesWhatKeepsTheKeyFromBeingUsed() throws {
    var draft = DeviceDraft(away)
    draft.base = nil
    #expect(draft.lenderProblem == nil)
    #expect(draft.borrowing == nil)
    draft.borrows = true
    #expect(draft.lenderProblem == .notChosen)
    draft.lender = studio
    #expect(draft.lenderProblem == nil)
    #expect(draft.borrowing == studio.lendableKey)
    draft.user = "Me"
    #expect(draft.lenderProblem == .otherAccount("me"))
    draft.user = " me "
    #expect(draft.lenderProblem == nil)
    draft.fingerprint = "SHA256:other"
    #expect(draft.lenderProblem == .otherHostKey)
    // Another way chosen, the device picked before is no matter.
    draft.borrows = false
    #expect(draft.lenderProblem == nil)
    #expect(draft.borrowing == nil)
  }
}
