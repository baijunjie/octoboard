import Foundation
import OctoboardProtocol
import Testing
import UIKit

@testable import Octoboard
@testable import OctoboardClient
@testable import OctoboardFeatures

private let now = 1_800_000_000_000
private let minute = 60_000

private func providers() throws -> [ControlOutput.ProviderInfo] {
  try JSONDecoder().decode(
    [ControlOutput.ProviderInfo].self,
    from: JSONSerialization.data(withJSONObject: [ProtocolFixtures.provider(id: "claude", label: "Claude Code")]))
}

private func quotaWindow(
  _ kind: ControlOutput.QuotaWindowKind, used: Double, resetsAt: Int? = nil, minutes: Int? = nil
) -> ControlOutput.QuotaWindow {
  ControlOutput.QuotaWindow(kind: kind, usedPercent: used, resetsAt: resetsAt, windowMinutes: minutes)
}

/// The usage of an account whose reading holds `windows`; nil `windows` is an account not read yet.
private func usage(
  _ windows: [ControlOutput.QuotaWindow]?, agent: String = "claude", unavailable: String? = nil,
  exhaustedBy: ControlOutput.QuotaWindow? = nil
) throws -> AccountUsage {
  let failure = unavailable.map { ControlOutput.QuotaUnavailable(code: $0, params: [:], message: "x") }
  let quota = windows.map {
    ControlOutput.AccountQuota(agent: agent, fetchedAt: now, windows: $0, unavailable: failure)
  }
  return try #require(
    AccountUsage(agent: agent, quota: quota, exhaustedBy: exhaustedBy, providers: try providers(), now: now))
}

/// What the usage bar before an account's name says to VoiceOver.
@Suite struct AccountUsageWordingTests {
  private struct Table: Decodable {
    struct Case: Decodable {
      /// The reading as the daemon sends it, less the agent, which every case shares.
      struct Reading: Decodable {
        var fetchedAt: Int
        var windows: [ControlOutput.QuotaWindow]
        var unavailable: ControlOutput.QuotaUnavailable?

        enum CodingKeys: String, CodingKey {
          case fetchedAt = "fetched_at"
          case windows, unavailable
        }
      }

      struct Said: Decodable {
        var hasSummary: Bool
      }

      var name: String
      var naming: ControlOutput.QuotaWindowNaming
      var quota: Reading?
      /// Nil for an account with no bar at all.
      var expected: Said?
    }

    var now: Int
    var cases: [Case]
  }

  /// The case table (`apps/ios/scripts/account-usage-cases.json`) the desktop window's own rules generate.
  @Test func everyCaseHasASummaryWhenTheDesktopDoes() throws {
    let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("scripts/account-usage-cases.json")
    let table = try JSONDecoder().decode(Table.self, from: Data(contentsOf: file))
    #expect(!table.cases.isEmpty)
    for entry in table.cases {
      var provider = try #require(try providers().first)
      provider.quotaWindows = entry.naming
      let quota = entry.quota.map {
        ControlOutput.AccountQuota(
          agent: "claude", fetchedAt: $0.fetchedAt, windows: $0.windows, unavailable: $0.unavailable)
      }
      let said = AccountUsage(
        agent: "claude", quota: quota, exhaustedBy: QuotaRules.exhaustedWindow(quota, now: table.now),
        providers: [provider], now: table.now
      ).flatMap {
        Localizer(language: "en").usageSummary($0, agent: "claude", providers: [provider], now: table.now)
      }
      #expect((said?.isEmpty == false) == (entry.expected?.hasSummary ?? false), "\(entry.name)")
    }
  }
}

private let l = Localizer(language: "en")
private let remainingWords = l.shared(
  "quota.usageSummary", l.quotaHeadline(l.windowLabel(.key("quota.window.session")), percent: 82),
  l.quotaHeadline(l.windowLabel(.key("quota.window.weekly")), percent: 40))
private let resets = l.shared("quota.resetsIn", l.shared("quota.duration.hours", "2", "30"))
private let limitWords = l.shared("quota.usedUpDetailResets", l.shared("quota.windowPhrase.session"), resets)

/// What an account's option in a picker shows under its name, and what VoiceOver says after the name.
@Suite struct AccountOptionNoteTests {
  enum Reading {
    case usable, usedUp, unread, noPlanQuota
  }

  private func reading(_ reading: Reading) throws -> AccountUsage? {
    switch reading {
    case .usable:
      return try usage([quotaWindow(.session, used: 18), quotaWindow(.weekly, used: 60)])
    case .usedUp:
      let full = quotaWindow(.session, used: 100, resetsAt: now + 150 * minute)
      return try usage([full], exhaustedBy: full)
    case .unread:
      return try usage(nil)
    case .noPlanQuota:
      return nil
    }
  }

  @Test(
    arguments: [
      (AccountOptionNote(), .usable, remainingWords),
      (AccountOptionNote(text: "A note"), .usable, remainingWords),
      // The whole limit sentence in place of the short note.
      (AccountOptionNote(text: "Used up"), .usedUp, limitWords),
      // An account that cannot be used as it is never says its usage.
      (AccountOptionNote(text: "Turned off", replacesUsage: true), .usable, "Turned off"),
      (AccountOptionNote(text: "Not logged in", replacesUsage: true), .usedUp, "Not logged in"),
      // The session's own account, turned off, has no note and still says what remains.
      (AccountOptionNote(status: "Current account"), .usable, "Current account · " + remainingWords),
      (AccountOptionNote(status: "Current account"), .unread, "Current account"),
      (AccountOptionNote(), .unread, nil),
      (AccountOptionNote(text: "A note"), .noPlanQuota, "A note"),
      (AccountOptionNote(), .noPlanQuota, nil),
    ] as [(AccountOptionNote, Reading, String?)])
  func voiceOverSaysTheStatusThenWhatRemainsOrTheNote(
    note: AccountOptionNote, read: Reading, spoken: String?
  ) throws {
    let said = Localizer(language: "en").accountSpoken(
      note, usage: try reading(read), agent: "claude", providers: try providers(), now: now)
    #expect(said == spoken)
  }

  @Test(
    arguments: [
      (AccountOptionNote(), nil),
      (AccountOptionNote(status: "Current account"), "Current account"),
      (AccountOptionNote(text: "Turned off", replacesUsage: true), "Turned off"),
      (AccountOptionNote(status: "Current account", text: "Used up"), "Current account · Used up"),
    ] as [(AccountOptionNote, String?)])
  func theNoteUnderTheNameIsTheStatusThenTheText(note: AccountOptionNote, shown: String?) {
    #expect(note.shown == shown)
  }
}

private func switchEntry(
  current: Bool = false, disabled: Bool = false, signedOut: Bool = false, usedUp: Bool = false
) -> AccountSwitching.Entry {
  AccountSwitching.Entry(
    account: "work", name: "Work", current: current,
    exhaustedBy: usedUp ? quotaWindow(.session, used: 100, resetsAt: now + 150 * minute) : nil, quota: nil,
    changingSharing: false, signedOut: signedOut, disabled: disabled)
}

private let turnedOffNote = AccountOptionNote(text: l.shared("accountChoice.disabled.reason"), replacesUsage: true)
private let currentNote = AccountOptionNote(status: l.shared("dialog.sessionRequest.switch.current"))

/// What a switch request's form says of each account beside its usage.
@Suite struct SwitchRequestNoteTests {
  @Test(
    arguments: [
      (switchEntry(), nil, AccountOptionNote()),
      (switchEntry(disabled: true), nil, turnedOffNote),
      (switchEntry(disabled: true, signedOut: true), .signedOut, turnedOffNote),
      (
        switchEntry(signedOut: true), .signedOut,
        AccountOptionNote(text: l.shared("accountChoice.signedOut.reason"), replacesUsage: true)
      ),
      (
        switchEntry(), .switching,
        AccountOptionNote(text: l.shared("accountChoice.switching.detail"), replacesUsage: true)
      ),
      (
        switchEntry(), .sharingChange,
        AccountOptionNote(text: l.shared("accountChoice.sharingChange.detail"), replacesUsage: true)
      ),
      (
        switchEntry(usedUp: true), .ownSharingChange,
        AccountOptionNote(
          text: l.shared("accountChoice.ownSharingChange.detail"), replacesUsage: true)
      ),
      // A used-up account can still be chosen: the short note leaves what VoiceOver says of its usage.
      (
        switchEntry(usedUp: true), nil,
        AccountOptionNote(text: [l.shared("quota.usedUp"), resets].joined(separator: " · "))
      ),
      // The session's own account is never offered, so nothing is said of it being turned off or used up.
      (switchEntry(current: true), nil, currentNote),
      (switchEntry(current: true, disabled: true), nil, currentNote),
      (switchEntry(current: true, usedUp: true), nil, currentNote),
    ] as [(AccountSwitching.Entry, AccountSwitching.Block?, AccountOptionNote)])
  func eachAccountOfASwitchRequestHasItsNote(
    entry: AccountSwitching.Entry, block: AccountSwitching.Block?, note: AccountOptionNote
  ) {
    #expect(Localizer(language: "en").requestNote(entry, block: block, now: now) == note)
  }
}

/// The image drawn before an account's name, read by its pixels.
@MainActor
@Suite struct AccountMenuMarkImageTests {
  private func traits(dark: Bool = false, scale: CGFloat = 2) -> UITraitCollection {
    UITraitCollection {
      $0.userInterfaceStyle = dark ? .dark : .light
      $0.displayScale = scale
    }
  }

  private func image(
    _ kind: AccountMenuMark.Kind, dark: Bool = false, scale: CGFloat = 2, rightToLeft: Bool = false,
    faded: Bool = false
  ) -> UIImage {
    AccountMenuMarkImage.image(
      kind, traits: traits(dark: dark, scale: scale), rightToLeft: rightToLeft, faded: faded)
  }

  /// A mark in each of its states: Automatic's, and an account's with no reading, one bar, two, and used up.
  private func everyState() throws -> [AccountMenuMark.Kind] {
    let session = quotaWindow(.session, used: 40)
    let full = quotaWindow(.weekly, used: 100)
    let accounts = [
      try usage(nil), try usage([session]), try usage([session, quotaWindow(.weekly, used: 10)]),
      try usage([session, full], exhaustedBy: full),
    ]
    return [AccountMenuMark.Kind.automatic] + accounts.map { AccountMenuMark.Kind.usage($0, agent: "claude") }
  }

  @Test(arguments: [1, 2, 3] as [CGFloat])
  func everyMarkIsOneSizeAndKeepsItsOwnColours(scale: CGFloat) throws {
    #expect(AccountMenuMark.size == CGSize(width: 26, height: 16))
    for kind in try everyState() {
      for dark in [false, true] {
        let drawn = image(kind, dark: dark, scale: scale)
        #expect(drawn.size == AccountMenuMark.size, "\(kind)")
        #expect(drawn.cgImage?.width == Int(AccountMenuMark.size.width * scale), "\(kind)")
        #expect(drawn.renderingMode == .alwaysOriginal, "\(kind)")
      }
    }
  }

  @Test func everyMarkIsDrawnAnewForTheDarkAppearance() throws {
    for kind in try everyState() {
      let light = try Pixels(image(kind))
      let dark = try Pixels(image(kind, dark: true))
      #expect(light.bytes != dark.bytes, "\(kind)")
    }
  }

  /// A disabled option fades its name, and its mark, which keeps its own colours, with it.
  @Test func aDisabledOptionsMarkIsTheSameMarkAtHalfStrength() throws {
    for kind in try everyState() {
      let drawn = image(kind)
      let faded = image(kind, faded: true)
      #expect(faded.size == drawn.size, "\(kind)")
      #expect(faded.renderingMode == .alwaysOriginal, "\(kind)")
      let full = try Pixels(drawn)
      let half = try Pixels(faded)
      try #require(half.bytes.count == full.bytes.count)
      try #require(full.bytes.contains { $0 > 8 })
      // The bytes are premultiplied, so the same colour at half strength is every one of them halved, fill and track
      // alike.
      #expect(zip(half.bytes, full.bytes).allSatisfy { abs(Int($0) - Int($1) / 2) <= 2 }, "\(kind)")
    }
  }

  /// 4 pt over 3 pt, 2 pt apart, or 4 pt alone, on whole pixels in the middle of the mark.
  @Test(arguments: [1, 2, 3] as [CGFloat])
  func theBarsAreCentredToAPixel(scale: CGFloat) throws {
    let session = quotaWindow(.session, used: 40)
    let point = Int(scale)
    for (windows, heights) in [([session, quotaWindow(.weekly, used: 10)], [4, 3]), ([session], [4])] {
      let pixels = try Pixels(image(.usage(try usage(windows), agent: "claude"), scale: scale))
      let bars = pixels.bars()
      try #require(bars.map(\.count) == heights.map { $0 * point })
      if bars.count == 2 { #expect(bars[1].lowerBound - bars[0].upperBound == 2 * point) }
      let first = try #require(bars.first)
      let last = try #require(bars.last)
      let above = first.lowerBound
      let below = pixels.height - last.upperBound
      #expect(abs(above - below) <= 1, "\(heights)")
    }
  }

  @Test(arguments: [false, true])
  func eachBarIsFilledFromTheLeadingEnd(rightToLeft: Bool) throws {
    // A quarter of the main bar is left, and three quarters of the thin one.
    let drawn = try usage([quotaWindow(.session, used: 75), quotaWindow(.weekly, used: 25)])
    let pixels = try Pixels(image(.usage(drawn, agent: "claude"), rightToLeft: rightToLeft))
    let bars = pixels.bars()
    try #require(bars.count == 2)
    for (bar, share) in zip(bars, [0.25, 0.75]) {
      // The fill is opaque, the track under it is not.
      let filled = (0..<pixels.width).filter { pixels[$0, bar.middle][3] > 230 }
      #expect(abs(filled.count - Int(share * Double(pixels.width))) <= 2)
      let first = try #require(filled.first)
      let last = try #require(filled.last)
      #expect(rightToLeft ? last >= pixels.width - 2 : first <= 1)
    }
  }

  @Test func anAccountWithNothingToDrawHasOnlyATrack() throws {
    let pixels = try Pixels(image(.usage(try usage(nil), agent: "claude")))
    #expect(pixels.bars().map(\.count) == [8])
    #expect(stride(from: 3, to: pixels.bytes.count, by: 4).allSatisfy { pixels.bytes[$0] < 200 })
  }

  @Test(arguments: GeneratedBrand.agentMarkIDs + ["test_agent"], [false, true])
  func theFillIsTheAgentsColourAndGreyOnceUsedUp(agent: String, dark: Bool) throws {
    var own = UIColor.label
    if GeneratedBrand.agentColourIDs.contains(agent) {
      own = try #require(UIColor(named: "AgentColour/\(agent)"))
    }
    let session = quotaWindow(.session, used: 0)
    let full = quotaWindow(.weekly, used: 100)
    for (drawn, colour) in [
      (try usage([session], agent: agent), own),
      (try usage([session, full], agent: agent, exhaustedBy: full), UIColor.systemGray),
    ] {
      let pixels = try Pixels(image(.usage(drawn, agent: agent), dark: dark))
      let main = try #require(pixels.bars().first)
      let found = pixels[pixels.width / 2, main.middle]
      let expected = bytes(colour.resolvedColor(with: traits(dark: dark)))
      #expect(zip(found, expected).allSatisfy { abs(Int($0) - $1) <= 4 }, "\(found) against \(expected)")
    }
  }

  @Test func automaticsMarkIsDrawnOverTheMiddleOfTheBars() throws {
    let pixels = try Pixels(image(.automatic))
    let painted = (0..<pixels.width).filter { x in (0..<pixels.height).contains { pixels[x, $0][3] > 8 } }
    // Within the square of the mark's height in the middle.
    let margin = (pixels.width - pixels.height) / 2
    #expect(try #require(painted.first) >= margin)
    #expect(try #require(painted.last) < pixels.width - margin)
  }

  private func bytes(_ colour: UIColor) -> [Int] {
    var (red, green, blue, alpha): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
    colour.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
    return [red, green, blue, alpha].map { Int(($0 * 255).rounded()) }
  }

  /// An image's pixels as sRGB RGBA bytes, rows from the top.
  private struct Pixels {
    let width: Int
    let height: Int
    let bytes: [UInt8]

    init(_ image: UIImage) throws {
      let source = try #require(image.cgImage)
      let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
      var bytes = [UInt8](repeating: 0, count: source.width * source.height * 4)
      let drawn = bytes.withUnsafeMutableBytes { buffer in
        guard
          let context = CGContext(
            data: buffer.baseAddress, width: source.width, height: source.height, bitsPerComponent: 8,
            bytesPerRow: source.width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return false }
        context.draw(source, in: CGRect(x: 0, y: 0, width: source.width, height: source.height))
        return true
      }
      try #require(drawn)
      width = source.width
      height = source.height
      self.bytes = bytes
    }

    subscript(x: Int, y: Int) -> [UInt8] {
      Array(bytes[(y * width + x) * 4..<(y * width + x) * 4 + 4])
    }

    /// The runs of rows painted down the middle column.
    func bars() -> [Range<Int>] {
      var runs: [Range<Int>] = []
      for y in 0..<height where self[width / 2, y][3] > 8 {
        if let last = runs.last, last.upperBound == y {
          runs[runs.count - 1] = last.lowerBound..<y + 1
        } else {
          runs.append(y..<y + 1)
        }
      }
      return runs
    }
  }
}

extension Range<Int> {
  fileprivate var middle: Int { lowerBound + count / 2 }
}
