import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// A dialog that opens by itself holds its buttons once it has come up, and again for each question that takes the
/// place of the one answered.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct DialogActionsHoldTests {
  @Test func aQuestionHoldsTheButtonsForAMomentAndSoDoesTheNext() async throws {
    let asked = Asked()
    let window = try show(AskedView(asked: asked))
    defer { window.isHidden = true }
    let start = asked.time.now
    await eventually { await settled(window) && asked.sleeps == 1 }
    #expect(asked.held == ["first": [true]])
    await asked.time.fireNext()
    await eventually { await settled(window) && asked.held["first"] == [true, false] }
    #expect(asked.time.now - start == DialogActionsHold.duration)

    asked.id = "second"
    await eventually { await settled(window) && asked.sleeps == 2 }
    // Held from the update that shows it, not one later.
    #expect(asked.held["second"] == [true])
    await asked.time.fireNext()
    await eventually { await settled(window) && asked.held["second"] == [true, false] }
    #expect(asked.time.now - start == DialogActionsHold.duration * 2)
  }

  @Test func aQuestionReplacedWhileHeldLeavesTheNextItsOwnHold() async throws {
    let asked = Asked()
    let window = try show(AskedView(asked: asked))
    defer { window.isHidden = true }
    await eventually { await settled(window) && asked.sleeps == 1 }
    asked.id = "second"
    // The first one's wait ends with it, and does not let the second one's buttons go.
    await eventually { await settled(window) && asked.sleeps == 2 && asked.time.sleeping == 1 }
    #expect(asked.held == ["first": [true], "second": [true]])
    await asked.time.fireNext()
    await eventually { await settled(window) && asked.held["second"] == [true, false] }
  }

  @Test func theHoldIsCountedFromTheEndOfThePresentation() async throws {
    let asked = Asked()
    let window = try show(Color.clear)
    defer { window.isHidden = true }
    let sheet = UIHostingController(rootView: AskedView(asked: asked))
    try #require(window.rootViewController).present(sheet, animated: true) { asked.presented = true }
    await eventually { await settled(window) && asked.sleeps == 1 }
    #expect(asked.sleptBeforePresented == false)
    #expect(asked.held == ["first": [true]])
  }

  @Test func aPresentationWhoseEndIsNeverToldDoesNotHoldTheButtonsForGood() async throws {
    let asked = Asked()
    let window = try show(Color.clear)
    // So slow that the sheet does not finish coming up within the test.
    window.layer.speed = 0.0001
    defer { window.isHidden = true }
    let sheet = UIHostingController(rootView: AskedView(asked: asked))
    try #require(window.rootViewController).present(sheet, animated: true) { asked.presented = true }
    let start = asked.time.now
    await eventually { await settled(window) && asked.time.sleeping == 1 }
    #expect(asked.sleeps == 0)
    await asked.time.fireNext()
    await eventually { await settled(window) && asked.sleeps == 1 }
    #expect(asked.held == ["first": [true]])
    await asked.time.fireNext()
    await eventually { await settled(window) && asked.held["first"] == [true, false] }
    #expect(!asked.presented)
    #expect(asked.time.now - start == DialogActionsHold.longestPresentation + DialogActionsHold.duration)
  }

  @Test func comingBackFromTheBackgroundHoldsTheButtonsAgain() async throws {
    let asked = Asked()
    let window = try show(AskedView(asked: asked))
    defer { window.isHidden = true }
    await eventually { await settled(window) && asked.sleeps == 1 }
    await asked.time.fireNext()
    await eventually { await settled(window) && asked.held["first"] == [true, false] }

    // Held while away, so they are from the first moment back.
    asked.phase = .background
    await eventually { await settled(window) && asked.held["first"] == [true, false, true] }
    asked.phase = .inactive
    #expect(await settled(window))
    #expect(asked.sleeps == 1)
    asked.phase = .active
    await eventually { await settled(window) && asked.sleeps == 2 }
    #expect(asked.held["first"] == [true, false, true])
    await asked.time.fireNext()
    await eventually { await settled(window) && asked.held["first"] == [true, false, true, false] }

    // Something passing in front, such as Control Center, is no such leave.
    asked.phase = .inactive
    #expect(await settled(window))
    asked.phase = .active
    #expect(await settled(window))
    #expect(asked.sleeps == 2)
    #expect(asked.held["first"] == [true, false, true, false])
  }

  @Test func aDecisionOpensAtHalfTheScreenOnlyWhereThatHoldsEnough() {
    #expect(DecisionSheetHeights.heights(usesHomeColumns: false, size: .xxxLarge) == [.medium, .large])
    #expect(DecisionSheetHeights.heights(usesHomeColumns: false, size: .accessibility1) == [.large])
    #expect(DecisionSheetHeights.heights(usesHomeColumns: true, size: .large) == [.large])
  }

  @Test func aDialogThatComesUpInTheBackgroundIsHeldFromTheReturn() async throws {
    let asked = Asked()
    asked.phase = .background
    let window = try show(AskedView(asked: asked))
    defer { window.isHidden = true }
    await eventually { await settled(window) && asked.held["first"] == [true] }
    #expect(asked.time.sleeping == 0)
    asked.phase = .active
    await eventually { await settled(window) && asked.sleeps == 1 }
    #expect(asked.held["first"] == [true])
    await asked.time.fireNext()
    await eventually { await settled(window) && asked.held["first"] == [true, false] }
  }

  /// Lets SwiftUI take in what changed; always true, for a condition to be read after it.
  private func settled(_ window: UIWindow) async -> Bool {
    if let view = window.rootViewController?.view { _ = await drawn(view) }
    return true
  }

  /// The question on screen, and for each one what its buttons were told in turn.
  @MainActor @Observable fileprivate final class Asked {
    var id = "first"
    var phase = ScenePhase.active
    @ObservationIgnored var held: [String: [Bool]] = [:]
    @ObservationIgnored let time = ManualTime()
    /// How many holds have been started, and whether the first was while the sheet was still coming up.
    @ObservationIgnored var sleeps = 0
    @ObservationIgnored var sleptBeforePresented: Bool?
    @ObservationIgnored var presented = false

    func sleep(_ duration: Duration) async {
      if duration == DialogActionsHold.duration {
        if sleptBeforePresented == nil { sleptBeforePresented = !presented }
        sleeps += 1
      }
      await time.sleep(duration)
    }
  }

  private struct AskedView: View {
    let asked: Asked

    var body: some View {
      Buttons(asked: asked).id(asked.id).holdingDialogActions(replacing: asked.id) { await asked.sleep($0) }
        .environment(\.scenePhase, asked.phase)
    }

    struct Buttons: View {
      let asked: Asked
      @Environment(\.dialogActionsHeld) private var held

      var body: some View {
        Color.clear.onChange(of: held, initial: true) { _, held in asked.held[asked.id, default: []].append(held) }
      }
    }
  }

  /// The window showing `content`, for the test to hold: nothing else keeps it, and its view stops updating without it.
  private func show(_ content: some View) throws -> UIWindow {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.rootViewController = UIHostingController(rootView: content)
    window.isHidden = false
    return window
  }
}
