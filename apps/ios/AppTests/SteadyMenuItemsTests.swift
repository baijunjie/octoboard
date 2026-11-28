import SwiftUI
import Testing

@testable import OctoboardFeatures

/// The items of an open menu are built again only for what they show, and act on the newest values either way.
@MainActor
@Suite struct SteadyMenuItemsTests {
  @Test func itemsAreKeptUntilWhatTheyShowChanges() async {
    let menu = Menu()
    let host = HostedView(Row(menu: menu), side: 200)
    _ = await drawn(host.window)
    #expect(menu.built == ["a"])

    for reply in 1...3 {
      menu.reply = reply
      _ = await drawn(host.window)
    }
    #expect(menu.evaluated >= 4)
    #expect(menu.built == ["a"])

    menu.shown = "b"
    _ = await drawn(host.window)
    #expect(menu.built == ["a", "b"])
  }

  @Test func anItemKeptFromBeforeActsOnTheNewestValues() async throws {
    let menu = Menu()
    let host = HostedView(Row(menu: menu), side: 200)
    _ = await drawn(host.window)
    let tap = try #require(menu.tap)

    menu.reply = 7
    _ = await drawn(host.window)
    #expect(menu.built == ["a"])
    tap()
    #expect(menu.received == 7)
  }

  @Observable @MainActor final class Menu {
    var shown = "a"
    var reply = 0
    @ObservationIgnored var evaluated = 0
    @ObservationIgnored var built: [String] = []
    @ObservationIgnored var received: Int?
    @ObservationIgnored var tap: (() -> Void)?
  }

  private struct Row: View {
    let menu: Menu

    var body: some View {
      let shown = menu.shown
      let reply = menu.reply
      let _ = menu.evaluated += 1
      SteadyMenuItems(shown: shown, actions: { menu.received = reply }) { latest in
        let _ = menu.built.append(shown)
        let _ = menu.tap = { latest.value() }
        Text(verbatim: shown)
      }
    }
  }
}

/// The options a `LabeledPicker` compares, which decide when its open menu is built again.
@MainActor
@Suite struct PickerShownOptionsTests {
  @Test func equalOptionsCompareEqualHoweverOftenTheyAreEvaluated() async throws {
    let options = Options()
    let host = HostedView(Probe(options: options), side: 200)
    let first = try await shown(options, in: host)
    options.unrelated += 1
    #expect(try await shown(options, in: host) == first)
    #expect(options.evaluated >= 2)
  }

  @Test(arguments: Change.allCases) func whatTheMenuShowsTellsThemApart(change: Change) async throws {
    let options = Options()
    let host = HostedView(Probe(options: options), side: 200)
    let first = try await shown(options, in: host)
    switch change {
    case .selection: options.selection = "b"
    case .added: options.names.append("c")
    case .removed: options.names.removeLast()
    case .order: options.names.reverse()
    case .disabled: options.disabled = "b"
    case .subtitle: options.detail = "Other"
    case .noSubtitle: options.detail = nil
    }
    #expect(try await shown(options, in: host) != first)
  }

  enum Change: CaseIterable { case selection, added, removed, order, disabled, subtitle, noSubtitle }

  private func shown(_ options: Options, in host: HostedView) async throws -> Options.Shown {
    _ = await drawn(host.window)
    return try #require(options.shown)
  }

  @Observable @MainActor final class Options {
    typealias Shown = LabeledPicker<String, Text, EmptyView>.ShownOptions
    var selection = "a"
    var names = ["a", "b"]
    var disabled: String?
    var detail: String? = "Detail"
    var unrelated = 0
    @ObservationIgnored var shown: Shown?
    @ObservationIgnored var evaluated = 0
  }

  private struct Probe: View {
    let options: Options

    var body: some View {
      let _ = options.unrelated
      let _ = options.evaluated += 1
      Group(subviews: content) { rows in
        let _ = options.shown = Options.Shown(selection: options.selection, rows: rows)
        ForEach(rows) { $0 }
      }
    }

    private var content: some View {
      ForEach(options.names, id: \.self) { name in
        pickerOption(name: name, detail: options.detail).tag(name).pickerOptionDisabled(options.disabled == name)
      }
    }
  }
}
