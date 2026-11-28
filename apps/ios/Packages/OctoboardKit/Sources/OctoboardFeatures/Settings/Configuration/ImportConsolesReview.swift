import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The consoles and projects of a file in the review ("Consoles and projects in the review" in
/// `docs/product/configuration-export-and-import-dialogs.md`): a note, the buttons that set every project that offers a
/// choice to it, a section for each console and, in it, a row for each project with where the daemon found it and the
/// choice of where to place it.
struct ImportConsolesReview: View {
  let client: DeviceClient
  @Binding var review: ImportReviewState
  var attempted: Bool
  @Environment(\.localizer) private var l

  var body: some View {
    let inspection = review.inspection
    let windows = client.store.hostPaths.windows
    if !inspection.consoles.isEmpty {
      Section {
        Text(verbatim: l.shared("configuration.import.consoles.note"))
        Menu {
          ForEach(Self.bulk, id: \.placement.labelKey) { entry in
            let count = review.available(entry.placement)
            Button {
              review.chooseForAll(entry.placement)
            } label: {
              Text(verbatim: l.shared(entry.key, l.number(count)))
            }
            .disabled(count == 0)
          }
        } label: {
          Text(verbatim: l.shared("configuration.import.all.label"))
        }
        if review.projects.contains(where: { $0.contains { $0.placement == .clone } }) {
          Text(verbatim: l.shared("configuration.import.review.cloneNote")).font(.footnote).foregroundStyle(.secondary)
        }
      }
    }
    ForEach(inspection.consoles.indices, id: \.self) { index in
      let console = inspection.consoles[index]
      Section {
        ForEach(console.projects.indices, id: \.self) { project in
          ProjectReviewRow(
            client: client, review: $review, console: index, project: project, windows: windows, attempted: attempted)
        }
      } header: {
        VStack(alignment: .leading, spacing: 4) {
          Text(verbatim: console.name).font(.headline).textCase(nil)
          Text(
            verbatim: console.projects.isEmpty
              ? l.shared("configuration.import.console.noProjects")
              : l.shared("configuration.import.console.projects", console.projects.count)
          )
          FallbackNotes(
            fallbacks: review.effectiveFallbacks(console.accountFallbacks), providers: client.store.providers)
        }
      }
    }
  }

  /// The buttons that set every project that offers a choice to it, with the key of their label.
  private static let bulk: [(placement: Placement, key: String)] = [
    (.exportedPath, "configuration.import.all.exportedPath"),
    (.defaultCloneDir, "configuration.import.all.defaultCloneDir"),
    (.clone, "configuration.import.all.clone"),
    (.skip, "configuration.import.all.skip"),
  ]
}

/// The account references of a console or project that match no account here, one sentence each: the default account is
/// used for them.
struct FallbackNotes: View {
  var fallbacks: [ControlOutput.AccountFallback]
  var providers: [ControlOutput.ProviderInfo]
  @Environment(\.localizer) private var l

  var body: some View {
    ForEach(fallbacks.indices, id: \.self) { index in
      Label {
        Text(
          verbatim: l.shared(
            "configuration.import.fallback", l.isolated(l.providerLabel(fallbacks[index].agent, providers)),
            l.isolated(fallbacks[index].name)))
      } icon: {
        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
      }
      .font(.footnote).textCase(nil)
    }
  }
}

private struct ProjectReviewRow: View {
  let client: DeviceClient
  @Binding var review: ImportReviewState
  var console: Int
  var project: Int
  var windows: Bool
  var attempted: Bool
  @Environment(\.localizer) private var l

  var body: some View {
    let inspected = review.inspection.consoles[console].projects[project]
    let row = review.projects[console][project]
    let found = review.offers(console: console, project: project).preselected
    let fallbacks = review.effectiveFallbacks(inspected.accountFallbacks)
    VStack(alignment: .leading, spacing: 8) {
      Text(verbatim: inspected.name).fontWeight(.medium)
      if let found {
        Text(verbatim: l.shared(Self.foundKey(found))).font(.footnote).foregroundStyle(.secondary)
      } else {
        notFound(inspected)
      }
      Picker(selection: placement) {
        ForEach(review.placements(console: console, project: project), id: \.labelKey) { choice in
          Text(verbatim: l.shared(choice.labelKey)).tag(choice)
        }
      } label: {
        Text(verbatim: l.shared("configuration.import.project.choice", l.isolated(inspected.name)))
      }
      .pickerStyle(.menu)
      lines(inspected, row)
      if row.placement == .directory {
        VStack(alignment: .leading, spacing: 4) {
          TextField(
            l.shared("configuration.import.directory.visibleLabel"), text: directory,
            prompt: Text(verbatim: l.shared("configuration.import.directory.placeholder"))
          )
          .plainTextInput()
          .fieldName(l.shared("configuration.import.directory.label", l.isolated(inspected.name)))
          if attempted, let problem = review.problem(console: console, project: project, windows: windows) {
            Text(verbatim: problemText(problem)).font(.footnote).foregroundStyle(.red)
          }
        }
      }
      FallbackNotes(fallbacks: found == nil ? [] : fallbacks, providers: client.store.providers)
    }
    .padding(.vertical, 2)
  }

  static func foundKey(_ found: Placement) -> String {
    switch found {
    case .exportedPath: "configuration.import.project.state.exportedPath"
    case .defaultCloneDir: "configuration.import.project.state.defaultCloneDir"
    default: "configuration.import.project.state.clone"
    }
  }

  /// A project found nowhere: left out unless a directory is chosen for it, with the account fallbacks it also has.
  private func notFound(_ inspected: ControlOutput.InspectedProject) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Label {
        Text(
          verbatim: l.shared(
            inspected.foreignPath
              ? "configuration.import.project.state.foreignPath" : "configuration.import.project.state.folderNotFound"))
      } icon: {
        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
      }
      Text(verbatim: l.shared("configuration.import.project.state.noneRemedy"))
      FallbackNotes(
        fallbacks: review.effectiveFallbacks(inspected.accountFallbacks), providers: client.store.providers)
    }
    .font(.footnote)
  }

  /// The labelled lines under the choice that give the paths: where the project goes, or what a clone comes from and
  /// goes into.
  @ViewBuilder
  private func lines(_ inspected: ControlOutput.InspectedProject, _ row: ProjectRow) -> some View {
    switch row.placement {
    case .exportedPath, .defaultCloneDir:
      pathLine(
        "configuration.import.project.field.place", review.offered(row.placement, console: console, project: project))
    case .clone:
      pathLine("configuration.import.project.field.cloneFrom", inspected.remoteUrl)
      pathLine(
        "configuration.import.project.field.cloneInto", review.offered(.clone, console: console, project: project))
    case .directory, .skip:
      EmptyView()
    }
    // The path the project had on the exporting machine, unless it is the one it is placed at or only a name.
    if row.placement != .exportedPath, inspected.path.contains(where: { $0 == "/" || $0 == "\\" }) {
      pathLine("configuration.import.project.field.exportedPath", inspected.path)
    }
  }

  @ViewBuilder
  private func pathLine(_ key: String, _ value: String?) -> some View {
    if let value {
      VStack(alignment: .leading, spacing: 0) {
        Text(verbatim: l.shared(key)).font(.caption).foregroundStyle(.secondary)
        Text(verbatim: value).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
      }
    }
  }

  private func problemText(_ problem: DirectoryProblem) -> String {
    switch problem {
    case .empty: l.shared("configuration.import.directory.required")
    case .notAbsolute: l.shared("configuration.import.directory.notAbsolute", l.isolated("~/"))
    }
  }

  private var placement: Binding<Placement> {
    Binding {
      review.projects[console][project].placement
    } set: {
      review.choose($0, console: console, project: project)
    }
  }

  private var directory: Binding<String> {
    Binding {
      review.projects[console][project].directory
    } set: {
      review.projects[console][project].directory = $0
    }
  }
}
