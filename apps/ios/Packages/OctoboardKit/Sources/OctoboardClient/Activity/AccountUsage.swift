import OctoboardProtocol

/// What the usage bar before an account's name in a picker shows (the desktop UI's `quota/accountUsage.tsx` and
/// `usageBarLayers`): what remains of the 5-hour window with the account-wide weekly one beneath it, or, for an account
/// without a 5-hour window, of its weekly window or credit pool alone.
public struct AccountUsage: Equatable, Sendable {
  /// One bar: its window and how much of it is left, a whole percent.
  public struct Layer: Equatable, Sendable {
    public var window: ControlOutput.QuotaWindow
    public var remaining: Int
  }

  /// Nil where there is nothing to draw, which leaves an empty track: no reading, one that failed or is out of date, an
  /// account not logged in, or one with only a model's own windows.
  public var main: Layer?
  public var thin: Layer?
  /// The window that keeps the account from being used, which greys the bars.
  public var exhaustedBy: ControlOutput.QuotaWindow?
  /// Every window of the reading, by which its windows are named.
  public var windows: [ControlOutput.QuotaWindow]

  /// The usage of an account of `agent`; nil for an agent whose plan quota is not read, which has no bar at all.
  public init?(
    agent: String, quota: ControlOutput.AccountQuota?, exhaustedBy: ControlOutput.QuotaWindow?,
    providers: [ControlOutput.ProviderInfo], now: Int
  ) {
    guard QuotaListing.hasPlanQuota(providers, agent: agent) else { return nil }
    self.exhaustedBy = exhaustedBy
    windows = quota?.windows ?? []
    guard let quota, quota.unavailable == nil else { return }
    let layer = { Layer(window: $0, remaining: QuotaPresentation.remainingPercent($0, now: now)) }
    if let layers = QuotaPresentation.layers(quota.windows) {
      main = layer(layers.session)
      thin = layers.weekly.map(layer)
    } else {
      let single = quota.windows.first { $0.kind == .weekly } ?? quota.windows.first { $0.kind == .creditPeriod }
      main = single.map(layer)
    }
  }
}
