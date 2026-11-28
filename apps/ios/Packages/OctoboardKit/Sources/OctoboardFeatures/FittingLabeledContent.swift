import SwiftUI

/// A label with its content beside it, as `LabeledContent` draws them, the content under the label where they do not
/// fit side by side, with an optional `accessory` at the end of the content's line (a picker's chevron). The content is
/// told which way it is aligned: trailing beside the label, leading under it. Read as one element.
struct FittingLabeledContent<Label: View, Content: View, Accessory: View>: View {
  let content: (HorizontalAlignment) -> Content
  let label: Label
  let accessory: Accessory

  init(
    @ViewBuilder content: @escaping (HorizontalAlignment) -> Content, @ViewBuilder label: () -> Label,
    @ViewBuilder accessory: () -> Accessory
  ) {
    self.content = content
    self.label = label()
    self.accessory = accessory()
  }

  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) {
        label.fixedSize(horizontal: true, vertical: false)
        Spacer(minLength: 12)
        content(.trailing).foregroundStyle(.secondary).fixedSize(horizontal: true, vertical: false)
        accessory
      }
      VStack(alignment: .leading, spacing: 4) {
        label
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          content(.leading).foregroundStyle(.secondary)
          Spacer(minLength: 8)
          accessory
        }
      }
    }
    .accessibilityElement(children: .combine)
  }
}

extension FittingLabeledContent where Accessory == EmptyView {
  init(@ViewBuilder content: @escaping (HorizontalAlignment) -> Content, @ViewBuilder label: () -> Label) {
    self.init(content: content, label: label, accessory: { EmptyView() })
  }
}
