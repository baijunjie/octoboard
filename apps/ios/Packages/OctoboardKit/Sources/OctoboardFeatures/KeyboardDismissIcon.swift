import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// Show the direction of dismissal below the keyboard, leaving the keys unobscured.
struct KeyboardDismissIcon: View {
  @ScaledMetric var size: CGFloat = 24

  var body: some View {
    ZStack {
      Image(lucide: .keyboard).resizable()
        .frame(width: size * 0.92, height: size * 0.92)
        .offset(y: -size / 8)
      Image(lucide: .chevronDown).resizable()
        .frame(width: size * 0.75, height: size * 0.75)
        .offset(y: size * 0.375)
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }

  #if canImport(UIKit)
    static let uiImage: UIImage? = {
      let renderer = ImageRenderer(content: KeyboardDismissIcon().dynamicTypeSize(.large))
      renderer.scale = 3
      return renderer.uiImage?.withRenderingMode(.alwaysTemplate)
    }()
  #endif
}
