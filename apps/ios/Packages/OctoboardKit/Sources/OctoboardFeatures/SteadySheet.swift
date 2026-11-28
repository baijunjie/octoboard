import SwiftUI

/// The item of a sheet that is only up or not.
struct OnlySheet: Identifiable {
  let id = true
}

/// A sheet declared again only as it opens, while it is up and as it closes, however often the view it is declared on
/// is evaluated: a sheet declared again, up or not, replaces the menu open in another sheet over the same screen.
struct SteadySheet<Value, Item: Identifiable, Sheet: View>: ViewModifier {
  /// Evaluates the modifier as a `@State` behind the binding changes.
  @Binding private var value: Value
  private let declared: Declared
  @State private var held = Held()

  /// `item` is the sheet to show for the binding's value, and `taking` the value for the sheet SwiftUI leaves up.
  init(
    value: Binding<Value>, item: @escaping (Value) -> Item?, taking: @escaping (Item?) -> Value,
    onDismiss: (() -> Void)?, @ViewBuilder sheet: @escaping (Item) -> Sheet
  ) {
    _value = value
    declared = Declared(
      item: { item(value.wrappedValue) }, setItem: { value.wrappedValue = taking($0) }, onDismiss: onDismiss,
      sheet: sheet)
  }

  func body(content: Content) -> some View {
    // Read here, not from `value`: that gives a value read before the body, so what an observable object behind the
    // binding holds would not be followed.
    let shown = declared.item()
    let _ = value
    held.take(declared, up: shown != nil)
    return content.modifier(Declaration(held: held, shown: shown?.id, revision: held.revision))
  }

  private struct Declared {
    let item: () -> Item?
    let setItem: (Item?) -> Void
    let onDismiss: (() -> Void)?
    let sheet: (Item) -> Sheet
  }

  private struct Declaration: ViewModifier {
    let held: Held
    let shown: Item.ID?
    let revision: Int

    func body(content: Content) -> some View {
      content.sheet(
        item: Binding(get: { held.declared?.item() }, set: { held.declared?.setItem($0) }),
        onDismiss: { held.declared?.onDismiss?() }
      ) { held.declared?.sheet($0) }
    }
  }

  @MainActor
  private final class Held {
    private(set) var declared: Declared?
    /// Counts the evaluations while the sheet is up, which its content follows.
    private(set) var revision = 0

    nonisolated init() {}

    func take(_ declared: Declared, up: Bool) {
      self.declared = declared
      if up { revision += 1 }
    }
  }
}
