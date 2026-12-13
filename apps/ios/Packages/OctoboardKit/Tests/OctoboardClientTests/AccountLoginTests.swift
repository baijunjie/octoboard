import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func question(
  _ id: String, kind: String? = nil, params: [String: String] = [:], options: [String]? = nil
) throws
  -> ControlOutput.LoginQuestion
{
  var fields: F.Fields = ["id": id, "params": params, "message": "x"]
  if let kind { fields["answer_kind"] = kind }
  if let options { fields["options"] = options }
  return try decoded(fields)
}

private func json(_ body: ControlInput.RequestBody) throws -> [String: Any] {
  let data = try JSONEncoder().encode(ControlInput.Request(body: body, id: "r1"))
  return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
}

@Suite struct AccountCapabilitiesTests {
  @Test func ownedAccountsAndTheLoginFlowFollowWhatTheProviderDeclares() throws {
    let providers = [try servedProvider("full"), try servedProvider("single", owned: false, loginFlow: false)]
    #expect(AccountCapabilities.offersOwnedAccounts(providers, agent: "full"))
    #expect(!AccountCapabilities.offersOwnedAccounts(providers, agent: "single"))
    #expect(AccountCapabilities.offersLoginFlow(providers, agent: "full"))
    #expect(!AccountCapabilities.offersLoginFlow(providers, agent: "single"))
    // A provider the daemon does not serve offers neither.
    #expect(!AccountCapabilities.offersOwnedAccounts(providers, agent: "gone"))
    #expect(!AccountCapabilities.offersLoginFlow(providers, agent: "gone"))
  }

  @Test func anAccountIsAddedOnlyForAnAgentWithAccountsOfItsOwn() throws {
    let providers = [try servedProvider("a"), try servedProvider("b", owned: false), try servedProvider("c")]
    #expect(AccountCapabilities.addingAccounts(["c", "b", "a"], providers: providers) == ["c", "a"])
  }
}

@Suite struct LoginQuestionTests {
  private let keys: Set<String> = [
    "provider.p.loginQuestion.keep", "provider.p.loginQuestion.keep.yes",
    "provider.p.loginQuestion.keep.no", "provider.p.loginQuestion.code", "provider.p.loginQuestion.code.field",
    "provider.p.loginQuestion.code.submit", "provider.p.loginQuestion.half", "provider.p.loginQuestion.half.yes",
    "provider.p.loginQuestion.pick", "provider.p.loginQuestion.pick.submit",
    "provider.p.loginQuestion.pick.option.a", "provider.p.loginQuestion.pick.option.a.description",
    "provider.p.loginQuestion.pick.option.b",
  ]

  @Test func aYesNoQuestionIsWordedByTheProvidersQuestionAndItsTwoAnswers() throws {
    let wording = LoginQuestions.wording(agent: "p", question: try question("keep"), has: keys.contains)
    #expect(
      wording
        == .yesNo(
          question: "provider.p.loginQuestion.keep", yes: "provider.p.loginQuestion.keep.yes",
          no: "provider.p.loginQuestion.keep.no"))
  }

  @Test func aSecretQuestionIsWordedByItsFieldAndSubmit() throws {
    let wording = LoginQuestions.wording(
      agent: "p", question: try question("code", kind: "secret_text"), has: keys.contains)
    #expect(
      wording
        == .secret(
          question: "provider.p.loginQuestion.code", field: "provider.p.loginQuestion.code.field",
          submit: "provider.p.loginQuestion.code.submit"))
  }

  @Test func aQuestionWithOptionsIsWordedByEachLabelAndWhereThereIsOneItsDescription() throws {
    let wording = LoginQuestions.wording(
      agent: "p", question: try question("pick", kind: "choice", options: ["a", "b"]), has: keys.contains)
    #expect(
      wording
        == .options(
          question: "provider.p.loginQuestion.pick", submit: "provider.p.loginQuestion.pick.submit",
          options: [
            .init(
              value: "a", label: "provider.p.loginQuestion.pick.option.a",
              description: "provider.p.loginQuestion.pick.option.a.description"),
            .init(value: "b", label: "provider.p.loginQuestion.pick.option.b", description: nil),
          ]))
  }

  @Test func aQuestionWithOptionsNeedsALabelForEveryOneAndAtLeastOne() throws {
    // An option of a newer daemon has no label here.
    #expect(
      LoginQuestions.wording(
        agent: "p", question: try question("pick", kind: "choice", options: ["a", "c"]), has: keys.contains)
        == .unworded)
    #expect(
      LoginQuestions.wording(
        agent: "p", question: try question("pick", kind: "choice", options: []), has: keys.contains) == .unworded)
    #expect(
      LoginQuestions.wording(agent: "p", question: try question("pick", kind: "choice"), has: keys.contains)
        == .unworded)
    // The question's own words or the submit button's are missing.
    let withoutSubmit = keys.filter { $0 != "provider.p.loginQuestion.pick.submit" }
    #expect(
      LoginQuestions.wording(
        agent: "p", question: try question("pick", kind: "choice", options: ["a", "b"]), has: withoutSubmit.contains)
        == .unworded)
    let withoutQuestion = keys.filter { $0 != "provider.p.loginQuestion.pick" }
    #expect(
      LoginQuestions.wording(
        agent: "p", question: try question("pick", kind: "choice", options: ["a", "b"]), has: withoutQuestion.contains)
        == .unworded)
  }

  @Test func aQuestionWithoutAllItsWordsOrOfAnUnknownKindCannotBeAnswered() throws {
    // An answer is missing.
    #expect(LoginQuestions.wording(agent: "p", question: try question("half"), has: keys.contains) == .unworded)
    // Words of another provider are not borrowed.
    #expect(LoginQuestions.wording(agent: "q", question: try question("keep"), has: keys.contains) == .unworded)
    // A yes/no question's words do not answer a secret one.
    #expect(
      LoginQuestions.wording(agent: "p", question: try question("keep", kind: "secret_text"), has: keys.contains)
        == .unworded)
    #expect(
      LoginQuestions.wording(agent: "p", question: try question("code", kind: "voice"), has: keys.contains)
        == .unworded)
  }

  @Test func onlyAWaitingLoginAsksItsQuestion() throws {
    let asked: F.Fields = ["id": "keep", "params": F.Fields(), "message": "x"]
    let base: F.Fields = [
      "agent": "p", "account": NSNull(), "authorization_url": NSNull(), "device_code": NSNull(),
      "opened_by_agent": false, "failure": NSNull(), "question": asked,
    ]
    let waiting: ControlOutput.AccountLogin = try decoded(F.merged(base, ["status": "waiting"]))
    let starting: ControlOutput.AccountLogin = try decoded(F.merged(base, ["status": "starting"]))
    #expect(LoginQuestions.asked(waiting)?.id == "keep")
    #expect(LoginQuestions.asked(starting) == nil)
    #expect(LoginQuestions.asked(nil) == nil)
  }

  @Test func theAnswerNamesTheQuestionAndTheAccount() throws {
    let yes = try json(
      AccountRequests.answerLoginQuestion(
        agent: "p", account: "a1", question: "keep", answer: LoginQuestions.answer(true)))
    #expect(yes["type"] as? String == "answer_account_login_question")
    #expect(yes["agent"] as? String == "p")
    #expect(yes["account"] as? String == "a1")
    #expect(yes["question"] as? String == "keep")
    #expect(yes["answer"] as? String == "yes")
    let no = try json(
      AccountRequests.answerLoginQuestion(
        agent: "p", account: nil, question: "keep", answer: LoginQuestions.answer(false)))
    #expect(no["answer"] as? String == "no")
    // The default account is an explicit null.
    #expect(no["account"] is NSNull)
    let secret = try json(
      AccountRequests.answerLoginQuestion(
        agent: "p", account: nil, question: "code", answer: LoginQuestions.answer(secret: "s3cr3t")))
    #expect((secret["answer"] as? [String: Any])?["secret_text"] as? String == "s3cr3t")
    let choice = try json(
      AccountRequests.answerLoginQuestion(
        agent: "p", account: nil, question: "pick", answer: LoginQuestions.answer(choice: "a")))
    #expect((choice["answer"] as? [String: Any])?["choice"] as? String == "a")
  }

  @Test func aRefusalThatOnlySaysTheQuestionIsGoneIsNoFailure() {
    #expect(LoginQuestions.isStale("login_question_not_open"))
    #expect(LoginQuestions.isStale("login_not_running"))
    #expect(!LoginQuestions.isStale("login_failed"))
  }
}

@MainActor
@Suite struct SignInHintTests {
  private func store(
    providers: [F.Fields], accounts: [F.Fields] = []
  ) throws -> DeviceStore {
    let store = DeviceStore()
    let snapshot = F.snapshot(providers: providers, settings: ["accounts": accounts])
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    return store
  }

  private func fields(_ id: String, loginFlow: Bool, configDir: String = ".tool") -> F.Fields {
    var fields = F.provider(id: id, label: id)
    var capabilities = fields["capabilities"] as? F.Fields ?? [:]
    capabilities["login_flow"] = loginFlow
    fields["capabilities"] = capabilities
    fields["default_config_dir"] = configDir
    return fields
  }

  private let stored: F.Fields = [
    "id": "w", "agent": "plain", "name": "Work", "config_dir": "/home/dev/.work", "share_default_config": false,
    "share_default_config_incomplete": false, "disabled": false, "versions": F.Fields(),
  ]

  @Test func theProvidersOwnHintComesFirstThenTheGenericOne() {
    #expect(SignInHint.key(agent: "p", has: { $0 == "provider.p.signInHint" }) == "provider.p.signInHint")
    #expect(SignInHint.key(agent: "p", has: { _ in false }) == "settings.accounts.signInHint")
  }

  @Test func onlyASignedOutAccountOfAProviderWithoutAFlowSaysHowToLogIn() throws {
    let providers = [try servedProvider("plain", loginFlow: false), try servedProvider("flow")]
    #expect(SignInHint.shows(providers: providers, agent: "plain", loginState: .notLoggedIn, disabled: false))
    #expect(!SignInHint.shows(providers: providers, agent: "plain", loginState: .notLoggedIn, disabled: true))
    #expect(!SignInHint.shows(providers: providers, agent: "plain", loginState: .loggedIn, disabled: false))
    #expect(!SignInHint.shows(providers: providers, agent: "plain", loginState: nil, disabled: false))
    #expect(!SignInHint.shows(providers: providers, agent: "flow", loginState: .notLoggedIn, disabled: false))
  }

  @Test func theDirectoryIsTheAccountsOwnOrTheProvidersUsualOne() throws {
    let store = try store(providers: [fields("plain", loginFlow: false)], accounts: [stored])
    #expect(SignInHint.configDir(in: store, agent: "plain", account: "w") == "/home/dev/.work")
    #expect(SignInHint.configDir(in: store, agent: "plain", account: nil) == "~/.tool")
    #expect(SignInHint.configDir(in: store, agent: "plain", account: "gone") == nil)
    #expect(SignInHint.configDir(in: store, agent: "other", account: nil) == nil)
  }

  @Test func anAccountNotSignedInOfAProviderWithoutAFlowAsksForItsOwnWayToLogIn() throws {
    let store = try store(providers: [fields("plain", loginFlow: false), fields("flow", loginFlow: true)])
    let named = DaemonError(
      code: "account_not_signed_in", params: ["agent_id": "plain", "config_dir": "/h/.plain"], message: "x")
    #expect(SignInHint.target(of: named, in: store) == .init(agent: "plain", dir: "/h/.plain"))
    let unnamedDir = DaemonError(code: "account_not_signed_in", params: ["agent_id": "plain"], message: "x")
    #expect(SignInHint.target(of: unnamedDir, in: store) == .init(agent: "plain", dir: "~/.tool"))
    // A provider with a flow, one not served, an error naming no agent and another code keep the advice to log in.
    let flow = DaemonError(code: "account_not_signed_in", params: ["agent_id": "flow"], message: "x")
    #expect(SignInHint.target(of: flow, in: store) == nil)
    let gone = DaemonError(code: "account_not_signed_in", params: ["agent_id": "gone"], message: "x")
    #expect(SignInHint.target(of: gone, in: store) == nil)
    #expect(SignInHint.target(of: DaemonError(code: "account_not_signed_in", message: "x"), in: store) == nil)
    let other = DaemonError(code: "account_disabled", params: ["agent_id": "plain"], message: "x")
    #expect(SignInHint.target(of: other, in: store) == nil)
  }

  @Test func theHintStandsInForTheRemedyOfTheFailureOnScreen() {
    let errors = ErrorCenter()
    errors.present(
      PresentedError(
        device: "Mac", title: nil, error: DaemonError(code: "account_not_signed_in", message: "x"), deviceID: "d1"))
    errors.recoveryOf = { _ in "accountNotSignedIn" }
    #expect(errors.currentRemedy == .manageAccounts)
    #expect(errors.currentSignInHint == nil)
    errors.signInHintOf = { _ in .init(agent: "plain", dir: "~/.tool") }
    #expect(errors.currentSignInHint == .init(agent: "plain", dir: "~/.tool"))
    #expect(errors.currentRemedy == nil)
  }
}
