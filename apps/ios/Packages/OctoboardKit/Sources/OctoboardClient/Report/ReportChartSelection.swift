/// The place a chart's tooltip is shown at: a tap shows it, one on the place shown puts it away, one elsewhere moves it.
public struct HeldSelection<Place: Equatable> {
  public private(set) var place: Place?

  public init(place: Place? = nil) {
    self.place = place
  }

  public mutating func tap(_ tapped: Place) {
    place = tapped == place ? nil : tapped
  }
}
