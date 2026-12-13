import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Edits a package's assignment rules, ported from the desktop window's `ExtensionRulesDialog.tsx`: each rule matches
/// sessions by console (every console, or those chosen; the consoles that are gone shown ticked as one deleted console
/// until unticked), by kind and by agent (every agent, or those chosen). Save replaces the rules at once and closes the
/// sheet; it waits until the rules are known, and a rule of chosen consoles or chosen agents with none chosen is held
/// at Save with a message under its consoles or agents. Until the first edit the sheet follows the rules as broadcast;
/// a change made elsewhere while editing keeps the edits, says so, holds Save and offers Reload (`RulesEdit`). A page
/// of many sections, so `GroupedSections`.
struct ExtensionRulesSheet: View {
  let client: DeviceClient
  var pkg: ControlOutput.ExtensionPackage
  var onClose: () -> Void
  @Environment(\.localizer) private var l
  @State private var model: PackageRulesModel
  @State private var edit = RulesEdit()
  @State private var attempted = false
  @State private var busy = false
  @State private var failure: DialogFailure?

  init(client: DeviceClient, pkg: ControlOutput.ExtensionPackage, onClose: @escaping () -> Void) {
    self.client = client
    self.pkg = pkg
    self.onClose = onClose
    _model = State(initialValue: PackageRulesModel(extension: pkg.id))
  }

  private var titleKey: String {
    switch pkg.kind {
    case .plugin: "settings.extensions.rules.title.plugin"
    case .connector: "settings.extensions.rules.title.connector"
    default: "settings.extensions.rules.title.skill"
    }
  }

  var body: some View {
    let held = model.state
    let drafts = edit.drafts(held)
    let changed = edit.changedElsewhere(held, saving: busy)
    let known: Bool = if case .ready = held { true } else { false }
    NavigationStack {
      GroupedSections {
        Section {
          Text(verbatim: l.shared("settings.extensions.rules.intro", l.isolated(pkg.name)))
        } footer: {
          Text(verbatim: l.shared("settings.extensions.rules.reachNote"))
        }
        switch held {
        case .loading, .failed:
          Section {
            ReadStatus(
              loading: l.shared("settings.extensions.rules.loading"),
              failedTitle: l.shared("settings.extensions.rules.loadFailed"), failure: readFailure(held),
              retrying: model.retrying
            ) {
              Task { await model.load(client, retry: true) }
            }
          }
        case .ready:
          EmptyView()
        }
        if changed {
          Section {
            Text(verbatim: l.shared("settings.extensions.rules.changed"))
            Button(l.shared("settings.extensions.rules.reload")) { edit.reload() }
          }
        }
        if known, drafts.isEmpty {
          Section {
            Text(verbatim: l.shared("settings.extensions.rules.none")).foregroundStyle(.secondary)
          }
        }
        ForEach(Array(drafts.enumerated()), id: \.element.id) { index, draft in
          ruleSection(draft, number: index + 1, held: held)
        }
        if known {
          Section {
            Button {
              edit.add(held: held)
            } label: {
              Label(l.shared("settings.extensions.rules.add"), systemImage: "plus")
            }
            .disabled(!edit.canAdd(held) || busy)
          } footer: {
            if !edit.canAdd(held) { Text(verbatim: l.shared("settings.extensions.rules.limit")) }
          }
        }
      }
      .disabled(busy)
      .navigationTitle(Text(verbatim: l.shared(titleKey)))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("common.cancel"), action: onClose).disabled(busy)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(action: save) {
            Text(verbatim: l.shared("common.save")).pendingLabel(busy)
          }
          .disabled(!known || changed || busy)
        }
      }
    }
    .interactiveDismissDisabled(busy)
    .onChange(of: changed) { _, now in
      if now { AccessibilityNotification.Announcement(l.shared("settings.extensions.rules.changed")).post() }
    }
    .dialogFailure($failure)
    .task { await model.follow(client) }
  }

  /// Why the rules could not be read: the refusal, or the connection they were lost with; nil while they load.
  private func readFailure(_ held: PackageRulesModel.State) -> RequestError? {
    guard case .failed(let refusal) = held else { return nil }
    return ReadStatus.failure(refusal: refusal)
  }

  @ViewBuilder
  private func ruleSection(_ draft: RuleDraft, number: Int, held: PackageRulesModel.State) -> some View {
    let consoles = client.store.orderedConsoles
    let listed = AgentList.listed(added: client.store.settings?.addedAgents, providers: client.store.providers)
    Section {
      LabeledPicker(
        selection: Binding(
          get: { draft.consoles }, set: { value in edit.change(draft.id, held: held) { $0.consoles = value } })
      ) {
        Text(verbatim: l.shared("settings.extensions.rule.console.every")).tag(RuleDraft.Scope.every)
        Text(verbatim: l.shared("settings.extensions.rules.consoles.chosen")).tag(RuleDraft.Scope.chosen)
      } label: {
        Text(verbatim: l.shared("settings.extensions.rules.console"))
      }
      if draft.consoles == .chosen {
        Text(verbatim: l.shared("settings.extensions.rules.consoles.chosenLabel"))
          .font(.footnote).foregroundStyle(.secondary)
        ForEach(RulesEdit.consoleChoices(held: consoles, draft: draft), id: \.ids) { choice in
          checkRow(
            choice.name ?? l.shared("settings.extensions.rule.console.gone"),
            chosen: choice.ids.contains(where: draft.chosenConsoles.contains)
          ) {
            edit.change(draft.id, held: held) { $0.toggleConsoles(choice.ids) }
            // Unticked, the deleted consoles' row goes: VoiceOver moves on to what is still there.
            if choice.name == nil { DispatchQueue.main.async { postLayoutChanged() } }
          }
        }
        if attempted, draft.lacksConsoles {
          FormError(text: l.shared("settings.extensions.rules.consolesRequired"))
        }
      }
      LabeledPicker(
        selection: Binding(
          get: { draft.kinds }, set: { value in edit.change(draft.id, held: held) { $0.kinds = value } })
      ) {
        ForEach(ExtensionModel.sessionKinds, id: \.self) { kinds in
          Text(verbatim: l.shared(ExtensionModel.sessionKindKey(kinds))).tag(kinds)
        }
      } label: {
        Text(verbatim: l.shared("settings.extensions.rules.sessions"))
      }
      LabeledPicker(
        selection: Binding(
          get: { draft.agents }, set: { value in edit.change(draft.id, held: held) { $0.agents = value } })
      ) {
        Text(verbatim: l.shared("settings.extensions.rule.agents.every")).tag(RuleDraft.Scope.every)
        Text(verbatim: l.shared("settings.extensions.rules.agents.chosen")).tag(RuleDraft.Scope.chosen)
      } label: {
        Text(verbatim: l.shared("settings.extensions.rules.agents"))
      }
      if draft.agents == .chosen {
        Text(verbatim: l.shared("settings.extensions.rules.agents.chosenLabel"))
          .font(.footnote).foregroundStyle(.secondary)
        ForEach(RulesEdit.agentChoices(listed: listed, draft: draft), id: \.self) { agent in
          let chosen = draft.chosen.contains(agent)
          checkRow(l.providerLabel(agent, client.store.providers), chosen: chosen) {
            edit.change(draft.id, held: held) { rule in
              if chosen { rule.chosen.removeAll { $0 == agent } } else { rule.chosen.append(agent) }
            }
          }
        }
        if attempted, draft.lacksAgents {
          FormError(text: l.shared("settings.extensions.rules.agentsRequired"))
        }
      }
      Button(role: .destructive) {
        edit.remove(draft.id, held: held)
        // The pressed button went with its rule: VoiceOver moves on to what is still there.
        DispatchQueue.main.async { postLayoutChanged() }
      } label: {
        Label(l.shared("settings.extensions.rules.removeLabel", l.number(number)), systemImage: "trash")
      }
    } header: {
      Text(verbatim: l.shared("settings.extensions.rules.ruleTitle", l.number(number)))
    }
  }

  /// A row of a rule's chosen consoles or agents, checked while chosen.
  private func checkRow(_ label: String, chosen: Bool, toggle: @escaping () -> Void) -> some View {
    Button(action: toggle) {
      HStack {
        Text(verbatim: label).foregroundStyle(.primary)
        Spacer()
        if chosen { Image(systemName: "checkmark").foregroundStyle(.tint) }
      }
    }
    .accessibilityAddTraits(chosen ? .isSelected : [])
  }

  private func save() {
    attempted = true
    guard !busy, let body = edit.save(extension: pkg.id, held: model.state) else { return }
    busy = true
    Task {
      do {
        _ = try await client.request(body)
        busy = false
        onClose()
      } catch {
        busy = false
        // The edits stay when the rules changed meanwhile; the sheet says so and offers to reload them.
        if RulesEdit.isChangedElsewhere(error as? RequestError ?? .connectionLost) {
          edit.refused = true
        } else {
          failure = l.failure(error, title: l.shared("settings.extensions.rules.saveFailedTitle"))
        }
      }
    }
  }
}
