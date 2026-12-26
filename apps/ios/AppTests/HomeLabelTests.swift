import OctoboardClient
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

@MainActor
@Suite struct HomeLabelTests {
  private final class Capture {
    var layouts: [Text.Layout] = []
    func hold(_ values: Text.LayoutKey.Value) -> Color {
      layouts = values.map(\.layout)
      return .clear
    }
  }

  private func layouts(_ view: some View, width: CGFloat, size: DynamicTypeSize) -> [Text.Layout] {
    let capture = Capture()
    let content = view.overlayPreferenceValue(Text.LayoutKey.self) { capture.hold($0) }
      .frame(width: width).dynamicTypeSize(size)
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: width, height: 200))
    window.rootViewController = UIHostingController(rootView: content)
    window.isHidden = false
    window.layoutIfNeeded()
    defer { window.isHidden = true }
    return capture.layouts
  }

  @Test(arguments: ClientSettings.languages.map(\.tag))
  func taskCaptionFitsAcrossColumns(language: String) throws {
    let l = Localizer(language: language)
    let bar = HomePicker(selection: .constant(.sessions), host: HomeTabHost(), waiting: 0, l: l)
    for (column, size) in [
      (240, DynamicTypeSize.large), (240, .xLarge), (240, .xxLarge), (240, .xxxLarge),
      (260, .large), (304, .large), (440, .large),
    ] {
      let labels = layouts(bar, width: HomeTabHost.barWidth(in: CGFloat(column)), size: size)
      try #require(labels.count == 4, "\(language), \(column), \(size): \(labels.count) captions")
      #expect(!labels[2].isTruncated, "\(language), \(column), \(size)")
      if size == .large {
        #expect(labels.allSatisfy { !$0.isTruncated }, "\(language), \(column)")
      }
    }
  }

  @Test(arguments: ClientSettings.languages.map(\.tag))
  func theFullCaptionLeavesRoomInsideTheSelection(language: String) throws {
    let l = Localizer(language: language)
    let bar = HomePicker(selection: .constant(.scheduledTasks), host: HomeTabHost(), waiting: 0, l: l)
    let text = Text(verbatim: l.tasksTitle.full).font(.caption2.weight(.medium))
    let full = try #require(layouts(text, width: 440, size: .large).first?.first)
    for column: CGFloat in [240, 260, 304, 440] {
      let width = HomeTabHost.barWidth(in: column)
      let labels = layouts(bar, width: width, size: .large)
      try #require(labels.count == 4)
      let task = try #require(labels[2].first)
      if abs(task.typographicBounds.width - full.typographicBounds.width) < 1 {
        #expect(task.typographicBounds.width + 10 <= (width - 2 * HomePicker.inset) / 4, "\(language), \(column)")
      }
    }
  }

  @Test(arguments: ClientSettings.languages.map(\.tag))
  func sidebarHeadingFitsAcrossColumns(language: String) throws {
    let l = Localizer(language: language)
    for column: CGFloat in [240, 260, 304, 370] {
      for title in [l.devicesTitle, l.tasksTitle] {
        let heading = HomeSidebarHeading(title: title, column: column)
        let lines = layouts(heading, width: column, size: .large)
        try #require(lines.count == 1)
        #expect(!lines[0].isTruncated, "\(title.full) in \(column)")
      }
    }
  }

  @Test func theIconsStayLevelWhenOnlySomeCaptionsScale() async throws {
    let bar = HomePicker(selection: .constant(.sessions), host: HomeTabHost(), waiting: 0, l: Localizer(language: "es"))
      .frame(width: HomeTabHost.barWidth(in: 240)).dynamicTypeSize(.xxxLarge)
    let host = HostedView(bar, side: 240)
    defer { host.window.isHidden = true }
    let image = await drawn(host.window)
    let source = try #require(image.cgImage)
    // The icons occupy the upper half of the bar, with the four captions below.
    let centers = try (0..<4).map { index in
      let slot = CGRect(x: index * 60, y: 85, width: 60, height: 35)
      let icon = try #require(source.cropping(to: slot))
      let pixels = try #require(Picture(UIImage(cgImage: icon)))
      let ink = pixels.bounds { Picture.isDark($0) || Picture.isBlue($0) }
      try #require(ink.height > 12)
      return ink.midY
    }
    let top = try #require(centers.min())
    let bottom = try #require(centers.max())
    #expect(bottom - top <= 1, "Icon centers: \(centers)")
  }

  @Test(.enabled { await MainActor.run { UIDevice.current.userInterfaceIdiom == .pad } })
  func theSidebarUsesItsOwnWidthInsideTheWindow() async throws {
    let saved = SavedList()
    defer { saved.discard() }
    try saved.repository.save([SavedList.device])
    let model = saved.model()
    model.clientSettings.settings.language = "es"
    model.homeTab = .devices
    let root = DevicesRoot(model: model) { _ in Color.clear }
      .environment(\.scenePhase, .inactive)
      .dynamicTypeSize(.large)
    let host = HostedView(root, side: 680)
    defer { host.window.isHidden = true }
    // Measure the ink before the Add button. VoiceOver reports the full name for either heading.
    let titleArea = CGRect(x: 0, y: 0, width: 170, height: 90)
    var visible = CGRect.zero
    for _ in 0..<50 {
      let image = await drawn(host.window)
      let crop = try #require(image.cgImage?.cropping(to: titleArea))
      let picture = try #require(Picture(UIImage(cgImage: crop)))
      visible = picture.bounds(where: Picture.isDark)
      if !visible.isEmpty { break }
      try await Task.sleep(for: .milliseconds(20))
    }
    try #require(!visible.isEmpty)
    let short = model.localizer.devicesTitle.short as NSString
    let expected = short.size(withAttributes: [.font: UIFont.preferredFont(forTextStyle: .headline)])
    #expect(abs(visible.width - expected.width) < 4, "Visible heading: \(visible), short title: \(expected)")
  }

  @Test(arguments: ClientSettings.languages.map(\.tag))
  func compactTitlesFitTheSmallestPhone(language: String) {
    let l = Localizer(language: language)
    for (width, landscape) in [(320.0, false), (568.0, true)] {
      let title = l.tasksTitle.compactTab(width: width, landscape: landscape)
      let font = UIFont.systemFont(ofSize: landscape ? 13 : 10, weight: .medium)
      #expect((title as NSString).size(withAttributes: [.font: font]).width <= (landscape ? 96 : 68))
    }
    let device = l.devicesTitle.compactTitle(width: 320, size: .large, large: true)
    let task = l.tasksTitle.compactTitle(width: 320, size: .large, large: false)
    #expect((device as NSString).size(withAttributes: [.font: UIFont.boldSystemFont(ofSize: 34)]).width <= 280)
    #expect((task as NSString).size(withAttributes: [.font: UIFont.boldSystemFont(ofSize: 17)]).width <= 176)
  }
}
