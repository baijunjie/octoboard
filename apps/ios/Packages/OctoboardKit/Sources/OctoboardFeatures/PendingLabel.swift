import SwiftUI

extension View {
  /// A button's label while the action it gave is on its way (`busy`): held in place, hidden under a spinner, and
  /// told to VoiceOver as changing, as `docs/standards/ui.md` holds a running action's button pending.
  func pendingLabel(_ busy: Bool, plain: Bool = false) -> some View {
    opacity(busy ? 0 : 1)
      .overlay {
        if busy {
          if plain {
            LoadingIndicator.inline()
          } else {
            LoadingIndicator.inlineOnFill()
          }
        }
      }
      .accessibilityAddTraits(busy ? .updatesFrequently : [])
  }
}
