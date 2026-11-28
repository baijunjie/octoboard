import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A row's name with its badges after it, the badges going under the name where the line is too narrow.
struct WrappingBadges<Badges: View>: View {
  var name: String
  @ViewBuilder var badges: Badges

  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 6) {
        Text(verbatim: name).lineLimit(1)
        badges
      }
      VStack(alignment: .leading, spacing: 3) {
        Text(verbatim: name)
        HStack(spacing: 6) { badges }
      }
    }
  }
}

/// The switch that turns a package on or off; a failure is an error alert.
struct PackageSwitch: View {
  let client: DeviceClient
  var pkg: ControlOutput.ExtensionPackage
  @Environment(\.localizer) private var l

  var body: some View {
    Toggle(
      isOn: Binding(
        get: { pkg.enabled },
        set: { enabled in
          client.perform(
            .setExtensionEnabled(.init(extension: pkg.id, enabled: enabled)),
            failureTitle: l.shared(ExtensionWords.enabledFailedTitle(pkg)))
        })
    ) {
      Text(verbatim: l.shared("settings.extensions.enabled.label", l.isolated(pkg.name)))
    }
    .labelsHidden()
  }
}

/// What a package's automatic updates and rules say: the rules one a line, or that there are none; nothing while its
/// rules have not been read.
struct PackageDetails: View {
  let client: DeviceClient
  var pkg: ControlOutput.ExtensionPackage
  var rules: [ControlOutput.ExtensionRule]?
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      if ExtensionModel.updatable(pkg), pkg.autoUpdate {
        Text(verbatim: l.shared("settings.extensions.autoUpdate.on"))
      }
      if let rules {
        if rules.isEmpty {
          Text(verbatim: l.shared("settings.extensions.rules.reachesNone"))
        } else {
          HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(verbatim: l.shared("settings.extensions.rules.label"))
            VStack(alignment: .leading, spacing: 2) {
              ForEach(Array(rules.enumerated()), id: \.offset) { _, rule in
                Text(verbatim: ExtensionRuleWording.line(rule, client: client, l))
              }
            }
          }
        }
      }
    }
    .font(.footnote)
    .foregroundStyle(.secondary)
  }
}

/// One rule in a line, as the section words it.
enum ExtensionRuleWording {
  @MainActor
  static func line(_ rule: ControlOutput.ExtensionRule, client: DeviceClient, _ l: Localizer) -> String {
    ExtensionModel.ruleLine(rule, consoles: client.store.consoles, words: l.words) {
      l.providerLabel($0, client.store.providers)
    }
  }
}

/// Updating one package and saying what came of it: a notice that it was updated or is up to date, a failure an error
/// alert.
enum ExtensionUpdate {
  @MainActor
  static func run(
    _ pkg: ControlOutput.ExtensionPackage, library: ExtensionLibrary, client: DeviceClient, _ l: Localizer,
    toasts: ToastCenter?
  ) async {
    do {
      guard let outcome = try await library.update(pkg, client: client) else { return }
      let name = l.isolated(pkg.name)
      let message =
        switch outcome {
        case .current: l.shared("settings.extensions.update.current", name)
        case .updated(let version?): l.shared("settings.extensions.update.done", name, l.isolated(version))
        case .updated(nil): l.shared("settings.extensions.update.doneUnversioned", name)
        }
      toasts?.show(kind: "extensions", message)
    } catch {
      client.report(error as? RequestError ?? .connectionLost, title: l.shared(ExtensionWords.updateFailedTitle(pkg)))
    }
  }
}
