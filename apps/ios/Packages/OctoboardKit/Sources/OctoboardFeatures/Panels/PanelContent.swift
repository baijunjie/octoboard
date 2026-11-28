import Observation
import OctoboardClient
import SwiftUI

/// The state each panel keeps for one device while off screen: the tree's expansion, the file open in the viewer or the report page shown must still be
/// there. Each panel keeps its own model type, made on first use under a key of its own (its kind and owner), so a new
/// panel touches no shared list.
@MainActor
@Observable
public final class PanelModels {
  @ObservationIgnored private var models: [String: AnyObject] = [:]

  public init() {}

  /// The model kept under `key`, if one was made.
  public func existing<Model: AnyObject>(_ key: String) -> Model? {
    models[key] as? Model
  }

  /// The model kept under `key`, made by `make` the first time.
  public func model<Model: AnyObject>(_ key: String, make: () -> Model) -> Model {
    if let model = models[key] as? Model { return model }
    let model = make()
    models[key] = model
    return model
  }
}

extension EnvironmentValues {
  /// The panel state of the device shown, set by `DeviceScreen`.
  @Entry public var panelModels: PanelModels? = nil
}

/// What a panel shows for its owner: a project's Report (its selected session's pages), Files, Terminal and
/// Processes, a console session's Report and Processes.
struct PanelContent<Change: Equatable>: View {
  let client: DeviceClient
  var kind: PanelKind
  var owner: PaneOwner
  /// A pushed destination may receive its new kind after the gesture transaction. Use the delivered
  /// kind there. In columns, only swipes should animate, so buttons leave the change counter alone.
  var pageChange: Change
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.localizer) private var l
  @Environment(\.selectedSessionID) private var selectedSession
  @State private var bottomInset: CGFloat = 0

  var body: some View {
    ZStack {
      page
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .geometryGroup()
        .id(kind)
        .transition(
          reduceMotion
            ? AnyTransition.opacity
            : .asymmetric(insertion: .move(edge: .trailing), removal: .move(edge: .leading)))
    }
    .clipShape(PanelPageClip(bottomInset: bottomInset))
    .onGeometryChange(for: CGFloat.self) {
      $0.safeAreaInsets.bottom
    } action: {
      bottomInset = $0
    }
    .animation(.easeInOut(duration: reduceMotion ? 0.15 : 0.26), value: pageChange)
  }

  @ViewBuilder private var page: some View {
    switch (kind, owner) {
    case (.files, .project(let project)):
      FilesPanel(client: client, project: project)
    case (.terminal, .project(let project)):
      TerminalPanel(client: client, project: project)
    case (.processes, _):
      ProcessesPanel(client: client, owner: owner)
    case (.report, .consoleSession(let session)):
      ReportPanel(client: client, session: session)
    case (.report, .project(let project)):
      if let session = selectedSession, client.store.sessions[session]?.projectId == project {
        ReportPanel(client: client, session: session).id(session)
      } else {
        EmptyStateView(
          lucide: kind.symbol, title: Text(verbatim: l.shared("terminal.empty")),
          message: Text(verbatim: l.emptyMessage("report.pages")))
      }
    case (.files, .consoleSession), (.terminal, .consoleSession):
      EmptyStateView(
        lucide: kind.symbol, title: Text(verbatim: l.shared(kind.nameKey)),
        message: Text(verbatim: l.emptyMessage("panel.project")))
    }
  }
}

/// Keeps a page sliding in or out inside the panel. The clip goes on through the bottom safe area, where `clipped()`
/// would cut the page's background and a list scrolling under the home indicator.
struct PanelPageClip: Shape {
  var bottomInset: CGFloat

  func path(in rect: CGRect) -> Path {
    // One plain rectangle, so this clips as `clipped()` does, with no mask over the bars' materials.
    Path(CGRect(x: rect.minX, y: rect.minY, width: rect.width, height: rect.height + bottomInset))
  }
}
