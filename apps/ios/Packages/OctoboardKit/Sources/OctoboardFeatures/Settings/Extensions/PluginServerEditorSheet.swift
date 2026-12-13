import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Configures one MCP server of a plugin, ported from the desktop window's `PluginServerEditorDialog.tsx`: titled
/// Configure with the server's name, with the plugin and the kind of server under it. What the plugin declares of it (a
/// local command's command line, or a remote server's URL and transport, with its environment variables or headers) is
/// read only: shown as it is while it is one line, else behind The plugin's definition. Under that, the parts the
/// desktop puts on tabs are groups of one form, each under its heading with a warning mark while it needs attention,
/// the help of Variables and of Environment variables or Headers right under the heading, Sign-in's at its foot: the
/// Variables the plugin names (only where it names any, or one was given a value earlier), each kept From environment,
/// as Plain text or as a Secret; the server's Environment variables or Headers, those the plugin declares (its own
/// value kept, or replaced) and the user's own, with Add; and, for a remote server, Sign-in, whether the app signs in
/// to it, with the optional client. Agents that run a server of their own of this name instead are told in a warning at
/// the top.
///
/// Until the first edit the sheet follows the server as the library holds it; an edit keeps the `revision` it began
/// from, so a change made elsewhere meanwhile is told, holds Save and offers Reload, never replaced unseen
/// (`PluginServerEdit`; a refusal of the daemon, `plugin_server_changed`, says the same). A plugin update meanwhile
/// changes what the sheet shows of the plugin and keeps the edits; one that leaves the definition unreadable leaves
/// nothing to save. A blank or ill-formed name of one of the user's own entries is said under it from a pressed Save
/// on, the first brought into view and said with its group's name; a refusal is an alert over the sheet, which keeps
/// what was typed. A save closes the sheet.
struct PluginServerEditorSheet: View {
  let client: DeviceClient
  var plugin: ControlOutput.ExtensionPackage
  /// The server as the library holds it now.
  var server: ControlOutput.PluginServer
  var onClose: () -> Void
  @Environment(\.localizer) private var l
  @State private var edit = PluginServerEdit()
  @State private var attempted = false
  @State private var busy = false
  @State private var failure: DialogFailure?

  private var draft: PluginServerDraft { edit.draft(server) }
  private var local: Bool { PluginServerDraft.isLocal(server) }

  var body: some View {
    let definition = PluginServerWords.knownDefinition(server)
    let changed = edit.changedElsewhere(server, saving: busy)
    NavigationStack {
      ScrollViewReader { proxy in
        GroupedSections {
          Section {
          } header: {
            Text(verbatim: subtitle(definition)).textCase(nil)
          }
          if !(server.overriddenBy ?? []).isEmpty {
            Section {
              Label {
                OverriddenLines(client: client, overriddenBy: server.overriddenBy ?? [])
              } icon: {
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange).accessibilityHidden(true)
              }
            }
          }
          if changed {
            Section {
              Text(verbatim: l.shared("settings.extensions.pluginServer.changed"))
              Button(l.shared("settings.extensions.connector.reload")) { edit.reload() }
            }
          }
          if let definition {
            DefinitionSection(server: server, definition: definition)
            if !draft.variables.isEmpty { variablesSections }
            entriesSections
            if !local { signInSection }
          }
        }
        .disabled(busy)
        .navigationTitle(Text(verbatim: l.shared("settings.extensions.pluginServer.title", l.isolated(server.name))))
        .navigationBarTitleDisplayModeInline()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button(l.shared("common.cancel"), action: onClose).disabled(busy)
          }
          ToolbarItem(placement: .confirmationAction) {
            Button {
              save(proxy)
            } label: {
              Text(verbatim: l.shared("common.save")).pendingLabel(busy)
            }
            .disabled(changed || busy || definition == nil)
          }
        }
      }
    }
    .interactiveDismissDisabled(busy)
    .onChange(of: changed) { _, now in
      if now { AccessibilityNotification.Announcement(l.shared("settings.extensions.pluginServer.changed")).post() }
    }
    .dialogFailure($failure)
  }

  /// The plugin and the kind of server; the plugin alone for a definition this build cannot read.
  private func subtitle(_ definition: ControlOutput.ConnectorServer?) -> String {
    guard definition != nil else {
      return l.shared("settings.extensions.skill.pluginBadge", l.isolated(plugin.name))
    }
    return l.shared(
      "settings.extensions.pluginServer.subtitle", l.isolated(plugin.name),
      l.shared(local ? "settings.extensions.connector.type.local" : "settings.extensions.connector.type.remote"))
  }

  // MARK: Variables

  private var variablesAttention: Bool {
    let missing = server.missingVariables ?? []
    return draft.variables.contains { card in
      !PluginServerWords.places(server, card.entry.name).isEmpty
        && ((card.inherit && missing.contains(card.entry.name)) || card.secretUnset)
    }
  }

  @ViewBuilder
  private var variablesSections: some View {
    Section {
    } header: {
      PartHeading(title: l.shared("settings.extensions.pluginServer.tab.variables"), attention: variablesAttention)
    } footer: {
      ValuesHelp(
        header: false, kinds: [.plain, .secret],
        lead: l.shared(
          "settings.extensions.pluginServer.variablesNote",
          l.isolated(l.shared("settings.extensions.pluginServer.kind.environment"))))
    }
    ForEach(draft.variables) { card in
      variableSection(card)
    }
  }

  private func variableSection(_ card: PluginCard) -> some View {
    let name = card.entry.name
    let places = PluginServerWords.places(server, name)
    let gone = places.isEmpty
    let notSet = !gone && card.inherit && (server.missingVariables ?? []).contains(name)
    let onCommandLine =
      card.entry.kind == .secret && !card.inherit && places.contains { $0 == .command || $0 == .args || $0 == .url }
    return Section {
      let tags = places.compactMap(PluginServerWords.placeKey)
      if !gone, !tags.isEmpty {
        HStack(spacing: 6) {
          ForEach(tags, id: \.self) { SoftBadge(l.shared($0), style: .bordered) }
        }
        .accessibilityElement(children: .combine)
      }
      KindPicker(
        name: name, card: card, kinds: [.plain, .secret],
        inheritLabel: l.shared("settings.extensions.pluginServer.kind.environment")
      ) { kind in changeVariable(name) { $0.setKind(kind) } }
      if card.inherit {
        Text(verbatim: l.shared("settings.extensions.pluginServer.variable.readFromShell")).foregroundStyle(.secondary)
      } else {
        ValueField(
          name: name, entry: card.entry, example: "info",
          entryChanged: { changed in changeVariable(name) { $0.entry = changed } })
      }
      if gone {
        Button(role: .destructive) {
          edit.change(server) { $0.variables.removeAll { $0.entry.name == name } }
          DispatchQueue.main.async { postLayoutChanged() }
        } label: {
          Label(
            l.shared("settings.extensions.pluginServer.variable.removeLabel", l.isolated(name)), systemImage: "xmark")
        }
      }
    } header: {
      Text(verbatim: name).font(.footnote.monospaced()).textCase(nil).environment(\.layoutDirection, .leftToRight)
    } footer: {
      if gone {
        Text(verbatim: l.shared("settings.extensions.pluginServer.variable.gone"))
      } else if notSet {
        Text(verbatim: l.shared("settings.extensions.pluginServer.variable.notSet")).foregroundStyle(.orange)
      } else if onCommandLine {
        Text(verbatim: l.shared("settings.extensions.pluginServer.variable.secretOnCommandLine"))
      }
    }
  }

  private func changeVariable(_ name: String, _ apply: @escaping (inout PluginCard) -> Void) {
    edit.change(server) { draft in
      guard let index = draft.variables.firstIndex(where: { $0.entry.name == name }) else { return }
      apply(&draft.variables[index])
    }
  }

  // MARK: Environment variables or headers

  @ViewBuilder
  private var entriesSections: some View {
    let entries = draft.orderedEntries(server)
    let problems = attempted ? PluginServerDraft.entryProblems(entries, server: server) : []
    let declared = PluginServerDraft.declaredEntries(server)
    let attention = problems.contains { $0 != nil } || entries.contains(where: \.secretUnset)
    Section {
      if entries.isEmpty {
        Text(
          verbatim: l.shared(
            local ? "settings.extensions.connector.envEmpty" : "settings.extensions.pluginServer.headersEmpty")
        )
        .foregroundStyle(.secondary)
      }
    } header: {
      PartHeading(
        title: l.shared(
          local ? "settings.extensions.pluginServer.tab.env" : "settings.extensions.pluginServer.tab.headers"),
        attention: attention)
    } footer: {
      ValuesHelp(
        header: !local, kinds: ConnectorValueKind.allCases,
        lead: entries.contains { !$0.added } ? l.shared("settings.extensions.pluginServer.entriesNote") : nil)
    }
    ForEach(entries.filter { !$0.added }) { card in
      Section {
        KindPicker(
          name: card.entry.name, card: card, kinds: ConnectorValueKind.allCases,
          inheritLabel: l.shared("settings.extensions.pluginServer.kind.plugin")
        ) { kind in changeEntry(card.id) { $0.setKind(kind) } }
        if card.inherit {
          if let own = declared[card.entry.name], let text = Self.shownText(own) {
            LabeledContent {
              Text(verbatim: text).font(.body.monospaced()).environment(\.layoutDirection, .leftToRight)
                .textSelection(.enabled)
            } label: {
              Text(verbatim: l.shared("settings.extensions.pluginServer.entry.pluginValue"))
            }
          }
        } else {
          ValueField(
            name: card.entry.name, entry: card.entry, example: local ? "info" : "application/json",
            entryChanged: { changed in changeEntry(card.id) { $0.entry = changed } })
        }
      } header: {
        Text(verbatim: card.entry.name).font(.footnote.monospaced()).textCase(nil)
          .environment(\.layoutDirection, .leftToRight)
      }
    }
    let added = entries.enumerated().filter { $0.element.added }
    ForEach(Array(added.enumerated()), id: \.element.element.id) { position, item in
      addedSection(
        item.element, problem: problems.indices.contains(item.offset) ? problems[item.offset] : nil,
        headed: position == 0)
    }
    Section {
      Button {
        edit.change(server) { $0.entries.append(PluginCard(entry: ConnectorEntry(), inherit: false, added: true)) }
      } label: {
        Label(
          l.shared(
            local
              ? "settings.extensions.pluginServer.added.addVariable"
              : "settings.extensions.pluginServer.added.addHeader"
          ), systemImage: "plus")
      }
    }
  }

  /// One environment variable or header of the user's own: its name, a field of its own with what is wrong with it
  /// said under it, how its value is kept, the value, and Remove; the first under the small heading Added by you.
  private func addedSection(_ card: PluginCard, problem: ConnectorDraft.EntryProblem?, headed: Bool) -> some View {
    let unnamed = card.entry.name.isEmpty
    let nameLabel = l.shared("settings.extensions.pluginServer.added.nameLabel")
    return Section {
      VStack(alignment: .leading, spacing: 4) {
        LabeledContent {
          TextField(
            nameLabel,
            text: Binding(
              get: { card.entry.name }, set: { name in changeEntry(card.id) { $0.entry.name = name } }),
            prompt: Text(verbatim: l.shared("common.example", local ? "LOG_LEVEL" : "Accept"))
          )
          .multilineTextAlignment(.trailing)
          .font(.body.monospaced())
          .environment(\.layoutDirection, .leftToRight)
          .fieldName(nameLabel)
          .plainTextInput()
        } label: {
          Text(verbatim: nameLabel).accessibilityHidden(true)
        }
        if let problem { FormError(text: EntryProblemWords.text(problem, header: !local, l)) }
      }
      .id(Self.addedAnchor(card.id))
      KindPicker(
        name: unnamed ? nil : card.entry.name, card: card, kinds: ConnectorValueKind.allCases, inheritLabel: nil
      ) { kind in changeEntry(card.id) { $0.setKind(kind) } }
      ValueField(
        name: unnamed ? nil : card.entry.name, entry: card.entry, example: local ? "info" : "application/json",
        entryChanged: { changed in changeEntry(card.id) { $0.entry = changed } })
      Button(role: .destructive) {
        edit.change(server) { $0.entries.removeAll { $0.id == card.id } }
        DispatchQueue.main.async { postLayoutChanged() }
      } label: {
        Label(
          unnamed
            ? l.shared("settings.extensions.pluginServer.added.removeUnnamed")
            : l.shared("settings.extensions.pluginServer.added.remove", l.isolated(card.entry.name)),
          systemImage: "xmark")
      }
    } header: {
      if headed { Text(verbatim: l.shared("settings.extensions.pluginServer.added")) }
    }
  }

  /// The plugin's own value as shown read only; nil for a secret's, which is never shown, or a kind this build does not
  /// know.
  static func shownText(_ value: ControlOutput.ConnectorValue) -> String? {
    switch value {
    case .plain(let plain): plain.text
    case .env(let env): env.text
    default: nil
    }
  }

  private func changeEntry(_ id: String, _ apply: @escaping (inout PluginCard) -> Void) {
    edit.change(server) { draft in
      guard let index = draft.entries.firstIndex(where: { $0.id == id }) else { return }
      apply(&draft.entries[index])
    }
  }

  // MARK: Sign-in

  private var signInSection: some View {
    let unavailable = PluginServerDraft.oauthUnavailable(server)
    let namesURLVariable = PluginServerDraft.urlNamesVariable(server)
    // The URL's variables that stay without a value as the draft has them: left to the environment, which does not set
    // them.
    let urlWaiting = PluginServerWords.urlVariablesMissing(server).filter { name in
      draft.variables.first { $0.entry.name == name }?.inherit != false
    }
    return OAuthSection(
      on: Binding(get: { draft.oauth }, set: { value in edit.change(server) { $0.oauth = value } }),
      clientId: Binding(get: { draft.clientId }, set: { value in edit.change(server) { $0.clientId = value } }),
      clientSecret: Binding(
        get: { draft.clientSecret }, set: { value in edit.change(server) { $0.clientSecret = value } }),
      unavailable: unavailable.map {
        switch $0 {
        case .sse: l.shared("settings.extensions.connector.oauth.sseUnavailable")
        case .insecure: l.shared("settings.extensions.pluginServer.oauth.insecureUnavailable")
        }
      },
      onDescription: l.app("settings.extensions.pluginServer.oauth.descriptionOnApp"),
      extraHelp: namesURLVariable ? [l.shared("settings.extensions.pluginServer.oauth.addressNote")] : [],
      notice: namesURLVariable && !urlWaiting.isEmpty
        ? l.shared("settings.extensions.pluginServer.signIn.needsVariables", l.isolatedList(urlWaiting)) : nil,
      heading: l.shared("settings.extensions.pluginServer.tab.signIn"),
      attention: draft.oauth && unavailable == nil && !urlWaiting.isEmpty)
  }

  /// The id of the row of one of the user's own entries' name, for a refused Save to bring the first problem into view.
  private static func addedAnchor(_ id: String) -> String { "pluginServer.added:\(id)" }

  private func save(_ proxy: ScrollViewProxy) {
    attempted = true
    guard !busy else { return }
    guard let body = edit.save(plugin: plugin.id, server: server) else {
      let entries = draft.orderedEntries(server)
      let problems = PluginServerDraft.entryProblems(entries, server: server)
      if let index = problems.firstIndex(where: { $0 != nil }), let problem = problems[index] {
        showProblem(
          anchor: Self.addedAnchor(entries[index].id),
          label: l.shared(
            local ? "settings.extensions.pluginServer.tab.env" : "settings.extensions.pluginServer.tab.headers"),
          message: EntryProblemWords.text(problem, header: !local, l), proxy: proxy, l)
      }
      return
    }
    busy = true
    Task {
      do {
        _ = try await client.request(body)
        busy = false
        onClose()
      } catch {
        busy = false
        // The edits stay when the server changed meanwhile; the sheet says so and offers to reload them.
        if PluginServerEdit.isChangedElsewhere(error as? RequestError ?? .connectionLost) {
          edit.refused = true
        } else {
          failure = l.failure(error, title: l.shared("settings.extensions.pluginServer.saveFailedTitle"))
        }
      }
    }
  }
}

/// What the plugin declares of the server, read only: a local command's command line, or a remote server's URL and
/// transport, then its environment variables or headers (a secret's value never shown). A definition of one line shows
/// as it is; one with more is behind The plugin's definition, closed to begin with.
private struct DefinitionSection: View {
  var server: ControlOutput.PluginServer
  var definition: ControlOutput.ConnectorServer
  @Environment(\.localizer) private var l

  var body: some View {
    let declared = PluginServerDraft.declaredEntries(server).sorted { $0.key < $1.key }.compactMap { name, value in
      PluginServerEditorSheet.shownText(value).map { "\(name): \($0)" }
    }
    Section {
      if declared.isEmpty {
        rows(declared)
      } else {
        DisclosureGroup {
          rows(declared)
        } label: {
          Text(verbatim: l.shared("settings.extensions.pluginServer.definition"))
        }
      }
    }
  }

  @ViewBuilder
  private func rows(_ declared: [String]) -> some View {
    switch definition {
    case .local(let local):
      code(l.shared("settings.extensions.connector.command"), ConnectorWords.commandLine(local.command, local.args))
    case .remote(let remote):
      code(l.shared("settings.extensions.connector.url"), remote.url)
      LabeledContent {
        Text(
          verbatim: l.shared(
            remote.transport == .sse
              ? "settings.extensions.connector.transport.sse" : "settings.extensions.connector.transport.streamableHttp"
          ))
      } label: {
        Text(verbatim: l.shared("settings.extensions.connector.transport"))
      }
    case .unrecognized:
      EmptyView()
    }
    if !declared.isEmpty {
      code(
        l.shared(local ? "settings.extensions.pluginServer.tab.env" : "settings.extensions.pluginServer.tab.headers"),
        declared.joined(separator: "\n"))
    }
  }

  private var local: Bool { PluginServerDraft.isLocal(server) }

  private func code(_ label: String, _ text: String) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(verbatim: label).font(.footnote).foregroundStyle(.secondary)
      Text(verbatim: text)
        .font(.callout.monospaced())
        .environment(\.layoutDirection, .leftToRight)
        .textSelection(.enabled)
    }
    .accessibilityElement(children: .combine)
  }
}

/// How a card's value is kept: left to what gives it its value (`inheritLabel`; none for one the user added), or one of
/// `kinds`, named with the card's name.
private struct KindPicker: View {
  var name: String?
  var card: PluginCard
  var kinds: [ConnectorValueKind]
  var inheritLabel: String?
  var onChange: (PluginCard.Kind) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    LabeledPicker(selection: Binding(get: { card.kind }, set: onChange)) {
      if let inheritLabel { Text(verbatim: inheritLabel).tag(PluginCard.Kind.inherit) }
      ForEach(kinds, id: \.self) { kind in
        Text(verbatim: l.shared(kind.labelKey)).tag(PluginCard.Kind.value(kind))
      }
    } label: {
      Text(
        verbatim: name.map { l.shared("settings.extensions.pluginServer.variable.kindLabel", l.isolated($0)) }
          ?? l.shared("settings.extensions.connector.entry.kind"))
    }
  }
}

/// A card's value as its kind keeps it: a secret's Set, Clear and Replace, or a text field, named with the card's name.
private struct ValueField: View {
  var name: String?
  var entry: ConnectorEntry
  var example: String
  var entryChanged: (ConnectorEntry) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    if entry.kind == .secret {
      SecretValue(
        label: valueLabel,
        valueLabel: name.map { l.shared("settings.extensions.pluginServer.variable.secretValueLabel", l.isolated($0)) }
          ?? l.shared("settings.extensions.connector.secret.value"),
        newValueLabel: name.map {
          l.shared("settings.extensions.pluginServer.variable.secretNewValueLabel", l.isolated($0))
        } ?? l.shared("settings.extensions.connector.secret.newValue"),
        entry: Binding(get: { entry }, set: entryChanged))
    } else {
      LabeledContent {
        TextField(
          valueLabel,
          text: Binding(
            get: { entry.text },
            set: { text in
              var changed = entry
              changed.text = text
              entryChanged(changed)
            }),
          prompt: Text(verbatim: l.shared("common.example", entry.kind == .env ? "${API_TOKEN}" : example))
        )
        .multilineTextAlignment(.trailing)
        .font(.body.monospaced())
        .environment(\.layoutDirection, .leftToRight)
        .fieldName(valueLabel)
        .plainTextInput()
      } label: {
        Text(verbatim: l.shared("settings.extensions.connector.entry.value")).accessibilityHidden(true)
      }
    }
  }

  private var valueLabel: String {
    name.map { l.shared("settings.extensions.pluginServer.variable.valueLabel", l.isolated($0)) }
      ?? l.shared("settings.extensions.connector.entry.value")
  }
}
