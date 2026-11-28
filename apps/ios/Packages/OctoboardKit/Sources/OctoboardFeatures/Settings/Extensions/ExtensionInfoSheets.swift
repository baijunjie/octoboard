import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A package's stored versions, newest first, the current one marked; for a package from a marketplace still added,
/// Update automatically and Update now; a built-in package, or one whose marketplace was removed, says why it is not
/// updated here.
struct ExtensionVersionsSheet: View {
  let client: DeviceClient
  let library: ExtensionLibrary
  var pkg: ControlOutput.ExtensionPackage
  var onClose: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts

  var body: some View {
    SheetFrame(title: l.shared("settings.extensions.versions.title"), onClose: onClose) {
      Form {
        Section {
          Text(verbatim: l.shared("settings.extensions.versions.intro", l.isolated(pkg.name)))
        }
        Section {
          ForEach(pkg.versions.reversed(), id: \.id) { version in
            LabeledContent {
              if version.id == pkg.currentVersion {
                SoftBadge(l.shared("settings.extensions.versions.current"), tint: .accentColor)
              } else {
                SoftBadge(l.shared("settings.extensions.versions.kept"))
              }
            } label: {
              Text(verbatim: version.version ?? l.shared("settings.extensions.version.none"))
                .font(.body.monospaced())
            }
          }
        } header: {
          Text(verbatim: l.shared("settings.extensions.versions.list"))
        }
        if ExtensionModel.updatable(pkg) {
          Section {
            SettingSwitchRow(
              id: "auto-update", label: l.shared("settings.extensions.autoUpdate.label"),
              description: l.shared(
                pkg.autoUpdate
                  ? "settings.extensions.autoUpdate.description.on" : "settings.extensions.autoUpdate.description.off"),
              isOn: pkg.autoUpdate
            ) { autoUpdate in
              client.perform(
                .setExtensionAutoUpdate(.init(extension: pkg.id, autoUpdate: autoUpdate)),
                failureTitle: l.shared("settings.extensions.autoUpdate.failedTitle"))
            }
          }
          Section {
            Button {
              Task { await ExtensionUpdate.run(pkg, library: library, client: client, l, toasts: toasts) }
            } label: {
              Text(verbatim: l.shared("settings.extensions.update.now"))
                .pendingLabel(library.updating.contains(pkg.id))
            }
            .disabled(library.updating.contains(pkg.id))
          } footer: {
            Text(
              verbatim: l.shared(
                "settings.extensions.update.description", l.isolated(l.shared("settings.extensions.update.now"))))
          }
        } else {
          Section {
            Text(
              verbatim: l.shared(
                pkg.origin == .builtIn
                  ? "settings.extensions.versions.builtIn" : "settings.extensions.versions.marketplaceGone")
            )
            .foregroundStyle(.secondary)
          }
        }
      }
    }
  }
}

// MARK: - Support by agent

/// How each agent Settings lists takes skills, a plugin's MCP servers, connectors (given wherever those are) and whole
/// plugins, and whether a server the library gives wins over the account's own of its name; then what each state means.
struct AgentSupportSheet: View {
  let client: DeviceClient
  var onClose: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let rows = ExtensionModel.supportRows(added: client.store.settings?.addedAgents, providers: client.store.providers)
    SheetFrame(title: l.shared("settings.extensions.group.support"), onClose: onClose) {
      List {
        ForEach(rows) { row in
          Section {
            delivery("settings.extensions.support.skills", row.skills)
            delivery("settings.extensions.support.mcpServers", row.mcpServers)
            delivery("settings.extensions.support.connectors", row.mcpServers)
            delivery("settings.extensions.support.plugins", row.plugins)
            LabeledContent(l.shared("settings.extensions.support.overrides")) {
              SoftBadge(
                l.shared(
                  row.overridesAccount
                    ? "settings.extensions.support.overridesYes" : "settings.extensions.support.overridesNo"),
                tint: row.overridesAccount ? .green : nil)
            }
          } header: {
            HStack(spacing: 8) {
              AgentMark(agent: row.agent, provider: client.store.provider(row.agent), size: 16)
              Text(verbatim: l.providerLabel(row.agent, client.store.providers))
            }
            .textCase(nil)
          }
        }
        Section {
          ForEach([ControlOutput.ExtensionDelivery.native, .fallback, .unrecognized("")], id: \.rawValue) { state in
            legend(badge: badge(state), note: l.shared("\(ExtensionModel.deliveryKey(state)).note"))
          }
        }
        Section {
          legend(
            badge: SoftBadge(l.shared("settings.extensions.support.overridesYes"), tint: .green),
            note: l.shared("settings.extensions.support.overridesYes.note"))
          legend(
            badge: SoftBadge(l.shared("settings.extensions.support.overridesNo")),
            note: l.shared("settings.extensions.support.overridesNo.note"))
        } header: {
          Text(verbatim: l.shared("settings.extensions.support.overrides"))
        }
      }
    }
  }

  private func delivery(_ key: String, _ value: ControlOutput.ExtensionDelivery) -> some View {
    LabeledContent(l.shared(key)) { badge(value) }
  }

  private func badge(_ delivery: ControlOutput.ExtensionDelivery) -> SoftBadge {
    let tint: Color? =
      switch delivery {
      case .native: .green
      case .fallback: .orange
      default: nil
      }
    return SoftBadge(l.shared(ExtensionModel.deliveryKey(delivery)), tint: tint)
  }

  private func legend(badge: SoftBadge, note: String) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      badge
      Text(verbatim: note).font(.footnote).foregroundStyle(.secondary)
    }
    .accessibilityElement(children: .combine)
  }
}
