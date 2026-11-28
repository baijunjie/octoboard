import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

/// A page decoded from the JSON the daemon sends.
func reportPage(_ json: String) throws -> ControlOutput.PageContent {
  try JSONDecoder().decode(ControlOutput.PageContent.self, from: Data(json.utf8))
}

func reportComponent(_ json: String) throws -> ControlOutput.Component {
  try JSONDecoder().decode(ControlOutput.Component.self, from: Data(json.utf8))
}

@Suite struct ReportPageDecodingTests {
  @Test func everyComponentTypeDecodesToItsOwnCase() throws {
    let kinds: [(String, String)] = [
      ("section", #"{"type":"section","children":[{"type":"divider"}]}"#),
      ("markdown", #"{"type":"markdown","text":"x"}"#),
      ("text", #"{"type":"text","name":"a","label":"A"}"#),
      ("textarea", #"{"type":"textarea","name":"a","label":"A"}"#),
      ("number", #"{"type":"number","name":"a","label":"A"}"#),
      ("date", #"{"type":"date","name":"a","label":"A"}"#),
      ("time", #"{"type":"time","name":"a","label":"A"}"#),
      ("datetime", #"{"type":"datetime","name":"a","label":"A"}"#),
      ("radio", #"{"type":"radio","name":"a","label":"A","options":[{"value":"x"}]}"#),
      ("select", #"{"type":"select","name":"a","label":"A","options":[{"value":"x"}]}"#),
      ("checkboxes", #"{"type":"checkboxes","name":"a","label":"A","options":[{"value":"x"}]}"#),
      ("toggle", #"{"type":"toggle","name":"a","label":"A"}"#),
      ("slider", #"{"type":"slider","name":"a","label":"A","min":0,"max":5}"#),
      ("submit", #"{"type":"submit"}"#),
      ("choices", #"{"type":"choices","name":"a","options":[{"value":"x"}]}"#),
      ("columns", #"{"type":"columns","children":[{"type":"divider"},{"type":"divider"}]}"#),
      ("tabs", #"{"type":"tabs","tabs":[{"label":"a","children":[]},{"label":"b","children":[]}]}"#),
      ("divider", #"{"type":"divider","label":"x"}"#),
      ("callout", #"{"type":"callout","text":"x"}"#),
      ("key_values", #"{"type":"key_values","items":[{"key":"k","value":1}]}"#),
      ("stat", #"{"type":"stat","label":"l","value":"3 ms"}"#),
      ("code", #"{"type":"code","code":"x"}"#),
      ("diff", #"{"type":"diff","diff":"x"}"#),
      ("copyable", #"{"type":"copyable","text":"x"}"#),
      ("table", #"{"type":"table","columns":[{"label":"a"}],"rows":[[null]]}"#),
      ("chart", #"{"type":"chart","option":{"series":[]}}"#),
    ]
    for (tag, json) in kinds {
      let component = try reportComponent(json)
      #expect(component.tag == tag)
      if case .unrecognized = component { Issue.record("\(tag) decoded as unrecognized") }
    }
  }

  @Test func aComponentTypeTheAppDoesNotKnowIsKeptWithItsType() throws {
    let content = try reportPage(
      #"{"title":"T","body":[{"type":"hologram","depth":3},{"type":"markdown","text":"after"}]}"#)
    #expect(content.body.count == 2)
    #expect(content.body[0] == .unrecognized("hologram"))
    #expect(content.body[1].tag == "markdown")
  }

  @Test func aValueTheAppDoesNotKnowDecodesToItsUnrecognizedCase() throws {
    guard case .callout(let callout) = try reportComponent(#"{"type":"callout","text":"x","tone":"cosmic"}"#),
      case .stat(let stat) = try reportComponent(
        #"{"type":"stat","label":"l","value":1,"trend":"sideways","sentiment":"odd"}"#),
      case .table(let table) = try reportComponent(
        #"{"type":"table","columns":[{"label":"a","align":"centre"}],"rows":[[1]]}"#)
    else { Issue.record("did not decode"); return }
    #expect(callout.tone == .unrecognized("cosmic"))
    #expect(stat.trend == .unrecognized("sideways"))
    #expect(stat.sentiment == .unrecognized("odd"))
    #expect(table.columns[0].align == .unrecognized("centre"))
  }

  @Test func aMalformedPartMakesTheComponentFailToDecode() {
    // A required property missing is the daemon breaking its own schema: decoding throws, and the panel reports it
    // as a failed listing rather than showing half a page.
    #expect(throws: (any Error).self) { try reportComponent(#"{"type":"markdown"}"#) }
    #expect(throws: (any Error).self) { try reportPage(#"{"body":[{"type":"table","columns":[],"rows":[["x",{}]]}]}"#) }
  }

  @Test func childrenAreWalkedParentsFirst() throws {
    let content = try reportPage(
      """
      {"body":[{"type":"section","children":[{"type":"text","name":"a","label":"A"}]},
       {"type":"tabs","tabs":[{"label":"x","children":[{"type":"markdown","text":"m"}]},
                              {"label":"y","children":[{"type":"divider"}]}]}]}
      """)
    #expect(reportComponents(in: content.body).map(\.tag) == ["section", "text", "tabs", "markdown", "divider"])
  }

  @Test func anInputFieldReadsAsOneValueWithItsDefault() throws {
    #expect(
      try reportComponent(#"{"type":"number","name":"n","label":"N","default":5,"min":1}"#).input?.defaultValue
        == .text("5"))
    #expect(
      try reportComponent(#"{"type":"slider","name":"s","label":"S","min":2,"max":9}"#).input?.defaultValue
        == .amount(2))
    #expect(try reportComponent(#"{"type":"toggle","name":"t","label":"T"}"#).input?.defaultValue == .flag(false))
    let radio = try reportComponent(
      #"{"type":"radio","name":"r","label":"R","options":[{"value":"a"},{"value":"b","label":"B"}]}"#)
    #expect(radio.input?.options.map(\.label) == ["a", "B"])
    #expect(try reportComponent(#"{"type":"markdown","text":"x"}"#).input == nil)
  }
}

@Suite struct ReportFormTests {
  private let form = try! reportPage(
    """
    {"body":[
      {"type":"text","name":"name","label":"Name","required":true,"min_length":2,"max_length":5},
      {"type":"number","name":"count","label":"Count","min":0,"max":10,"step":2},
      {"type":"date","name":"day","label":"Day","min":"2026-01-01","max":"2026-12-31"},
      {"type":"checkboxes","name":"topics","label":"Topics","min_selected":2,"max_selected":3,
       "options":[{"value":"a"},{"value":"b"},{"value":"c"},{"value":"d"}]},
      {"type":"radio","name":"mode","label":"Mode","required":true,"options":[{"value":"fast"},{"value":"slow"}]},
      {"type":"toggle","name":"extra","label":"Extra"},
      {"type":"text","name":"why","label":"Why","visible_when":{"field":"extra","equals":true}},
      {"type":"section","visible_when":{"field":"mode","equals":"slow"},"children":[
        {"type":"text","name":"slowNote","label":"Note","required":true}]},
      {"type":"submit","label":"Send","name":"action","value":"send"}
    ]}
    """)

  private func values(_ changes: [String: ReportFieldValue] = [:]) -> ReportValues {
    ReportForm.defaultValues(of: form).merging(changes) { _, new in new }
  }

  private func issues(_ values: ReportValues, found: [String: ReportPatternFinding] = [:]) -> [String: ReportFieldIssue]
  {
    let visibility = ReportForm.Visibility(content: form, values: values)
    return Dictionary(
      uniqueKeysWithValues: ReportForm.issues(of: form, values: values, visibility: visibility, findings: found)
        .map { ($0.name, $0.issue) })
  }

  @Test func anEmptyRequiredFieldAndAnUnchosenRequiredChoiceAreWrong() {
    let found = issues(values())
    #expect(found["name"] == .required)
    #expect(found["mode"] == .requiredChoice)
    #expect(found["count"] == nil)
    #expect(found["topics"] == nil)
  }

  @Test func aTextOfOnlyBlanksCountsAsEmpty() {
    #expect(issues(values(["name": .text("   ")]))["name"] == .required)
  }

  @Test func lengthLimitsCountCharacters() {
    #expect(issues(values(["name": .text("a")]))["name"] == .minLength(2))
    #expect(issues(values(["name": .text("abcdef")]))["name"] == .maxLength(5))
    #expect(issues(values(["name": .text("abc")]))["name"] == nil)
  }

  @Test func aFormatCheckResultIsGoodOnlyForTheValueItWasFoundFor() {
    let finding = ReportPatternFinding(value: "abc", result: .mismatch)
    #expect(issues(values(["name": .text("abc")]), found: ["name": finding])["name"] == .pattern)
    #expect(issues(values(["name": .text("abd")]), found: ["name": finding])["name"] == nil)
    let unchecked = ReportPatternFinding(value: "abc", result: .unchecked)
    #expect(issues(values(["name": .text("abc")]), found: ["name": unchecked])["name"] == .patternUnchecked)
  }

  @Test func numbersAreCheckedForShapeBoundsAndStep() {
    #expect(issues(values(["count": .text("abc")]))["count"] == .notANumber)
    #expect(issues(values(["count": .text("-2")]))["count"] == .min(0))
    #expect(issues(values(["count": .text("12")]))["count"] == .max(10))
    #expect(issues(values(["count": .text("3")]))["count"] == .step(2))
    #expect(issues(values(["count": .text("4")]))["count"] == nil)
    #expect(ReportForm.parseNumber("1,5") == .value(1.5))
    #expect(ReportForm.parseNumber("1,000,5") == .invalid)
    #expect(ReportForm.parseNumber(" ") == .empty)
  }

  @Test func datesAreCheckedAgainstTheirBounds() {
    #expect(issues(values(["day": .text("2025-12-31")]))["day"] == .notBefore("2026-01-01"))
    #expect(issues(values(["day": .text("2027-01-01")]))["day"] == .notAfter("2026-12-31"))
    #expect(issues(values(["day": .text("2026-06-01")]))["day"] == nil)
  }

  @Test func selectionLimitsApplyOnlyOnceSomethingIsChosen() {
    #expect(issues(values(["topics": .selection(["a"])]))["topics"] == .minSelected(2))
    #expect(issues(values(["topics": .selection(["a", "b", "c", "d"])]))["topics"] == .maxSelected(3))
    #expect(issues(values(["topics": .selection(["a", "b"])]))["topics"] == nil)
  }

  @Test func aHiddenFieldIsNeitherCheckedNorSubmitted() {
    let hidden = values(["name": .text("Ada"), "mode": .text("fast"), "slowNote": .text("")])
    #expect(issues(hidden)["slowNote"] == nil)
    let shown = values(["name": .text("Ada"), "mode": .text("slow")])
    #expect(issues(shown)["slowNote"] == .required)

    guard case .submit(let data) = ReportForm.press(on: form, values: hidden, submitter: nil) else {
      Issue.record("expected a submission"); return
    }
    #expect(data["slowNote"] == nil)
    #expect(data["why"] == nil)
  }

  @Test func aFieldShownByAnAnswerAppearsAndDisappearsWithIt() {
    func shown(_ extra: Bool) -> Bool {
      ReportForm.Visibility(content: form, values: values(["extra": .flag(extra)])).isShown(field: "why")
    }
    #expect(!shown(false))
    #expect(shown(true))
  }

  @Test func whatDependsOnAHiddenFieldIsHiddenToo() throws {
    let chain = try reportPage(
      """
      {"body":[{"type":"toggle","name":"a","label":"A"},
        {"type":"text","name":"b","label":"B","visible_when":{"field":"a","equals":true}},
        {"type":"text","name":"c","label":"C","visible_when":{"field":"b","equals":"x"}}]}
      """)
    let visibility = ReportForm.Visibility(
      content: chain, values: ["a": .flag(false), "b": .text("x"), "c": .text("")])
    #expect(!visibility.isShown(field: "c"))
    let open = ReportForm.Visibility(content: chain, values: ["a": .flag(true), "b": .text("x"), "c": .text("")])
    #expect(open.isShown(field: "c"))
  }

  @Test func aConditionThatLeadsBackToItselfIsNeverMet() throws {
    let loop = try reportPage(
      """
      {"body":[{"type":"text","name":"a","label":"A","visible_when":{"field":"b","equals":"x"}},
               {"type":"text","name":"b","label":"B","visible_when":{"field":"a","equals":"x"}}]}
      """)
    let visibility = ReportForm.Visibility(content: loop, values: ["a": .text("x"), "b": .text("x")])
    #expect(!visibility.isShown(field: "a"))
    #expect(!visibility.isShown(field: "b"))
  }

  @Test func conditionsReadEachKindOfFieldAsItsOwnValue() throws {
    let page = try reportPage(
      """
      {"body":[{"type":"checkboxes","name":"c","label":"C","options":[{"value":"a"},{"value":"b"}]},
               {"type":"number","name":"n","label":"N"},
               {"type":"slider","name":"s","label":"S","min":0,"max":10},
               {"type":"markdown","text":"x","visible_when":{"field":"c","equals":"b"}}]}
      """)
    func holds(_ condition: String, _ values: ReportValues) -> Bool {
      let when = try! JSONDecoder().decode(ControlOutput.VisibleWhen.self, from: Data(condition.utf8))
      return ReportForm.Visibility(content: page, values: values).holds(when)
    }
    #expect(holds(#"{"field":"c","equals":"b"}"#, ["c": .selection(["a", "b"])]))
    #expect(!holds(#"{"field":"c","equals":"b"}"#, ["c": .selection(["a"])]))
    #expect(holds(#"{"field":"n","equals":3}"#, ["n": .text("3,0")]))
    #expect(holds(#"{"field":"s","equals":7}"#, ["s": .amount(7)]))
    #expect(!holds(#"{"field":"s","equals":"7"}"#, ["s": .amount(7)]))
    #expect(!holds(#"{"field":"nobody","equals":"7"}"#, [:]))
  }

  @Test func theSubmissionHoldsOneValueForEachShownFieldAndTheSubmitterNamed() {
    let all = values([
      "name": .text("Ada"), "count": .text("4"), "day": .text("2026-02-03"),
      "topics": .selection(["c", "a"]), "mode": .text("slow"), "extra": .flag(true), "why": .text("because"),
      "slowNote": .text("note"),
    ])
    let submitter = ReportSubmitter(name: "action", value: "send")
    guard case .submit(let data) = ReportForm.press(on: form, values: all, submitter: submitter) else {
      Issue.record("expected a submission"); return
    }
    #expect(
      data == [
        "name": .string("Ada"), "count": .number(4), "day": .string("2026-02-03"),
        // In the options' order, whatever order they were ticked in.
        "topics": .array(["a", "c"]), "mode": .string("slow"), "extra": .bool(true), "why": .string("because"),
        "slowNote": .string("note"), "action": .string("send"),
      ])
  }

  @Test func anEmptyOptionalFieldIsLeftOut() {
    let ok = values(["name": .text("Ada"), "mode": .text("fast")])
    guard case .submit(let data) = ReportForm.press(on: form, values: ok, submitter: nil) else {
      Issue.record("expected a submission"); return
    }
    #expect(data["count"] == nil)
    #expect(data["day"] == nil)
    #expect(data["topics"] == nil)
    // A toggle and a slider always hold a value.
    #expect(data["extra"] == .bool(false))
  }

  @Test func aPressWithAWrongFieldSendsNothingAndNamesTheFirstWrongOne() {
    let bad = values(["mode": .text("fast")])
    #expect(ReportForm.press(on: form, values: bad, submitter: nil) == .invalid(first: "name"))
  }

  @Test func theSubmitPageRequestCarriesTheValues() throws {
    let body = ReportForm.request(
      page: "p1", data: ["name": .string("Ada"), "n": .number(2), "ok": .bool(true), "t": .array(["a", "b"])])
    guard case .submitPage(let request) = body else { Issue.record("not a submit_page"); return }
    #expect(request.page == "p1")
    #expect(
      request.data
        == .object([
          "name": .string("Ada"), "n": .number(2), "ok": .bool(true), "t": .array([.string("a"), .string("b")]),
        ]))
  }

  @Test func aStoredSubmissionShowsItsValuesAndTheEmptyOnesForWhatItLeftOut() {
    let shown = ReportForm.values(
      of: form,
      submission: ["name": .string("Ada"), "count": .number(4), "topics": .array(["a"]), "extra": .bool(true)])
    #expect(shown["name"] == .text("Ada"))
    #expect(shown["count"] == .text("4"))
    #expect(shown["topics"] == .selection(["a"]))
    #expect(shown["extra"] == .flag(true))
    #expect(shown["day"] == .text(""))
  }

  @Test func theSubmittersAreToldApartByTheirPlace() throws {
    let page = try reportPage(
      """
      {"body":[{"type":"submit","name":"go","value":"a"},{"type":"submit","name":"go","value":"b"},
               {"type":"choices","name":"pick","options":[{"value":"x"}]}]}
      """)
    let buttons = ReportForm.submitButtons(of: page)
    #expect(buttons.count == 2)
    #expect(ReportForm.submitter(of: buttons[1]) == ReportSubmitter(name: "go", value: "b"))
    #expect(ReportForm.submitKey(place: 0) != ReportForm.submitKey(place: 1))
    #expect(ReportForm.hasSubmitter(page))
    #expect(!ReportForm.hasSubmitter(try reportPage(#"{"body":[{"type":"markdown","text":"x"}]}"#)))
  }

  @Test func aPageTakesOneSubmissionAndOnlyFromTheNewest() {
    #expect(!ReportSubmitRule.isLocked(isNewest: true, submitted: false, pending: false))
    #expect(ReportSubmitRule.isLocked(isNewest: false, submitted: false, pending: false))
    #expect(ReportSubmitRule.isLocked(isNewest: true, submitted: true, pending: false))
    #expect(ReportSubmitRule.isLocked(isNewest: true, submitted: false, pending: true))
  }

  @Test func theFormatCheckMatchesTheWholeValueAndGivesUpOnAHostilePattern() {
    #expect(ReportPattern.test("[a-z]+", against: "abc") == .match)
    #expect(ReportPattern.test("[a-z]+", against: "abc1") == .mismatch)
    #expect(ReportPattern.test("a|ab", against: "ab") == .match)
    #expect(ReportPattern.test("(unclosed", against: "x") == .unchecked)
    #expect(ReportPattern.test("(a+)+$", against: String(repeating: "a", count: 40) + "!", timeout: 0.05) == .unchecked)
  }
}
