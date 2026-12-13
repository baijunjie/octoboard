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
  /// Told the editor's text (each chip one character) and the caret in it, in characters, as either changes; the caret
  /// is nil while the editor has no focus or holds a selection.
  var onCaret: (String, Int?) -> Void = { _, _ in }
  /// A Return typed: true when something else took it (the picker, picking its choice).
  var onReturn: () -> Bool = { false }
  /// An image or file chip pressed, whose file has arrived.
  var onOpen: (ComposerAttachment) -> Void = { _ in }
  /// An image or file removed for good with its chip, by VoiceOver's Remove or Cancel on it.
  var onRemove: (UUID) -> Void = { _ in }
  /// The chips of a copied selection's draft (`ComposerClip`), written to the clipboard beside its text.
  var onCopy: (String) -> ComposerClip? = { _ in nil }
  /// Takes a clip pasted, its files held by the composer: the draft to insert; nil pastes the clipboard's text.
  var onPaste: (ComposerClip) -> String? = { _ in nil }
  /// Whether a message is on its way, while the text is read-only (`SessionComposer.type`): no paste, and no Remove or
  /// Cancel on a chip.
  var readOnly = false
  /// Given the editor's way to put a chip's marker at its caret while it shows, and nil as it goes.
  var onPlacer: ((@MainActor (String) -> Void)?) -> Void = { _ in }
  @Environment(\.localizer) var l

  var body: some View {
    #if os(iOS)
      ComposerTextView(editor: self)
        .fieldName(name)
    #else
      TextField(placeholder, text: $draft, axis: .vertical)
        .lineLimit(1...maxLines)
        .textFieldStyle(.plain)
    #endif
  }
}

#if os(iOS)
  /// The editor's text view. A copy writes the selection's text as it sends, and beside it its chips
  /// (`ComposerClip`), which a paste into a composer of the same device brings back; a paste from elsewhere takes plain
  /// text alone. Tab and Shift+Tab on a hardware keyboard indent and outdent list items, and the arrow toward a line's
  /// start takes the caret from the start of its text past its leading marks. While the caret is beside an
  /// image or file chip, VoiceOver offers to open it and to remove it (to cancel its upload while it is on its way).
  final class ComposerUITextView: UITextView {
    /// The draft of a range of the text, each chip its marker.
    var draftOf: (NSRange) -> String = { _ in "" }
    /// The text a copy writes for a draft, each chip as what it sends.
    var expand: (String) -> String = { $0 }
    var clip: (String) -> ComposerClip? = { _ in nil }
    /// Inserts a pasted clip's chips in place of the selection; false where the clip is not taken.
    var pasteClip: (ComposerClip) -> Bool = { _ in false }
    /// Inserts pasted text in place of the selection, as one undo step.
    var pasteText: (String) -> Void = { _ in }
    /// Whether the text is read-only (a message on its way).
    var readOnly: () -> Bool = { false }
    /// Deletes the selection, as one undo step.
    var deleteSelection: () -> Void = {}
    /// Indents (or, given true, outdents) the list items of the selection where `apply`; whether the selection is in a
    /// list, where Tab is taken.
    var listEdit: (_ outdent: Bool, _ apply: Bool) -> Bool = { _, _ in false }
    /// Takes the caret back past the leading marks of its line (`LiveMarkdown.backPastLeadingMarks`) for Left (or,
    /// given false, Right) where `apply`; whether that key does so here, where it is taken.
    var backPastMarks: (_ left: Bool, _ apply: Bool) -> Bool = { _, _ in false }
    var chipActions: () -> [UIAccessibilityCustomAction] = { [] }
    /// The text as VoiceOver reads it, each chip by its name; nil without chips.
    var spokenText: () -> String? = { nil }
    var tintChanged: () -> Void = {}

    override func copy(_ sender: Any?) {
      guard selectedRange.length > 0 else { return }
      let draft = draftOf(selectedRange)
      var item: [String: Any] = [UTType.utf8PlainText.identifier: expand(draft)]
      if let clip = clip(draft), let data = try? JSONEncoder().encode(clip) {
        item[ComposerClip.pasteboardType] = data
      }
      UIPasteboard.general.setItems([item])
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
      let board = UIPasteboard.general
      if let data = board.data(forPasteboardType: ComposerClip.pasteboardType),
        let clip = try? JSONDecoder().decode(ComposerClip.self, from: data), pasteClip(clip)
      {
        return
      }
      guard let text = board.string else { return }
      pasteText(ComposerDraft.plain(text))
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
      if action == #selector(paste(_:)) {
        guard !readOnly() else { return false }
        return UIPasteboard.general.hasStrings
          || UIPasteboard.general.contains(pasteboardTypes: [ComposerClip.pasteboardType])
      }
      if action == #selector(pasteAndMatchStyle(_:)) { return false }
      if action == #selector(indentListItems) { return listEdit(false, false) }
      if action == #selector(outdentListItems) { return listEdit(true, false) }
      if action == #selector(leftPastMarks) { return backPastMarks(true, false) }
      if action == #selector(rightPastMarks) { return backPastMarks(false, false) }
      return super.canPerformAction(action, withSender: sender)
    }

    override var keyCommands: [UIKeyCommand]? {
      let indent = UIKeyCommand(input: "\t", modifierFlags: [], action: #selector(indentListItems))
      let outdent = UIKeyCommand(input: "\t", modifierFlags: .shift, action: #selector(outdentListItems))
      let left = UIKeyCommand(input: UIKeyCommand.inputLeftArrow, modifierFlags: [], action: #selector(leftPastMarks))
      let right = UIKeyCommand(
        input: UIKeyCommand.inputRightArrow, modifierFlags: [], action: #selector(rightPastMarks))
      for command in [indent, outdent, left, right] { command.wantsPriorityOverSystemBehavior = true }
      return (super.keyCommands ?? []) + [indent, outdent, left, right]
    }

    @objc func leftPastMarks() { _ = backPastMarks(true, true) }

    @objc func rightPastMarks() { _ = backPastMarks(false, true) }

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

    func makeUIView(context: Context) -> ComposerUITextView {
      let view = ComposerUITextView()
      view.backgroundColor = .clear
      view.textContainerInset = .zero
      view.textContainer.lineFragmentPadding = 0
      view.adjustsFontForContentSizeCategory = true
      view.isScrollEnabled = false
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
      return view
    }

    static func dismantleUIView(_ view: ComposerUITextView, coordinator: Coordinator) {
      coordinator.editor?.onPlacer(nil)
      view.undoManager?.removeAllActions(withTarget: coordinator)
    }

    func updateUIView(_ view: ComposerUITextView, context: Context) {
      let coordinator = context.coordinator
      coordinator.editor = editor
      coordinator.update()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView view: ComposerUITextView, context: Context) -> CGSize? {
      let width = proposal.width ?? view.bounds.width
      guard width > 0, width.isFinite else { return nil }
      var fitting = view.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
      if view.text.isEmpty {
        // As tall as the placeholder, which wraps at the largest text sizes.
        fitting = max(fitting, context.coordinator.placeholderHeight(width: width))
      }
      let line = Coordinator.bodyFont.lineHeight
      let most = ceil(line * CGFloat(max(1, editor.maxLines)))
      let height = min(max(fitting, ceil(line)), most)
      let scrolls = fitting > most + 0.5
      if view.isScrollEnabled != scrolls {
        DispatchQueue.main.async { view.isScrollEnabled = scrolls }
      }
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
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
      var editor: ComposerEditor?
      private weak var view: ComposerUITextView?
      private weak var placeholder: UILabel?
      /// The draft the editor's text was last written from or read as, and the history it was written in.
      private var shown: String?
      private var history: Int?
      private var shownLooks: [ChipLook] = []
      /// The paragraphs as last styled, which the next restyle rewrites only where they changed; and the text and
      /// selection that styling was for.
      private var styled: [StyledParagraph] = []
      private var styledFor: (text: String, selection: NSRange?)?
      /// The rendering last styled, whose leading marks the caret is kept out of.
      private var rendering = LiveMarkdown.Rendering()
      /// The chip whose name VoiceOver was told last, and when focus came to the editor.
      private var toldChip: (offset: Int, token: ComposerToken)?
      private var focusedAt: Date?
      private var announcement: Task<Void, Never>?
      /// Set while the editor restyles its text, whose selection it puts back: no change of the user's.
      private var restyling = false
      /// Set as a touch begins on an image or file chip that opens, whose tap does not raise the keyboard.
      private var chipTouched = false

      static var bodyFont: UIFont { UIFont.preferredFont(forTextStyle: .body) }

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
        view.deleteSelection = { [weak self, weak view] in
          guard let view else { return }
          self?.replace(
            view.selectedRange, with: NSAttributedString(),
            selection: NSRange(location: view.selectedRange.location, length: 0))
        }
        view.listEdit = { [weak self] outdent, apply in self?.listEdit(outdent: outdent, apply: apply) ?? false }
        view.backPastMarks = { [weak self] left, apply in self?.backPastMarks(left: left, apply: apply) ?? false }
        view.chipActions = { [weak self] in self?.chipActions() ?? [] }
        view.spokenText = { [weak self] in self?.spokenText() }
        view.tintChanged = { [weak self] in self?.restyle(redrawChips: true) }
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
        if editor.focused, !view.isFirstResponder, view.window != nil {
          DispatchQueue.main.async { view.becomeFirstResponder() }
        } else if !editor.focused, view.isFirstResponder {
          DispatchQueue.main.async { view.resignFirstResponder() }
        }
        editor.onPlacer { [weak self] marker in self?.place(marker) }
        placeholder?.isHidden = !view.text.isEmpty
      }

      /// Writes `draft` into the editor, each marker a chip, its undo history starting afresh: another text to write.
      private func write(_ draft: String) {
        guard let view else { return }
        let selection = view.selectedRange
        view.attributedText = attributed(draft)
        let length = (view.text as NSString).length
        view.selectedRange = NSRange(location: min(selection.location, length), length: 0)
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
      private func place(_ marker: String) {
        guard let view else { return }
        let range = view.selectedRange
        replace(range, with: attributed(marker), selection: NSRange(location: range.location + 1, length: 0))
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
        if draft != editor.draft { editor.draft = draft }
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

      // MARK: Styling

      private func currentLooks() -> [ChipLook] {
        guard let view, let editor else { return [] }
        var looks: [ChipLook] = []
        view.attributedText.enumerateAttribute(
          .attachment, in: NSRange(location: 0, length: view.attributedText.length)
        ) { value, _, _ in
          if let chip = value as? ChipAttachment {
            looks.append(ChipLook.of(chip.token, in: editor))
          }
        }
        return looks
      }

      /// Styles the text as its Markdown reads, the marks the caret is not at hidden, rewriting only the paragraphs
      /// whose styling changed since it last did; chips are drawn again where `redrawChips` (their looks changed, or
      /// the text size, appearance or tint did), which styles every paragraph afresh. Holds still while an input
      /// method composes, and does nothing for the text and selection it last styled.
      func restyle(redrawChips: Bool) {
        guard let view, let editor, view.markedTextRange == nil, !restyling else { return }
        let text = view.text ?? ""
        let selection = view.isFirstResponder ? view.selectedRange : nil
        if !redrawChips, let last = styledFor, last.text == text, last.selection == selection { return }
        restyling = true
        defer { restyling = false }
        if redrawChips { styled = [] }
        styledFor = (text, selection)
        let storage = view.textStorage
        let font = Self.bodyFont
        let kept = view.selectedRange
        let rendering = LiveMarkdown.render(text, selection: selection)
        self.rendering = rendering
        let paragraphs = Self.paragraphs(of: text as NSString, rendering: rendering)
        storage.beginEditing()
        let changes = Self.changes(of: paragraphs.map(\.styled), from: styled)
        for (paragraph, changed) in zip(paragraphs, changes) where changed {
          restyle(paragraph.range, as: paragraph.styled, in: storage, font: font)
        }
        styled = paragraphs.map(\.styled)
        let tint = view.tintColor ?? .tintColor
        var looks: [ChipLook] = []
        storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) { value, range, _ in
          guard let chip = value as? ChipAttachment else { return }
          let look = ChipLook.of(chip.token, in: editor)
          looks.append(look)
          if redrawChips || chip.image == nil {
            let image = look.image(font: font, tint: tint)
            chip.image = image
            chip.bounds = CGRect(x: 0, y: font.descender - 1, width: image.size.width, height: image.size.height)
            chip.accessibilityLabel = look.accessibility
            storage.edited(.editedAttributes, range: range, changeInLength: 0)
          }
        }
        storage.endEditing()
        shownLooks = looks
        view.selectedRange = kept
        view.typingAttributes = [.font: font, .foregroundColor: UIColor.label]
      }

      /// The text's paragraphs, each with its line break, and what styles each: the rendering's spans and hidden marks
      /// within it, from its start.
      private static func paragraphs(
        of text: NSString, rendering: LiveMarkdown.Rendering
      ) -> [(range: NSRange, styled: StyledParagraph)] {
        var ranges: [NSRange] = []
        var start = 0
        while start <= text.length {
          let rest = NSRange(location: start, length: text.length - start)
          let found = text.range(of: "\n", range: rest)
          let end = found.location == NSNotFound ? text.length : NSMaxRange(found)
          ranges.append(NSRange(location: start, length: end - start))
          if found.location == NSNotFound { break }
          start = end
        }
        var spans = Array(repeating: [LiveMarkdown.Span](), count: ranges.count)
        var hidden = Array(repeating: [NSRange](), count: ranges.count)
        func each(_ range: NSRange, _ body: (Int, NSRange) -> Void) {
          var index = paragraph(at: range.location, in: ranges)
          while index < ranges.count, ranges[index].location < NSMaxRange(range) {
            let part = NSIntersectionRange(range, ranges[index])
            if part.length > 0 {
              body(index, NSRange(location: part.location - ranges[index].location, length: part.length))
            }
            index += 1
          }
        }
        for span in rendering.spans {
          each(span.range) { index, part in spans[index].append(LiveMarkdown.Span(part, span.style)) }
        }
        for range in rendering.hidden {
          each(range) { index, part in hidden[index].append(part) }
        }
        return ranges.indices.map { index in
          (
            ranges[index],
            StyledParagraph(
              text: text.substring(with: ranges[index]), spans: spans[index], hidden: hidden[index])
          )
        }
      }

      /// The index of the paragraph holding `offset`.
      private static func paragraph(at offset: Int, in ranges: [NSRange]) -> Int {
        var low = 0
        var high = ranges.count - 1
        while low < high {
          let middle = (low + high + 1) / 2
          if ranges[middle].location <= offset { low = middle } else { high = middle - 1 }
        }
        return low
      }

      /// Which of `paragraphs` are styled otherwise than they were: they are matched to those last styled by the run of
      /// paragraphs of the same text at either end, and those between the two runs are all new.
      private static func changes(
        of paragraphs: [StyledParagraph], from old: [StyledParagraph]
      ) -> [Bool] {
        var prefix = 0
        while prefix < paragraphs.count, prefix < old.count, paragraphs[prefix].text == old[prefix].text { prefix += 1 }
        var suffix = 0
        while suffix < paragraphs.count - prefix, suffix < old.count - prefix,
          paragraphs[paragraphs.count - 1 - suffix].text == old[old.count - 1 - suffix].text
        {
          suffix += 1
        }
        return paragraphs.indices.map { index in
          if index < prefix { return paragraphs[index] != old[index] }
          let fromEnd = paragraphs.count - index
          if fromEnd <= suffix { return paragraphs[index] != old[old.count - fromEnd] }
          return true
        }
      }

      /// Styles one paragraph afresh.
      private func restyle(_ range: NSRange, as paragraph: StyledParagraph, in storage: NSTextStorage, font: UIFont) {
        guard range.length > 0, NSMaxRange(range) <= storage.length else { return }
        for key in [NSAttributedString.Key.backgroundColor, .strikethroughStyle, .paragraphStyle, .underlineStyle] {
          storage.removeAttribute(key, range: range)
        }
        storage.addAttributes([.font: font, .foregroundColor: UIColor.label], range: range)
        for span in paragraph.spans {
          apply(
            LiveMarkdown.Span(
              NSRange(location: range.location + span.range.location, length: span.range.length), span.style),
            to: storage, font: font)
        }
        for hidden in paragraph.hidden {
          storage.addAttributes(
            [.font: font.withSize(0.01), .foregroundColor: UIColor.clear],
            range: NSRange(location: range.location + hidden.location, length: hidden.length))
        }
      }

      private func apply(_ span: LiveMarkdown.Span, to storage: NSTextStorage, font: UIFont) {
        let range = span.range
        guard NSMaxRange(range) <= storage.length else { return }
        func traits(_ traits: UIFontDescriptor.SymbolicTraits, size: CGFloat? = nil) {
          storage.enumerateAttribute(.font, in: range) { value, part, _ in
            let current = (value as? UIFont) ?? font
            guard current.pointSize > 1 else { return }
            let descriptor =
              current.fontDescriptor.withSymbolicTraits(current.fontDescriptor.symbolicTraits.union(traits))
              ?? current.fontDescriptor
            storage.addAttribute(
              .font, value: UIFont(descriptor: descriptor, size: size ?? current.pointSize), range: part)
          }
        }
        switch span.style {
        case .heading(let level):
          let scale: [CGFloat] = [1.5, 1.3, 1.15, 1.05, 1, 1]
          traits(.traitBold, size: font.pointSize * scale[min(max(level, 1), 6) - 1])
        case .strong:
          traits(.traitBold)
        case .emphasis:
          traits(.traitItalic)
        case .strike:
          storage.addAttribute(.strikethroughStyle, value: NSUnderlineStyle.single.rawValue, range: range)
        case .code, .codeBlock:
          storage.addAttributes(
            [
              .font: UIFont.monospacedSystemFont(ofSize: font.pointSize * 0.92, weight: .regular),
              .backgroundColor: UIColor.secondarySystemFill,
            ], range: range)
        case .quote(let depth):
          storage.addAttribute(.foregroundColor, value: UIColor.secondaryLabel, range: range)
          let style = paragraphStyle(at: range, in: storage)
          style.firstLineHeadIndent += CGFloat(10 * depth)
          style.headIndent += CGFloat(10 * depth)
          storage.addAttribute(.paragraphStyle, value: style, range: range)
        case .link:
          storage.addAttributes(
            [.foregroundColor: UIColor.link, .underlineStyle: NSUnderlineStyle.single.rawValue], range: range)
        case .listMark, .task:
          storage.addAttribute(.foregroundColor, value: UIColor.secondaryLabel, range: range)
        case .rule:
          storage.addAttribute(.foregroundColor, value: UIColor.tertiaryLabel, range: range)
        case .listItem(let level, let markWidth):
          let style = paragraphStyle(at: range, in: storage)
          let space = (" " as NSString).size(withAttributes: [.font: font]).width
          style.headIndent += CGFloat(level * 2 + markWidth) * space
          storage.addAttribute(.paragraphStyle, value: style, range: range)
        }
      }

      /// The paragraph style `range` starts with, to add to: a list item's indentation adds to its quote's.
      private func paragraphStyle(at range: NSRange, in storage: NSTextStorage) -> NSMutableParagraphStyle {
        let current =
          range.length > 0 ? storage.attribute(.paragraphStyle, at: range.location, effectiveRange: nil) : nil
        return ((current as? NSParagraphStyle)?.mutableCopy() as? NSMutableParagraphStyle) ?? NSMutableParagraphStyle()
      }

      // MARK: The caret

      /// Moves a caret put inside a line's leading marks, which show no text to be in, to the start of the line's text
      /// (`LiveMarkdown.caretOutsideLeadingMarks`), while the editor has focus and no input method composes.
      private func keepCaretOutOfLeadingMarks() {
        guard let view, view.isFirstResponder, view.markedTextRange == nil, view.selectedRange.length == 0,
          styledFor?.text == view.text,
          let caret = LiveMarkdown.caretOutsideLeadingMarks(rendering, caret: view.selectedRange.location)
        else { return }
        view.selectedRange = NSRange(location: caret, length: 0)
      }

      /// Takes the caret from the start of a line's text past its leading marks to the end of the line before, for the
      /// arrow toward the line's start: Left (`left`) in a left-to-right line, Right in a right-to-left one. Whether it
      /// does here; it moves the caret only where `apply`.
      private func backPastMarks(left: Bool, apply: Bool) -> Bool {
        guard let view, view.markedTextRange == nil, view.selectedRange.length == 0, styledFor?.text == view.text,
          let position = view.position(from: view.beginningOfDocument, offset: view.selectedRange.location)
        else { return false }
        let rightToLeft = view.baseWritingDirection(for: position, in: .forward) == .rightToLeft
        guard left != rightToLeft,
          let caret = LiveMarkdown.backPastLeadingMarks(rendering, caret: view.selectedRange.location)
        else { return false }
        if apply {
          view.selectedRange = NSRange(location: caret, length: 0)
          view.scrollRangeToVisible(view.selectedRange)
        }
        return true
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
        guard let view, let editor else { return }
        let text = view.text ?? ""
        guard view.isFirstResponder, let caret else {
          editor.onCaret(text, nil)
          return
        }
        editor.onCaret(text, caret)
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
        guard !restyling else { return }
        restyle(redrawChips: false)
        keepCaretOutOfLeadingMarks()
        reportCaret()
      }

      func textViewDidBeginEditing(_ textView: UITextView) {
        focusedAt = Date()
        if let editor, !editor.focused { editor.focused = true }
        restyle(redrawChips: false)
        reportCaret()
      }

      func textViewDidEndEditing(_ textView: UITextView) {
        focusedAt = nil
        if let editor, editor.focused { editor.focused = false }
        restyle(redrawChips: false)
        reportCaret()
      }

      func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        guard textView.markedTextRange == nil else { return true }
        if text == "\n" {
          if let editor, editor.onReturn() { return false }
          if range.length == 0, let edit = MarkdownLists.newLine(in: textView.text, caret: range.location) {
            apply(edit)
            return false
          }
        } else if text.isEmpty, range.length == 1, textView.selectedRange.length == 0,
          let edit = MarkdownLists.backspace(in: textView.text, caret: NSMaxRange(range))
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
