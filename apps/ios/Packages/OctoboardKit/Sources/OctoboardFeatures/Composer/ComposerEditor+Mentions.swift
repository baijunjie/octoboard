import OctoboardClient
import SwiftUI

extension ComposerEditor {
  /// Keep the replacement target alive while the sheet's search field has focus. Only an explicit pick
  /// supplies a choice. Cancel and interactive dismissal both leave it nil.
  @MainActor
  final class MentionDraft {
    let picker: MentionPicker
    let original: String
    let caret: Int
    let history: Int
    let answerKey: String?
    var choice: MentionPicker.Option?

    init(editor: ComposerEditor, caret: Int) {
      self.caret = caret
      picker = editor.composer?.mentions ?? MentionPicker(session: editor.session.id)
      original = editor.draft
      history = editor.history
      answerKey = editor.answerKey
    }
  }

  var mentionIsStale: Bool {
    guard let mention else { return false }
    return readOnly || mention.picker.session != session.id || mention.answerKey != answerKey
      || mention.history != history || mention.original != draft
      || (composer.map { $0.sending || $0.histories != mention.history || $0.draft != mention.original } ?? false)
  }

  func offerMention(in text: String, caret: Int) {
    guard mention == nil, !readOnly, focused else { return }
    let skill = client.store.provider(session.agent)?.capabilities.skillMention
    guard let token = Mentions.token(in: text, caret: caret, skill: skill) else {
      if suppressed != nil { suppressed = nil }
      return
    }
    if suppressed?.start == token.start, suppressed?.skillPrefix == token.skillPrefix { return }
    guard ComposerDraft.fieldText(of: draft) == text else { return }
    let pending = MentionDraft(editor: self, caret: caret)
    pending.picker.sync(
      text: text, caret: caret, skill: skill, project: session.projectId, browse: MentionPicker.browse(client),
      request: { [client] body throws(RequestError) in try await client.request(body) })
    mention = pending
    focused = false
    showingMentions = true
  }

  func finishMention() {
    guard let mention else { return }
    defer {
      mention.picker.close()
      self.mention = nil
    }
    guard !mentionIsStale, let token = mention.picker.token else { return }
    // Restoring focus reports the same caret again, including after inserting a skill before whitespace.
    suppressed = token
    if let choice = mention.choice, let applied = mention.picker.applying(choice, to: mention.original) {
      caretRequest = applied.caret
      draft = applied.draft
    } else {
      caretRequest = mention.caret
    }
    focused = true
  }
}
