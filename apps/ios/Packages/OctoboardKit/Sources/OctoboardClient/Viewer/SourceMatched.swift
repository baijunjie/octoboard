import Foundation

/// Something worked out from a source in the background (a code block's highlighting), kept with the source it was
/// worked out from, so it is shown only while it still matches: text that streams on or a file read again shows plain
/// until its own result is in, never an earlier text's.
public struct SourceMatched<Source: Equatable, Value> {
  public let source: Source
  public let value: Value

  public init(source: Source, value: Value) {
    self.source = source
    self.value = value
  }

  /// The value, while `current` is the source it was worked out from; nil otherwise.
  public func value(for current: Source) -> Value? {
    source == current ? value : nil
  }
}

extension SourceMatched: Sendable where Source: Sendable, Value: Sendable {}
