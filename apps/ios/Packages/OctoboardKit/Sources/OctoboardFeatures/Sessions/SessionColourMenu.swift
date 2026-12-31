import OctoboardClient
import OctoboardProtocol
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// A sheet gives every swatch a full touch target when a context menu's palette runs out of horizontal space.
struct SessionColourMenu: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets

  var body: some View {
    Button {
      sheets?.present(
        SheetRoute(id: "session-colour-\(session.id)") {
          SessionColourSheet(client: client, sessionID: session.id)
        })
    } label: {
      Label(l.shared("sidebar.session.colour"), lucide: .palette)
    }
  }
}

private struct SessionColourSheet: View {
  let client: DeviceClient
  let sessionID: String
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let selected = client.store.sessions[sessionID]?.colour
    NavigationStack {
      ScrollView {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: touchTargetSide))]) {
          ForEach(HubSessionPalette.colours, id: \.self) { colour in
            swatch(colour, selected: colour == selected)
          }
        }
        .padding()
      }
      .scrollEdgeFade()
      .navigationTitle(l.shared("sidebar.session.colour"))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          CloseButton(title: l.shared("common.cancel")) { sheets?.dismiss() }
        }
      }
    }
    .lendingForm(l.shared("sidebar.session.colour"), on: client)
    .presentationDetents([.medium, .large])
  }

  private func swatch(_ colour: ControlOutput.HubSessionColour, selected: Bool) -> some View {
    Button {
      choose(colour)
    } label: {
      SessionColourSwatch.Dot(colour, size: 28)
        .overlay {
          if selected {
            Circle()
              .strokeBorder(SessionColourSwatch.color(colour), lineWidth: 2)
              .padding(-4)
            Image(lucide: .check).resizable().frame(width: 16, height: 16)
              .foregroundStyle(.black)
              .accessibilityHidden(true)
          }
        }
        .frame(minWidth: touchTargetSide, minHeight: touchTargetSide)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text(verbatim: colourName(colour)))
    .accessibilityAddTraits(selected ? .isSelected : [])
    .accessibilityIdentifier("session-colour-\(colour.rawValue)")
  }

  private func colourName(_ colour: ControlOutput.HubSessionColour) -> String {
    #if canImport(UIKit)
      let traits = UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)
      return UIColor(SessionColourSwatch.color(colour)).resolvedColor(with: traits).accessibilityName
    #else
      return colour.rawValue
    #endif
  }

  private func choose(_ colour: ControlOutput.HubSessionColour) {
    sheets?.dismiss()
    guard let session = client.store.sessions[sessionID], HubSessionPalette.offersColour(session),
      colour != session.colour, let request = HubSessionPalette.set(colour, on: session)
    else { return }
    SessionSelection.send(request, client: client, localizer: l)
  }
}
