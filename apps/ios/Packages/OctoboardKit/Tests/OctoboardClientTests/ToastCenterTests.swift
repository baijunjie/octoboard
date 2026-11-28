import Foundation
import Testing

@testable import OctoboardClient

@MainActor
@Suite(.timeLimit(.minutes(1))) struct ToastCenterTests {
  @Test func theNewestToastIsAtTheFront() {
    let center = ToastCenter(lifetime: .seconds(60))
    center.show(kind: "pushed", "Pushed")
    center.show(kind: "pulled", "Pulled")
    #expect(center.toasts.map(\.message) == ["Pulled", "Pushed"])
  }

  @Test func anIdenticalToastReplacesTheOneShownInsteadOfStacking() {
    let center = ToastCenter(lifetime: .seconds(60))
    center.show(kind: "pushed", "Pushed")
    let first = center.toasts[0].id
    center.show(kind: "pulled", "Pulled")
    center.show(kind: "pushed", "Pushed")
    #expect(center.toasts.map(\.message) == ["Pushed", "Pulled"])
    #expect(center.toasts[0].id != first)
    // The same message about another session is another toast.
    center.show(Toast(kind: "pushed", message: "Pushed", session: "s1"))
    #expect(center.toasts.count == 3)
  }

  @Test func aToastDismissesItselfUnlessPaused() async {
    let time = ManualTime()
    let center = ToastCenter(lifetime: .seconds(5), sleep: { await time.sleep($0) })
    center.paused = true
    center.show(kind: "k", "Held")
    // A paused center starts no countdown.
    #expect(time.sleeping == 0)
    center.paused = false
    await eventually { time.sleeping == 1 }
    await time.fireNext()
    await eventually { center.toasts.isEmpty }
  }

  @Test func aCountdownThatEndsWhilePausedLeavesTheToastAndReleasingStartsItOver() async {
    let time = ManualTime()
    let center = ToastCenter(lifetime: .seconds(5), sleep: { await time.sleep($0) })
    center.show(kind: "k", "Held")
    await eventually { time.sleeping == 1 }
    center.paused = true
    await time.fireNext()
    // The countdown ended while a finger was on the toast: it stays, and nothing counts down until it is released.
    await afterQueuedWork()
    #expect(center.toasts.count == 1)
    #expect(time.sleeping == 0)
    center.paused = false
    await eventually { time.sleeping == 1 }
    #expect(center.toasts.count == 1)
    await time.fireNext()
    await eventually { center.toasts.isEmpty }
  }

  @Test func aToastShownAgainStartsItsCountdownOver() async {
    let time = ManualTime()
    let center = ToastCenter(lifetime: .seconds(5), sleep: { await time.sleep($0) })
    center.show(kind: "k", "Same")
    await eventually { time.sleeping == 1 }
    center.show(kind: "k", "Same")
    // The first countdown was cancelled with the toast it belonged to; only the new one is left.
    await eventually { time.sleeping == 1 }
    await time.fireNext()
    await eventually { center.toasts.isEmpty }
  }

  @Test func theCloseButtonDismissesAtOnce() {
    let center = ToastCenter(lifetime: .seconds(60))
    center.show(kind: "k", "One")
    center.dismiss(center.toasts[0].id)
    #expect(center.toasts.isEmpty)
  }
}
