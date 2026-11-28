import OctoboardProtocol

/// A session's known context size and, where its agent gives a window, the share of it in use ("The context-size chip"
/// in `docs/product/session-context.md`).
public struct SessionContextUsage: Equatable, Sendable {
  public enum Level: Equatable, Sendable {
    case normal
    case high
    case critical
  }

  public struct Window: Equatable, Sendable {
    public let size: Int
    /// A whole percentage from 0 through 100.
    public let percent: Int
    public let remaining: Int

    public var level: Level {
      if percent > 80 { return .critical }
      return percent > 50 ? .high : .normal
    }
  }

  public let tokens: Int
  public let window: Window?

  /// Nil for an unknown or zero size, which shows nothing.
  public init?(_ context: ControlOutput.SessionContext?) {
    guard let context, context.tokens > 0 else { return nil }
    tokens = context.tokens
    window = context.window.flatMap { size in
      guard size > 0 else { return nil }
      // The daemon sends the agent's own share with every window. Working it out is only a fallback.
      let percent = context.usedPercent ?? Int((min(1, Double(context.tokens) / Double(size)) * 100).rounded())
      return Window(size: size, percent: min(100, max(0, percent)), remaining: max(0, size - context.tokens))
    }
  }
}
