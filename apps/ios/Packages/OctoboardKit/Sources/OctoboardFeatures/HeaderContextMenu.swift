import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// An action of a context menu that rows and section headers share.
struct ContextMenuAction: Identifiable {
  let title: String
  var icon: LucideIcon?
  let run: @MainActor () -> Void

  var id: String { title }

  @ViewBuilder var button: some View {
    if let icon { Button(title, lucide: icon, action: run) } else { Button(title, action: run) }
  }
}

extension View {
  /// A context menu for content in a section's header of a `Form` or `List`, where `contextMenu` never opens: there the
  /// list presents the menus, and only its rows'.
  @ViewBuilder func headerContextMenu(_ actions: [ContextMenuAction]) -> some View {
    #if canImport(UIKit)
      background(HeaderMenu(actions: actions).accessibilityHidden(true))
        .accessibilityActions { ForEach(actions) { $0.button } }
    #else
      contextMenu { ForEach(actions) { $0.button } }
    #endif
  }
}

#if canImport(UIKit)
  private struct HeaderMenu: UIViewRepresentable {
    let actions: [ContextMenuAction]

    func makeUIView(context: Context) -> Area { Area() }
    func updateUIView(_ area: Area, context: Context) { area.actions = actions }
    static func dismantleUIView(_ area: Area, coordinator: ()) { area.detach() }

    /// Marks the content's place behind it. The header holds the interaction, so that touches still reach the content.
    final class Area: UIView, UIContextMenuInteractionDelegate {
      var actions: [ContextMenuAction] = []
      private var interaction: UIContextMenuInteraction?

      override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
      }

      required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

      override func didMoveToWindow() {
        super.didMoveToWindow()
        detach()
        guard window != nil,
          let header = sequence(first: self as UIView, next: { $0.superview }).first(where: {
            $0 is UICollectionReusableView
          })
        else { return }
        let interaction = UIContextMenuInteraction(delegate: self)
        header.addInteraction(interaction)
        self.interaction = interaction
      }

      func detach() {
        if let interaction { interaction.view?.removeInteraction(interaction) }
        interaction = nil
      }

      func contextMenuInteraction(
        _ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint
      ) -> UIContextMenuConfiguration? {
        guard bounds.contains(interaction.location(in: self)) else { return nil }
        let actions = actions
        return UIContextMenuConfiguration(actionProvider: { _ in
          UIMenu(
            children: actions.map { action in
              UIAction(title: action.title, image: action.icon?.uiImage) { _ in action.run() }
            })
        })
      }

      func contextMenuInteraction(
        _ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
        highlightPreviewForItemWithIdentifier identifier: any NSCopying
      ) -> UITargetedPreview? {
        preview(in: interaction.view)
      }

      func contextMenuInteraction(
        _ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
        dismissalPreviewForItemWithIdentifier identifier: any NSCopying
      ) -> UITargetedPreview? {
        preview(in: interaction.view)
      }

      /// The content alone, out of the header.
      private func preview(in header: UIView?) -> UITargetedPreview? {
        guard let header, header.window != nil else { return nil }
        let parameters = UIPreviewParameters()
        parameters.backgroundColor = .secondarySystemGroupedBackground
        parameters.visiblePath = UIBezierPath(
          roundedRect: convert(bounds, to: header).insetBy(dx: -10, dy: -6), cornerRadius: 14)
        return UITargetedPreview(view: header, parameters: parameters)
      }
    }
  }
#endif
