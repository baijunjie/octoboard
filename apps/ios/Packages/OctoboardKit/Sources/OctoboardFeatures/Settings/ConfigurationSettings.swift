import OctoboardClient
import OctoboardProtocol
import SwiftUI
import UniformTypeIdentifiers

/// Export and import of a configuration document ("Configuration export and import" in
/// `docs/product/configuration-export-and-import.md`): export chooses the regions of the document and saves it as a
/// file from the phone; import reads a picked file, has the daemon inspect it and reviews what it found before anything
/// is created. The file is the phone's side of it: the daemon's machine is where the projects, accounts and settings
/// are.
struct ConfigurationSettings: View {
  let client: DeviceClient
  @Environment(\.localizer) private var l
  @State private var exporting = false
  @State private var picking = false
  @State private var inspecting = false
  @State private var flow: ConfigurationImportFlow?
  @State private var failure: DialogFailure?

  var body: some View {
    Section {
      Button {
        exporting = true
      } label: {
        HStack {
          SettingLabel(
            label: l.shared("settings.configuration.export.label"),
            description: l.shared("settings.configuration.export.description"))
          Spacer()
          Image(systemName: "chevron.forward").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
        }
      }
      .foregroundStyle(.primary)
      .id("configuration.export")
      Button {
        picking = true
      } label: {
        HStack {
          SettingLabel(
            label: l.shared("settings.configuration.import.label"),
            description: l.shared("settings.configuration.import.description"))
          Spacer()
          if inspecting {
            ProgressView()
          } else {
            Text(verbatim: l.shared("settings.configuration.import.button")).foregroundStyle(.tint)
          }
        }
      }
      .tint(.accentColor)
      .foregroundStyle(.primary)
      .disabled(inspecting)
      .id("configuration.import")
    }
    .fileImporter(isPresented: $picking, allowedContentTypes: [.json]) { result in
      switch result {
      case .success(let url):
        inspecting = true
        Task {
          await inspect(url)
          inspecting = false
        }
      case .failure(let error):
        if (error as? CocoaError)?.code != .userCancelled { failure = fileFailure(error, name: nil) }
      }
    }
    .navigationDestination(isPresented: $exporting) { ExportConfigurationScreen(client: client) }
    .navigationDestination(item: $flow) { flow in
      ImportConfigurationScreen(client: client, flow: flow) { conflict in
        self.flow = nil
        failure = conflict
      }
    }
    .dialogFailure($failure)
    #if DEBUG
      .task { await demo() }
    #endif
  }

  #if DEBUG
    /// `-demoExport YES` opens the export, `-demoImport YES` the review of a built-in file, for the demo device.
    private func demo() async {
      let defaults = UserDefaults.standard
      if defaults.bool(forKey: "demoExport") { exporting = true }
      if defaults.bool(forKey: "demoImport"), flow == nil {
        flow = try? await ConfigurationImportFlow.inspect(
          client: client, fileName: "octoboard-configuration.json",
          document: .object([
            "format": .string("octoboard-configuration"), "version": .number(4), "consoles": .array([]),
          ]))
      }
    }
  #endif

  /// Reads the picked file and has the daemon inspect its document; the review opens on the answer.
  private func inspect(_ url: URL) async {
    let name = url.lastPathComponent
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
    guard size <= ConfigurationFile.sizeLimit else {
      failure = fileFailure(ConfigurationFileFailure.tooLarge, name: name)
      return
    }
    let data: Data
    do {
      data = try Data(contentsOf: url)
    } catch {
      failure = fileFailure(error, name: name)
      return
    }
    let document: JSONValue
    do throws(ConfigurationFileFailure) {
      document = try ConfigurationFile.document(data)
    } catch {
      failure = fileFailure(error, name: name)
      return
    }
    do throws(RequestError) {
      flow = try await ConfigurationImportFlow.inspect(client: client, fileName: name, document: document)
    } catch {
      failure = l.failure(error, title: l.shared("configuration.import.alertTitle"))
    }
  }

  /// What went wrong choosing the file, worded by its kind with the remedy of a file that is not one of these, or of
  /// one that could not be read.
  private func fileFailure(_ error: any Error, name: String?) -> DialogFailure {
    let title = l.shared("configuration.import.alertTitle")
    switch error as? ConfigurationFileFailure {
    case .tooLarge?:
      return DialogFailure(
        title: title,
        message: [l.shared("configuration.file.sizeLimitExceeded"), l.shared("error.recovery.configuration")].joined(
          separator: "\n\n"))
    case .notText?:
      return DialogFailure(
        title: title,
        message: [l.shared("configuration.file.notText"), l.shared("error.recovery.configuration")].joined(
          separator: "\n\n"))
    case .notJSON?:
      return DialogFailure(
        title: title,
        message: [
          l.shared("configuration.import.notJson", l.isolated(name ?? "")), l.shared("error.recovery.configuration"),
        ]
        .joined(separator: "\n\n"))
    case nil:
      return DialogFailure(
        title: title,
        message: [
          l.shared("configuration.import.couldNotRead"), l.shared("error.recovery.fileRead"),
          error.localizedDescription,
        ].joined(separator: "\n\n"))
    }
  }
}

/// A configuration file as the exporter saves it: the document as the daemon built it with this client's settings
/// added.
struct ConfigurationFileDocument: FileDocument {
  static let readableContentTypes: [UTType] = [.json]
  var data: Data

  init(data: Data) { self.data = data }

  init(configuration: ReadConfiguration) throws {
    data = configuration.file.regularFileContents ?? Data()
  }

  func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
    FileWrapper(regularFileWithContents: data)
  }
}
