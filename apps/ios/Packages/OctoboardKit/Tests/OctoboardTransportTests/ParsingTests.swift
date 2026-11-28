import Foundation
import Testing

@testable import OctoboardTransport

@Suite struct ConnectionDetailsTests {
  @Test func everyFieldIsReadAndPercentDecoded() throws {
    let details = try #require(
      ConnectionDetails(
        "  octoboard+ssh://bai%2Ej@studio.local:2222?fingerprint=SHA256:abc%2Bdef&octoboardd=%2Fopt%2Fo%20b%2Foctoboardd&name=Studio%20Mac  "
      ))
    #expect(details.user == "bai.j")
    #expect(details.host == "studio.local")
    #expect(details.port == 2222)
    #expect(details.fingerprint == "SHA256:abc+def")
    #expect(details.octoboarddPath == "/opt/o b/octoboardd")
    #expect(details.name == "Studio Mac")
  }

  @Test func anIPv6HostIsBracketedAndThePortDefaultsTo22() throws {
    let details = try #require(ConnectionDetails("octoboard+ssh://me@[fe80::1%25en0]"))
    #expect(details.host == "fe80::1%en0")
    #expect(details.port == 22)
    let withPort = try #require(ConnectionDetails("OCTOBOARD+SSH://me@[::1]:22/"))
    #expect(withPort.host == "::1")
  }

  @Test func absentAndUnknownQueryFieldsAreSkipped() throws {
    let details = try #require(ConnectionDetails("octoboard+ssh://me@host?future=1&name=&fingerprint="))
    #expect(details.fingerprint == nil)
    #expect(details.octoboarddPath == nil)
    #expect(details.name == nil)
  }

  @Test(arguments: [
    "ssh://me@host", "octoboard+ssh://host", "octoboard+ssh://me@", "octoboard+ssh://me@host:0",
    "octoboard+ssh://me@host:70000", "octoboard+ssh://me@host:22x", "octoboard+ssh://me@[::1",
    "octoboard+ssh://me@[::1]x", "octoboard+ssh://m e@host", "octoboard+ssh://me@host?name=%E0%A4",
  ])
  func otherTextIsNotConnectionDetails(text: String) {
    #expect(ConnectionDetails(text) == nil)
  }

  @Test func detailsMakeADeviceWithTheMachinesName() throws {
    let device = try #require(ConnectionDetails("octoboard+ssh://me@host:23?name=Box&fingerprint=SHA256:x")).device()
    #expect(device.displayName == "Box")
    #expect(device.port == 23)
    #expect(device.fingerprint == "SHA256:x")
    #expect(device.authentication == .password)
  }
}

@Suite struct AddressOutcomeTests {
  private func read(_ status: Int?, stdout: String = "", stderr: String = "", shell: RemoteShell = .posix)
    -> AddressOutcome
  {
    AddressOutcome.read(CommandResult(status: status, stdout: stdout, stderr: stderr), shell: shell)
  }

  @Test func theAnswerIsReadIgnoringFieldsItDoesNotKnow() {
    let key = String(repeating: "ab", count: 32)
    #expect(
      read(0, stdout: #"{"owner_key":"\#(key)","generation":5,"daemon_version":"0.1.0","later":true}"# + "\n")
        == .answer(AddressAnswer(ownerKey: key, generation: 5, daemonVersion: "0.1.0")))
  }

  @Test func eachExitStatusHasItsOutcome() {
    #expect(read(127) == .notFound)
    #expect(read(3) == .failure(.noDaemon))
    #expect(read(3, stderr: "x", shell: .powerShell) == .failure(.applicationNotRunning(detail: "x")))
    #expect(read(4, stderr: " remote access is off \n") == .failure(.noOwnerEndpoint(detail: "remote access is off")))
    #expect(read(5, stderr: "refused") == .failure(.endpointUnreachable(detail: "refused")))
    #expect(read(6, stderr: "not running") == .failure(.applicationNotRunning(detail: "not running")))
    #expect(read(1, stderr: "bad") == .failure(.failed(detail: "bad")))
    #expect(read(9) == .failure(.failed(detail: "exited with status 9")))
    #expect(read(nil) == .failure(.failed(detail: "ended without an exit status")))
  }

  @Test func anUnreadableOrUnusableAnswerFails() {
    guard case .failure(.failed) = read(0, stdout: "nope") else { Issue.record("read"); return }
    guard
      case .failure(.failed(let detail)) = read(
        0, stdout: #"{"owner_key":"zz","generation":5,"daemon_version":"1"}"#)
    else { Issue.record("read"); return }
    #expect(detail.contains("unusable owner key"))
  }

  @Test func aKeyInAMessageIsHidden() {
    #expect(AddressOutcome.redacted("key 0123456789abcdef0123 refused") == "key [key] refused")
  }
}

@Suite struct GenerationCheckTests {
  @Test func theSameGenerationPasses() {
    #expect(GenerationCheck.failure(generation: 5, daemonVersion: "0.1.0", appGeneration: 5) == nil)
  }

  @Test func anotherGenerationIsRefusedWithBothVersions() {
    #expect(
      GenerationCheck.failure(generation: 6, daemonVersion: "0.2.0", appGeneration: 5)
        == .generationMismatch(daemon: DaemonVersion(daemonVersion: "0.2.0", generation: 6), appGeneration: 5))
    #expect(
      LinkFailure.generationMismatch(daemon: .init(daemonVersion: "", generation: 6), appGeneration: 5).isTransient
        == false)
  }
}

@Suite struct RemoteCommandTests {
  @Test func theShellIsToldByTheProbe() {
    #expect(RemoteShell.classify("%OS% \n") == .posix)
    #expect(RemoteShell.classify("") == .posix)
    #expect(RemoteShell.classify("Windows_NT $env:OS\r\n") == .cmd)
    #expect(RemoteShell.classify("%OS%\nWindows_NT\r\n") == .powerShell)
  }

  @Test func commandsAreWrittenForTheirShell() {
    #expect(
      RemoteShell.posix.command("~/.local/bin/octoboardd", "address --json")
        == #""$HOME"/'.local/bin/octoboardd' address --json"#)
    #expect(RemoteShell.posix.command("/opt/it's/octoboardd", "proxy") == #"'/opt/it'\''s/octoboardd' proxy"#)
    #expect(
      RemoteShell.cmd.command(#"%LOCALAPPDATA%\Octoboard\octoboardd.exe"#, "proxy")
        == #"if exist "%LOCALAPPDATA%\Octoboard\octoboardd.exe" ("%LOCALAPPDATA%\Octoboard\octoboardd.exe" proxy) else (exit 127)"#
    )
    #expect(
      RemoteShell.powerShell.command(#"%ProgramFiles%\Octoboard\octoboardd.exe"#, "start")
        == #"if (Test-Path -LiteralPath "$env:ProgramFiles\Octoboard\octoboardd.exe") { & "$env:ProgramFiles\Octoboard\octoboardd.exe" start; exit $LASTEXITCODE } else { exit 127 }"#
    )
    #expect(RemoteShell.powerShellWord("C:\\it's") == "'C:\\it''s'")
  }

  @Test func theKeyIsAddedOnceWithItsComment() throws {
    let change = AuthorizedKeys.Change.add(line: "ssh-ed25519 AAAA Octoboard on Phone", body: "AAAA")
    let posix = AuthorizedKeys.command(.posix, change)
    #expect(posix.hasPrefix("sh -c '"))
    // The script is one quoted word of `sh -c`, so its own quotes appear escaped.
    #expect(posix.contains(#"LC_ALL=C grep -a -qF -- '\''AAAA'\''"#))
    let script = try windowsScript(
      AuthorizedKeys.command(.powerShell, .add(line: "ssh-ed25519 AAAA Ann’s", body: "AAAA")))
    // The line is carried as base64, so a typographic quote in a device's name ends no PowerShell string.
    #expect(script.contains("$line = " + AuthorizedKeys.powerShellValue("ssh-ed25519 AAAA Ann’s")))
    #expect(script.contains(#"'ssh\administrators_authorized_keys'"#))
    #expect(script.contains("the file is written as UTF-16"))
    #expect(AuthorizedKeys.fileCommand(.posix) == nil)
    #expect(AuthorizedKeys.fileCommand(.cmd) != nil)
  }

  @Test func howAChangeEndedIsReadAsTheDesktopReadsIt() {
    let remove = AuthorizedKeys.Change.remove(body: "AAAA")
    let add = AuthorizedKeys.Change.add(line: "x", body: "AAAA")
    let carried = "utf8:" + Data("C:\\Users\\me\\AppData\\copy".utf8).base64EncodedString()
    #expect(AuthorizedKeys.failure(of: remove, CommandResult(status: 0, stdout: "", stderr: "")) == nil)
    #expect(AuthorizedKeys.failure(of: remove, CommandResult(status: 3, stdout: "", stderr: "")) == .notFound)
    // PowerShell as the server's shell loses the status: the answer says it.
    #expect(
      AuthorizedKeys.failure(of: remove, CommandResult(status: 1, stdout: "no-such-line", stderr: ""))
        == .notFound)
    #expect(
      AuthorizedKeys.failure(of: remove, CommandResult(status: 1, stdout: "file-incomplete " + carried, stderr: "full"))
        == .incomplete(copy: "C:\\Users\\me\\AppData\\copy", detail: "full"))
    // An add has no "not found": its status 3 is a failure like any other.
    guard case .failed? = AuthorizedKeys.failure(of: add, CommandResult(status: 3, stdout: "", stderr: ""))
    else { Issue.record("add"); return }
    #expect(
      AuthorizedKeys.file(from: CommandResult(status: 0, stdout: carried, stderr: ""))
        == .success("C:\\Users\\me\\AppData\\copy"))
  }

  @Test func whereTheEarlierContentIsKeptIsReadBehindAGreetingAndFromNothingElse() {
    func failure(_ status: Int?, _ stdout: String) -> AuthorizedKeys.ChangeError? {
      AuthorizedKeys.failure(of: .remove(body: "AAAA"), CommandResult(status: status, stdout: stdout, stderr: "full"))
    }
    let copy = "/tmp/octoboard-keys.Ab12Cd/before"
    for greeting in ["", "Welcome\n", "Welcome", "file-incomplete /tmp/x/before\n"] {
      #expect(failure(4, "\(greeting)file-incomplete \(copy)") == .incomplete(copy: copy, detail: "full"))
    }
    let windows = "file-incomplete utf8:" + Data("C:\\Temp\\é.tmp".utf8).base64EncodedString()
    for status in [4, 1] {
      #expect(failure(status, windows) == .incomplete(copy: "C:\\Temp\\é.tmp", detail: "full"))
    }
    let others: [(Int?, String)] = [
      // The words without where the copy is, or with something that is no copy's path.
      (4, "file-incomplete "), (4, "Welcome"), (4, "file-incomplete /tmp/x/before\nBye"),
      (4, "file-incomplete /tmp/a\nb/before"), (4, "file-incomplete utf8:not base64"),
      // Behind a greeting, the status has to say it too.
      (1, "Welcome\nfile-incomplete /tmp/x/before"),
      // A greeting never makes a change that found the lock held one to try again.
      (5, "Welcome\nfile-locked"),
    ]
    for (status, stdout) in others {
      let told = failure(status, stdout)
      guard case .failed? = told else { Issue.record("\(stdout): \(String(describing: told))"); continue }
    }
  }

  @Test func theUsualPlacesNameTheDesktopApplication() {
    #expect(
      RemoteShell.posix.candidates(appName: "Octoboard").contains(
        "/Applications/Octoboard.app/Contents/MacOS/octoboardd"))
    #expect(RemoteShell.cmd.candidates(appName: "Octoboard").first == #"%LOCALAPPDATA%\Octoboard\octoboardd.exe"#)
  }

  private func windowsScript(_ command: String) throws -> String {
    let encoded = try #require(command.split(separator: " ").last)
    let bytes = try #require(Data(base64Encoded: String(encoded)))
    return String(
      decoding: stride(from: 0, to: bytes.count, by: 2).map { UInt16(bytes[$0]) | UInt16(bytes[$0 + 1]) << 8 },
      as: UTF16.self)
  }

  @Test func theKeyCommentNamesThePhone() {
    #expect(deviceKeyComment(deviceName: "Bai’s  iPhone\n") == "Octoboard on Bai’s iPhone")
    #expect(deviceKeyComment(deviceName: " \u{7} ") == "Octoboard")
    #expect(deviceKeyComment(deviceName: String(repeating: "x", count: 80)).count == "Octoboard on ".count + 64)
  }

  @Test func fingerprintsCompareAsOpenSSHPrintsThem() {
    #expect(Fingerprint.same("SHA256:abc=", " abc"))
    #expect(!Fingerprint.same("SHA256:", ""))
    #expect(!Fingerprint.same("SHA256:abc", "SHA256:abd"))
  }

  @Test func theBackoffDoublesUpTo30SecondsAndARefusalWaitsLonger() {
    #expect((1...7).map { Backoff.delay(afterFailures: $0) } == [1, 2, 4, 8, 16, 30, 30].map { Duration.seconds($0) })
    #expect(Backoff.afterRefusal == .seconds(300))
    #expect(LinkFailure.authenticationFailed(detail: "").isRefusal)
    #expect(!LinkFailure.passwordSignInNotOffered.isTransient)
  }
}
