import Testing
import UIKit

/// The launch screen of the built app (`Launch/LaunchScreen.storyboard`, generated per language).
@MainActor
@Suite struct LaunchScreenTests {
  @Test func theAppNamesTheStoryboardAlone() {
    // Not localized, unlike `object(forInfoDictionaryKey:)`.
    #expect(Bundle.main.infoDictionary?["UILaunchStoryboardName"] as? String == "LaunchScreen")
    #expect(Bundle.main.infoDictionary?["UILaunchScreen"] == nil)
  }

  /// The languages of the app, by the name of their localization, and the storyboard each one's Info.plist names.
  nonisolated static let storyboards = [
    "en": "LaunchScreen", "zh-Hans": "LaunchScreen-zh-CN", "zh-Hant": "LaunchScreen-zh-TW",
  ].merging(
    ["ar", "de", "es", "fr", "hi", "id", "it", "ja", "ko", "pt", "ru", "th", "tr", "vi"].map {
      ($0, "LaunchScreen-\($0)")
    }, uniquingKeysWith: { first, _ in first })

  @Test func everyLanguageNamesItsStoryboard() throws {
    #expect(Set(Bundle.main.localizations).subtracting(["Base"]) == Set(Self.storyboards.keys))
    for (localization, storyboard) in Self.storyboards {
      let file = try #require(
        Bundle.main.url(
          forResource: "InfoPlist", withExtension: "strings", subdirectory: nil, localization: localization))
      let strings = try #require(NSDictionary(contentsOf: file))
      #expect(strings["UILaunchStoryboardName"] as? String == storyboard)
    }
  }

  /// Phones and tablets both ways up, and the narrowest window, laid out as the system lays the screen out.
  @Test(
    arguments: [
      CGSize(width: 402, height: 874), CGSize(width: 874, height: 402), CGSize(width: 834, height: 1210),
      CGSize(width: 1210, height: 834), CGSize(width: 744, height: 1133), CGSize(width: 375, height: 667),
      CGSize(width: 320, height: 568),
    ], storyboards.values.sorted())
  func theLogoStandsAboveTheTaglineInTheMiddle(size: CGSize, storyboard: String) throws {
    let screen = try #require(
      UIStoryboard(name: storyboard, bundle: .main).instantiateInitialViewController())
    let view = try #require(screen.view)
    view.frame = CGRect(origin: .zero, size: size)
    view.layoutIfNeeded()
    // The system adds its layout guides, which draw nothing, as views of their own.
    let drawn = view.subviews.filter { !($0 is UILayoutSupport) }
    #expect(drawn.count == 1)
    let group = try #require(drawn.first)
    // A tablet, the smallest one too, shows the group at its largest whichever way up it is.
    if size.width >= 744, size.height >= 744 { #expect(abs(group.frame.width - 380) < 0.5) }
    let width = min(size.width * 0.55, size.height * 0.55, 380)
    #expect(abs(group.frame.width - width) < 0.5)
    #expect(abs(group.frame.height - width * 330 / 380) < 0.5)
    #expect(abs(group.frame.midX - size.width / 2) < 0.5)
    #expect(abs(group.frame.midY - size.height / 2) < 0.5)

    group.layoutIfNeeded()
    let images = group.subviews.compactMap { $0 as? UIImageView }
    #expect(images.count == 2 && images.allSatisfy { $0.image != nil })
    let logo = try #require(images.first)
    let line = try #require(images.last)
    #expect(logo.image?.size == CGSize(width: 380, height: 270))
    #expect(line.image?.size == CGSize(width: 380, height: 60))
    #expect(abs(line.frame.minY - logo.frame.maxY) < 0.5)
    #expect(abs(logo.frame.width - width) < 0.5 && abs(line.frame.width - width) < 0.5)
  }
}
