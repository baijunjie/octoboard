import OctoboardClient
import OctoboardProtocol
import SwiftUI

struct SessionMarkDetails {
  let model: String?
  let effort: String?

  init(session: ControlOutput.Session, inherited: ControlOutput.Launch, display: ControlOutput.ModelDisplay?) {
    var overrides = LaunchRules.Overrides()
    overrides.model = session.model
    overrides.effort = session.effort
    let launch = LaunchRules.applying(inherited, overrides)
    let model = session.observedModel ?? LaunchRules.shownModel(display, launch.model)
    self.model = model.map { RunningLaunch.displayName($0, display) }
    effort = session.observedEffort ?? session.defaultEffort ?? launch.effort
  }
}

struct SessionMarks: View {
  let session: ControlOutput.Session
  let status: ShownStatus
  let store: DeviceStore
  @Environment(\.localizer) private var l
  @State private var showingStatus = false
  @State private var showingAgent = false

  var body: some View {
    let provider = store.provider(session.agent)
    let statusName = l.shared(status.labelKey)
    HStack(spacing: 0) {
      DimmingTapButton(name: statusName) {
        showingStatus = true
      } label: {
        StatusGlyph(status)
          .frame(width: touchTargetSide, height: touchTargetSide)
          .contentShape(Rectangle())
      }
      .accessibilityIdentifier("session-status-\(session.id)")
      .popover(isPresented: $showingStatus) {
        Text(verbatim: statusName).font(.subheadline).padding().popoverContent()
      }
      DimmingTapButton(name: provider?.label ?? session.agent) {
        showingAgent = true
      } label: {
        AgentMark(agent: session.agent, provider: provider)
          .frame(width: touchTargetSide, height: touchTargetSide)
          .contentShape(Rectangle())
      }
      .accessibilityIdentifier("session-agent-\(session.id)")
      .popover(isPresented: $showingAgent) {
        SessionAgentDetails(session: session, store: store).popoverContent()
      }
    }
    .padding(.leading, -14)
  }
}

private struct SessionAgentDetails: View {
  let session: ControlOutput.Session
  let store: DeviceStore
  @Environment(\.localizer) private var l

  var body: some View {
    ViewThatFits(in: .vertical) {
      details
      ScrollView { details }.scrollEdgeFade()
    }
    .frame(minWidth: 0, idealWidth: 270, maxWidth: 320)
  }

  private var details: some View {
    let provider = store.provider(session.agent)
    let display = provider?.modelDisplay
    let inherited =
      store.workspaces[session.workspaceId].map {
        LaunchRules.inherited(
          workspace: $0, project: session.projectId.flatMap { store.projects[$0] }, agent: session.agent,
          display: display, projectSession: session.kind == .project)
      } ?? LaunchRules.none
    let values = SessionMarkDetails(session: session, inherited: inherited, display: display)
    let unknown = l.shared("session.modelEffort.unknownItem")
    return VStack(alignment: .leading, spacing: 8) {
      Text(verbatim: provider?.label ?? session.agent).fontWeight(.medium)
      Divider()
      if let account = QueueTransfer.accountName(of: session, store: store, l.words) {
        let path = session.accountId.map { id in store.settings?.accounts.contains { $0.id == id } != true } ?? false
        line(l.shared("session.agentTooltip.account"), path ? "\u{2066}\(account)\u{2069}" : account)
      }
      line(l.shared("session.agentTooltip.model"), values.model ?? unknown)
      line(l.shared("session.agentTooltip.effort"), values.effort ?? unknown)
    }
    .font(.subheadline)
    .padding()
    .fixedSize(horizontal: false, vertical: true)
  }

  private func line(_ name: String, _ value: String) -> some View {
    LabeledContent {
      Text(verbatim: value).foregroundStyle(.primary)
    } label: {
      Text(verbatim: name).foregroundStyle(.secondary)
    }
    .accessibilityElement(children: .combine)
  }
}
