import Foundation
import OctoboardFeatures
import Testing

/// The shared strings' plural messages, formatted through `Localizer` from the app bundle's String Catalog.
@Suite struct PluralTests {
  @Test func aCountChoosesTheEnglishForm() {
    let l = Localizer(language: "en")
    #expect(l.shared("sidebar.git.ahead", 1).contains("1"))
    #expect(l.shared("sidebar.git.ahead", 3).contains("3"))
  }

  @Test func aCountChoosesAmongTheLanguagesOwnCategories() {
    let l = Localizer(language: "ru")
    // Russian's `one` form names a single branch, its `few` form several.
    let one = l.shared("dialog.sessionRequest.branches", "main", 1)
    let few = l.shared("dialog.sessionRequest.branches", "main", 3)
    #expect(one.contains("main") && few.contains("main"))
    #expect(one != few)
  }

  @Test func aCountTheMessageDoesNotShowStillChoosesItsForm() {
    let l = Localizer(language: "en")
    let one = l.shared("dialog.sessionRequest.branches", "main", 1)
    let other = l.shared("dialog.sessionRequest.branches", "main", 2)
    #expect(one.contains("main") && other.contains("main"))
    #expect(one != other)
  }

  @Test func aStringArgumentIsFilledBesideACount() {
    let l = Localizer(language: "en")
    let value = l.shared("dialog.switchAccount.failed", 2, "Work")
    #expect(value.contains("2") && value.contains("Work"))
  }
}
