import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The connectors of the document, ported from the desktop window's `ImportConnectors.tsx`, shown while they are being
/// imported: a row for each connector, in the file's order, with its status here (new, or already in the library and
/// kept as it is), whether a new one is turned off, how many secrets are left to set and whether it is to be signed in
/// to; one that cannot be created as the file has it is marked, saying why it is left out. There is no choice per
/// connector: the part is imported or not as a whole.
struct ImportConnectorsReview: View {
  var connectors: [ControlOutput.InspectedConnector]
  @Environment(\.localizer) private var l

  var body: some View {
    Section {
      ForEach(connectors.indices, id: \.self) { index in
        entry(connectors[index])
      }
    } header: {
      Text(verbatim: l.shared("configuration.import.tab.connectors"))
    }
  }

  private func row(_ connector: ControlOutput.InspectedConnector) -> some View {
    let created = connector.status == .new
    return VStack(alignment: .leading, spacing: 4) {
      WrappingBadges(name: connector.name) {
        switch connector.status {
        case .new: SoftBadge(l.shared("configuration.import.connectors.status.new"), tint: .green)
        case .existing: SoftBadge(l.shared("configuration.import.connectors.status.existing"))
        default: EmptyView()
        }
        if created, !connector.enabled { SoftBadge(l.shared("configuration.import.connectors.badge.off")) }
        if created, connector.secretsToSet > 0 {
          SoftBadge(l.shared("configuration.import.connectors.secrets", connector.secretsToSet), tint: .orange)
        }
        if created, connector.signsIn { SoftBadge(l.shared("configuration.import.connectors.signIn"), tint: .orange) }
      }
      if let description = connector.description, !description.isEmpty {
        Text(verbatim: description).font(.footnote).foregroundStyle(.secondary)
      }
      if connector.status == .invalid {
        Label {
          Text(verbatim: invalidReason(connector))
        } icon: {
          Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
        }
        .font(.footnote)
      }
    }
    .accessibilityElement(children: .combine)
  }

  /// The row, then the daemon's text an invalid connector's reason leaves out behind Error details, a control of its
  /// own outside the row's combined label.
  private func entry(_ connector: ControlOutput.InspectedConnector) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      row(connector)
      if connector.status == .invalid {
        FailureDetails(
          connector.error.flatMap { l.unwordedText(DaemonError(code: $0.code, params: $0.params, message: $0.message)) }
        )?
        .font(.footnote)
      }
    }
  }

  private func invalidReason(_ connector: ControlOutput.InspectedConnector) -> String {
    guard let error = connector.error else { return l.shared("configuration.import.connectors.status.invalid") }
    return l.shared(
      "configuration.import.connectors.status.invalidReason",
      l.message(DaemonError(code: error.code, params: error.params, message: error.message)))
  }
}
