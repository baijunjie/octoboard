import OctoboardClient
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// The app lock's window over the app's, driven by the notifications the scene posts. No window level is above the
/// on-screen keyboard, so the lock's window takes the key from the app's; that the keyboard leaves the screen with it is
/// not asserted. Serialized: every gate on the scene hears what a test posts.
@MainActor
@Suite(.serialized, .timeLimit(.minutes(1))) struct AppLockGateTests {
  @Test func aCoverIsKeyAsTheSceneDeactivatesAndGivesTheKeyboardBackAsItActivates() async throws {
    let gate = try await Gate()
    defer { gate.close() }
    gate.deactivate()
    let cover = try #require(gate.covers.first)
    #expect(gate.covers.count == 1)
    #expect(cover.bounds.size == gate.window.bounds.size)
    #expect(cover.accessibilityViewIsModal)
    #expect(cover.overrideUserInterfaceStyle == .unspecified)
    #expect(!gate.lock.isLocked)
    #expect(cover.isKeyWindow)
    #expect(!gate.window.isKeyWindow)

    gate.activate()
    #expect(gate.covers.isEmpty)
    #expect(!gate.lock.isLocked)
    #expect(gate.window.isKeyWindow)
    #expect(gate.field.isFirstResponder)
    #expect(gate.field.text == "draft")
  }

  @Test func theWindowKeyUnderACoverIsKeyAgainUnlessItWasHiddenMeanwhile() async throws {
    let gate = try await Gate()
    defer { gate.close() }
    // Above the app's window, as the in-app browser's is.
    let browser = UIWindow(windowScene: gate.scene)
    browser.windowLevel = .normal + 1
    browser.rootViewController = UIViewController()
    defer { browser.isHidden = true }
    browser.makeKeyAndVisible()

    gate.deactivate()
    #expect(!browser.isKeyWindow)
    gate.activate()
    #expect(browser.isKeyWindow)
    #expect(!gate.window.isKeyWindow)

    gate.deactivate()
    browser.isHidden = true
    gate.activate()
    #expect(gate.window.isKeyWindow)
  }

  @Test func theCoverIsInTheAppearanceTheAppIsHeldToAndFollowsAChangeOfIt() async throws {
    let gate = try await Gate(theme: .dark)
    defer { gate.close() }
    gate.deactivate()
    let cover = try #require(gate.covers.first)
    #expect(cover.overrideUserInterfaceStyle == .dark)
    gate.settings.settings.theme = .system
    await eventually { cover.overrideUserInterfaceStyle == .unspecified }
  }

  @Test func theUnlockButtonIsTallEnoughToPressAndFilledWithTheAccent() async throws {
    let gate = try await Gate(accent: .red)
    defer { gate.close() }
    gate.deactivate()
    let cover = try #require(gate.covers.first)
    await eventually { await !ink(of: cover).isEmpty }
    // A cover has no button.
    let covered = await area(of: cover, where: Picture.isRed)
    #expect(covered.isEmpty)

    gate.enterBackground()
    gate.returnFromBackground()
    await eventually { await !area(of: cover, where: Picture.isRed).isEmpty }
    let button = await area(of: cover, where: Picture.isRed)
    #expect(button.height >= 44, "\(button)")

    gate.settings.settings.accent = .green
    await eventually { await !area(of: cover, where: Picture.isGreen).isEmpty }
    let filled = await area(of: cover, where: Picture.isGreen)
    let left = await area(of: cover, where: Picture.isRed)
    #expect(filled.height >= 44, "\(filled)")
    #expect(left.isEmpty, "\(left)")
  }

  /// Black fills the button with white in the dark appearance, where the button's own white label would not show.
  @Test func theUnlockLabelIsDarkOnTheWhiteFillOfTheBlackAccentInTheDarkAppearance() async throws {
    let gate = try await Gate(theme: .dark, accent: .red)
    defer { gate.close() }
    gate.deactivate()
    gate.enterBackground()
    gate.returnFromBackground()
    let cover = try #require(gate.covers.first)
    // The fill is found in a colour that stands out from the dark page; the accent does not change its size.
    await eventually { await !area(of: cover, where: Picture.isRed).isEmpty }
    let button = await area(of: cover, where: Picture.isRed)
    // Clear of the capsule's rounded ends and of its edges.
    let inside = button.insetBy(dx: button.height / 2, dy: 6)
    #expect(!inside.isEmpty, "\(button)")

    gate.settings.settings.accent = .black
    let half = Int(inside.width * inside.height) / 2
    await eventually { await count(of: cover, in: inside, where: Picture.isLight) > half }
    let label = await count(of: cover, in: inside, where: Picture.isDark)
    #expect(label > 0)
  }

  @Test(arguments: [(true, false), (false, true), (true, true)])
  func theLockDoesNotMoveWithTheLargestTextOrALongTitle(largestText: Bool, longTitle: Bool) async throws {
    let gate = try await Gate(
      language: longTitle ? "ru" : "en", appName: longTitle ? "Octoboard Remote Session Supervisor" : "Octoboard")
    defer { gate.close() }
    gate.deactivate()
    let cover = try #require(gate.covers.first)
    await eventually { await !ink(of: cover).isEmpty }
    if largestText {
      let usual = await ink(of: cover)
      // On the lock's window alone, so no other suite's views change size.
      cover.traitOverrides.preferredContentSizeCategory = .accessibilityExtraExtraExtraLarge
      await eventually { await ink(of: cover).height > usual.height }
    }
    let covered = try #require(await picture(of: cover))
    let icon = covered.ink

    gate.enterBackground()
    gate.returnFromBackground()
    await eventually { await ink(of: cover).maxY > icon.maxY }
    let asking = try #require(await picture(of: cover))
    #expect(asking.ink.minY == icon.minY)
    #expect(asking.matches(covered, in: icon))
  }

  @Test func whatDoesNotFitAShortScreenAtTheLargestTextScrolls() async throws {
    let gate = try await Gate(appName: "Octoboard")
    defer { gate.close() }
    gate.deactivate()
    let cover = try #require(gate.covers.first)
    cover.traitOverrides.preferredContentSizeCategory = .accessibilityExtraExtraExtraLarge
    cover.frame.size.height = 240
    await eventually {
      views(in: cover).contains { view in
        guard let scroll = view as? UIScrollView else { return false }
        return scroll.contentSize.height > scroll.bounds.height
      }
    }
  }

  /// A gate that comes after the scene last said anything goes by the state the scene is in.
  @Test func aGateEnteringAWindowOfAnActiveSceneTakesALeftOverCoverOff() async throws {
    let gate = try await Gate(coveredBeforehand: true)
    defer { gate.close() }
    #expect(gate.scene.activationState == .foregroundActive)
    #expect(!gate.lock.isCovered)
  }

  @Test func nothingIsCoveredWithTheLockOff() async throws {
    let gate = try await Gate()
    defer { gate.close() }
    gate.settings.settings.appLock = false
    gate.deactivate()
    #expect(gate.covers.isEmpty)
    gate.enterBackground()
    #expect(gate.covers.isEmpty)
    gate.returnFromBackground()
    #expect(gate.covers.isEmpty)
    #expect(!gate.lock.isLocked)
  }

  @Test func afterTheBackgroundTheLockStaysAndHoldsTheKeyWindowUntilUnlocked() async throws {
    let gate = try await Gate()
    defer { gate.close() }
    gate.deactivate()
    gate.enterBackground()
    let cover = try #require(gate.covers.first)
    #expect(gate.lock.isLocked)
    #expect(cover.isKeyWindow)

    gate.returnFromBackground()
    #expect(gate.lock.isLocked)
    #expect(gate.covers == [cover])
    #expect(cover.isKeyWindow)
    #expect(cover.accessibilityViewIsModal)

    gate.answer.yield(.succeeded)
    await gate.lock.unlock(reason: "")
    // The system's prompt going makes the app active. The key window is handed back within that, with no wait in which
    // another suite could take it.
    gate.activate()
    #expect(gate.covers.isEmpty)
    #expect(gate.window.isKeyWindow)
    #expect(gate.field.text == "draft")
  }

  @Test func aCoverShowsOnlyTheLockAndTheRestComesBelowItOnceLockedAndActiveOrAsking() async throws {
    let gate = try await Gate()
    defer { gate.close() }
    gate.deactivate()
    let cover = try #require(gate.covers.first)
    await eventually { await !ink(of: cover).isEmpty }
    let covered = try #require(await picture(of: cover))
    let icon = covered.ink
    // The lock screen's icon, scaled with the text as it is drawn.
    let size = UIFontMetrics.default.scaledValue(for: 44)
    #expect(covered.isOpaque)
    #expect(!icon.isEmpty && icon.width <= size && icon.height <= size, "\(icon)")

    gate.enterBackground()
    gate.returnFromBackground()
    // The name and the button are drawn below the lock, which has not moved.
    await eventually { await ink(of: cover).maxY > icon.maxY }
    let asking = try #require(await picture(of: cover))
    #expect(asking.ink.minY == icon.minY)
    #expect(asking.matches(covered, in: icon))

    gate.deactivate()
    await eventually { await ink(of: cover) == icon }
    gate.activate()
    await eventually { await ink(of: cover).maxY > icon.maxY }

    let unlocking = Task { await gate.lock.unlock(reason: "") }
    await eventually { gate.lock.isAuthenticating }
    // The system's prompt makes the app inactive too: the button stays through it.
    gate.deactivate()
    let prompted = await ink(of: cover)
    #expect(prompted.maxY > icon.maxY)
    gate.answer.yield(.failed)
    await unlocking.value
    await eventually { await ink(of: cover) == icon }
    gate.activate()
    await eventually { await ink(of: cover).maxY > icon.maxY }
  }

  private func picture(of view: UIView) async -> Picture? {
    Picture(await drawn(view))
  }

  private func ink(of view: UIView) async -> CGRect {
    await picture(of: view)?.ink ?? .zero
  }

  private func area(of view: UIView, where matches: (UInt32) -> Bool) async -> CGRect {
    await picture(of: view)?.bounds(where: matches) ?? .zero
  }

  private func count(of view: UIView, in rect: CGRect, where matches: (UInt32) -> Bool) async -> Int {
    await picture(of: view)?.count(in: rect, where: matches) ?? 0
  }

  private func views(in root: UIView) -> [UIView] {
    [root] + root.subviews.flatMap { views(in: $0) }
  }
}

/// A view gated by a lock, in a key window of the test host's scene: unlocked, with the app active and a field typed
/// into.
@MainActor
private final class Gate {
  let scene: UIWindowScene
  let window: UIWindow
  let field = UITextField(frame: CGRect(x: 20, y: 100, width: 200, height: 44))
  let settings: ClientSettingsStore
  let lock: AppLock
  /// Answers the system's prompt, which stays up until then.
  let answer: AsyncStream<AuthenticationOutcome>.Continuation

  /// `coveredBeforehand` leaves the lock covered before its gate is there.
  init(
    theme: ClientSettings.Theme = .system, accent: ClientSettings.Accent = .blue, language: String? = nil,
    appName: String = "", coveredBeforehand: Bool = false
  ) async throws {
    scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let (answers, answer) = AsyncStream<AuthenticationOutcome>.makeStream()
    self.answer = answer
    let settings = ClientSettingsStore(storage: MemoryStorage())
    settings.settings.appLock = true
    settings.settings.theme = theme
    settings.settings.accent = accent
    self.settings = settings
    lock = AppLock(authenticator: Prompted(answers: answers)) { settings.settings.appLock }
    window = UIWindow(windowScene: scene)
    try #require(covers.isEmpty, "The test host app's own app lock must be off")
    if coveredBeforehand { lock.willResignActive() }
    let info = AppInfo(
      name: appName, version: "", websiteURL: "", repositoryURL: "", issueURL: "", license: "", copyrightYear: "",
      author: "")
    window.rootViewController = UIHostingController(
      rootView: Gated(lock: lock, store: settings, localizer: Localizer(language: language), info: info))
    window.makeKeyAndVisible()
    // The gate is in place once the lock, on from the start, has its window up.
    await eventually { !covers.isEmpty }
    answer.yield(.succeeded)
    await lock.unlock(reason: "")
    await eventually { covers.isEmpty }
    window.makeKey()
    window.rootViewController?.view.addSubview(field)
    field.text = "draft"
    // A setup that fails reaches no test's own teardown.
    let typing = field.becomeFirstResponder()
    if !typing { close() }
    try #require(typing)
  }

  /// The lock's windows on screen: those above alerts that host its content.
  var covers: [UIWindow] {
    scene.windows.filter {
      !$0.isHidden && $0.windowLevel.rawValue > UIWindow.Level.alert.rawValue
        && $0.rootViewController is UIHostingController<AnyView>
    }
  }

  func deactivate() { post(UIScene.willDeactivateNotification) }

  func activate() { post(UIScene.didActivateNotification) }

  func enterBackground() { post(UIScene.didEnterBackgroundNotification) }

  func returnFromBackground() {
    post(UIScene.willEnterForegroundNotification)
    activate()
  }

  /// Takes the lock's window and the gate down. A gate left in a window, hidden or not, goes on hearing the scene, and
  /// with its lock on would cover and lock beside a later test's.
  func close() {
    settings.settings.appLock = false
    lock.disabled()
    activate()
    field.resignFirstResponder()
    window.isHidden = true
    window.rootViewController?.view.removeFromSuperview()
    window.rootViewController = nil
  }

  private func post(_ name: Notification.Name) {
    NotificationCenter.default.post(name: name, object: scene)
  }
}

private struct Gated: View {
  let lock: AppLock
  let store: ClientSettingsStore
  let localizer: Localizer
  let info: AppInfo

  var body: some View {
    // Inactive, so the gate does not ask by itself.
    Color.clear.appLockGate(lock, settings: store.settings)
      .environment(\.localizer, localizer)
      .environment(\.appInfo, info)
      .environment(\.scenePhase, .inactive)
  }
}

/// An authenticator whose prompt stays up until the test answers it.
private struct Prompted: OwnerAuthenticator {
  let answers: AsyncStream<AuthenticationOutcome>

  func canAuthenticate() -> Bool { true }

  func authenticate(reason: String) async -> AuthenticationOutcome {
    await answers.first { _ in true } ?? .failed
  }
}
