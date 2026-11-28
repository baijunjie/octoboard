#if DEBUG
  import OctoboardClient
  import SwiftUI

  public struct DemoToastGallery: View {
    private let center: ToastCenter
    private let l = Localizer(language: "zh-CN")
    @State private var showingSheet = false

    public init(model: AppModel) {
      center = model.devices.toasts
    }

    public var body: some View {
      examples(inSheet: false)
        .toastSheet(isPresented: $showingSheet) { examples(inSheet: true) }
        .toastHost()
        .environment(\.toasts, center)
        .environment(\.localizer, l)
        .environment(\.locale, l.locale)
        .environment(\.layoutDirection, l.layoutDirection)
    }

    private func examples(inSheet: Bool) -> some View {
      NavigationStack {
        List {
          Section {
            Button(l.demoToast("Short Confirmation"), action: confirmation)
            Button(l.demoToast("Notice"), action: notice)
            Button(l.demoToast("Session Notice"), action: sessionNotice)
            Button(l.demoToast("Long Message")) {
              center.success(
                kind: "draft",
                l.demoToast(
                  "Your changes are saved locally. When the device reconnects, open the session to review the draft and send it when ready."
                ))
            }
          } footer: {
            Text(
              verbatim: l.demoToast(
                "Short confirmations last 2 seconds. Other notices last 5 seconds. Hold to pause and release to restart the timer."
              ))
          }
          Section {
            Button(l.demoToast("Stack Three Toasts")) {
              notice()
              sessionNotice()
              confirmation()
            }
            Button(l.demoToast("Repeat the Same Notice")) {
              notice()
              notice()
            }
          } footer: {
            Text(verbatim: l.demoToast("Repeating a notice restarts its timer without adding a copy."))
          }
          if !inSheet {
            Button(l.demoToast("Open Sheet")) { showingSheet = true }
          }
        }
        .scrollEdgeFade()
        .navigationTitle(l.demoToast(inSheet ? "Sheet Toasts" : "Toast Gallery"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          if inSheet {
            ToolbarItem(placement: .cancellationAction) {
              CloseButton { showingSheet = false }
            }
          }
          ToolbarItem(placement: .topBarTrailing) {
            Button(l.demoToast("Clear All")) {
              for toast in center.toasts { center.dismiss(toast.id) }
            }
            .disabled(center.toasts.isEmpty)
          }
        }
      }
    }

    private func confirmation() {
      center.success(kind: "copied", l.shared("common.copied"))
    }

    private func notice() {
      center.show(kind: "connected", l.demoToast("Connected to the laptop."))
    }

    private func sessionNotice() {
      center.show(
        Toast(
          kind: "waiting", title: "Octoboard", message: l.demoToast("The session is waiting for your reply."),
          session: "s-sidebar"))
    }
  }
#endif
