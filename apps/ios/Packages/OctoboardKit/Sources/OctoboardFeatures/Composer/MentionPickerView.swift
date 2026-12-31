import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The message and written-answer editors search and browse here, leaving the original draft untouched.
struct MentionPickerView: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  let picker: MentionPicker
  let pick: (MentionPicker.Option) -> Void
  @Environment(\.localizer) private var l
  @Environment(\.dismiss) private var dismiss

  private var skills: Bool { picker.token?.skillPrefix != nil }
  private var listsFiles: Bool { session.projectId != nil }

  private var options: [MentionPicker.Option] {
    picker.options(
      sessions: client.store.sessions.values, current: session, title: SessionFormat.title,
      location: { other in
        if let project = other.projectId { return client.store.projects[project]?.name }
        return client.store.workspaces[other.workspaceId]?.name
      })
  }

  private func search(_ query: String) {
    picker.search(query, project: session.projectId, browse: MentionPicker.browse(client))
  }

  private func choose(_ option: MentionPicker.Option) {
    if let query = option.folderQuery {
      search(query)
    } else {
      pick(option)
    }
  }

  var body: some View {
    let options = options
    NavigationStack {
      results(options)
        .navigationTitle(l.shared(skills ? "composer.mention.skills" : "composer.mention.label"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            CloseButton(title: l.shared("common.cancel")) { dismiss() }
          }
        }
        .searchable(
          text: Binding(get: { picker.searchQuery ?? picker.token?.query ?? "" }, set: { search($0) }),
          placement: .navigationBarDrawer(displayMode: .always)
        )
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .onSubmit(of: .search) { if let first = options.first { choose(first) } }
    }
    .lendingForm(l.shared(skills ? "composer.mention.skills" : "composer.mention.label"), on: client)
    .presentationDetents([.medium, .large])
    .onChange(of: client.store.snapshots) {
      picker.reconnected(
        project: session.projectId, browse: MentionPicker.browse(client),
        request: { [client] body throws(RequestError) in try await client.request(body) })
    }
    .onChange(of: shownNote(options), initial: true) { _, note in
      if let note { AccessibilityNotification.Announcement(note).post() }
    }
  }

  private func results(_ options: [MentionPicker.Option]) -> some View {
    List {
      if skills {
        rows(options)
        if options.isEmpty { note(skillsNote, phase: picker.skillPhase) }
      } else {
        let sessions = options.filter { $0.kind == .session }
        if !sessions.isEmpty {
          Section {
            rows(sessions)
          } header: {
            heading("composer.mention.sessions")
          }
        }
        if listsFiles {
          let files = options.filter { $0.kind == .file || $0.kind == .directory }
          Section {
            rows(files)
            // The walked folder is selectable even when it has no matching entries.
            if noFileEntries(options) { note(filesNote, phase: picker.pathPhase) }
          } header: {
            if !files.isEmpty { heading("composer.mention.files") }
          }
        } else if sessions.isEmpty {
          note(l.shared("composer.mention.none"), phase: .loaded)
        }
      }
    }
    .scrollEdgeFade()
    .listStyle(.insetGrouped)
    .contentMargins(.top, skills ? 12 : nil, for: .scrollContent)
    .scrollDismissesKeyboard(.interactively)
  }

  /// The note shown where a list has nothing to show, which VoiceOver is told as it appears.
  private func shownNote(_ options: [MentionPicker.Option]) -> String? {
    if skills { return options.isEmpty ? skillsNote : nil }
    if listsFiles, noFileEntries(options) { return filesNote }
    if !listsFiles, options.isEmpty { return l.shared("composer.mention.none") }
    return nil
  }

  /// Whether no file or directory is listed besides the folder walked into, which is not one of its own entries.
  private func noFileEntries(_ options: [MentionPicker.Option]) -> Bool {
    !options.contains(where: { ($0.kind == .file || $0.kind == .directory) && !$0.walked })
  }

  private var filesNote: String {
    switch picker.pathPhase {
    case .loading: l.shared("browser.filter.searching")
    case .failed: l.shared("composer.mention.filesFailed")
    case .loaded: l.shared("composer.mention.noFiles")
    }
  }

  private var skillsNote: String {
    switch picker.skillPhase {
    case .loading: l.shared("composer.mention.skillsLoading")
    case .failed: l.shared("composer.mention.skillsFailed")
    case .loaded: l.shared("composer.mention.noSkills")
    }
  }

  private func heading(_ key: String) -> some View {
    Text(verbatim: l.shared(key))
      .font(.subheadline.weight(.semibold))
      .textCase(nil)
      .foregroundStyle(.primary)
      .fixedSize(horizontal: false, vertical: true)
      .accessibilityAddTraits(.isHeader)
  }

  @ViewBuilder private func rows(_ shown: [MentionPicker.Option]) -> some View {
    ForEach(shown) { option in
      Button {
        choose(option)
      } label: {
        HStack(spacing: 8) {
          symbol(option.kind).view(size: 18)
            .foregroundStyle(Color.secondary)
            .frame(width: 20)
            .accessibilityHidden(true)
          VStack(alignment: .leading, spacing: 2) {
            label(option)
            if let detail = option.walked ? l.shared("composer.mention.thisFolder") : option.detail, !detail.isEmpty {
              Text(verbatim: detail)
                .font(.subheadline)
                .foregroundStyle(Color.secondary)
                .lineLimit(2)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          if option.folderQuery != nil {
            LucideIcon.chevronRight.view(size: 16)
              .flipsForRightToLeftLayoutDirection(true)
              .foregroundStyle(Color.secondary)
              .accessibilityHidden(true)
          }
        }
        .foregroundStyle(Color.primary)
        .font(.callout)
        .contentShape(Rectangle())
      }
      .buttonStyle(.automatic)
    }
  }

  /// A row's name: a path keeps its end, where its name is, and reads left to right, as a skill's name does; a
  /// session's title keeps its start.
  @ViewBuilder private func label(_ option: MentionPicker.Option) -> some View {
    let text = Text(verbatim: option.label).lineLimit(1)
    switch option.kind {
    case .file, .directory: PathText(option.label)
    case .skill: text.truncationMode(.tail).environment(\.layoutDirection, .leftToRight)
    case .session: text.truncationMode(.tail)
    }
  }

  /// A note in a list's place, after the wait indicator while it is looked for or the error glyph for a failure.
  private func note(_ text: String, phase: MentionPicker.Phase) -> some View {
    HStack(alignment: .firstLineCenter, spacing: 4) {
      switch phase {
      case .failed: LucideIcon.circleAlert.view(size: 16).foregroundStyle(SemanticForeground.dangerMark.color)
      case .loading: LoadingIndicator()
      case .loaded: EmptyView()
      }
      Text(verbatim: text).foregroundStyle(.primary).fixedSize(horizontal: false, vertical: true).firstLineCenterGuide()
    }
    .font(.subheadline)
    .accessibilityElement(children: .combine)
  }

  private func symbol(_ kind: MentionPicker.Option.Kind) -> LucideIcon {
    switch kind {
    case .file: .file
    case .directory: .folder
    case .session: .messageSquare
    case .skill: .sparkles
    }
  }
}
