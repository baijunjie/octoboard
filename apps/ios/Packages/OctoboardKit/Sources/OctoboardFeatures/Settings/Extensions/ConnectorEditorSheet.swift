import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// What the connector editor starts from: a blank connector, or one filled in from an account's server, with the line
/// saying where it came from.
struct ConnectorStart: Equatable {
  var draft: ConnectorDraft
  var intro: String?

  static let blank = ConnectorStart(draft: ConnectorDraft(), intro: nil)
}

/// Creates a connector, or edits one, ported from the desktop window's `ConnectorEditorDialog.tsx`: its name, an
/// optional description, and its MCP server, a local command (the command, its arguments one to a line, an optional
/// working directory, which Browse picks through the daemon's directory listing, and its environment variables) or a
/// remote server (its URL, its transport, its request headers and whether it signs in with OAuth, with an optional client
/// id and its secret). Each variable or header is a group of its name, how its value is kept and the value; a secret the
/// connector keeps reads as set, with Clear and Replace. A problem is said under its field from a pressed Save on; a
/// refusal of the daemon is an alert over the sheet, which keeps what was typed. Until the first edit the sheet follows
/// the connector as the library holds it; a change made elsewhere while editing keeps the edits, says so, holds Save and
/// offers Reload (`ConnectorEdit`). A page of many sections, so `GroupedSections`.
struct ConnectorEditorSheet: View {
  let client: DeviceClient
  /// The connector being edited, as the library holds it now; nil for a new one.
  var editing: ControlOutput.ExtensionPackage?
  var intro: String?
  var onSaved: (ControlOutput.ExtensionPackage?) -> Void
  var onClose: () -> Void
  @Environment(\.localizer) private var l
  @State private var edit: ConnectorEdit
  @State private var attempted = false
  @State private var busy = false
  @State private var failure: DialogFailure?

  init(
    client: DeviceClient, editing: ControlOutput.ExtensionPackage?, start: ConnectorStart = .blank,
    onSaved: @escaping (ControlOutput.ExtensionPackage?) -> Void, onClose: @escaping () -> Void
  ) {
    self.client = client
    self.editing = editing
    self.intro = start.intro
    self.onSaved = onSaved
    self.onClose = onClose
    _edit = State(initialValue: ConnectorEdit(started: start.draft))
  }

  private var draft: ConnectorDraft { edit.draft(editing: editing) }

  private func binding<Value>(_ path: WritableKeyPath<ConnectorDraft, Value>) -> Binding<Value> {
    Binding(
      get: { draft[keyPath: path] },
      set: { value in edit.change(editing: editing) { $0[keyPath: path] = value } })
  }

  private func shown(_ text: String?) -> String? { attempted ? text : nil }

  var body: some View {
    let draft = draft
    let problems = draft.problems
    let changed = edit.changedElsewhere(editing: editing, saving: busy)
    NavigationStack {
      GroupedSections {
        if let intro {
          Section { Text(verbatim: intro) }
        }
        if changed {
          Section {
            Text(verbatim: l.shared("settings.extensions.connector.changed"))
            Button(l.shared("settings.extensions.connector.reload")) { edit.reload() }
          }
        }
        Section {
          field(
            "settings.extensions.connector.name", text: binding(\.name),
            prompt: l.shared("common.example", "github"),
            error: shown(problems.name.map { l.shared("settings.extensions.connector.\($0.rawValue)") }), code: true)
          LabeledPicker(selection: binding(\.type)) {
            Text(verbatim: l.shared("settings.extensions.connector.type.local")).tag(ConnectorDraft.ServerType.local)
            Text(verbatim: l.shared("settings.extensions.connector.type.remote")).tag(ConnectorDraft.ServerType.remote)
          } label: {
            Text(verbatim: l.shared("settings.extensions.connector.type"))
          }
          field(
            "settings.extensions.connector.description", text: binding(\.description),
            prompt: l.shared("settings.extensions.connector.descriptionPlaceholder"), error: nil, code: false)
        } footer: {
          Text(verbatim: l.shared("settings.extensions.connector.nameDescription"))
        }
        if draft.type == .local {
          localSections(problems)
        } else {
          remoteSections(problems)
        }
        ConnectorEntrySections(
          header: draft.type == .remote, entries: binding(\.entries),
          problems: attempted ? problems.entries : [])
      }
      .disabled(busy)
      .navigationTitle(
        Text(
          verbatim: l.shared(
            editing == nil ? "settings.extensions.connector.newTitle" : "settings.extensions.connector.editTitle"))
      )
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("common.cancel"), action: onClose).disabled(busy)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(action: save) {
            Text(
              verbatim: l.shared(editing == nil ? "settings.extensions.connector.create" : "common.save")
            )
            .pendingLabel(busy)
          }
          .disabled(changed || busy)
        }
      }
    }
    .interactiveDismissDisabled(busy)
    .onChange(of: changed) { _, now in
      if now { AccessibilityNotification.Announcement(l.shared("settings.extensions.connector.changed")).post() }
    }
    .dialogFailure($failure)
  }

  @ViewBuilder
  private func localSections(_ problems: ConnectorDraft.Problems) -> some View {
    Section {
      field(
        "settings.extensions.connector.command", text: binding(\.command), prompt: l.shared("common.example", "npx"),
        error: shown(problems.commandMissing ? l.shared("settings.extensions.connector.commandRequired") : nil),
        code: true)
      LabelledField(title: l.shared("settings.extensions.connector.args")) {
        TextField(
          l.shared("settings.extensions.connector.args"), text: binding(\.args),
          prompt: Text(verbatim: l.shared("common.example", "-y")), axis: .vertical
        )
        .lineLimit(3...8)
        .font(.body.monospaced())
        .environment(\.layoutDirection, .leftToRight)
        .fieldName(l.shared("settings.extensions.connector.args"))
        .plainTextInput()
      }
    } footer: {
      Text(verbatim: l.shared("settings.extensions.connector.argsDescription"))
    }
    Section {
      PathField(
        label: l.shared("settings.extensions.connector.cwd"), text: binding(\.cwd),
        prompt: l.shared("settings.extensions.connector.cwdPlaceholder"), isReadOnly: busy)
      NavigationLink {
        DirectoryBrowser(client: client, start: draft.cwd.isEmpty ? "~" : draft.cwd) { path in
          edit.change(editing: editing) { $0.cwd = path }
        }
      } label: {
        Text(verbatim: l.shared("common.browse"))
      }
    } header: {
      Text(verbatim: l.shared("settings.extensions.connector.cwd"))
    } footer: {
      Text(verbatim: cwdNote)
    }
  }

  /// The agents that start a server in the working directory, by name in the daemon's order, and that the others leave
  /// the connector out.
  private var cwdNote: String {
    let starting = ConnectorWords.cwdAgents(client.store.providers)
    guard !starting.isEmpty else { return l.shared("settings.extensions.connector.cwdNoteNone") }
    return l.shared(
      "settings.extensions.connector.cwdNote",
      l.phrases(starting.map { l.providerLabel($0, client.store.providers) }))
  }

  @ViewBuilder
  private func remoteSections(_ problems: ConnectorDraft.Problems) -> some View {
    Section {
      field(
        "settings.extensions.connector.url", text: binding(\.url),
        prompt: l.shared("settings.extensions.connector.urlPlaceholder"),
        error: shown(problems.urlInvalid ? l.shared("settings.extensions.connector.urlInvalid") : nil), code: true)
      LabeledPicker(selection: binding(\.transport)) {
        ForEach(ConnectorDraft.Transport.allCases, id: \.self) { transport in
          Text(verbatim: l.shared(transport.labelKey)).tag(transport)
        }
      } label: {
        Text(verbatim: l.shared("settings.extensions.connector.transport"))
      }
    }
    let sse = draft.transport != .streamableHttp
    Section {
      Toggle(
        isOn: Binding(
          get: { draft.signsInWithOAuth }, set: { on in edit.change(editing: editing) { $0.oauth = on } })
      ) {
        Text(verbatim: l.shared("settings.extensions.connector.oauth.title"))
      }
      .disabled(sse)
      if draft.signsInWithOAuth {
        field(
          "settings.extensions.connector.oauth.clientId", text: binding(\.clientId),
          prompt: l.shared("settings.extensions.connector.oauth.clientIdPlaceholder"), error: nil, code: true)
        if !draft.clientId.isEmpty {
          SecretValue(
            label: l.shared("settings.extensions.connector.oauth.clientSecret"),
            valueLabel: l.shared("settings.extensions.connector.oauth.clientSecret"),
            newValueLabel: l.shared("settings.extensions.connector.oauth.newClientSecret"),
            entry: binding(\.clientSecret))
        }
      }
    } footer: {
      VStack(alignment: .leading, spacing: 4) {
        Text(
          verbatim: sse
            ? l.shared("settings.extensions.connector.oauth.sseUnavailable")
            : draft.signsInWithOAuth
              ? l.app("settings.extensions.connector.oauth.descriptionOnApp")
              : l.shared("settings.extensions.connector.oauth.description.off"))
        if draft.signsInWithOAuth {
          Text(verbatim: l.shared("settings.extensions.connector.oauth.clientIdDescription"))
        }
      }
    }
  }

  private func field(_ key: String, text: Binding<String>, prompt: String, error: String?, code: Bool) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      LabeledContent {
        if code {
          TextField(l.shared(key), text: text, prompt: Text(verbatim: prompt))
            .multilineTextAlignment(.trailing)
            .font(.body.monospaced())
            .environment(\.layoutDirection, .leftToRight)
            .fieldName(l.shared(key))
            .plainTextInput()
        } else {
          TextField(l.shared(key), text: text, prompt: Text(verbatim: prompt))
            .multilineTextAlignment(.trailing)
            .fieldName(l.shared(key))
        }
      } label: {
        // The field names itself (`fieldName`), so the label drawn beside it is not read again.
        Text(verbatim: l.shared(key)).accessibilityHidden(true)
      }
      if let error { FormError(text: error) }
    }
  }

  private func save() {
    attempted = true
    guard !busy, let body = edit.save(editing: editing) else { return }
    busy = true
    Task {
      do {
        let reply = try await client.request(body)
        busy = false
        if case .connectorCreated(let created) = reply { onSaved(created.extension) } else { onSaved(nil) }
      } catch {
        busy = false
        // The edits stay when the connector changed meanwhile; the sheet says so and offers to reload it.
        if ConnectorEdit.isChangedElsewhere(error as? RequestError ?? .connectionLost) {
          edit.refused = true
        } else {
          failure = l.failure(
            error,
            title: l.shared(
              editing == nil
                ? "settings.extensions.connector.createFailedTitle" : "settings.extensions.connector.saveFailedTitle"))
        }
      }
    }
  }
}

/// The environment variables or request headers, each a group of its own (its name, how its value is kept, the value,
/// and Remove), with Add under them; at the foot of the first group, when to pick each kind of value, as the desktop's
/// "?" beside the section's title says (`ValuesHelpBody`), and for headers that a value is sent exactly as typed.
private struct ConnectorEntrySections: View {
  /// Request headers (true) or environment variables.
  var header: Bool
  @Binding var entries: [ConnectorEntry]
  var problems: [ConnectorDraft.EntryProblem?]
  @Environment(\.localizer) private var l

  /// When to pick each kind of value, led for headers by how a header's value is sent.
  private var valuesHelp: some View {
    VStack(alignment: .leading, spacing: 8) {
      if header {
        Text(
          verbatim: l.shared(
            "settings.extensions.connector.headersNote", l.isolated("Bearer <token>"), l.isolated("Authorization")))
      }
      ForEach(["plain", "env", "secret"], id: \.self) { kind in
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: l.shared("settings.extensions.connector.kind.\(kind)")).fontWeight(.semibold)
          Text(verbatim: kindNote(kind))
        }
        .accessibilityElement(children: .combine)
      }
    }
  }

  /// The line that says when to pick the kind of value `kind`.
  private func kindNote(_ kind: String) -> String {
    guard kind == "env" else { return l.shared("settings.extensions.connector.kind.\(kind).description") }
    return l.shared(
      "settings.extensions.connector.kind.env.description", l.isolated("${NAME}"),
      l.isolated(header ? "Bearer ${API_TOKEN}" : "${LOG_LEVEL}"))
  }

  var body: some View {
    Section {
      if entries.isEmpty {
        Text(
          verbatim: l.shared(
            header ? "settings.extensions.connector.headersEmpty" : "settings.extensions.connector.envEmpty")
        )
        .foregroundStyle(.secondary)
      }
    } header: {
      Text(verbatim: l.shared(header ? "settings.extensions.connector.headers" : "settings.extensions.connector.env"))
    } footer: {
      valuesHelp
    }
    ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
      let number = l.number(index + 1)
      Section {
        VStack(alignment: .leading, spacing: 4) {
          LabeledContent {
            TextField(
              l.shared("settings.extensions.connector.entry.name"), text: entryBinding(entry.id, \.name),
              prompt: Text(verbatim: l.shared("common.example", header ? "Accept" : "LOG_LEVEL"))
            )
            .multilineTextAlignment(.trailing)
            .font(.body.monospaced())
            .environment(\.layoutDirection, .leftToRight)
            .fieldName(l.shared("settings.extensions.connector.entry.name"))
            .plainTextInput()
          } label: {
            Text(verbatim: l.shared("settings.extensions.connector.entry.name")).accessibilityHidden(true)
          }
          if let problem = problems.indices.contains(index) ? problems[index] : nil {
            FormError(text: problemText(problem))
          }
        }
        LabeledPicker(
          selection: Binding(
            get: { entry.kind },
            set: { kind in update(entry.id) { $0.setKind(kind) } })
        ) {
          ForEach(ConnectorValueKind.allCases, id: \.self) { kind in
            Text(verbatim: l.shared(kind.labelKey)).tag(kind)
          }
        } label: {
          Text(verbatim: l.shared("settings.extensions.connector.entry.kind"))
        }
        if entry.kind == .secret {
          SecretValue(
            label: l.shared("settings.extensions.connector.entry.value"),
            valueLabel: l.shared("settings.extensions.connector.secret.value"),
            newValueLabel: l.shared("settings.extensions.connector.secret.newValue"),
            entry: Binding(get: { entry }, set: { changed in update(entry.id) { $0 = changed } }))
        } else {
          LabeledContent {
            TextField(
              l.shared("settings.extensions.connector.entry.value"), text: entryBinding(entry.id, \.text),
              prompt: Text(
                verbatim: l.shared(
                  "common.example", entry.kind == .env ? "${API_TOKEN}" : header ? "application/json" : "info"))
            )
            .multilineTextAlignment(.trailing)
            .font(.body.monospaced())
            .environment(\.layoutDirection, .leftToRight)
            .fieldName(l.shared("settings.extensions.connector.entry.value"))
            .plainTextInput()
          } label: {
            Text(verbatim: l.shared("settings.extensions.connector.entry.value")).accessibilityHidden(true)
          }
        }
        Button(role: .destructive) {
          entries.removeAll { $0.id == entry.id }
          // The pressed button went with its group: VoiceOver moves on to what is still there.
          DispatchQueue.main.async { postLayoutChanged() }
        } label: {
          Label(
            l.shared(
              header
                ? "settings.extensions.connector.entry.removeHeader"
                : "settings.extensions.connector.entry.removeVariable", number),
            systemImage: "trash")
        }
      } header: {
        Text(
          verbatim: l.shared(
            header
              ? "settings.extensions.connector.entry.headerTitle"
              : "settings.extensions.connector.entry.variableTitle",
            number))
      }
    }
    Section {
      Button {
        entries.append(ConnectorEntry())
      } label: {
        Label(
          l.shared(
            header
              ? "settings.extensions.connector.entry.addHeader" : "settings.extensions.connector.entry.addVariable"),
          systemImage: "plus")
      }
    }
  }

  private func update(_ id: String, _ apply: (inout ConnectorEntry) -> Void) {
    guard let index = entries.firstIndex(where: { $0.id == id }) else { return }
    apply(&entries[index])
  }

  private func entryBinding(_ id: String, _ path: WritableKeyPath<ConnectorEntry, String>) -> Binding<String> {
    Binding(
      get: { entries.first { $0.id == id }?[keyPath: path] ?? "" },
      set: { value in update(id) { $0[keyPath: path] = value } })
  }

  private func problemText(_ problem: ConnectorDraft.EntryProblem) -> String {
    switch problem {
    case .nameRequired: l.shared("settings.extensions.connector.entry.nameRequired")
    case .nameRepeated: l.shared("settings.extensions.connector.entry.nameRepeated")
    case .nameInvalid:
      l.shared(
        header
          ? "settings.extensions.connector.entry.headerInvalid"
          : "settings.extensions.connector.entry.variableInvalid")
    }
  }
}

/// A secret's value: one the connector keeps reads as set, with Clear and Replace; Replace gives a field for the new
/// value, with Keep current to leave the stored one. Without one kept (never stored, cleared, or its entry renamed), a
/// field for its value, which left blank makes a secret that is not set. Each of the three buttons goes as it is pressed,
/// so VoiceOver is moved on to the field that takes its place, or back to Replace from Keep current.
private struct SecretValue: View {
  var label: String
  var valueLabel: String
  var newValueLabel: String
  @Binding var entry: ConnectorEntry
  @Environment(\.localizer) private var l
  @AccessibilityFocusState private var focus: Focus?

  private enum Focus: Hashable {
    case field, replace
  }

  var body: some View {
    if entry.holdsStored, !entry.replacing {
      LabeledContent {
        SoftBadge(l.shared("settings.extensions.connector.secret.set"), tint: .green)
      } label: {
        Text(verbatim: label)
      }
      .accessibilityElement(children: .combine)
      HStack {
        Button {
          entry.clear()
          move(to: .field)
        } label: {
          Text(verbatim: l.shared("settings.extensions.connector.secret.clear")).touchTarget()
        }
        Button {
          entry.replace(true)
          move(to: .field)
        } label: {
          Text(verbatim: l.shared("settings.extensions.connector.secret.replace")).touchTarget()
        }
        .accessibilityFocused($focus, equals: .replace)
      }
      .buttonStyle(.bordered)
    } else {
      let held = entry.holdsStored
      LabeledContent {
        SecureField(
          held ? newValueLabel : valueLabel, text: $entry.text,
          prompt: Text(
            verbatim: l.shared(
              held
                ? "settings.extensions.connector.secret.keepsCurrent" : "settings.extensions.connector.secret.notSet"))
        )
        .multilineTextAlignment(.trailing)
        .environment(\.layoutDirection, .leftToRight)
        .fieldName(held ? newValueLabel : valueLabel)
        .accessibilityFocused($focus, equals: .field)
      } label: {
        Text(verbatim: held ? newValueLabel : valueLabel).accessibilityHidden(true)
      }
      if held {
        Button {
          entry.replace(false)
          move(to: .replace)
        } label: {
          Text(verbatim: l.shared("settings.extensions.connector.secret.keep")).touchTarget()
        }
      }
    }
  }

  /// Moves VoiceOver to `target` once it is laid out in place of the pressed button.
  private func move(to target: Focus) {
    DispatchQueue.main.async { focus = target }
  }
}
