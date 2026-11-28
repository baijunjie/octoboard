import Foundation
import OctoboardFeatures
import Testing

/// The shared strings' plural messages, formatted through `Localizer` from the app bundle's String Catalog.
@Suite struct PluralTests {
  @Test func aCountChoosesTheEnglishForm() {
    let l = Localizer(daemonLanguage: "en")
    #expect(l.shared("sidebar.git.ahead", 1) == "1 commit ahead")
    #expect(l.shared("sidebar.git.ahead", 3) == "3 commits ahead")
  }

  @Test func aCountChoosesAmongTheLanguagesOwnCategories() {
    let l = Localizer(daemonLanguage: "ru")
    // Russian's `one` form names a single branch, its `few` form several.
    #expect(l.shared("dialog.sessionRequest.branches", "main", 1).hasPrefix("Ветка "))
    #expect(l.shared("dialog.sessionRequest.branches", "a, b, c", 3).hasPrefix("Ветки "))
  }

  @Test func aCountTheMessageDoesNotShowStillChoosesItsForm() {
    let l = Localizer(daemonLanguage: "en")
    #expect(l.shared("dialog.sessionRequest.branches", "main", 1) == "The branch main would be transferred to it.")
    #expect(
      l.shared("dialog.sessionRequest.branches", "a, b", 2) == "The branches a, b would be transferred to it.")
  }

  @Test func aStringArgumentIsFilledBesideACount() {
    let l = Localizer(daemonLanguage: "en")
    #expect(l.shared("dialog.switchAccount.failed", 2, "Work") == "2 sessions could not move to Work")
  }
}
