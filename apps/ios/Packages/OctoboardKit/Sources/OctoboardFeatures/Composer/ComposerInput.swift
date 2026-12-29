import OctoboardClient
import SwiftUI

/// What writes into the composer of the session the screen shows from elsewhere ("Text from elsewhere: Quote and Add as
/// context" in `docs/product/message-composer.md`): the Files rows' Add as context. Set by
/// the Files panel while its project's session is selected and shows a composer; nil otherwise.
@MainActor
struct ComposerInput {
  let composer: SessionComposer

  /// How long the announcement of text written in waits: VoiceOver drops one made within about 300 ms of a focus move,
  /// which the sheet or menu closing causes.
  private static let announcementDelay = Duration.seconds(1)

  /// Writes a project entry's path, relative to the project's root, at the end of the composer's text; VoiceOver is
  /// told `announcing`.
  func addContext(_ path: String, announcing: String) {
    composer.addContext(path)
    Self.announce(announcing)
  }

  private static func announce(_ message: String) {
    Task {
      try? await Task.sleep(for: announcementDelay)
      AccessibilityNotification.Announcement(message).post()
    }
  }
}

extension EnvironmentValues {
  @Entry var composerInput: ComposerInput? = nil
  @Entry var panelCoversSession = false
}

@MainActor
struct ComposerReveal: DynamicProperty {
  @Environment(\.viewerNavigation) private var navigation
  @Environment(\.panelCoversSession) private var covered

  func callAsFunction(_ composer: SessionComposer, focus: Bool) {
    guard navigation?.binding.wrappedValue.revealComposer(for: composer.session, panelCoversSession: covered) == true
    else { return }
    if focus { composer.viewerFocusPending = true }
  }
}
