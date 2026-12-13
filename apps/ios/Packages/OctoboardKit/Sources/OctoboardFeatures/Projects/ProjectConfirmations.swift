import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The confirmation that removes a project ("Removing a project" in `docs/product/projects.md`): its running sessions
/// are ended with it, and its folder stays on disk unless the user opts in to moving it to the host's trash, which the
/// daemon does before removing the project and refuses, keeping the project, when it cannot.
struct RemoveProjectDialog: View {
  let client: DeviceClient
  let project: ControlOutput.Project
  @Binding var navigation: NavigationState

  @Environment(\.localizer) private var l
  @State private var trash = false
  @State private var along: [ControlOutput.SessionBranchItem] = []
  @State private var inspection: String?
  @State private var inspecting = false
  @State private var failure: DialogFailure?
  @State private var deleteMemory = false
  /// The place's memory, listed only while the memory setting is on and no other project is at the place.
  @State private var placeMemory: MemoryModel?

  /// The plan as it stands: the running sessions are read live from the store.
  private var plan: ProjectRemovalPlan {
    var plan = ProjectRemovalPlan(project: project.id, store: client.store)
    plan.trashFolder = trash
    plan.along = along
    plan.inspection = inspection
    plan.deleteMemory = memoryOffered && deleteMemory
    return plan
  }

  /// Whether the dialog offers to delete the place's memory: while the memory setting is on, once the place's memory
  /// is known to have entries, and when no other project is at the place, which would keep it.
  private var memoryOffered: Bool {
    guard let placeMemory else { return false }
    return placeMemory.status == .ready && !placeMemory.memory.index.isEmpty
  }

  private var listsMemory: Bool {
    client.store.settings?.memoryEnabled == true
      && !ProjectRemovalPlan.sharesPlace(project, among: client.store.projects)
  }

  var body: some View {
    let plan = plan
    ConfirmSheet(
      title: l.shared("dialog.removeProject.title"),
      subject: l.shared("dialog.removeProject.subject", l.isolated(project.name)),
      message: l.shared("dialog.removeProject.message"),
      confirmLabel: l.shared(plan.running.isEmpty ? "common.remove" : "dialog.removeProject.confirmRunning"),
      destructive: true, holding: inspecting, failure: $failure,
      extra: {
        if !plan.running.isEmpty {
          Section(l.app("projectDialog.runningHeading")) {
            ForEach(plan.running, id: \.id) { session in
              Text(verbatim: SessionFormat.title(session).isEmpty ? session.id : SessionFormat.title(session))
            }
          }
        }
        Section(l.shared("dialog.removeProject.folderHeading")) {
          Toggle(l.app("projectDialog.removeTrash"), isOn: $trash)
          if trash {
            Text(verbatim: l.app("projectDialog.removeTrashHint")).font(.footnote).foregroundStyle(.secondary)
          }
        }
        if memoryOffered, let placeMemory {
          Section(l.shared("dialog.removeProject.memoryHeading")) {
            Toggle(l.shared("dialog.removeProject.memory"), isOn: $deleteMemory)
            Text(
              verbatim: l.shared(
                "dialog.removeProject.memoryHint", placeMemory.memory.index.count,
                l.pathText([l.shared("settings.title"), l.shared("settings.section.memory")]))
            )
            .font(.footnote)
            .foregroundStyle(.secondary)
          }
        }
        if trash && !plan.along.isEmpty {
          Section(l.app("projectDialog.along")) {
            ForEach(Array(plan.along.enumerated()), id: \.offset) { _, item in
              Text(verbatim: item.branch ?? item.path ?? item.repository)
            }
          }
        }
      },
      onConfirm: { await remove(plan) }
    )
    .task(id: trash) { await inspect() }
    .task(id: listsMemory) {
      guard listsMemory else {
        placeMemory = nil
        return
      }
      let model = MemoryModel(target: MemoryTarget(project))
      placeMemory = model
      await model.follow(client)
    }
  }

  /// Asks what goes along with the folder, once the option is chosen, and again after a refusal.
  private func inspect() async {
    guard trash else {
      along = []
      inspection = nil
      return
    }
    inspecting = true
    defer { inspecting = false }
    if case .projectRemovalInspected(let found)? = try? await client.request(plan.inspectRequest) {
      var updated = plan
      updated.apply(found)
      along = updated.along
      inspection = updated.inspection
    }
  }

  private func remove(_ plan: ProjectRemovalPlan) async -> Bool {
    do {
      _ = try await client.request(plan.request())
    } catch RequestError.daemon(let error) {
      failure = DialogFailure(title: l.shared("dialog.removeProject.failedTitle"), message: l.alertText(error))
      // What goes along is asked again, so a retry carries out what is shown then.
      if trash && ProjectRemovalPlan.folderRefusals.contains(error.code) { await inspect() }
      return false
    } catch {
      return false
    }
    if navigation.currentFocus == .project(project.id) { navigation.currentFocus = nil }
    if navigation.archive == .project(project.id) { navigation.archive = nil }
    return true
  }
}

/// Confirms restoring a project's working tree to its current commit, discarding the changes to its tracked files.
struct RestoreChangesDialog: View {
  let client: DeviceClient
  let project: ControlOutput.Project
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.toasts) private var toasts
  @State private var failure: DialogFailure?

  var body: some View {
    ConfirmSheet(
      title: l.shared("dialog.restoreProjectChanges.title"),
      subject: l.shared("dialog.restoreProjectChanges.subject", l.isolated(project.name)),
      message: l.shared("dialog.restoreProjectChanges.message"),
      confirmLabel: l.shared("dialog.restoreProjectChanges.confirm"), destructive: true, failure: $failure,
      extra: { EmptyView() },
      onConfirm: {
        let reply = await client.submit(
          ProjectGit.restoreChanges(project.id), title: l.shared("dialog.restoreProjectChanges.failedTitle"),
          localizer: l, failure: $failure)
        guard reply != nil else { return false }
        toasts?.show(kind: "sidebar.project.changesRestored", l.shared("sidebar.project.changesRestored"))
        return true
      })
  }
}

/// Confirms pulling a project's current branch with a merge commit, once it has diverged from its upstream by `ahead`
/// commits of its own and `behind` new ones. Merging loses nothing, so it is no destructive confirmation. A merge that
/// meets conflicts is undone by the daemon and would meet them again, so it ends in an alert; any other refusal is
/// too, and the user may try again.
struct PullMergeDialog: View {
  let client: DeviceClient
  let project: ControlOutput.Project
  let ahead: Int
  let behind: Int
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.toasts) private var toasts
  @State private var failure: DialogFailure?

  var body: some View {
    ConfirmSheet(
      title: l.shared("dialog.pullMerge.title"),
      subject: l.shared(
        "dialog.pullMerge.subject", l.isolated(project.name), l.shared("dialog.pullMerge.ahead", ahead),
        l.shared("dialog.pullMerge.behind", behind)),
      message: l.shared("dialog.pullMerge.message"),
      confirmLabel: l.shared("dialog.pullMerge.confirm"), failure: $failure,
      extra: { EmptyView() },
      onConfirm: {
        let reply = await client.submit(
          ProjectGit.pull(project.id, merge: true), title: l.shared("sidebar.project.pullFailedTitle"),
          localizer: l, failure: $failure)
        guard case .projectBranchPulled(let pulled)? = reply else { return false }
        if let key = PullResult(pulled.outcome).noticeKey { toasts?.show(kind: key, l.shared(key)) }
        return true
      })
  }
}

/// Renames a project: the single action of the project menu's Rename.
struct RenameProjectDialog: View {
  let client: DeviceClient
  let project: ControlOutput.Project
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.toasts) private var toasts
  @State private var name: String
  @State private var attempted = false
  @State private var busy = false
  @State private var failure: DialogFailure?

  init(client: DeviceClient, project: ControlOutput.Project) {
    self.client = client
    self.project = project
    _name = State(initialValue: project.name)
  }

  private var error: String? {
    if name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return l.shared("dialog.renameProject.nameRequired")
    }
    if ProjectForm.exceedsLimit(name, limit: ProjectForm.nameLimit, initial: project.name) {
      return l.shared("daemon.field_too_long.name", String(ProjectForm.nameLimit))
    }
    return nil
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          LockableText(text: $name, locked: busy) { field in
            TextField(
              l.shared("common.name"), text: field, prompt: Text(verbatim: l.shared("dialog.project.nameExample"))
            )
            .fieldName(l.shared("common.name"))
            .onSubmit(save)
          }
          if attempted, let error { Text(verbatim: error).font(.footnote).foregroundStyle(.red) }
        }
      }
      .navigationTitle(l.shared("dialog.renameProject.title"))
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
    .dialogFailure($failure)
  }

  private func save() {
    guard !busy else { return }
    attempted = true
    guard error == nil else { return }
    busy = true
    Task {
      let reply = await client.submit(
        .updateProject(.init(project: project.id, name: name)), title: l.shared("dialog.renameProject.failedTitle"),
        localizer: l, failure: $failure)
      busy = false
      if reply != nil { sheets?.dismiss() }
    }
  }
}

/// The local branches of a project, to switch to one.
struct BranchPickerDialog: View {
  let client: DeviceClient
  let project: ControlOutput.Project
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.toasts) private var toasts
  @State private var branches: ControlOutput.Event.ProjectBranches?
  @State private var failure: DialogFailure?
  @State private var loading = true

  var body: some View {
    NavigationStack {
      List {
        if let branches {
          Section {
            if branches.branches.isEmpty {
              Text(verbatim: l.shared("sidebar.project.noBranches")).foregroundStyle(.secondary)
            }
            ForEach(branches.branches, id: \.name) { branch in
              Button {
                switchTo(branch.name)
              } label: {
                HStack {
                  Text(verbatim: branch.name).foregroundStyle(.primary)
                  Spacer()
                  if branch.name == client.store.gitStatuses[project.id]?.branch {
                    Image(systemName: "checkmark").foregroundStyle(.tint)
                  }
                }
              }
            }
          } footer: {
            if !branches.complete {
              Text(verbatim: l.shared("sidebar.project.branchesBeyondList"))
            }
          }
        } else if loading {
          ProgressView().frame(maxWidth: .infinity)
        }
      }
      .navigationTitle(l.shared("sidebar.project.switchBranch"))
      #if canImport(UIKit)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("common.cancel")) { sheets?.dismiss() }
        }
      }
    }
    .dialogFailure($failure)
    .task { await load() }
  }

  private func load() async {
    do {
      if case .projectBranches(let found) = try await client.request(
        ProjectGit.listBranches(project.id), askedByPerson: true)
      {
        branches = found
      }
    } catch RequestError.daemon(let error) {
      failure = DialogFailure(
        title: l.shared("sidebar.project.switchBranchFailedTitle"), message: l.alertText(error))
    } catch {
    }
    loading = false
  }

  private func switchTo(_ branch: String) {
    Task {
      let reply = await client.submit(
        ProjectGit.switchBranch(project.id, to: branch), title: l.shared("sidebar.project.switchBranchFailedTitle"),
        localizer: l, failure: $failure)
      if reply != nil { sheets?.dismiss() }
    }
  }
}
