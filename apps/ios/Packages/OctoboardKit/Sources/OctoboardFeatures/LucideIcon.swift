import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

extension LucideIcon {
  /// The mark of the accounts: what opens their management, and the Automatic account of a scheduled task.
  static let accounts = LucideIcon.keyRound

  fileprivate var assetName: String { "Lucide/\(rawValue)" }

  #if canImport(UIKit)
    public var uiImage: UIImage? { UIImage(named: assetName)?.withRenderingMode(.alwaysTemplate) }
  #endif

  /// The symbol drawn in `color`, for a place that draws a template in a color of its own.
  func image(colored color: Color) -> Image {
    #if canImport(UIKit)
      if let symbol = uiImage {
        // Drawn into a picture: SwiftUI reads an asset's own colors past the tint of its `UIImage`.
        let picture = UIGraphicsImageRenderer(size: symbol.size).image { _ in
          symbol.withTintColor(UIColor(color)).draw(at: .zero)
        }
        return Image(uiImage: picture.withRenderingMode(.alwaysOriginal))
      }
    #endif
    return Image(lucide: self)
  }

  /// An ordinary control glyph. Keep view(size:) available for inherited status and contrast colors.
  func actionIcon(size: CGFloat = 20) -> some View {
    view(size: size).foregroundStyle(.tint)
  }

  /// A decorative glyph sized relative to body text. The containing control supplies its accessible name.
  public func view(size: CGFloat = 20) -> some View {
    LucideGlyph(icon: self, size: size)
  }

  /// The same glyph at a size that has been scaled with the text already.
  func view(fixed size: CGFloat) -> some View {
    Image(decorative: assetName).renderingMode(.template).resizable().frame(width: size, height: size)
  }
}

private struct LucideGlyph: View {
  let icon: LucideIcon
  @ScaledMetric var size: CGFloat

  var body: some View {
    icon.view(fixed: size)
  }
}

extension Image {
  /// Keep a plain Image for system menus. The asset's intrinsic size sets its menu slot.
  public init(lucide icon: LucideIcon) {
    // SwiftUI hides the entire native menu action when its image is decorative.
    // Leave the image label empty so the action speaks only its localized title.
    self = Image(icon.assetName, label: Text(verbatim: "")).renderingMode(.template)
  }
}

extension Label where Title == Text, Icon == Image {
  public init(_ title: LocalizedStringKey, lucide icon: LucideIcon) {
    self.init {
      Text(title)
    } icon: {
      Image(lucide: icon)
    }
  }

  public init<S: StringProtocol>(_ title: S, lucide icon: LucideIcon) {
    self.init {
      Text(title)
    } icon: {
      Image(lucide: icon)
    }
  }
}

struct SidebarDestinationLabelStyle: LabelStyle {
  let selected: Bool

  func makeBody(configuration: Configuration) -> some View {
    let foreground = selected ? Color.accentColor : Color.primary
    Label {
      configuration.title.foregroundStyle(foreground)
    } icon: {
      configuration.icon.foregroundStyle(foreground)
    }
    .labelStyle(.titleAndIcon)
  }
}

/// Use the system label color for the icon while the title keeps its surrounding style.
struct PrimaryIconLabelStyle: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    Label {
      configuration.title
    } icon: {
      configuration.icon.foregroundStyle(Color.primary)
    }
    .labelStyle(.titleAndIcon)
  }
}

extension Button where Label == SwiftUI.Label<Text, Image> {
  public init(
    _ title: LocalizedStringKey, lucide icon: LucideIcon, role: ButtonRole? = nil,
    action: @escaping @MainActor () -> Void
  ) {
    self.init(role: role, action: action) { SwiftUI.Label(title, lucide: icon) }
  }

  public init<S: StringProtocol>(
    _ title: S, lucide icon: LucideIcon, role: ButtonRole? = nil, action: @escaping @MainActor () -> Void
  ) {
    self.init(role: role, action: action) { SwiftUI.Label(title, lucide: icon) }
  }
}
