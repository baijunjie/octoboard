import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// The keyboards of the fields that hold something typed as is.
enum PlainKeyboard {
  case text, url, number

  #if canImport(UIKit)
    var type: UIKeyboardType {
      switch self {
      case .text: .default
      case .url: .URL
      case .number: .numberPad
      }
    }
  #endif
}

extension View {
  /// A field for text that is not prose (a host, a path, a URL, an id, a search): no capitalization or correction, and
  /// the keyboard that suits it. Every such field in the app takes it.
  func plainTextInput(_ keyboard: PlainKeyboard = .text) -> some View {
    #if canImport(UIKit)
      textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .keyboardType(keyboard.type)
    #else
      autocorrectionDisabled()
    #endif
  }
}

/// A text field that may hold focus while what it edits must not change (a save or an answer in flight, say): the field
/// shows a copy of `text`. A change of `text` from anywhere (the form following another client's edit, a new prompt)
/// always reaches the copy; the copy is written back only while `locked` is off, and an edit made while it is on is put
/// back to `text` at once. Never `.disabled` on such a field, which takes its focus and drops the keyboard.
struct LockableText<Field: View>: View {
  @Binding var text: String
  var locked: Bool
  @ViewBuilder var field: (Binding<String>) -> Field
  /// What the field shows.
  @State private var shown: String

  init(text: Binding<String>, locked: Bool, @ViewBuilder field: @escaping (Binding<String>) -> Field) {
    _text = text
    self.locked = locked
    self.field = field
    _shown = State(initialValue: text.wrappedValue)
  }

  var body: some View {
    field($shown)
      .onChange(of: text) { _, source in
        if shown != source { shown = source }
      }
      .onChange(of: shown) { _, edited in
        guard edited != text else { return }
        if locked { shown = text } else { text = edited }
      }
  }
}
