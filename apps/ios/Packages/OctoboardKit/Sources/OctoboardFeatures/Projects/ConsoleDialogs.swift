import OctoboardClient
import OctoboardProtocol
import SwiftUI

#if canImport(PhotosUI) && canImport(UIKit)
  import PhotosUI
  import UIKit
#endif

/// The dialogs of consoles: create, edit and delete.
enum ConsoleDialogs {
  /// The dialog that creates a console; the console it creates becomes the one shown.
  @MainActor
  static func newConsole(client: DeviceClient, navigation: Binding<NavigationState>) -> SheetRoute {
    SheetRoute(id: "new-console") { ConsoleDialog(client: client, navigation: navigation, editing: nil) }
  }

  /// The dialog that edits `console`.
  @MainActor
  static func edit(client: DeviceClient, console: ControlOutput.Console, navigation: Binding<NavigationState>)
    -> SheetRoute
  {
    SheetRoute(id: "edit-console") { ConsoleDialog(client: client, navigation: navigation, editing: console) }
  }

  /// The confirmation that deletes `console`, typed to confirm.
  @MainActor
  static func delete(client: DeviceClient, console: ControlOutput.Console, navigation: Binding<NavigationState>)
    -> SheetRoute
  {
    SheetRoute(id: "delete-console") { DeleteConsoleDialog(client: client, console: console, navigation: navigation) }
  }
}

/// The create and edit dialog of a console ("Consoles" in `docs/product/consoles.md`): name, avatar, the agent of its
/// console sessions and of its project sessions, each agent's account, the launch settings of its console sessions and
/// project sessions, and the instructions its console sessions are given.
struct ConsoleDialog: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  let editing: ControlOutput.Console?

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @State private var draft: ConsoleDraft
  @State private var read: ConsoleDraft
  @State private var versions: [String: Int]
  @State private var attempted = false
  @State private var busy = false
  @State private var failure: DialogFailure?
  @State private var followed = EditFollowState()
  #if canImport(PhotosUI) && canImport(UIKit)
    @State private var photo: PhotosPickerItem?
    @State private var decoding = false
  #endif

  init(client: DeviceClient, navigation: Binding<NavigationState>, editing: ControlOutput.Console?) {
    self.client = client
    _navigation = navigation
    self.editing = editing
    var initial = editing.map(ConsoleDraft.init(editing:)) ?? ConsoleDraft()
    if editing == nil {
      // A new console opens on the first registered agent that may be picked, so it never starts on an entry the
      // picker would refuse.
      let store = client.store
      initial.defaultAgent = DialogAgents.selectable(
        providers: store.providers, added: store.settings?.addedAgents, availability: store.agentAvailability,
        wanted: store.providers.first?.id ?? "")
    }
    _draft = State(initialValue: initial)
    _read = State(initialValue: initial)
    _versions = State(initialValue: editing?.versions ?? [:])
  }

  private var store: DeviceStore { client.store }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          avatarRow.disabled(busy)
          LockableText(text: $draft.name, locked: busy) { field in
            TextField(
              l.shared("common.name"), text: field,
              prompt: Text(verbatim: l.shared("dialog.console.nameExample"))
            )
            .fieldName(l.shared("common.name"))
          }
          if attempted, ConsoleForm.nameMissing(draft) {
            Text(verbatim: l.shared("dialog.nameRequired")).font(.footnote).foregroundStyle(.red)
          }
        }
        // While the request is out the text fields are read-only, keeping their focus; the other controls wait.
        agentsSection.disabled(busy)
        ConsoleAccountsSection(store: store, draft: $draft, read: read).disabled(busy)
        ConsoleAdvancedSection(client: client, store: store, draft: $draft, isDisabled: busy) {
          VStack(alignment: .leading, spacing: 4) {
            LockableText(text: $draft.instructions, locked: busy) { field in
              TextField(
                l.shared("dialog.console.sessionInstructions"), text: field,
                prompt: Text(verbatim: l.shared("dialog.console.sessionInstructionsPlaceholder")), axis: .vertical
              )
              .fieldName(l.shared("dialog.console.sessionInstructions"))
              .lineLimit(3...10)
            }
            Text(verbatim: l.shared("dialog.console.sessionInstructionsPrecedenceNote"))
              .font(.footnote).foregroundStyle(.secondary)
          }
        }
      }
      .background(
        ChangedElsewhereNote(labels: EditedFieldLabels(l: l, providers: store.providers).console(followed.said))
      )
      .navigationTitle(l.shared(editing == nil ? "dialog.console.new" : "dialog.console.edit"))
      #if canImport(UIKit)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("common.cancel")) { sheets?.dismiss() }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(action: submit) {
            Text(verbatim: l.shared(editing == nil ? "common.create" : "common.save")).pendingLabel(busy)
          }
          .disabled(isDecoding)
        }
      }
    }
    .dialogFailure($failure)
    .onChange(of: editing.flatMap { client.store.consoles[$0.id] }) { _, stored in
      guard let stored else { return }
      let fields = ConsoleForm.follow(&draft, read: &read, versions: &versions, stored: stored)
      followed.followed(fields, busy: busy, versions: stored.versions)
    }
  }

  private var isDecoding: Bool {
    #if canImport(PhotosUI) && canImport(UIKit)
      decoding
    #else
      false
    #endif
  }

  // MARK: Sections

  @ViewBuilder
  private var avatarRow: some View {
    HStack(spacing: 12) {
      avatarPreview
      VStack(alignment: .leading, spacing: 4) {
        #if canImport(PhotosUI) && canImport(UIKit)
          PhotosPicker(
            selection: $photo, matching: .images,
            label: {
              Text(
                verbatim: l.shared(draft.icon == nil ? "dialog.console.avatarChoose" : "dialog.console.avatarReplace"))
            }
          )
          .onChange(of: photo) { _, item in
            guard let item else { return }
            Task { await choose(item) }
          }
        #endif
        if draft.icon != nil {
          Button(role: .destructive) {
            draft.icon = nil
          } label: {
            Text(verbatim: l.shared("dialog.console.avatarRemove"))
          }
          .buttonStyle(.borderless)
        }
      }
    }
  }

  @ViewBuilder
  private var avatarPreview: some View {
    #if canImport(UIKit)
      if let icon = draft.icon, let image = Self.image(fromDataURL: icon) {
        Image(uiImage: image).resizable().scaledToFill().frame(width: 44, height: 44)
          .clipShape(RoundedRectangle(cornerRadius: 10))
      } else {
        placeholderAvatar
      }
    #else
      placeholderAvatar
    #endif
  }

  private var placeholderAvatar: some View {
    Text(verbatim: draft.name.first.map { String($0).uppercased() } ?? "")
      .font(.title3.weight(.semibold))
      .foregroundStyle(.white)
      .frame(width: 44, height: 44)
      .background(Color.accentColor.gradient, in: RoundedRectangle(cornerRadius: 10))
  }

  private var agentsSection: some View {
    let added = store.settings?.addedAgents
    let consoleChoices = DialogAgents.choices(
      providers: store.providers, added: added, availability: store.agentAvailability, held: draft.defaultAgent)
    let projectChoices = DialogAgents.choices(
      providers: store.providers, added: added, availability: store.agentAvailability,
      held: draft.projectAgent.agentID)
    return Section {
      AgentPicker(
        title: l.shared("dialog.console.defaultAgentConsole"), choices: consoleChoices, providers: store.providers,
        selection: $draft.defaultAgent, extra: { EmptyView() })
      Picker(l.shared("dialog.console.defaultAgentProject"), selection: projectAgentBinding) {
        Text(
          verbatim:
            "\(l.shared("dialog.console.projectAgentSame")) · \(l.isolated(store.provider(draft.defaultAgent)?.label ?? draft.defaultAgent))"
        ).tag("")
        ForEach(projectChoices) { choice in
          Text(verbatim: store.provider(choice.id)?.label ?? choice.id).tag(choice.id)
        }
      }
    } header: {
      Text(verbatim: l.shared("dialog.console.defaultAgent"))
    } footer: {
      Text(verbatim: l.shared("dialog.console.defaultAgentNote"))
    }
  }

  private var projectAgentBinding: Binding<String> {
    Binding(
      get: { draft.projectAgent.agentID ?? "" },
      set: { draft.projectAgent = $0.isEmpty ? .sameAsConsoleSessions : .agent($0) })
  }

  // MARK: Actions

  private func submit() {
    guard !busy else { return }
    attempted = true
    guard !ConsoleForm.nameMissing(draft) else { return }
    let body: ControlInput.RequestBody
    if let editing {
      guard
        let update = ConsoleForm.updateRequest(draft, read: read, console: editing.id, versions: versions)
      else {
        sheets?.dismiss()
        return
      }
      body = update
    } else {
      body = ConsoleForm.createRequest(draft)
    }
    let before = Set(store.consoles.keys)
    busy = true
    Task {
      let reply = await client.submit(
        body, title: l.shared(editing == nil ? "dialog.console.createFailedTitle" : "dialog.console.saveFailedTitle"),
        localizer: l, failure: $failure,
        onRefusal: { error in
          followed.pending.refused(error, current: editing.flatMap { store.consoles[$0.id] }?.versions)
        })
      busy = false
      guard reply != nil else { return }
      sheets?.dismiss()
      if editing == nil { showCreated(before: before) }
    }
  }

  /// `create_console` is answered with a bare ack, so the console just created is the one that appears in the store
  /// that was not there before; its broadcast can trail the ack by a moment, so it is awaited for a short while.
  private func showCreated(before: Set<String>) {
    let client = client
    var navigation = $navigation
    Task { @MainActor in
      for _ in 0..<40 {
        if let created = client.store.orderedConsoles.first(where: { !before.contains($0.id) }) {
          navigation.wrappedValue.showConsole(created.id, sessions: client.store.sessions)
          return
        }
        try? await Task.sleep(for: .milliseconds(50))
      }
    }
  }

  #if canImport(PhotosUI) && canImport(UIKit)
    /// Reads the picked image into the avatar: the largest centred square of it, scaled to the side the daemon keeps.
    private func choose(_ item: PhotosPickerItem) async {
      decoding = true
      defer {
        decoding = false
        photo = nil
      }
      guard let data = try? await item.loadTransferable(type: Data.self), let png = Self.avatarPNG(data) else {
        failure = DialogFailure(
          title: l.shared("dialog.console.avatarFailedTitle"), message: l.shared("dialog.console.avatarUnreadable"))
        return
      }
      draft.icon = ConsoleForm.avatarURL(png: png)
    }

    static func avatarPNG(_ data: Data) -> Data? {
      guard let image = UIImage(data: data), image.size.width > 0, image.size.height > 0 else { return nil }
      let side = min(image.size.width, image.size.height)
      let target = CGFloat(ConsoleForm.avatarSide)
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1
      let renderer = UIGraphicsImageRenderer(size: CGSize(width: target, height: target), format: format)
      let scale = target / side
      return renderer.pngData { _ in
        image.draw(
          in: CGRect(
            x: -(image.size.width - side) / 2 * scale, y: -(image.size.height - side) / 2 * scale,
            width: image.size.width * scale, height: image.size.height * scale))
      }
    }
  #endif

  #if canImport(UIKit)
    static func image(fromDataURL url: String) -> UIImage? {
      guard let comma = url.firstIndex(of: ","), let data = Data(base64Encoded: String(url[url.index(after: comma)...]))
      else { return nil }
      return UIImage(data: data)
    }
  #endif
}

/// Confirms deleting a console, which the daemon refuses while a session of it runs; typed to confirm.
struct DeleteConsoleDialog: View {
  let client: DeviceClient
  let console: ControlOutput.Console
  @Binding var navigation: NavigationState
  @Environment(\.localizer) private var l
  @State private var failure: DialogFailure?

  var body: some View {
    ConfirmSheet(
      title: l.shared("dialog.deleteConsole.title"),
      subject: l.shared("dialog.deleteConsole.subject", l.isolated(console.name)),
      message: l.shared("dialog.deleteConsole.message"),
      confirmLabel: l.shared("common.delete"), destructive: true,
      typeToConfirm: l.shared("dialog.typeToConfirm.delete"), failure: $failure,
      extra: { EmptyView() },
      onConfirm: {
        let reply = await client.submit(
          .deleteConsole(.init(console: console.id)), title: l.shared("dialog.deleteConsole.failedTitle"),
          localizer: l, failure: $failure)
        guard reply != nil else { return false }
        if navigation.archive == .console(console.id) { navigation.archive = nil }
        return true
      })
  }
}
