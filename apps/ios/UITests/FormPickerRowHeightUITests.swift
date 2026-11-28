import XCTest

final class FormPickerRowHeightUITests: UITestCase {
  @MainActor
  func testSettingsPickersMatchNativeNavigationRowHeight() {
    launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"], demo: false)
    homeTab("Settings").waitOrFail().tap()
    let reference = button(usesHomeColumns ? "local-notifications" : "Appearance").waitOrFail()
    let standard = cell(containing: reference).frame.height

    if !usesHomeColumns { tap("General") }
    let language = button("app-language").waitOrFail()
    let languageHeight = cell(containing: language).frame.height
    let title = language.staticTexts["Language"].waitOrFail()
    XCTAssertGreaterThan(title.frame.width, 20)
    assertTarget(language, title: "Language", value: "Follow system")
    if !usesHomeColumns { app.navigationBars["General"].buttons["Settings"].waitOrFail().tap() }
    tap("Appearance")

    let theme = button(startingWith: "Theme").waitOrFail()
    let markdown = button(startingWith: "Markdown style").waitOrFail()
    let themeHeight = cell(containing: theme).frame.height
    let markdownCell = cell(containing: markdown)
    let markdownHeight = markdownCell.frame.height
    assertTarget(theme, title: "Theme", value: "System")
    assertTarget(markdown, title: "Markdown style", value: "Tailwind")
    print(
      "Form cell heights (pt): Reference \(standard), Language \(languageHeight), "
        + "Theme \(themeHeight), Markdown \(markdownHeight)")
    XCTAssertEqual(languageHeight, standard, accuracy: 0.5)
    XCTAssertEqual(themeHeight, standard, accuracy: 0.5)
    XCTAssertEqual(markdownHeight, standard, accuracy: 0.5)

    markdownCell.coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: 0.15)).tap()
    tapMenuItem("GitHub")
    assertTarget(markdown, title: "Markdown style", value: "GitHub")
    cell(containing: markdown).coordinate(withNormalizedOffset: CGVector(dx: 0.975, dy: 0.85)).tap()
    tapMenuItem("Newsprint")
    assertTarget(markdown, title: "Markdown style", value: "Newsprint")
  }

  @MainActor
  func testNewSessionPickersMatchNameFieldHeight() {
    launch([
      "-demoDevice", "0", "-demoSheet", "newSession", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL",
    ])
    let name = app.textFields["Name prefix"].waitOrFail()
    let agent = button(startingWith: "Agent").waitOrFail()
    let account = button(startingWith: "\(isolated("Claude Code")) account").waitOrFail()
    let nameHeight = cell(containing: name).frame.height
    let agentHeight = cell(containing: agent).frame.height
    let accountHeight = cell(containing: account).frame.height
    print("New session cell heights (pt): Name prefix \(nameHeight), Agent \(agentHeight), Account \(accountHeight)")
    XCTAssertEqual(agentHeight, nameHeight, accuracy: 0.5)
    XCTAssertEqual(accountHeight, nameHeight, accuracy: 0.5)
    assertTarget(agent, title: "Agent", value: "Claude Code")
    // The Automatic account is the scheduled task form's alone.
    XCTAssertFalse(account.staticTexts["Automatic"].exists)
  }

  @MainActor
  func testLongAccountPickerTitleMovesItsSelectionUnderIt() throws {
    launch([
      "-demoDevice", "0", "-demoSheet", "newSession", "-demoLanguage", "ru", "-UIPreferredContentSizeCategoryName",
      "UICTContentSizeCategoryL",
    ])
    // The title leaves too little of the selection only on an iPhone's narrower widths.
    try XCTSkipIf(app.frame.width > 402, "The account row can stay on one line in a wider window.")
    let agent = button(startingWith: "Агент").waitOrFail()
    let account = button(startingWith: "Учётная запись").waitOrFail()
    assertTarget(account, title: "Учётная запись", value: "По умолчанию")
    XCTAssertEqual(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Учётная запись")).count, 1)
    // By its whole label: the row's own element begins with the title too.
    let title = account.staticTexts["Учётная запись \(isolated("Claude Code"))"].waitOrFail()
    let value = account.staticTexts["По умолчанию"].waitOrFail()
    XCTAssertGreaterThanOrEqual(value.frame.minY, title.frame.maxY - 1)
    // Leading-aligned, after the usage bar: a trailing selection would start past the title's middle.
    XCTAssertLessThan(value.frame.minX, title.frame.midX)
    let tall = cell(containing: account).frame.height
    XCTAssertGreaterThan(tall, cell(containing: agent).frame.height + 1)

    cell(containing: account).coordinate(withNormalizedOffset: CGVector(dx: 0.975, dy: 0.15)).tap()
    chooseMenuItem(startingWith: "По умолчанию")
    cell(containing: account).coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: 0.85)).tap()
    chooseMenuItem(startingWith: "Work")
    assertTarget(account, title: "Учётная запись", value: "Work")
    XCTAssertLessThanOrEqual(cell(containing: account).frame.height, tall + 0.5)
    cell(containing: account).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    chooseMenuItem(startingWith: "По умолчанию")
    assertTarget(account, title: "Учётная запись", value: "По умолчанию")
    XCTAssertEqual(cell(containing: account).frame.height, tall, accuracy: 0.5)
  }

  @MainActor
  func testModelPickerStaysOnOneLineWithLongAndShortSelections() {
    launch([
      "-demoDevice", "0", "-demoSheet", "changeModel", "-UIPreferredContentSizeCategoryName",
      "UICTContentSizeCategoryL",
    ])
    let model = button(startingWith: "Model").waitOrFail()
    eventually("The models did not load") { model.isEnabled }
    // The inherited choice names the setting it resolves to.
    assertTarget(model, title: "Model", value: "Same as project (")
    let title = model.staticTexts["Model"].waitOrFail()
    let value = model.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Same as project ("))
      .firstMatch.waitOrFail()
    XCTAssertEqual(value.frame.midY, title.frame.midY, accuracy: 1)
    let height = cell(containing: model).frame.height

    model.tap()
    chooseMenuItem(startingWith: "Extended")
    assertTarget(model, title: "Model", value: "Extended")
    XCTAssertEqual(cell(containing: model).frame.height, height, accuracy: 0.5)
    model.tap()
    chooseMenuItem(startingWith: "Same as project")
    assertTarget(model, title: "Model", value: "Same as project (")
    XCTAssertEqual(cell(containing: model).frame.height, height, accuracy: 0.5)
  }

  @MainActor
  func testLanguagePickerKeepsItsTitleWholeAtLargestArabicTextSize() throws {
    try requireLargeText()
    launch(
      ["-AppleLanguages", "(ar)", "-AppleLocale", "ar", "-AppleTextDirection", "YES"] + largeTextArguments, demo: false)
    homeTab("الإعدادات").waitOrFail().tap()

    if !usesHomeColumns { tap("عام") }
    let picker = button("app-language").waitOrFail()
    let languageCell = cell(containing: picker)
    assertTarget(picker, title: "اللغة", value: "لغة النظام")
    let title = picker.staticTexts["اللغة"].waitOrFail()
    let value = picker.staticTexts["لغة النظام"].waitOrFail()
    XCTAssertGreaterThan(value.frame.width, 0)
    XCTAssertGreaterThan(title.frame.midX, languageCell.frame.midX)
    XCTAssertGreaterThanOrEqual(title.frame.minX, languageCell.frame.minX)
    XCTAssertLessThanOrEqual(title.frame.maxX, languageCell.frame.maxX)
    // The measured widths decide which layout this is.
    if value.frame.minY >= title.frame.maxY - 1 {
      XCTAssertEqual(value.frame.maxX, title.frame.maxX, accuracy: 1)
    } else {
      XCTAssertEqual(value.frame.midY, title.frame.midY, accuracy: 1)
      XCTAssertLessThanOrEqual(value.frame.maxX, title.frame.minX)
    }
    languageCell.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.85)).tap()
    tapMenuItem("لغة النظام")
    button("لغة النظام").waitGone()
    languageCell.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.15)).tap()
    tapMenuItem("English")
    app.navigationBars["General"].waitOrFail()
    assertTarget(picker, title: "Language", value: "English")
  }

  /// Taps the open menu's item whose label starts with `name`, the label going on with what is said of the option, and
  /// waits for the menu to close.
  @MainActor
  private func chooseMenuItem(startingWith name: String) {
    let item = button(startingWith: name).waitOrFail()
    eventually("The \(name) menu item is not hittable") { item.isHittable }
    item.tap()
    item.waitGone()
  }

  @MainActor
  private func assertTarget(_ picker: XCUIElement, title: String, value: String) {
    eventually("The picker should expose its title and current value in one button") {
      picker.label.contains(title) && (picker.label.contains(value) || picker.value as? String == value)
    }
    XCTAssertGreaterThanOrEqual(picker.frame.width, 44)
    XCTAssertGreaterThanOrEqual(picker.frame.height, 44)
  }

  @MainActor
  private func cell(containing element: XCUIElement) -> XCUIElement {
    app.cells.containing(NSPredicate(format: "identifier == %@ AND label == %@", element.identifier, element.label))
      .firstMatch.waitOrFail()
  }
}
