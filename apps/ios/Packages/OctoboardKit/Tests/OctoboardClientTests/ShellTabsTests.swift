import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private func terminal(
  _ id: String, createdAt: Int, busy: Bool = false, state: ControlOutput.ShellTerminalState = .running
)
  -> ControlOutput.ShellTerminal
{
  ControlOutput.ShellTerminal(
    id: id, projectId: "p", cwd: "/p", title: "zsh", renamed: false, state: state, busy: busy, createdAt: createdAt)
}

@Suite struct ShellTabsTests {
  @Test(arguments: [
    ("junjiedeMac-mini:/Volumes/Code/.worktrees/viewer-code-font", "viewer-code-font"),
    ("user@host:~/projects/octoboard", "octoboard"),
    ("host: /Volumes/My Projects/日本語/", "日本語"),
    ("/Volumes/Code/octoboard", "octoboard"),
    ("~/projects/octoboard/", "octoboard"),
    ("host:/", "/"),
    ("host:~/", "~"),
    ("zsh", "zsh"),
    ("npm run dev", "npm run dev"),
    ("vim /tmp/file", "vim /tmp/file"),
    ("/usr/bin/git -C /tmp/project status", "/usr/bin/git -C /tmp/project status"),
    ("~/bin/dev /tmp/project", "~/bin/dev /tmp/project"),
    ("/Volumes/My Projects/website", "/Volumes/My Projects/website"),
    ("Release: check /tmp/file", "Release: check /tmp/file"),
  ])
  func aDirectoryTitleShowsItsLastFolder(title: String, expected: String) {
    #expect(ShellTabs.title(title, renamed: false, windows: false) == expected)
  }

  @Test(arguments: [
    ("C:\\Users\\dev\\octoboard", "octoboard"),
    ("C:/Users/dev/octoboard/", "octoboard"),
    ("user@host: C:\\Users\\dev\\octoboard", "octoboard"),
    ("host:~\\projects\\octoboard", "octoboard"),
    ("C:\\", "C:\\"),
    ("\\\\server\\share\\dir", "dir"),
    ("pwsh", "pwsh"),
    ("vim C:\\tmp\\file", "vim C:\\tmp\\file"),
  ])
  func onAWindowsHostToo(title: String, expected: String) {
    #expect(ShellTabs.title(title, renamed: false, windows: true) == expected)
  }

  @Test func aRenamedTerminalKeepsItsName() {
    #expect(ShellTabs.title("host:/projects/octoboard", renamed: true, windows: false) == "host:/projects/octoboard")
  }

  @Test func theRememberedTabWhileItIsThereElseTheNewest() {
    let tabs = [terminal("a", createdAt: 1), terminal("b", createdAt: 2)]
    #expect(ShellTabs.shown(tabs, remembered: "a") == "a")
    #expect(ShellTabs.shown(tabs, remembered: "gone") == "b")
    #expect(ShellTabs.shown([], remembered: nil) == nil)
  }

  @Test func closingShowsTheNextTabOrThePreviousForTheLast() {
    let tabs = [terminal("a", createdAt: 1), terminal("b", createdAt: 2), terminal("c", createdAt: 3)]
    #expect(ShellTabs.next(afterClosing: "a", in: tabs) == "b")
    #expect(ShellTabs.next(afterClosing: "c", in: tabs) == "b")
    #expect(ShellTabs.next(afterClosing: "a", in: [tabs[0]]) == nil)
  }

  @Test func onlyABusyRunningShellAsksBeforeClosing() {
    #expect(ShellTabs.closeAsks(terminal("a", createdAt: 1, busy: true)))
    #expect(!ShellTabs.closeAsks(terminal("a", createdAt: 1)))
    #expect(!ShellTabs.closeAsks(terminal("a", createdAt: 1, busy: true, state: .exited)))
  }

  @MainActor @Test(arguments: [true, false])
  func closingThePanelAsksTheDaemonToCloseEachOfTheProjectsTerminalsIfIdle(enabled: Bool) throws {
    var busy = ProtocolFixtures.shellTerminal(id: "busy", project: "p")
    busy["busy"] = true
    busy["created_at"] = 2
    var exited = ProtocolFixtures.shellTerminal(id: "exited", project: "p")
    exited["state"] = "exited"
    exited["created_at"] = 1
    let snapshot = ProtocolFixtures.snapshot(
      shellTerminals: [
        busy, exited, ProtocolFixtures.shellTerminal(id: "idle", project: "p"),
        ProtocolFixtures.shellTerminal(id: "other", project: "q"),
      ],
      settings: ["auto_close_idle_shell_terminals": enabled])
    let store = DeviceStore()
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    let closes = ShellTabs.closesWithPanel("p", in: store)
    // The busy one too: the store's `busy` may be stale, so the daemon decides.
    #expect(closes.map(\.shellTerminal) == (enabled ? ["idle", "exited", "busy"] : []))
    #expect(closes.allSatisfy { $0.onlyIfIdle == true })
  }

  @Test func aBlankNameIsRefusedAndANameSavedTrimmed() {
    #expect(ShellTabs.renamed("  ") == nil)
    #expect(ShellTabs.renamed(" dev server ") == "dev server")
  }
}

/// The Terminal panel's starts and closes against a scripted daemon.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct TerminalPanelModelTests {
  /// A client whose daemon answers a create with `created`'s record, or refuses it, and never broadcasts it.
  private func client(refusing: Bool = false) async -> DeviceClient {
    let link = ScriptedLink(deviceID: "d") { connection in
      connection.deliver(ProtocolFixtures.snapshot())
      connection.setOnSend { request, connection in
        guard let id = request.id, case .createShellTerminal = request.body else { return }
        if refusing {
          connection.deliver(ProtocolFixtures.error(id: id, code: "unknown_project", message: "No."))
        } else {
          connection.deliver(.shellTerminalCreated(.init(id: id, shellTerminal: terminal("new", createdAt: 9))))
        }
      }
    }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter())
    client.start()
    await eventually { client.state == .connected }
    return client
  }

  @Test func aStartedShellIsShownAtOnceFromTheReply() async {
    let client = await client()
    let model = TerminalPanelModel()
    let refusal = await model.start(project: "p", worktree: nil, client: client)
    #expect(refusal == nil)
    #expect(model.shown == "new")
    // Shown before the daemon's broadcast: the tab is there, not the newest one standing in for it.
    #expect(ShellTabs.shown(ShellTabs.terminals(of: "p", in: client.store), remembered: model.shown) == "new")
    #expect(!model.starting)
  }

  @Test func aRefusedStartIsHandedBack() async {
    let model = TerminalPanelModel()
    let refusal = await model.start(project: "p", worktree: nil, client: await client(refusing: true))
    #expect(refusal?.code == "unknown_project")
    #expect(model.shown == nil)
  }

  @Test func theBroadcastRecordStandsOverTheReplys() throws {
    let store = DeviceStore()
    var renamed = terminal("t", createdAt: 1)
    renamed.title = "server"
    store.apply(.shellTerminalUpserted(.init(shellTerminal: renamed)))
    store.apply(.shellTerminalCreated(.init(id: "r1", shellTerminal: terminal("t", createdAt: 1))))
    #expect(store.shellTerminals["t"]?.title == "server")
  }

  @Test(arguments: [true, false])
  func closingTheShownTabShowsTheNextOnceClosed(closed: Bool) async {
    let tabs = [terminal("a", createdAt: 1), terminal("b", createdAt: 2)]
    let model = TerminalPanelModel()
    model.shown = "a"
    await model.close("a", among: tabs) {
      // A second close of the same terminal while it closes is ignored.
      var again = false
      await model.close("a", among: tabs) {
        again = true; return true
      }
      #expect(!again)
      return closed
    }
    #expect(model.shown == (closed ? "b" : "a"))
    #expect(model.closing.isEmpty)
  }
}
