import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// A written answer's line and the tools below it stay in view over the keyboard, until the user scrolls.
@MainActor
@Suite(.serialized, .timeLimit(.minutes(1))) struct AnswerRevealTests {
  // MARK: Where the form goes

  /// 100 to 400 of the content is visible, scrolled by 100 of at most 1000. The line is 20 high, the tools 50.
  private func offset(line: CGFloat, cardEnd: CGFloat) -> CGFloat {
    AnswerReveal.offset(
      from: 100, visible: 100...400, line: line...(line + 20), tools: (cardEnd - 50)...cardEnd,
      limits: 0...1000)
  }

  @Test func whatIsInViewStaysWhereItIs() {
    #expect(offset(line: 200, cardEnd: 300) == 100)
  }

  @Test func toolsBelowTheEdgeComeJustIntoView() {
    #expect(offset(line: 350, cardEnd: 430) == 138)
  }

  @Test func aLineAboveTheEdgeComesJustIntoView() {
    #expect(offset(line: 60, cardEnd: 160) == 52)
  }

  @Test func theMarginGivesWayWhereRoomIsShort() {
    // The line and the tools fill the room to the point.
    #expect(offset(line: 150, cardEnd: 450) == 150)
  }

  @Test func aLineInViewStaysWhereBothDoNotFit() {
    #expect(offset(line: 100, cardEnd: 700) == 100)
    #expect(offset(line: 380, cardEnd: 800) == 100)
  }

  @Test func aLineGoesToTheVeryTopWhereMostOfTheToolsShowBelowItThen() {
    #expect(offset(line: 108, cardEnd: 410) == 108)
    #expect(offset(line: 108, cardEnd: 433) == 108)
    #expect(offset(line: 108, cardEnd: 434) == 100)
    // Lines on their way there leave no other margin either.
    #expect(offset(line: 390, cardEnd: 700) == 390)
  }

  @Test func aLineOutOfViewComesToTheTopWhereBothDoNotFit() {
    #expect(offset(line: 390, cardEnd: 800) == 382)
    #expect(offset(line: 90, cardEnd: 700) == 82)
  }

  @Test func theMarginOfALineAloneGivesWayWhereRoomIsShort() {
    #expect(
      AnswerReveal.offset(from: 100, visible: 100...124, line: 200...220, tools: 250...300, limits: 0...1000) == 198)
  }

  @Test func theFormIsNeverScrolledPastItsEnds() {
    #expect(
      AnswerReveal.offset(from: 100, visible: 100...400, line: 350...370, tools: 380...430, limits: 0...120) == 120)
    #expect(AnswerReveal.offset(from: 10, visible: 10...310, line: 4...24, tools: 40...90, limits: 0...120) == 0)
  }

  // MARK: When the question's buttons make way

  @Test(arguments: [true, false], [true, false])
  func theButtonsMakeWayOnlyForAnAnswerOverTheKeyboardOfAPhoneOnItsSide(writing: Bool, keyboardShown: Bool) {
    // An iPad has the regular height on its side too.
    for height in [UserInterfaceSizeClass.compact, .regular, nil] {
      #expect(
        AnswerReveal.buttonsMakeWay(writing: writing, keyboardShown: keyboardShown, verticalSizeClass: height)
          == (writing && keyboardShown && height == .compact))
    }
  }

  // MARK: When it goes there

  @Observable
  fileprivate final class Room {
    /// The height of what covers the form's end, as the question's buttons and the keyboard do.
    var cover: CGFloat = 300
    var fieldHeight: CGFloat = 40
    /// Whether a second written answer stands above this one.
    var another = false
  }

  /// Stands in for the answer's editor.
  private struct Field: UIViewRepresentable {
    func makeUIView(context: Context) -> UITextView {
      let view = UITextView()
      view.isScrollEnabled = false
      // No keyboard of the simulator's own, whose height would come on top of the cover's.
      view.inputView = UIView()
      return view
    }

    func updateUIView(_ view: UITextView, context: Context) {}
  }

  private final class Tools: UIView {}

  private struct ToolRow: UIViewRepresentable {
    func makeUIView(context: Context) -> Tools { Tools() }
    func updateUIView(_ view: Tools, context: Context) {}
  }

  private struct Page: View {
    let room: Room
    let reveal: AnswerReveal

    var body: some View {
      Form {
        Section { ForEach(0..<20, id: \.self) { Text(verbatim: "Option \($0)") } }
        if room.another { Section { Color.gray.frame(height: 40).answerCard("other", reveal) } }
        Section {
          VStack(spacing: 0) {
            Field().frame(height: room.fieldHeight)
            ToolRow().frame(height: 44)
          }
          .answerCard("answer", reveal)
        }
        Section { ForEach(0..<20, id: \.self) { Text(verbatim: "After \($0)") } }
      }
      .answerRoom(reveal)
      .safeAreaInset(edge: .bottom, spacing: 0) { Color.gray.frame(height: room.cover) }
    }
  }

  /// A page whose answer has focus, its line in view and its tools under the cover, as the system leaves it.
  @MainActor
  private struct Shown {
    let room = Room()
    let reveal = AnswerReveal()
    let window: UIWindow
    let form: UIScrollView
    let field: UITextView
    let tools: Tools

    init(cover: CGFloat = 300) async throws {
      room.cover = cover
      let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
      window = UIWindow(windowScene: scene)
      window.rootViewController = UIHostingController(rootView: Page(room: room, reveal: reveal))
      window.makeKeyAndVisible()
      _ = await drawn(window)
      form = try #require(Self.find(UICollectionView.self, in: window))
      // The form lays the answer out once it comes near.
      while Self.find(UITextView.self, in: window) == nil, form.contentOffset.y < form.contentSize.height {
        form.contentOffset.y += 100
        _ = await drawn(window)
      }
      field = try #require(Self.find(UITextView.self, in: window))
      tools = try #require(Self.find(Tools.self, in: window))
      reveal.writing = "answer"
      try #require(field.becomeFirstResponder())
      await settle()
      await hideTools()
      try #require(!toolsInView)
      // Past an end of the form, any layout would bring it back.
      let insets = form.adjustedContentInset
      let end = form.contentSize.height + insets.bottom - form.bounds.height
      try #require((-insets.top...end).contains(form.contentOffset.y))
    }

    /// Scrolls the form, as the system does, until the tools are just under the cover.
    func hideTools() async {
      form.contentOffset.y += tools.convert(tools.bounds, to: window).minY - coverTop
      await settle()
    }

    private var coverTop: CGFloat { window.bounds.height - window.safeAreaInsets.bottom - room.cover }

    var toolsInView: Bool { tools.convert(tools.bounds, to: window).maxY <= coverTop + 0.5 }

    /// Long enough for a pass that is due to have begun, which waits one turn of the main queue, for the scroll it
    /// starts to end, and for the pass that makes up for one that did not get there.
    func settle() async {
      repeat {
        for _ in 0..<3 { _ = await drawn(window) }
      } while form.isScrollAnimating || reveal.arrival != nil
    }

    func close() { window.isHidden = true }

    private static func find<Found: UIView>(_ type: Found.Type, in view: UIView) -> Found? {
      (view as? Found) ?? view.subviews.lazy.compactMap { find(type, in: $0) }.first
    }
  }

  @Test func writingBringsTheToolsIntoView() async throws {
    let page = try await Shown()
    defer { page.close() }
    page.reveal.follow()
    try await eventually { page.toolsInView }
  }

  @Test func aTallerKeyboardKeepsTheToolsInView() async throws {
    let page = try await Shown()
    defer { page.close() }
    page.reveal.follow()
    try await eventually { page.toolsInView }
    page.room.cover += 80
    await page.settle()
    try await eventually { page.toolsInView }
  }

  @Test func aFormTheUserScrolledStaysUntilTheyWrite() async throws {
    let page = try await Shown()
    defer { page.close() }
    page.reveal.scrolled(.interacting)
    page.reveal.scrolled(.idle)
    let offset = page.form.contentOffset.y
    page.room.cover += 80
    await page.settle()
    #expect(abs(page.form.contentOffset.y - offset) < 1)
    #expect(!page.toolsInView)
    page.reveal.follow()
    try await eventually { page.toolsInView }
  }

  @Test func anotherScrollEndsBeforeTheToolsComeIntoView() async throws {
    let page = try await Shown()
    defer { page.close() }
    let offset = page.form.contentOffset.y
    // Asked for first, and held all the same: the pause counts from the moment it is made.
    page.reveal.follow()
    page.reveal.pause()
    await page.settle()
    #expect(abs(page.form.contentOffset.y - offset) < 1)
    page.reveal.resume()
    try await eventually { page.toolsInView }
  }

  @Test func theFieldToCorrectStaysInViewUntilTheUserWrites() async throws {
    let page = try await Shown()
    defer { page.close() }
    let offset = page.form.contentOffset.y
    page.reveal.pause()
    page.room.cover += 80
    page.reveal.stay()
    page.reveal.resume()
    await page.settle()
    #expect(abs(page.form.contentOffset.y - offset) < 1)
    page.reveal.follow()
    try await eventually { page.toolsInView }
  }

  @Test func anotherCardComingIntoViewDoesNotMoveTheForm() async throws {
    let page = try await Shown()
    defer { page.close() }
    page.room.another = true
    await page.settle()
    // It moves the content, but a scroll to the tools would be under way now.
    let offset = page.form.contentOffset.y
    await page.settle()
    #expect(abs(page.form.contentOffset.y - offset) < 1)
    #expect(!page.toolsInView)
  }

  @Test func theCardBeingWrittenBringsItsToolsAsItGrows() async throws {
    let page = try await Shown()
    defer { page.close() }
    page.room.fieldHeight += 22
    await page.settle()
    try await eventually { page.toolsInView }
  }

  /// The editor takes the focus after it was asked to, with the keyboard up all along or none that takes room.
  @Test func theFormWaitsForTheFocusToArrive() async throws {
    let page = try await Shown()
    defer { page.close() }
    page.field.resignFirstResponder()
    await page.settle()
    let offset = page.form.contentOffset.y
    page.reveal.follow()
    await page.settle()
    #expect(abs(page.form.contentOffset.y - offset) < 1)
    try #require(page.field.becomeFirstResponder())
    try await eventually { page.toolsInView }
  }

  @Test func theFormDoesNotGoBackToTheAnswerTheFocusLeaves() async throws {
    let page = try await Shown()
    defer { page.close() }
    let offset = page.form.contentOffset.y
    page.reveal.writing = "other"
    page.reveal.follow()
    await page.settle()
    #expect(abs(page.form.contentOffset.y - offset) < 1)
  }

  @Test func aFormStillMovingFollowsOnceItRests() async throws {
    let page = try await Shown()
    defer { page.close() }
    let offset = page.form.contentOffset.y
    page.reveal.scrolled(.decelerating)
    page.reveal.follow()
    await page.settle()
    #expect(abs(page.form.contentOffset.y - offset) < 1)
    page.reveal.scrolled(.idle)
    try await eventually { page.toolsInView }
  }

  /// As the system's scroll to the caret does while the keyboard comes up.
  @Test func aScrollThatTakesThePlaceOfItsOwnIsMadeUpFor() async throws {
    let page = try await Shown()
    defer { page.close() }
    let offset = page.form.contentOffset.y
    page.reveal.follow()
    try await eventually { page.form.isScrollAnimating }
    page.form.setContentOffset(CGPoint(x: 0, y: offset - 10), animated: true)
    try await eventually { page.toolsInView }
  }

  @Test func aFormTheUserTakesFromItsScrollStaysWithThem() async throws {
    let page = try await Shown()
    defer { page.close() }
    let offset = page.form.contentOffset.y
    page.reveal.follow()
    try await eventually { page.form.isScrollAnimating }
    page.reveal.scrolled(.interacting)
    page.form.setContentOffset(CGPoint(x: 0, y: offset - 10), animated: false)
    page.reveal.scrolled(.idle)
    await page.settle()
    #expect(abs(page.form.contentOffset.y - (offset - 10)) < 1)
  }

  /// With a keyboard that takes no room, only the question's buttons cover the form's end.
  @Test func theToolsClearTheButtonsWithoutADockedKeyboard() async throws {
    let page = try await Shown(cover: 60)
    defer { page.close() }
    page.reveal.follow()
    try await eventually { page.toolsInView }
  }

  /// Lets the app run until `condition` holds; one that never does is ended by the suite's time limit.
  private func eventually(_ condition: () -> Bool) async throws {
    while !condition() {
      try Task.checkCancellation()
      await Task.yield()
    }
  }
}
