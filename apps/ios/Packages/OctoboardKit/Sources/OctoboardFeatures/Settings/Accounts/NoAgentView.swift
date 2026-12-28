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
      EmptyStateView(
        lucide: .bot, title: Text(verbatim: l.shared("agents.noneAdded")),
        message: Text(verbatim: l.sentences([l.shared("agents.addPrompt"), l.app("accounts.configureOnHost")])))
    case .install:
      EmptyStateView(
        lucide: .botOff, title: Text(verbatim: l.shared("agents.noneFound", l.isolated("PATH"))),
        message: Text(verbatim: l.shared("welcome.toolsHint", l.isolated("PATH"))))
    }
  }
}
