import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The actions of the workspace the sidebar shows, as the workspace header's menu: add a project, its archive, its
/// settings, its memory (while the memory setting is on) and deleting it.
struct WorkspaceMenu: View {
  let client: DeviceClient
  let workspace: ControlOutput.Workspace
  @Binding var navigation: NavigationState
  /// The workspace to ask about deleting (`confirmingWorkspaceDeletion`).
  @Binding var deleting: ControlOutput.Workspace?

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
      beingDeleted: ConfirmedActions.of(client).isRunning(.deleteWorkspace(workspace.id)), language: l.language)
    SteadyMenuItems(shown: shown, actions: self) { latest in
      Button {
        latest.value.addProject()
      } label: {
        Label(l.shared("sidebar.workspace.addProject"), lucide: .folderPlus)
      }
      Button {
        latest.value.openArchive()
      } label: {
        Label(l.shared("sidebar.archive.hubSessions"), lucide: .archive)
      }
      Divider()
      Button {
        latest.value.edit()
      } label: {
        Label(l.shared("sidebar.workspace.edit"), lucide: .settings2)
      }
      // Offered only while the memory setting is on.
      if shown.memory {
        Button {
          latest.value.openMemory()
        } label: {
          Label(l.shared("sidebar.workspace.memory"), lucide: .brain)
        }
      }
      Divider()
      Button(role: .destructive) {
        latest.value.askToDelete()
      } label: {
        Label(l.shared("sidebar.workspace.delete"), lucide: .trash2)
      }
      .disabled(shown.beingDeleted)
      .tint(.red)
    }
  }

  private func addProject() { sheets?.present(ProjectDialogs.add(client: client, workspace: workspace.id)) }
  private func openArchive() { navigation.openArchive(.workspace(workspace.id)) }
  private func edit() {
    sheets?.present(WorkspaceDialogs.edit(client: client, workspace: workspace, navigation: $navigation))
  }
  private func openMemory() {
    sheets?.present(MemoryDialogs.workspace(client: client, navigation: $navigation, workspace: workspace))
  }
  private func askToDelete() { deleting = workspace }
}
