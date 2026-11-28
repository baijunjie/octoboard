import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The actions of the console the sidebar shows, as the console header's menu: add a project, its archive, its
/// settings, its memory (while the memory setting is on) and deleting it.
struct ConsoleMenu: View {
  let client: DeviceClient
  let console: ControlOutput.Console
  @Binding var navigation: NavigationState
  /// The console to ask about deleting (`confirmingConsoleDeletion`).
  @Binding var deleting: ControlOutput.Console?

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets

  private struct ShownItems: Equatable {
    var memory: Bool
    var beingDeleted: Bool
    var language: String
  }

  var body: some View {
    let shown = ShownItems(
      memory: client.store.settings?.memoryEnabled == true,
      beingDeleted: ConfirmedActions.of(client).isRunning(.deleteConsole(console.id)), language: l.language)
    SteadyMenuItems(shown: shown, actions: self) { latest in
      Button {
        latest.value.addProject()
      } label: {
        Label(l.shared("sidebar.console.addProject"), lucide: .folderPlus)
      }
      Button {
        latest.value.openArchive()
      } label: {
        Label(l.shared("sidebar.archive.consoleSessions"), lucide: .archive)
      }
      Divider()
      Button {
        latest.value.edit()
      } label: {
        Label(l.shared("sidebar.console.edit"), lucide: .settings2)
      }
      // Offered only while the memory setting is on.
      if shown.memory {
        Button {
          latest.value.openMemory()
        } label: {
          Label(l.shared("sidebar.console.memory"), lucide: .brain)
        }
      }
      Divider()
      Button(role: .destructive) {
        latest.value.askToDelete()
      } label: {
        Label(l.shared("sidebar.console.delete"), lucide: .trash2)
      }
      .disabled(shown.beingDeleted)
      .tint(.red)
    }
  }

  private func addProject() { sheets?.present(ProjectDialogs.add(client: client, console: console.id)) }
  private func openArchive() { navigation.openArchive(.console(console.id)) }
  private func edit() {
    sheets?.present(ConsoleDialogs.edit(client: client, console: console, navigation: $navigation))
  }
  private func openMemory() { sheets?.present(MemoryDialogs.console(client: client, console: console)) }
  private func askToDelete() { deleting = console }
}
