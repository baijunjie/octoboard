import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Imports skills and plugins from one source, in up to two steps, as the desktop's `ImportExtensionDialog.tsx` does
/// (`docs/product/skills-and-plugins-settings.md`, "The Import dialog"; the steps and requests are
/// `ExtensionImport`'s). The source is a GitHub repository (`owner/repo`), a git URL, or a folder or zip archive on the
/// daemon's host, a folder picked through the daemon's directory listing. Import asks the daemon what the source holds,
/// the sheet busy meanwhile: one package is imported at once; skills move the sheet to their list, none ticked, with
/// Select all and "Import N skills", focus on Select all and Back returning to the source, kept; a source that is only a
/// marketplace, or whose search was cut short finding nothing, says so in a note under the field, a marketplace turning
/// the primary button into Add marketplace, which leaves for that sheet with the source. A source that is also a
/// marketplace says so above its skills, with the same button. Editing the source takes a note away. A refusal is an
/// alert over the sheet, which keeps the source.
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
  private var none: (marketplace: Bool, truncated: Bool)? { ExtensionImport.noneStep(step, field: source) }

  var body: some View {
    NavigationStack {
      Group {
        if case .skills(let listing, let chosen) = step {
          skillList(listing, chosen: chosen)
        } else {
          sourceForm
        }
      }
      .navigationTitle(Text(verbatim: l.shared("settings.extensions.import.title")))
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
        }
      }
    }
    .interactiveDismissDisabled(busy)
    .dialogFailure($failure)
    .onChange(of: step) { old, now in announce(now, after: old) }
    #if DEBUG
      .task {
        if let demo = DemoExtensions.importSource, source.isEmpty {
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
            : l.app("extensions.import.folderOrArchive.placeholder"),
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
                : l.app("extensions.import.folderOrArchive.required"))
          }
          Text(verbatim: fieldDescription)
        }
      }
      if let none {
        Section {
          if none.marketplace {
            Text(verbatim: l.shared(ExtensionImport.marketplaceNoteKey(truncated: none.truncated)))
          }
          if none.truncated {
            Text(verbatim: l.shared("settings.extensions.import.truncatedNone", form))
          }
        }
      }
    }
  }

  private var fieldLabel: String {
    inspects
      ? l.shared("settings.extensions.import.pathLabel") : l.app("extensions.import.folderOrArchive.label")
  }

  /// The button that picks a folder: Choose a folder, as the desktop names it now, or Browse, which the description of
  /// a daemon older than 0.2.1 names, as its own window did.
  private var browseLabel: String {
    inspects ? l.shared("settings.extensions.import.chooseFolder") : l.shared("common.browse")
  }

  private var fieldDescription: String {
    guard inspects else {
      return l.app(
        "extensions.import.folderOrArchive.description", l.isolated("SKILL.md"), l.isolated("plugin.json"),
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
          Text(verbatim: l.shared("settings.extensions.import.truncated", form))
        }
        if listing.marketplace {
          VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: l.shared("settings.extensions.import.marketplaceAlso"))
            Button(l.shared("settings.extensions.marketplace.add.title")) { onAddMarketplace(listing.source) }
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
      Text(verbatim: l.shared("common.selectedFraction", l.number(chosen.count), l.number(listing.skills.count)))
        .environment(\.layoutDirection, .leftToRight)
        .monospacedDigit()
        .foregroundStyle(.secondary)
        .accessibilityLabel(
          Text(verbatim: l.shared("common.selectedOf", chosen.count, l.number(listing.skills.count))))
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

  private var primaryLabel: String {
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
        onImported(try await ExtensionImport.importChosen(listing, chosen: chosen, client: client))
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
      toggleFocused = true
    case .none(_, let marketplace, let truncated):
      if marketplace { lines.append(l.shared(ExtensionImport.marketplaceNoteKey(truncated: truncated))) }
      if truncated { lines.append(l.shared("settings.extensions.import.truncatedNone", form)) }
    case .source:
      return
    }
    AccessibilityNotification.Announcement(lines.joined(separator: separator)).post()
  }
}
