import Foundation
import Testing

@testable import OctoboardTransport

/// The app's copies of the commands that change a remote user's authorized keys against the desktop application's
/// (`apps/desktop/src-tauri/src/remote/authorized_keys.rs`), read from its source: both write the same files on the
/// same hosts, so a change there fails here until the app follows.
@Suite struct AuthorizedKeysParityTests {
  private func desktopSource() throws -> String {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent()
      .appendingPathComponent("apps/desktop/src-tauri/src/remote/authorized_keys.rs")
    return try String(contentsOf: file, encoding: .utf8)
  }

  /// The raw string constant `name` (`const NAME: &str = r#"…"#;`).
  private func rawConstant(_ name: String, in source: String) throws -> String {
    let start = try #require(source.range(of: "const \(name): &str = r#\""), "no \(name)")
    let end = try #require(source.range(of: "\"#;", range: start.upperBound..<source.endIndex))
    return String(source[start.upperBound..<end.lowerBound])
  }

  /// The plain string constant `name` (`const NAME: &str = "…";`), unescaped.
  private func plainConstant(_ name: String, in source: String) throws -> String {
    let start = try #require(source.range(of: "const \(name): &str = \""), "no \(name)")
    let end = try #require(source.range(of: "\";\n", range: start.upperBound..<source.endIndex))
    return unescaped(String(source[start.upperBound..<end.lowerBound]))
  }

  /// The `format!` template of the script `function` builds (`let script = format!("…", …)`), unescaped, with its
  /// named arguments put in from `values`.
  private func script(of function: String, in source: String, values: [String: String]) throws -> String {
    let body = try #require(source.range(of: "fn \(function)("), "no \(function)")
    let open = try #require(
      source.range(of: "let script = format!(\n        \"", range: body.upperBound..<source.endIndex))
    let close = try #require(source.range(of: "\",\n", range: open.upperBound..<source.endIndex))
    var text = unescaped(String(source[open.upperBound..<close.lowerBound]))
    var filled = ""
    while let brace = text.firstIndex(where: { $0 == "{" || $0 == "}" }) {
      filled += text[..<brace]
      let rest = text[brace...]
      if rest.hasPrefix("{{") || rest.hasPrefix("}}") {
        filled.append(text[brace])
        text = String(rest.dropFirst(2))
        continue
      }
      let end = try #require(rest.firstIndex(of: "}"))
      let name = String(rest[rest.index(after: brace)..<end])
      filled += try #require(values[name], "no value for {\(name)}")
      text = String(rest[rest.index(after: end)...])
    }
    return filled + text
  }

  /// A Rust string literal's text as the string it makes: `\` and a line break skip the next line's indentation.
  private func unescaped(_ literal: String) -> String {
    var result = ""
    var characters = literal[...]
    while let first = characters.first {
      characters = characters.dropFirst()
      guard first == "\\", let next = characters.first else {
        result.append(first)
        continue
      }
      characters = characters.dropFirst()
      switch next {
      case "n": result.append("\n")
      case "\"": result.append("\"")
      case "\\": result.append("\\")
      case "\n": characters = characters.drop(while: { $0 == " " })
      default: result.append(next)
      }
    }
    return result
  }

  @Test func thePosixScriptsAreTheDesktops() throws {
    let source = try desktopSource()
    let line = "ssh-ed25519 AAAA Octoboard on Ann’s Phone"
    let body = "AAAA"
    let words = ["body": RemoteShell.posixWord(body), "line": RemoteShell.posixWord(line)]
    #expect(
      try script(of: "posix_install_command", in: source, values: words)
        == AuthorizedKeys.posixInstallScript(line: line, body: body))
    #expect(
      try script(
        of: "posix_remove_command", in: source,
        values: [
          "body": RemoteShell.posixWord(body), "missing": String(AuthorizedKeys.notFoundStatus),
          "answer": AuthorizedKeys.incompleteAnswer, "incomplete": String(AuthorizedKeys.incompleteStatus),
        ]) == AuthorizedKeys.posixRemoveScript(body: body))
  }

  @Test func theWindowsScriptsAreTheDesktops() throws {
    let source = try desktopSource()
    #expect(try rawConstant("WINDOWS_SCRIPT_HEAD", in: source) == AuthorizedKeys.windowsScriptHead)
    #expect(try rawConstant("WINDOWS_SCRIPT_TAIL", in: source) == AuthorizedKeys.windowsScriptTail)
    #expect(try rawConstant("WINDOWS_INSTALL_SCRIPT", in: source) == AuthorizedKeys.windowsInstallScript)
    #expect(try rawConstant("WINDOWS_REMOVE_SCRIPT", in: source) == AuthorizedKeys.windowsRemoveScript)
    #expect(try plainConstant("WINDOWS_FILE_SCRIPT", in: source) == AuthorizedKeys.windowsFileScript)
  }

  /// Both ends keep each other's changes apart only by the same lock, taken the same way.
  @Test func theLocksAreTheDesktops() throws {
    let source = try desktopSource()
    let lock = try rawConstant("POSIX_LOCK", in: source)
    #expect(try rawConstant("POSIX_UNLOCK", in: source) == AuthorizedKeys.posixUnlock)
    #expect(try rawConstant("WINDOWS_LOCK", in: source) == AuthorizedKeys.windowsLock)
    #expect(
      source.contains(
        #""umask 077\ncd || exit 1\nf=.ssh/authorized_keys\n{first}\n{POSIX_LOCK}{script}{POSIX_UNLOCK}""#))
    #expect(source.contains(#"posix_command("mkdir -p .ssh || exit 1", &script)"#))
    #expect(source.contains(#"&format!("[ -f \"$f\" ] || exit {NOT_FOUND_STATUS}"),"#))
    let firsts: [(AuthorizedKeys.Change, String)] = [
      (.add(line: "ssh-ed25519 AAAA", body: "AAAA"), "mkdir -p .ssh || exit 1"),
      (.remove(body: "AAAA"), "[ -f \"$f\" ] || exit \(AuthorizedKeys.notFoundStatus)"),
    ]
    for (change, first) in firsts {
      #expect(
        AuthorizedKeys.posixLock(change)
          == "umask 077\ncd || exit 1\nf=.ssh/authorized_keys\n\(first)\n\(lock)")
    }
    for script in ["WINDOWS_INSTALL_SCRIPT", "WINDOWS_REMOVE_SCRIPT"] {
      #expect(source.contains("{WINDOWS_LOCK}{\(script)}"))
    }
    #expect(source.contains("const LOCKED_STATUS: u32 = \(AuthorizedKeys.lockedStatus);"))
    #expect(try plainConstant("LOCKED_ANSWER", in: source) == AuthorizedKeys.lockedAnswer)
    #expect(try plainConstant("POSIX_LOCK_FOLDER", in: source) == AuthorizedKeys.lockFolder(.posix))
    #expect(source.contains("const LOCK_PATIENCE: Duration = Duration::from_secs(15);"))
    #expect(AuthorizedKeys.lockWait == .seconds(15))
    #expect(source.contains("const LOCK_RETRY: Duration = Duration::from_secs(1);"))
    #expect(AuthorizedKeys.lockPause == .seconds(1))
  }

  @Test func theAnswersAndStatusesAreTheDesktops() throws {
    let source = try desktopSource()
    #expect(source.contains("const NOT_FOUND_STATUS: u32 = \(AuthorizedKeys.notFoundStatus);"))
    #expect(source.contains("const INCOMPLETE_STATUS: u32 = \(AuthorizedKeys.incompleteStatus);"))
    #expect(try plainConstant("INCOMPLETE_ANSWER", in: source) == AuthorizedKeys.incompleteAnswer)
    #expect(try plainConstant("POSIX_COPY", in: source) == AuthorizedKeys.posixCopy)
    #expect(try plainConstant("NOT_FOUND_ANSWER", in: source) == AuthorizedKeys.notFoundAnswer)
    #expect(try plainConstant("CARRIED", in: source) == AuthorizedKeys.carried)
    #expect(try plainConstant("POSIX_FILE", in: source) == AuthorizedKeys.posixFile)
  }

  @Test func aValueIsCarriedAsTheDesktopCarriesIt() {
    // `powershell_value`: base64 of the UTF-8 bytes, decoded by the script.
    #expect(
      AuthorizedKeys.powerShellValue("Ann’s")
        == "[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('QW5u4oCZcw=='))")
  }
}
