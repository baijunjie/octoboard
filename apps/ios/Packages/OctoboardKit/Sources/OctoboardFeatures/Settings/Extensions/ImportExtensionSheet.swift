import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Imports skills and plugins from one source, in up to two steps, as the desktop's `ImportExtensionDialog.tsx` does
/// (`docs/product/skills-and-plugins-settings.md`, "The Import dialog"; the steps and requests are
/// `ExtensionImport`'s). The source is a GitHub repository (`owner/repo`), a git URL, or a folder or zip archive on the
/// daemon's host, a folder picked through the daemon's directory listing. Import asks the daemon what the source holds,
/// the sheet busy meanwhile: one package is imported at once; skills move the sheet to their list, none ticked, with
/// Select all and the count ticked, focus on Select all and Back returning to the source, kept; a source that is only a
/// marketplace, or whose search was cut short finding nothing, says so in a note under the field, a marketplace turning
/// the primary button into Add, which leaves for the Add marketplace sheet with the source. A source that is also a
/// marketplace says so above its skills, with an Add marketplace button. Editing the source takes a note away. A refusal
/// is an alert over the sheet, which keeps the source. The sheet is titled with the short Import, the desktop's title
/// its subtitle on iOS 26, and the primary button shows a short word (Import, Add) whose VoiceOver name is the
/// desktop's full action ("Import N skills", Add marketplace).
///
/// A daemon older than 0.2.1 inspects no source (`DeviceClient.offersSourceInspection`): Import then sends a folder or
/// zip archive in one step, and the field says only those, as that daemon's own window did.
struct ImportExtensionSheet: View {
  let client: DeviceClient
  var onImported: ([ControlOutput.ExtensionPackage]) -> Void
  var onAddMarketplace: (String) -> Void
  var onClose: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @State private var source = ""
  @State private var step = ExtensionImport.Step.source
  @State private var attempted = false
  @State private var busy = false
  @State private var failure: DialogFailure?
  @AccessibilityFocusState private var toggleFocused: Bool

  private var missing: Bool { source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
  private var inspects: Bool { client.offersSourceInspection }
  /// What was found of a source that lists no skill, while the field still holds that source.
  private var none: (marketplace: Bool, truncated: Bool)? { ExtensionImport.noteFinding(step, field: source) }

  var body: some View {
    NavigationStack {
      Group {
        if case .skills(let listing, let chosen) = step {
          skillList(listing, chosen: chosen)
        } else {
          sourceForm
        }
      }
      // A short title keeps its room between the toolbar's buttons on a narrow phone; the desktop's describing title
      // is the subtitle where the system shows one (iOS 26), and the field's description or the list's intro says what
      // the page does.
      .navigationTitle(Text(verbatim: l.app("settings.extensions.import.sheetTitle")))
      .modifier(Subtitle(text: l.shared("settings.extensions.import.title")))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          if case .skills = step {
            Button(l.shared("settings.extensions.import.back")) { step = .source }.disabled(busy)
          } else {
            Button(l.shared("common.cancel"), action: onClose).disabled(busy)
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(action: submit) {
            Text(verbatim: primaryLabel).pendingLabel(busy)
          }
          .disabled(busy || primaryUnavailable)
          .accessibilityLabel(Text(verbatim: primaryAction))
          .accessibilityInputLabels([Text(verbatim: primaryLabel), Text(verbatim: primaryAction)])
        }
      }
    }
    .interactiveDismissDisabled(busy)
    .dialogFailure($failure)
    .onChange(of: step) { old, now in announce(now, after: old) }
    #if DEBUG
      .task {
        if let demo = DemoExtensions.importSource, !demo.isEmpty, source.isEmpty {
          source = demo
          submit()
        }
      }
    #endif
  }

  // MARK: - The source step

  private var sourceForm: some View {
    Form {
      Section {
        PathField(
          label: fieldLabel, text: $source,
          prompt: inspects
            ? l.shared("settings.extensions.import.pathPlaceholder")
            : l.app("settings.extensions.import.folderOrArchive.placeholder"),
          isReadOnly: busy)
        if ExtensionImport.showsFieldActions(none) {
          NavigationLink {
            DirectoryBrowser(client: client, start: missing ? "~" : source) { source = $0 }
          } label: {
            Text(verbatim: browseLabel)
          }
          .disabled(busy)
        }
      } header: {
        Text(verbatim: fieldLabel)
      } footer: {
        VStack(alignment: .leading, spacing: 4) {
          if attempted, missing {
            FormError(
              text: inspects
                ? l.shared("settings.extensions.import.pathRequired")
                : l.app("settings.extensions.import.folderOrArchive.required"))
          }
          Text(verbatim: fieldDescription)
        }
      }
      if let none {
        Section {
          if none.marketplace {
            NoteLine(text: l.shared(ExtensionImport.marketplaceNoteKey(truncated: none.truncated)))
          }
          if none.truncated {
            NoteLine(text: l.shared("settings.extensions.import.truncatedNone", form))
          }
        }
      }
    }
  }

  private var fieldLabel: String {
    inspects
      ? l.shared("settings.extensions.import.pathLabel") : l.app("settings.extensions.import.folderOrArchive.label")
  }

  /// The button that picks a folder: Choose a folder, as the desktop names it now, or Browse, which the description of
  /// a daemon older than 0.2.1 names, as its own window did.
  private var browseLabel: String {
    inspects ? l.shared("settings.extensions.import.chooseFolder") : l.shared("common.browse")
  }

  private var fieldDescription: String {
    guard inspects else {
      return l.app(
        "settings.extensions.import.folderOrArchive.description", l.isolated("SKILL.md"), l.isolated("plugin.json"),
        l.isolated(l.shared("common.browse")))
    }
    return l.shared(
      "settings.extensions.import.pathDescription", l.isolated("owner/repo"), l.isolated("SKILL.md"),
      l.isolated("plugin.json"))
  }

  /// The form a folder inside a GitHub repository is written in, which the notes of a search cut short name.
  private var form: String { l.isolated("owner/repo/path") }

  // MARK: - The skills step

  private func skillList(_ listing: ExtensionImport.Listing, chosen: Set<String>) -> some View {
    let all = ExtensionImport.allChosen(listing, chosen: chosen)
    return Form {
      Section {
        Text(verbatim: l.shared("settings.extensions.import.skillsIntro", listing.skills.count))
        if listing.truncated {
          NoteLine(text: l.shared("settings.extensions.import.truncated", form))
        }
        if listing.marketplace {
          VStack(alignment: .leading, spacing: 8) {
            NoteLine(text: l.shared("settings.extensions.import.marketplaceAlso"))
            Button {
              onAddMarketplace(listing.source)
            } label: {
              Text(verbatim: l.shared("settings.extensions.marketplace.add.title")).touchTarget()
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .disabled(busy)
          }
        }
      }
      Section {
        selectionRow(listing, chosen: chosen, all: all)
        ForEach(listing.skills, id: \.path) { skill in
          Toggle(isOn: choosing(skill.path, listing: listing, chosen: chosen)) {
            VStack(alignment: .leading, spacing: 2) {
              Text(verbatim: skill.name)
              if let description = skill.description {
                Text(verbatim: description).font(.footnote).foregroundStyle(.secondary)
              }
              Text(verbatim: skill.path)
                .font(.caption.monospaced())
                .foregroundStyle(.secondary)
                .environment(\.layoutDirection, .leftToRight)
            }
          }
          .disabled(busy)
        }
      } header: {
        Text(verbatim: l.shared("settings.extensions.import.skillsList"))
      }
    }
  }

  /// Select all or Deselect all, then how many are ticked of all: the bare fraction drawn left to right, read as the
  /// full sentence. Under each other at accessibility text sizes.
  private func selectionRow(_ listing: ExtensionImport.Listing, chosen: Set<String>, all: Bool) -> some View {
    let layout =
      dynamicTypeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
    return layout {
      Button {
        updateChosen(ExtensionImport.toggled(listing, chosen: chosen), listing: listing)
      } label: {
        Text(verbatim: l.shared(all ? "common.deselectAll" : "common.selectAll")).touchTarget()
      }
      .buttonStyle(.borderless)
      .disabled(busy)
      .accessibilityFocused($toggleFocused)
      if !dynamicTypeSize.isAccessibilitySize { Spacer(minLength: 8) }
      SelectedFraction(selected: chosen.count, total: listing.skills.count).foregroundStyle(.secondary)
    }
  }

  private func choosing(
    _ path: String, listing: ExtensionImport.Listing, chosen: Set<String>
  ) -> Binding<Bool> {
    Binding {
      chosen.contains(path)
    } set: { on in
      var next = chosen
      if on { next.insert(path) } else { next.remove(path) }
      updateChosen(next, listing: listing)
    }
  }

  private func updateChosen(_ chosen: Set<String>, listing: ExtensionImport.Listing) {
    step = .skills(listing, chosen: chosen)
  }

  // MARK: - Submitting

  /// The primary button's word, short as every sheet's is so the title keeps its room: Import (the app's own short
  /// word, the desktop's but where that is too long), or Add where the source is only a marketplace, the Add
  /// marketplace sheet's own button. The count ticked stays in the Select all row.
  private var primaryLabel: String {
    none?.marketplace == true
      ? l.shared("settings.extensions.marketplace.add.submit") : l.app("settings.extensions.import.submitShort")
  }

  /// What the primary button does, in the desktop's words, for VoiceOver: "Import N skills", Add marketplace or Import.
  private var primaryAction: String {
    if case .skills(_, let chosen) = step {
      return l.shared("settings.extensions.import.submitSkills", chosen.count)
    }
    if none?.marketplace == true { return l.shared("settings.extensions.marketplace.add.title") }
    return l.shared("settings.extensions.import.submit")
  }

  private var primaryUnavailable: Bool {
    if case .skills(_, let chosen) = step { return chosen.isEmpty }
    return false
  }

  private func submit() {
    guard !busy else { return }
    if case .skills(let listing, let chosen) = step {
      run { () throws(RequestError) in
        if let packages = try await ExtensionImport.importChosen(listing, chosen: chosen, client: client) {
          onImported(packages)
        }
      }
      return
    }
    if none?.marketplace == true {
      onAddMarketplace(source)
      return
    }
    attempted = true
    guard !missing else { return }
    let source = source
    run { () throws(RequestError) in
      switch try await ExtensionImport.importSource(source, client: client) {
      case .imported(let packages): onImported(packages)
      case .step(let next): step = next
      case nil: break
      }
    }
  }

  private func run(_ work: @escaping @MainActor () async throws(RequestError) -> Void) {
    busy = true
    Task {
      do {
        try await work()
      } catch {
        failure = l.failure(error, title: l.shared("settings.extensions.import.failedTitle"))
      }
      busy = false
    }
  }

  /// Says what a step brings that the title does not: the skills found (and that only some are listed), with focus on
  /// Select all, or the notes under the field, joined as sentences.
  private func announce(_ step: ExtensionImport.Step, after old: ExtensionImport.Step) {
    let separator = l.shared("common.sentenceSeparator")
    var lines: [String] = []
    switch step {
    case .skills(let listing, _):
      // Ticking a skill changes the step too; only the list's first showing is said.
      if case .skills(let shown, _) = old, shown == listing { return }
      lines.append(l.shared("settings.extensions.import.skillsIntro", listing.skills.count))
      if listing.truncated { lines.append(l.shared("settings.extensions.import.truncated", form)) }
      // Once the list is in the hierarchy VoiceOver reads, not in the update that inserts it; the announcement then
      // follows the focus move, which would otherwise cut it off.
      let text = lines.joined(separator: separator)
      DispatchQueue.main.async {
        toggleFocused = true
        DispatchQueue.main.async { AccessibilityNotification.Announcement(text).post() }
      }
      return
    case .none(_, let marketplace, let truncated):
      if marketplace { lines.append(l.shared(ExtensionImport.marketplaceNoteKey(truncated: truncated))) }
      if truncated { lines.append(l.shared("settings.extensions.import.truncatedNone", form)) }
    case .source:
      return
    }
    AccessibilityNotification.Announcement(lines.joined(separator: separator)).post()
  }
}

/// The navigation subtitle, on the systems that show one; earlier ones show the title alone.
private struct Subtitle: ViewModifier {
  var text: String

  func body(content: Content) -> some View {
    if #available(iOS 26.0, macOS 26.0, *) {
      content.navigationSubtitle(Text(verbatim: text))
    } else {
      content
    }
  }
}

/// A note of the sheet: the information mark, hidden from VoiceOver, then the text, as the desktop's `ToneLine` draws one.
private struct NoteLine: View {
  var text: String

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Image(systemName: "info.circle").foregroundStyle(.secondary).accessibilityHidden(true)
      Text(verbatim: text)
    }
  }
}
