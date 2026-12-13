import OctoboardClient
import SwiftUI

/// The composer's @ and skill picker (`MentionPicker`): what it offers, how tall it floats above the composer, and
/// putting a pick in the field.
extension ComposerBar {
  /// What the open picker offers, with the sessions the device knows.
  var mentionOptions: [MentionPicker.Option] {
    composer.mentions.options(
      sessions: client.store.sessions.values, current: session, title: SessionFormat.title,
      location: { other in
        if let project = other.projectId { return client.store.projects[project]?.name }
        return client.store.consoles[other.consoleId]?.name
      })
  }

  /// The most the picker takes above the composer: the room the view leaves above it, never less than about two rows
  /// nor more than about eight.
  var pickerHeight: CGFloat {
    guard availableHeight.isFinite else { return 360 }
    return min(360, max(96, availableHeight - composerHeight))
  }

  /// Reads the mention at the field's caret again, as its text or caret changes or focus comes or goes.
  func syncMentions(_ text: String, _ caret: Int?) {
    composer.mentions.sync(
      text: text, caret: caret, skill: client.store.provider(session.agent)?.capabilities.skillMention,
      project: session.projectId, browse: browse, request: request)
  }

  /// Puts `option` in place of the mention being typed: a directory the picker lists goes on into its entries; anything
  /// else, the folder walked into included, ends it.
  func pick(_ option: MentionPicker.Option) {
    guard let applied = composer.mentions.applying(option, to: text) else { return }
    caretRequest = applied.caret
    text = applied.draft
  }

  /// A Return typed while the picker offers choices picks the first, as the desktop's Enter picks the one moved to.
  func pickFirst() -> Bool {
    guard composer.mentions.isOpen(sending: composer.sending), let first = mentionOptions.first else { return false }
    pick(first)
    return true
  }

  var browse: MentionPicker.Browse {
    MentionPicker.browse(client)
  }
}
