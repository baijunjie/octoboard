import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The confirmation that removes a project ("Removing a project" in `docs/product/removing-projects.md`): its running sessions
/// are ended with it, and its folder stays on disk unless the user opts in to moving it to the host's trash, which the
/// daemon does before removing the project and refuses, keeping the project, when it cannot.
struct RemoveProjectDialog: View {
  let client: DeviceClient
  let project: ControlOutput.Project
  @Binding var navigation: NavigationState

  @Environment(\.clientSettings) private var clientSettings
  @Environment(\.localizer) private var l
  @Environment(\.dismiss) private var dismiss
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
    plan.expectedPath = project.path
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
      message: l.shared(trash ? "dialog.removeProject.messageTrash" : "dialog.removeProject.message", named: [:]),
      confirmLabel: l.shared(plan.running.isEmpty ? "common.remove" : "dialog.removeProject.confirmRunning"),
      destructive: true, holding: inspecting, client: client, details: details(plan), failure: $failure
    ) {
      if !plan.running.isEmpty {
        Section(l.app("projectDialog.runningHeading")) { running(plan) }
      }
      Section {
        Toggle(l.app("projectDialog.removeTrash"), isOn: $trash)
      } footer: {
        if trash { Text(verbatim: l.app("projectDialog.removeTrashHint")) }
      }
      if trash, !plan.along.isEmpty {
        Section(l.app("projectDialog.along")) {
          ForEach(Array(plan.along.enumerated()), id: \.offset) { _, item in
            Text(verbatim: item.branch ?? item.path ?? item.repository).font(.subheadline)
          }
        }
      }
      if memoryOffered, let placeMemory {
        ConfirmationOption(
          label: l.shared("dialog.removeProject.memory"),
          note: l.shared(
            "dialog.removeProject.memoryHint", placeMemory.memory.index.count,
            l.pathText([l.shared("settings.title"), l.shared("settings.section.memory")])),
          isOn: $deleteMemory)
      }
    } onConfirm: {
      await remove(plan)
    }
    .onChange(of: client.store.projects[project.id]?.path, initial: true) { _, path in
      if path != project.path { dismiss() }
    }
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

  /// The sheet's lists and options in words, as it is lent.
  private func details(_ plan: ProjectRemovalPlan) -> [String] {
    var lines: [String] = []
    if !plan.running.isEmpty {
      lines.append(l.app("projectDialog.runningHeading"))
      lines += plan.running.map { session in
        let title = SessionFormat.title(session)
        return title.isEmpty ? session.id : title
      }
    }
    lines.append(lentOption(l.app("projectDialog.removeTrash"), isOn: trash))
    if trash {
      lines.append(l.app("projectDialog.removeTrashHint"))
      if !plan.along.isEmpty {
        lines.append(l.app("projectDialog.along"))
        lines += plan.along.map { $0.branch ?? $0.path ?? $0.repository }
      }
    }
    if memoryOffered, let placeMemory {
      lines.append(lentOption(l.shared("dialog.removeProject.memory"), isOn: deleteMemory))
      lines.append(
        l.shared(
          "dialog.removeProject.memoryHint", placeMemory.memory.index.count,
          l.pathText([l.shared("settings.title"), l.shared("settings.section.memory")])))
    }
    return lines
  }

  private func running(_ plan: ProjectRemovalPlan) -> some View {
    let statuses = client.store.statuses
    let sort = clientSettings?.settings.sessionOrder.sessions ?? SessionOrder.standard.sessions
    return ForEach(plan.running.sorted { statuses.precedes($0, $1, sort: sort) }, id: \.id) { session in
      let status = statuses.shown(session)
      let provider = client.store.provider(session.agent)
      let name = SessionFormat.title(session)
      let title = name.isEmpty ? session.id : name
      HStack(alignment: .top, spacing: 8) {
        HStack(spacing: 8) {
          StatusGlyph(status)
          AgentMark(agent: session.agent, provider: provider)
        }
        .padding(.top, 1)
        Text(verbatim: title).font(.subheadline).fixedSize(horizontal: false, vertical: true)
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel([title, provider?.label ?? session.agent, l.shared(status.labelKey)].joined(separator: ", "))
    }
  }

  /// Asks what goes along with the folder, once the option is chosen, and again after a refusal.
  private func inspect() async {
    guard trash else {
      inspecting = false
      along = []
      inspection = nil
      return
    }
    inspecting = true
    let response = try? await client.request(plan.inspectRequest)
    guard trash, !Task.isCancelled else { return }
    inspecting = false
    if case .projectRemovalInspected(let found)? = response {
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
      failure = DialogFailure(title: l.shared("dialog.removeProject.failedTitle"), error: error)
      // What goes along is asked again, so a retry carries out what is shown then.
      if trash && ProjectRemovalPlan.folderRefusals.contains(error.code) { await inspect() }
      return false
    } catch {
      return false
    }
    if navigation.archive == .project(project.id) { navigation.archive = nil }
    return true
  }
}

extension View {
  /// Asks on the row of `project` whether to restore its working tree to its current commit, discarding the changes to
  /// its tracked files. The answer closes the question, and a refusal is said in the app's error alert: the menu that
  /// asked is there for another try.
  func confirmingRestore(
    _ asked: Binding<ControlOutput.Project?>, project: ControlOutput.Project, client: DeviceClient
  ) -> some View {
    modifier(RestoreConfirmation(asked: asked, project: project, client: client))
  }

  /// Asks over the device's screen whether to pull with a merge commit, for each pull that found its branch diverged.
  /// It is no question of the project's row, which can be gone by the time the daemon answers: an alert, one at a time,
  /// once nothing else is up over the window and while `isActive`. A pull stops standing with the connection, its
  /// project or the branch it was of.
  func askingMerges(_ questions: ScreenQuestions, client: DeviceClient, isActive: Bool) -> some View {
    modifier(MergeQuestion(questions: questions, client: client, isActive: isActive))
  }
}

private struct RestoreConfirmation: ViewModifier {
  @Binding var asked: ControlOutput.Project?
  let project: ControlOutput.Project
  let client: DeviceClient
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts

  func body(content: Content) -> some View {
    content
      .lentConfirmationDialog(
        l.shared("dialog.restoreProjectChanges.title"),
        isPresented: $asked.presentingQuestion(about: project, by: \.id), on: client, presenting: asked
      ) { project in
        LentDialog(
          message: l.shared("dialog.restoreProjectChanges.subject", l.isolated(project.name)) + "\n\n"
            + l.shared("dialog.restoreProjectChanges.message"),
          subject: project.id,
          buttons: [
            LentButton(label: l.shared("dialog.restoreProjectChanges.confirm"), role: .destructive, effect: .destroy) {
              restore(project)
            },
            .dismiss(l.shared("common.cancel")),
          ])
      }
      .onChange(of: client.store.projects[project.id]?.path) { _, path in
        if asked?.id == project.id && asked?.path != path { asked = nil }
      }
      .countedAsQuestion(asked?.id == project.id)
  }

  private func restore(_ project: ControlOutput.Project) {
    Task {
      await ConfirmedActions.of(client).run(.restoreChanges(project: project.id)) {
        let restored = await client.performAndWait(
          ProjectGit.restoreChanges(project.id, expectedPath: project.path),
          failureTitle: l.shared("dialog.restoreProjectChanges.failedTitle"),
          keepTitle: true)
        guard restored else { return }
        toasts?.success(kind: "sidebar.project.changesRestored", l.shared("sidebar.project.changesRestored"))
      }
    }
  }
}

private struct MergeQuestion: ViewModifier {
  let questions: ScreenQuestions
  let client: DeviceClient
  let isActive: Bool
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.toasts) private var toasts
  @Environment(\.toastPresentations) private var presentations
  @Environment(\.savedDevices) private var saved
  @Environment(\.appLock) private var lock
  @State private var window = PresentedOverWindow()

  func body(content: Content) -> some View {
    content
      .background { PresentedOverWindow.Reader(window: window).accessibilityHidden(true) }
      .lentAlert(
        l.shared("dialog.pullMerge.title"),
        isPresented: Binding(get: { questions.showsMerge }, set: { if !$0 { questions.mergeClosed() } }),
        on: client, presenting: questions.merge, onScreen: questions.appeared
      ) { asked in
        LentDialog(
          message: l.shared(
            "dialog.pullMerge.subject", l.isolated(asked.name), l.shared("dialog.pullMerge.ahead", asked.ahead),
            l.shared("dialog.pullMerge.behind", asked.behind)) + "\n\n" + l.shared("dialog.pullMerge.message"),
          subject: asked.project,
          buttons: [
            LentButton(label: l.shared("dialog.pullMerge.confirm"), effect: .confirm) { merge(asked) },
            .dismiss(l.shared("common.cancel")),
          ])
      }
      .onChange(of: questions.hasMerge(where: isGone), initial: true) { _, gone in
        if gone { questions.dropMerges(where: isGone) }
      }
      .task(id: Offering(merges: questions.hasMerges, isActive: isActive)) {
        await questions.offerMerges {
          isActive && isFree
        } isOnScreen: {
          window.showsAlert(titled: l.shared("dialog.pullMerge.title"))
        }
      }
  }

  private struct Offering: Equatable {
    let merges: Bool
    let isActive: Bool
  }

  /// Whether nothing else is up, or about to be. What is up and still going away is seen in the window; what waits to
  /// come up is known only here.
  private var isFree: Bool {
    sheets?.current == nil && !client.isShowingError && saved?.prompts.isEmpty != false && lock?.isLocked != true
      && (presentations?.hosts.count ?? 0) <= 1 && window.isClear
  }

  private func isGone(_ merge: ScreenQuestions.Merge) -> Bool { !client.holds(merge) }

  private func merge(_ asked: ScreenQuestions.Merge) {
    Task {
      await ConfirmedActions.of(client).run(.mergePull(project: asked.project)) {
        do {
          let reply = try await client.request(ProjectGit.pull(asked.project, merge: true))
          guard case .projectBranchPulled(let pulled) = reply else { return }
          if let key = PullResult(pulled.outcome).noticeKey { toasts?.success(kind: key, l.shared(key)) }
        } catch RequestError.daemon(let error) {
          client.report(error, title: l.shared("sidebar.project.pullFailedTitle"), keepTitle: true)
        } catch {
          // A request the connection dropped is not retried; the fresh snapshot's git status shows what became of it.
        }
      }
    }
  }
}

/// Renames a project: the single action of the project menu's Rename.
struct RenameProjectDialog: View {
  let client: DeviceClient
  let project: ControlOutput.Project
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @State private var name: String
  @FocusState private var nameFocused: Bool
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
              l.shared("common.name"), text: field, prompt: Text(verbatim: l.shared("dialog.project.namePlaceholder"))
            )
            .fieldName(l.shared("common.name"))
            .focused($nameFocused)
            .submitLabel(.done)
            .onSubmit(save)
          }
          if attempted, let error {
            Text(verbatim: error).font(.footnote).foregroundStyle(SemanticForeground.fieldError.color)
          }
        } header: {
          Text(verbatim: l.shared("common.name"))
        } footer: {
          let count = name.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars.count
          if count * 10 >= ProjectForm.nameLimit * 9 {
            let ratio = l.shared(
              "dialog.characterRatio", values: ["count": String(count), "limit": String(ProjectForm.nameLimit)])
            Text(verbatim: l.shared("dialog.characterCount", l.isolated(ratio))).monospacedDigit()
          }
        }
      }
      .scrollEdgeFade()
      .onAppear { nameFocused = true }
      .navigationTitle(l.shared("dialog.renameProject.title"))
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
    .lendingForm(l.shared("dialog.renameProject.title"), on: client)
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
                    LucideIcon.check.view().foregroundStyle(.tint)
                  }
                }
              }
              .accessibilityAddTraits(branch.name == client.store.gitStatuses[project.id]?.branch ? .isSelected : [])
            }
          } footer: {
            if branches.branches.isEmpty && branches.complete {
              Text(verbatim: l.emptyMessage("git.branches"))
            }
            if !branches.complete {
              Text(verbatim: l.shared("sidebar.project.branchesBeyondList"))
            }
          }
        } else if loading {
          LoadingIndicator().frame(maxWidth: .infinity)
        }
      }
      .scrollEdgeFade()
      .navigationTitle(l.shared("sidebar.project.switchBranch"))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          CloseButton(title: l.shared("common.cancel")) { sheets?.dismiss() }
        }
      }
    }
    .dialogFailure($failure)
    .lendingForm(l.shared("sidebar.project.switchBranch"), on: client)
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
        title: l.shared("sidebar.project.switchBranchFailedTitle"), error: error)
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
