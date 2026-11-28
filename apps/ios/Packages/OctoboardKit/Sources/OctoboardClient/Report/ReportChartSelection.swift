import Foundation

/// The place a chart's tooltip is shown at, from what the chart reports while a finger is on it: the place under the
/// finger, then nothing when it lifts. The place stays after the finger lifts, so a tap's tooltip does not vanish at
/// once; a touch that begins and ends on the place shown, without moving to another, puts it away. A touch elsewhere,
/// or a drag that leaves the place shown, moves it.
public struct HeldSelection<Place: Equatable> {
  public private(set) var place: Place?
  /// The touch under way: the place shown when it began, and whether it reached another.
  private var touch: (start: Place?, moved: Bool)?

  public init(place: Place? = nil) {
    self.place = place
  }

  /// What the chart reports: the place under the finger, or nil once it lifts.
  public mutating func report(_ reported: Place?) {
    guard let reported else {
      lift()
      return
    }
    if touch == nil { touch = (place, false) }
    if reported != touch?.start { touch?.moved = true }
    place = reported
  }

  /// The finger lifted.
  public mutating func lift() {
    guard let touch else { return }
    self.touch = nil
    if touch.start != nil, !touch.moved { place = nil }
  }
}
