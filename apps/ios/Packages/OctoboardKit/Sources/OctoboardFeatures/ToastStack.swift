import OctoboardClient
import SwiftUI

extension EnvironmentValues {
  /// The app's toasts, set at the root; a view shows a notice with `toasts?.show(kind:_:)`.
  @Entry public var toasts: ToastCenter? = nil
}

extension View {
  /// Floats `center`'s toasts over this view ("Toasts" in `docs/product/toasts.md`): at the top, centred below the top
  /// bar, in a window 768 points wide or less and on an iPhone, where the keyboard covers the bottom edge; at the
  /// bottom trailing corner otherwise. They never move the layout.
  func toastStack(_ center: ToastCenter?) -> some View {
    overlay {
      if let center { ToastStack(center: center) }
    }
    .environment(\.toasts, center)
  }
}

/// The toasts, newest at the front, each sliding in from the edge it sits at, with a close button and selectable text.
private struct ToastStack: View {
  let center: ToastCenter
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    GeometryReader { proxy in
      let top = Self.isNarrow(width: proxy.size.width)
      VStack(spacing: 8) {
        ForEach(top ? center.toasts : center.toasts.reversed()) { toast in
          ToastCard(toast: toast) { withAnimation(reduceMotion ? nil : .snappy) { center.dismiss(toast.id) } }
            .transition(reduceMotion ? .opacity : .move(edge: top ? .top : .trailing).combined(with: .opacity))
        }
      }
      .frame(maxWidth: top ? 480 : 360)
      .padding(.horizontal, 16)
      .padding(top ? .top : .bottom, top ? 52 : 16)
      .frame(
        maxWidth: .infinity, maxHeight: .infinity, alignment: top ? .top : .bottomTrailing
      )
      .animation(reduceMotion ? nil : .snappy, value: center.toasts.map(\.id))
      // A finger on the toasts holds their countdowns.
      .onLongPressGesture(minimumDuration: .infinity, maximumDistance: 40) {
      } onPressingChanged: { pressing in
        center.paused = pressing
      }
    }
    .allowsHitTesting(!center.toasts.isEmpty)
  }

  static func isNarrow(width: CGFloat) -> Bool {
    #if canImport(UIKit)
      if UIDevice.current.userInterfaceIdiom == .phone { return true }
    #endif
    return Docking.isNarrow(width: width)
  }
}

/// One toast: its title (where the session it is about is) over its message, and Close.
private struct ToastCard: View {
  let toast: Toast
  var close: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    HStack(alignment: .top, spacing: 10) {
      VStack(alignment: .leading, spacing: 2) {
        if let title = toast.title {
          Text(verbatim: title).font(.subheadline.weight(.semibold))
        }
        Text(verbatim: toast.message).font(.subheadline)
      }
      .textSelection(.enabled)
      .frame(maxWidth: .infinity, alignment: .leading)
      Button(action: close) {
        Image(systemName: "xmark")
          .font(.caption.weight(.semibold))
          .frame(width: 24, height: 24)
          .touchTarget()
      }
      .buttonStyle(.plain)
      .foregroundStyle(.secondary)
      .accessibilityLabel(l.shared("common.close"))
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 10)
    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
    .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(.separator, lineWidth: 0.5))
    .shadow(color: .black.opacity(0.12), radius: 10, y: 3)
    .accessibilityElement(children: .combine)
    .onAppear {
      AccessibilityNotification.Announcement(
        [toast.title, toast.message].compactMap { $0 }.joined(separator: ", ")
      ).post()
    }
  }
}
