import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The export of a configuration ("The export dialog" in `docs/product/configuration-export-and-import-dialogs.md`):
/// each region of the document chosen on its own, nothing but the consoles to begin with, then the document the daemon
/// builds, with the settings this app holds of the chosen sections added, saved as a file from the phone. Dismissing
/// the save sheet saves nothing and leaves this open.
struct ExportConfigurationScreen: View {
  let client: DeviceClient
  @State private var choices = ConfigurationExportChoices()
  @State private var busy = false
  @State private var file = ConfigurationFileDocument(data: Data())
  @State private var saving = false
  @State private var failure: DialogFailure?
  @Environment(\.localizer) private var l
  @Environment(\.clientSettings) private var clientSettings
  @Environment(\.toasts) private var toasts
  @Environment(\.dismiss) private var dismiss

  /// The choices the consoles part has: one console, every console or none.
  private enum Scope: Hashable {
    case console(String), all, none
  }

  var body: some View {
    Form {
      Section {
        Picker(selection: scope) {
          ForEach(client.store.orderedConsoles, id: \.id) { console in
            Text(verbatim: l.shared("configuration.export.scope.console", l.isolated(console.name))).tag(
              Scope.console(console.id))
          }
          Text(verbatim: l.shared("configuration.export.scope.all")).tag(Scope.all)
          Text(verbatim: l.shared("configuration.export.scope.none")).tag(Scope.none)
        } label: {
          Text(verbatim: l.shared("configuration.export.scope"))
        }
        #if os(iOS)
          .pickerStyle(.navigationLink)
        #endif
      }
      if let projects = choices.consoleProjects(in: client.store), !projects.isEmpty {
        ExportProjectChoice(choices: $choices, projects: projects)
      }
      if choices.pathsApply {
        Section {
          Toggle(isOn: $choices.includePaths) {
            SettingLabel(
              label: l.shared("configuration.export.paths.include"),
              description: l.shared(
                choices.includePaths
                  ? "configuration.export.paths.include.description.on"
                  : "configuration.export.paths.include.description.off"))
          }
          if choices.includePaths {
            // A warning stands directly under the choice, so it is read before the document exists.
            VStack(alignment: .leading, spacing: 2) {
              Label {
                Text(verbatim: l.shared("configuration.export.paths.title")).fontWeight(.semibold)
              } icon: {
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
              }
              Text(verbatim: l.shared("configuration.export.paths.privacy"))
              Text(verbatim: l.shared("configuration.export.paths.remedy"))
            }
            .font(.footnote)
          }
        }
      }
      Section {
        ForEach(ConfigurationExportChoices.sections, id: \.rawValue) { section in
          Toggle(isOn: included(section)) {
            SettingLabel(
              label: l.shared(ConfigurationSections.label(section)),
              description: l.text(ConfigurationExportChoices.note(section)))
          }
        }
      } header: {
        Text(verbatim: l.shared("settings.title"))
      }
      Section {
        Toggle(isOn: $choices.includeAccounts) {
          SettingLabel(
            label: l.shared("configuration.export.accounts.include"),
            description: l.shared("configuration.export.accounts.description"))
        }
      } header: {
        Text(verbatim: l.shared("settings.section.accounts"))
      }
      Section {
        Toggle(isOn: $choices.includeConnectors) {
          SettingLabel(
            label: l.shared("configuration.export.connectors.include"),
            description: l.shared("configuration.export.connectors.description"))
        }
      } header: {
        Text(verbatim: l.shared("configuration.import.tab.connectors"))
      }
      Section {
        Button {
          export()
        } label: {
          HStack {
            Spacer()
            if busy { ProgressView() }
            Text(verbatim: l.shared("configuration.export.submit")).fontWeight(.semibold)
            Spacer()
          }
        }
        .disabled(choices.nothing || busy)
      }
    }
    .navigationTitle(l.shared("configuration.export.title"))
    .navigationBarTitleDisplayModeInline()
    .disabled(busy)
    .dialogFailure($failure)
    .fileExporter(
      isPresented: $saving, document: file, contentTypes: [.json],
      defaultFilename: ConfigurationExportChoices.fileName(console: choices.exportedConsole?.name)
    ) { result in
      switch result {
      case .success(let url):
        toasts?.show(
          kind: "configuration.export.saved", l.shared("configuration.export.saved", l.isolated(url.lastPathComponent)))
        dismiss()
      case .failure(let error):
        failure = DialogFailure(
          title: l.shared("configuration.export.alertTitle"),
          message: [
            l.shared("configuration.export.couldNotSave"), l.shared("error.recovery.fileWrite"),
            error.localizedDescription,
          ].joined(separator: "\n\n"))
      }
    } onCancellation: {
    }
  }

  private var scope: Binding<Scope> {
    Binding {
      switch choices.consoles {
      case .one: choices.console.map { .console($0.id) } ?? .all
      case .none: .none
      default: .all
      }
    } set: { value in
      switch value {
      case .console(let id):
        if choices.console?.id != id { choices.projectFilter = "" }
        choices.console = client.store.consoles[id]
        choices.consoles = .one
      case .all: choices.consoles = .all
      case .none: choices.consoles = .none
      }
    }
  }

  private func included(_ section: ControlInput.SettingsSection) -> Binding<Bool> {
    Binding {
      choices.included.contains(section)
    } set: { on in
      if on { choices.included.insert(section) } else { choices.included.remove(section) }
    }
  }

  /// Asks the daemon for the document and offers it to be saved.
  private func export() {
    guard !choices.nothing, !busy else { return }
    busy = true
    let request = choices.request(consoleProjects: choices.consoleProjects(in: client.store))
    let sections = choices.sections
    Task {
      defer { busy = false }
      do {
        let reply = try await client.request(.exportConfiguration(request))
        guard case .configurationExported(let exported) = reply else { return }
        // The daemon knows nothing of this app's own settings: a document with the settings gets them here, for the
        // sections that were chosen.
        let data = try ConfigurationExportChoices.file(
          exported.document, held: clientSettings?.settings ?? ClientSettings(), sections: sections)
        file = ConfigurationFileDocument(data: data)
        saving = true
      } catch let error as RequestError {
        failure = l.failure(error, title: l.shared("configuration.export.alertTitle"))
      } catch {
        failure = DialogFailure(
          title: l.shared("configuration.export.alertTitle"), message: l.shared("configuration.export.couldNotSave"))
      }
    }
  }
}

/// Which of the console's projects the export holds ("Choosing the console's projects" in
/// `docs/product/configuration-export-and-import-dialogs.md`): a section under the scope choice with a checkbox for
/// each project, the filter with Select all or Deselect all in its row (under it at accessibility text sizes) and, in
/// its header, the count. Every project is chosen until left out. The filter, a keyword the name contains, only
/// narrows what is shown: a project it hides keeps its state, and the count covers every project. Select all and
/// Deselect all act on the projects shown.
private struct ExportProjectChoice: View {
  @Binding var choices: ConfigurationExportChoices
  let projects: [ControlOutput.Project]
  @Environment(\.localizer) private var l
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    let shown = ProjectNameFilter.matching(projects, choices.projectFilter)
    Section {
      filterRow(shown: shown)
      if shown.isEmpty {
        Text(verbatim: l.shared("sidebar.filter.noMatch")).foregroundStyle(.secondary)
      }
      ForEach(shown, id: \.id) { project in
        Toggle(isOn: chosen(project)) {
          Text(verbatim: project.name).lineLimit(1)
        }
      }
    } header: {
      header()
    }
    .onChange(of: shown.isEmpty) { _, none in
      if none { AccessibilityNotification.Announcement(l.shared("sidebar.filter.noMatch")).post() }
    }
  }

  /// The count as a bare fraction, drawn left to right in every language and read as the full sentence.
  private func header() -> some View {
    let count = choices.chosenCount(in: projects)
    return Text(
      verbatim: l.shared("configuration.export.projects.fraction", l.number(count), l.number(projects.count))
    )
    .environment(\.layoutDirection, .leftToRight)
    .monospacedDigit()
    .accessibilityLabel(Text(verbatim: l.shared("configuration.export.projects", count, l.number(projects.count))))
    .textCase(nil)
  }

  /// The filter field and the selection button beside it, or under it, trailing, at accessibility text sizes.
  private func filterRow(shown: [ControlOutput.Project]) -> some View {
    // One place for the field in either arrangement, so it keeps its text and focus as the size changes.
    let layout =
      dynamicTypeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .trailing))
      : AnyLayout(HStackLayout())
    return layout {
      TextField(l.shared("sidebar.filter.field"), text: $choices.projectFilter)
        .fieldName(l.shared("sidebar.filter.field"))
        .plainTextInput()
      selectionButton(shown: shown)
    }
  }

  /// Chooses or leaves out every project shown, in the row of the filter so it keeps a full touch target.
  @ViewBuilder
  private func selectionButton(shown: [ControlOutput.Project]) -> some View {
    if !shown.isEmpty {
      let all = choices.allChosen(in: shown)
      Button {
        choices.setChosen(shown, !all)
      } label: {
        Text(
          verbatim: l.shared(
            all ? "configuration.export.projects.deselectAll" : "configuration.export.projects.selectAll")
        )
        .touchTarget()
      }
      .buttonStyle(.borderless)
    }
  }

  private func chosen(_ project: ControlOutput.Project) -> Binding<Bool> {
    Binding {
      choices.isChosen(project.id)
    } set: { on in
      choices.setChosen([project], on)
    }
  }
}
