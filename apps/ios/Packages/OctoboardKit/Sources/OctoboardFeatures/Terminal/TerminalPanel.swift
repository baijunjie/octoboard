import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The content of a project's Terminal panel (`docs/product/terminal-panel.md`): its shell terminals in a menu, oldest
/// first, with the current shell's actions beside the picker and the shown terminal's screen
/// under them, drawn by the same terminal view as a session's.
struct TerminalPanel: View {
  let client: DeviceClient
  var project: String
  @Environment(\.panelHasNavigationBar) private var inNavigation
  @Environment(\.panelModels) private var panelModels
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets

  #if os(iOS)
    @Environment(\.verticalSizeClass) private var verticalSizeClass
  #endif
  @State private var rowHeight = touchTargetSide
  /// The terminal to ask about closing, one whose shell runs something.
  @State private var closing: ControlOutput.ShellTerminal?

  var body: some View {
    let model = panelModels?.model("terminal:\(project)") { TerminalPanelModel() } ?? TerminalPanelModel()
    let terminals = ShellTabs.terminals(of: project, in: client.store)
    let shownID = ShellTabs.shown(terminals, remembered: model.shown)
    VStack(spacing: 0) {
      if let shown = terminals.first(where: { $0.id == shownID }) {
        // Only the selector belongs to the grouped list. The terminal keeps its own scrolling and input gestures.
        List {
          Section {
            HStack(spacing: 0) {
              ShellPicker(
                terminals: terminals, shown: shown, windows: client.store.hostPaths.windows,
                selection: Binding(get: { shown.id }, set: { model.shown = $0 })
              )
              if !inNavigation { newTerminal(model).buttonStyle(.borderless) }
              terminalActions(model, shown: shown, terminals: terminals)
            }
            .padding(.trailing, 6)
            .onGeometryChange(for: CGFloat.self) {
              $0.size.height
            } action: {
              rowHeight = $0
            }
            .listRowInsets(EdgeInsets())
          }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(12)
        .contentMargins(.top, 12, for: .scrollContent)
        .scrollDisabled(true)
        .frame(height: rowHeight + 12)
        #if os(iOS)
          // Leave the group visible below the picker, with room for two terminal lines above a landscape keyboard.
          .padding(.bottom, verticalSizeClass == .compact ? 4 : 12)
        #endif
        // Keyed by terminal, so a tab switch is one area leaving its stream and another coming to the next one's.
        ShellTerminalArea(client: client, terminal: shown)
          .id(shown.id)
      } else if model.starting {
        LoadingIndicator(l.shared("shellTerminal.starting"))
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        EmptyStateView(
          lucide: .squareTerminal, title: Text(verbatim: l.shared("shellTerminal.none")),
          message: Text(verbatim: l.shared("shellTerminal.none.description"))
        ) {
          EmptyStateActionButton(action: { start(model) }) {
            Label(l.shared("shellTerminal.new"), lucide: .plus)
          }
        }
      }
    }
    .groupedPageBackground()
    .toolbar {
      if inNavigation {
        ToolbarItem(placement: .topBarTrailingCompat) {
          newTerminal(model)
        }
      }
    }
  }

  private func newTerminal(_ model: TerminalPanelModel) -> some View {
    Button {
      start(model)
    } label: {
      if inNavigation {
        LucideIcon.plus.actionIcon(size: 22)
      } else {
        ListActionIcon(lucide: .plus)
      }
    }
    .disabled(model.starting)
    .accessibilityLabel(l.shared("shellTerminal.new"))
  }

  private func terminalActions(
    _ model: TerminalPanelModel, shown: ControlOutput.ShellTerminal, terminals: [ControlOutput.ShellTerminal]
  ) -> some View {
    let windows = client.store.hostPaths.windows
    return Menu {
      Button(l.shared("shellTerminal.rename"), lucide: .pencil) { rename(shown, windows: windows) }
      Button(l.shared("shellTerminal.close"), lucide: .x, role: .destructive) {
        if ShellTabs.closeAsks(shown) {
          closing = shown
        } else {
          close(shown, model: model, terminals: terminals, confirmed: false)
        }
      }
      .tint(.red)
      .disabled(model.closing.contains(shown.id))
    } label: {
      ListActionIcon.more
    }
    .buttonStyle(.borderless)
    .accessibilityLabel(l.shared("shellTerminal.actions", l.isolated(ShellTabs.title(shown, windows: windows))))
    .confirmationDialog(
      l.shared("shellTerminal.closeBusy.title"), isPresented: $closing.presentingQuestion(about: shown, by: \.id),
      titleVisibility: .visible, presenting: closing
    ) { terminal in
      Button(l.shared("shellTerminal.close"), role: .destructive) {
        close(terminal, model: model, terminals: terminals, confirmed: true)
      }
      Button(l.shared("common.cancel"), role: .cancel) {}
    } message: { terminal in
      Text(
        verbatim: l.shared("shellTerminal.closeBusy.subject", l.isolated(ShellTabs.title(terminal, windows: windows)))
          + "\n\n" + l.shared("shellTerminal.closeBusy.message"))
    }
    .countedAsQuestion(closing?.id == shown.id)
    // The question goes with the terminal it is about, rather than coming back when that is shown again.
    .onChange(of: shown.id) { closing = nil }
  }

  /// Starts a shell in the project's directory, or in the worktree the Files panel's Git mode shows; the new terminal
  /// becomes the shown tab.
  private func start(_ model: TerminalPanelModel) {
    guard !model.starting else { return }
    let files: FilesModel? = panelModels?.existing("files:\(project)")
    let worktree = ShellTabs.startWorktree(gitMode: files?.mode == .git, scope: files?.git.scope)
    let title = l.shared("shellTerminal.newFailedTitle")
    Task {
      if let refusal = await model.start(project: project, worktree: worktree, client: client) {
        client.report(refusal, title: title)
      }
    }
  }

  /// Closes `terminal`. `confirmed`: it went through its confirmation, whose failure keeps the title naming that step.
  private func close(
    _ terminal: ControlOutput.ShellTerminal, model: TerminalPanelModel, terminals: [ControlOutput.ShellTerminal],
    confirmed: Bool
  ) {
    let failureTitle = l.shared("shellTerminal.closeFailedTitle")
    Task {
      await model.close(terminal.id, among: terminals) {
        await client.performAndWait(
          .closeShellTerminal(.init(shellTerminal: terminal.id)), failureTitle: failureTitle, keepTitle: confirmed)
      }
    }
  }

  private func rename(_ terminal: ControlOutput.ShellTerminal, windows: Bool) {
    sheets?.present(
      SheetRoute(id: "rename-shell-\(terminal.id)") {
        RenameShellDialog(client: client, terminal: terminal)
      })
  }
}

/// Keep all terminal names available without introducing a horizontal scroll gesture above the terminal.
private struct ShellPicker: View {
  let terminals: [ControlOutput.ShellTerminal]
  let shown: ControlOutput.ShellTerminal
  let windows: Bool
  @Binding var selection: String
  @Environment(\.localizer) private var l

  var body: some View {
    let title = l.shared("shellTerminal.tabs")
    let count = "(\(l.number(terminals.count)))"
    LabeledPicker(selection: $selection) {
      ForEach(terminals, id: \.id) { terminal in
        Text(verbatim: name(terminal))
          .tag(terminal.id)
      }
    } label: {
      HStack(spacing: 4) {
        Text(verbatim: title)
        Text(verbatim: count).foregroundStyle(Color.secondary)
      }
    }
    .accessibilityLabel("\(title) \(count)")
    .accessibilityValue(name(shown))
    .accessibilityIdentifier("shell-terminal-menu")
  }

  private func name(_ terminal: ControlOutput.ShellTerminal) -> String {
    let title = ShellTabs.title(terminal, windows: windows)
    return terminal.state == .exited ? l.shared("shellTerminal.tab.exited", l.isolated(title)) : title
  }
}

/// The area under the picker: the shown terminal's screen. A running shell's is live; an exited one's stream sends its
/// last screen and closes, read-only.
private struct ShellTerminalArea: View {
  let client: DeviceClient
  var terminal: ControlOutput.ShellTerminal
  @State private var terminalFocused = false
  @Environment(\.localizer) private var l

  var body: some View {
    let stream = DeviceTerminals.of(client).stream(terminal.id)
    let running = terminal.state == .running
    TerminalScreen(
      client: client, stream: stream, name: terminal.title,
      cover: terminal.holderLink == .pending ? .holderPending : .loading(l.shared("terminal.loading")),
      terminalFocused: $terminalFocused
    )
    .modifier(SoftwareKeyboardVisibility())
    .onAppear {
      stream.viewAppeared()
      follow(stream, userInitiated: true)
    }
    .onDisappear { stream.viewDisappeared() }
    // The shell starting or ending is not the person turning to the terminal: only the area appearing is.
    .onChange(of: running) { follow(stream, userInitiated: false) }
    .onChange(of: terminal.holderLink == .pending) { stream.setHeld(terminal.holderLink == .pending) }
  }

  private func follow(_ stream: TerminalStream, userInitiated: Bool) {
    stream.setHeld(terminal.holderLink == .pending)
    stream.setShellRunning(terminal.state == .running)
    if stream.phase == .idle || (stream.phase == .closed && stream.live) {
      stream.attach(userInitiated: userInitiated)
    }
  }
}

/// Rename terminal: a Name field holding the full current title; a blank name is refused.
private struct RenameShellDialog: View {
  let client: DeviceClient
  let terminal: ControlOutput.ShellTerminal
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @State private var name: String
  @State private var busy = false
  @State private var showsRequired = false
  @State private var failure: DialogFailure?
  @FocusState private var nameFocused: Bool

  init(client: DeviceClient, terminal: ControlOutput.ShellTerminal) {
    self.client = client
    self.terminal = terminal
    _name = State(initialValue: terminal.title)
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          LockableText(text: $name, locked: busy) { field in
            TextField(
              l.shared("shellTerminal.renameDialog.field"), text: field,
              prompt: Text(verbatim: l.shared("shellTerminal.renameDialog.namePlaceholder"))
            )
            .fieldName(l.shared("shellTerminal.renameDialog.field"))
            .focused($nameFocused)
            .submitLabel(.done)
            .onSubmit(save)
          }
        } header: {
          Text(verbatim: l.shared("shellTerminal.renameDialog.field"))
        } footer: {
          if showsRequired {
            Text(verbatim: l.shared("shellTerminal.renameDialog.required")).foregroundStyle(
              SemanticForeground.fieldError.color)
          }
        }
      }
      .scrollEdgeFade()
      .onAppear { nameFocused = true }
      .navigationTitle(l.shared("shellTerminal.renameDialog.title"))
      .navigationBarTitleDisplayModeInline()
      .loadingToast(busy ? l.shared("common.loading") : nil)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          CloseButton(title: l.shared("common.cancel")) { sheets?.dismiss() }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(action: save) { Text(verbatim: l.shared("common.save")) }
            .disabled(busy)
        }
      }
    }
    .dialogFailure($failure)
  }

  private func save() {
    guard !busy else { return }
    guard let title = ShellTabs.renamed(name) else {
      showsRequired = true
      return
    }
    busy = true
    Task {
      let reply = await client.submit(
        .renameShellTerminal(.init(shellTerminal: terminal.id, title: title)),
        title: l.shared("shellTerminal.renameDialog.failedTitle"), localizer: l, failure: $failure)
      busy = false
      if reply != nil { sheets?.dismiss() }
    }
  }
}
