import OctoboardClient
import OctoboardProtocol
import SwiftUI

#if canImport(PhotosUI) && canImport(UIKit)
  import PhotosUI
  import UIKit
#endif

/// The dialogs of consoles: create and edit. Deleting one is asked in an alert (`confirmingConsoleDeletion`).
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
    @State private var pickingPhoto = false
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
        }
        Section {
          LockableText(text: $draft.name, locked: busy) { field in
            TextField(
              l.shared("common.name"), text: field,
              prompt: Text(verbatim: l.shared("dialog.console.namePlaceholder"))
            )
            .fieldName(l.shared("common.name"))
          }
        } header: {
          Text(verbatim: l.shared("common.name"))
        } footer: {
          if attempted, ConsoleForm.nameMissing(draft) {
            Text(verbatim: l.shared("dialog.nameRequired")).font(.footnote).foregroundStyle(
              SemanticForeground.fieldError.color)
          }
        }
        // While the request is out the text fields are read-only, keeping their focus; the other controls wait.
        agentsSection.disabled(busy)
        ConsoleAccountsSection(store: store, draft: $draft, read: read).disabled(busy)
        ConsoleAdvancedSection(client: client, store: store, draft: $draft, isDisabled: busy) {
          Section {
            LockableText(text: $draft.instructions, locked: busy) { field in
              MultilineInput(
                name: l.shared("dialog.console.sessionInstructions"), text: field,
                prompt: l.shared("dialog.console.sessionInstructionsPlaceholder"), height: .lines(3...10))
            }
          } header: {
            Text(verbatim: l.shared("dialog.console.sessionInstructions"))
          } footer: {
            Text(verbatim: l.shared("dialog.console.sessionInstructionsPrecedenceNote"))
          }
        }
      }
      .scrollEdgeFade()
      .background(
        ChangedElsewhereNote(labels: EditedFieldLabels(l: l, providers: store.providers).console(followed.said))
      )
      .navigationTitle(l.shared(editing == nil ? "dialog.console.new" : "dialog.console.edit"))
      .navigationBarTitleDisplayModeInline()
      .loadingToast(busy ? l.shared("common.loading") : nil)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          CloseButton(title: l.shared("common.cancel")) { sheets?.dismiss() }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(action: submit) {
            Text(verbatim: l.shared(editing == nil ? "common.create" : "common.save"))
          }
          .disabled(isDecoding)
          .disabled(busy)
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
    #if canImport(PhotosUI) && canImport(UIKit)
      Group {
        if draft.icon != nil {
          Menu {
            Button(l.shared("dialog.console.avatarReplace"), lucide: .imageUp) { pickingPhoto = true }
            Button(l.shared("dialog.console.avatarRemove"), lucide: .x, role: .destructive) {
              draft.icon = nil
            }
            .tint(.red)
          } label: {
            avatarLabel
          }
        } else {
          Button {
            pickingPhoto = true
          } label: {
            avatarLabel
          }
        }
      }
      .disabled(decoding)
      .photosPicker(isPresented: $pickingPhoto, selection: $photo, matching: .images)
      .onChange(of: photo) { _, item in
        guard let item else { return }
        Task { await choose(item) }
      }
    #else
      avatarPreview
    #endif
  }

  private var avatarLabel: some View {
    HStack(spacing: 12) {
      avatarPreview.accessibilityHidden(true)
      Text(verbatim: l.shared(draft.icon == nil ? "dialog.console.avatarChoose" : "dialog.console.avatarReplace"))
      Spacer()
      if draft.icon != nil {
        PickerIndicator(size: 20)
      }
    }
    .contentShape(Rectangle())
  }

  private var avatarPreview: some View {
    ConsoleTile(
      icon: draft.icon, name: draft.name, side: 44, radius: 10, font: .title3.weight(.semibold), gradient: true)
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
      LabeledPicker(selection: projectAgentBinding) {
        AgentBadgeLabel(
          agent: draft.defaultAgent, providers: store.providers,
          inheritance: l.shared("dialog.console.projectAgentSame")
        ).option(l).tag("")
        ForEach(projectChoices) { choice in
          AgentBadgeLabel(agent: choice.id, providers: store.providers).option(l).tag(choice.id)
        }
      } label: {
        Text(verbatim: l.shared("dialog.console.defaultAgentProject"))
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
}

extension View {
  /// Asks for the word to be typed before the console `asked` is deleted, which the daemon refuses while a session of
  /// it runs. The answer closes the question, and a refusal is said in the app's error alert.
  func confirmingConsoleDeletion(
    _ asked: Binding<ControlOutput.Console?>, client: DeviceClient, navigation: Binding<NavigationState>
  ) -> some View {
    modifier(ConsoleDeletion(asked: asked, client: client, navigation: navigation))
  }
}

private struct ConsoleDeletion: ViewModifier {
  @Binding var asked: ControlOutput.Console?
  let client: DeviceClient
  @Binding var navigation: NavigationState
  @Environment(\.localizer) private var l
  /// The console last asked about, which the alert still names as it closes.
  @State private var shown: ControlOutput.Console?

  func body(content: Content) -> some View {
    let console = asked ?? shown
    content
      .typeToConfirmDeletion(
        isPresented: Binding(
          get: { asked.map { client.store.consoles[$0.id] != nil } ?? false }, set: { if !$0 { asked = nil } }),
        title: l.shared("dialog.deleteConsole.title"), confirmLabel: l.shared("common.delete"),
        message: l.shared("dialog.deleteConsole.subject", l.isolated(console?.name ?? "")) + "\n\n"
          + l.shared("dialog.deleteConsole.message")
      ) {
        if let console { delete(console) }
      }
      .onChange(of: asked) { _, now in if let now { shown = now } }
  }

  private func delete(_ console: ControlOutput.Console) {
    Task {
      await ConfirmedActions.of(client).run(.deleteConsole(console.id)) {
        let deleted = await client.performAndWait(
          .deleteConsole(.init(console: console.id)), failureTitle: l.shared("dialog.deleteConsole.failedTitle"),
          keepTitle: true)
        if deleted, navigation.archive == .console(console.id) { navigation.archive = nil }
      }
    }
  }
}
