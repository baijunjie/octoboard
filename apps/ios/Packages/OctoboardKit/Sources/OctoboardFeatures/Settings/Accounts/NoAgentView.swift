import OctoboardClient
import SwiftUI

/// What the session area says while no agent can be used to open a session: to add one that is installed, with the
/// button that opens Settings on the Add agent dialog, or that none is installed (`terminal/TerminalPane.tsx`).
struct NoAgentView: View {
  var reason: NoAgentState
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  let client: DeviceClient

  var body: some View {
    switch reason {
    case .add:
      ContentUnavailableView {
        Label(l.shared("agents.noneAdded"), systemImage: "person.crop.circle.badge.plus")
      } description: {
        Text(verbatim: l.shared("agents.addPrompt"))
      } actions: {
        Button(l.shared("agents.addAction")) {
          sheets?.present(SettingsDialogs.settings(client: client, section: .accounts, addAgent: true))
        }
        .buttonStyle(.borderedProminent)
      }
    case .install:
      ContentUnavailableView {
        Label(l.shared("agents.noneFound", l.isolated("PATH")), systemImage: "person.crop.circle.badge.xmark")
      } description: {
        Text(verbatim: l.shared("welcome.toolsHint", l.isolated("PATH")))
      }
    }
  }
}
