import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The import of a configuration document, after the daemon inspected it ("The import review" in
/// `docs/product/configuration-export-and-import-dialogs.md`): a review of what the file brings, with a choice for each
/// project, account and section, then the progress of the import while it runs and the result when it is done. Where a
/// setting changed after the file was read, the import is refused and the file is to be chosen and read again.
struct ImportConfigurationScreen: View {
  let client: DeviceClient
  @Bindable var flow: ConfigurationImportFlow
  /// Goes back to choosing the file, over which the failure that sent it there is shown.
  var onChooseAgain: (DialogFailure) -> Void
  @State private var attempted = false
  @State private var failure: DialogFailure?
  @Environment(\.localizer) private var l
  @Environment(\.clientSettings) private var clientSettings

  var body: some View {
    Form {
      switch flow.stage {
      case .review: review
      case .importing: ImportProgressView(client: client, flow: flow)
      case .result(let result): ImportResultView(client: client, flow: flow, result: result)
      }
    }
    .navigationTitle(l.shared(isResult ? "configuration.import.result.title" : "configuration.import.title"))
    .navigationBarTitleDisplayModeInline()
    .navigationBarBackButtonHidden(isImporting)
    .dialogFailure($failure)
  }

  private var isResult: Bool {
    if case .result = flow.stage { true } else { false }
  }

  private var isImporting: Bool {
    if case .importing = flow.stage { true } else { false }
  }

  private var windows: Bool { client.store.hostPaths.windows }

  @ViewBuilder
  private var review: some View {
    let state = flow.review
    Section {
      Text(verbatim: l.shared("configuration.import.review.intro", l.isolated(flow.fileName)))
    }
    if state.carriedParts.count > 1 {
      Section {
        ForEach(state.carriedParts, id: \.rawValue) { part in
          Toggle(isOn: partBinding(part)) {
            HStack {
              Text(verbatim: l.shared(Self.label(part)))
              if attention(part) {
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                  .accessibilityLabel(l.shared("configuration.import.tab.attentionTip"))
              }
            }
          }
        }
      } header: {
        Text(verbatim: l.shared("configuration.import.include.label"))
      }
    }
    ForEach(state.importedParts, id: \.rawValue) { part in
      switch part {
      case .consoles: ImportConsolesReview(client: client, review: $flow.review, attempted: attempted)
      case .settings: ImportSettingsReview(client: client, review: $flow.review, document: flow.document)
      case .accounts: ImportAccountsReview(client: client, review: $flow.review, attempted: attempted)
      case .connectors: ImportConnectorsReview(connectors: flow.review.inspection.connectors ?? [])
      }
    }
    Section {
      Button {
        apply()
      } label: {
        HStack {
          Spacer()
          Text(verbatim: l.shared("configuration.import.review.submit")).fontWeight(.semibold)
          Spacer()
        }
      }
      .disabled(state.nothingToImport)
    }
  }

  static func label(_ part: ImportPart) -> String {
    switch part {
    case .consoles: "configuration.import.tab.consoles"
    case .settings: "settings.title"
    case .accounts: "settings.section.accounts"
    case .connectors: "configuration.import.tab.connectors"
    }
  }

  private func attention(_ part: ImportPart) -> Bool {
    switch part {
    case .consoles: flow.review.consolesNeedAttention
    case .settings: false
    case .accounts: flow.review.accountsNeedAttention
    case .connectors: flow.review.connectorsNeedAttention
    }
  }

  private func partBinding(_ part: ImportPart) -> Binding<Bool> {
    Binding {
      flow.review.checked[part] == true
    } set: { on in
      flow.review.checked[part] = on
      flow.review.followOffers()
    }
  }

  /// Applies the document. A directory typed for a project or an account that the daemon would refuse stops the import
  /// at the row, which shows its message.
  private func apply() {
    let review = flow.review
    let parts = review.importedParts
    if (parts.contains(.consoles) && review.hasProjectProblem(windows: windows))
      || (parts.contains(.accounts) && review.hasAccountProblem(windows: windows))
    {
      attempted = true
      return
    }
    Task {
      do throws(ConfigurationImportFlow.Refusal) {
        try await flow.apply(settings: clientSettings)
      } catch .conflict {
        // The preview is out of date, and it would conflict again: back to choosing the file, told why.
        onChooseAgain(
          DialogFailure(
            title: l.shared("configuration.import.alertTitle"), message: l.shared("configuration.import.conflict")))
      } catch .failed(let error) {
        failure = l.failure(error, title: l.shared("configuration.import.alertTitle"))
      }
    }
  }
}
