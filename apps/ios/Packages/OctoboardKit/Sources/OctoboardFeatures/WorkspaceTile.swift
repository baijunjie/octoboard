import SwiftUI

/// A workspace's picture, or the first letter of its name on the accent.
struct WorkspaceTile: View {
  let icon: String?
  let name: String
  let side: CGFloat
  let radius: CGFloat
  let font: Font
  var gradient = false

  var body: some View {
    Group {
      if let image = WorkspaceAvatar.image(fromDataURL: icon) {
        image.resizable().scaledToFill().frame(width: side, height: side)
      } else if gradient {
        letter.foregroundStyle(.ink(on: .accentColor, Self.gradientBehindLetter)).background(Color.accentColor.gradient)
      } else {
        letter.foregroundStyle(.ink(on: .accentColor)).background(Color.accentColor)
      }
    }
    .clipShape(RoundedRectangle(cornerRadius: radius))
  }

  /// About the lightest color behind the letter: the system's `gradient` lightens its color towards the top, by a
  /// quarter at the very edge, which the letter does not reach.
  private static let gradientBehindLetter = Color.accentColor.mix(with: .white, by: 0.12)

  private var letter: some View {
    Text(verbatim: name.first.map { String($0).uppercased() } ?? "").font(font).frame(width: side, height: side)
  }
}
