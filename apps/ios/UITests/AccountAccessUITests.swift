import XCTest

final class AccountAccessUITests: UITestCase {
  @MainActor
  func testAccountsAreNotGlobalSettings() {
    launch(demo: false)
    homeTab("Settings").waitOrFail().tap()
    button("Security").waitOrFail()
    XCTAssertFalse(button("Accounts").exists)
  }

  @MainActor
  func testTheSelectedDeviceMustBeConnected() {
    launch(["-demoDevice", "0", "-demoConnection", "disconnected"])
    homeTab("Devices").waitOrFail().tap()
    button("device-actions-laptop").waitOrFail().tap()
    XCTAssertFalse(button("Accounts").waitOrFail().isEnabled)
  }

  @MainActor
  func testSwitchingDevicesShowsOnlyTheNewDeviceAccounts() {
    launch(["-demoDevice", "0", "-demoEmptyServer", "YES"])
    openAccounts()
    XCTAssertFalse(text("MacBook Pro").exists)
    text("Personal").waitOrFail()
    backToDevices()
    openAccounts("server")
    XCTAssertFalse(text("Build server").exists)
    text("No agent added").waitOrFail()
    XCTAssertFalse(text("MacBook Pro").exists)
    XCTAssertFalse(app.switches.firstMatch.exists)
  }

  @MainActor
  func testEveryDisabledAccountRemainsAvailableToRestore() {
    launch(["-demoDevice", "0", "-demoAllAccountsDisabled", "YES"])
    openAccounts()
    XCTAssertFalse(text("MacBook Pro").exists)
    let personal = accountSwitch("Personal")
    let work = accountSwitch("Work")
    XCTAssertEqual(personal.waitOrFail().value as? String, "1")
    revealAccountControl(work, towardsEnd: true)
    XCTAssertEqual(work.value as? String, "1")
    work.switches.firstMatch.waitOrFail().tap()
    eventually("The host did not restore Work") { work.value as? String == "0" }
    revealAccountControl(personal, towardsEnd: false)
    XCTAssertEqual(personal.value as? String, "1")
    personal.swipeLeft()
    assertRestrictedActions()
    backToDevices()
    openAccounts()
    revealAccountControl(work, towardsEnd: true)
    XCTAssertEqual(work.value as? String, "0")
  }

  @MainActor
  func testAccountWithoutUsageOrLoginCapabilityStillOffersTemporaryDisable() {
    launch(["-demoDevice", "0", "-demoNoQuotaAgent", "YES"])
    openAccounts()
    let tabs = app.segmentedControls["account-agents"]
    let target = tabs.buttons["Grok Build"].firstMatch.waitOrFail()
    target.tap()
    XCTAssertTrue(target.isSelected)
    text("No usage reading").waitOrFail()
    accountSwitch("Default").waitOrFail()
    assertRestrictedActions()
  }

  @MainActor
  func testAgentTabsKeepAccountActionsLimitedToDisableAndRestore() {
    launch(["-demoDevice", "0"])
    openAccounts()
    let tabs = app.segmentedControls["account-agents"]
    let claude = tabs.buttons["Claude Code"].waitOrFail()
    XCTAssertTrue(claude.isSelected)
    accountSwitch("Personal").waitOrFail()
    assertRestrictedActions()
    let codex = tabs.buttons["Codex"].waitOrFail()
    codex.tap()
    eventually("Codex should be selected") { codex.isSelected && !claude.isSelected }
    app.switches.firstMatch.waitOrFail()
    assertRestrictedActions()
    claude.tap()
    accountSwitch("Personal").waitOrFail()
    assertRestrictedActions()
  }

  @MainActor
  func testSessionUsageLeavesOutDisabledAccounts() {
    openSessionUsage("s-lead")
    let codex = app.segmentedControls["account-agents"].buttons["Codex"].waitOrFail()
    codex.tap()
    eventually("Codex should be selected") { codex.isSelected }
    text("Main").waitOrFail()
    XCTAssertFalse(text("Team").exists)
    XCTAssertFalse(text("Disabled").exists)
    XCTAssertFalse(app.switches.firstMatch.exists)
  }

  @MainActor
  func testSessionUsageKeepsOnlyTheDisabledAccountTheSessionRunsOn() {
    openSessionUsage("s-lead", ["-demoAllAccountsDisabled", "YES"])
    text("Default").waitOrFail()
    text("Disabled").waitOrFail()
    // Codex runs in another session, which keeps neither its account nor its tab here.
    XCTAssertFalse(app.segmentedControls["account-agents"].exists)
    XCTAssertFalse(text("Personal").exists)
    XCTAssertFalse(text("Work").exists)
    XCTAssertFalse(app.switches.firstMatch.exists)
  }

  @MainActor
  func testSessionUsageSaysWhenEveryAccountIsDisabled() {
    openSessionUsage("s-docs", ["-demoAllAccountsDisabled", "YES"])
    text("No enabled account").waitOrFail()
    text("Disabled accounts are not shown here.").waitOrFail()
    XCTAssertFalse(app.segmentedControls["account-agents"].exists)
    XCTAssertFalse(text("No agent added").exists)
  }

  @MainActor
  private func openSessionUsage(_ session: String, _ arguments: [String] = []) {
    launchDetail(["-demoDevice", "0", "-demoSession", session] + arguments)
    button(startingWith: "Account usage: ").waitOrFail().tap()
    app.navigationBars["Account usage"].waitOrFail()
  }

  @MainActor
  private func openAccounts(_ device: String = "laptop") {
    homeTab("Devices").waitOrFail().tap()
    if usesHomeColumns { tap("device-sidebar-" + device) }
    button("device-actions-" + device).waitOrFail().tap()
    tap("Accounts")
    app.navigationBars["Accounts"].waitOrFail()
    expectDetailTabs()
  }

  @MainActor
  private func backToDevices() {
    let buttons = app.navigationBars["Accounts"].buttons
    (usesHomeColumns ? buttons.firstMatch : buttons["Remote devices"]).waitOrFail().tap()
    expectHomeTabs()
  }

  @MainActor
  private func revealAccountControl(_ control: XCUIElement, towardsEnd: Bool) {
    let list = app.collectionViews.containing(.switch, identifier: nil).firstMatch.waitOrFail()
    for _ in 0..<6 where !control.exists {
      if towardsEnd {
        list.swipeUp(velocity: .slow)
      } else {
        list.swipeDown(velocity: .slow)
      }
    }
    control.waitOrFail()
    scroll(list, toShow: control)
  }

  @MainActor
  private func accountSwitch(_ name: String) -> XCUIElement {
    app.switches["Disable account \(isolated(name))"].firstMatch
  }

  @MainActor
  private func assertRestrictedActions() {
    XCTAssertFalse(button(startingWith: "Log in").exists)
    for title in ["Add account", "Add agent", "Manage accounts", "Edit", "Remove", "Log out", "Redeem reset"] {
      XCTAssertFalse(button(title).exists)
    }
  }
}
