import SwiftUI

/// The app's primary button: the system's `.borderedProminent` with a label that can be read on its fill. The system
/// draws that label white whatever the tint, and the accents are light in the dark appearance, Black even white.
struct PrimaryButtonStyle: PrimitiveButtonStyle {
  /// The fill; without one, red for a destructive role and the app's accent for any other.
  var fill: Color?

  func makeBody(configuration: Configuration) -> some View {
    PrimaryButton(
      configuration: configuration, fill: fill ?? (configuration.role == .destructive ? .red : .accentColor))
  }
}

extension PrimitiveButtonStyle where Self == PrimaryButtonStyle {
  static var primary: PrimaryButtonStyle { PrimaryButtonStyle() }
  static func primary(fill: Color) -> PrimaryButtonStyle { PrimaryButtonStyle(fill: fill) }
}

private struct PrimaryButton: View {
  let configuration: PrimitiveButtonStyleConfiguration
  let fill: Color
  @Environment(\.self) private var environment

  var body: some View {
    Button(role: configuration.role, action: configuration.trigger) {
      configuration.label.foregroundColor(ink)
    }
    .buttonStyle(.borderedProminent)
    .tint(fill)
  }

  /// Nil while disabled, which leaves the label to the system's dimmed gray: any foreground style would replace it,
  /// `.foreground` too.
  private var ink: Color? {
    environment.isEnabled ? ContrastingInk(fills: [fill]).resolve(in: environment) : nil
  }
}
