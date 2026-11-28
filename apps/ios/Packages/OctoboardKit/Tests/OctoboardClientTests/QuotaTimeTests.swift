import OctoboardClient
import OctoboardProtocol
import Testing

struct QuotaTimeTests {
  private let now = 1_800_000_000_000
  private let minute = 60_000

  @Test func markMovesIndependentlyOfQuotaFill() {
    var window = ControlOutput.QuotaWindow(
      kind: .session, usedPercent: 100, resetsAt: now + 150 * minute, windowMinutes: 300)
    #expect(QuotaPresentation.remainingPercent(window, now: now) == 0)
    #expect(QuotaPresentation.remainingTimeFraction(window, now: now) == 0.5)
    #expect(QuotaPresentation.remainingTimeFraction(window, now: now + 75 * minute) == 0.25)
    window.usedPercent = 0
    #expect(QuotaPresentation.remainingTimeFraction(window, now: now) == 0.5)
  }

  @Test func markStaysWithinTheTrack() {
    let window = ControlOutput.QuotaWindow(
      kind: .weekly, usedPercent: 40, resetsAt: now + 20_160 * minute, windowMinutes: 10_080)
    #expect(QuotaPresentation.remainingTimeFraction(window, now: now) == 1)
    #expect(QuotaPresentation.remainingTimeFraction(window, now: now + 10_080 * minute) == 1)
    #expect(QuotaPresentation.remainingTimeFraction(window, now: now + 20_160 * minute - 1) == 1.0 / 604_800_000)
  }

  @Test(arguments: [nil, 0, -1] as [Int?])
  func noMarkWithoutPositiveDuration(_ duration: Int?) {
    let window = ControlOutput.QuotaWindow(
      kind: .session, usedPercent: 50, resetsAt: now + minute, windowMinutes: duration)
    #expect(QuotaPresentation.remainingTimeFraction(window, now: now) == nil)
  }

  @Test(arguments: [nil, 0, -1] as [Int?])
  func noMarkWithoutFutureReset(_ offset: Int?) {
    let window = ControlOutput.QuotaWindow(
      kind: .weeklyModel, usedPercent: 100, resetsAt: offset.map { now + $0 }, windowMinutes: 10_080)
    #expect(QuotaPresentation.remainingTimeFraction(window, now: now) == nil)
    if offset != nil {
      #expect(QuotaPresentation.remainingPercent(window, now: now) == 100)
    }
  }
}
