import OctoboardClient
import OctoboardProtocol
import SwiftUI

#if os(iOS)
  import UIKit
  import UniformTypeIdentifiers
#endif

/// The composer's editor ("The editor" in `docs/product/message-composer.md`): the draft's text with a chip for each
/// mention, image and file where it stands (`ComposerDraft`, drawn by `ComposerChips.swift`), its Markdown shown as it
/// reads (`LiveMarkdown`), lists and quotes edited as the desktop's are (`MarkdownLists`). It grows a line at a time up
/// to `maxLines`, then scrolls.
///
/// What it holds is the draft, markers and all: each chip is one character of the editor's own text, so the caret,
/// selection and deletion take it as one unit. A pick and a chip placed are each one undoable step, and text the
/// composer appends (a quote, Add as context) is not undone, as on the desktop; neither clears the undo history, which
/// starts afresh as `history` changes.
struct ComposerEditor: View {
  @Binding var draft: String
  /// The draft's attachments, which its image and file chips show: their names, and whether they are still on their way.
  var attachments: [ComposerAttachment]
  var placeholder: String
  var name: String
  var maxLines: Int
  var reachable = true
  /// Counts the times the draft became another text to write (`SessionComposer.histories`): as it changes, the
  /// editor's undo history starts afresh, so an undo never brings back what went.
  var history = 0
  @Binding var focused: Bool
  /// Where the caret goes once the draft next changes from outside (a picked mention), in characters of the editor's
  /// text; taken and cleared by the editor.
  @Binding var caretRequest: Int?
  /// A session mention's title as it now reads; nil for a session the device no longer knows, whose chip keeps the
  /// title it had when picked.
  var sessionTitle: (String) -> String? = { _ in nil }
  /// How an attachment still on its way stands, read by VoiceOver after its chip's name; nil once it has arrived.
  var uploadStatus: (ComposerAttachment) -> String? = { _ in nil }
  /// An image or file chip pressed, whose file has arrived.
  var onOpen: (ComposerAttachment) -> Void = { _ in }
  /// An image or file removed for good with its chip, by VoiceOver's Remove or Cancel on it.
  var onRemove: (UUID) -> Void = { _ in }
  /// The chips of a copied selection's draft (`ComposerClip`), written to the clipboard beside its text.
  var onCopy: (String) -> ComposerClip? = { _ in nil }
  /// Takes a clip pasted, its files held by the composer: the draft to insert; nil pastes the clipboard's text.
  var onPaste: (ComposerClip) -> String? = { _ in nil }
  /// A raw clipboard image, or nil on a failed read. Absent when images are unsupported.
  var onPasteImage: (@MainActor (Data?) -> Void)?
  /// Whether a message is on its way, while the text is read-only (`SessionComposer.type`): no paste, and no Remove or
  /// Cancel on a chip.
  var readOnly = false
  /// Given the editor's way to put a chip's marker at its caret while it shows, and nil as it goes.
  var onPlacer: ((@MainActor (String) -> Bool)?) -> Void = { _ in }
  let client: DeviceClient
  let session: ControlOutput.Session
  var composer: SessionComposer?
  var answerKey: String?
  @State var mention: MentionDraft?
  @State var showingMentions = false
  @State var suppressed: Mentions.Token?
  @Environment(\.localizer) var l

  var body: some View {
    #if os(iOS)
      ComposerTextView(editor: self)
        .toastSheet(isPresented: $showingMentions, onDismiss: finishMention) {
          if let mention {
            MentionPickerView(client: client, session: session, picker: mention.picker) { choice in
              guard showingMentions, !mentionIsStale else { return }
              mention.choice = choice
              showingMentions = false
            }
          }
        }
        .onChange(of: mentionIsStale) {
          if mentionIsStale {
            showingMentions = false
            mention?.picker.close()
          }
        }
    #else
      TextField(placeholder, text: $draft, axis: .vertical)
        .lineLimit(1...maxLines)
        .textFieldStyle(.plain)
    #endif
  }
}

#if os(iOS)
  extension ComposerEditor {
    /// Request providers only for an explicit paste. Load in clipboard order so the next chip follows the last.
    static func pasteImages(_ receive: @escaping @MainActor (Data?) -> Void) {
      let images = PasteClipboard.board.itemProviders.filter {
        $0.hasItemConformingToTypeIdentifier(UTType.image.identifier)
      }
      guard !images.isEmpty else { return receive(nil) }
      Task { @MainActor in
        for image in images {
          let data: Data? = await withCheckedContinuation { continuation in
            _ = image.loadDataRepresentation(for: .image) { data, _ in
              continuation.resume(returning: data)
            }
          }
          receive(data)
        }
      }
    }
  }

  /// The editor's text view. A copy writes the selection's text as it sends, and beside it its chips
  /// (`ComposerClip`), which a paste into a composer of the same device brings back; a paste from elsewhere takes plain
  /// text first, then images when supported. Tab and Shift+Tab on a hardware keyboard indent and outdent list items. While the caret is beside an
  /// image or file chip, VoiceOver offers to open it and to remove it (to cancel its upload while it is on its way).
  final class ComposerUITextView: FadingTextView {
    /// The draft of a range of the text, each chip its marker.
    var draftOf: (NSRange) -> String = { _ in "" }
    /// The text a copy writes for a draft, each chip as what it sends.
    var expand: (String) -> String = { $0 }
    var clip: (String) -> ComposerClip? = { _ in nil }
    /// Inserts a pasted clip's chips in place of the selection; false where the clip is not taken.
    var pasteClip: (ComposerClip) -> Bool = { _ in false }
    /// Inserts pasted text in place of the selection, as one undo step.
    var pasteText: (String) -> Void = { _ in }
    var pasteImage: (@MainActor (Data?) -> Void)?
    /// Whether the text is read-only (a message on its way).
    var readOnly: () -> Bool = { false }
    /// Deletes the selection, as one undo step.
    var deleteSelection: () -> Void = {}
    /// Indents (or, given true, outdents) the list items of the selection where `apply`; whether the selection is in a
    /// list, where Tab is taken.
    var listEdit: (_ outdent: Bool, _ apply: Bool) -> Bool = { _, _ in false }
    var chipActions: () -> [UIAccessibilityCustomAction] = { [] }
    /// The text as VoiceOver reads it, each chip by its name; nil without chips.
    var spokenText: () -> String? = { nil }
    var tintChanged: () -> Void = {}
    /// The start of a line's text for an offset inside its leading marks, which show no text to be in; nil elsewhere.
    var textStart: (Int) -> Int? = { _ in nil }

    let markdown = ComposerMarkdownBackground()
    private var viewport = CGSize.zero

    override func layoutSubviews() {
      super.layoutSubviews()
      markdown.frame = bounds
      markdown.setNeedsDisplay()
      guard bounds.width > 0, bounds.height > 0, !isTracking, !isDecelerating else { return }
      let resized = viewport != bounds.size
      viewport = bounds.size
      // The previous width can leave the view scrolled past the end after reflow or deletion. Follow the
      // caret on resize only, leaving manual scrolling through a long draft alone.
      let limit = hasText || isFirstResponder ? max(0, contentSize.height - bounds.height) : 0
      var y = min(limit, max(0, contentOffset.y))
      if resized, isFirstResponder, let selection = selectedTextRange, selection.isEmpty {
        let caret = caretRect(for: selection.end)
        y = min(limit, max(0, min(caret.minY, max(y, caret.maxY - bounds.height))))
      }
      if contentOffset.y != y { contentOffset.y = y }
    }

    /// A point over a line's leading marks (a tap on a quote's or an item's mark, its indentation) resolves to the
    /// start of the line's text, so that no tap puts the caret in them, where it could be taken for a step back.
    override func closestPosition(to point: CGPoint) -> UITextPosition? {
      super.closestPosition(to: point).map(outOfLeadingMarks)
    }

    override func closestPosition(to point: CGPoint, within range: UITextRange) -> UITextPosition? {
      guard let position = super.closestPosition(to: point, within: range) else { return nil }
      let moved = outOfLeadingMarks(position)
      return compare(moved, to: range.end) == .orderedDescending ? position : moved
    }

    private func outOfLeadingMarks(_ position: UITextPosition) -> UITextPosition {
      guard let start = textStart(offset(from: beginningOfDocument, to: position)) else { return position }
      return self.position(from: beginningOfDocument, offset: start) ?? position
    }

    override func copy(_ sender: Any?) {
      guard selectedRange.length > 0 else { return }
      let draft = draftOf(selectedRange)
      var item: [String: Any] = [UTType.utf8PlainText.identifier: expand(draft)]
      if let clip = clip(draft), let data = try? JSONEncoder().encode(clip) {
        item[ComposerClip.pasteboardType] = data
      }
      PasteClipboard.board.setItems([item])
    }

    override func cut(_ sender: Any?) {
      guard selectedRange.length > 0 else { return }
      copy(sender)
      deleteSelection()
    }

    /// A paste goes in as one undo step of its own, past the handling of a typed Return (the picker's pick, a list
    /// continued); none while a message is on its way, when the text is read-only, as the desktop's.
    override func paste(_ sender: Any?) {
      guard !readOnly() else { return }
      let board = PasteClipboard.board
      if let data = board.data(forPasteboardType: ComposerClip.pasteboardType),
        let clip = try? JSONDecoder().decode(ComposerClip.self, from: data), pasteClip(clip)
      {
        return
      }
      if let text = board.string {
        pasteText(ComposerDraft.plain(text))
      } else if let pasteImage, board.hasImages {
        ComposerEditor.pasteImages(pasteImage)
      }
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
      if action == #selector(paste(_:)) {
        guard !readOnly() else { return false }
        return PasteClipboard.board.hasStrings
          || (pasteImage != nil && PasteClipboard.board.hasImages)
          || PasteClipboard.board.contains(pasteboardTypes: [ComposerClip.pasteboardType])
      }
      if action == #selector(pasteAndMatchStyle(_:)) { return false }
      if action == #selector(indentListItems) { return listEdit(false, false) }
      if action == #selector(outdentListItems) { return listEdit(true, false) }
      return super.canPerformAction(action, withSender: sender)
    }

    override var keyCommands: [UIKeyCommand]? {
      let indent = UIKeyCommand(input: "\t", modifierFlags: [], action: #selector(indentListItems))
      let outdent = UIKeyCommand(input: "\t", modifierFlags: .shift, action: #selector(outdentListItems))
      for command in [indent, outdent] { command.wantsPriorityOverSystemBehavior = true }
      return (super.keyCommands ?? []) + [indent, outdent]
    }

    @objc func indentListItems() { _ = listEdit(false, true) }

    @objc func outdentListItems() { _ = listEdit(true, true) }

    override var accessibilityCustomActions: [UIAccessibilityCustomAction]? {
      get { chipActions() + (super.accessibilityCustomActions ?? []) }
      set { super.accessibilityCustomActions = newValue }
    }

    override var accessibilityValue: String? {
      get { spokenText() ?? super.accessibilityValue }
      set { super.accessibilityValue = newValue }
    }

    override func tintColorDidChange() {
      super.tintColorDidChange()
      tintChanged()
    }
  }

  struct ComposerTextView: UIViewRepresentable {
    let editor: ComposerEditor

    func makeCoordinator() -> Coordinator { Coordinator() }

    // SwiftUI controls the represented view's visibility. Keep the editor in a native container
    // so covering the session can hide it from VoiceOver without losing the selection or undo stack.
    final class Container: UIView {
      let field = ComposerUITextView()
    }

    func makeUIView(context: Context) -> Container {
      let container = Container()
      let view = container.field
      view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      NativeScrollEdgeFade.replaceNativeEffects(in: view)
      view.backgroundColor = .clear
      view.insertSubview(view.markdown, at: 0)
      view.textContainerInset = .zero
      view.textContainer.lineFragmentPadding = 0
      view.adjustsFontForContentSizeCategory = true
      // SwiftUI already sizes the editor above the keyboard. Keep scrolling independent of speculative
      // size proposals and let the scroll view scroll only when its actual content exceeds its bounds.
      view.contentInsetAdjustmentBehavior = .never
      view.alwaysBounceVertical = false
      view.delegate = context.coordinator
      view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
      view.setContentHuggingPriority(.defaultHigh, for: .vertical)
      let placeholder = UILabel()
      placeholder.font = Coordinator.bodyFont
      placeholder.adjustsFontForContentSizeCategory = true
      placeholder.textColor = .placeholderText
      placeholder.numberOfLines = 0
      placeholder.isAccessibilityElement = false
      placeholder.translatesAutoresizingMaskIntoConstraints = false
      view.addSubview(placeholder)
      NSLayoutConstraint.activate([
        placeholder.leadingAnchor.constraint(equalTo: view.leadingAnchor),
        placeholder.topAnchor.constraint(equalTo: view.topAnchor),
        placeholder.trailingAnchor.constraint(lessThanOrEqualTo: view.frameLayoutGuide.trailingAnchor),
      ])
      let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tapped(_:)))
      tap.cancelsTouchesInView = false
      tap.delegate = context.coordinator
      view.addGestureRecognizer(tap)
      context.coordinator.attach(view, placeholder: placeholder)
      view.registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitPreferredContentSizeCategory.self]) {
        (view: ComposerUITextView, _) in
        context.coordinator.restyle(redrawChips: true)
      }
      return container
    }

    static func dismantleUIView(_ container: Container, coordinator: Coordinator) {
      coordinator.editor?.onPlacer(nil)
      container.field.undoManager?.removeAllActions(withTarget: coordinator)
    }

    func updateUIView(_ container: Container, context: Context) {
      let coordinator = context.coordinator
      let view = container.field
      view.accessibilityLabel = editor.name
      if editor.reachable {
        if view.superview == nil {
          view.frame = container.bounds
          container.addSubview(view)
        }
      } else if view.superview != nil {
        view.removeFromSuperview()
      }
      view.pasteImage = editor.onPasteImage
      coordinator.editor = editor
      coordinator.update()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView container: Container, context: Context) -> CGSize? {
      let view = container.field
      let width = proposal.width ?? view.bounds.width
      guard width > 0, width.isFinite else { return nil }
      var fitting = view.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
      if view.text.isEmpty {
        // As tall as the placeholder, which wraps at the largest text sizes.
        fitting = max(fitting, context.coordinator.placeholderHeight(width: width))
      }
      let line = Coordinator.bodyFont.lineHeight
      // As tall as its first lines as laid out, which may be taller than the font's line (a chip's, a quote's).
      let most = ceil(context.coordinator.linesHeight(max(1, editor.maxLines), line: line))
      let height = min(max(fitting, ceil(line)), most)
      return CGSize(width: width, height: height)
    }

    /// One undoable replacement of the editor's text: what to put back in which range, and the selection to restore.
    final class Step: NSObject {
      let range: NSRange
      let text: NSAttributedString
      let selection: NSRange

      init(range: NSRange, text: NSAttributedString, selection: NSRange) {
        self.range = range
        self.text = text
        self.selection = selection
      }
    }

    /// A paragraph of the text as last styled: its text, and its spans and hidden marks from its start.
    struct StyledParagraph: Equatable {
      var text: String
      var spans: [LiveMarkdown.Span]
      var hidden: [NSRange]
      var syntax: [NSRange]
      var monospaced: [NSRange]
      var decoration: ComposerDecoration
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
      var editor: ComposerEditor?
      weak var view: ComposerUITextView?
      private weak var placeholder: UILabel?
      /// The draft the editor's text was last written from or read as, and the history it was written in.
      private var shown: String?
      private var history: Int?
      var shownLooks: [ChipLook] = []
      /// The paragraphs as last styled, which the next restyle rewrites only where they changed; and the text and
      /// selection that styling was for.
      var styled: [StyledParagraph] = []
      var styledFor: (text: String, selection: NSRange?)?
      /// The rendering last styled, whose leading marks the caret is kept out of.
      var rendering = LiveMarkdown.Rendering()
      /// Where the caret last rested and in what text, which tells whether it was moved back from a line's text into
      /// its leading marks.
      private var lastCaret: (text: String, offset: Int)?
      /// The chip whose name VoiceOver was told last, and when focus came to the editor.
      private var toldChip: (offset: Int, token: ComposerToken)?
      private var focusedAt: Date?
      private var announcement: Task<Void, Never>?
      /// Set while the editor restyles its text, whose selection it puts back: no change of the user's.
      var restyling = false
      /// Set as a touch begins on an image or file chip that opens, whose tap does not raise the keyboard.
      private var chipTouched = false

      static var bodyFont: UIFont { UIFont.preferredFont(forTextStyle: .body) }

      /// How far down the text's `count`th line ends as laid out, each line past the text's end `line` high.
      func linesHeight(_ count: Int, line: CGFloat) -> CGFloat {
        guard let view, view.textStorage.length > 0, let layout = view.textLayoutManager else {
          return line * CGFloat(count)
        }
        var lines = 0
        var bottom: CGFloat = 0
        layout.enumerateTextLayoutFragments(from: layout.documentRange.location, options: [.ensuresLayout]) {
          fragment in
          for lineFragment in fragment.textLineFragments where lines < count {
            lines += 1
            bottom = fragment.layoutFragmentFrame.minY + lineFragment.typographicBounds.maxY
          }
          return lines < count
        }
        return bottom + line * CGFloat(count - lines)
      }

      /// The placeholder's height at `width`.
      func placeholderHeight(width: CGFloat) -> CGFloat {
        guard let placeholder, placeholder.text?.isEmpty == false else { return 0 }
        return ceil(placeholder.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height)
      }

      func attach(_ view: ComposerUITextView, placeholder: UILabel) {
        self.view = view
        self.placeholder = placeholder
        view.draftOf = { [weak self, weak view] range in
          guard let view else { return "" }
          return self?.draft(of: view.textStorage.attributedSubstring(from: range)) ?? ""
        }
        view.expand = { [weak self] draft in
          ComposerDraft.expanded(draft, attachments: self?.editor?.attachments ?? [])
        }
        view.clip = { [weak self] draft in self?.editor?.onCopy(draft) }
        view.pasteClip = { [weak self] clip in self?.paste(clip) ?? false }
        view.pasteText = { [weak self, weak view] text in
          guard let view else { return }
          view.unmarkText()
          let range = view.selectedRange
          self?.replace(
            range, with: NSAttributedString(string: text),
            selection: NSRange(location: range.location + (text as NSString).length, length: 0))
          view.scrollRangeToVisible(view.selectedRange)
        }
        view.readOnly = { [weak self] in self?.editor?.readOnly ?? false }
        view.textStart = { [weak self, weak view] offset in
          guard let self, let view, self.styledFor?.text == view.text else { return nil }
          return LiveMarkdown.caretOutsideLeadingMarks(self.rendering, caret: offset, from: nil)
        }
        view.deleteSelection = { [weak self, weak view] in
          guard let view else { return }
          self?.replace(
            view.selectedRange, with: NSAttributedString(),
            selection: NSRange(location: view.selectedRange.location, length: 0))
        }
        view.listEdit = { [weak self] outdent, apply in self?.listEdit(outdent: outdent, apply: apply) ?? false }
        view.chipActions = { [weak self] in self?.chipActions() ?? [] }
        view.spokenText = { [weak self] in self?.spokenText() }
        view.tintChanged = { [weak self] in
          // Only attachment images bake in the tint. A presentation can change it for the entire view tree.
          guard let self, !shownLooks.isEmpty else { return }
          restyle(redrawChips: true)
        }
      }

      // MARK: The draft in, and out

      func update() {
        guard let editor, let view else { return }
        placeholder?.text = editor.placeholder
        if history != editor.history || shown == nil {
          history = editor.history
          write(editor.draft)
        } else if editor.draft != shown {
          merge(editor.draft)
        } else if currentLooks() != shownLooks {
          restyle(redrawChips: true)
        }
        if let caret = editor.caretRequest {
          setCaret(characters: caret)
          DispatchQueue.main.async { editor.caretRequest = nil }
        }
        // Keyboard geometry can update SwiftUI mid-transfer, before UIKit reports the new focus.
        // Only act on an explicit change from the last delegate report, and discard superseded requests.
        let requested = editor.focused
        if requested != (focusedAt != nil) {
          DispatchQueue.main.async { [weak self, weak view] in
            guard let self, let view, view.window != nil, self.editor?.focused == requested,
              requested != view.isFirstResponder
            else { return }
            if requested {
              view.becomeFirstResponder()
            } else {
              view.resignFirstResponder()
            }
          }
        }
        editor.onPlacer { [weak self] marker in self?.place(marker) ?? false }
        placeholder?.isHidden = !view.text.isEmpty
      }

      /// Writes `draft` into the editor, each marker a chip, its undo history starting afresh: another text to write.
      /// A caret at the end of the text, an empty one's too, goes to the end of the new one, as on the desktop.
      private func write(_ draft: String) {
        guard let view else { return }
        let selection = view.selectedRange
        let atEnd = selection == NSRange(location: view.textStorage.length, length: 0)
        view.attributedText = attributed(draft)
        let length = (view.text as NSString).length
        view.selectedRange = NSRange(location: atEnd ? length : min(selection.location, length), length: 0)
        shown = draft
        styled = []
        restyle(redrawChips: true)
        view.undoManager?.removeAllActions()
        placeholder?.isHidden = length > 0
      }

      /// Takes `draft`, which the composer changed, replacing only what changed: a pick as one undoable edit, as the
      /// desktop's is; text appended (a quote, Add as context) as no edit of the user's, which no undo takes out, but
      /// which leaves the user's own edits before it to undo. The caret keeps its place in the text around it, and one at
      /// the end of the text stays at its end, scrolled into view, so what the user types next follows what was
      /// appended.
      private func merge(_ draft: String) {
        guard let view else { return }
        view.unmarkText()
        let (range, replacement) = Self.difference(from: view.textStorage, to: attributed(draft))
        let selection = view.selectedRange
        let after = EditorUnit.selection(selection, replacing: range, by: replacement.length)
        if range.length == 0, range.location == view.textStorage.length {
          // Past every range the undo history holds, so its steps still apply as they are.
          view.textStorage.append(replacement)
          view.selectedRange = after
          changed()
        } else {
          replace(range, with: replacement, selection: after)
        }
        shown = draft
        if after != selection { view.scrollRangeToVisible(after) }
      }

      /// The draft as the editor's text: each marker a chip.
      private func attributed(_ draft: String) -> NSAttributedString {
        let text = NSMutableAttributedString()
        for piece in ComposerDraft.pieces(of: draft) {
          switch piece {
          case .text(let value): text.append(NSAttributedString(string: ComposerDraft.plain(value)))
          case .token(let token): text.append(NSAttributedString(attachment: ChipAttachment(token: token)))
          }
        }
        return text
      }

      private static func units(of text: NSAttributedString) -> [EditorUnit] {
        var units = Array(text.string.utf16).map(EditorUnit.code)
        text.enumerateAttribute(.attachment, in: NSRange(location: 0, length: text.length)) { value, range, _ in
          guard let chip = value as? ChipAttachment else { return }
          for offset in range.location..<NSMaxRange(range) { units[offset] = .chip(chip.token) }
        }
        return units
      }

      /// The range of `old` that differs from `new`, and what `new` holds in its place (`EditorUnit.common`).
      static func difference(
        from old: NSAttributedString, to new: NSAttributedString
      ) -> (NSRange, NSAttributedString) {
        let before = units(of: old)
        let after = units(of: new)
        let (prefix, suffix) = EditorUnit.common(before, after)
        let range = NSRange(location: prefix, length: before.count - prefix - suffix)
        let replacement = new.attributedSubstring(
          from: NSRange(location: prefix, length: after.count - prefix - suffix))
        return (range, replacement)
      }

      /// Replaces `range` with `text` as one undoable step, the selection then `selection`; its undo puts back what was
      /// there and the selection before.
      private func replace(_ range: NSRange, with text: NSAttributedString, selection: NSRange) {
        guard let view else { return }
        let storage = view.textStorage
        let old = storage.attributedSubstring(from: range)
        let before = view.selectedRange
        storage.replaceCharacters(in: range, with: text)
        let length = storage.length
        let location = min(selection.location, length)
        view.selectedRange = NSRange(location: location, length: min(selection.length, length - location))
        view.undoManager?.registerUndo(
          withTarget: self, selector: #selector(revert(_:)),
          object: Step(range: NSRange(location: range.location, length: text.length), text: old, selection: before))
        changed()
      }

      @objc private func revert(_ step: Step) {
        replace(step.range, with: step.text, selection: step.selection)
      }

      /// The draft the editor's text holds: each chip its marker.
      private func read() -> String {
        guard let view else { return "" }
        return draft(of: view.attributedText)
      }

      private func draft(of text: NSAttributedString) -> String {
        var written = ""
        text.enumerateAttribute(.attachment, in: NSRange(location: 0, length: text.length)) { value, range, _ in
          if let chip = value as? ChipAttachment {
            written += String(repeating: ComposerDraft.marker(chip.token), count: range.length)
          } else {
            written += ComposerDraft.plain((text.string as NSString).substring(with: range))
          }
        }
        return written
      }

      /// Puts a chip's marker at the caret, in place of any selection, as one undoable step.
      private func place(_ marker: String) -> Bool {
        guard let view else { return false }
        view.unmarkText()
        let range = view.selectedRange
        let end = NSMaxRange(range)
        // Reuse just the first literal space after the selection. Never advance across a line break.
        let reuse =
          marker.hasSuffix(" ") && end < view.textStorage.length
          && (view.textStorage.string as NSString).character(at: end) == 0x20
        let text = attributed(reuse ? String(marker.dropLast()) : marker)
        let caret = range.location + text.length + (reuse ? 1 : 0)
        replace(range, with: text, selection: NSRange(location: caret, length: 0))
        view.scrollRangeToVisible(view.selectedRange)
        return marker.hasSuffix(" ") && !reuse
      }

      /// Inserts a pasted clip's chips in place of the selection, as one undoable step; false for a clip the composer
      /// does not take (from another device).
      private func paste(_ clip: ComposerClip) -> Bool {
        guard let view, let editor, let draft = editor.onPaste(clip) else { return false }
        view.unmarkText()
        let range = view.selectedRange
        let text = attributed(draft)
        replace(range, with: text, selection: NSRange(location: range.location + text.length, length: 0))
        view.scrollRangeToVisible(view.selectedRange)
        return true
      }

      private func changed() {
        guard let view, let editor else { return }
        let draft = read()
        shown = draft
        if draft != editor.draft {
          // A delete and retype can share one deferred caret report. Forget the canceled trigger
          // as soon as it disappears, even when the next one starts at the same offset.
          if let token = editor.suppressed,
            !(view.text ?? "").dropFirst(token.start).hasPrefix(token.skillPrefix ?? "@")
          {
            editor.suppressed = nil
          }
          editor.draft = draft
        }
        restyle(redrawChips: false)
        keepCaretOutOfLeadingMarks()
        placeholder?.isHidden = !view.text.isEmpty
        reportCaret()
      }

      // MARK: Lists

      /// Makes a list edit (`MarkdownLists`) as one undoable step: its changes, made from the last, then its selection.
      private func apply(_ edit: MarkdownLists.Edit) {
        guard let view else { return }
        guard let start = edit.changes.map(\.range.location).min(),
          let end = edit.changes.map({ NSMaxRange($0.range) }).max()
        else {
          view.selectedRange = edit.selection
          return
        }
        let union = NSRange(location: start, length: end - start)
        let replacement = NSMutableAttributedString(attributedString: view.textStorage.attributedSubstring(from: union))
        for change in edit.changes.reversed() {
          replacement.replaceCharacters(
            in: NSRange(location: change.range.location - start, length: change.range.length), with: change.text)
        }
        replace(union, with: replacement, selection: edit.selection)
      }

      private func listEdit(outdent: Bool, apply: Bool) -> Bool {
        guard let view, view.markedTextRange == nil else { return false }
        let text = view.text ?? ""
        let selection = view.selectedRange
        guard
          let edit = outdent
            ? MarkdownLists.outdent(in: text, selection: selection)
            : MarkdownLists.indent(in: text, selection: selection)
        else { return false }
        if apply { self.apply(edit) }
        return true
      }

      // MARK: The caret

      /// Moves a caret put inside a line's leading marks, which show no text to be in, out of them while the editor has
      /// focus and no input method composes (`LiveMarkdown.caretOutsideLeadingMarks`): one stepped back a unit from
      /// the start of the line's text goes on to the end of the line before, so whatever stepped it — a hardware arrow,
      /// VoiceOver's character navigation, the keyboard's trackpad — can take it back past the marks as past any line's
      /// start; one put there otherwise (Home, a braille display's cursor routing, a line up or down) goes to the start
      /// of the line's text. A tap never puts it there: the text view resolves a point over the marks to the start of
      /// the line's text (`ComposerUITextView.closestPosition(to:)`).
      func keepCaretOutOfLeadingMarks() {
        guard let view, view.isFirstResponder, view.markedTextRange == nil, view.selectedRange.length == 0,
          styledFor?.text == view.text
        else {
          lastCaret = nil
          return
        }
        let text = view.text ?? ""
        let previous = lastCaret.flatMap { $0.text == text ? $0.offset : nil }
        if let caret = LiveMarkdown.caretOutsideLeadingMarks(
          rendering, caret: view.selectedRange.location, from: previous)
        {
          lastCaret = (text, caret)
          view.selectedRange = NSRange(location: caret, length: 0)
          view.scrollRangeToVisible(view.selectedRange)
        } else {
          lastCaret = (text, view.selectedRange.location)
        }
      }

      private func setCaret(characters: Int) {
        guard let view else { return }
        let text = view.text ?? ""
        let offset = String(text.prefix(characters)).utf16.count
        view.selectedRange = NSRange(location: min(offset, (text as NSString).length), length: 0)
        restyle(redrawChips: false)
        reportCaret()
      }

      /// The caret in characters of the editor's text; nil while it holds a selection.
      private var caret: Int? {
        guard let view, view.selectedRange.length == 0 else { return nil }
        let text = (view.text ?? "") as NSString
        return text.substring(to: min(view.selectedRange.location, text.length)).count
      }

      private func reportCaret() {
        guard let view, view.isFirstResponder, let caret else { return }
        let text = view.text ?? ""
        // Selection can arrive before the draft binding or the input method's marked range has settled.
        DispatchQueue.main.async { [weak self] in
          guard let self, let view = self.view, view.isFirstResponder, view.markedTextRange == nil,
            self.caret == caret, view.text == text
          else { return }
          self.editor?.offerMention(in: text, caret: caret)
        }
        tellChip(at: caret, in: text)
      }

      /// The chip the caret is beside, if any.
      private func chipAtCaret() -> ComposerToken? {
        guard let view, let caret else { return nil }
        return ComposerDraft.chip(at: caret, in: view.text ?? "", tokens: ComposerDraft.tokens(in: read()))
      }

      /// Tells VoiceOver the chip the caret has come to rest beside, which the text view's own reading of a caret move
      /// does not name: its name, once for each caret move; where focus has just come to the editor, after the editor's
      /// own reading of it has had its time.
      private func tellChip(at caret: Int, in text: String) {
        guard UIAccessibility.isVoiceOverRunning, let editor else { return }
        guard let token = chipAtCaret() else {
          toldChip = nil
          return
        }
        if let told = toldChip, told.offset == caret, told.token == token { return }
        toldChip = (caret, token)
        let look = ChipLook.of(token, in: editor)
        let wait = focusedAt.map { max(0, 1.5 - Date().timeIntervalSince($0)) } ?? 0
        announcement?.cancel()
        announcement = Task {
          if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
          guard !Task.isCancelled else { return }
          UIAccessibility.post(notification: .announcement, argument: look.accessibility)
        }
      }

      // MARK: VoiceOver

      /// Open (where its file has arrived) and Remove, or Cancel while it is on its way, for the image or file chip the
      /// caret is beside; no Remove or Cancel while a message is on its way, when the text is read-only.
      private func chipActions() -> [UIAccessibilityCustomAction] {
        guard let editor, case .attachment(let id)? = chipAtCaret(),
          let attachment = editor.attachments.first(where: { $0.id == id })
        else { return [] }
        var actions: [UIAccessibilityCustomAction] = []
        let name = editor.l.isolated(attachment.name)
        if attachment.path != nil {
          actions.append(
            UIAccessibilityCustomAction(name: editor.l.app("composer.attachment.open", name)) {
              [weak self] _ in
              self?.editor?.onOpen(attachment)
              return true
            })
        }
        guard !editor.readOnly else { return actions }
        let remove = attachment.path == nil ? "composer.attachment.cancel" : "composer.attachment.remove"
        actions.append(
          UIAccessibilityCustomAction(name: editor.l.app(remove, name)) { [weak self] _ in
            self?.editor?.onRemove(id)
            return true
          })
        return actions
      }

      /// The text with each chip read as its name, set apart by a space from what touches it.
      private func spokenText() -> String? {
        guard let view, let editor else { return nil }
        let storage = view.textStorage
        var pieces: [(text: String, chip: Bool)] = []
        storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) {
          value, range, _ in
          if let chip = value as? ChipAttachment {
            for _ in 0..<range.length { pieces.append((ChipLook.of(chip.token, in: editor).accessibility, true)) }
          } else {
            pieces.append(((storage.string as NSString).substring(with: range), false))
          }
        }
        guard pieces.contains(where: \.chip) else { return nil }
        var spoken = ""
        var lastWasChip = false
        for piece in pieces {
          let touches =
            (piece.chip || lastWasChip) && !(spoken.last?.isWhitespace ?? true)
            && !(piece.text.first?.isWhitespace ?? true)
          if touches { spoken += " " }
          spoken += piece.text
          lastWasChip = piece.chip
        }
        return spoken
      }

      // MARK: UITextViewDelegate

      func textViewShouldBeginEditing(_ textView: UITextView) -> Bool {
        // A tap that opens a chip leaves the keyboard down.
        defer { chipTouched = false }
        return !chipTouched
      }

      func textViewDidChange(_ textView: UITextView) {
        changed()
      }

      func textViewDidChangeSelection(_ textView: UITextView) {
        textView.setNeedsLayout()
        guard !restyling else { return }
        restyle(redrawChips: false)
        keepCaretOutOfLeadingMarks()
        reportCaret()
      }

      func textViewDidBeginEditing(_ textView: UITextView) {
        textView.setNeedsLayout()
        focusedAt = Date()
        if let editor, !editor.focused { editor.focused = true }
        restyle(redrawChips: false)
        keepCaretOutOfLeadingMarks()
        reportCaret()
      }

      func textViewDidEndEditing(_ textView: UITextView) {
        textView.setNeedsLayout()
        focusedAt = nil
        if let editor, editor.focused { editor.focused = false }
        restyle(redrawChips: false)
        reportCaret()
      }

      func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        guard textView.markedTextRange == nil else { return true }
        if text == "\n" {
          if range.length == 0, let edit = MarkdownLists.newLine(in: textView.text, caret: range.location) {
            apply(edit)
            return false
          }
        } else if text.isEmpty, textView.selectedRange.length == 0,
          let edit = MarkdownLists.backspace(in: textView.text, deleting: range)
        {
          apply(edit)
          return false
        }
        return true
      }

      // MARK: Pressing a chip

      /// The image or file chip at `point` whose file has arrived, which a tap opens.
      private func openableChip(at point: CGPoint) -> ComposerAttachment? {
        guard let view, let editor else { return nil }
        let storage = view.textStorage
        var pressed: ChipAttachment?
        storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) {
          value, range, stop in
          guard let chip = value as? ChipAttachment,
            let start = view.position(from: view.beginningOfDocument, offset: range.location),
            let end = view.position(from: start, offset: 1), let textRange = view.textRange(from: start, to: end)
          else { return }
          if view.firstRect(for: textRange).insetBy(dx: -2, dy: -2).contains(point) {
            pressed = chip
            stop.pointee = true
          }
        }
        guard case .attachment(let id)? = pressed?.token,
          let attachment = editor.attachments.first(where: { $0.id == id }), attachment.path != nil
        else { return nil }
        return attachment
      }

      @objc func tapped(_ gesture: UITapGestureRecognizer) {
        defer { DispatchQueue.main.async { [weak self] in self?.chipTouched = false } }
        guard let view, let attachment = openableChip(at: gesture.location(in: view)) else { return }
        editor?.onOpen(attachment)
      }

      func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        chipTouched = view.map { openableChip(at: touch.location(in: $0)) != nil } ?? false
        return true
      }

      func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
      ) -> Bool {
        true
      }
    }
  }
#endif
