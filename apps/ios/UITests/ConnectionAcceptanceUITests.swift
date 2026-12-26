import XCTest

/// Connecting to a real daemon over SSH: connection links, each way of signing in, two devices at once, and what each
/// failure says. They run against scratch hosts on the Mac (`scripts/acceptance/README.md`): `OCTOBOARD_ACCEPTANCE_A`
/// and `OCTOBOARD_ACCEPTANCE_B` name the connection files of two hosts of the server form and
/// `OCTOBOARD_ACCEPTANCE_APP` that of one started with `--application`, and `OCTOBOARD_ACCEPTANCE_0_2_4` to `_0_2_8`
/// those of hosts running these released daemons; a test whose host is not named is skipped.
/// The tests change the hosts' state and put it back.
/// They run on an iPhone, whose device rows connect when tapped.
final class ConnectionAcceptanceUITests: UITestCase {
  private static let first = "OCTOBOARD_ACCEPTANCE_A"
  private static let second = "OCTOBOARD_ACCEPTANCE_B"
  private static let application = "OCTOBOARD_ACCEPTANCE_APP"

  override func setUpWithError() throws {
    try super.setUpWithError()
    try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .pad)
  }

  // MARK: Steps

  /// Fills the device form in by hand and adds the device, which connects at once, on `port` where it is not the host's.
  @MainActor
  private func add(
    _ host: AcceptanceHost, named name: String, port: Int? = nil, pastedKey: Bool = false, octoboardd: Bool = false
  ) {
    // The list's own button opens a menu; the first device is added from the empty list's.
    if !button("Enter manually").waitForExistence(timeout: 3) { tap("Add remote device") }
    tap("Enter manually")
    replaceText(in: field("Same as the host"), with: name)
    replaceText(in: field("Host"), with: "127.0.0.1")
    replaceText(in: field("SSH port"), with: String(port ?? host.sshPort))
    replaceText(in: field("User"), with: host.user)
    if pastedKey { choose("Private key text") }
    if octoboardd { replaceText(in: field("Found by itself"), with: host.octoboardd) }
    tap("Add")
    row(name).waitOrFail()
  }

  @MainActor
  private func choose(_ label: String) {
    let option = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    if !option.isHittable { app.swipeUp() }
    option.waitOrFail().tap()
  }

  @MainActor
  private func row(_ name: String) -> XCUIElement {
    usesHomeColumns ? button(name) : button(startingWith: name + ",")
  }

  /// What VoiceOver reads of a device's row: an iPad sidebar row reads its state as its value, a compact row in its
  /// label.
  @MainActor
  private func spoken(_ name: String) -> String {
    let element = row(name).waitOrFail()
    return [element.label, element.value as? String ?? ""].joined(separator: ", ")
  }

  @MainActor
  private func enterPassword(_ password: String) {
    app.navigationBars["Enter password"].waitOrFail(20)
    let field = app.secureTextFields.firstMatch
    field.waitOrFail().tap()
    field.typeText(password)
    frontButton("Connect").tap()
  }

  /// Confirms the host key asked about, which must be the host's own.
  @MainActor
  private func confirmHostKey(of host: AcceptanceHost) {
    let question = app.navigationBars["Confirm the host key"]
    question.waitOrFail(20)
    XCTAssertTrue(text(host.hostKeyFingerprint).exists, "Another fingerprint than the host's is shown")
    tapSheetAction("Connect", in: "Confirm the host key")
    question.waitGone()
  }

  /// Answers whether to add the app's own key.
  @MainActor
  private func answerDeviceKey(add: Bool) {
    let label = add ? "Add key" : "Do not add"
    let offer = app.navigationBars["Turn on quick sign-in?"].waitOrFail(30)
    tapSheetAction(label, in: "Turn on quick sign-in?")
    offer.waitGone()
  }

  @MainActor
  private func expectConnected(_ name: String) {
    if !app.tabBars.buttons["Devices"].isSelected { app.tabBars.buttons["Devices"].tap() }
    eventually("\(name) is not shown as connected", timeout: 60) { self.spoken(name).contains("Connected") }
  }

  /// The alert a failed connection shows, checked for `parts` and closed.
  @MainActor
  private func expectFailure(_ title: String, _ parts: String...) {
    let alert = app.alerts[title]
    alert.waitOrFail(60)
    for part in parts {
      XCTAssertTrue(
        alert.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch.exists,
        "The failure does not say: \(part)")
    }
    alert.buttons["OK"].tap()
    alert.waitGone()
  }

  // MARK: A1

  @MainActor
  private func importLink(from variable: String) throws {
    let host = try AcceptanceHost.read(variable)
    let link = try AcceptanceHost.tell(variable, "connection-link")
    launch(demo: false)
    tap("Enter manually")
    tap("Import from Link")
    let input = field("Connection details")
    input.waitOrFail().tap()
    input.typeText(link)
    frontButton("Continue").tap()
    app.navigationBars["Import from Link"].waitGone()
    XCTAssertEqual(field("Host").value as? String, "127.0.0.1")
    XCTAssertEqual(field("SSH port").value as? String, String(host.sshPort))
    XCTAssertFalse((field("User").value as? String ?? "").isEmpty)
    XCTAssertEqual(field("Found by itself").value as? String, host.octoboardd)
    let name = field("Same as the host").value as? String ?? ""
    tap("Add")
    row(name.isEmpty ? "127.0.0.1" : name).waitOrFail()
  }

  @MainActor
  func testTheServersConnectionLinkFillsTheFormAndAddsTheDevice() throws {
    try importLink(from: Self.first)
  }

  @MainActor
  func testTheDesktopDaemonsConnectionLinkFillsTheFormAndAddsTheDevice() throws {
    try AcceptanceHost.tell(Self.application, "daemon", "start")
    try AcceptanceHost.tell(Self.application, "remote-access", "on")
    try importLink(from: Self.application)
  }

  // MARK: A2

  @MainActor
  func testAPasswordThenTheAppsKeySignInAndTwoDevicesStayConnected() throws {
    let (one, two) = (try AcceptanceHost.read(Self.first), try AcceptanceHost.read(Self.second))
    launch(demo: false)
    add(one, named: "First")
    enterPassword(one.password)
    confirmHostKey(of: one)
    answerDeviceKey(add: true)
    expectConnected("First")

    app.tabBars.buttons["Devices"].tap()
    add(two, named: "Second", pastedKey: true)
    let prompt = app.navigationBars["Paste private key"]
    prompt.waitOrFail(20)
    let input = app.textViews.firstMatch
    input.waitOrFail().tap()
    input.typeText(try String(contentsOfFile: two.privateKeyFile, encoding: .utf8))
    prompt.buttons["Connect"].tap()
    confirmHostKey(of: two)
    answerDeviceKey(add: false)
    expectConnected("Second")
    expectConnected("First")

    // The app's own key signs in to the first alone, asking for nothing. The second, whose key was not added, may ask
    // for its own again.
    app.terminate()
    launch(demo: false, reset: false)
    app.tabBars.buttons["Devices"].waitOrFail(20)
    if prompt.waitForExistence(timeout: 15) {
      prompt.buttons["Cancel"].tap()
      prompt.waitGone()
    }
    app.tabBars.buttons["Devices"].tap()
    if spoken("First").contains("Not connected") { row("First").tap() }
    app.navigationBars["Enter password"].staysAbsent(for: 5, "The password was asked again")
    expectConnected("First")
  }

  /// Launches with no device and waits until `host` holds none of the app's keys: the reset takes those of an earlier
  /// test back in the background, so lines counted before that would go while the test runs.
  @MainActor
  private func launchWithoutKeys(on host: AcceptanceHost) {
    launch(demo: false)
    eventually("The host holds a key of an earlier run", timeout: 60) { (try? host.appKeyMarks()) == [] }
  }

  // MARK: Signing in with a saved device's key

  /// The first host saved again under another address, signing in the first time with the key of `lender`.
  @MainActor
  private func add(_ host: AcceptanceHost, named name: String, borrowingFrom lender: String) {
    tap("Add remote device")
    tap("Enter manually")
    replaceText(in: field("Same as the host"), with: name)
    replaceText(in: field("Host"), with: "localhost")
    replaceText(in: field("SSH port"), with: String(host.sshPort))
    replaceText(in: field("User"), with: "someone-else")
    choose("Key of a saved device")
    keepScreenshot("The choice of a saved device's key")
    tap("Add")
    text("Choose a saved device.").waitOrFail()
    button(startingWith: "Saved device").waitOrFail().tap()
    button(startingWith: lender).waitOrFail().tap()
    // The key is for the account it was accepted for alone.
    tap("Add")
    text(containing: "This key is only for the user").waitOrFail()
    keepScreenshot("Another account than the key's")
    replaceText(in: field("User"), with: host.user)
    tap("Add")
    row(name).waitOrFail()
  }

  @MainActor
  private func keepScreenshot(_ name: String) {
    let attachment = XCTAttachment(screenshot: app.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  @MainActor
  private func remove(_ name: String) {
    row(name).waitOrFail().swipeLeft()
    tap("Remove")
    text(containing: "Other devices saved for this account keep their own keys.").waitOrFail()
    keepScreenshot("Removing one of two devices of an account")
    frontButton("Remove").tap()
    row(name).waitGone()
  }

  @MainActor
  func testANewDeviceSignsInWithASavedDevicesKeyOnceAndEachKeepsItsOwn() throws {
    let host = try AcceptanceHost.read(Self.first)
    launchWithoutKeys(on: host)
    add(host, named: "First")
    enterPassword(host.password)
    confirmHostKey(of: host)
    answerDeviceKey(add: true)
    expectConnected("First")
    XCTAssertEqual(try host.appKeyMarks().count, 1)

    app.tabBars.buttons["Devices"].tap()
    add(host, named: "Away", borrowingFrom: "First")
    // Nothing is asked but whether to add the new device's own key.
    button("Add key").waitOrFail(30)
    XCTAssertFalse(app.navigationBars["Enter password"].exists)
    XCTAssertFalse(app.navigationBars["Confirm the host key"].exists)
    keepScreenshot("Asking before the new device's own key is added")
    XCTAssertEqual(try host.appKeyMarks().count, 1)
    answerDeviceKey(add: true)
    expectConnected("Away")
    let marks = try host.appKeyMarks()
    XCTAssertEqual(marks.count, 2)
    XCTAssertEqual(Set(marks).count, 2)

    // The first goes with its own line alone, and the other still signs in by itself.
    remove("First")
    eventually("The removed device's line stays, or another went", timeout: 30) {
      (try? host.appKeyMarks()) == Array(marks.suffix(1))
    }
    app.terminate()
    launch(demo: false, reset: false)
    app.tabBars.buttons["Devices"].waitOrFail(20).tap()
    if spoken("Away").contains("Not connected") { row("Away").tap() }
    app.navigationBars["Enter password"].staysAbsent(for: 5, "The password was asked for")
    expectConnected("Away")
    XCTAssertFalse(FileManager.default.fileExists(atPath: host.keyFileLock.path))
  }

  @MainActor
  func testAKeyFileLockedByAnotherChangeIsLeftAsItIsAndSaid() throws {
    let host = try AcceptanceHost.read(Self.first)
    launchWithoutKeys(on: host)
    add(host, named: "First")
    enterPassword(host.password)
    confirmHostKey(of: host)
    answerDeviceKey(add: true)
    expectConnected("First")
    app.tabBars.buttons["Devices"].tap()
    add(host, named: "Away", borrowingFrom: "First")
    button("Add key").waitOrFail(30)

    let held = host.keyFileLock.appendingPathComponent("held")
    try FileManager.default.createDirectory(at: held, withIntermediateDirectories: true)
    addTeardownBlock { try? FileManager.default.removeItem(at: host.keyFileLock) }
    answerDeviceKey(add: true)
    let alert = app.alerts["The new device’s key was not added"]
    alert.waitOrFail(40)
    keepScreenshot("The authorized keys were locked")
    for part in ["were locked for another change", "authorized_keys.octoboard-lock", "Make sure that nobody"] {
      XCTAssertTrue(
        alert.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch.exists, part)
    }
    alert.buttons["OK"].tap()
    XCTAssertEqual(try host.appKeyMarks().count, 1)
    XCTAssertTrue(FileManager.default.fileExists(atPath: held.path), "The app took away a lock that is not its own")
    expectConnected("Away")
  }

  /// The prompt clears the passphrase as it closes, and takes it out of its field while a swipe moves the sheet; the
  /// key is still decrypted with the one typed.
  @MainActor
  func testAnEncryptedPrivateKeySignsInWithItsPassphraseAlone() throws {
    let host = try AcceptanceHost.read(Self.first)
    launch(demo: false)
    add(host, named: "First", pastedKey: true)
    try enterEncryptedKey(of: host, passphrase: nil)
    expectFailure("Could not sign in")

    row("First").tap()
    try enterEncryptedKey(of: host, passphrase: host.passphrase)
    confirmHostKey(of: host)
    answerDeviceKey(add: false)
    expectConnected("First")
  }

  @MainActor
  private func enterEncryptedKey(of host: AcceptanceHost, passphrase: String?) throws {
    let prompt = app.navigationBars["Paste private key"].waitOrFail(20)
    let input = app.textViews.firstMatch.waitOrFail()
    input.tap()
    input.typeText(try String(contentsOfFile: host.encryptedKeyFile, encoding: .utf8))
    if let passphrase {
      let field = app.secureTextFields.firstMatch
      for _ in 0..<5 where !(field.exists && field.isHittable) { app.swipeUp(velocity: .slow) }
      field.tap()
      field.typeText(passphrase)
      swipeSheetAndLetGo(prompt)
      eventually("The passphrase was not kept") { (field.value as? String)?.count == passphrase.count }
    }
    prompt.buttons["Connect"].tap()
    prompt.waitGone()
  }

  // MARK: A3

  @MainActor
  func testARefusedSignInAndAChangedHostKeySayWhy() throws {
    let host = try AcceptanceHost.read(Self.first)
    launch(demo: false)
    add(host, named: "First")
    enterPassword("not-the-password")
    confirmHostKey(of: host)
    expectFailure("Could not sign in", "The server did not accept the sign-in.")

    row("First").tap()
    enterPassword(host.password)
    answerDeviceKey(add: true)
    expectConnected("First")

    // The app refuses the host from here on, so it cannot take its key back for the next test.
    addTeardownBlock { try host.dropAppKeys() }
    try AcceptanceHost.tell(Self.first, "host-key", "renew")
    let renewed = try AcceptanceHost.read(Self.first)
    XCTAssertNotEqual(renewed.hostKeyFingerprint, host.hostKeyFingerprint)
    // A retry the app makes by itself fails in the row, which opens the details.
    eventually("The row does not say why", timeout: 60) {
      self.row("First").label.contains("The host key does not match")
    }
    tap("Details")
    expectFailure(
      "The host key does not match", "Pinned: ", host.hostKeyFingerprint, renewed.hostKeyFingerprint)

    // Forgetting the device leaves its line on the host, which is told here and not over the next test.
    app.terminate()
    launch(demo: false)
    let left = app.alerts["Could not remove this app’s key from the server"].waitOrFail(30)
    left.buttons["OK"].tap()
    left.waitGone()
  }

  @MainActor
  func testNoDaemonOffersToStartOneAndAnUnreachableEndpointSaysSo() throws {
    let host = try AcceptanceHost.read(Self.first)
    // A daemon started again has its endpoint back, however far the test comes.
    addTeardownBlock {
      try AcceptanceHost.tell(Self.first, "daemon", "stop")
      try AcceptanceHost.tell(Self.first, "daemon", "start")
    }
    try AcceptanceHost.tell(Self.first, "daemon", "stop")
    launch(demo: false)
    add(host, named: "First")
    enterPassword(host.password)
    confirmHostKey(of: host)
    let offer = app.alerts["Start the daemon"]
    offer.waitOrFail(30)
    XCTAssertTrue(
      offer.staticTexts.matching(NSPredicate(format: "label CONTAINS 'No daemon is running on'")).firstMatch.exists)
    offer.buttons["Start daemon"].tap()
    answerDeviceKey(add: true)
    expectConnected("First")

    app.terminate()
    try AcceptanceHost.tell(Self.first, "endpoint", "remove")
    launch(demo: false, reset: false)
    if !app.alerts["Could not reach the daemon"].waitForExistence(timeout: 20) { row("First").tap() }
    expectFailure("Could not reach the daemon", "The server answered, but the daemon on it did not.")
  }

  @MainActor
  func testTheDesktopApplicationsDaemonSaysWhenItIsOffOrNotShared() throws {
    try AcceptanceHost.tell(Self.application, "daemon", "start")
    try AcceptanceHost.tell(Self.application, "remote-access", "off")
    let host = try AcceptanceHost.read(Self.application)
    launch(demo: false)
    add(host, named: "Desktop", octoboardd: true)
    enterPassword(host.password)
    confirmHostKey(of: host)
    expectFailure("The daemon cannot be connected to", "needs remote access turned on")

    try AcceptanceHost.tell(Self.application, "daemon", "stop")
    row("Desktop").tap()
    if app.navigationBars["Enter password"].waitForExistence(timeout: 5) { enterPassword(host.password) }
    expectFailure("The app is not running on the server", "runs only while the app does.")
  }

  // MARK: Another address

  @MainActor
  private func edit(_ change: () -> Void) {
    button(startingWith: "More actions").waitOrFail().tap()
    tap("Edit")
    editForm.waitOrFail()
    change()
  }

  @MainActor
  private var editForm: XCUIElement { app.navigationBars["Edit remote device"] }

  /// Scrolls the form up until `element`, below what it shows, can be tapped.
  @MainActor
  private func reveal(_ element: XCUIElement) -> XCUIElement {
    for _ in 0..<6 where !(element.exists && element.isHittable) { app.swipeUp(velocity: .slow) }
    return element.waitOrFail()
  }

  /// The lines of the app's keys in the first host's authorized keys.
  private func addedKeys() throws -> Int {
    let file = try folder().appendingPathComponent("home/.ssh/authorized_keys")
    return try String(contentsOf: file, encoding: .utf8).components(separatedBy: "Octoboard on ").count - 1
  }

  /// The key follows the device to another address of the same machine, is refused to another machine, and is given up
  /// only once that is confirmed.
  @MainActor
  func testAnotherAddressKeepsTheKeyAndOnlyAConfirmedChangeRemovesIt() throws {
    let (host, other) = (try AcceptanceHost.read(Self.first), try AcceptanceHost.read(Self.second))
    let old = try LoopbackAddress(leadingTo: host.sshPort)
    defer { old.close() }
    launchWithoutKeys(on: host)
    add(host, named: "First", port: old.port)
    enterPassword(host.password)
    confirmHostKey(of: host)
    answerDeviceKey(add: true)
    expectConnected("First")
    XCTAssertEqual(try addedKeys(), 1)

    // The old address answers no more: the key signs in at the new one, asking for nothing.
    old.close()
    edit {
      replaceText(in: field("Host"), with: "localhost")
      replaceText(in: field("SSH port"), with: String(host.sshPort))
      _ = reveal(text(containing: "At a new address, it is used only if"))
      tapSheetAction("Save", in: "Edit remote device")
    }
    editForm.waitGone()
    expectConnected("First")
    XCTAssertFalse(app.navigationBars["Enter password"].exists)
    XCTAssertEqual(try addedKeys(), 1)

    // Another machine is refused, and the way back needs nothing.
    edit {
      replaceText(in: field("SSH port"), with: String(other.sshPort))
      tapSheetAction("Save", in: "Edit remote device")
    }
    eventually("The row does not say why", timeout: 60) {
      self.row("First").label.contains("The host key does not match")
    }
    XCTAssertFalse(app.navigationBars["Enter password"].exists)
    edit {
      replaceText(in: field("SSH port"), with: String(host.sshPort))
      tapSheetAction("Save", in: "Edit remote device")
    }
    expectConnected("First")

    // Another account, not confirmed: the form stays, and the device as it was.
    let removal = app.alerts["Remove this app’s key?"]
    edit {
      replaceText(in: field("User"), with: "other")
      tapSheetAction("Save", in: "Edit remote device")
      removal.waitOrFail()
      XCTAssertTrue(
        removal.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", isolated("\(host.user)@localhost")))
          .firstMatch.exists, "The account the key was added for is not named")
      removal.buttons["Cancel"].tap()
      removal.waitGone()
      XCTAssertEqual(field("User").value as? String, "other")
      tapSheetAction("Cancel", in: "Edit remote device")
    }
    editForm.waitGone()
    expectConnected("First")
    text("\(host.user)@localhost").waitOrFail()

    // The pinned host key cleared: asked at once, and again on save for the key.
    let clearing = app.alerts["Clear the pinned host key?"]
    edit {
      reveal(button("Clear")).tap()
      clearing.waitOrFail().buttons["Cancel"].tap()
      clearing.waitGone()
      text(host.hostKeyFingerprint).waitOrFail()
      reveal(button("Clear")).tap()
      clearing.waitOrFail().buttons["Clear"].tap()
      text("Not pinned").waitOrFail()
      tapSheetAction("Save", in: "Edit remote device")
      removal.waitOrFail().buttons["Remove and save"].tap()
    }
    enterPassword(host.password)
    confirmHostKey(of: host)
    answerDeviceKey(add: false)
    expectConnected("First")
    eventually("The key's line stays on the host", timeout: 30) { (try? self.addedKeys()) == 0 }
  }

  // MARK: A4

  @MainActor
  private func connectToRelease(_ version: String) throws -> String {
    let variable = "OCTOBOARD_ACCEPTANCE_" + version.replacingOccurrences(of: ".", with: "_")
    let host = try AcceptanceHost.read(variable)
    launch(demo: false)
    add(host, named: "Release")
    enterPassword(host.password)
    confirmHostKey(of: host)
    return variable
  }

  @MainActor func testRefuses024() throws { try expectReleaseRefused("0.2.4", generation: 7) }
  @MainActor func testRefuses025() throws { try expectReleaseRefused("0.2.5", generation: 8) }
  @MainActor func testRefuses026() throws { try expectReleaseRefused("0.2.6", generation: 8) }
  @MainActor func testRefuses027() throws { try expectReleaseRefused("0.2.7", generation: 8) }
  @MainActor func testRefuses028() throws { try expectReleaseRefused("0.2.8", generation: 8) }
  @MainActor func testRefuses029() throws { try expectReleaseRefused("0.2.9", generation: 8) }

  @MainActor
  private func expectReleaseRefused(_ version: String, generation: Int) throws {
    let variable = try connectToRelease(version)
    let alert = app.alerts["Versions do not match"]
    alert.waitOrFail(60)
    let said = alert.staticTexts.allElementsBoundByIndex.map(\.label).joined(separator: "\n")
      .components(separatedBy: CharacterSet(charactersIn: "\u{2068}\u{2069}")).joined()
    for part in [
      "is version \(version), and this app is version ", "Protocol generation: daemon \(generation), this app 9.",
      "until the daemon is updated",
    ] {
      XCTAssertTrue(said.contains(part), "The failure does not say \(part): \(said)")
    }
    let opened = try connections(variable).opened
    alert.buttons["OK"].tap()
    alert.waitGone()
    Thread.sleep(forTimeInterval: 15)
    XCTAssertEqual(try connections(variable).opened, opened, "The app connected again by itself")
  }

  // MARK: L1

  /// What `scripts/acceptance/slow-link.mjs --prepare` leaves beside the connection file.
  private struct SlowLink: Decodable {
    let workspace: String
    let project: String
    var session: String?
  }

  /// The folder of the first host's connection file.
  private func folder() throws -> URL {
    URL(fileURLWithPath: try AcceptanceHost.file(Self.first)).deletingLastPathComponent()
  }

  private func slowLink() throws -> SlowLink {
    let prepared = try folder().appendingPathComponent("slow-link.json")
    guard FileManager.default.fileExists(atPath: prepared.path) else {
      throw XCTSkip("Run slow-link.mjs --prepare on the host first.")
    }
    return try JSONDecoder().decode(SlowLink.self, from: Data(contentsOf: prepared))
  }

  /// Signs in to the first host, adding the app's key, and launches again at `session` of the prepared workspace.
  @MainActor
  private func open(_ slow: SlowLink, session: String = "") throws {
    let host = try AcceptanceHost.read(Self.first)
    launch(demo: false)
    add(host, named: "First")
    enterPassword(host.password)
    confirmHostKey(of: host)
    answerDeviceKey(add: true)
    expectConnected("First")
    app.terminate()
    launch(
      ["-connectDevices", "YES", "-selectDevice", "First", "-selectSession", "\(slow.workspace)/\(session)"],
      demo: false,
      reset: false)
  }

  @MainActor
  func testASlowLinkCarriesTheLargestFileChangeListAndPatchWithoutDropping() throws {
    let slow = try slowLink()
    let project = try folder().appendingPathComponent("home/projects/slow-link")
    let start = { (name: String) in
      String(try String(contentsOf: project.appendingPathComponent(name), encoding: .utf8).prefix(30))
    }
    try open(slow)
    let actions = button("project-actions-\(slow.project)")
    actions.waitOrFail(40)

    addTeardownBlock { try AcceptanceHost.tell(Self.first, "throttle", "off") }
    try AcceptanceHost.tell(Self.first, "throttle", "1000", "500", "80")
    let closed = try closedConnections()
    scrollSidebar(to: actions)
    actions.tap()
    tapMenuItem("Open panel")
    tapMenuItem("Files")
    app.navigationBars["Files"].waitOrFail(30)
    button("large.txt").waitOrFail(60).tap()
    app.navigationBars["large.txt"].waitOrFail()
    text(shown: try start("large.txt")).waitOrFail(150)
    XCTAssertEqual(try closedConnections(), closed, "The connection was dropped while the file was read")
    tap("Close")
    app.navigationBars["large.txt"].waitGone()

    tap("Changes")
    let change = button(startingWith: "M, edited.txt")
    change.waitOrFail(150)
    XCTAssertEqual(try closedConnections(), closed, "The connection was dropped while the change list was read")
    change.tap()
    app.navigationBars["edited.txt"].waitOrFail()
    text(shown: try start("edited.txt")).waitOrFail(150)
    XCTAssertEqual(try closedConnections(), closed, "The connection was dropped while the patch was read")
  }

  // MARK: L2

  /// Attaches the image and the file `slow-link.mjs --prepare` made, which `scripts/acceptance/README.md` has put in the
  /// simulator's photo library and Files first, then a file whose upload the app is ended in the middle of.
  @MainActor
  func testASlowLinkCarriesTheLargestImageAndAFileAndAnAbandonedUploadLeavesNothing() throws {
    let slow = try slowLink()
    guard let session = slow.session else { throw XCTSkip("The host has no codex to open a session with.") }
    let image = try Data(contentsOf: folder().appendingPathComponent("upload.png"))
    let file = try Data(contentsOf: folder().appendingPathComponent("upload.bin"))
    let run = try folder().appendingPathComponent("home/.octoboard/run/\(session)")
    try open(slow, session: session)
    let composer = app.textViews["Message to the session"]
    let row = button(startingWith: isolated("Uploads"))
    if !composer.waitForExistence(timeout: 10) { row.waitOrFail(30).tap() }
    composer.waitOrFail(30)

    addTeardownBlock { try AcceptanceHost.tell(Self.first, "throttle", "off") }
    try AcceptanceHost.tell(Self.first, "throttle", "4000", "1600", "80")
    let closed = try closedConnections()
    attachPhoto()
    attachFile("upload")
    eventually("The image was not saved whole", timeout: 300) { self.files(below: run, holding: image).count == 1 }
    eventually("The file was not saved whole", timeout: 300) { self.files(below: run, holding: file).count == 1 }
    XCTAssertEqual(try closedConnections(), closed, "The connection was dropped while the files were uploaded")

    let before = Set(files(below: run))
    attachFile("upload")
    let spooled = { Set(self.files(below: run)).subtracting(before) }
    eventually("No upload was seen half-way", timeout: 60) {
      spooled().contains { (self.size(of: $0) ?? 0) > 1_000_000 }
    }
    XCTAssertTrue(spooled().allSatisfy { (size(of: $0) ?? 0) < file.count }, "The upload had ended already")
    app.terminate()
    eventually("The abandoned upload left \(spooled())", timeout: 30) { spooled().isEmpty }
  }

  /// Picks the newest photo of the library, the one added for the test.
  @MainActor
  private func attachPhoto() {
    tap("Attach")
    tapMenuItem("Photo library")
    let day = Date().formatted(.dateTime.month(.wide).day().locale(Locale(identifier: "en_US")))
    let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo' AND label CONTAINS %@", day))
    tapCentre(of: photo.firstMatch.waitOrFail(30))
    let done = app.navigationBars["Photos"].buttons["Done"]
    eventually("The photo was not picked") { done.isEnabled }
    tapCentre(of: done)
    photo.firstMatch.waitGone(30)
  }

  /// Picks the file whose name starts with `name` at the top of On My iPhone.
  @MainActor
  private func attachFile(_ name: String) {
    tap("Attach")
    tapMenuItem("Choose files")
    let file = app.cells.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
    if !file.waitForExistence(timeout: 15) {
      tap("Browse")
      // It opens at On My iPhone itself, or at the list of places.
      if !file.waitForExistence(timeout: 5) {
        tapCentre(
          of: app.cells.matching(NSPredicate(format: "label BEGINSWITH 'On My iPhone'")).firstMatch.waitOrFail())
      }
    }
    tapCentre(of: file.waitOrFail())
    let open = button("Open")
    if open.waitForExistence(timeout: 5) { tapCentre(of: open) }
    file.waitGone(30)
  }

  private func files(below folder: URL) -> [URL] {
    let found = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: [.isRegularFileKey])
    return (found?.allObjects as? [URL] ?? [])
      .filter { (try? $0.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true }
  }

  private func files(below folder: URL, holding content: Data) -> [URL] {
    files(below: folder).filter { size(of: $0) == content.count && (try? Data(contentsOf: $0)) == content }
  }

  private func size(of file: URL) -> Int? {
    // Read afresh: a URL keeps the values it was once asked for.
    (try? FileManager.default.attributesOfItem(atPath: file.path))?[.size] as? Int
  }

  // MARK: Reading

  /// How many connections through the host's SSH port have ended so far.
  private func closedConnections() throws -> Int { try connections(Self.first).closed }

  private struct Connections: Decodable {
    let opened: Int
    let closed: Int
  }

  private func connections(_ variable: String) throws -> Connections {
    try JSONDecoder().decode(Connections.self, from: Data(AcceptanceHost.tell(variable, "status").utf8))
  }

  /// The viewer's text that holds `line`, whichever kind of element shows it.
  @MainActor
  private func text(shown line: String) -> XCUIElement {
    app.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", line, line)).firstMatch
  }
}
