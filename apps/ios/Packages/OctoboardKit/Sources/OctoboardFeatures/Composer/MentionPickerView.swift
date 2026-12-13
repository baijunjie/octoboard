import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The picker the composer opens above its field as a mention is typed
/// (`docs/product/composer-mentions-and-skills.md`): for `@`, the other sessions, then the files and directories of the
/// session's project (none for a console session), led inside a folder by that folder itself, each group under its
/// heading where it has rows; for the agent's skill prefix, its skills, under one. A row picked goes in place of what
/// was typed; Return picks the first row, as the desktop's Enter picks the one moved to. Where the files (or, for a
/// console session, the sessions, or the skills) have nothing to show, a note says why, which VoiceOver is told. The @
/// picker's name ("Files and sessions") is VoiceOver's alone, as the desktop's is; the skill picker shows its own.
struct MentionPickerView: View {
  let picker: MentionPicker
  let options: [MentionPicker.Option]
  /// Whether the session lists files (a project's session).
  let listsFiles: Bool
  var maxHeight: CGFloat
  var pick: (MentionPicker.Option) -> Void
  var close: () -> Void
  @Environment(\.localizer) private var l
  /// The picker's width, which caps a row's detail at 40% of it, as the desktop's does; a phone's, until measured.
  @State private var width: CGFloat = 360

  private var skills: Bool { picker.token?.skillPrefix != nil }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack {
        if skills {
          Text(verbatim: l.shared("composer.mention.skills"))
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.secondary)
            .accessibilityAddTraits(.isHeader)
        }
        Spacer(minLength: 0)
        Button(action: close) {
          Image(systemName: "xmark").font(.caption.weight(.semibold))
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.secondary)
        .padding(.vertical, -10)
        .accessibilityLabel(Text(verbatim: l.shared("common.close")))
      }
      .padding(.horizontal, 12)
      .padding(.top, 8)
      .padding(.bottom, 4)
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          if skills {
            rows(options)
            if options.isEmpty { note(skillsNote, phase: picker.skillPhase) }
          } else {
            let sessions = options.filter { $0.kind == .session }
            if !sessions.isEmpty {
              heading("composer.mention.sessions")
              rows(sessions)
            }
            if listsFiles {
              let files = options.filter { $0.kind == .file || $0.kind == .directory }
              if !files.isEmpty {
                heading("composer.mention.files")
                rows(files)
              }
              // An empty folder walked into still says that none of its entries match, below the folder itself.
              if noFileEntries { note(filesNote, phase: picker.pathPhase) }
            } else if sessions.isEmpty {
              // A console session lists no files, so its note says that no session matches.
              note(l.shared("composer.mention.none"), phase: .loaded)
            }
          }
        }
        .padding(.bottom, 6)
      }
      .scrollBounceBehavior(.basedOnSize)
    }
    .frame(maxWidth: .infinity, maxHeight: maxHeight, alignment: .top)
    .fixedSize(horizontal: false, vertical: true)
    .onGeometryChange(for: CGFloat.self, of: \.size.width) { width = $0 }
    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Color.secondary.opacity(0.2)))
    .shadow(color: .black.opacity(0.12), radius: 8, y: 2)
    .accessibilityElement(children: .contain)
    // The skill picker's visible heading names it already.
    .accessibilityLabel(skills ? Text(verbatim: "") : Text(verbatim: l.shared("composer.mention.label")))
    .onChange(of: shownNote, initial: true) { _, note in
      if let note { AccessibilityNotification.Announcement(note).post() }
    }
  }

  /// The note shown where a list has nothing to show, which VoiceOver is told as it appears.
  private var shownNote: String? {
    if skills { return options.isEmpty ? skillsNote : nil }
    if listsFiles, noFileEntries { return filesNote }
    if !listsFiles, options.isEmpty { return l.shared("composer.mention.none") }
    return nil
  }

  /// Whether no file or directory is listed besides the folder walked into, which is not one of its own entries.
  private var noFileEntries: Bool {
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
      .font(.caption.weight(.semibold))
      .foregroundStyle(.secondary)
      .padding(.horizontal, 12)
      .padding(.top, 6)
      .padding(.bottom, 2)
      .accessibilityAddTraits(.isHeader)
  }

  @ViewBuilder private func rows(_ shown: [MentionPicker.Option]) -> some View {
    ForEach(shown) { option in
      Button {
        pick(option)
      } label: {
        HStack(spacing: 8) {
          Image(systemName: symbol(option.kind))
            .foregroundStyle(Color.accentColor)
            .frame(width: 20)
            .accessibilityHidden(true)
          label(option)
          Spacer(minLength: 0)
          // The detail keeps its own width, up to 40% of the picker, against a long name, which gives way first.
          if let detail = option.walked ? l.shared("composer.mention.thisFolder") : option.detail, !detail.isEmpty {
            Text(verbatim: detail)
              .lineLimit(1)
              .foregroundStyle(.secondary)
              .frame(maxWidth: width * 0.4, alignment: .trailing)
              .fixedSize(horizontal: true, vertical: false)
              .layoutPriority(2)
          }
        }
        .font(.callout)
        .padding(.horizontal, 12)
        .frame(minHeight: 44)
        .background(option.id == options.first?.id ? Color.accentColor.opacity(0.12) : Color.clear)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
    }
  }

  /// A row's name: a path keeps its end, where its name is, and reads left to right, as a skill's name does; a
  /// session's title keeps its start.
  @ViewBuilder private func label(_ option: MentionPicker.Option) -> some View {
    let text = Text(verbatim: option.label).lineLimit(1).layoutPriority(1)
    switch option.kind {
    case .file, .directory: text.truncationMode(.head).environment(\.layoutDirection, .leftToRight)
    case .skill: text.truncationMode(.tail).environment(\.layoutDirection, .leftToRight)
    case .session: text.truncationMode(.tail)
    }
  }

  /// A note in a list's place, after the wait indicator while it is looked for or the error glyph for a failure.
  private func note(_ text: String, phase: MentionPicker.Phase) -> some View {
    HStack(spacing: 6) {
      switch phase {
      case .failed: Image(systemName: "exclamationmark.circle").foregroundStyle(.red)
      case .loading: ProgressView().controlSize(.small)
      case .loaded: EmptyView()
      }
      Text(verbatim: text).foregroundStyle(.secondary)
    }
    .font(.footnote)
    .padding(.horizontal, 12)
    .frame(minHeight: 36)
    .accessibilityElement(children: .combine)
  }

  private func symbol(_ kind: MentionPicker.Option.Kind) -> String {
    switch kind {
    case .file: "doc"
    case .directory: "folder"
    case .session: "bubble.left"
    case .skill: "sparkles"
    }
  }
}
