import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias Prompt = ControlOutput.InteractionPrompt

private func permission(id: String = "i1", call: String? = "call-5", choices: [ControlOutput.PermissionChoice])
  -> ControlOutput.PendingInteraction
{
  .init(
    body: .permission(.init(tool: "Bash", title: "pnpm test", input: .object([:]), choices: choices)), id: id,
    callId: call)
}

private func questions(_ questions: [ControlOutput.Question], dismissible: Bool = false, id: String = "i2")
  -> ControlOutput.PendingInteraction
{
  .init(body: .question(.init(questions: questions, dismissible: dismissible)), id: id)
}

private func question(multiple: Bool = false, freeText: ControlOutput.FreeText? = nil) -> ControlOutput.Question {
  .init(
    text: "Which?", multiSelect: multiple, options: [.init(label: "A"), .init(label: "B"), .init(label: "C")],
    freeText: freeText)
}

private let allow = ControlOutput.PermissionChoice(id: "1", label: "Yes", effect: .allow)
private let deny = ControlOutput.PermissionChoice(id: "3", label: "No", effect: .deny, text: .optional)

@MainActor
@Suite struct InteractionFormTests {
  @Test func aPermissionChoiceIsAnsweredByItsIdWithTheNoteOnlyWhereItTakesText() {
    var form = InteractionForm(permission(choices: [allow, deny]))
    #expect(form.takesNote)
    form.note = "  run the sidebar tests only "
    #expect(
      form.choose(allow, session: "s1") == .answerInteraction(.init(session: "s1", interaction: "i1", choice: "1")))
    #expect(
      form.choose(deny, session: "s1")
        == .answerInteraction(.init(session: "s1", interaction: "i1", choice: "3", text: "run the sidebar tests only")))
    form.note = "  "
    #expect(
      form.choose(deny, session: "s1") == .answerInteraction(.init(session: "s1", interaction: "i1", choice: "3")))
  }

  @Test func aPromptWithNothingToChooseOrOfAnUnknownKindIsLeftToTheTerminal() {
    #expect(InteractionForm(permission(choices: [])).kind == .terminalOnly)
    #expect(InteractionForm(questions([])).kind == .terminalOnly)
    #expect(InteractionForm(.init(body: .unrecognized("elicitation"), id: "i9")).kind == .terminalOnly)
    #expect(!InteractionForm(permission(choices: [allow])).takesNote)
  }

  @Test func aSingleChoiceQuestionTakesOneOptionAndAMultipleOneSeveral() {
    var form = InteractionForm(questions([question(), question(multiple: true)]))
    #expect(form.answers == nil)
    form.toggle(0, of: 0)
    form.toggle(2, of: 0)
    #expect(form.selections[0] == [2])
    #expect(form.answers == nil)
    form.toggle(2, of: 1)
    form.toggle(0, of: 1)
    #expect(form.answers == [.init(selected: [2]), .init(selected: [0, 2])])
    form.toggle(0, of: 1)
    #expect(form.answers == [.init(selected: [2]), .init(selected: [2])])
    // An option or a question that is not there changes nothing.
    form.toggle(7, of: 0)
    form.toggle(0, of: 5)
    #expect(form.selections == [[2], [2]])
    #expect(
      form.submit(session: "s1")
        == .answerInteraction(
          .init(session: "s1", interaction: "i2", answers: [.init(selected: [2]), .init(selected: [2])])))
  }

  @Test func aWrittenAnswerGoesInsteadOfTheOptionsOrWithThemAsTheQuestionSays() {
    var form = InteractionForm(questions([question(freeText: .instead), question(freeText: .with), question()]))
    form.toggle(1, of: 0)
    form.texts[0] = " my own "
    form.texts[1] = "and this"
    form.texts[2] = "ignored"
    // The third question takes no written answer, so it still needs an option.
    #expect(form.answers == nil)
    form.toggle(0, of: 2)
    #expect(form.answers == [.init(text: "my own"), .init(text: "and this"), .init(selected: [0])])
    form.toggle(1, of: 1)
    #expect(form.answers?[1] == .init(selected: [1], text: "and this"))
  }

  @Test func dismissibleQuestionsCanBeDeclined() {
    let form = InteractionForm(questions([question()], dismissible: true))
    #expect(form.dismiss(session: "s1") == .answerInteraction(.init(session: "s1", interaction: "i2", dismiss: true)))
  }
}

/// A request that waits until the test lets it answer, so the test can act while an answer is under way.
@MainActor
private final class HeldRequest {
  private(set) var sent = 0
  private var release: CheckedContinuation<Void, Never>?
  var isHeld: Bool { release != nil }

  func answer(with outcome: Result<ControlOutput.Event, RequestError>) async throws(RequestError)
    -> ControlOutput.Event
  {
    sent += 1
    await withCheckedContinuation { release = $0 }
    return try outcome.get()
  }

  func letGo() {
    release?.resume()
    release = nil
  }
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct InteractionCardStateTests {
  @Test func eachSightingGetsAFreshFormAndNoInteractionTakesTheCardAway() {
    let state = InteractionCardState(session: "s1")
    state.update(permission(id: "i1", choices: [allow, deny]))
    state.form?.note = "typed"
    state.update(permission(id: "i1", choices: [allow, deny]))
    #expect(state.shown?.note == "typed")
    state.update(permission(id: "i2", choices: [allow, deny]))
    #expect(state.shown?.id == "i2")
    #expect(state.shown?.note == "")
    state.update(nil)
    #expect(state.shown == nil)
  }

  @Test func thePromptIsLeftToTheTerminalWithoutOneOrForOneWithNoFormOrAFailedAnswer() async {
    let answerable = permission(id: "i1", choices: [allow])
    // From the record alone, in the render that brings it, before the card has caught up.
    #expect(InteractionCardState.leavesAnswerToTerminal(nil))
    #expect(!InteractionCardState.leavesAnswerToTerminal(answerable))
    #expect(InteractionCardState.leavesAnswerToTerminal(permission(id: "i2", choices: [])))
    let state = InteractionCardState(session: "s1")
    #expect(!state.leavesAnswerToTerminal(answerable))
    state.update(answerable)
    #expect(!state.leavesAnswerToTerminal(answerable))
    let failed = DaemonError(code: "interaction_answer_failed", message: "failed")
    await state.answer(state.shown!.choose(allow, session: "s1")) { _ throws(RequestError) in throw .daemon(failed) }
    #expect(state.leavesAnswerToTerminal(answerable))
    // A new sighting the card has not caught up with is answerable again, its form not yet failed.
    #expect(!state.leavesAnswerToTerminal(permission(id: "i3", choices: [allow])))
  }

  @Test func aPromptNoLongerWaitingDropsItsCardUntilANewSighting() async {
    let state = InteractionCardState(session: "s1")
    state.update(permission(id: "i1", choices: [allow]))
    let gone = DaemonError(code: "interaction_not_waiting", params: ["session": "s1"], message: "gone")
    await state.answer(state.shown!.choose(allow, session: "s1")) { _ throws(RequestError) in throw .daemon(gone) }
    #expect(state.shown == nil)
    #expect(state.failure == nil)
    state.update(permission(id: "i3", choices: [allow]))
    #expect(state.shown?.id == "i3")
  }

  @Test func anAnswerThatCouldNotBePressedStaysOnTheCard() async {
    let state = InteractionCardState(session: "s1")
    state.update(permission(id: "i1", choices: [allow]))
    let failed = DaemonError(
      code: "interaction_answer_failed", params: ["agent": "claude", "detail": "key did not take"], message: "failed")
    var sent: [ControlInput.RequestBody] = []
    await state.answer(state.shown!.choose(allow, session: "s1")) { body throws(RequestError) in
      sent.append(body)
      throw .daemon(failed)
    }
    #expect(sent.count == 1)
    #expect(state.shown?.id == "i1")
    #expect(state.failure == .daemon(failed))
    // The card tells it, so the composer does not.
    #expect(state.failureCode == "interaction_answer_failed")
    #expect(!state.answering)
    // A new sighting starts clean.
    state.update(permission(id: "i2", choices: [allow]))
    #expect(state.failure == nil)
  }

  @Test func aSecondAnswerWhileOneIsUnderWayIsNotSent() async {
    let state = InteractionCardState(session: "s1")
    state.update(permission(id: "i1", choices: [allow, deny]))
    let held = HeldRequest()
    let body = state.shown!.choose(allow, session: "s1")
    let first = Task {
      await state.answer(body) { _ throws(RequestError) in try await held.answer(with: .success(.ack(.init(id: "r")))) }
    }
    await eventually { held.isHeld }
    #expect(state.answering)
    await state.answer(state.shown!.choose(deny, session: "s1")) { _ throws(RequestError) in
      try await held.answer(with: .success(.ack(.init(id: "r"))))
    }
    #expect(held.sent == 1)
    held.letGo()
    await first.value
    #expect(!state.answering)
  }

  @Test func theFailureOfAnAnswerToAnEarlierSightingIsNotShownOnTheNextCard() async {
    let state = InteractionCardState(session: "s1")
    state.update(permission(id: "i1", choices: [allow]))
    let held = HeldRequest()
    let body = state.shown!.choose(allow, session: "s1")
    let failed = DaemonError(code: "interaction_answer_failed", params: ["agent": "claude"], message: "failed")
    let first = Task {
      await state.answer(body) { _ throws(RequestError) in try await held.answer(with: .failure(.daemon(failed))) }
    }
    await eventually { held.isHeld }
    state.update(permission(id: "i2", choices: [allow]))
    held.letGo()
    await first.value
    #expect(state.shown?.id == "i2")
    #expect(state.failure == nil)
  }

  @Test func anAnswerCutOffByTheConnectionOrRefusedOtherwiseIsShownAsNotGoneThrough() async {
    let state = InteractionCardState(session: "s1")
    state.update(permission(id: "i1", choices: [allow]))
    await state.answer(state.shown!.choose(allow, session: "s1")) { _ throws(RequestError) in throw .connectionLost }
    #expect(state.shown?.id == "i1")
    #expect(state.failure == .connectionLost)
    #expect(state.failureCode == nil)
    #expect(!state.answering)

    let unsupported = DaemonError(code: "provider_unsupported", params: ["operation": "interactions"], message: "no")
    await state.answer(state.shown!.choose(allow, session: "s1")) { _ throws(RequestError) in
      throw .daemon(unsupported)
    }
    #expect(state.failure == .daemon(unsupported))
    #expect(state.failureCode == "provider_unsupported")
  }

  @Test func thePressedActionIsKnownWhileItsAnswerIsUnderWay() async {
    let state = InteractionCardState(session: "s1")
    state.update(permission(id: "i1", choices: [allow, deny]))
    var seen: String?
    await state.answer(state.shown!.choose(deny, session: "s1"), action: deny.id) { _ throws(RequestError) in
      seen = state.pressed
      return .ack(.init(id: "r"))
    }
    #expect(seen == deny.id)
    #expect(state.pressed == nil)
  }

  @Test func anAcceptedAnswerLeavesTheCardToTheWithdrawal() async {
    let state = InteractionCardState(session: "s1")
    state.update(permission(id: "i1", choices: [allow]))
    await state.answer(state.shown!.choose(allow, session: "s1")) { _ throws(RequestError) in .ack(.init(id: "r")) }
    #expect(state.shown?.id == "i1")
    state.update(nil)
    #expect(state.shown == nil)
  }

  @Test func theCardSitsUnderItsToolCallWhereTheListHoldsIt() {
    let call = ToolCallCard(
      .init(callId: "call-5", name: "Bash", category: .command, input: .object([:]), paths: [], status: .running))
    let rows = [
      ConversationRow(id: "seq:0", content: .user("Run it"), turn: 1, at: nil, isPending: false),
      ConversationRow(id: "call:call-5", content: .toolCall(call), turn: 1, at: nil, isPending: false),
    ]
    #expect(InteractionCardState.anchor(of: permission(call: "call-5", choices: [allow]), in: rows) == "call:call-5")
    #expect(InteractionCardState.anchor(of: permission(call: "call-9", choices: [allow]), in: rows) == nil)
    #expect(InteractionCardState.anchor(of: permission(call: nil, choices: [allow]), in: rows) == nil)
    #expect(InteractionCardState.anchor(of: nil, in: rows) == nil)
  }
}
