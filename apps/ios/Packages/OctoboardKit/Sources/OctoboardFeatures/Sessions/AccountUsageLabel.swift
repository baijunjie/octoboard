import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// An account to run on as an option of a `LabeledPicker`: its usage bar, its name, its note under the name and what
/// VoiceOver says. The caller tags it.
@MainActor
func accountOption(
  _ l: Localizer, agent: String, name: String, quota: ControlOutput.AccountQuota?,
  exhaustedBy: ControlOutput.QuotaWindow?, note: AccountOptionNote, disabled: Bool, keepsMarkRoom: Bool = false,
  providers: [ControlOutput.ProviderInfo], now: Int
) -> some View {
  let usage = AccountUsage(agent: agent, quota: quota, exhaustedBy: exhaustedBy, providers: providers, now: now)
  return AccountUsageLabel(agent: agent, name: name, usage: usage, disabled: disabled, keepsMarkRoom: keepsMarkRoom)
    .pickerDetail(
      name: name, detail: note.shown,
      spoken: l.accountSpoken(note, usage: usage, agent: agent, providers: providers, now: now)
    )
    .pickerOptionDisabled(disabled)
    .pickerMark(width: usage == nil ? nil : AccountMenuMark.size.width)
}

/// What is said of an account beside its usage.
struct AccountOptionNote: Equatable {
  /// How the account stands to the session, said before the rest, such as that the session is on it.
  var status: String?
  var text: String?
  /// Whether `text` is why the account cannot be used as it is, which VoiceOver then says in place of its usage.
  var replacesUsage = false

  var shown: String? { Self.joined(status, text) }

  static func joined(_ status: String?, _ text: String?) -> String? {
    let parts = [status, text].compactMap { $0 }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
  }
}

/// An account in a picker: its usage bar before its name, in the menu and in the collapsed row.
struct AccountUsageLabel: View {
  let agent: String
  let name: String
  /// Nil for an agent whose plan quota is not read.
  let usage: AccountUsage?
  /// Whether the menu offers it disabled, which fades its name but not an image that keeps its own colours.
  var disabled = false
  /// Whether an account with no bar keeps the room of a mark, for a menu whose Automatic has one.
  var keepsMarkRoom = false
  @Environment(\.showsPickerValue) private var isValue

  var body: some View {
    if isValue {
      HStack(spacing: pickerMarkSpacing) {
        if let usage { AccountMenuMark(kind: .usage(usage, agent: agent)).accessibilityHidden(true) }
        Text(verbatim: name)
      }
    } else if usage != nil || keepsMarkRoom {
      Label {
        Text(verbatim: name)
      } icon: {
        if let usage {
          AccountMenuMark(kind: .usage(usage, agent: agent), faded: disabled)
        } else {
          Image("BlankMenuMark", bundle: .main)
        }
      }
    } else {
      Text(verbatim: name)
    }
  }
}

extension Localizer {
  /// What VoiceOver says of an account after its name: its status, then what remains of its usage, or its note where
  /// that stands in for the usage or there is none to say.
  func accountSpoken(
    _ note: AccountOptionNote, usage: AccountUsage?, agent: String, providers: [ControlOutput.ProviderInfo], now: Int
  ) -> String? {
    let remaining =
      note.replacesUsage ? nil : usage.flatMap { usageSummary($0, agent: agent, providers: providers, now: now) }
    return AccountOptionNote.joined(note.status, remaining ?? note.text)
  }

  /// What VoiceOver says of an account's usage (the desktop's `accountUsage`): what remains of its windows, nil where the
  /// bar is empty, or, for a used-up account, which limit it reached and when that resets, whatever its bar shows.
  func usageSummary(_ usage: AccountUsage, agent: String, providers: [ControlOutput.ProviderInfo], now: Int) -> String?
  {
    let naming = providers.first { $0.id == agent }?.quotaWindows
    if let window = usage.exhaustedBy {
      let quota = windowPhrase(window, naming: naming, windows: usage.windows)
      guard let resets = resets(window, now: now) else { return shared("quota.usedUpDetail", quota) }
      return shared("quota.usedUpDetailResets", quota, resets)
    }
    let headline = { (layer: AccountUsage.Layer) in
      let label = QuotaPresentation.label(layer.window, naming: naming, windows: usage.windows)
      return quotaHeadline(label.map(windowLabel) ?? "", percent: layer.remaining)
    }
    guard let main = usage.main else { return nil }
    guard let thin = usage.thin else { return headline(main) }
    return shared("quota.usageSummary", headline(main), headline(thin))
  }
}

/// A mark as wide as a usage bar, drawn as an image: a native menu shows nothing else beside a title. It is drawn again
/// as the appearance or the direction changes. In a menu it must not be hidden from accessibility: that takes the whole
/// action away from VoiceOver, which never reads an action's image.
struct AccountMenuMark: View {
  enum Kind: Equatable {
    case usage(AccountUsage, agent: String)
    /// The picker's Automatic, its mark centred over the bars.
    case automatic
  }

  /// Narrower than the desktop's bar: a menu centres the image in a column beside its checkmark, and on iPad a wider
  /// one all but touches it.
  nonisolated static let size = CGSize(width: 26, height: 16)

  let kind: Kind
  /// Drawn as faint as a disabled option's name.
  var faded = false
  @Environment(\.colorScheme) private var scheme
  @Environment(\.colorSchemeContrast) private var contrast
  @Environment(\.layoutDirection) private var direction
  @Environment(\.displayScale) private var scale

  var body: some View {
    #if canImport(UIKit)
      let traits = UITraitCollection {
        $0.userInterfaceStyle = scheme == .dark ? .dark : .light
        $0.accessibilityContrast = contrast == .increased ? .high : .normal
        $0.displayScale = scale
      }
      Image(
        uiImage: AccountMenuMarkImage.image(
          kind, traits: traits, rightToLeft: direction == .rightToLeft, faded: faded)
      )
      .renderingMode(.original)
    #else
      EmptyView()
    #endif
  }
}

#if canImport(UIKit)
  /// Draws the marks of `AccountMenuMark`, the bars as the desktop's `AccountUsageBar`: 4 and 3 pt tall, 2 pt apart,
  /// each track with a hairline edge that the fill covers.
  enum AccountMenuMarkImage {
    private static let size = AccountMenuMark.size
    /// As a disabled `LabeledPicker` fades its row.
    private static let fadedAlpha: CGFloat = 0.5
    private static let mainHeight: CGFloat = 4
    private static let thinHeight: CGFloat = 3
    private static let gap: CGFloat = 2

    static func image(
      _ kind: AccountMenuMark.Kind, traits: UITraitCollection, rightToLeft: Bool, faded: Bool = false
    ) -> UIImage {
      let scale = max(1, traits.displayScale)
      let format = UIGraphicsImageRendererFormat(for: traits)
      format.scale = scale
      format.opaque = false
      return UIGraphicsImageRenderer(size: size, format: format).image { context in
        if faded {
          context.cgContext.setAlpha(fadedAlpha)
          context.cgContext.beginTransparencyLayer(auxiliaryInfo: nil)
        }
        defer { if faded { context.cgContext.endTransparencyLayer() } }
        switch kind {
        case .automatic:
          let mark = UIImage(named: "AutomaticAccountMenuMark", in: .main, compatibleWith: traits)
          mark?.draw(in: CGRect(x: (size.width - size.height) / 2, y: 0, width: size.height, height: size.height))
        case .usage(let usage, let agent):
          let fill =
            usage.exhaustedBy != nil
            ? UIColor.systemGray : UIColor(named: "AgentColour/\(agent)", in: .main, compatibleWith: traits) ?? .label
          let height = mainHeight + (usage.thin == nil ? 0 : gap + thinHeight)
          // On a whole pixel, so the bars' edges stay sharp.
          let top = ((size.height - height) / 2 * scale).rounded(.down) / scale
          let bar = { (layer: AccountUsage.Layer?, y: CGFloat, height: CGFloat) in
            draw(
              layer?.remaining, in: CGRect(x: 0, y: y, width: size.width, height: height),
              fill: fill.resolvedColor(with: traits), traits: traits, rightToLeft: rightToLeft,
              context: context.cgContext)
          }
          bar(usage.main, top, mainHeight)
          if let thin = usage.thin { bar(thin, top + mainHeight + gap, thinHeight) }
        }
      }
      .withRenderingMode(.alwaysOriginal)
    }

    private static func draw(
      _ percent: Int?, in track: CGRect, fill: UIColor, traits: UITraitCollection, rightToLeft: Bool, context: CGContext
    ) {
      let capsule = UIBezierPath(roundedRect: track, cornerRadius: track.height / 2)
      context.saveGState()
      defer { context.restoreGState() }
      capsule.addClip()
      UIColor.systemFill.resolvedColor(with: traits).setFill()
      capsule.fill()
      let edge = UIBezierPath(
        roundedRect: track.insetBy(dx: 0.5, dy: 0.5), cornerRadius: (track.height - 1) / 2)
      UIColor.label.resolvedColor(with: traits).withAlphaComponent(0.25).setStroke()
      edge.stroke()
      guard let percent, percent > 0 else { return }
      let width = track.width * CGFloat(percent) / 100
      let filled = CGRect(
        x: rightToLeft ? track.maxX - width : track.minX, y: track.minY, width: width, height: track.height)
      fill.setFill()
      UIBezierPath(roundedRect: filled, cornerRadius: min(width, track.height) / 2).fill()
    }
  }
#endif
