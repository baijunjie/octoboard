import SwiftUI

extension View {
  /// Keep the heading independent of a surrounding button's tint and of any actions beside it.
  func groupHeading() -> some View {
    foregroundStyle(Color.secondary).accessibilityAddTraits(.isHeader)
  }
}

struct FormSectionHeader: View {
  struct Action {
    let title: String
    let icon: Image
    let perform: () -> Void

    init(title: String, systemImage: String, perform: @escaping () -> Void) {
      self.title = title
      icon = Image(systemName: systemImage)
      self.perform = perform
    }

    init(title: String, lucide: LucideIcon, perform: @escaping () -> Void) {
      self.title = title
      icon = Image(lucide: lucide)
      self.perform = perform
    }
  }

  let title: String
  var action: Action?

  var body: some View {
    if let action {
      ViewThatFits(in: .horizontal) {
        HStack {
          heading.fixedSize(horizontal: true, vertical: false)
          Spacer()
          button(action).fixedSize(horizontal: true, vertical: false)
        }
        VStack(alignment: .leading) {
          heading
          button(action).frame(maxWidth: .infinity, alignment: .trailing)
        }
      }
    } else {
      heading
    }
  }

  private var heading: some View {
    Text(verbatim: title).groupHeading()
  }

  private func button(_ action: Action) -> some View {
    Button(action: action.perform) {
      // Form's Label style reserves a separate column for the icon.
      HStack(spacing: 4) {
        action.icon.accessibilityHidden(true)
        Text(verbatim: action.title).multilineTextAlignment(.trailing)
      }
      .textCase(nil)
      .foregroundStyle(.tint)
      .touchTarget()
    }
    .buttonStyle(.borderless)
    .accessibilityLabel(Text(verbatim: action.title))
  }
}
