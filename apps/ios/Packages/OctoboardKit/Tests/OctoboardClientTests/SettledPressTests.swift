import Testing

@testable import OctoboardClient

/// A run of taps on one entry's button never goes on to the entry that moves up into its place.
@MainActor
@Suite struct SettledPressTests {
  private final class Clock {
    var now = ContinuousClock.now
  }

  @Test func aTapRightAfterAnEntryLeftIsRefusedUntilTheTapsStop() {
    let clock = Clock()
    let press = SettledPress(now: { clock.now })
    press.changed(from: ["a", "b"], to: ["b"])
    #expect(!press.takesTap())
    // Each tap refused starts the time again.
    clock.now += .milliseconds(500)
    #expect(!press.takesTap())
    clock.now += .milliseconds(500)
    #expect(!press.takesTap())
    clock.now += SettledPress.interval
    #expect(press.takesTap())
  }

  @Test func aTapTakenHoldsBackTheNextBeforeAnyEntryLeft() {
    let clock = Clock()
    let press = SettledPress(now: { clock.now })
    #expect(press.takesTap())
    #expect(!press.takesTap())
    clock.now += SettledPress.interval
    #expect(press.takesTap())
  }

  @Test func anEntryThatArrivesOrMovesHoldsNoTapBack() {
    let press = SettledPress()
    press.changed(from: ["a", "b"], to: ["b", "a", "c"])
    #expect(press.takesTap())
  }
}
