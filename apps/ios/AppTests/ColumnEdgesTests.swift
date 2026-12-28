import OctoboardClient
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// When the line on the sidebar's edge shows during a touch.
@Suite struct ColumnEdgesTests {
  @Test func aPressBetweenTheColumnsShowsTheLineAtOnceAndKeepsIt() {
    var hold = EdgeHold(onContent: false)
    #expect(hold.showsLine)
    // The finger drifts along the edge before it drags.
    hold.moved(dy: 80, .possible)
    #expect(hold.showsLine)
    hold.moved(dy: 80, .over)
    #expect(hold.showsLine)
    hold.moved(dy: 80, .active)
    #expect(hold.showsLine)
  }

  @Test func aTapOnContentNeverShowsTheLine() {
    var hold = EdgeHold(onContent: true)
    #expect(!hold.showsLine)
    hold.moved(dy: 2, .possible)
    #expect(!hold.showsLine)
  }

  @Test func aTouchRestingOnContentShowsTheLine() {
    var hold = EdgeHold(onContent: true)
    hold.rested(.possible)
    #expect(hold.showsLine)
    hold.moved(dy: 4, .possible)
    #expect(hold.showsLine)
  }

  @Test func scrollingContentHidesTheLineOrKeepsItAway() {
    var quick = EdgeHold(onContent: true)
    quick.moved(dy: -30, .possible)
    quick.rested(.possible)
    #expect(!quick.showsLine)

    var slow = EdgeHold(onContent: true)
    slow.rested(.possible)
    slow.moved(dy: 11, .possible)
    #expect(!slow.showsLine)
  }

  @Test func aResizeShowsTheLineWhateverCameBefore() {
    var hold = EdgeHold(onContent: true)
    hold.moved(dy: 30, .possible)
    #expect(!hold.showsLine)
    hold.moved(dy: 30, .active)
    #expect(hold.showsLine)
  }

  @Test func contentThatTakesTheTouchKeepsTheLineAway() {
    var hold = EdgeHold(onContent: true)
    hold.rested(.over)
    #expect(!hold.showsLine)

    var shown = EdgeHold(onContent: true)
    shown.rested(.possible)
    shown.moved(dy: 0, .over)
    #expect(!shown.showsLine)
  }
}

/// Where the panel's edge can go, and where VoiceOver goes when the panel's button hides it.
@MainActor
@Suite struct PanelColumnTests {
  @Test func thePanelLeavesTheSessionItsLeastWidth() {
    #expect(PanelColumns.panelWidth(300, available: 900) == 300)
    #expect(PanelColumns.panelWidth(800, available: 700) == 700 - PanelColumns.minimumSession)
    #expect(PanelColumns.panelWidth(100, available: 900) == PanelColumns.minimumPanel)
    #expect(PanelColumns.panelWidth(300, available: 400) == PanelColumns.minimumPanel)
  }

  @Test func aWideLandscapePanelRemainsBesideTheSession() {
    let landscape = CGSize(width: 960, height: 800)
    #expect(PanelColumns.layout(window: landscape, sidebarHidden: false) == .wide)
    #expect(PanelColumns.layout(window: landscape, sidebarHidden: true) == .wide)
  }

  @Test(arguments: [CGSize(width: 1024, height: 1366), CGSize(width: 900, height: 750)])
  func aNarrowOrPortraitPanelFollowsSidebarVisibility(window: CGSize) {
    #expect(PanelColumns.layout(window: window, sidebarHidden: false) == .covering)
    #expect(PanelColumns.layout(window: window, sidebarHidden: true) == .paired)
  }

  @Test func focusGoesToThePanelsButtonOnceItIsShown() async throws {
    let state = Bar()
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.rootViewController = UIHostingController(rootView: BarView(bar: state))
    window.isHidden = false
    defer { window.isHidden = true }
    _ = await drawn(try #require(window.rootViewController?.view))

    state.hidden = .files
    _ = await drawn(try #require(window.rootViewController?.view))
    #expect(state.asked.isEmpty, "The buttons are still folded")
    state.togglesShown = true
    for _ in 0..<200 where state.asked.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    #expect(state.asked == [.files])
    #expect(state.hidden == nil)

    // Folding and unfolding again asks for nothing more.
    for shown in [false, true] {
      state.togglesShown = shown
      _ = await drawn(try #require(window.rootViewController?.view))
    }
    #expect(state.asked == [.files])
  }

  @MainActor @Observable fileprivate final class Bar {
    var hidden: PanelKind?
    var togglesShown = false
    var asked: [PanelKind] = []
  }

  private struct BarView: View {
    @Bindable var bar: Bar
    @AccessibilityFocusState private var focus: PanelKind?

    var body: some View {
      Color.clear
        .modifier(PanelFocusHandoff(hidden: $bar.hidden, togglesShown: bar.togglesShown, focus: $focus))
        .environment(\.requestPanelFocus) { _, kind in bar.asked.append(kind) }
    }
  }
}
