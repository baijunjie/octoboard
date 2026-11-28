import OctoboardClient
import SwiftUI

extension EnvironmentValues {
  @Entry public var toasts: ToastCenter? = nil
  @Entry var toastPresentations: ToastPresentations? = nil
}

/// A sheet can leave its presenter visible. Only the front presentation draws notices.
@Observable
final class ToastPresentations {
  var hosts: [UUID] = []
}

extension View {
  func toastHost() -> some View {
    modifier(ToastHost())
  }

  func toastSheet<Item: Identifiable, Content: View>(
    item: Binding<Item?>, onDismiss: (() -> Void)? = nil, @ViewBuilder content: @escaping (Item) -> Content
  ) -> some View {
    modifier(
      SteadySheet(value: item, item: { $0 }, taking: { $0 }, onDismiss: onDismiss) {
        content($0).appAccent().toastHost()
      })
  }

  func toastSheet<Content: View>(
    isPresented: Binding<Bool>, onDismiss: (() -> Void)? = nil, @ViewBuilder content: @escaping () -> Content
  ) -> some View {
    modifier(
      SteadySheet(
        value: isPresented, item: { $0 ? OnlySheet() : nil }, taking: { $0 != nil }, onDismiss: onDismiss
      ) { _ in content().appAccent().toastHost() })
  }
}

private struct ToastHost: ViewModifier {
  @Environment(\.toasts) private var center
  @Environment(\.toastPresentations) private var inherited
  @Environment(\.announce) private var announce
  @State private var root = ToastPresentations()
  @State private var id = UUID()

  func body(content: Content) -> some View {
    let presentations = inherited ?? root
    content
      .environment(\.toastPresentations, presentations)
      .loopbackPageNotices(isFront: presentations.hosts.last == id)
      .overlayPreferenceValue(LoadingRequest.self) { request in
        if presentations.hosts.last == id, let request {
          LoadingToast(request: request)
            .ignoresSafeArea(.container)
            .allowsHitTesting(false)
        }
      }
      .overlay(alignment: .bottom) {
        if let center, presentations.hosts.last == id {
          ToastOverlay(center: center)
        }
      }
      .onAppear {
        if !presentations.hosts.contains(id) { presentations.hosts.append(id) }
      }
      // Announce at the root once, even when a sheet opens or a scrolling group replaces a short group.
      .onChange(of: inherited == nil ? center?.toasts ?? [] : []) { old, new in
        for toast in new.reversed() where !old.contains(where: { $0.id == toast.id }) {
          announce([toast.title, toast.message].compactMap { $0 }.joined(separator: ", "))
        }
      }
      .onDisappear { presentations.hosts.removeAll { $0 == id } }
  }
}

private struct ToastOverlay: View {
  let center: ToastCenter
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @AccessibilityFocusState private var focused: Bool
  @State private var pressing = false

  var body: some View {
    GeometryReader { proxy in
      let messages = center.toasts
      let interactive = messages.contains { !$0.isConfirmation }
      ViewThatFits(in: .vertical) {
        notices.fixedSize(horizontal: false, vertical: true)
        ScrollView {
          notices
        }
        .scrollEdgeFade()
        .defaultScrollAnchor(.bottom)
      }
      .frame(maxWidth: 420, maxHeight: proxy.size.height * 0.5, alignment: .bottom)
      .padding(.horizontal, 16)
      .padding(.bottom, 24)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
      .allowsHitTesting(interactive)
      .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: messages.map(\.id))
      .onChange(of: pressing || focused) { _, held in center.paused = held }
      .onDisappear { center.paused = false }
    }
  }

  @ViewBuilder private var notices: some View {
    if #available(iOS 26, macOS 26, *) {
      GlassEffectContainer(spacing: 0) { stack }
    } else {
      stack
    }
  }

  private var stack: some View {
    VStack(spacing: 8) {
      ForEach(center.toasts.reversed()) { toast in
        Group {
          if toast.isConfirmation {
            ToastConfirmation(message: toast.message)
              .allowsHitTesting(false)
          } else {
            ToastNotice(toast: toast) { center.dismiss(toast.id) }
              .accessibilityFocused($focused)
              .onLongPressGesture(minimumDuration: .infinity, maximumDistance: .infinity) {
              } onPressingChanged: {
                pressing = $0
              }
          }
        }
        .transition(.opacity)
      }
    }
  }
}

private extension View {
  @ViewBuilder func toastBackground(in shape: some InsettableShape) -> some View {
    if #available(iOS 26, macOS 26, *) {
      glassEffect(.regular, in: shape)
    } else {
      background(.regularMaterial, in: shape)
        .shadow(color: .black.opacity(0.1), radius: 5, y: 2)
    }
  }
}

private struct ToastConfirmation: View {
  let message: String

  var body: some View {
    HStack(spacing: 8) {
      LucideIcon.check.view(size: 18).foregroundStyle(.tint).accessibilityHidden(true)
      Text(verbatim: message).font(.subheadline.weight(.semibold))
    }
    .padding(.horizontal, 18)
    .padding(.vertical, 12)
    .toastBackground(in: Capsule())
  }
}

private struct ToastNotice: View {
  let toast: Toast
  let close: () -> Void
  private let shape = RoundedRectangle(cornerRadius: 20)

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      VStack(alignment: .leading, spacing: 4) {
        if let title = toast.title {
          Text(verbatim: title).font(.subheadline.weight(.semibold))
        }
        Text(verbatim: toast.message).font(.subheadline)
      }
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
      CloseButton(inContent: true, action: close)
        .font(.subheadline.weight(.medium))
        .layoutPriority(1)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
    // Glass takes no touches of its own: beside the text they would reach what is behind the notice. The shape is on a
    // background, as on the notice itself it would also cut off the close button's reach past the edge.
    .background { Color.clear.contentShape(shape) }
    .toastBackground(in: shape)
    .accessibilityElement(children: .contain)
    .accessibilityAction(.escape, close)
  }
}

/// Visible content requests feedback from its presentation so nested panes share one overlay.
struct LoadingRequest: Equatable, PreferenceKey {
  var message: String
  var detail: String?
  static var defaultValue: Self? { nil }

  static func reduce(value: inout Self?, nextValue: () -> Self?) {
    if let next = nextValue() { value = next }
  }
}

extension View {
  func loadingToast(_ message: String?) -> some View {
    preference(key: LoadingRequest.self, value: message.map { LoadingRequest(message: $0) })
  }
}

private struct LoadingToast: View {
  let request: LoadingRequest
  @State private var visible = false

  private var announcement: String {
    [request.message, request.detail].compactMap { $0 }.joined(separator: ", ")
  }

  var body: some View {
    ZStack {
      if visible {
        VStack(spacing: 8) {
          LoadingIndicator().accessibilityHidden(true)
          Text(verbatim: request.message).font(.subheadline.weight(.semibold))
          if let detail = request.detail {
            Text(verbatim: detail).font(.footnote).foregroundStyle(.secondary)
          }
        }
        .multilineTextAlignment(.center)
        .padding(18)
        .toastBackground(in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .frame(maxWidth: 360)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: announcement))
        .accessibilityIdentifier("loading-toast")
        .onChange(of: request.message, initial: true) { _, _ in
          AccessibilityNotification.Announcement(announcement).post()
        }
      }
    }
    .padding(16)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .task {
      // A quick request can finish before its feedback would be useful.
      try? await Task.sleep(for: .milliseconds(250))
      if !Task.isCancelled { visible = true }
    }
  }
}
