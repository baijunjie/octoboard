import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// What a request to change the extension library, a connector or a plugin's MCP server shows under its sentence, ported
/// from the desktop window's `ExtensionRequestMessage.tsx` (`ExtensionRequests`): a line on what follows where there is
/// one, the rows of what the call carries (a source and format, a package's kind and marketplace, a connector's server,
/// a plugin MCP server's values and sign-in, a path or address or command line written left to right in a monospaced
/// face, the rules a change gives and a package's current ones beside its new ones) and, for a change that reaches
/// sessions, that it reaches only new and restarted ones.
struct ExtensionRequestSections: View {
  let client: DeviceClient
  let request: ControlOutput.Event.SessionRequest

  @Environment(\.localizer) private var l

  var body: some View {
    let words = l.words
    let rows = ExtensionRequests.rows(request, store: client.store, words) {
      l.providerLabel($0, client.store.providers)
    }
    let reachesSessions = ExtensionRequests.reachesSessions(request)
    if let note = ExtensionRequests.note(request, words) {
      Section { Text(verbatim: note) }
    }
    if !rows.isEmpty {
      Section {
        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
          if let id = row.currentRulesOf {
            LabeledContent(row.label) { CurrentRules(client: client, extension: id) }
          } else if row.isCode {
            LabeledContent(row.label) {
              Text(verbatim: row.value)
                .font(.callout.monospaced())
                .textSelection(.enabled)
                .environment(\.layoutDirection, .leftToRight)
            }
          } else {
            LabeledContent(row.label, value: row.value)
          }
        }
      } footer: {
        if reachesSessions { SectionHint(l.shared("settings.extensions.rules.reachNote")) }
      }
    } else if reachesSessions {
      Section { Text(verbatim: l.shared("settings.extensions.rules.reachNote")) }
    }
  }
}

/// The current rules of the package a rules request replaces, read from the library as they stand now: the rules, else
/// that they are being read, or that they could not be.
private struct CurrentRules: View {
  let client: DeviceClient
  @State private var model: PackageRulesModel
  @Environment(\.localizer) private var l

  init(client: DeviceClient, extension id: String) {
    self.client = client
    _model = State(initialValue: PackageRulesModel(extension: id))
  }

  var body: some View {
    Group {
      switch model.state {
      case .loading:
        Text(verbatim: l.shared("dialog.sessionRequest.extension.rulesLoading")).foregroundStyle(.secondary)
      case .failed:
        Text(verbatim: l.shared("dialog.sessionRequest.extension.rulesFailed")).foregroundStyle(.secondary)
      case .ready(let rules, _, _):
        Text(
          verbatim: ExtensionRequests.rulesText(rules, store: client.store, l.words) {
            l.providerLabel($0, client.store.providers)
          })
      }
    }
    .task { await model.follow(client) }
  }
}
