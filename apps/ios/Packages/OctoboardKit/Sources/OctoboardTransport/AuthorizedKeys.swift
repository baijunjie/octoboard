import Foundation

/// The two changes the app makes to a remote user's authorized keys, each only as the user agreed to in the app: the
/// device key's line added, and taken out again. The commands are the desktop application's
/// (`apps/desktop/src-tauri/src/remote/authorized_keys.rs`), copied word for word and held to it by
/// `AuthorizedKeysParityTests`, since both write the same files on the same hosts: see that file for why each script
/// is written the way it is.
public enum AuthorizedKeys {
  /// A change to the authorized keys.
  public enum Change: Equatable, Sendable {
    /// Appends `line`, whose key body is `body`, unless a line with that body is there.
    case add(line: String, body: String)
    /// Takes the line carrying `body` out.
    case remove(body: String)
  }

  /// Why a change was not made.
  public enum ChangeError: Error, Equatable, Sendable {
    /// A removal found no line carrying the key: it was removed or moved there, or the host reads its keys from
    /// another file.
    case notFound
    /// The file is as it was; what the host or the connection said.
    case failed(String)
    /// The file may be incomplete: rewriting it failed, and so did putting its content back. `copy` is where the host
    /// keeps its earlier content.
    case incomplete(copy: String, detail: String)
  }

  /// The authorized keys of a user of a POSIX host, as the user is told of the file.
  public static let posixFile = "~/.ssh/authorized_keys"

  /// What a change's command exits with where the key to take out is not in the file.
  static let notFoundStatus = 3
  /// What a removal ends with where it left the file possibly incomplete.
  static let incompleteStatus = 4
  /// What a removal writes before it ends with `incompleteStatus`, followed by where the copy is.
  static let incompleteAnswer = "file-incomplete "
  /// What a Windows script writes before it ends with `notFoundStatus`: the status is lost where a second PowerShell
  /// runs the script's.
  static let notFoundAnswer = "no-such-line"
  /// What the PowerShell scripts put before text they write as base64 of its UTF-8 bytes.
  static let carried = "utf8:"

  /// The command that makes `change` as the host's `shell` runs it.
  public static func command(_ shell: RemoteShell, _ change: Change) -> String {
    switch (shell, change) {
    case (.posix, .add(let line, let body)):
      return "sh -c \(RemoteShell.posixWord(posixInstallScript(line: line, body: body)))"
    case (.posix, .remove(let body)):
      return "sh -c \(RemoteShell.posixWord(posixRemoveScript(body: body)))"
    case (.cmd, .add(let line, let body)), (.powerShell, .add(let line, let body)):
      return windowsCommand(
        "$line = \(powerShellValue(line))\n$body = \(powerShellValue(body))\n\(windowsInstallScript)")
    case (.cmd, .remove(let body)), (.powerShell, .remove(let body)):
      return windowsCommand("$body = \(powerShellValue(body))\n\(windowsRemoveScript)")
    }
  }

  /// The command that prints the file the remote user's login reads its keys from, on a Windows host; nil on a POSIX
  /// one, whose file is `posixFile`. Nothing is written by it.
  public static func fileCommand(_ shell: RemoteShell) -> String? {
    shell == .posix ? nil : windowsCommand(windowsFileScript)
  }

  /// The file a `fileCommand` run named, or why it named none.
  public static func file(from result: CommandResult) -> Result<String, ChangeError> {
    let file = hostSaid(result.stdout)
    guard result.status == 0, !file.isEmpty else {
      return .failure(
        .failed(
          "asking the host for its authorized keys file ended with \(result.status.map(String.init) ?? "none"): "
            + hostSaid(result.stderr)))
    }
    return .success(file)
  }

  /// Why a command that made `change` did not make it, from how it ended; nil once it did. A removal that found no
  /// line says so by its status or, where PowerShell lost the status, by its answer; a file left possibly incomplete is
  /// told by its words alone.
  public static func failure(of change: Change, _ result: CommandResult) -> ChangeError? {
    if result.status == 0 { return nil }
    let failed = ChangeError.failed(
      "changing the host's authorized keys ended with \(result.status.map(String.init) ?? "none"): "
        + hostSaid(result.stderr))
    guard case .remove = change, let status = result.status else { return failed }
    if status == notFoundStatus { return .notFound }
    let answered = result.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
    if answered == notFoundAnswer { return .notFound }
    if answered.hasPrefix(incompleteAnswer) {
      return .incomplete(
        copy: hostSaid(String(answered.dropFirst(incompleteAnswer.count))), detail: hostSaid(result.stderr))
    }
    return failed
  }

  /// What a script wrote where it marks text as carried: the text itself, decoded. Anything else, a POSIX host's own
  /// words included, is taken as it was written.
  static func hostSaid(_ written: String) -> String {
    let text = written.trimmingCharacters(in: .whitespacesAndNewlines)
    guard text.hasPrefix(carried), let data = Data(base64Encoded: String(text.dropFirst(carried.count))),
      let decoded = String(data: data, encoding: .utf8)
    else { return text }
    return decoded
  }

  // MARK: - POSIX

  /// The script that appends `line` to `~/.ssh/authorized_keys`, as `ssh-copy-id` does (`posix_install_command`).
  static func posixInstallScript(line: String, body: String) -> String {
    let body = RemoteShell.posixWord(body)
    let line = RemoteShell.posixWord(line)
    return """
      umask 077
      cd || exit 1
      mkdir -p .ssh || exit 1
      f=.ssh/authorized_keys
      if [ -f "$f" ] && LC_ALL=C grep -a -qF -- \(body) "$f"; then exit 0; fi
      if [ -s "$f" ] && [ -n "$(tail -c 1 "$f")" ]; then echo >> "$f" || exit 1; fi
      printf '%s\\n' \(line) >> "$f"

      """
  }

  /// The script that takes the line carrying `body` out of `~/.ssh/authorized_keys`, in place
  /// (`posix_remove_command`).
  static func posixRemoveScript(body: String) -> String {
    let body = RemoteShell.posixWord(body)
    return """
      umask 077
      cd || exit 1
      f=.ssh/authorized_keys
      [ -f "$f" ] || exit \(notFoundStatus)
      LC_ALL=C grep -a -qF -- \(body) "$f"
      case $? in 0) ;; 1) exit \(notFoundStatus) ;; *) exit 1 ;; esac
      if ! [ -w "$f" ]; then echo "$f cannot be written" >&2; exit 1; fi
      d=$(mktemp -d "${TMPDIR:-/tmp}/octoboard-keys.XXXXXX") || exit 1
      trap 'rm -rf "$d"' EXIT
      cp "$f" "$d/before" || exit 1
      LC_ALL=C grep -a -vF -- \(body) "$f" > "$d/kept"
      [ $? -le 1 ] || exit 1
      if [ -n "$(tail -c 1 "$f")" ] && ! tail -n 1 "$f" | LC_ALL=C grep -a -qF -- \(body); then
      head -c $(($(wc -c < "$d/kept") - 1)) "$d/kept" > "$d/trimmed" || exit 1
      mv "$d/trimmed" "$d/kept" || exit 1
      fi
      if ! cat "$d/kept" > "$f"; then
      if cat "$d/before" > "$f"; then exit 1; fi
      trap - EXIT
      printf '\(incompleteAnswer)%s' "$d/before"
      echo "$f may be incomplete: writing it failed, and so did putting its content back" >&2
      exit \(incompleteStatus)
      fi

      """
  }

  // MARK: - Windows

  /// What every PowerShell script begins with (`WINDOWS_SCRIPT_HEAD`).
  static let windowsScriptHead = #"""
    $ErrorActionPreference = 'Stop'
    # A PowerShell run with its output redirected writes progress records to stderr as CLIXML.
    $ProgressPreference = 'SilentlyContinue'
    try {
    $bytes = [Text.Encoding]::GetEncoding(28591)
    $administrator = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if ($administrator) {
      $file = Join-Path $env:ProgramData 'ssh\administrators_authorized_keys'
    } else {
      $file = Join-Path $HOME '.ssh\authorized_keys'
    }

    """#

  /// What every PowerShell script ends with (`WINDOWS_SCRIPT_TAIL`).
  static let windowsScriptTail = #"""
    exit 0
    } catch {
    [Console]::Error.Write('utf8:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_.Exception.Message)))
    exit 1
    }

    """#

  /// Prints the file the remote user's login reads its keys from (`WINDOWS_FILE_SCRIPT`).
  static let windowsFileScript =
    "[Console]::Out.Write('utf8:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($file)))\n"

  /// Appends `$line`, refusing a file written as UTF-16 (`WINDOWS_INSTALL_SCRIPT`).
  static let windowsInstallScript = #"""
    $directory = Split-Path -Parent $file
    if (-not (Test-Path -LiteralPath $directory)) { New-Item -ItemType Directory -Path $directory | Out-Null }
    if (-not (Test-Path -LiteralPath $file)) {
      New-Item -ItemType File -Path $file | Out-Null
      if ($administrator) {
        icacls $file /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F' | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "icacls exited with status $LASTEXITCODE" }
      }
    }
    $held = [IO.File]::ReadAllBytes($file)
    if ($held.Length -ge 2 -and (($held[0] -eq 0xFF -and $held[1] -eq 0xFE) -or ($held[0] -eq 0xFE -and $held[1] -eq 0xFF))) {
      throw 'the file is written as UTF-16, which the SSH server reads no key from; nothing was added to it'
    }
    $text = $bytes.GetString($held)
    if ($text.Contains($body)) { exit 0 }
    $prefix = ''
    if ($text.Length -gt 0 -and -not $text.EndsWith("`n")) { $prefix = "`r`n" }
    [IO.File]::AppendAllText($file, $prefix + $line + "`r`n", (New-Object Text.UTF8Encoding $false))

    """#

  /// Takes the line carrying `$body` out, in place, with a copy put back where the write fails
  /// (`WINDOWS_REMOVE_SCRIPT`).
  static let windowsRemoveScript = #"""
    if (-not (Test-Path -LiteralPath $file)) { [Console]::Out.Write('no-such-line'); exit 3 }
    $text = $bytes.GetString([IO.File]::ReadAllBytes($file))
    if (-not $text.Contains($body)) { [Console]::Out.Write('no-such-line'); exit 3 }
    $kept = New-Object Text.StringBuilder
    foreach ($part in [regex]::Split($text, '(?<=\n)')) {
      if (-not $part.Contains($body)) { [void]$kept.Append($part) }
    }
    $copy = [IO.Path]::GetTempFileName()
    [IO.File]::Copy($file, $copy, $true)
    try {
      [IO.File]::WriteAllBytes($file, $bytes.GetBytes($kept.ToString()))
    } catch {
      $failure = $_.Exception.Message
      try {
        [IO.File]::WriteAllBytes($file, [IO.File]::ReadAllBytes($copy))
      } catch {
        [Console]::Out.Write('file-incomplete utf8:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($copy)))
        [Console]::Error.Write('utf8:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($failure + ' ' + $_.Exception.Message)))
        exit 4
      }
      [IO.File]::Delete($copy)
      throw $failure
    }
    [IO.File]::Delete($copy)

    """#

  /// A PowerShell expression whose value is `text`, carried as base64 so that nothing in it is read as PowerShell (a
  /// device's name may hold one of the typographic quotation marks PowerShell ends a single-quoted string at).
  static func powerShellValue(_ text: String) -> String {
    "[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('\(Data(text.utf8).base64EncodedString())'))"
  }

  /// The command that runs the PowerShell `body` between the head and the tail, passed encoded so that neither the
  /// command prompt nor PowerShell as the SSH server's shell reads any of it.
  static func windowsCommand(_ body: String) -> String {
    let script = windowsScriptHead + body + windowsScriptTail
    let encoded = Data(script.utf16.flatMap { [UInt8($0 & 0xFF), UInt8($0 >> 8)] }).base64EncodedString()
    return "powershell.exe -NoProfile -NonInteractive -EncodedCommand \(encoded)"
  }
}
