import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A row's name with its badges after it, the badges going under the name where the line is too narrow, wrapping there
/// where even they do not fit a line.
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
        FlowLayout(spacing: 6) { badges }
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

/// A group's heading with its count.
struct GroupHeader: View {
  var title: String
  var count: Int
  @Environment(\.localizer) private var l

  var body: some View {
    HStack {
      Text(verbatim: title)
      Text(verbatim: l.number(count)).foregroundStyle(.secondary)
    }
  }
}
