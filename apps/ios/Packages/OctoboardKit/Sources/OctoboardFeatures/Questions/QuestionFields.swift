import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The form is the page's only scroll container. Its reader also serves the shell's validation focus.
struct QuestionFields: View {
  let question: QuestionPage
  @Binding var draft: QuestionDraft
  let showingIssues: Bool
  let client: DeviceClient
  let session: ControlOutput.Session
  let scroll: ScrollViewProxy
  let labels: QuestionLabels
  let reveal: AnswerReveal
  @Environment(\.localizer) private var l
  @Environment(\.isEnabled) private var enabled
  @Environment(\.self) private var environment
  @State private var lastEditor: String?
  @State private var quoteTarget: String?
  @State private var selecting = false
  @State private var preview: ImageSelection?
  @State private var focusOnDismiss: String?
  @FocusState private var typing: String?

  /// What sets the page's introduction and each field with its card apart from the next.
  private static let groupSpacing: CGFloat = 24

  private struct ImageSelection: Identifiable {
    let id: Int
  }

  private var heading: String { question.title ?? question.fields.first?.input?.label ?? "" }
  private var detail: String? {
    question.title == nil ? question.fields.first?.input?.description : question.description
  }

  private var destination: String? {
    guard enabled else { return nil }
    let editors = question.fields.compactMap { field -> String? in
      guard case .textarea(let area) = field else { return nil }
      return draft.editorName(area.name)
    }
    if let lastEditor, editors.contains(lastEditor) { return lastEditor }
    return editors.first
  }

  var body: some View {
    let issues = draft.issues
    Form {
      ForEach(question.fields, id: \.questionName) { field in
        if let input = field.input {
          group(field, input: input, issues: issues).id(input.name)
        }
      }
    }
    .scrollEdgeFade()
    .formStyle(.grouped)
    // A label of one line is lower than the system's least header, which would widen its gap to the control.
    .environment(\.defaultMinListHeaderHeight, 0)
    .scrollContentBackground(.hidden)
    #if os(iOS)
      .listSectionSpacing(Self.groupSpacing)
      .contentMargins(.top, 8, for: .scrollContent)
      .contentMargins(.bottom, 12, for: .scrollContent)
    #endif
    .answerRoom(reveal)
    .onChange(of: quoteTarget) { _, target in
      guard let target, let name = question.names.first(where: { draft.editorName($0) == target }) else { return }
      // A quote can put the caret far below the field's label. Paused here, before the task gets its turn.
      reveal.pause()
      Task {
        await labels.reveal(name, with: scroll)
        reveal.resume()
      }
    }
    .environment(\.viewerSelection, selection)
    .toastSheet(
      isPresented: $selecting,
      onDismiss: {
        quoteTarget = focusOnDismiss
        focusOnDismiss = nil
      }
    ) {
      QuestionSelection(text: visibleText, selection: selection)
    }
    // The form can replace its section header, so keep the presentation and its selection on the page.
    .toastSheet(item: $preview) { selection in
      QuestionImagePreview(images: question.images, index: selection.id)
    }
    .onChange(of: typing) { old, _ in
      guard let old else { return }
      Task {
        let checked = await draft.checkingPatterns(for: old)
        draft.mergeChecks(from: checked)
      }
    }
  }

  private var selection: ViewerSelection {
    ViewerSelection(
      quote: destination.map { key in
        { text in
          guard enabled, draft.currentPage?.id == question.id else { return }
          draft[text: key] = QuotedText.appending(ComposerDraft.plain(text), to: draft[text: key])
          if selecting {
            focusOnDismiss = key
            selecting = false
          } else {
            quoteTarget = key
          }
        }
      }, title: l.shared("common.quote"), selectAll: l.shared("common.selectAll"))
  }

  private var selectionActions: [ContextMenuAction] {
    var actions = [ContextMenuAction(title: l.shared("common.selectAll")) { selecting = true }]
    if let quote = selection.quote {
      actions.append(ContextMenuAction(title: l.shared("common.quote"), icon: .textQuote) { quote(visibleText) })
    }
    return actions
  }

  private var selectionMenu: some View { ForEach(selectionActions) { $0.button } }

  private func options(_ field: ControlOutput.Component) -> [ControlOutput.FieldOption] {
    switch field {
    case .radio(let radio): radio.options
    case .checkboxes(let boxes): boxes.options
    default: []
    }
  }

  /// An option's name as it reads, without its Markdown marks.
  private func optionTitle(_ option: ControlOutput.FieldOption) -> String {
    option.other == true ? l.shared("report.otherOption") : TextMarkdown.withoutMarks(option.label ?? option.value)
  }

  private func optionText(_ option: ControlOutput.FieldOption) -> [String] {
    var lines = [optionTitle(option)]
    if option.recommended == true { lines.append(l.shared("report.recommended")) }
    if let description = option.description { lines.append(TextMarkdown.linesWithoutMarks(description)) }
    return lines
  }

  private func title(_ input: ReportInput) -> String {
    draft.editorName(input.name) == input.name ? input.label : l.shared("report.yourAnswer")
  }

  /// Exclude editor contents, placeholders and the hidden menu items of a select.
  private var visibleText: String {
    var lines =
      [TextMarkdown.withoutMarks(heading), detail.map(TextMarkdown.descriptionWithoutMarks)].compactMap { $0 }
      + question.images.map { TextMarkdown.withoutMarks($0.description) }
    for field in question.fields {
      guard let input = field.input else { continue }
      if question.title != nil || input.name != question.names.first {
        lines.append(TextMarkdown.withoutMarks(title(input)))
        if let description = input.description { lines.append(TextMarkdown.descriptionWithoutMarks(description)) }
      }
      for option in options(field) {
        lines.append(contentsOf: optionText(option))
      }
      if case .select(let choices, _) = input.kind,
        let selected = choices.first(where: { $0.value == draft[text: input.name] })
      {
        lines.append(TextMarkdown.withoutMarks(selected.label))
      }
    }
    return lines.joined(separator: "\n")
  }

  // A short question uses the heading as its field label. Labelling the Section instead replaces every option's name.
  private func spokenHeading(_ issues: [String: QuestionIssue]) -> String {
    guard question.title == nil, let input = question.fields.first?.input else {
      return TextMarkdown.withoutMarks(heading)
    }
    return spokenLabel(input, issue: issues[input.name])
  }

  private func spokenLabel(_ input: ReportInput, issue: QuestionIssue?) -> String {
    let label = TextMarkdown.withoutMarks(title(input))
    let own = TextMarkdown.withoutMarks(input.label)
    guard label == own else { return label + ", " + own }
    guard input.required, let issue else { return label }
    switch issue {
    case .required, .requiredChoice, .requiredSelection:
      return label + ", " + issue.wording(l)
    default: return label
    }
  }

  // A transparent Form row still clips its corners. Keep the page introduction outside the row mask.
  private func introduction(_ issues: [String: QuestionIssue]) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      VStack(alignment: .leading, spacing: 8) {
        InlineMarkdownText(heading, links: true).font(.title2.bold()).accessibilityAddTraits(.isHeader)
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityLabel(Text(verbatim: spokenHeading(issues)))
        if let detail {
          DescriptionView(detail).accessibilityRemoveTraits(.isHeader)
        }
      }
      .headerContextMenu(selectionActions)
      if !question.images.isEmpty {
        QuestionImages(images: question.images) { preview = ImageSelection(id: $0) }
          .accessibilityRemoveTraits(.isHeader)
      }
    }
  }

  private func group(
    _ field: ControlOutput.Component, input: ReportInput, issues: [String: QuestionIssue]
  ) -> some View {
    let first = input.name == question.names.first
    let written = if case .textarea = input.kind { true } else { false }
    let labelled = question.labels(input)
    // Form clips even a transparent row. Leave the glass shadow room inside its mask.
    let rowTopInset: CGFloat = written ? 8 : 0
    let shadowSpace: CGFloat = written ? 12 : 0
    // A field's label sits closest to its control. The page's introduction stands as far from a field with a name of its
    // own as two fields do from each other, and closer to the one it names.
    let gap: CGFloat = labelled ? 8 : question.title == nil ? 12 : Self.groupSpacing
    let issue = issues[input.name]
    let name = spokenLabel(input, issue: issue)
    let label = VStack(alignment: .leading, spacing: 4) {
      if input.kind != .toggle {
        InlineMarkdownText(title(input)).font(.headline)
          .accessibilityHidden(options(field).isEmpty)
          .accessibilityLabel(Text(verbatim: name))
      }
      if let description = input.description { DescriptionView(description).font(.subheadline) }
    }
    // A section's header is a heading as a whole, and here the page's title is the only one.
    .accessibilityRemoveTraits(.isHeader)
    .headerContextMenu(selectionActions)

    // The label stays out of the card, where it would read as the first of the options.
    return Section {
      if written {
        control(field, input: input, name: name)
          .padding(EdgeInsets(top: rowTopInset, leading: 8, bottom: shadowSpace, trailing: 8))
          .mask {
            RoundedRectangle(cornerRadius: 28, style: .continuous)
              .padding(4)
              .blur(radius: 2)
          }
          .listRowInsets(EdgeInsets())
          .listRowBackground(Color.clear)
          .listRowSeparator(.hidden)
      } else {
        control(field, input: input, name: name)
      }
    } header: {
      if first || labelled {
        VStack(alignment: .leading, spacing: Self.groupSpacing) {
          if first { introduction(issues) }
          if labelled { label.questionLabel(input.name, in: labels) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .textCase(nil)
        .font(.body)
        .foregroundStyle(.primary)
        .lineLimit(nil)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.bottom, gap - rowTopInset)
        .listRowInsets(EdgeInsets())
      }
    } footer: {
      if let issue, showingIssues || issue == .pattern || issue == .patternUnchecked {
        Text(verbatim: issue.wording(l)).font(.footnote).foregroundStyle(SemanticForeground.fieldError.color)
      }
    }
    #if os(iOS)
      .listSectionSpacing(Self.groupSpacing - shadowSpace)
    #endif
  }

  @ViewBuilder private func control(_ field: ControlOutput.Component, input: ReportInput, name: String) -> some View {
    let key = input.name
    let text = Binding(get: { draft[text: key] }, set: { draft[text: key] = $0 })
    switch input.kind {
    case .text(let placeholder, let pattern, _, _):
      TextField(name, text: text, prompt: Text(verbatim: TextMarkdown.withoutMarks(placeholder ?? "")))
        .fieldName(name).focused($typing, equals: key)
        .task(id: text.wrappedValue) {
          guard showingIssues, pattern != nil else { return }
          try? await Task.sleep(for: .milliseconds(250))
          guard !Task.isCancelled else { return }
          let checked = await draft.checkingPatterns(for: key)
          draft.mergeChecks(from: checked)
        }
    case .number:
      TextField(name, text: text, prompt: Text(verbatim: ""))
        .fieldName(name)
        #if os(iOS)
          .keyboardType(.numbersAndPunctuation)
        #endif
    case .textarea(let placeholder, _, _, let rows):
      let editor = draft.editorName(key)
      let note = question.fields.contains { component in
        options(component).contains { $0.other == true } && component.questionName.map { $0 + "_note" } == key
      }
      let prompt =
        note ? l.shared("questions.notePlaceholder") : editor != key ? l.shared("questions.answerPlaceholder") : ""
      QuestionEditor(
        client: client, session: session, draft: $draft, field: key, key: editor, name: name,
        placeholder: placeholder.map(TextMarkdown.linesWithoutInlineMarks) ?? prompt, rows: rows,
        lastEditor: $lastEditor, quoteTarget: $quoteTarget, reveal: reveal
      )
      .buttonStyle(.borderless)
    case .temporal(let kind, let low, let high):
      QuestionDate(kind: kind, low: low, high: high, name: name, text: text)
        .buttonStyle(.borderless)
    case .radio:
      radioPicker(options(field), key: key, name: name)
    case .checkboxes:
      ForEach(options(field), id: \.value) { option in
        Toggle(isOn: checked(option.value, key: key)) { optionLabel(option) }
          .contextMenu { selectionMenu }
      }
    case .select(let choices, let placeholder):
      HStack {
        Picker(name, selection: text) {
          Text(verbatim: placeholder.map(TextMarkdown.withoutMarks) ?? l.shared("report.selectPlaceholder")).tag("")
          ForEach(choices, id: \.value) { choice in
            Text(verbatim: TextMarkdown.withoutMarks(choice.label)).tag(choice.value)
          }
        }
        .pickerStyle(.menu)
        .systemPickerTint()
        .labelsHidden()
        .onKeyPress(.delete) {
          text.wrappedValue = ""; return .handled
        }
        Spacer(minLength: 0)
        if !text.wrappedValue.isEmpty { QuestionClear(text: text) }
      }
      .buttonStyle(.borderless)
    case .toggle:
      Toggle(isOn: Binding(get: { draft[toggle: key] }, set: { draft[toggle: key] = $0 })) {
        Text(verbatim: TextMarkdown.withoutMarks(input.label)).font(.headline)
      }
    case .slider(let low, let high, let step):
      let amount = Binding(get: { Double(text.wrappedValue) ?? low }, set: { text.wrappedValue = ReportForm.plain($0) })
      VStack(alignment: .leading, spacing: 4) {
        Group {
          if let step, step > 0 {
            Slider(value: amount, in: low...high, step: step)
          } else {
            Slider(value: amount, in: low...high)
          }
        }.fieldName(name)
        Text(verbatim: amount.wrappedValue.formatted(.number.locale(l.locale))).monospacedDigit().foregroundStyle(
          .secondary)
      }
    }
  }

  private func radioPicker(_ choices: [ControlOutput.FieldOption], key: String, name: String) -> some View {
    let selection = Binding(
      get: { draft[text: key] },
      set: { draft.choose($0, for: key) })
    return Picker(selection: selection) {
      // An unanswered radio has no default. Give that value a tag until the user picks a real option.
      if selection.wrappedValue.isEmpty {
        Text(verbatim: l.shared("report.selectPlaceholder")).foregroundStyle(.secondary).disabled(true).tag("")
      }
      ForEach(choices, id: \.value) { option in
        optionLabel(option)
          .accessibilityAddTraits(selection.wrappedValue == option.value ? .isSelected : [])
          .contextMenu { selectionMenu }
          .tag(option.value)
      }
    } label: {
      Text(verbatim: name)
    }
    .pickerStyle(.inline)
    .systemPickerTint()
    .labelsHidden()
  }

  private func checked(_ value: String, key: String) -> Binding<Bool> {
    Binding(
      get: { draft.selections(key).contains(value) },
      set: { on in
        if draft.selections(key).contains(value) != on { draft.choose(value, for: key) }
      })
  }

  private func optionLabel(_ option: ControlOutput.FieldOption) -> some View {
    // Resolved here, as the radio list's `systemPickerTint` replaces the accent within its options.
    let accent = Color(Color.accentColor.resolve(in: environment))
    return VStack(alignment: .leading, spacing: 4) {
      let badge = option.recommended == true ? l.shared("report.recommended") : nil
      if option.other == true {
        BadgedTitle(title: optionTitle(option), badge: badge, tint: accent)
      } else {
        BadgedTitle(markdown: option.label ?? option.value, badge: badge, tint: accent)
      }
      if let description = option.description {
        TextMarkdownView(description).font(.subheadline).foregroundStyle(.secondary)
      }
    }
    .lineLimit(nil)
    .fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(Text(verbatim: optionText(option).joined(separator: ", ")))
  }
}

extension QuestionPage {
  /// Whether a field has a label above its card. The page's title names the field of a short question, and a switch
  /// carries its name in its row, leaving only its description.
  fileprivate func labels(_ input: ReportInput) -> Bool {
    (title != nil || input.name != names.first) && (input.kind != .toggle || input.description != nil)
  }
}

private struct QuestionClear: View {
  @Binding var text: String
  @Environment(\.localizer) private var l

  var body: some View {
    Button {
      text = ""
    } label: {
      LucideIcon.x.actionIcon(size: 17).frame(width: touchTargetSide, height: touchTargetSide)
    }
    .accessibilityLabel(Text(verbatim: l.shared("common.clear")))
  }
}

private struct QuestionDate: View {
  let kind: ReportInput.Temporal
  let low: String?
  let high: String?
  let name: String
  @Binding var text: String
  @Environment(\.localizer) private var l

  var body: some View {
    let start = ReportTemporal.date(low, kind) ?? Date.distantPast
    let end = ReportTemporal.date(high, kind) ?? Date.distantFuture
    let range = min(start, end)...max(start, end)
    HStack {
      if let current = ReportTemporal.date(text, kind) {
        DatePicker(
          name, selection: Binding(get: { current }, set: { text = ReportTemporal.string($0, kind) }),
          in: range,
          displayedComponents: kind == .time ? .hourAndMinute : kind == .date ? .date : [.date, .hourAndMinute]
        )
        .systemPickerTint()
        .labelsHidden().fieldName(name)
        QuestionClear(text: $text)
      } else {
        Button {
          let now = ReportTemporal.date(ReportTemporal.string(Date(), kind), kind) ?? Date()
          text = ReportTemporal.string(max(range.lowerBound, min(now, range.upperBound)), kind)
        } label: {
          Text(verbatim: prompt).frame(minHeight: touchTargetSide)
        }.accessibilityLabel(Text(verbatim: name + ", " + prompt))
      }
    }
  }

  private var prompt: String {
    switch kind {
    case .date: l.app("report.date.choose")
    case .time: l.app("report.time.choose")
    case .datetime: l.app("report.datetime.choose")
    }
  }
}

private extension QuestionIssue {
  func wording(_ l: Localizer) -> String {
    let issue: ReportFieldIssue
    switch self {
    case .required: issue = .required
    case .requiredChoice: issue = .requiredChoice
    case .requiredSelection: issue = .requiredSelection
    case .pattern: issue = .pattern
    case .patternUnchecked: issue = .patternUnchecked
    case .number: issue = .notANumber
    case .minLength(let n): issue = .minLength(n)
    case .maxLength(let n): issue = .maxLength(n)
    case .minSelected(let n): issue = .minSelected(n)
    case .maxSelected(let n): issue = .maxSelected(n)
    case .min(let n): issue = .min(n)
    case .max(let n): issue = .max(n)
    case .step(let n): issue = .step(n)
    case .notBefore(let s): issue = .notBefore(s)
    case .notAfter(let s): issue = .notAfter(s)
    case .attaching: return l.shared("questions.attaching")
    }
    return ReportIssueWording.text(issue, l)
  }
}
