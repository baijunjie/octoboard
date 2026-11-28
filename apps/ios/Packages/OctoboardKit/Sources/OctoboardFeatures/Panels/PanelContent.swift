import Observation
import OctoboardClient
import SwiftUI

/// The state each panel keeps for one device while its card is off screen: a narrow window builds the card afresh
/// each time it slides in, and the tree's expansion, the file open in the viewer or the report page shown must still be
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

/// What a panel's card shows for its owner: a project's Report (its selected session's pages), Files, Terminal and
/// Processes, a console session's Report and Processes.
struct PanelContent: View {
  let client: DeviceClient
  var kind: PanelKind
  var owner: PaneOwner
  @Environment(\.selectedSessionID) private var selectedSession

  var body: some View {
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
      }
    default:
      ContentUnavailableView {
        Label {
          Text(verbatim: "")
        } icon: {
          Image(systemName: kind.symbol)
        }
      }
    }
  }
}
