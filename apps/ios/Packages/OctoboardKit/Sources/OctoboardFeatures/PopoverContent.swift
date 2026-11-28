import SwiftUI

extension View {
  /// The content of a popover: a popover on every screen, an iPhone's too, whose arrow the content stays out of. The
  /// arrow is part of the content's safe area, and a view that scrolls would draw under it as it does under a bar;
  /// `scrollEdgeFade()` reads here that it is no bar.
  func popoverContent() -> some View {
    appAccent().environment(\.inPopover, true).presentationCompactAdaptation(.popover)
  }
}

extension EnvironmentValues {
  /// Whether the view is in a popover, where a safe area is the arrow's and not a bar's.
  @Entry var inPopover = false
}
