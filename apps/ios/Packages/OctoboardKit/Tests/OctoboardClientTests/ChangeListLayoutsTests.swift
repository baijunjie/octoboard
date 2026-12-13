import Foundation
import Testing

@testable import OctoboardClient

@Suite struct ChangeListLayoutsTests {
  @Test func eachProjectKeepsItsOwnLayoutAndStartsFlat() {
    let storage = MemoryStorage()
    let layouts = ChangeListLayouts(storage: storage)
    #expect(!layouts.groupedByFolder(device: "d1", project: "p"))
    layouts.setGroupedByFolder(true, device: "d1", project: "p")
    #expect(layouts.groupedByFolder(device: "d1", project: "p"))
    #expect(!layouts.groupedByFolder(device: "d1", project: "q"))
    #expect(!layouts.groupedByFolder(device: "d2", project: "p"))
    // Kept across launches: a new reader of the same storage sees it.
    #expect(ChangeListLayouts(storage: storage).groupedByFolder(device: "d1", project: "p"))
    layouts.setGroupedByFolder(false, device: "d1", project: "p")
    #expect(!ChangeListLayouts(storage: storage).groupedByFolder(device: "d1", project: "p"))
  }

  @Test func anUnreadableRecordReadsAsFlat() {
    let storage = MemoryStorage()
    storage.set(Data("{".utf8), forKey: ChangeListLayouts.storageKey)
    #expect(!ChangeListLayouts(storage: storage).groupedByFolder(device: "d", project: "p"))
  }

  @Test func theEarliestGroupedAreForgottenPastTheCap() {
    let layouts = ChangeListLayouts(storage: MemoryStorage())
    for index in 0...ChangeListLayouts.maxProjects {
      layouts.setGroupedByFolder(true, device: "d", project: "p\(index)")
    }
    #expect(!layouts.groupedByFolder(device: "d", project: "p0"))
    #expect(layouts.groupedByFolder(device: "d", project: "p1"))
  }
}

@Suite struct DownloadFailureMessageTests {
  @Test func aFullDiskHasTheDiskSpaceRemedy() {
    let error = NSError(domain: NSCocoaErrorDomain, code: NSFileWriteOutOfSpaceError)
    #expect(SystemFailureCause(error) == .diskSpace)
    let posix = NSError(
      domain: NSCocoaErrorDomain, code: NSFileWriteUnknownError,
      userInfo: [NSUnderlyingErrorKey: NSError(domain: NSPOSIXErrorDomain, code: 28)])
    #expect(SystemFailureCause(posix) == .diskSpace)
    let message = DownloadFailureMessage(.storage(message: "No space left on device", cause: .diskSpace))
    #expect(message?.sentence == .key("error.systemFailure.diskSpace"))
    #expect(message?.remedy == "error.recovery.diskSpace")
    #expect(message?.details == "No space left on device")
  }

  @Test func aDeniedWriteHasTheAccessRemedyAndAnyOtherIsUnexpected() {
    #expect(SystemFailureCause(NSError(domain: NSPOSIXErrorDomain, code: 13)) == .access)
    #expect(SystemFailureCause(NSError(domain: NSCocoaErrorDomain, code: NSFileWriteNoPermissionError)) == .access)
    #expect(SystemFailureCause(NSError(domain: "x", code: 1)) == .other)
    #expect(DownloadFailureMessage(.storage(message: "m", cause: .access))?.remedy == "error.recovery.access")
    let other = DownloadFailureMessage(.storage(message: "m", cause: .other))
    #expect(other?.sentence == .key("error.unexpected.summary"))
    #expect(other?.remedy == nil)
  }

  @Test func theOtherFailuresKeepTheDesktopsWords() {
    #expect(DownloadFailureMessage(.cancelled) == nil)
    #expect(DownloadFailureMessage(.sourceChanged)?.remedy == "error.recovery.fileChanging")
    #expect(DownloadFailureMessage(.connectionLost)?.remedy == "error.recovery.connection")
    let gone = DaemonError(code: "file_not_found", params: ["path": "a", "root": "temporary"], message: "")
    #expect(DownloadFailureMessage(.daemon(gone))?.remedy == nil)
    let goneHere = DaemonError(code: "file_not_found", params: ["path": "a"], message: "")
    #expect(DownloadFailureMessage(.daemon(goneHere))?.remedy == "error.recovery.hostPathGone")
    #expect(DownloadFailureMessage(.daemon(goneHere))?.sentence == .daemon(goneHere))
    let goneFromProject = DaemonError(code: "file_not_found", params: ["path": "a", "root": "project"], message: "")
    #expect(DownloadFailureMessage(.daemon(goneFromProject))?.remedy == "error.recovery.hostPathGone")
    // A path elsewhere on the host, or in a place this version does not know, has nowhere to be found again.
    for root in ["host", "network"] {
      let goneElsewhere = DaemonError(code: "file_not_found", params: ["path": "a", "root": root], message: "")
      #expect(DownloadFailureMessage(.daemon(goneElsewhere))?.remedy == nil)
    }
  }
}
