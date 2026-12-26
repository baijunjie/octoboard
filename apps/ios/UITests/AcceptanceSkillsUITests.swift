import XCTest

/// The skill picker against a real daemon: the prefix that opens it for each agent, the skills it lists, the listing
/// after a reconnect, and how a message with a picked skill goes out. The skills are files each test writes into a
/// project of its own in the scratch home. No message reaches a CLI: each is queued as Manual and stays there.
///
/// Claude Code's tests need its CLI in the scratch home, where `scripts/acceptance/claude.mjs` puts it before the daemon
/// first starts, and are skipped without it.
final class AcceptanceSkillsUITests: AcceptanceTestCase {
  private struct Agent: Hashable, Sendable {
    var id: String
    var prefix: String
    /// Where its skills lie in a project.
    var folder: String

    static let claude = Agent(id: "claude", prefix: "/", folder: ".claude/skills")
    static let codex = Agent(id: "codex", prefix: "$", folder: ".codex/skills")
  }

  /// What the names of the tests' skills start with, which tells them from those of Octoboard's own library.
  private static let stem = "alpha-"

  // MARK: The prefix and the message

  @MainActor
  func testClaudesPrefixWorksAtTheStartAndALonePickIsQueuedAsACommand() throws {
    let session = try showSession(of: .claude, skills: ["first", "second"], others: [.codex: ["elsewhere"]])

    type("Say /")
    picker.staysAbsent("Claude's prefix opened the picker after other text")
    type("alpha-first")
    addToQueue()
    waitForQueue(of: session, [Queued("Say /alpha-first", command: false)])

    type("$")
    picker.staysAbsent("Codex's prefix opened the picker in a Claude Code session")
    erase(1)
    type("/")
    expectListed(["/alpha-first", "/alpha-second"], as: session)
    XCTAssertTrue(row("/alpha-first").label.contains("What first does"), "The row does not show the description")
    attach("Claude Code's skills")
    cancelPicker(leaving: "/")

    erase(1)
    type("/")
    picker.waitOrFail()
    // The system hides the picker's Cancel while the search field is active, so a row is picked from there.
    replaceText(in: app.searchFields.firstMatch, with: "SECOND")
    eventually("The search does not filter the skills: \(self.listed("/"))") { self.listed("/") == ["/alpha-second"] }
    pick("/alpha-second", leaving: "/alpha-second ")
    addToQueue()
    let queued = [Queued("Say /alpha-first", command: false), Queued("/alpha-second", command: true)]
    waitForQueue(of: session, queued)

    // With arguments it is a command all the same.
    type("/")
    pick("/alpha-first", leaving: "/alpha-first ")
    type("and more")
    addToQueue()
    waitForQueue(of: session, queued + [Queued("/alpha-first and more", command: true)])
    expectNothingSent(session)
  }

  @MainActor
  func testCodexsPrefixWorksAnywhereAndAPickIsQueuedAsText() throws {
    let session = try showSession(of: .codex, skills: ["first", "second"], others: [.claude: ["elsewhere"]])

    type("/")
    picker.staysAbsent("Claude's prefix opened the picker in a Codex session")
    erase(1)
    type("cost$")
    picker.staysAbsent("The prefix opened the picker inside a word")
    erase(5)
    type("$")
    expectListed(["$alpha-first", "$alpha-second"], as: session)
    attach("Codex's skills")
    cancelPicker(leaving: "$")

    erase(1)
    type("Use $")
    pick("$alpha-second", leaving: "Use $alpha-second ")
    type("now")
    addToQueue()
    let queued = [Queued("Use $alpha-second now", command: false)]
    waitForQueue(of: session, queued)

    type("$")
    pick("$alpha-first", leaving: "$alpha-first ")
    addToQueue()
    waitForQueue(of: session, queued + [Queued("$alpha-first", command: false)])
    expectNothingSent(session)
  }

  // MARK: A reconnect

  @MainActor
  func testAnOpenPickerListsClaudesSkillsAgainAfterAReconnect() throws {
    try expectListedAgainAfterAReconnect(.claude, command: true)
  }

  @MainActor
  func testAnOpenPickerListsCodexsSkillsAgainAfterAReconnect() throws {
    try expectListedAgainAfterAReconnect(.codex, command: false)
  }

  /// Changes the skills behind the open picker, which asks for them once as it opens, so the change can only show
  /// through the listing asked for after the reconnect. One picked from that listing then goes out as any other.
  @MainActor
  private func expectListedAgainAfterAReconnect(_ agent: Agent, command: Bool) throws {
    let session = try showSession(of: agent, skills: ["first", "second"])
    let before = ["first", "second"].map { "\(agent.prefix)\(Self.stem)\($0)" }
    let after = ["first", "third"].map { "\(agent.prefix)\(Self.stem)\($0)" }
    type(agent.prefix)
    expectListed(before, as: session)

    let project = try XCTUnwrap(peer.record("sessions", session)?["project_id"] as? String)
    let path = try XCTUnwrap(peer.record("projects", project)?["path"] as? String)
    try write(skill: "third", of: agent, in: path)
    try FileManager.default.removeItem(atPath: "\(path)/\(agent.folder)/\(Self.stem)second")
    XCTAssertEqual(try daemonsList(session, prefix: agent.prefix), after)
    holds("The open picker asked again without a reconnect") { self.listed(agent.prefix) == before }

    try AcceptanceHost.tell(Self.hostVariable, "ssh", "down")
    addTeardownBlock { try AcceptanceHost.tell(Self.hostVariable, "ssh", "up") }
    holds("The list did not stay while the connection was down") { self.listed(agent.prefix) == before }
    try AcceptanceHost.tell(Self.hostVariable, "ssh", "up")
    expectListed(after, as: session, timeout: 90)
    attach("Listed again")

    pick(after[1], leaving: "\(after[1]) ")
    addToQueue()
    waitForQueue(of: session, [Queued(after[1], command: command)])
    expectNothingSent(session)
  }

  // MARK: Setting up

  /// Shows a new session of `agent` in the app, its messages set to wait as Manual and the caret in its empty composer.
  /// Its project holds `skills` for the agent, and `others` where other agents look for theirs.
  @MainActor
  private func showSession(of agent: Agent, skills: [String], others: [Agent: [String]] = [:]) throws -> String {
    let executable = "\(host.home)/bin/\(agent.id)"
    try XCTSkipUnless(FileManager.default.fileExists(atPath: executable), "The scratch home has no \(agent.id) CLI")
    // Not a git repository, in which Codex would ask whether to trust it.
    let name = "skills-\(UUID().uuidString.prefix(8).lowercased())"
    for (owner, names) in others.merging([agent: skills], uniquingKeysWith: { $1 }) {
      for skill in names { try write(skill: skill, of: owner, in: host.fixture(name)) }
    }
    let project = try addProject(name, name: name)
    let fields = ["workspace_id": workspaceID, "project_id": project, "agent": agent.id, "title": "Picking skills"]
    let opened = try peer.ask("open_session", fields)["session"] as? DaemonPeer.Record
    let session = try XCTUnwrap(opened?["id"] as? String)
    let status = { self.peer.record("sessions", session)?["status"] as? String ?? "" }
    eventually("The CLI did not start: \(status())", timeout: 60) { ["idle", "waiting_user"].contains(status()) }
    if status() == "waiting_user" {
      // Claude Code asks about any folder new to it.
      try peer.ask("confirm_trust", ["session": session, "remember": false], timeout: 60)
      waitUntilIdle(session)
    }

    try open(session: session)
    composer.waitOrFail(30)
    tap("When to send", timeout: 30)
    tapMenuItem("Manual")
    eventually("The daemon was not told the send mode") {
      self.peer.record("sessions", session)?["send_mode"] as? String == "manual"
    }
    composer.tap()
    return session
  }

  private func write(skill name: String, of agent: Agent, in project: String) throws {
    let directory = URL(fileURLWithPath: "\(project)/\(agent.folder)/\(Self.stem)\(name)")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let text = "---\nname: \(Self.stem)\(name)\ndescription: What \(name) does\n---\nReply OK.\n"
    try Data(text.utf8).write(to: directory.appendingPathComponent("SKILL.md"))
  }

  // MARK: The composer

  /// Types where the caret is, once the composer has the keyboard, which it gets back as the picker closes.
  @MainActor
  private func type(_ text: String) {
    eventually("The composer does not have the keyboard") { self.composer.hasKeyboardFocus }
    composer.typeText(text)
  }

  @MainActor
  private func erase(_ count: Int) { type(String(repeating: XCUIKeyboardKey.delete.rawValue, count: count)) }

  @MainActor
  private func addToQueue() {
    eventually("The message cannot be queued", timeout: 30) { self.button("Add to queue").isEnabled }
    let sent = composer.value as? String
    tap("Add to queue")
    eventually("The message stayed in the composer") { self.composer.value as? String != sent }
    composer.tap()
  }

  // MARK: The picker

  @MainActor
  private var picker: XCUIElement { app.navigationBars["Skills"] }

  /// The row of the skill `name`, whose label goes on with its description.
  @MainActor
  private func row(_ name: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label == %@ OR label BEGINSWITH %@", name, name + ",")).firstMatch
  }

  /// The tests' skills the picker lists, in its order, each with `prefix` as the row shows it.
  @MainActor
  private func listed(_ prefix: String) -> [String] {
    let rows = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", prefix + Self.stem))
    return rows.allElementsBoundByIndex.map { String($0.label.prefix { $0 != "," }) }
  }

  /// The tests' skills the daemon lists for `session` to the second client, each with `prefix`.
  private func daemonsList(_ session: String, prefix: String) throws -> [String] {
    let reply = try peer.ask("list_session_skills", ["session": session])
    let names = (reply["skills"] as? [DaemonPeer.Record] ?? []).compactMap { $0["name"] as? String }
    return names.filter { $0.hasPrefix(Self.stem) }.map { prefix + $0 }
  }

  /// Checks that the picker is open and lists `skills`, and that the daemon gives the second client the same.
  @MainActor
  private func expectListed(
    _ skills: [String], as session: String, timeout: TimeInterval = 15, file: StaticString = #filePath,
    line: UInt = #line
  ) {
    picker.waitOrFail(file: file, line: line)
    let prefix = String(skills[0].prefix(1))
    eventually("The picker lists \(self.listed(prefix)), not \(skills)", timeout: timeout, file: file, line: line) {
      self.listed(prefix) == skills
    }
    XCTAssertEqual(try daemonsList(session, prefix: prefix), skills, file: file, line: line)
  }

  @MainActor
  private func pick(_ skill: String, leaving text: String, file: StaticString = #filePath, line: UInt = #line) {
    picker.waitOrFail(file: file, line: line)
    row(skill).waitOrFail(15, file: file, line: line).tap()
    picker.waitGone(file: file, line: line)
    expectComposer(text, file: file, line: line)
  }

  @MainActor
  private func cancelPicker(leaving text: String, file: StaticString = #filePath, line: UInt = #line) {
    picker.buttons["Cancel"].waitOrFail(file: file, line: line).tap()
    picker.waitGone(file: file, line: line)
    expectComposer(text, file: file, line: line)
    picker.staysAbsent("The picker came back for the word it was cancelled on", file: file, line: line)
  }

  @MainActor
  private func expectComposer(_ text: String, file: StaticString, line: UInt) {
    eventually("The composer holds \(self.composer.value ?? "nothing"), not \(text)", file: file, line: line) {
      self.composer.value as? String == text
    }
  }

  // MARK: The queue as the second client reads it

  private struct Queued: Equatable {
    var text: String
    var command: Bool
    var mode = "manual"

    init(_ text: String, command: Bool) {
      self.text = text
      self.command = command
    }

    init(_ message: DaemonPeer.Record) {
      let segments = message["segments"] as? [DaemonPeer.Record] ?? []
      text = segments.map { $0["text"] as? String ?? "<\($0["kind"] ?? "?")>" }.joined()
      command = message["command"] as? Bool ?? false
      mode = message["mode"] as? String ?? ""
    }
  }

  private func queue(of session: String) -> [Queued] {
    let messages = peer.record("message_queues", session)?["messages"] as? [DaemonPeer.Record] ?? []
    return messages.map { Queued($0) }
  }

  @MainActor
  private func waitForQueue(
    of session: String, _ expected: [Queued], file: StaticString = #filePath, line: UInt = #line
  ) {
    eventually("The daemon's queue is \(self.queue(of: session)), not \(expected)", file: file, line: line) {
      self.queue(of: session) == expected
    }
  }

  /// Checks that what was queued stays queued and starts no turn.
  @MainActor
  private func expectNothingSent(_ session: String) {
    let queued = queue(of: session)
    holds("A Manual message was sent") {
      self.queue(of: session) == queued && self.peer.record("sessions", session)?["status"] as? String == "idle"
    }
  }
}
