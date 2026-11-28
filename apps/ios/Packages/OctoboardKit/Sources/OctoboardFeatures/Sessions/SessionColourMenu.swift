import OctoboardClient
import OctoboardProtocol
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// A console session's Colour submenu ("Choosing the colour" in `docs/product/sidebar-session-rows.md`): the palette as
/// a row of swatches, the current colour selected. Choosing one gives the console session that colour at once; a
/// refusal is an error alert titled as the desktop window titles it. No colour is named on screen; assistive
/// technology hears the system's description of each swatch.
struct SessionColourMenu: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  @Environment(\.localizer) private var l

  var body: some View {
    Menu {
      Picker(
        l.shared("sidebar.session.colour"),
        selection: Binding(get: { session.colour }, set: { choose($0) })
      ) {
        ForEach(ConsoleSessionPalette.colours, id: \.self) { colour in
          let swatch = SessionColourPalette.swatch(colour)
          Label {
            Text(verbatim: swatch.description)
          } icon: {
            swatch.image
          }
          .tag(Optional(colour))
        }
      }
      .pickerStyle(.palette)
    } label: {
      Label(l.shared("sidebar.session.colour"), systemImage: "paintpalette")
    }
  }

  private func choose(_ colour: ControlOutput.ConsoleSessionColour?) {
    guard let colour, colour != session.colour,
      let request = ConsoleSessionPalette.set(colour, on: session)
    else { return }
    SessionSelection.send(request, client: client, localizer: l)
  }
}

/// The palette as the colour submenu draws it, from the shared `SessionColourSwatch` values.
enum SessionColourPalette {
  /// The colour for the current appearance; gray for no colour or one outside the palette.
  static func color(_ colour: ControlOutput.ConsoleSessionColour?) -> Color {
    SessionColourSwatch.color(colour ?? .gray)
  }

  /// One swatch of the Colour submenu: a filled dot drawn in the colour, with the system's words for it.
  static func swatch(_ colour: ControlOutput.ConsoleSessionColour) -> (image: Image, description: String) {
    #if canImport(UIKit)
      let ui = UIColor(SessionColourSwatch.color(colour))
      let side: CGFloat = 24
      let dot = UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { _ in
        ui.resolvedColor(with: .current).setFill()
        UIBezierPath(ovalIn: CGRect(x: 1, y: 1, width: side - 2, height: side - 2)).fill()
        UIColor.label.withAlphaComponent(0.3).setStroke()
        UIBezierPath(ovalIn: CGRect(x: 1.5, y: 1.5, width: side - 3, height: side - 3)).stroke()
      }
      return (
        Image(uiImage: dot.withRenderingMode(.alwaysOriginal)), ui.resolvedColor(with: .current).accessibilityName
      )
    #else
      return (Image(systemName: "circle.fill"), "")
    #endif
  }
}
