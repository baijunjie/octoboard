import OctoboardClient
import SwiftUI

/// What the session area says while no agent can be used to open a session: to add one that is installed, with the
/// next step on the connected computer, or that none is installed (`terminal/TerminalPane.tsx`).
struct NoAgentView: View {
  var reason: NoAgentState
  let client: DeviceClient
  @Environment(\.localizer) private var appLocalizer

  var body: some View {
    let l = appLocalizer.withDevice(client)
    switch reason {
    case .add:
      ContentUnavailableView {
        Label {
          Text(verbatim: l.shared("agents.noneAdded"))
        } icon: {
          LucideIcon.bot.view(size: 48)
        }
      } description: {
        Text(verbatim: l.sentences([l.shared("agents.addPrompt"), l.app("accounts.configureOnHost")]))
      }
    case .install:
      ContentUnavailableView {
        Label {
          Text(verbatim: l.shared("agents.noneFound", l.isolated("PATH")))
        } icon: {
          LucideIcon.botOff.view(size: 48)
        }
      } description: {
        Text(verbatim: l.shared("welcome.toolsHint", l.isolated("PATH")))
      }
    }
  }
}
