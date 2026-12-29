import SwiftUI

/// Additional detail the desktop shows in a field's help tip. Never part of a control's label.
struct FieldHelp {
  let title: String
  let message: String
}

private struct FieldHelpButton: View {
  let help: FieldHelp
  @State private var presented = false

  var body: some View {
    Button {
      presented = true
    } label: {
      LucideIcon.circleQuestionMark.view(size: 18).foregroundStyle(.tint)
        .frame(width: touchTargetSide, height: touchTargetSide)
        .contentShape(Rectangle())
    }
    .buttonStyle(.borderless)
    .accessibilityLabel(Text(verbatim: help.title))
    .sheet(isPresented: $presented) {
      NavigationStack {
        ScrollView {
          VStack(alignment: .leading, spacing: 16) {
            Text(verbatim: help.title)
              .font(.title2.bold())
              .accessibilityAddTraits(.isHeader)
            Text(verbatim: help.message)
              .font(.body)
              .textSelection(.enabled)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 24)
          .padding(.bottom, 24)
        }
        .scrollEdgeFade()
        .navigationBarTitleDisplayModeInline()
        .toolbar {
          ToolbarItem(placement: .topBarTrailingCompat) {
            CloseButton { presented = false }
          }
        }
      }
      .presentationDetents([.medium, .large])
      .presentationDragIndicator(.visible)
      .appAccent()
    }
  }
}

struct SettingLabel: View {
  var label: String
  var description: String?
  var hasHelp = false

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      HStack(spacing: 0) {
        Text(verbatim: label)
        if hasHelp { FieldHelpSpace().frame(height: touchTargetSide) }
      }
      if let description, !description.isEmpty {
        Text(verbatim: description).font(.footnote).foregroundStyle(.secondary)
      }
    }
  }
}

/// Reserve the label button's width inside a native control, without nesting a button in its label.
struct FieldHelpSpace: View {
  var body: some View {
    Color.clear.frame(width: touchTargetSide)
      .anchorPreference(key: HelpAnchor.self, value: .bounds) { $0 }
      .accessibilityHidden(true)
  }
}

extension View {
  /// The control keeps its native hit area and VoiceOver label. Only the space beside the title opens help.
  func fieldHelp(_ help: FieldHelp?) -> some View {
    fieldLabelAccessory {
      if let help { FieldHelpButton(help: help) }
    }
  }

  /// Anchor a separate button over FieldHelpSpace so it stays outside the field's touch and accessibility actions.
  func fieldLabelAccessory<Accessory: View>(@ViewBuilder _ accessory: @escaping () -> Accessory) -> some View {
    overlayPreferenceValue(HelpAnchor.self) { anchor in
      if let anchor {
        GeometryReader { proxy in
          let rect = proxy[anchor]
          accessory().position(x: rect.midX, y: rect.midY)
        }
      }
    }
  }
}

private struct HelpAnchor: PreferenceKey {
  static let defaultValue: Anchor<CGRect>? = nil

  static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
    value = nextValue() ?? value
  }
}
