import OctoboardClient
import SwiftUI

extension EnvironmentValues {
  @Entry var viewerNavigation: HeldBinding<NavigationState>?
  @Entry var viewerSelection: ViewerSelection?
}

/// Shared by the whole sheet, including search previews and links pushed over a file.
@MainActor
struct ViewerSelection {
  var quote: ((String) -> Void)?
  var title: String
  var selectAll: String
}

extension View {
  func viewerSelection(client: DeviceClient, project: String?, close: @escaping (SessionComposer) -> Void) -> some View
  {
    modifier(ViewerSelectionModifier(client: client, project: project, close: close))
  }
}

private struct ViewerSelectionModifier: ViewModifier {
  let client: DeviceClient
  let project: String?
  let close: (SessionComposer) -> Void
  @Environment(\.viewerNavigation) private var navigation
  @Environment(\.localizer) private var l
  @State private var refused = false

  func body(content: Content) -> some View {
    let target = DeviceTerminals.of(client).inputComposer(
      navigation?.binding.wrappedValue.detailSession, project: project)
    content
      .environment(
        \.viewerSelection,
        ViewerSelection(
          quote: target.map { composer in { text in take(text, into: composer) } },
          title: l.shared("common.quote"), selectAll: l.shared("viewer.selectAll"))
      )
      .lentAlert(l.shared("viewer.quoteUnavailable"), isPresented: $refused, on: client) {
        LentDialog(buttons: [.dismiss(l.shared("error.acknowledge"), isDrawn: false) { refused = false }])
      }
  }

  /// The session, its permissions or the draft's read-only state can change under an open menu.
  private func take(_ text: String, into composer: SessionComposer) {
    guard client.isConnected, !composer.sending,
      DeviceTerminals.of(client).inputComposer(navigation?.binding.wrappedValue.detailSession, project: project)
        === composer
    else {
      refused = true
      return
    }
    if composer.quote(text, requestFocus: false) { close(composer) }
  }
}

#if os(iOS)
  extension ViewerSelection {
    func menu(for view: UITextView, range: NSRange, suggested: [UIMenuElement]) -> UIMenu? {
      guard range.length > 0, NSMaxRange(range) <= view.textStorage.length else { return nil }
      let text = (view.textStorage.string as NSString).substring(with: range)
      var actions: [UIMenuElement] = []
      if let quote, text.contains(where: { !$0.isWhitespace }) {
        actions.append(
          UIAction(title: title, image: LucideIcon.textQuote.uiImage) { [weak view] _ in
            // Select All can enlarge the selection without closing this same menu.
            if let view, view.selectedRange.length > 0 {
              quote((view.textStorage.string as NSString).substring(with: view.selectedRange))
            } else {
              quote(text)
            }
          })
      }
      if range.length < view.textStorage.length {
        actions.append(
          UIAction(title: selectAll, attributes: .keepsMenuPresented) { [weak view] _ in
            view?.selectAll(nil)
          })
      }
      return UIMenu(children: actions + suggested)
    }
  }
#endif
