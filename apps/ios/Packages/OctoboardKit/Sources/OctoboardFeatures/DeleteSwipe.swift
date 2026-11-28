import SwiftUI

extension View {
  /// Keep the row visible until the data source confirms deletion.
  func deleteSwipe(
    _ title: String, edge: HorizontalEdge = .trailing, available: Bool = true, accessibilityLabel: String? = nil,
    ask: @escaping () -> Void
  ) -> some View {
    swipeActions(edge: edge, allowsFullSwipe: false) {
      if available {
        Button(title, lucide: .trash2) { ask() }
          .tint(.red)
          .accessibilityLabel(accessibilityLabel ?? title)
      }
    }
  }
}

extension Binding {
  /// Present on the initiating row. A late dismissal from another row must not clear this selection.
  func presentingQuestion<Item: Sendable, ID: Equatable & Sendable>(
    about item: Item, by key: KeyPath<Item, ID> & Sendable
  )
    -> Binding<Bool>
  where Value == Item? {
    Binding<Bool>(
      get: { wrappedValue?[keyPath: key] == item[keyPath: key] },
      set: { if !$0, wrappedValue?[keyPath: key] == item[keyPath: key] { wrappedValue = nil } })
  }
}
