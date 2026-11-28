import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The actions of the console the sidebar shows, as the console header's menu: add a project, its archive, its
/// settings, its memory (while the memory setting is on) and deleting it.
struct ConsoleMenu: View {
  let client: DeviceClient
  let console: ControlOutput.Console
  @Binding var navigation: NavigationState

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets

  var body: some View {
    Button {
      sheets?.present(ProjectDialogs.add(client: client, console: console.id))
    } label: {
      Label(l.shared("sidebar.console.addProject"), systemImage: "folder.badge.plus")
    }
    Button {
      navigation.archive = .console(console.id)
    } label: {
      Label(l.shared("sidebar.archive.consoleSessions"), systemImage: "archivebox")
    }
    Divider()
    Button {
      sheets?.present(ConsoleDialogs.edit(client: client, console: console, navigation: $navigation))
    } label: {
      Label(l.shared("sidebar.console.edit"), systemImage: "slider.horizontal.3")
    }
    // Offered only while the memory setting is on.
    if client.store.settings?.memoryEnabled == true {
      Button {
        sheets?.present(MemoryDialogs.console(client: client, console: console))
      } label: {
        Label(l.shared("sidebar.console.memory"), systemImage: "brain")
      }
    }
    Button(role: .destructive) {
      sheets?.present(ConsoleDialogs.delete(client: client, console: console, navigation: $navigation))
    } label: {
      Label(l.shared("sidebar.console.delete"), systemImage: "trash")
    }
  }
}
