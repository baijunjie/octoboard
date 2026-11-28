import SwiftUI

extension View {
  /// The heights of a form sheet that asks for a decision ("Dialogs that ask for a decision" in
  /// `docs/standards/ios-ui.md`): half the screen at first, pulled up to the full height where there is more to read.
  /// Only the full height on an iPad that shows its columns, where half of it is a low window in the middle of the
  /// screen, and at the accessibility text sizes, where half a screen holds a few lines. `detent` is for a sheet that
  /// raises itself.
  func decisionSheet(detent: Binding<PresentationDetent>? = nil) -> some View {
    modifier(DecisionSheetHeights(raised: detent))
  }

  /// Holds the buttons of the dialog in this view for a moment once it has come up, and again after `id` puts another
  /// question in the place of the one answered: for a dialog that opens by itself, where a tap meant for what was there
  /// before would answer a question nobody has read. The dialog's buttons are disabled while `dialogActionsHeld` is
  /// set.
  func holdingDialogActions(
    replacing id: String?, sleep: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }
  ) -> some View {
    modifier(DialogActionsHold(id: id, sleep: sleep))
  }

  /// Names a navigation bar's button `full` where its label is a shorter `short`, since the bar has no room for the
  /// whole name in every language. Voice Control takes either.
  func spokenInFull(_ full: String, short: String) -> some View {
    accessibilityLabel(Text(verbatim: full))
      .accessibilityInputLabels([Text(verbatim: short), Text(verbatim: full)])
  }
}

extension EnvironmentValues {
  /// Whether the buttons of a dialog that opened by itself are not to be used yet.
  @Entry var dialogActionsHeld = false
}

struct DecisionSheetHeights: ViewModifier {
  let raised: Binding<PresentationDetent>?
  @Environment(\.usesHomeColumns) private var usesHomeColumns
  @Environment(\.dynamicTypeSize) private var size
  @State private var own: PresentationDetent = .medium

  static func heights(usesHomeColumns: Bool, size: DynamicTypeSize) -> Set<PresentationDetent> {
    usesHomeColumns || size.isAccessibilitySize ? [.large] : [.medium, .large]
  }

  func body(content: Content) -> some View {
    let detent = raised ?? $own
    let heights = Self.heights(usesHomeColumns: usesHomeColumns, size: size)
    content.presentationDetents(
      heights,
      selection: Binding(
        get: { heights.contains(detent.wrappedValue) ? detent.wrappedValue : .large },
        set: { detent.wrappedValue = $0 }))
  }
}

struct DialogActionsHold: ViewModifier {
  static let duration = Duration.milliseconds(500)
  /// How long the end of the presentation is waited for: one never reported does not hold the buttons for good.
  static let longestPresentation = Duration.seconds(2)

  let id: String?
  /// Waits out a time; tests replace it with a clock they drive.
  let sleep: @Sendable (Duration) async -> Void
  @Environment(\.scenePhase) private var phase
  /// Whether the dialog has finished coming up.
  @State private var shown = false
  /// Whether the app went to the background and is not back yet: what the user left is not what they come back to.
  @State private var away = false
  /// The question whose buttons take touches: each one once it has been up for `duration`. Compared with `id`, so the
  /// hold is there in the very update that shows the next question.
  @State private var ready: String?

  func body(content: Content) -> some View {
    content
      .environment(\.dialogActionsHeld, id != ready)
      #if os(iOS)
        .background { PresentationEnd { shown = true }.accessibilityHidden(true) }
      #else
        .onAppear { shown = true }
      #endif
      .onChange(of: phase, initial: true) { _, phase in
        if phase == .background {
          away = true
          ready = nil
        } else if phase == .active {
          away = false
        }
      }
      .task(id: Wait(id: id, shown: shown, away: away)) {
        guard !away, id != ready else { return }
        if !shown {
          await sleep(Self.longestPresentation)
          if Task.isCancelled { return }
        }
        await sleep(Self.duration)
        if !Task.isCancelled { ready = id }
      }
  }

  private struct Wait: Equatable {
    let id: String?
    let shown: Bool
    let away: Bool
  }
}

#if os(iOS)
  /// Tells when the sheet around it has finished coming up, which `onAppear` runs ahead of.
  private struct PresentationEnd: UIViewControllerRepresentable {
    let action: @MainActor () -> Void

    func makeUIViewController(context: Context) -> Controller { Controller() }

    func updateUIViewController(_ controller: Controller, context: Context) { controller.action = action }

    final class Controller: UIViewController {
      var action: (@MainActor () -> Void)?

      override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        view.isUserInteractionEnabled = false
      }

      override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        action?()
      }
    }
  }
#endif
