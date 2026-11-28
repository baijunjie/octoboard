import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The sidebar in a focus mode, in place of the whole console: one project's or one console session's view, with the
/// way back ("Focus mode" in `docs/product/focus-mode.md`). Both views are built alike: a header (back, heading, `+`),
/// the live sessions as cards, and the archive's preview with View all.
struct FocusSidebar: View {
  let client: DeviceClient
  let focus: NavigationState.Focus
  @Binding var navigation: NavigationState
  var onSelect: () -> Void

  var body: some View {
    switch focus {
    case .project(let id):
      ProjectFocusView(client: client, projectID: id, navigation: $navigation, onSelect: onSelect)
    case .consoleSession(let id):
      ConsoleSessionFocusView(client: client, sessionID: id, navigation: $navigation, onSelect: onSelect)
    }
  }
}

// MARK: - Shared pieces

/// A focus mode's header: the way back, the heading and the buttons at the trailing end.
private struct FocusHeader<Heading: View, Trailing: View>: View {
  @Binding var navigation: NavigationState
  @ViewBuilder var heading: Heading
  @ViewBuilder var trailing: Trailing
  @Environment(\.localizer) private var l
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    HStack(spacing: 8) {
      Button {
        withAnimation(reduceMotion ? nil : .snappy) { navigation.leaveFocus() }
      } label: {
        Image(systemName: "chevron.backward")
          .frame(width: 32, height: 32)
          .touchTarget()
      }
      .accessibilityLabel(l.shared("sidebar.focus.exit"))
      .paneFocus(.entry)
      heading
      Spacer(minLength: 0)
      trailing
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
  }
}

/// A section heading with a count, as the lists headed "Sessions (n)" and "Archived (n)".
private struct CountHeading: View {
  let key: String
  let count: Int
  @Environment(\.localizer) private var l

  var body: some View {
    Text(verbatim: l.shared(key, l.number(count)))
  }
}

/// The `Archived (n)` section: the archive's preview, each row an agent mark, a title and how long ago it was archived,
/// then View all while the preview leaves any session out. Absent while there is nothing archived.
private struct ArchivedSection: View {
  let client: DeviceClient
  let archived: [ControlOutput.Session]
  let target: NavigationState.ArchiveTarget
  @Binding var navigation: NavigationState
  var onSelect: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    if !archived.isEmpty {
      let preview = ArchiveRows.preview(archived)
      Section {
        ForEach(preview, id: \.id) { session in
          Button {
            SessionSelection.select(session, client: client, navigation: $navigation, localizer: l, resume: false)
            onSelect()
          } label: {
            HStack(spacing: 8) {
              AgentMark(agent: session.agent, provider: client.store.provider(session.agent))
              Text(verbatim: SessionFormat.title(session)).lineLimit(1)
              Spacer(minLength: 4)
              if let ended = session.endedAt {
                RelativeTime(milliseconds: ended).font(.caption2).foregroundStyle(.secondary)
              }
            }
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .listRowBackground(navigation.selectedSession == session.id ? Color.accentColor.opacity(0.15) : nil)
          .contextMenu { SessionMenu(client: client, session: session, navigation: $navigation) }
        }
        // Whenever the preview leaves any session out: one under an archived owner, or beyond the first ten.
        if preview.count < archived.count {
          Button {
            navigation.openArchive(target)
            onSelect()
          } label: {
            Label(l.shared("sidebar.archive.viewAll"), systemImage: "list.bullet")
              .flipsForRightToLeftLayoutDirection(true)
          }
        }
      } header: {
        CountHeading(key: "sidebar.focus.archived", count: archived.count)
      }
    }
  }
}

private extension View {
  /// A session card as a row of a focus mode's list.
  func cardRow() -> some View {
    listRowSeparator(.hidden).listRowBackground(Color.clear).listRowInsets(
      EdgeInsets(top: 3, leading: 12, bottom: 3, trailing: 12))
  }
}

// MARK: - A project

private struct ProjectFocusView: View {
  let client: DeviceClient
  let projectID: String
  @Binding var navigation: NavigationState
  var onSelect: () -> Void

  /// Whether the project's sessions under console sessions are listed with the others; the choice applies to every
  /// project's focus mode on this device and is kept.
  @AppStorage("focus.includeConsoleSessions") private var includeUnderConsoleSessions = false
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets

  var body: some View {
    let store = client.store
    if let project = store.projects[projectID] {
      let rows = FocusContent.projectSessions(
        in: store, project: projectID, includeUnderConsoleSessions: includeUnderConsoleSessions)
      let elsewhere = FocusContent.boundElsewhere(in: store, project: projectID)
      VStack(spacing: 0) {
        FocusHeader(navigation: $navigation) {
          VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: store.consoles[project.consoleId]?.name ?? "").font(.caption).foregroundStyle(.secondary)
              .lineLimit(1)
            Text(verbatim: project.name).font(.headline).lineLimit(1)
          }
          ProjectBadge(client: client, project: project)
        } trailing: {
          Button {
            sheets?.present(
              SessionDialogs.newSession(
                client: client, navigation: $navigation, console: project.consoleId, project: project.id, owner: nil,
                choosesOwner: false))
          } label: {
            Image(systemName: "plus").frame(width: 32, height: 32).touchTarget()
          }
          .accessibilityLabel(l.shared("sidebar.focus.newSession"))
          Menu {
            ProjectMenu(client: client, project: project, navigation: $navigation, inFocusHeader: true)
          } label: {
            Image(systemName: "ellipsis.circle").frame(width: 32, height: 32).touchTarget()
          }
          .accessibilityLabel(l.shared("sidebar.project.actions", l.isolated(project.name)))
        }
        Divider()
        List {
          Section {
            if rows.isEmpty {
              Button {
                sheets?.present(
                  SessionDialogs.newSession(
                    client: client, navigation: $navigation, console: project.consoleId, project: project.id,
                    owner: nil, choosesOwner: false))
              } label: {
                Text(verbatim: l.shared("sidebar.noSessions")).foregroundStyle(.secondary)
              }
              .buttonStyle(.plain)
            }
            ForEach(rows) { row in
              SessionCard(
                client: client, session: row.session, nested: row.under != nil,
                aboveColour: includeUnderConsoleSessions ? colourAbove(row.session) : nil, navigation: $navigation,
                onSelect: onSelect
              )
              .cardRow()
            }
          } header: {
            HStack {
              CountHeading(key: "sidebar.focus.sessions", count: rows.count)
              Spacer()
              if elsewhere != nil || includeUnderConsoleSessions {
                Toggle(isOn: $includeUnderConsoleSessions) {
                  Text(verbatim: l.shared("sidebar.focus.includeConsoleSessions"))
                }
                .labelsHidden()
                .accessibilityLabel(l.shared("sidebar.focus.includeConsoleSessions"))
              }
            }
          }
          if let elsewhere, !includeUnderConsoleSessions {
            Section {
              ForEach(elsewhere.owners, id: \.owner.id) { entry in
                Button {
                  navigation.enterFocus(.consoleSession(entry.owner.id))
                } label: {
                  HStack(spacing: 8) {
                    Circle().fill(SessionColourPalette.color(entry.owner.colour)).frame(width: 8, height: 8)
                    Text(verbatim: SessionFormat.title(entry.owner)).lineLimit(1)
                    Spacer(minLength: 4)
                    Text(verbatim: l.number(entry.count)).font(.caption).foregroundStyle(.secondary)
                  }
                  .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
              }
            } header: {
              Text(verbatim: l.app("focus.elsewhere", l.number(elsewhere.count)))
            }
          }
          ArchivedSection(
            client: client, archived: FocusContent.archived(in: store, focus: .project(projectID)),
            target: .project(projectID), navigation: $navigation, onSelect: onSelect)
        }
        .listStyle(.sidebar)
      }
    }
  }

  private func colourAbove(_ session: ControlOutput.Session) -> ControlOutput.ConsoleSessionColour? {
    let sessions = client.store.sessions
    return FocusContent.consoleSessionAbove(session, lookup: { sessions[$0] })?.colour
  }
}

// MARK: - A console session

private struct ConsoleSessionFocusView: View {
  let client: DeviceClient
  let sessionID: String
  @Binding var navigation: NavigationState
  var onSelect: () -> Void

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets

  var body: some View {
    let store = client.store
    if let session = store.sessions[sessionID] {
      let groups = FocusContent.consoleSessionGroups(in: store, consoleSession: sessionID)
      let strip = FocusContent.switchStrip(in: store, console: session.consoleId)
      let projects = store.projects.values.filter { $0.consoleId == session.consoleId }
        .sorted { $0.isNamedBefore($1) }
      VStack(spacing: 0) {
        FocusHeader(navigation: $navigation) {
          Text(verbatim: store.consoles[session.consoleId]?.name ?? "").font(.headline).lineLimit(1)
          Circle().fill(SessionColourPalette.color(session.colour)).frame(width: 8, height: 8).accessibilityHidden(true)
        } trailing: {
          // A project with nothing bound yet can be reached too: the menu lists the console's projects.
          NewSessionMenu(client: client, session: session, projects: projects, navigation: $navigation)
        }
        if strip.count > 1 {
          SwitchStrip(
            client: client, strip: strip, current: sessionID, navigation: $navigation, onSelect: onSelect,
            cycle: { cycle($0, strip: strip) })
        }
        Divider()
        List {
          // The console session's own card stays at the top of the list; it is not counted in Sessions (n).
          Section {
            SessionCard(
              client: client, session: session, isOwnCard: true, navigation: $navigation, onSelect: onSelect
            )
            .cardRow()
          }
          Section {
            if groups.isEmpty {
              Text(verbatim: l.shared("sidebar.focus.noBoundSessions")).foregroundStyle(.secondary)
            }
            ForEach(groups, id: \.project.id) { group in
              Text(verbatim: group.project.name).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
                .listRowSeparator(.hidden)
              ForEach(group.rows) { row in
                SessionCard(
                  client: client, session: row.session, nested: row.under != nil, navigation: $navigation,
                  onSelect: onSelect
                )
                .cardRow()
              }
            }
          } header: {
            CountHeading(key: "sidebar.focus.sessions", count: groups.reduce(0) { $0 + $1.rows.count })
          }
          ArchivedSection(
            client: client, archived: FocusContent.archived(in: store, focus: .consoleSession(sessionID)),
            target: .consoleSession(sessionID), navigation: $navigation, onSelect: onSelect)
        }
        .listStyle(.sidebar)
      }
      .background {
        if strip.count > 1 { stripShortcuts(strip) }
      }
    }
  }

  /// Next and Previous console session on a hardware keyboard, `Ctrl+Tab` and `Ctrl+Shift+Tab` as on the desktop: they
  /// work while this view is on screen, which is while the sidebar is shown with the strip in it.
  private func stripShortcuts(_ strip: [(session: ControlOutput.Session, status: ShownStatus)]) -> some View {
    HStack {
      Button(l.shared("settings.shortcuts.command.nextConsoleSession")) { cycle(.next, strip: strip) }
        .keyboardShortcut(.tab, modifiers: .control)
      Button(l.shared("settings.shortcuts.command.previousConsoleSession")) { cycle(.previous, strip: strip) }
        .keyboardShortcut(.tab, modifiers: [.control, .shift])
    }
    .frame(width: 0, height: 0)
    .opacity(0)
    .accessibilityHidden(true)
  }

  /// Enters the focus mode of the console session `step` away and selects it, as pressing its chip does except that an
  /// interrupted one is only shown, never resumed, so stepping through the chips starts no process. What floats over
  /// the session view stays, since the chips are in the sidebar and the next step comes from them.
  private func cycle(
    _ step: SwitchStripCycling.Step, strip: [(session: ControlOutput.Session, status: ShownStatus)]
  ) {
    let ids = strip.map(\.session.id)
    guard let id = SwitchStripCycling.target(from: sessionID, in: ids, step: step),
      let target = strip.first(where: { $0.session.id == id })?.session
    else { return }
    let overlay = navigation.overlay
    SessionSelection.select(
      target, client: client, navigation: $navigation, localizer: l, enterFocus: true, resume: false)
    navigation.overlay = overlay
  }
}

/// The header's `+` in a console session's focus mode: a popover with a filter field over the console's projects, whose
/// choosing one opens the new-session dialog for it with this console session as the owner ("The new-session menu" in
/// `docs/product/focus-mode.md`). The field starts empty at each opening; Return chooses the first project that remains
/// and does nothing while none does.
private struct NewSessionMenu: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  let projects: [ControlOutput.Project]
  @Binding var navigation: NavigationState

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @State private var showing = false
  @State private var filter = ""
  @FocusState private var filterFocused: Bool

  var body: some View {
    Button {
      filter = ""
      showing = true
    } label: {
      Image(systemName: "plus").frame(width: 32, height: 32).touchTarget()
    }
    .disabled(projects.isEmpty)
    .accessibilityLabel(l.shared("sidebar.focus.newSession"))
    .popover(isPresented: $showing) {
      let matching = ProjectNameFilter.matching(projects, filter)
      VStack(alignment: .leading, spacing: 0) {
        TextField(l.shared("sidebar.filter.field"), text: $filter)
          .fieldName(l.shared("sidebar.filter.field"))
          .textFieldStyle(.roundedBorder)
          .focused($filterFocused)
          .submitLabel(.go)
          .onSubmit { if let first = matching.first { choose(first) } }
          .padding(12)
        Divider()
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 0) {
            if matching.isEmpty {
              Text(verbatim: l.shared("sidebar.filter.noMatch"))
                .foregroundStyle(.secondary)
                .padding(12)
            }
            ForEach(matching, id: \.id) { project in
              Button {
                choose(project)
              } label: {
                Text(verbatim: project.name).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                  .padding(.horizontal, 12).padding(.vertical, 8).contentShape(Rectangle())
              }
              .buttonStyle(.plain)
            }
          }
        }
      }
      .frame(minWidth: 240, idealWidth: 300, maxHeight: 360)
      .presentationCompactAdaptation(.popover)
      .onChange(of: matching.isEmpty) { _, none in
        if none { AccessibilityNotification.Announcement(l.shared("sidebar.filter.noMatch")).post() }
      }
    }
  }

  private func choose(_ project: ControlOutput.Project) {
    showing = false
    sheets?.present(
      SessionDialogs.newSession(
        client: client, navigation: $navigation, console: session.consoleId, project: project.id, owner: session.id))
  }
}

/// The switch strip: one chip per console session of the console that is not archived, in a row that scrolls sideways.
/// A chip shows the console session's colour, its title and the glyph of the top status among it and what is bound to
/// it; pressing one enters that console session's focus mode and selects it. Next and Previous console session are
/// actions of the strip for VoiceOver, and `Ctrl+Tab` / `Ctrl+Shift+Tab` on a keyboard (`ConsoleSessionFocusView`).
private struct SwitchStrip: View {
  let client: DeviceClient
  let strip: [(session: ControlOutput.Session, status: ShownStatus)]
  let current: String
  @Binding var navigation: NavigationState
  var onSelect: () -> Void
  /// Moves to the next or previous chip, offered to assistive technology as actions of the strip.
  var cycle: (SwitchStripCycling.Step) -> Void
  @Environment(\.localizer) private var l
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    ScrollViewReader { proxy in
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          ForEach(strip, id: \.session.id) { entry in
            Button {
              SessionSelection.select(
                entry.session, client: client, navigation: $navigation, localizer: l, enterFocus: true)
              onSelect()
            } label: {
              HStack(spacing: 6) {
                Circle().fill(SessionColourPalette.color(entry.session.colour)).frame(width: 8, height: 8)
                Text(verbatim: SessionFormat.title(entry.session)).lineLimit(1).frame(maxWidth: 140)
                StatusGlyph(entry.status, small: true)
              }
              .padding(.horizontal, 10)
              .padding(.vertical, 6)
              .background(.background.secondary, in: Capsule())
              .overlay { Capsule().stroke(Color.accentColor, lineWidth: entry.session.id == current ? 2 : 0) }
              .touchTarget()
            }
            .buttonStyle(.plain)
            .id(entry.session.id)
            .accessibilityLabel(
              SessionFormat.title(entry.session) + ", " + l.shared(entry.status.labelKey)
            )
            .accessibilityAddTraits(entry.session.id == current ? .isSelected : [])
          }
        }
        .padding(.horizontal, 12)
        // The scroll view takes no touch outside its own height: the strip is the 44 pt its chips reach over.
        .frame(minHeight: touchTargetSide)
        .padding(.bottom, 8)
      }
      .accessibilityLabel(l.shared("sidebar.focus.switchStrip"))
      .accessibilityAction(named: Text(verbatim: l.shared("settings.shortcuts.command.nextConsoleSession"))) {
        cycle(.next)
      }
      .accessibilityAction(named: Text(verbatim: l.shared("settings.shortcuts.command.previousConsoleSession"))) {
        cycle(.previous)
      }
      .onAppear { proxy.scrollTo(current, anchor: .center) }
      .onChange(of: current) { _, current in
        withAnimation(reduceMotion ? nil : .default) { proxy.scrollTo(current, anchor: .center) }
      }
    }
  }
}
