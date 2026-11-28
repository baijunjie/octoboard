import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

@MainActor
@Suite struct LucideIconTests {
  private func pixels(_ view: some View, in scheme: ColorScheme) throws -> Data {
    let renderer = ImageRenderer(content: view.environment(\.colorScheme, scheme))
    return try #require(renderer.uiImage?.pngData())
  }

  @ViewBuilder private func glyph(_ icon: LucideIcon) -> some View {
    if icon == .server {
      Image(lucide: icon)
    } else {
      icon.view().accessibilityHidden(true)
    }
  }

  @Test(arguments: [ColorScheme.light, .dark])
  func sidebarIconAndTitleShareSelectionColor(scheme: ColorScheme) throws {
    for icon in [LucideIcon.server, .palette, .shieldCheck] {
      let label = Label {
        Text("Destination")
      } icon: {
        glyph(icon)
      }
      for accent in [Color.red, .green] {
        for selected in [false, true] {
          let color = selected ? accent : Color.primary
          let reference = Label {
            Text("Destination").foregroundStyle(color)
          } icon: {
            glyph(icon).foregroundStyle(color)
          }.labelStyle(.titleAndIcon)
          let row = label.labelStyle(SidebarDestinationLabelStyle(selected: selected))
            .foregroundStyle(Color.secondary).tint(accent).accentColor(accent)
          let expected = try pixels(reference, in: scheme)
          #expect(try pixels(row, in: scheme) == expected)
        }
      }
    }
  }

  @Test(arguments: [ColorScheme.light, .dark])
  func languageAndMarkdownChevronsStaySecondary(scheme: ColorScheme) throws {
    let indicator = LucideIcon.chevronsUpDown.view(size: 16).foregroundStyle(Color.secondary)
    let expected = try pixels(indicator, in: scheme)
    for accent in [Color.blue, .red, .green] {
      let custom = PickerIndicator().foregroundStyle(.tint).tint(accent).accentColor(accent)
      #expect(try pixels(custom, in: scheme) == expected)
    }
  }

  @Test(arguments: [ColorScheme.light, .dark])
  func standaloneNativePickersUseSystemTint(scheme: ColorScheme) throws {
    let probe = HStack {
      Rectangle().fill(.tint)
      Rectangle().fill(Color.accentColor)
    }.frame(width: 32, height: 16)
    let traits = UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)
    let systemTint = Color(uiColor: UIColor.tintColor.resolvedColor(with: traits))
    let defaults = try pixels(probe.tint(systemTint).accentColor(systemTint), in: scheme)
    for accent in [Color.red, .green] {
      #expect(try pixels(probe.systemPickerTint().tint(accent).accentColor(accent), in: scheme) == defaults)
    }
  }

  /// Where the system draws a template in a color of its own, a symbol asked for in a color keeps it.
  @Test(arguments: [false, true])
  func aSymbolInAColorKeepsItUnderAnotherForegroundStyle(white: Bool) throws {
    let symbol = LucideIcon.rotateCcw.image(colored: white ? .white : .black).foregroundStyle(.red)
    let renderer = ImageRenderer(content: symbol)
    renderer.scale = 3
    let picture = try #require(renderer.uiImage.flatMap { Picture($0) })
    let all = CGRect(x: 0, y: 0, width: picture.width, height: picture.height)
    let opaque = picture.count(in: all) { $0 >> 24 == 255 }
    #expect(opaque > 0)
    #expect(picture.count(in: all) { $0 >> 24 == 255 && (white ? Picture.isLight($0) : Picture.isDark($0)) } == opaque)
  }

  @Test func everyRegisteredIconRendersAsATintableMenuImage() throws {
    for icon in LucideIcon.allCases {
      let image = try #require(icon.uiImage, "\(icon.rawValue)")
      #expect(image.size == CGSize(width: 20, height: 20))
      #expect(image.renderingMode == .alwaysTemplate)
      let renderer = ImageRenderer(content: icon.view().foregroundStyle(.red).environment(\.dynamicTypeSize, .large))
      let bitmap = try #require(renderer.cgImage)
      let context = try #require(
        CGContext(
          data: nil, width: 20, height: 20, bitsPerComponent: 8, bytesPerRow: 80,
          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
      context.draw(bitmap, in: CGRect(x: 0, y: 0, width: 20, height: 20))
      let pixels = try #require(context.data).assumingMemoryBound(to: UInt8.self)
      #expect((0..<400).contains { pixels[$0 * 4] > 100 && pixels[$0 * 4 + 1] < 90 }, "\(icon.rawValue)")
    }
    #expect(Bundle.main.url(forResource: "lucide-icons", withExtension: "txt") != nil)
  }
}
