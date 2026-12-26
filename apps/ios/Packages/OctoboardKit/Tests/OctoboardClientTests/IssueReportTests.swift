import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// The desktop's issue report cases (`packages/ui/src/errors/issueReport.test.ts`), for the app's port.
@Suite struct IssueReportTests {
  private let context = IssueReport.Context(
    names: ["Secret Project", "Q", "zz", "my-branch", "Q7", "dev"], homeDir: "/Users/alice")

  private func sanitize(_ text: String) -> String { IssueReport.sanitize(text, context: context) }

  @Test(arguments: [
    ("opened Secret Project on zz and Q", "opened <name> on <name> and Q"),
    ("ENOENT /Users/alice/code/app.ts", "ENOENT <path>"),
    (#"at /home/bob and C:\Users\Bob\x\y.txt"#, "at ~ and <path>"),
    ("failed to read /var/data/db.sqlite: denied", "failed to read <path>: denied"),
    (#"failed to read D:\work\db.sqlite now"#, "failed to read <path> now"),
    ("from file:///opt/app/main.js", "from <path>"),
    ("GET https://github.com/acme/private-repo?token=1#top failed", "GET <url> failed"),
    ("https://alice:hunter2@intranet/x", "<url>"),
    ("clone git@github.com:acme/private-repo.git failed", "clone <url> failed"),
    ("at http://127.0.0.1:5173/src/a.tsx?t=1#x:3:4", "at http://127.0.0.1:5173/src/a.tsx:3:4"),
    ("mail alice@acme-corp.com", "mail <email>"),
    ("Bearer xK9mQ7pLdevR2tY8wZ3nB6vC1 and 9f8e7d6c5b4a3b2c1d0e9f8a7b6dq7", "<redacted> and <redacted>"),
    (
      "DB_PASSWORD=hunter2 GITHUB_TOKEN=abc AWS_SECRET_ACCESS_KEY=xyz client_secret: s3 OPENAI_API_KEY=sk-proj-abc",
      "DB_PASSWORD=<redacted> GITHUB_TOKEN=<redacted> AWS_SECRET_ACCESS_KEY=<redacted> client_secret: <redacted> "
        + "OPENAI_API_KEY=<redacted>"
    ),
    ("Cookie: sid=abc; theme=dark", "Cookie: <redacted>"),
    ("C:/Users/Bob/x", "<path>"),
    ("Qx devil dev", "Qx devil <name>"),
    ("sent to jane.doe+x@example.co.uk", "sent to <email>"),
    (
      "connect 192.168.1.20 then 127.0.0.1 and fe80::1ff:fe23:4567:890a vs ::1",
      "connect <ip> then 127.0.0.1 and <ip> vs ::1"
    ),
    ("session 123e4567-e89b-12d3-a456-426614174000 gone", "session <id> gone"),
    (
      "key sk-abcdefghijklmnop1234 and ghp_abcdefghijklmnopqrstuv and Bearer abc.def-123456 and a1b2c3d4e5f6a7b8c9d0e1",
      "key <redacted> and <redacted> and <redacted> and <redacted>"
    ),
    (#"password: "hunter2" api_key=abc"#, "password: <redacted> api_key=<redacted>"),
    ("\u{2068}name\u{2069} \u{2066}x\u{2067}", "name x"),
  ])
  func cleansWhatCouldIdentifyTheUser(input: String, expected: String) {
    #expect(sanitize(input) == expected)
  }

  @Test(arguments: ["/Users/alice", nil] as [String?])
  func takesTheWholePathOfAProjectWhoseDirectoryHasSpaces(homeDir: String?) {
    let withPaths = IssueReport.Context(
      names: ["/Users/alice/My Clients/Acme Corp", "/Volumes/Work Disk/Acme Corp"], homeDir: homeDir)
    #expect(
      IssueReport.sanitize("open /Users/alice/My Clients/Acme Corp/notes.md failed", context: withPaths)
        == "open <path> failed")
    // Its `~` form only where the home directory is known to expand it.
    if homeDir != nil {
      #expect(
        IssueReport.sanitize("open ~/My Clients/Acme Corp/notes.md failed", context: withPaths) == "open <path> failed")
    }
    #expect(
      IssueReport.sanitize("open /Volumes/Work Disk/Acme Corp/notes.md failed", context: withPaths)
        == "open <path> failed")
  }

  @Test func doesNotTakeASiblingDirectoryThatStartsLikeAProjectsForTheProject() {
    let project = IssueReport.Context(names: ["/work/proj"])
    #expect(
      IssueReport.sanitize(
        "/Users/alice/proj-old/secret-plan.md and /Users/alice/proj.bak/x and /Users/alice/proj/y",
        context: .init(names: ["/Users/alice/proj"], homeDir: "/Users/alice")) == "<path> and <path> and <path>")
    #expect(
      IssueReport.sanitize("in /Users/alice/proj-old", context: .init(names: ["/Users/alice/proj"])) == "in <path>")
    #expect(IssueReport.sanitize("in /Users/alice/proj-old", context: project) == "in <path>")
    #expect(IssueReport.sanitize("/work/proj-old/x", context: project) == "<path>")
    #expect(IssueReport.sanitize("/work/proj.", context: project) == "<path>.")
    for sibling in ["proj+old", "proj~1", "proj@2", "proj(1)", "proj_x"] {
      // Redacted as a path of its own, not as the project's with the rest of the sibling's name left on it.
      #expect(!IssueReport.sanitize("/work/\(sibling)/x", context: project).contains(sibling.dropFirst(4)))
    }
    #expect(
      IssueReport.sanitize("open '/work/proj'; /work/proj, /work/proj)", context: project)
        == "open '<path>'; <path>, <path>)")
  }

  @Test func replacesAURLThatHoldsAProjectPathWhole() {
    #expect(
      IssueReport.sanitize(
        "https://evil.com/cb?dir=/Users/alice/proj&code=OAUTH123&state=xyz",
        context: .init(names: ["/Users/alice/proj"], homeDir: "/Users/alice")) == "<url>")
  }

  @Test func leavesTheHomeDirectoryOutOfAnApplicationURLsPathAndKeepsTheRestOfItsFrames() {
    let stack = [
      "at http://localhost:5173/@fs/Users/bob/octo/src/a.tsx:1:2",
      "at http://localhost:5173/@fs/C:/Users/bob/octo/b.ts?t=1:3:4", "at tauri://localhost/assets/index-ab12.js:5:6",
      "at http://localhost:5173/src/c.tsx:7:8",
    ].joined(separator: "\n")
    #expect(
      IssueReport.sanitize(stack, context: .init())
        == [
          "at http://localhost:5173/@fs/~/octo/src/a.tsx:1:2", "at http://localhost:5173/@fs/~/octo/b.ts:3:4",
          "at tauri://localhost/assets/index-ab12.js:5:6", "at http://localhost:5173/src/c.tsx:7:8",
        ].joined(separator: "\n"))
    #expect(
      IssueReport.sanitize("http://localhost:5173/@fs/data/carol/x.ts:1:1", context: .init(homeDir: "/data/carol"))
        == "http://localhost:5173/@fs/~/x.ts:1:1")
  }

  @Test func cutsLargeAdversarialInputsBeforeCleaningThem() {
    for input in [
      String(repeating: "a", count: 100_000), String(repeating: "a@", count: 50_000),
      String(repeating: "password", count: 12_500), String(repeating: "1", count: 100_000),
      String(repeating: "/a", count: 50_000),
    ] {
      let cleaned = sanitize(input)
      #expect(cleaned.utf16.count < 20_000)
      #expect(cleaned.hasSuffix("… (truncated)"))
    }
  }

  @Test func replacesAHomeDirectoryOnlyUpToASegmentBoundary() {
    let home = IssueReport.Context(homeDir: "/data/alice")
    #expect(IssueReport.sanitize("/data/alicex/foo vs /data/alice", context: home) == "<path> vs ~")
    #expect(IssueReport.sanitize("in /data/alice: failed", context: home) == "in ~: failed")
  }

  @Test func keepsTheAddressesOfTheApplicationsOwnScriptsInAStackWithTheirPositions() {
    let stack = [
      "Error: boom", "    at render (tauri://localhost/assets/index-Ab12Cd34.js:1:2345)",
      "    at http://localhost:5173/src/App.tsx?t=17:10:2", "    at /Users/alice/code/octoboard/src/App.tsx:10:2",
    ].joined(separator: "\n")
    #expect(
      sanitize(stack)
        == [
          "Error: boom", "    at render (tauri://localhost/assets/index-Ab12Cd34.js:1:2345)",
          "    at http://localhost:5173/src/App.tsx:10:2", "    at <path>:10:2",
        ].joined(separator: "\n"))
  }

  @Test func leavesIdentifiersAndPlainWordsOfTheCodeAlone() {
    let text =
      "TypeError: renderWithHooksAndSomethingVeryLong is not a function (std::fmt::Error, and/or 12:30:45)"
    #expect(sanitize(text) == text)
  }

  // MARK: The report

  private let base = "https://github.com/owner/repo/issues/new"
  private let environment = IssueReport.Environment(
    version: "1.2.3", daemonVersion: "1.2.4", platform: "iOS app", os: "iOS 18.2", language: "en")

  private func report(
    _ failures: [IssueReport.Failure], environment: IssueReport.Environment? = nil
  ) -> (url: String, title: String, body: String) {
    let url = IssueReport.url(
      base, failures: failures, environment: environment ?? self.environment, context: context, appName: "Octoboard")
    #expect(url.hasPrefix("\(base)?"))
    let items = URLComponents(string: url.replacingOccurrences(of: "+", with: "%20"))?.queryItems ?? []
    return (
      url, items.first { $0.name == "title" }?.value ?? "", items.first { $0.name == "body" }?.value ?? ""
    )
  }

  private func failure(
    _ code: String, _ classification: ErrorClassification = .unexpected, params: [String] = [], raw: String? = nil
  ) -> IssueReport.Failure {
    IssueReport.Failure(classification: classification, code: code, paramKeys: params, rawText: raw)
  }

  @Test func describesAnUnexpectedFailureByItsCleanedRawTextAndTheEnvironment() {
    let detail = "Unexpected state in /Users/alice/Secret Project"
    let (_, title, body) = report([failure("internal_error", params: ["detail"], raw: detail)])
    #expect(title == "Unexpected error: Unexpected state in <path>")
    #expect(body.hasPrefix("### What happened\n\n<!-- Describe what you were doing"))
    #expect(
      body.contains(
        "### Environment\n\n- Octoboard: 1.2.3\n- Daemon: 1.2.4\n- Platform: iOS app\n- OS: iOS 18.2\n- Language: en"))
    #expect(body.contains("- Kind: unexpected\n- Code: `internal_error`\n- Parameters: `detail`"))
    #expect(body.contains("```\nUnexpected state in <path>\n```"))
    #expect(!body.contains("alice"))
    #expect(!body.contains("Secret"))
    // The application's logs are on the daemon's machine, which the app does not point to.
    #expect(!body.contains("keeps its logs"))
    #expect(report([failure("internal_error")]).title == "Unexpected error: internal_error")
  }

  @Test func titlesACodedFailureByItsCode() {
    #expect(report([failure("a_future_code", raw: "text")]).title == "Unexpected error: a_future_code")
  }

  @Test func givesAnActionableFailureOnlyItsKindCodeAndParameterNames() {
    let (_, title, body) = report([
      failure("session_locked", .actionable("unlock"), params: ["path", "name"], raw: "/Users/alice/p")
    ])
    #expect(title == "Unexpected error")
    #expect(body.contains("- Kind: actionable (unlock)\n- Code: `session_locked`\n- Parameters: `name`, `path`"))
    for leaked in ["alice", "```"] { #expect(!body.contains(leaked)) }
  }

  @Test func deduplicatesFailuresAndSaysWhenThereIsNothingToSay() {
    let same = failure("internal_error", raw: "same")
    #expect(report([same, same]).body.components(separatedBy: "- Kind:").count == 2)
    let empty = report([])
    #expect(empty.title == "Unexpected error")
    #expect(empty.body.contains("No error details were captured."))
  }

  @Test func keepsTheAddressWithinTheCapByCuttingEachDiagnosticFromItsTailTheTitleWhole() {
    let frames = (0..<400).map { "    at frame\($0) (app.js:\($0):99)" }.joined(separator: "\n")
    let (url, title, body) = report([failure("internal_error", raw: "deep\n\(frames)")])
    #expect(url.utf16.count <= 7000)
    #expect(title == "Unexpected error: deep")
    #expect(body.contains("deep\n    at frame0 "))
    #expect(body.contains("\n… (truncated)\n```"))
    #expect(!body.contains("frame399"))
  }

  @Test func fencesADiagnosticThatHoldsACodeFenceWithALongerOne() {
    #expect(
      report([failure("internal_error", raw: "x\n```js\nboom\n```")]).body.contains("````\nx\n```js\nboom\n```\n````"))
  }

  @Test func namesTheDaemonHostsOperatingSystemOnALineOfItsOwn() {
    func body(_ host: String?) -> String {
      var environment = environment
      environment.daemonHost = host
      return report([failure("internal_error")], environment: environment).body
    }
    #expect(body("windows").contains("- OS: iOS 18.2\n- Daemon host: Windows\n- Language: en"))
    #expect(body("linux").contains("- Daemon host: Linux"))
    #expect(body("plan9").contains("- Daemon host: plan9"))
    #expect(!body(nil).contains("Daemon host"))
  }

  @Test func encodesTheQueryAsAFormIs() {
    #expect(IssueReport.formEncoded("a b*-._~/é") == "a+b*-._%7E%2F%C3%A9")
    #expect(IssueReport.urlWith("https://x/new?labels=bug", "t", "b") == "https://x/new?labels=bug&title=t&body=b")
  }

  @MainActor @Test func collectsTheNamesOfTheUsersRecordsLeavingOutThoseTooShort() throws {
    let store = DeviceStore()
    let account: F.Fields = [
      "id": "w", "agent": "claude", "name": "Work", "config_dir": "/cfg/work", "share_default_config": false,
      "share_default_config_incomplete": false, "disabled": false, "versions": F.Fields(),
    ]
    let snapshot = F.snapshot(
      workspaces: [F.workspace(id: "c", name: "Main workspace")],
      projects: [
        F.project(id: "p", workspace: "c", name: "Octo", ["path": "/work/octo", "remote_url": "git@host:me/octo.git"])
      ],
      sessions: [F.session(id: "s", workspace: "c", title: "Fix login", ["terminal_title": "zsh - fix"])],
      shellTerminals: [F.merged(F.shellTerminal(id: "t", project: "p"), ["title": "x"])],
      settings: ["accounts": [account]])
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    #expect(
      IssueReport.recordNames(store).sorted()
        == [
          "/cfg/work", "/work/octo", "Fix login", "Main workspace", "Octo", "Work", "git@host:me/octo.git", "zsh - fix",
        ])
  }
}
