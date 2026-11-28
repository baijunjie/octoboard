import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A package's files, read only, as its current version holds them: a plugin's in sections (its own, then each
/// skill's), a standalone skill's in one list; with `skill` (a plugin's skill) that skill's folder alone. Each file opens
/// its content; the file the dialog is picked on (the first, or a plugin's skill's `SKILL.md`) is opened as it lists.
struct ExtensionFilesSheet: View {
  let client: DeviceClient
  var pkg: ControlOutput.ExtensionPackage
  var skill: ControlOutput.ExtensionSkill?
  var onClose: () -> Void
  @Environment(\.localizer) private var l
  @State private var paths: [String]?
  @State private var failure: RequestError?
  @State private var retrying = false
  @State private var attempt = 0
  @State private var opened: ExtensionModel.FileEntry?

  private var scoped: Bool { skill != nil && pkg.kind == .plugin }

  var body: some View {
    let groups = paths.map { ExtensionModel.fileGroups(pkg, paths: $0, scopedTo: scoped ? skill : nil) } ?? []
    SheetFrame(
      title: l.shared(
        pkg.kind == .plugin && !scoped
          ? "settings.extensions.files.title.plugin" : "settings.extensions.files.title.skill"),
      onClose: onClose
    ) {
      List {
        Section {
          if let skill, scoped {
            Text(
              verbatim: l.shared(
                "settings.extensions.files.introInPlugin", l.isolated(skill.name), l.isolated(pkg.name)))
          } else {
            Text(verbatim: l.shared("settings.extensions.files.intro", l.isolated(pkg.name)))
          }
        }
        if paths == nil {
          Section {
            ReadStatus(
              loading: l.shared("settings.extensions.files.loading"),
              failedTitle: l.shared("settings.extensions.files.loadFailed"), failure: failure, retrying: retrying
            ) {
              retrying = true
              attempt += 1
            }
          }
        } else if groups.isEmpty {
          ContentUnavailableView(l.shared("settings.extensions.files.empty"), systemImage: "folder")
        }
        ForEach(Array(groups.enumerated()), id: \.offset) { _, group in
          Section {
            ForEach(group.entries) { entry in
              NavigationLink(value: entry.path) {
                Label {
                  Text(verbatim: entry.label).font(.callout.monospaced()).environment(\.layoutDirection, .leftToRight)
                } icon: {
                  Image(systemName: "doc")
                }
              }
            }
          } header: {
            if group.headed {
              // A skill's name is shown as it is written, not in the header's capitals.
              Text(verbatim: group.skill?.name ?? l.shared("settings.extensions.files.plugin")).textCase(nil)
            }
          }
        }
      }
      .accessibilityLabel(Text(verbatim: l.shared("settings.extensions.files.list")))
      .navigationDestination(for: String.self) { path in
        ExtensionFileScreen(
          client: client, pkg: pkg,
          path: path, label: groups.flatMap(\.entries).first { $0.path == path }?.label ?? path)
      }
      .navigationDestination(item: $opened) { entry in
        ExtensionFileScreen(client: client, pkg: pkg, path: entry.path, label: entry.label)
      }
    }
    .task(id: "\(pkg.id)\n\(pkg.currentVersion)\n\(attempt)") { await load() }
  }

  private func load() async {
    do {
      guard case .extensionFiles(let listed) = try await client.request(.listExtensionFiles(.init(extension: pkg.id)))
      else { return }
      let files = listed.files.filter { $0.kind == .file }.map(\.path)
      let first = paths == nil
      paths = files
      failure = nil
      if first {
        let groups = ExtensionModel.fileGroups(pkg, paths: files, scopedTo: scoped ? skill : nil)
        if let path = ExtensionModel.openingFile(groups, scoped: scoped) {
          opened = groups.flatMap(\.entries).first { $0.path == path }
        }
      }
    } catch {
      if paths == nil { failure = error as? RequestError ?? .connectionLost }
    }
    retrying = false
  }
}

/// One file of a package, read when opened, headed by its path and size: text as code, a recognised image as the
/// image, anything else as a file that cannot be shown; a file cut short at the daemon's read limit says so.
private struct ExtensionFileScreen: View {
  let client: DeviceClient
  var pkg: ControlOutput.ExtensionPackage
  var path: String
  var label: String
  @Environment(\.localizer) private var l
  @State private var file: ControlOutput.ExtensionFileContent?
  @State private var failure: RequestError?
  @State private var retrying = false
  @State private var attempt = 0

  var body: some View {
    VStack(spacing: 0) {
      if let file {
        HStack(spacing: 8) {
          Text(verbatim: l.size(file.size))
          if file.text != nil, file.truncated {
            Text(verbatim: l.shared("settings.extensions.files.truncated"))
          }
          Spacer(minLength: 0)
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .padding(.horizontal)
        .padding(.vertical, 6)
        content(file)
      } else {
        List {
          ReadStatus(
            loading: l.shared("settings.extensions.files.reading"),
            failedTitle: l.shared("settings.extensions.files.readFailed"), failure: failure, retrying: retrying
          ) {
            retrying = true
            attempt += 1
          }
        }
      }
    }
    .navigationTitle(Text(verbatim: label))
    .navigationBarTitleDisplayModeInline()
    .task(id: "\(pkg.id)\n\(pkg.currentVersion)\n\(path)\n\(attempt)") { await read() }
  }

  @ViewBuilder
  private func content(_ file: ControlOutput.ExtensionFileContent) -> some View {
    let name = String(path.split(separator: "/").last ?? Substring(path))
    if file.kind == .text, let text = file.text {
      CodeView(text: text, language: CodeLanguage.forFileName(path))
    } else if let type = file.mediaType, type.hasPrefix("image/"), let data = Data(base64Encoded: file.data ?? ""),
      let image = PlatformImage(data: data)
    {
      ZoomableImageView(image: image, name: name)
    } else {
      ContentUnavailableView {
        Label(l.shared("viewer.binary"), systemImage: "doc")
      } description: {
        Text(verbatim: l.size(file.size))
      }
    }
  }

  private func read() async {
    do {
      guard
        case .extensionFileRead(let read) = try await client.request(
          .readExtensionFile(.init(extension: pkg.id, path: path)))
      else { return }
      file = read.file
      failure = nil
    } catch {
      if file == nil { failure = error as? RequestError ?? .connectionLost }
    }
    retrying = false
  }
}
