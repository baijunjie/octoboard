import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The card of the prompt a session's agent waits on (`docs/product/pending-interactions.md`): a permission prompt's
/// choices, or the agent's questions with their options and a written answer, answered with `answer_interaction`. A
/// prompt the app has no form for sends the person to the terminal; an answer that did not go through says so, worded
/// as the desktop window's alert words it, and offers the terminal too. The card goes when the daemon withdraws the
/// prompt.
struct InteractionCardView: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  @Bindable var state: InteractionCardState
  var showTerminal: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  /// Whether a long permission title is shown whole.
  @State private var titleOpen = false
  /// The height the permission title takes as shown, and the height it would take whole.
  @State private var titleShownHeight: CGFloat = 0
  @State private var titleWholeHeight: CGFloat = 0

  var body: some View {
    if let form = state.shown {
      VStack(alignment: .leading, spacing: 10) {
        VStack(alignment: .leading, spacing: 10) {
          switch form.kind {
          case .permission(let permission):
            permissionCard(form, permission)
          case .question(let question):
            questionCard(form, question)
          case .terminalOnly:
            EmptyView()
          }
        }
        // While an answer is on its way the buttons wait and the fields are read-only, so one that has focus keeps it and
        // the keyboard; without a connection only the buttons wait. The way to the terminal stays open while an answer
        // is pressed.
        if let failure = state.failure {
          failed(failure)
        } else if form.kind == .terminalOnly {
          terminalOnly
        }
      }
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Color.accentColor.opacity(0.06), in: RoundedRectangle(cornerRadius: 12))
      .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Color.accentColor.opacity(0.35)))
      .accessibilityElement(children: .contain)
      // A new prompt's title starts folded.
      .onChange(of: form.id) { titleOpen = false }
      .onChange(of: state.failure) { _, new in
        if let new { announce(new) }
      }
    }
  }

  // MARK: Permission

  @ViewBuilder
  private func permissionCard(_ form: InteractionForm, _ permission: ControlOutput.InteractionPrompt.Permission)
    -> some View
  {
    header(l.app("interaction.permission.title"), systemImage: "hand.raised")
    let title = permission.title?.isEmpty == false ? permission.title! : permission.tool
    Text(verbatim: title)
      .font(.callout.monospaced())
      .lineLimit(titleOpen ? nil : Self.titleLines)
      .textSelection(.enabled)
      .onGeometryChange(for: CGFloat.self) {
        $0.size.height
      } action: {
        titleShownHeight = $0
      }
      // A copy with no line limit, laid out at the same width and never drawn, says how tall the whole title is.
      .background(alignment: .topLeading) {
        Text(verbatim: title)
          .font(.callout.monospaced())
          .fixedSize(horizontal: false, vertical: true)
          .hidden()
          .accessibilityHidden(true)
          .onGeometryChange(for: CGFloat.self) {
            $0.size.height
          } action: {
            titleWholeHeight = $0
          }
      }
    // Offered where the title as drawn is cut, and to fold it again once opened.
    if titleOpen || titleWholeHeight > titleShownHeight + 1 {
      Button {
        withAnimation(reduceMotion ? nil : .snappy) { titleOpen.toggle() }
      } label: {
        Text(verbatim: l.app(titleOpen ? "conversation.showLess" : "conversation.showMore")).font(.caption)
          .frame(minHeight: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.borderless)
    }
    if let detail = permission.detail, !detail.isEmpty {
      Text(verbatim: detail).font(.footnote).foregroundStyle(.secondary)
    }
    if form.takesNote {
      labelledField(
        l.app("interaction.permission.noteLabel"), prompt: l.app("interaction.permission.notePlaceholder"),
        text: noteBinding)
    }
    VStack(spacing: 6) {
      ForEach(Array(permission.choices.enumerated()), id: \.offset) { index, choice in
        choiceButton(choice, primary: index == 0 && Self.allows(choice.effect)) {
          answer(form.choose(choice, session: session.id), action: choice.id)
        }
      }
    }
  }

  /// The lines a permission title shows until it is opened.
  private static let titleLines = 6

  private static func allows(_ effect: ControlOutput.ChoiceEffect) -> Bool {
    effect == .allow || effect == .allowRemember
  }

  @ViewBuilder
  private func choiceButton(_ choice: ControlOutput.PermissionChoice, primary: Bool, action: @escaping () -> Void)
    -> some View
  {
    let label = pending(Text(verbatim: choice.label), action: choice.id).frame(maxWidth: .infinity)
    if primary {
      Button(action: action) { label }.buttonStyle(.borderedProminent).disabled(locked)
    } else if choice.effect == .deny || choice.effect == .denyRemember {
      Button(role: .destructive, action: action) { label }.buttonStyle(.bordered).disabled(locked)
    } else {
      Button(action: action) { label }.buttonStyle(.bordered).disabled(locked)
    }
  }

  private var noteBinding: Binding<String> {
    Binding(get: { state.form?.note ?? "" }, set: { state.form?.note = $0 })
  }

  // MARK: Questions

  @ViewBuilder
  private func questionCard(_ form: InteractionForm, _ prompt: ControlOutput.InteractionPrompt.Question) -> some View {
    header(l.app("interaction.question.title"), systemImage: "questionmark.bubble")
    ForEach(Array(prompt.questions.enumerated()), id: \.offset) { index, question in
      questionView(form, question, index: index)
    }
    HStack(spacing: 8) {
      if prompt.dismissible {
        Button {
          answer(form.dismiss(session: session.id), action: Self.dismissAction)
        } label: {
          pending(Text(verbatim: l.app("interaction.question.dismiss")), action: Self.dismissAction)
        }
        .buttonStyle(.bordered)
        .disabled(locked)
      }
      Spacer()
      Button {
        if let body = form.submit(session: session.id) { answer(body, action: Self.submitAction) }
      } label: {
        pending(Text(verbatim: l.app("interaction.question.submit")), action: Self.submitAction)
      }
      .buttonStyle(.borderedProminent)
      .disabled(locked || form.answers == nil)
    }
  }

  @ViewBuilder
  private func questionView(_ form: InteractionForm, _ question: ControlOutput.Question, index: Int) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      if let header = question.header, !header.isEmpty {
        Text(verbatim: header).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
      }
      Text(verbatim: question.text).font(.callout)
      ForEach(Array(question.options.enumerated()), id: \.offset) { option, choice in
        let selected = index < form.selections.count && form.selections[index].contains(option)
        Button {
          state.form?.toggle(option, of: index)
        } label: {
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: Self.mark(selected: selected, multiple: question.multiSelect))
              .foregroundStyle(selected ? Color.accentColor : .secondary)
            VStack(alignment: .leading, spacing: 2) {
              Text(verbatim: choice.label).foregroundStyle(.primary)
              if let description = choice.description, !description.isEmpty {
                Text(verbatim: description).font(.footnote).foregroundStyle(.secondary)
              }
            }
            Spacer(minLength: 0)
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(state.answering)
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
      if InteractionForm.freeText(of: question) != nil {
        // With options it is optional, and empty means the options chosen; without any it is the answer itself.
        labelledField(
          l.app("interaction.question.ownAnswer"),
          prompt: question.options.isEmpty
            ? l.shared("common.example", l.app("interaction.question.ownAnswerExample"))
            : l.app("interaction.question.ownAnswerPlaceholder"),
          text: textBinding(index))
      }
    }
  }

  private static func mark(selected: Bool, multiple: Bool) -> String {
    switch (multiple, selected) {
    case (true, true): "checkmark.square.fill"
    case (true, false): "square"
    case (false, true): "largecircle.fill.circle"
    case (false, false): "circle"
    }
  }

  private func textBinding(_ index: Int) -> Binding<String> {
    Binding(
      get: { state.form.flatMap { $0.texts.indices.contains(index) ? $0.texts[index] : nil } ?? "" },
      set: { text in
        guard state.form?.texts.indices.contains(index) == true else { return }
        state.form?.texts[index] = text
      })
  }

  // MARK: Shared

  /// The actions of the question card's buttons, told apart from the permission choices' ids.
  private static let submitAction = "submit"
  private static let dismissAction = "dismiss"

  /// Whether the card's buttons send nothing now: an answer is on its way, or there is no connection to send one. The
  /// fields and options lock only while an answer is on its way: without a connection the person can go on writing.
  private var locked: Bool { state.answering || !client.isConnected }

  /// A button's label, held pending while the answer it gave is under way.
  private func pending(_ label: Text, action: String) -> some View {
    label.pendingLabel(state.answering && state.pressed == action)
  }

  /// A text field under its label, which also names it to VoiceOver; `prompt` is its placeholder: what an empty field
  /// means for an optional one, an example for a required one.
  private func labelledField(_ label: String, prompt: String, text: Binding<String>) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(verbatim: label).font(.caption).foregroundStyle(.secondary)
        .accessibilityHidden(true)
      LockableText(text: text, locked: state.answering) { field in
        TextField(text: field, prompt: Text(verbatim: prompt), axis: .vertical) { Text(verbatim: label) }
          .fieldName(label)
          .lineLimit(1...4)
          .textFieldStyle(.roundedBorder)
      }
    }
  }

  private func header(_ title: String, systemImage: String) -> some View {
    Label(title, systemImage: systemImage)
      .font(.caption.weight(.semibold))
      .foregroundStyle(Color.accentColor)
      .accessibilityAddTraits(.isHeader)
  }

  /// Where the prompt is to be answered in the terminal: why, and the button that shows it.
  private var terminalOnly: some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Image(systemName: "apple.terminal").foregroundStyle(.secondary)
      Text(verbatim: l.shared("daemon.interaction_answer_failed.recovery")).font(.footnote)
        .frame(maxWidth: .infinity, alignment: .leading)
      showTerminalButton
    }
  }

  private var showTerminalButton: some View {
    Button(action: showTerminal) {
      Text(verbatim: l.app("sessionView.showTerminal"))
        .font(.footnote)
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.borderless)
  }

  /// An answer that did not go through, as the desktop window's alert tells it: its title, what happened with the way
  /// on, and the reason, then the button that shows the terminal.
  private func failed(_ failure: RequestError) -> some View {
    let words = failureWords(failure)
    return VStack(alignment: .leading, spacing: 4) {
      Label {
        Text(verbatim: l.shared("daemon.interaction_answer_failed.alertTitle")).font(.footnote.weight(.semibold))
      } icon: {
        Image(systemName: "exclamationmark.circle").foregroundStyle(.orange)
      }
      Text(verbatim: words.message).font(.footnote).frame(maxWidth: .infinity, alignment: .leading)
      if let reason = words.reason {
        // The daemon's reason is behind Details, as the desktop window's alert has it.
        DisclosureGroup {
          Text(verbatim: reason)
            .font(.caption)
            .foregroundStyle(.secondary)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
        } label: {
          Text(verbatim: l.shared("error.details")).font(.caption)
            .frame(minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
      }
      HStack {
        Spacer()
        showTerminalButton
      }
    }
    .padding(10)
    .background(Color.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
    .accessibilityElement(children: .contain)
  }

  /// What a failed answer says, and its reason where the daemon gives one.
  private func failureWords(_ failure: RequestError) -> (message: String, reason: String?) {
    let recovery = l.shared("daemon.interaction_answer_failed.recovery")
    let separator = l.shared("common.sentenceSeparator")
    switch failure {
    case .daemon(let error) where error.code == "interaction_answer_failed":
      // `named:` isolates the agent's name.
      let agent = l.providerLabel(error.params["agent"] ?? session.agent, client.store.providers)
      let summary = l.shared("daemon.interaction_answer_failed.summary", named: ["agent": agent])
      let detail = error.params["detail"].flatMap { $0.isEmpty ? nil : $0 }
      return (summary + separator + recovery, detail)
    case .daemon(let error):
      return (l.message(error) + separator + recovery, nil)
    case .connectionLost:
      return (l.shared("connection.error.connectionClosed") + separator + recovery, nil)
    case .notConnected:
      return (l.shared("connection.disconnected") + separator + recovery, nil)
    }
  }

  /// Tells VoiceOver once that an answer did not go through, as it comes onto the card.
  private func announce(_ failure: RequestError) {
    let words = failureWords(failure)
    let title = l.shared("daemon.interaction_answer_failed.alertTitle")
    // A line break, not the sentence separator, which is empty in some languages: the title is not part of the
    // sentence.
    AccessibilityNotification.Announcement(title + "\n" + words.message).post()
  }

  private func answer(_ body: ControlInput.RequestBody, action: String) {
    let client = client
    Task {
      await state.answer(body, action: action) { body throws(RequestError) in try await client.request(body) }
    }
  }
}
