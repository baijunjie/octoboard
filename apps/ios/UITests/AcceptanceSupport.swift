import XCTest

/// What a scratch host says of itself in its connection file, which only its owner can read: a loopback SSH endpoint in
/// front of a daemon that runs under a temporary home of its own.
struct ScratchHost: Decodable {
  var name: String
  var user: String
  var password: String?
  var home: String
  var sshPort: Int
  var daemonPort: Int
  var daemonKey: String
  var hostKeyFingerprint: String
  var octoboardd: String

  /// The path of `path` in the fixtures `scripts/acceptance/fixtures.mjs` made. The simulator shares the Mac's file
  /// system, so a test reads and changes them directly.
  func fixture(_ path: String) -> String { "\(home)/projects/\(path)" }

  /// The device as its connection details carry it, which hold no secret.
  var details: String {
    var components = URLComponents()
    components.scheme = "octoboard+ssh"
    components.user = user
    components.host = "127.0.0.1"
    components.port = sshPort
    // `URLQueryItem` leaves a plus sign as it is, which a reader of the query takes for a space.
    let encoded = { (value: String) in value.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? value }
    components.percentEncodedQuery = [("name", name), ("fingerprint", hostKeyFingerprint), ("octoboardd", octoboardd)]
      .map { "\($0)=\(encoded($1))" }.joined(separator: "&")
    return components.string!
  }
}

/// The base of the acceptance tests, which drive the app against real daemons on this Mac beside a second client
/// (`DaemonPeer`). `OCTOBOARD_ACCEPTANCE_HOST` in the test runner's environment (`TEST_RUNNER_OCTOBOARD_ACCEPTANCE_HOST`
/// when running `test:ui`) is the path of the connection file of a scratch host with the fixtures of
/// `scripts/acceptance/fixtures.mjs`, and `OCTOBOARD_ACCEPTANCE_SECOND_HOST` that of another host; without them the
/// tests are skipped. Each test makes a workspace of its own and deletes it at its end. Some change the fixtures for good,
/// so a run takes a fresh host.
class AcceptanceTestCase: UITestCase {
  private(set) var host: ScratchHost!
  private(set) var peer: DaemonPeer!
  /// The test's own workspace, its name and its ID.
  private(set) var workspace = ""
  private(set) var workspaceID = ""

  static let hostVariable = "OCTOBOARD_ACCEPTANCE_HOST"
  static let secondHostVariable = "OCTOBOARD_ACCEPTANCE_SECOND_HOST"

  static func scratchHost(_ variable: String) throws -> ScratchHost {
    let file = URL(fileURLWithPath: try AcceptanceHost.file(variable))
    return try JSONDecoder().decode(ScratchHost.self, from: Data(contentsOf: file))
  }

  override func setUpWithError() throws {
    try super.setUpWithError()
    host = try Self.scratchHost(Self.hostVariable)
    peer = try DaemonPeer(port: host.daemonPort, key: host.daemonKey)
    // The fixtures' repositories change only when a test changes them.
    try peer.ask("update_settings", ["auto_pull_repositories": false])
    workspace = "Acceptance \(UUID().uuidString.prefix(8))"
    workspaceID = try makeWorkspace(workspace, on: peer)
  }

  override func tearDownWithError() throws {
    if let peer, !workspaceID.isEmpty, peer.record("workspaces", workspaceID) != nil {
      try removeWorkspace(workspaceID)
    }
    peer = nil
    try super.tearDownWithError()
  }

  // MARK: Setting up through the second client

  func makeWorkspace(_ name: String, on peer: DaemonPeer) throws -> String {
    try peer.ask("create_workspace", ["name": name, "default_agent": "codex"])
    return try id("workspaces", where: "name", is: name, on: peer)
  }

  /// Adds the fixture directory `path` as a project of the test's workspace, or of `workspace`, named `name`, and returns
  /// its ID.
  func addProject(_ path: String, name: String, in workspace: String? = nil) throws -> String {
    let workspace = workspace ?? workspaceID
    let fields = ["workspace_id": workspace, "source": "local", "path": host.fixture(path), "name": name]
    try peer.ask("add_project", fields)
    return try id("projects", where: "name", is: name, on: peer, in: workspace)
  }

  /// Opens a session of the real agent CLI in the test's workspace, or in `workspace`, at its own level or in `project`, and
  /// returns its ID. The CLI has no account, so it does nothing but show its composer.
  func openSession(_ title: String, project: String? = nil, in workspace: String? = nil) throws -> String {
    var fields: DaemonPeer.Record = ["workspace_id": workspace ?? workspaceID, "agent": "codex", "title": title]
    fields["project_id"] = project
    let session = try peer.ask("open_session", fields)["session"] as? DaemonPeer.Record
    return try XCTUnwrap(session?["id"] as? String)
  }

  /// Archives the sessions of `workspace` and deletes it, asked again while the daemon still ends the CLI of a session it
  /// reads as archived.
  func removeWorkspace(_ workspace: String) throws {
    for session in peer.all("sessions") where session["workspace_id"] as? String == workspace {
      guard let id = session["id"] as? String, session["status"] as? String != "archived" else { continue }
      try archive(id)
    }
    let deadline = Date().addingTimeInterval(20)
    while true {
      do {
        try peer.ask("delete_workspace", ["workspace": workspace])
        return
      } catch let refusal as DaemonPeer.Refusal where refusal.code == "workspace_has_running_sessions" {
        guard Date() < deadline else { throw refusal }
      }
    }
  }

  /// Archives `session` and waits until it reads as archived.
  func archive(_ session: String) throws {
    try peer.ask("archive_session", ["session": session])
    _ = try peer.first("sessions") { $0["id"] as? String == session && $0["status"] as? String == "archived" }
  }

  /// The ID of the entry of `list` whose `field` is `value`, in the test's workspace or in `workspace`, once the peer has it.
  func id(
    _ list: String, where field: String, is value: String, on peer: DaemonPeer, in workspace: String? = nil
  ) throws -> String {
    let workspace = workspace ?? workspaceID
    let matches = { (entry: DaemonPeer.Record) in
      entry[field] as? String == value && (list == "workspaces" || entry["workspace_id"] as? String == workspace)
    }
    if let id = try peer.first(list, where: matches)["id"] as? String { return id }
    throw DaemonPeer.Refusal(description: "The daemon has no \(field) \(value) in \(list)")
  }

  /// Attaches the second client to `terminal`, asking for no size.
  func attachPeer(_ terminal: String) -> TerminalPeer {
    TerminalPeer(port: host.daemonPort, key: host.daemonKey, terminal: terminal)
  }

  /// Waits until the CLI of `session` has started and awaits a message.
  @MainActor
  func waitUntilIdle(_ session: String) {
    eventually("The session's CLI did not start", timeout: 60) {
      self.peer.record("sessions", session)?["status"] as? String == "idle"
    }
  }

  // MARK: The app

  /// Launches the app with the devices of `hosts` saved and connected and the first one shown, at the test's workspace,
  /// or at `session` in it. The first launch signs in with the password and has the app add its own key, so the later
  /// launches of a test (`reset: false`) ask for nothing.
  @MainActor
  func open(_ hosts: [ScratchHost]? = nil, session: String? = nil, reset: Bool = true) throws {
    let hosts = hosts ?? [host]
    let shown =
      ["-connectDevices", "YES", "-selectDevice", hosts[0].name]
      + ["-selectSession", "\(workspaceID)/\(session ?? "")"]
    if reset {
      // A launch adds one device, so each further one takes another launch, which keeps those before it.
      for (index, host) in hosts.enumerated() {
        launch(["-addDevice", host.details] + shown, demo: false, reset: index == 0)
        try signIn(host)
      }
    } else {
      launch(shown, demo: false, reset: false)
    }
    button("Switch workspace").waitOrFail(40)
    if let session {
      // Where the list and the session share the screen's place, the app starts at the list with the session selected.
      guard !usesHomeColumns else { return }
      let title = try XCTUnwrap(peer.record("sessions", session)?["title"] as? String)
      let row = button(startingWith: isolated(title)).waitOrFail(30)
      scrollSidebar(to: row)
      row.tap()
    } else if shownWorkspace() != workspace {
      choose(workspace: workspace)
    }
  }

  /// Answers the password prompt of a device that has no key yet, and lets the app add its own. XCTest writes what is
  /// typed into the run's log, so the password is one the scratch host makes anew for each run.
  @MainActor
  private func signIn(_ host: ScratchHost) throws {
    let password = try XCTUnwrap(host.password, "\(host.name) takes no password, so no sign-in can be typed")
    app.navigationBars["Enter password"].waitOrFail(30)
    let input = app.secureTextFields.firstMatch.waitOrFail()
    input.tap()
    input.typeText(password)
    frontButton("Connect").tap()
    let offer = app.navigationBars["Turn on quick sign-in?"].waitOrFail(30)
    tapSheetAction("Add key", in: "Turn on quick sign-in?")
    offer.waitGone(30)
  }

  @MainActor
  func choose(workspace name: String) {
    tap("Switch workspace")
    selectWorkspaceMenuOption(name)
    eventually("\(name) is not the workspace shown") { self.shownWorkspace() == name }
  }

  /// Opens `panel` of the project `id` from its actions in the sidebar.
  @MainActor
  func openPanel(_ panel: String, ofProject id: String) {
    let projectRow = button("project-fold-\(id)")
    scrollSidebar(to: projectRow)
    menu(on: projectRow)
    tapMenuItem("Open panel")
    tapMenuItem(panel)
    app.navigationBars[panel].waitOrFail()
  }

  /// Saves the file `name`, which the file viewer shows, to the Simulator's Files, and closes the viewer.
  @MainActor
  func saveToFiles(_ name: String) {
    app.navigationBars[name].waitOrFail()
    tap("More")
    tap("Save to Files")
    let save = app.navigationBars["FullDocumentManagerViewControllerNavigationBar"].buttons["Save"]
    save.waitOrFail(30).tap()
    // Files keeps what an earlier run saved.
    if button("Replace").waitForExistence(timeout: 3) { tapCentre(of: button("Replace")) }
    save.waitGone(30)
    tap("Close")
    app.navigationBars[name].waitGone()
  }

  /// Attaches the file `name`, saved to the Simulator's Files, to the message.
  @MainActor
  func attachFromFiles(_ name: String) {
    tap("Attach")
    tapMenuItem("Choose files")
    let stem = URL(fileURLWithPath: name).deletingPathExtension().lastPathComponent
    let file = app.cells.matching(NSPredicate(format: "label BEGINSWITH %@ OR identifier BEGINSWITH %@", stem, stem))
    if !file.firstMatch.waitForExistence(timeout: 15) {
      // The picker opens at the recent files, or at the list of places.
      tapCentre(of: button("Browse").waitOrFail())
      if !file.firstMatch.waitForExistence(timeout: 5) {
        let place = app.cells.matching(NSPredicate(format: "label BEGINSWITH 'On My iPhone'")).firstMatch
        tapCentre(of: place.waitOrFail())
      }
    }
    tapCentre(of: file.firstMatch.waitOrFail())
    let choose = button("Open")
    if choose.waitForExistence(timeout: 5) { tapCentre(of: choose) }
    eventually("\(name) is not a chip in the field", timeout: 30) {
      (self.composer.value as? String ?? "").contains(name)
    }
  }

  /// The row for `path` in the picker of sessions and files, whose label goes on with what else the row says.
  @MainActor
  func pickerRow(_ path: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label == %@ OR label BEGINSWITH %@", path, path + ",")).firstMatch
  }

  /// The element of any kind labelled `label`: the items of the system's editing menu are not buttons on every version.
  @MainActor
  func element(_ label: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
  }

  @MainActor
  func button(containing part: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
  }

  /// The image named `name`: a raster image, or an SVG, which a web view draws.
  @MainActor
  func image(_ name: String) -> XCUIElement {
    let types = [XCUIElement.ElementType.image.rawValue, XCUIElement.ElementType.webView.rawValue]
    return app.descendants(matching: .any)
      .matching(NSPredicate(format: "label == %@ AND elementType IN %@", name, types)).firstMatch
  }

  /// Checks that a pinch on `element` changes what it draws.
  @MainActor
  func expectPinchZooms(_ element: XCUIElement) {
    let before = element.waitOrFail().screenshot().pngRepresentation
    element.pinch(withScale: 2.5, velocity: 2)
    eventually("Pinching did not zoom the image") { element.screenshot().pngRepresentation != before }
  }

  @MainActor
  var composer: XCUIElement { app.textViews["Message to the session"] }

  @MainActor
  var terminal: XCUIElement { app.otherElements["Terminal input"].firstMatch }

  /// The rows the terminal shows, a line that wrapped joined again.
  @MainActor
  var screen: String { (terminal.value as? String ?? "").replacingOccurrences(of: "\n", with: "") }

  @MainActor
  func attach(_ name: String) {
    let attachment = XCTAttachment(screenshot: app.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }
}
