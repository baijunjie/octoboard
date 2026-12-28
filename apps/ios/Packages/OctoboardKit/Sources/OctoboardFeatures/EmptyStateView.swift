import SwiftUI

/// The system's empty state, centered in the available space.
public struct EmptyStateView<Description: View, Actions: View>: View {
  private enum Icon {
    case system(String)
    case lucide(LucideIcon, size: CGFloat)
  }
  private let icon: Icon
  let title: Text
  let description: () -> Description
  let actions: () -> Actions

  public init(
    icon: String, title: Text, @ViewBuilder description: @escaping () -> Description,
    @ViewBuilder actions: @escaping () -> Actions
  ) {
    self.icon = .system(icon)
    self.title = title
    self.description = description
    self.actions = actions
  }

  public init(
    lucide: LucideIcon, iconSize: CGFloat = 48, title: Text, @ViewBuilder description: @escaping () -> Description,
    @ViewBuilder actions: @escaping () -> Actions
  ) {
    self.icon = .lucide(lucide, size: iconSize)
    self.title = title
    self.description = description
    self.actions = actions
  }

  public var body: some View {
    VStack {
      Spacer(minLength: 0)
      ContentUnavailableView {
        Label {
          title
        } icon: {
          switch icon {
          case .system(let name): Image(systemName: name).accessibilityHidden(true)
          case .lucide(let glyph, let size): glyph.view(size: size)
          }
        }
      } description: {
        description()
      } actions: {
        actions()
      }
      Spacer(minLength: 0)
    }
    .frame(maxWidth: .infinity)
  }
}

extension EmptyStateView where Description == Text {
  public init(icon: String, title: Text, message: Text, @ViewBuilder actions: @escaping () -> Actions) {
    self.init(icon: icon, title: title, description: { message }, actions: actions)
  }

  public init(lucide: LucideIcon, title: Text, message: Text, @ViewBuilder actions: @escaping () -> Actions) {
    self.init(lucide: lucide, title: title, description: { message }, actions: actions)
  }
}

extension EmptyStateView where Description == Text, Actions == EmptyView {
  public init(icon: String, title: Text, message: Text) {
    self.init(icon: icon, title: title, message: message) { EmptyView() }
  }

  public init(lucide: LucideIcon, iconSize: CGFloat = 48, title: Text, message: Text) {
    self.init(lucide: lucide, iconSize: iconSize, title: title, description: { message }, actions: { EmptyView() })
  }
}

/// A primary or secondary action standing on its own in a page: an empty state's, or the app lock's Unlock.
public struct EmptyStateActionButton<Label: View>: View {
  let prominent: Bool
  let action: () -> Void
  let label: () -> Label

  public init(prominent: Bool = true, action: @escaping () -> Void, @ViewBuilder label: @escaping () -> Label) {
    self.prominent = prominent
    self.action = action
    self.label = label
  }

  public var body: some View {
    Group {
      if prominent {
        button.buttonStyle(.primary)
      } else {
        button.labelStyle(.titleAndIcon).buttonStyle(.bordered)
      }
    }
    .buttonBorderShape(.capsule)
    .controlSize(.large)
  }

  private var button: some View {
    Button(action: action) {
      label().bold(prominent).frame(minWidth: 140)
    }
  }
}
