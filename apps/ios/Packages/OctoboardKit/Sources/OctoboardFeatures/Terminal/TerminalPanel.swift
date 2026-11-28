import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The content of a project's Terminal panel (`docs/product/terminal-panel.md`): its shell terminals as tabs, oldest
/// first, with New terminal and the shown terminal's actions at the end of the tab row, and the shown terminal's screen
/// under them, drawn by the same terminal view as a session's.
struct TerminalPanel: View {
  let client: DeviceClient
  var project: String
  @Environment(\.panelModels) private var panelModels
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let model = panelModels?.model("terminal:\(project)") { TerminalPanelModel() } ?? TerminalPanelModel()
    let terminals = ShellTabs.terminals(of: project, in: client.store)
    let shownID = ShellTabs.shown(terminals, remembered: model.shown)
    let windows = client.store.hostPaths.windows
    VStack(spacing: 0) {
      HStack(spacing: 4) {
        ScrollViewReader { proxy in
          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
              ForEach(terminals, id: \.id) { terminal in
                ShellTab(
                  terminal: terminal, title: ShellTabs.title(terminal, windows: windows),
                  shown: terminal.id == shownID, closing: model.closing.contains(terminal.id),
                  select: { model.shown = terminal.id },
                  close: { close(terminal, model: model, terminals: terminals) }
                )
                .id(terminal.id)
              }
            }
            .padding(.horizontal, 8)
            // The scroll view takes no touch outside its own height: the strip is the 44 pt its tabs reach over.
            .frame(minHeight: touchTargetSide)
          }
          .onChange(of: shownID) { _, id in
            if let id { withAnimation(reduceMotion ? nil : .default) { proxy.scrollTo(id) } }
          }
        }
        Button {
          start(model)
        } label: {
          Image(systemName: "plus").frame(width: 30, height: 30).touchTarget()
        }
        .disabled(model.starting)
        .accessibilityLabel(l.shared("shellTerminal.new"))
        if let shown = terminals.first(where: { $0.id == shownID }) {
          Menu {
            Button(l.shared("shellTerminal.rename")) { rename(shown, windows: windows) }
            Button(l.shared("shellTerminal.close"), role: .destructive) {
              close(shown, model: model, terminals: terminals)
            }
            .disabled(model.closing.contains(shown.id))
          } label: {
            Image(systemName: "ellipsis").frame(width: 30, height: 30).touchTarget()
          }
          .accessibilityLabel(l.shared("shellTerminal.actions", l.isolated(ShellTabs.title(shown, windows: windows))))
        }
      }
      .padding(.trailing, 6)
      .padding(.vertical, 4)
      Divider()
      if let shown = terminals.first(where: { $0.id == shownID }) {
        // Keyed by terminal, so a tab switch is one area leaving its stream and another coming to the next one's.
        ShellTerminalArea(client: client, terminal: shown)
          .id(shown.id)
      } else if model.starting {
        ProgressView { Text(verbatim: l.shared("shellTerminal.starting")) }
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        ContentUnavailableView {
          Label(l.shared("shellTerminal.none"), systemImage: "apple.terminal")
        } description: {
          Text(verbatim: l.shared("shellTerminal.none.description"))
        } actions: {
          Button(l.shared("shellTerminal.new")) { start(model) }
            .buttonStyle(.borderedProminent)
        }
      }
    }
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

  /// Closes `terminal`, asking first while its shell runs something.
  private func close(
    _ terminal: ControlOutput.ShellTerminal, model: TerminalPanelModel, terminals: [ControlOutput.ShellTerminal]
  ) {
    guard !model.closing.contains(terminal.id) else { return }
    let title = ShellTabs.title(terminal, windows: client.store.hostPaths.windows)
    // `confirmed`: the close went through its confirmation, whose failure keeps the title naming that step.
    let failureTitle = l.shared("shellTerminal.closeFailedTitle")
    let close: (_ confirmed: Bool) async -> Bool = { confirmed in
      await model.close(terminal.id, among: terminals) {
        await client.performAndWait(
          .closeShellTerminal(.init(shellTerminal: terminal.id)), failureTitle: failureTitle, keepTitle: confirmed)
      }
      return true
    }
    guard ShellTabs.closeAsks(terminal) else {
      Task { _ = await close(false) }
      return
    }
    sheets?.present(
      SheetRoute(id: "close-shell-\(terminal.id)") {
        CloseShellConfirmation(title: title, perform: { await close(true) })
      })
  }

  private func rename(_ terminal: ControlOutput.ShellTerminal, windows: Bool) {
    sheets?.present(
      SheetRoute(id: "rename-shell-\(terminal.id)") {
        RenameShellDialog(client: client, terminal: terminal)
      })
  }
}

/// One tab: the terminal's name, "(exited)" once its shell has exited, and its close mark.
private struct ShellTab: View {
  var terminal: ControlOutput.ShellTerminal
  var title: String
  var shown: Bool
  var closing: Bool
  var select: () -> Void
  var close: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let exited = terminal.state == .exited
    let name = exited ? l.shared("shellTerminal.tab.exited", l.isolated(title)) : title
    // No gap between the name and the close mark: each takes its own width of touches, so neither reaches the other.
    HStack(spacing: 0) {
      Button(action: select) {
        Text(verbatim: name)
          .font(.subheadline)
          .lineLimit(1)
          .truncationMode(.tail)
          .frame(maxWidth: 160)
          .padding(.leading, 10)
          .padding(.vertical, 5)
          .touchTarget()
      }
      .buttonStyle(.plain)
      .foregroundStyle(shown ? Color.accentColor : exited ? .secondary : .primary)
      .accessibilityAddTraits(shown ? .isSelected : [])
      Button(action: close) {
        // As wide as a touch, drawn as a small mark; its height reaches over the strip's 44 pt.
        Image(systemName: "xmark").font(.caption2.weight(.semibold)).frame(width: touchTargetSide, height: 24)
          .touchTarget()
      }
      .buttonStyle(.plain)
      .foregroundStyle(.secondary)
      .disabled(closing)
      .accessibilityLabel(l.shared("shellTerminal.close"))
    }
    .background(
      RoundedRectangle(cornerRadius: 7).fill(shown ? Color.accentColor.opacity(0.14) : Color.secondary.opacity(0.08))
    )
    .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(shown ? Color.accentColor.opacity(0.6) : .clear))
    .opacity(closing ? 0.5 : 1)
  }
}

/// The area under the tabs: the shown terminal's screen. A running shell's is live; an exited one's stream sends its
/// last screen and closes, read-only.
private struct ShellTerminalArea: View {
  let client: DeviceClient
  var terminal: ControlOutput.ShellTerminal
  @Environment(\.localizer) private var l

  var body: some View {
    let stream = DeviceTerminals.of(client).stream(terminal.id)
    let running = terminal.state == .running
    TerminalScreen(
      client: client, stream: stream, name: terminal.title,
      cover: terminal.holderLink == .pending ? .holderPending : .loading(l.shared("terminal.loading"))
    )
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
    stream.live = terminal.state == .running
    if stream.phase == .idle || (stream.phase == .closed && stream.live) {
      stream.attach(userInitiated: userInitiated)
    }
  }
}

/// Close terminal for a shell that runs something: says closing ends what runs there.
private struct CloseShellConfirmation: View {
  var title: String
  var perform: () async -> Bool
  @Environment(\.localizer) private var l
  @State private var failure: DialogFailure?

  var body: some View {
    ConfirmSheet(
      title: l.shared("shellTerminal.closeBusy.title"),
      subject: l.shared("shellTerminal.closeBusy.subject", l.isolated(title)),
      message: l.shared("shellTerminal.closeBusy.message"), confirmLabel: l.shared("shellTerminal.close"),
      destructive: true, failure: $failure, extra: { EmptyView() }, onConfirm: perform)
  }
}

/// Rename terminal: a Name field holding the full current title; a blank name is refused.
private struct RenameShellDialog: View {
  let client: DeviceClient
  var terminal: ControlOutput.ShellTerminal
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @State private var name = ""
  @State private var busy = false
  @State private var showsRequired = false

  var body: some View {
    NavigationStack {
      Form {
        Section {
          LockableText(text: $name, locked: busy) { field in
            TextField(l.shared("shellTerminal.renameDialog.field"), text: field)
              .fieldName(l.shared("shellTerminal.renameDialog.field"))
              .onSubmit(save)
          }
        } footer: {
          if showsRequired { Text(verbatim: l.shared("shellTerminal.renameDialog.required")).foregroundStyle(.red) }
        }
      }
      .navigationTitle(l.shared("shellTerminal.renameDialog.title"))
      #if canImport(UIKit)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("common.cancel")) { sheets?.dismiss() }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(action: save) { Text(verbatim: l.shared("common.save")).pendingLabel(busy) }
        }
      }
    }
    .onAppear { name = terminal.title }
  }

  private func save() {
    guard !busy else { return }
    guard let title = ShellTabs.renamed(name) else {
      showsRequired = true
      return
    }
    busy = true
    Task {
      let saved = await client.performAndWait(
        .renameShellTerminal(.init(shellTerminal: terminal.id, title: title)),
        failureTitle: l.shared("shellTerminal.renameDialog.failedTitle"), keepTitle: true)
      busy = false
      if saved { sheets?.dismiss() }
    }
  }
}
