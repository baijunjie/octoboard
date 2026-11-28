import OctoboardClient
import SwiftUI

extension PanelKind {
  /// The toggle's icon, the same whatever the state.
  var symbol: String {
    switch self {
    case .report: "doc.text"
    case .terminal: "apple.terminal"
    case .files: "folder"
    case .processes: "waveform.path.ecg.rectangle"
    }
  }

  var nameKey: String { "panel.\(rawValue).name" }
  var showKey: String { "titleBar.\(rawValue).show" }
  var hideKey: String { "titleBar.\(rawValue).hide" }
}

/// One panel's card: its header with the panel's name and Close panel, and its owner's content.
struct PanelCard: View {
  let client: DeviceClient
  var kind: PanelKind
  var owner: PaneOwner
  var close: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        Text(verbatim: l.shared(kind.nameKey)).font(.headline)
          .accessibilityAddTraits(.isHeader)
          .paneFocus(.entry)
        Spacer()
        Button(action: close) {
          Image(systemName: "xmark")
            .font(.subheadline.weight(.semibold))
            .frame(width: 32, height: 32)
            .touchTarget()
        }
        .foregroundStyle(.secondary)
        .accessibilityLabel(l.shared("panel.close"))
      }
      .padding(.leading, 14)
      .padding(.trailing, 6)
      .padding(.vertical, 4)
      Divider()
      PanelContent(client: client, kind: kind, owner: owner)
        .frame(maxHeight: .infinity)
    }
    .background(.background, in: RoundedRectangle(cornerRadius: 12))
    .clipShape(RoundedRectangle(cornerRadius: 12))
    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(.separator, lineWidth: 0.5))
    .shadow(color: .black.opacity(0.08), radius: 6, y: 2)
  }
}

/// The right group of a wide window: the open cards in columns of at most two.
struct PanelGroup: View {
  let client: DeviceClient
  var owner: PaneOwner
  var panels: [PanelKind]
  var close: (PanelKind) -> Void

  var body: some View {
    let columns = panels.count <= 2 ? [panels] : [Array(panels.prefix(2)), Array(panels.dropFirst(2))]
    HStack(spacing: 10) {
      ForEach(columns.indices, id: \.self) { index in
        VStack(spacing: 8) {
          ForEach(columns[index], id: \.self) { kind in
            PanelCard(client: client, kind: kind, owner: owner) { close(kind) }
          }
        }
      }
    }
    .padding(8)
  }

  /// The group's width for `count` cards.
  static func width(cards count: Int) -> CGFloat {
    count <= 2 ? 340 : 2 * 300 + 10 + 16
  }
}

/// The narrow layout's More menu, the top bar's panel toggles folded into one button so the title keeps its room: an
/// item per kind the owner offers, named, drawn and acting as its toggle is (`PanelToggles`). Nothing while the owner
/// offers no panel.
struct PanelMenu: View {
  var offered: [PanelKind]
  var isOnScreen: (PanelKind) -> Bool
  var toggle: (PanelKind) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    if !offered.isEmpty {
      Menu {
        ForEach(offered, id: \.self) { kind in
          let on = isOnScreen(kind)
          Button {
            toggle(kind)
          } label: {
            Label {
              Text(verbatim: l.shared(on ? kind.hideKey : kind.showKey))
            } icon: {
              // Named filled outright: a menu draws its item's symbol by name, without the view's variant.
              Image(systemName: on ? "\(kind.symbol).fill" : kind.symbol)
            }
          }
        }
      } label: {
        Image(systemName: "ellipsis").touchTarget()
      }
      .accessibilityLabel(l.app("common.more"))
      .paneFocus(.panelMenu)
    }
  }
}

/// The top bar's panel toggles: one per kind the owner offers, its label saying what pressing it will do, drawn
/// pressed while its panel is on screen.
struct PanelToggles: View {
  var offered: [PanelKind]
  var isOnScreen: (PanelKind) -> Bool
  var toggle: (PanelKind) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    ForEach(offered, id: \.self) { kind in
      let on = isOnScreen(kind)
      Button {
        toggle(kind)
      } label: {
        Image(systemName: kind.symbol)
          .symbolVariant(on ? .fill : .none)
          .frame(width: 30, height: 30)
          .background(on ? Color.accentColor.opacity(0.18) : .clear, in: RoundedRectangle(cornerRadius: 7))
          .touchTarget()
      }
      // The name says what pressing does, so the state is not told again as a selection.
      .accessibilityLabel(l.shared(on ? kind.hideKey : kind.showKey))
    }
  }
}
