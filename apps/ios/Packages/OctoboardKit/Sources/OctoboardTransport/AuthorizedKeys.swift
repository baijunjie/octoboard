import Foundation

/// The two changes the app makes to a remote user's authorized keys, each only as the user agreed to in the app: the
/// device key's line added, and taken out again. The scripts are the desktop application's
/// (`apps/desktop/src-tauri/src/remote/authorized_keys.rs`), copied word for word and held to it by
/// `AuthorizedKeysParityTests`, since both write the same files on the same hosts: see that file for why each script
/// is written the way it is. Each runs holding a lock on the host that both applications take.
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
    /// Another change held the file, or one that was cut off left it locked: nothing was written.
    case locked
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
  /// What the path of the copy a removal on a POSIX host keeps ends with.
  static let posixCopy = "/before"
  /// What a change ends with, having written `lockedAnswer` and nothing else, where another one holds the file.
  static let lockedStatus = 5
  static let lockedAnswer = "file-locked"
  /// The folder that locks the file on a POSIX host, as the user is told of it; a Windows host has none.
  public static func lockFolder(_ shell: RemoteShell) -> String? {
    shell == .posix ? "\(posixFile).octoboard-lock" : nil
  }
  /// What a Windows script writes before it ends with `notFoundStatus`: the status is lost where a second PowerShell
  /// runs the script's.
  static let notFoundAnswer = "no-such-line"
  /// What the PowerShell scripts put before text they write as base64 of its UTF-8 bytes.
  static let carried = "utf8:"

  /// The command that makes `change` as the host's `shell` runs it.
  public static func command(_ shell: RemoteShell, _ change: Change) -> String {
    switch (shell, change) {
    case (.posix, .add(let line, let body)):
      let script = posixLock(change) + posixInstallScript(line: line, body: body) + posixUnlock
      return "sh -c \(RemoteShell.posixWord(script))"
    case (.posix, .remove(let body)):
      return "sh -c \(RemoteShell.posixWord(posixLock(change) + posixRemoveScript(body: body) + posixUnlock))"
    case (.cmd, .add(let line, let body)), (.powerShell, .add(let line, let body)):
      return windowsCommand(
        "$line = \(powerShellValue(line))\n$body = \(powerShellValue(body))\n\(windowsLock)\(windowsInstallScript)")
    case (.cmd, .remove(let body)), (.powerShell, .remove(let body)):
      return windowsCommand("$body = \(powerShellValue(body))\n\(windowsLock)\(windowsRemoveScript)")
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
  /// line says so by its status or, where PowerShell lost the status, by its answer. A file left possibly incomplete is
  /// told by its words, which carry where the earlier content is: with the status, behind whatever the login's own
  /// startup files printed; without it, only where they are the whole answer.
  public static func failure(of change: Change, _ result: CommandResult) -> ChangeError? {
    // The status and the whole answer, exactly: only both together say that nothing was written, so that the change may
    // be made again. A Windows host whose SSH shell is PowerShell loses the status, so it is not made again there.
    if result.status == lockedStatus, result.stdout == lockedAnswer { return .locked }
    if result.status == 0, result.stdout != lockedAnswer { return nil }
    let failed = ChangeError.failed(
      "changing the host's authorized keys ended with \(result.status.map(String.init) ?? "none"): "
        + hostSaid(result.stderr))
    guard case .remove = change, let status = result.status else { return failed }
    if status == notFoundStatus { return .notFound }
    let answered = result.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
    if answered == notFoundAnswer { return .notFound }
    let told =
      status == incompleteStatus
      ? answered.range(of: incompleteAnswer, options: .backwards)
      : answered.range(of: incompleteAnswer, options: .anchored)
    guard let told, let copy = keptCopy(String(answered[told.upperBound...])) else { return failed }
    return .incomplete(copy: copy, detail: hostSaid(result.stderr))
  }

  /// Where a removal says the host keeps the file's earlier content: a path as a Windows script carries it, or as the
  /// POSIX one names it. Nil for anything else, which is not to be shown as a file to restore from.
  private static func keptCopy(_ told: String) -> String? {
    let copy: String
    if told.hasPrefix(carried) {
      guard let decoded = carriedText(told.dropFirst(carried.count)) else { return nil }
      copy = decoded
    } else if told.hasSuffix(posixCopy) {
      copy = told
    } else {
      return nil
    }
    return copy.isEmpty || copy.unicodeScalars.contains { $0.properties.generalCategory == .control } ? nil : copy
  }

  /// What a script wrote where it marks text as carried: the text itself, decoded. Anything else, a POSIX host's own
  /// words included, is taken as it was written.
  static func hostSaid(_ written: String) -> String {
    let text = written.trimmingCharacters(in: .whitespacesAndNewlines)
    guard text.hasPrefix(carried) else { return text }
    return carriedText(text.dropFirst(carried.count)) ?? text
  }

  /// The text a script carries as `encoded`, after `carried`.
  private static func carriedText(_ encoded: Substring) -> String? {
    Data(base64Encoded: String(encoded)).flatMap { String(data: $0, encoding: .utf8) }
  }

  // MARK: - One change at a time

  /// How long the app goes on trying a change another one keeps out, once every `lockPause`.
  static let lockWait: Duration = .seconds(15)
  public static let lockPause: Duration = .seconds(1)
  static let lockAttempts = 15

  /// What a POSIX change runs before its script. The change is made while it holds a lock on the host, or not at all: a
  /// removal that rewrites the file could otherwise drop a line added meanwhile, or put back one taken out. The lock is
  /// a folder beside the file, which `mkdir` makes for one change alone. So it needs no tool a small host may lack, it
  /// holds whatever address, app or computer a change comes from, and it stays where another program puts a new file in
  /// the old one's place. A change that finds it taken ends at once with `lockedAnswer`, having written nothing: it does
  /// not wait on the host, which may not learn that the app is gone. Once it has the lock it runs to its end, whatever
  /// signal comes, and takes away the lock it made, known by the folder in it, and no other. One that is killed or cut
  /// off by the host's end leaves its lock, which the app never takes away. Only changes that take the lock are kept
  /// apart: this app's and the desktop application's, not `ssh-copy-id`'s or an editor's.
  static func posixLock(_ change: Change) -> String {
    let first =
      switch change {
      case .add: "mkdir -p .ssh || exit 1"
      case .remove: "[ -f \"$f\" ] || exit \(notFoundStatus)"
      }
    return """
      umask 077
      cd || exit 1
      f=.ssh/authorized_keys
      \(first)
      l=$f.octoboard-lock
      trap '' HUP INT TERM PIPE
      if ! mkdir "$l" 2>/dev/null; then
      if ! [ -e "$l" ] && ! [ -L "$l" ] && e=$(mkdir "$l" 2>&1); then :
      elif [ -e "$l" ] || [ -L "$l" ]; then printf \(lockedAnswer); exit \(lockedStatus)
      else echo "$l could not be made: $e" >&2; exit 1
      fi
      fi
      if ! mkdir "$l/$$"; then rmdir "$l"; exit 1; fi
      (

      """
  }

  /// What a POSIX change runs after its script, however that ended: takes its own lock away.
  static let posixUnlock = """
    )
    s=$?
    rmdir "$l/$$" && rmdir "$l"
    exit "$s"

    """

  /// What a Windows change runs before its script, for the same reason: a mutex of the whole machine, named after the
  /// file, which Windows lets go when the process that holds it ends.
  static let windowsLock = #"""
    $name = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($file.ToLowerInvariant())))
    $mutex = New-Object Threading.Mutex $false, "Global\octoboard-keys-$name"
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { [Console]::Out.Write('file-locked'); exit 5 }

    """#

  /// Makes a change by `attempt`, again after a pause for as long as another change keeps it out and it is still
  /// `wanted`, within `lockWait`. Only an attempt known to have written nothing (`ChangeError.locked`) is made again:
  /// one that failed, or whose end is not known, is not.
  static func whileLocked(
    isolation: isolated (any Actor)? = #isolation, pause: Duration, wanted: () -> Bool = { true },
    _ attempt: () async throws -> ChangeError?
  ) async rethrows -> ChangeError? {
    let end = ContinuousClock.now + lockWait
    for _ in 1..<lockAttempts {
      let failure = try await attempt()
      guard failure == .locked else { return failure }
      try? await Task.sleep(for: pause)
      guard !Task.isCancelled, wanted(), ContinuousClock.now < end else { return .locked }
    }
    return try await attempt()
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
  /// (`posix_remove_command`). The lines to keep come from a copy, and the file is compared with that copy just before it
  /// is written, so what a program that takes no lock wrote meanwhile is kept and the removal fails, nothing written:
  /// by `cmp`, or by `od` where a small host has none; with neither the removal fails too. What is written between that
  /// comparison and the removal's own write is still lost, which nothing here can prevent.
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
      LC_ALL=C grep -a -vF -- \(body) "$d/before" > "$d/kept"
      [ $? -le 1 ] || exit 1
      if [ -n "$(tail -c 1 "$d/before")" ] && ! tail -n 1 "$d/before" | LC_ALL=C grep -a -qF -- \(body); then
      head -c $(($(wc -c < "$d/kept") - 1)) "$d/kept" > "$d/trimmed" || exit 1
      mv "$d/trimmed" "$d/kept" || exit 1
      fi
      cmp -s "$f" "$d/before" 2>/dev/null
      c=$?
      if [ $c -gt 1 ] && now=$(od -An -v -tx1 "$f") && was=$(od -An -v -tx1 "$d/before"); then
      [ "$now" = "$was" ]
      c=$?
      fi
      case $c in 0) ;;
      1) echo "$f was changed by another program meanwhile: nothing was written to it" >&2; exit 1 ;;
      *) echo "$f could not be compared with its copy: nothing was written to it" >&2; exit 1 ;;
      esac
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

  /// Takes the line carrying `$body` out, in place, with a copy put back where the write fails, and leaves a file
  /// changed since it was read alone, as on a POSIX host (`WINDOWS_REMOVE_SCRIPT`).
  static let windowsRemoveScript = #"""
    if (-not (Test-Path -LiteralPath $file)) { [Console]::Out.Write('no-such-line'); exit 3 }
    $text = $bytes.GetString([IO.File]::ReadAllBytes($file))
    if (-not $text.Contains($body)) { [Console]::Out.Write('no-such-line'); exit 3 }
    $kept = New-Object Text.StringBuilder
    foreach ($part in [regex]::Split($text, '(?<=\n)')) {
      if (-not $part.Contains($body)) { [void]$kept.Append($part) }
    }
    $copy = [IO.Path]::GetTempFileName()
    $same = $false
    try {
      [IO.File]::WriteAllBytes($copy, $bytes.GetBytes($text))
      $same = [string]::Equals($bytes.GetString([IO.File]::ReadAllBytes($file)), $text, [StringComparison]::Ordinal)
    } finally {
      if (-not $same) { [IO.File]::Delete($copy) }
    }
    if (-not $same) { throw 'the file was changed by another program meanwhile: nothing was written to it' }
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
