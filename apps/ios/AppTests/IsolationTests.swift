import Foundation
import OctoboardClient
import Testing

@testable import Octoboard
@testable import OctoboardFeatures

/// Values substituted into the app's sentences keep their own direction ("Text direction" in
/// `docs/conventions/ui-accessibility.md`): each sits between first-strong isolates, the words around it do not.
@MainActor
@Suite struct IsolationTests {
  private let english = Localizer(daemonLanguage: "en")
  private let arabic = Localizer(daemonLanguage: "ar")

  @Test func aValueIsWrappedInFirstStrongIsolates() {
    #expect(english.isolated("feat/login") == "\u{2068}feat/login\u{2069}")
  }

  @Test func aListIsolatesEachItemAndJoinsThemInTheLanguage() {
    let list = english.isolatedList(["North wing", "South wing"])
    #expect(list == "\u{2068}North wing\u{2069} and \u{2068}South wing\u{2069}")
    // The joining words are the language's own, outside the isolates.
    let joined = arabic.isolatedList(["a", "b"])
    #expect(joined.contains("\u{2068}a\u{2069}") && joined.contains("\u{2068}b\u{2069}"))
    #expect(!joined.contains(" and "))
  }

  @Test func anAccountsNameIsIsolatedWhereItCannotRunASession() {
    let store = DeviceStore()
    let disabled = english.problem(.disabled(name: "Work 2"), store: store, now: 0)
    #expect(disabled.contains("\u{2068}Work 2\u{2069}"))
    let sharing = english.problem(.changingSharing(name: "Work 2"), store: store, now: 0)
    #expect(sharing.contains("\u{2068}Work 2\u{2069}"))
    let signedOut = english.problem(.signedOut(name: "Work 2", agent: "nobody", account: nil), store: store, now: 0)
    #expect(signedOut.contains("\u{2068}Work 2\u{2069}"))
    // In a right-to-left language the name keeps its own order the same way.
    #expect(arabic.problem(.disabled(name: "Work 2"), store: store, now: 0).contains("\u{2068}Work 2\u{2069}"))
  }

  @Test func theRequestSentencesNamesAreIsolatedByTheLocalizersWords() {
    #expect(english.words.isolate("api") == "\u{2068}api\u{2069}")
  }
}
