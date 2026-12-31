import OctoboardClient
import OctoboardProtocol
import SwiftUI

struct BindSessionSheet: View {
  let client: DeviceClient
  let sessionID: String
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @State private var query = ""
  @State private var selected: String?

  static func route(client: DeviceClient, session: ControlOutput.Session) -> SheetRoute {
    SheetRoute(id: "bind-session-\(session.id)") { BindSessionSheet(client: client, sessionID: session.id) }
  }

  private var owners: SessionRules.BindOwners? {
    guard let session = client.store.sessions[sessionID],
      let bind = SessionMenuModel(session: session, store: client.store).bind, bind.item.isEnabled
    else { return nil }
    return bind.owners
  }

  var body: some View {
    let candidates = owners
    let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
    let hubs = matches(candidates?.hub ?? [], term)
    let projects = matches(candidates?.project ?? [], term)
    let note =
      hubs.isEmpty && projects.isEmpty
      ? l.shared(candidates?.isEmpty == true ? "sidebar.session.bindNone" : "composer.mention.none") : nil
    NavigationStack {
      List {
        group("sidebar.session.bindHubSessions", hubs)
        group("sidebar.session.bindProjectSessions", projects)
        if let note {
          Text(verbatim: note)
            .foregroundStyle(.secondary)
        }
      }
      .scrollEdgeFade()
      .listStyle(.insetGrouped)
      .scrollDismissesKeyboard(.interactively)
      .navigationTitle(l.shared("dialog.bindSession.title"))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          CloseButton(title: l.shared("common.cancel")) { sheets?.dismiss() }
        }
      }
      .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always))
      .textInputAutocapitalization(.never)
      .autocorrectionDisabled()
    }
    .lendingForm(l.shared("dialog.bindSession.title"), on: client)
    .presentationDetents([.medium, .large])
    .onChange(of: note, initial: true) { _, note in
      if let note { AccessibilityNotification.Announcement(note).post() }
    }
    .onChange(of: candidates == nil, initial: true) { _, gone in
      if gone { sheets?.dismiss() }
    }
    .onChange(of: hubs.map(\.id) + projects.map(\.id)) { _, ids in
      if let selected, !ids.contains(selected) { self.selected = nil }
    }
  }

  private func agent(_ owner: ControlOutput.Session) -> String {
    QueueTransfer.agentLabel(of: owner, store: client.store, l.words)
  }

  private func matches(_ sessions: [ControlOutput.Session], _ term: String) -> [ControlOutput.Session] {
    sessions.filter {
      term.isEmpty || SessionFormat.title($0).localizedStandardContains(term)
        || agent($0).localizedStandardContains(term)
    }
  }

  @ViewBuilder
  private func group(_ key: String, _ sessions: [ControlOutput.Session]) -> some View {
    if !sessions.isEmpty {
      Section(l.shared(key)) {
        ForEach(sessions, id: \.id) { owner in
          ownerButton(owner)
        }
      }
    }
  }

  private func ownerButton(_ owner: ControlOutput.Session) -> some View {
    let title = SessionFormat.title(owner)
    let detail = agent(owner)
    return Button {
      selected = owner.id
    } label: {
      HStack(spacing: 8) {
        AgentMark(agent: owner.agent, provider: client.store.provider(owner.agent), size: 18)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: title).foregroundStyle(.primary)
          Text(verbatim: detail).font(.subheadline).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .accessibilityLabel(l.shared("sidebar.session.bindOwnerName", l.isolated(title), l.isolated(detail)))
    .lentConfirmationDialog(
      l.shared("dialog.bindSession.title"),
      isPresented: Binding(
        get: { selected == owner.id }, set: { if !$0, selected == owner.id { selected = nil } }),
      on: client
    ) {
      LentDialog(
        message: client.store.sessions[sessionID].map { session in
          [
            l.shared("dialog.bindSession.subject", l.isolated(SessionFormat.title(session)), l.isolated(title)),
            l.shared(owner.kind == .hub ? "dialog.bindSession.hub" : "dialog.bindSession.project"),
          ].joined(separator: "\n\n")
        },
        subject: owner.id,
        buttons: [
          LentButton(label: l.shared("dialog.bindSession.confirm"), effect: .confirm) { bind(to: owner) },
          .dismiss(l.shared("common.cancel")),
        ])
    }
  }

  private func bind(to owner: ControlOutput.Session) {
    guard let session = client.store.sessions[sessionID], let owners,
      (owners.hub + owners.project).contains(where: { $0.id == owner.id })
    else { return }
    let request = SessionActionRequests.bind(session, to: owner)
    sheets?.dismiss()
    Task {
      await ConfirmedActions.of(client).run(.bind(session: sessionID)) {
        await client.performAndWait(request.body, failureTitle: l.shared(request.failureTitleKey), keepTitle: true)
      }
    }
  }
}
