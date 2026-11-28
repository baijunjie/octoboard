import OctoboardClient
import SwiftUI

/// What writes into the composer of the session the screen shows from elsewhere ("Text from elsewhere: Quote and Add as
/// context" in `docs/product/message-composer.md`): the file viewer's Quote and the Files rows' Add as context. Set by
/// the Files panel while its project's session is selected and shows a composer; nil otherwise, where neither is
/// offered.
@MainActor
struct ComposerInput {
  let composer: SessionComposer

  /// How long the announcement of text written in waits: VoiceOver drops one made within about 300 ms of a focus move,
  /// which the sheet or menu closing causes.
  private static let announcementDelay = Duration.seconds(1)

  /// Writes `text` as a block quote at the end of the composer's text, which takes keyboard focus as it next shows;
  /// VoiceOver is told `announcing`, the composer being out of view behind the panel.
  func quote(_ text: String, announcing: String) {
    composer.quote(text)
    Self.announce(announcing)
  }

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
}
