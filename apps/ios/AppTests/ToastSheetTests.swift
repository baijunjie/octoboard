import SwiftUI
import Testing

@testable import OctoboardFeatures

/// A `toastSheet` is declared again only while it is up, and still follows what decides whether it is.
@MainActor
@Suite(.serialized, .timeLimit(.minutes(1))) struct ToastSheetTests {
  enum Kind: CaseIterable { case item, flag, state }

  @Test(arguments: Kind.allCases) func aSheetOpensAgainAfterItWasClosed(kind: Kind) async {
    let screen = Screen()
    let host = HostedView(Presenting(screen: screen, kind: kind), side: 300)
    for turn in 1...3 {
      screen.name = Name(id: "sheet \(turn)")
      await eventually { host.sheet != nil }
      screen.name = nil
      await eventually { host.sheet == nil && screen.dismissed == turn }
      #expect(screen.dismissed == turn)
    }
  }

  @Test(arguments: [Kind.item, .flag]) func aSheetThatClosesItselfClearsWhatItWasShownFor(kind: Kind) async {
    let screen = Screen()
    let host = HostedView(Presenting(screen: screen, kind: kind), side: 300)
    screen.name = Name(id: "sheet")
    await eventually { host.sheet != nil && screen.close != nil }
    screen.close?()
    await eventually { host.sheet == nil && screen.dismissed == 1 }
    #expect(screen.name == nil)
    #expect(screen.dismissed == 1)
  }

  @Test func anotherItemReplacesTheOneThatIsUp() async {
    let screen = Screen()
    let host = HostedView(Presenting(screen: screen, kind: .item), side: 300)
    screen.name = Name(id: "first")
    await eventually { screen.item == "first" }
    screen.name = Name(id: "second")
    await eventually { screen.item == "second" && host.sheet != nil }
    #expect(screen.item == "second")
    #expect(screen.name?.id == "second")
  }

  @Test func anOpenSheetFollowsTheViewItIsDeclaredOn() async {
    let screen = Screen()
    let host = HostedView(Presenting(screen: screen, kind: .item), side: 300)
    screen.name = Name(id: "sheet")
    await eventually { screen.shown == 0 }
    screen.count = 7
    await eventually { screen.shown == 7 }
    screen.name = nil
    await eventually { host.sheet == nil }
  }

  struct Name: Identifiable { let id: String }

  @Observable @MainActor final class Screen {
    var name: Name?
    var count = 0
    @ObservationIgnored var shown: Int?
    @ObservationIgnored var item: String?
    @ObservationIgnored var close: (() -> Void)?
    @ObservationIgnored var dismissed = 0
  }

  private struct Closing: View {
    let screen: Screen
    let count: Int
    @Environment(\.dismiss) private var dismiss

    var body: some View {
      let _ = screen.close = { dismiss() }
      Text(verbatim: "\(count)")
    }
  }

  private struct Presenting: View {
    let screen: Screen
    let kind: Kind
    @State private var up = false

    var body: some View {
      let count = screen.count
      switch kind {
      case .item:
        Color.clear.toastSheet(item: Binding(get: { screen.name }, set: { screen.name = $0 }), onDismiss: dismissed) {
          name in
          let _ = screen.item = name.id
          content(count)
        }
      case .flag:
        Color.clear.toastSheet(
          isPresented: Binding(get: { screen.name != nil }, set: { if !$0 { screen.name = nil } }), onDismiss: dismissed
        ) { content(count) }
      case .state:
        // Never read here: only the sheet follows it.
        Color.clear.toastSheet(isPresented: $up, onDismiss: dismissed) { content(count) }
          .onChange(of: screen.name?.id) { _, id in up = id != nil }
      }
    }

    private func dismissed() { screen.dismissed += 1 }

    private func content(_ count: Int) -> some View {
      let _ = screen.shown = count
      return Closing(screen: screen, count: count)
    }
  }
}

extension HostedView {
  fileprivate var sheet: UIViewController? { window.rootViewController?.presentedViewController }
}
