import Testing

@testable import OctoboardClient

/// The message view's list scrolls to the bottom while pinned, and a scroll that changes the content's height again
/// (a lazy list laying out rows it had estimated) never keeps scrolling.
struct ConversationFollowTests {
  @Test func followsAGrowingRowWhilePinned() {
    var follow = ConversationFollow()
    let scroll1 = follow.resized(to: 800, bottomShown: false)
    #expect(scroll1)
    let scroll2 = follow.resized(to: 900, bottomShown: false)
    #expect(scroll2)
  }

  @Test func doesNotScrollWhileTheEndIsShown() {
    var follow = ConversationFollow()
    let scroll3 = follow.resized(to: 800, bottomShown: true)
    #expect(!scroll3)
  }

  /// Each scroll lays out other rows, whose real heights swap the content's height between two values: the list
  /// scrolls once for the larger and then stops.
  @Test func heightsSwappedByItsOwnScrollEndTheFollowing() {
    var follow = ConversationFollow()
    var scrolls = 0
    for step in 0..<1000 {
      let height = step.isMultiple(of: 2) ? 1200.0 : 1150.0
      if follow.resized(to: height, bottomShown: false) { scrolls += 1 }
    }
    #expect(scrolls == 1)
  }

  @Test func somethingNewFollowsAgainFromTheHeightReached() {
    var follow = ConversationFollow()
    let scroll4 = follow.resized(to: 1200, bottomShown: false)
    #expect(scroll4)
    let scroll5 = follow.resized(to: 1100, bottomShown: false)
    #expect(!scroll5)
    let scroll6 = follow.added()
    #expect(scroll6)
    let scroll7 = follow.resized(to: 1150, bottomShown: false)
    #expect(scroll7)
    let scroll8 = follow.resized(to: 1150, bottomShown: false)
    #expect(!scroll8)
  }

  @Test func scrollingAwayUnpinsAndTheBottomPinsAgain() {
    var follow = ConversationFollow()
    follow.scrolling = true
    follow.moved(nearBottom: false)
    #expect(!follow.pinned)
    follow.scrolling = false
    let scroll9 = follow.added()
    #expect(!scroll9)
    let scroll10 = follow.resized(to: 2000, bottomShown: false)
    #expect(!scroll10)
    follow.moved(nearBottom: true)
    #expect(follow.pinned)
    let scroll11 = follow.added()
    #expect(scroll11)
  }

  @Test func growingContentNeverUnpins() {
    var follow = ConversationFollow()
    follow.moved(nearBottom: false)
    #expect(follow.pinned)
  }

  @Test func doesNotScrollUnderThePersonsFinger() {
    var follow = ConversationFollow()
    follow.scrolling = true
    let scroll12 = follow.resized(to: 800, bottomShown: false)
    #expect(!scroll12)
  }

  /// A rotation or a window resized lays the list out afresh: it scrolls to the bottom if that went out of sight, and
  /// follows the content as it grows from there, even back to a height followed before.
  @Test func aResizedListFollowsAgainFromTheHeightReached() {
    var follow = ConversationFollow()
    let grown = follow.resized(to: 1200, bottomShown: false)
    #expect(grown)
    // Wider: the rows take less height, and the end is in view.
    let shrunk = follow.resized(to: 900, bottomShown: true)
    #expect(!shrunk)
    let widened = follow.relaidOut(bottomShown: true)
    #expect(!widened)
    // Narrower again: the rows grow back past the end in view.
    let narrowed = follow.relaidOut(bottomShown: false)
    #expect(narrowed)
    let grownBack = follow.resized(to: 1200, bottomShown: false)
    #expect(grownBack)
  }

  /// A change of the text size lays the list out afresh with the end as last reported.
  @Test func aTextSizeChangeFollowsTheContentAsItGrowsBack() {
    var follow = ConversationFollow()
    _ = follow.resized(to: 1200, bottomShown: false)
    _ = follow.resized(to: 900, bottomShown: true)
    let relaid = follow.relaidOut()
    #expect(!relaid)
    let grownBack = follow.resized(to: 1200, bottomShown: false)
    #expect(grownBack)
  }

  @Test func aResizedListThePersonScrolledAwayFromStaysPut() {
    var follow = ConversationFollow()
    follow.scrolling = true
    follow.moved(nearBottom: false)
    follow.scrolling = false
    let relaid = follow.relaidOut(bottomShown: false)
    #expect(!relaid)
  }

  /// A list laid out afresh at a smaller height follows growth from that height, below the larger one followed before.
  @Test func aResizedListFollowsGrowthFromItsNewHeight() {
    var follow = ConversationFollow()
    _ = follow.resized(to: 1200, bottomShown: false)
    let landscape = follow.relaidOut(height: 900, bottomShown: true)
    #expect(!landscape)
    let grown = follow.resized(to: 1000, bottomShown: false)
    #expect(grown)
  }
}
