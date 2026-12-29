import SwiftUI

/// An image opened scaled down to fit, never above its actual size, on a checkerboard that shows its transparent areas.
/// A pinch zooms it, a double tap toggles between fitted and zoomed in, and a zoomed image is panned by dragging
/// ("Zooming an image" in `docs/product/file-viewer.md`).
struct ZoomableImageView: View {
  var image: PlatformImage
  /// The file's name, which names the image for VoiceOver.
  var name: String
  var onPage: ((Int) -> Void)? = nil
  @Environment(\.layoutDirection) private var direction
  @State private var zoom: CGFloat = 1
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @GestureState private var pinch: CGFloat = 1

  var body: some View {
    GeometryReader { proxy in
      let fit = Self.fitted(image.size, in: proxy.size)
      let limit = max(8, 4 * image.size.width / max(fit.width, 1))
      let scale = min(max(zoom * pinch, 1), limit)
      ScrollView([.horizontal, .vertical]) {
        Image(platform: image)
          .resizable()
          .interpolation(.medium)
          .frame(width: fit.width * scale, height: fit.height * scale)
          .background { Checkerboard() }
          .frame(minWidth: proxy.size.width, minHeight: proxy.size.height)
      }
      .scrollEdgeFade([.horizontal, .vertical])
      .scrollBounceBehavior(.basedOnSize)
      .simultaneousGesture(
        MagnifyGesture()
          .updating($pinch) { value, state, _ in state = value.magnification }
          .onEnded { value in zoom = min(max(zoom * value.magnification, 1), limit) }
      )
      .simultaneousGesture(
        DragGesture(minimumDistance: 24).onEnded { value in
          let delta = value.translation
          guard abs(delta.width) >= 44, abs(delta.width) > abs(delta.height) * 1.5 else { return }
          onPage?((delta.width < 0) == (direction == .leftToRight) ? 1 : -1)
        },
        isEnabled: onPage != nil && zoom == 1 && pinch == 1
      )
      .onTapGesture(count: 2) {
        withAnimation(reduceMotion ? nil : .default) { zoom = zoom > 1 ? 1 : min(3, limit) }
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: name))
    .accessibilityAddTraits(.isImage)
  }

  /// `size` scaled down to fit `container`, and never above its own size.
  static func fitted(_ size: CGSize, in container: CGSize) -> CGSize {
    guard size.width > 0, size.height > 0, container.width > 0, container.height > 0 else { return .zero }
    let ratio = min(container.width / size.width, container.height / size.height, 1)
    return CGSize(width: size.width * ratio, height: size.height * ratio)
  }
}

/// A light and dark grey checkerboard.
private struct Checkerboard: View {
  var body: some View {
    Canvas { context, size in
      let cell: CGFloat = 8
      for row in 0..<Int(ceil(size.height / cell)) {
        for column in 0..<Int(ceil(size.width / cell)) where (row + column).isMultiple(of: 2) {
          context.fill(
            Path(CGRect(x: CGFloat(column) * cell, y: CGFloat(row) * cell, width: cell, height: cell)),
            with: .color(.gray.opacity(0.25)))
        }
      }
    }
    .background(Color.gray.opacity(0.1))
    .accessibilityHidden(true)
  }
}
