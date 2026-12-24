//! The one place the application writes to a remote host's files: the remote user's authorized
//! keys, to which a device key's line (`device_key`) is added once the owner has agreed to it in
//! the window, and from which it is taken out again when the key is given up (`key_removal`).
//! `~/.ssh/authorized_keys` on a POSIX host, changed through `sh`; on a Windows host, where its
//! OpenSSH server reads an administrator's keys from elsewhere, the file that user's login reads,
//! changed through PowerShell.
//!
//! Every line but the device key's own is another program's or the owner's: both changes read and
//! write the file as bytes, whatever encoding and line endings its lines have, and leave every
//! byte of every other line as it was.
//!
//! A change reads the file and then writes it, so two at once could lose the line one of them adds
//! or bring back the one the other takes out: two saved daemons may name the same user of the same
//! host by different addresses, and another copy of the application may be changing the file too.
//! Each change therefore holds a lock on the host while it runs (`POSIX_LOCK`, `WINDOWS_LOCK`),
//! which stands whatever address, process or computer a change comes from, and whatever becomes of
//! the file meanwhile (an editor may put a new one in its place). The host tries the lock once, and
//! the waiting is done here (`until_unlocked`): a command does not end with the connection it came
//! over, so one left waiting on the host could still write once nobody was there to be told.
//!
//! The lock keeps apart only the changes that take it: not the owner's editor, `ssh-copy-id` or an
//! earlier version of the application. Adding a line appends it, which loses nothing of theirs. A
//! removal writes the whole file, so just before it does it compares the file with the copy it
//! worked from, and writes nothing where the two differ. What such a program writes between that
//! comparison and the write is still lost: this makes that moment short, and nothing here can close
//! it.

use super::octoboardd::{shell_word, Shell};
use super::ssh::Session;
use std::future::Future;
use std::time::Duration;

/// A change to the remote user's authorized keys.
#[derive(Clone, Copy, Debug)]
pub enum KeyChange<'a> {
    /// Appends `line`, whose key body is `body`, unless the key is already there.
    Add { line: &'a str, body: &'a str },
    /// Takes out the line that carries the key body `body`, leaving every other line as it is.
    Remove { body: &'a str },
}

/// Why the remote user's authorized keys were not changed.
#[derive(Debug, PartialEq, Eq)]
pub enum ChangeError {
    /// The file holds no line carrying the key to take out: there is no such file, the line was
    /// removed or moved there, or the host reads its keys from another file.
    NotFound,
    /// The host could not run the change, or the change failed there: what it said.
    Failed(String),
    /// Another change held the lock on the file for as long as this one tried: nothing was written.
    /// Whether that one is still being made or was cut off and left its lock cannot be told.
    Locked,
    /// The host did not say how the change ended (the connection was lost, say), so the file may
    /// hold it or not.
    Unanswered(String),
    /// The file was being rewritten when the write failed, and putting its content back failed
    /// too: it may hold only part of its lines, or none. `copy` is where the host keeps the
    /// content it had before, for the owner to restore it from; `detail` what the host said.
    Incomplete { copy: String, detail: String },
}

impl std::fmt::Display for ChangeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound => f.write_str(
                "the file holds no line carrying this key: it was removed or moved there, or the \
                 host reads its keys from another file",
            ),
            Self::Failed(detail) | Self::Unanswered(detail) => f.write_str(detail),
            Self::Locked => write!(
                f,
                "nothing was changed: another change to the file was under way for {} seconds",
                LOCK_PATIENCE.as_secs()
            ),
            Self::Incomplete { copy, detail } => write!(
                f,
                "the file may be incomplete; its earlier content is kept on the host in {copy}: {detail}"
            ),
        }
    }
}

/// What a change's command exits with where the key to take out is not in the file.
const NOT_FOUND_STATUS: u32 = 3;

/// What a change ends with where another one holds the lock, having written nothing.
const LOCKED_STATUS: u32 = 5;

/// What a change writes, and nothing else, before it ends with `LOCKED_STATUS`.
const LOCKED_ANSWER: &str = "file-locked";

/// How long a change is tried again while another one holds the lock, and how long after each try.
/// A change takes well under a second.
#[cfg(not(test))]
const LOCK_PATIENCE: Duration = Duration::from_secs(15);
#[cfg(not(test))]
const LOCK_RETRY: Duration = Duration::from_secs(1);
/// Short in the tests, which see a change give up on a lock.
#[cfg(test)]
const LOCK_PATIENCE: Duration = Duration::from_millis(1500);
#[cfg(test)]
const LOCK_RETRY: Duration = Duration::from_millis(100);

/// What a removal ends with where it left the file possibly incomplete: the write failed, and so
/// did putting the earlier content back.
const INCOMPLETE_STATUS: u32 = 4;

/// What a removal writes before it ends with `INCOMPLETE_STATUS`, followed by where the host keeps
/// the file's earlier content. Like `NOT_FOUND_ANSWER`, it arrives where the status does not.
const INCOMPLETE_ANSWER: &str = "file-incomplete ";

/// What the path of the copy a removal on a POSIX host keeps ends with.
const POSIX_COPY: &str = "/before";

/// What a Windows script writes, and nothing else, before it ends with `NOT_FOUND_STATUS`: the
/// status is lost where a second PowerShell runs the script's (`change_outcome`).
const NOT_FOUND_ANSWER: &str = "no-such-line";

/// Changes the remote user's authorized keys over `session`, on a host whose commands `shell`
/// runs. Every write the application makes to a remote host's files goes through here: the two
/// changes are the device key's line added and taken out again, each only as the owner agreed to
/// in the window.
pub async fn change_authorized_keys(
    session: &Session,
    shell: Shell,
    change: KeyChange<'_>,
) -> Result<(), ChangeError> {
    let command = change_command(shell, change);
    until_unlocked(|| async {
        let output = session
            .run(&command)
            .await
            .map_err(|err| ChangeError::Unanswered(err.to_string()))?;
        change_outcome(change, output.status, &output.stdout, &output.stderr)
    })
    .await
}

/// Makes a change with `attempt`, again for as long as the host says that another one holds the
/// lock (`ChangeError::Locked`), which is the one answer that says nothing was written: any other
/// failure, a lost connection above all, may have changed the file, and ends it. Dropped, it tries
/// no more.
async fn until_unlocked<F: Future<Output = Result<(), ChangeError>>>(
    mut attempt: impl FnMut() -> F,
) -> Result<(), ChangeError> {
    let began = tokio::time::Instant::now();
    loop {
        let outcome = attempt().await;
        if outcome != Err(ChangeError::Locked) || began.elapsed() + LOCK_RETRY > LOCK_PATIENCE {
            return outcome;
        }
        tokio::time::sleep(LOCK_RETRY).await;
    }
}

/// What a command that makes `change` came to, from the status it ended with and what it wrote.
///
/// A removal that found no line to take out says so in two ways, since the status alone does not
/// always arrive: where PowerShell is the SSH server's shell, the script's own PowerShell is run
/// by another, which ends with 1 whatever status other than 0 the script ended with. So a Windows
/// script also writes `NOT_FOUND_ANSWER` before it ends with `NOT_FOUND_STATUS`, and either one
/// says the line was not there. Telling the two apart decides what the owner is told: that the
/// line may still be on the host, or that its removal failed for a reason.
fn change_outcome(
    change: KeyChange<'_>,
    status: Option<u32>,
    stdout: &[u8],
    stderr: &[u8],
) -> Result<(), ChangeError> {
    let failed = || {
        Err(ChangeError::Failed(format!(
            "changing the host's authorized keys ended with {status:?}: {}",
            host_said(stderr)
        )))
    };
    if status == Some(0) {
        return Ok(());
    }
    if status.is_none() {
        return Err(ChangeError::Unanswered(format!(
            "the host did not say how changing its authorized keys ended: {}",
            host_said(stderr)
        )));
    }
    // Both, and exactly: a change is made again on this answer, so nothing else may pass for it.
    // Where a second PowerShell loses the status, the change fails instead.
    if status == Some(LOCKED_STATUS) && stdout == LOCKED_ANSWER.as_bytes() {
        return Err(ChangeError::Locked);
    }
    if !matches!(change, KeyChange::Remove { .. }) {
        return failed();
    }
    if status == Some(NOT_FOUND_STATUS) {
        return Err(ChangeError::NotFound);
    }
    let answered = String::from_utf8_lossy(stdout);
    let answered = answered.trim();
    if answered == NOT_FOUND_ANSWER {
        return Err(ChangeError::NotFound);
    }
    // A file left possibly incomplete is told by its words, on every host: they carry where the
    // earlier content is kept, without which there is nothing to tell the owner. With the status,
    // they are looked for behind what the login's own startup files may have printed; without it,
    // they have to be all there is.
    let told = if status == Some(INCOMPLETE_STATUS) {
        answered
            .rsplit_once(INCOMPLETE_ANSWER)
            .map(|(_, copy)| copy)
    } else {
        answered.strip_prefix(INCOMPLETE_ANSWER)
    };
    match told.and_then(kept_copy) {
        Some(copy) => Err(ChangeError::Incomplete {
            copy,
            detail: host_said(stderr),
        }),
        None => failed(),
    }
}

/// Where a removal says the host keeps the file's earlier content, from what follows
/// `INCOMPLETE_ANSWER`: a path as a Windows script carries it, or as `posix_remove_command` names
/// it; `None` for anything else, which is not to be shown to the owner as a file to restore from.
fn kept_copy(told: &str) -> Option<String> {
    let copy = match told.strip_prefix(CARRIED) {
        Some(encoded) => carried_text(encoded)?,
        None if told.ends_with(POSIX_COPY) => told.to_owned(),
        None => return None,
    };
    (!copy.is_empty() && !copy.contains(char::is_control)).then_some(copy)
}

/// The file `change_authorized_keys` changes for the user `session` signed in as, as the owner is
/// told of it: `~/.ssh/authorized_keys` on a POSIX host, and on a Windows host the path of the
/// file that user's login reads, which the host is asked for (nothing is written by asking).
pub async fn authorized_keys_file(session: &Session, shell: Shell) -> Result<String, String> {
    if shell == Shell::Posix {
        return Ok(POSIX_FILE.to_owned());
    }
    let output = session
        .run(&windows_command(WINDOWS_FILE_SCRIPT))
        .await
        .map_err(|err| err.to_string())?;
    let file = host_said(&output.stdout);
    if output.status != Some(0) || file.is_empty() {
        return Err(format!(
            "asking the host for its authorized keys file ended with {:?}: {}",
            output.status,
            host_said(&output.stderr)
        ));
    }
    Ok(file)
}

/// What a script wrote where it marks text as carried (`CARRIED`): the text itself, decoded.
/// Anything else, a POSIX host's own words included, is taken as it was written.
fn host_said(written: &[u8]) -> String {
    let text = String::from_utf8_lossy(written);
    let text = text.trim();
    text.strip_prefix(CARRIED)
        .and_then(carried_text)
        .unwrap_or_else(|| text.to_owned())
}

/// The text a script carries as `encoded`, after `CARRIED`.
fn carried_text(encoded: &str) -> Option<String> {
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()?;
    String::from_utf8(bytes).ok()
}

/// What the PowerShell scripts put before text they write as base64 of its UTF-8 bytes. A Windows
/// console writes in the system's code page, which loses a path or a message in another script;
/// base64 is the same in every code page.
const CARRIED: &str = "utf8:";

/// The authorized keys of a user of a POSIX host, as the owner is told of the file.
pub const POSIX_FILE: &str = "~/.ssh/authorized_keys";

/// The lock of a change on a POSIX host (`POSIX_LOCK`), as the owner is told of it.
pub const POSIX_LOCK_FOLDER: &str = "~/.ssh/authorized_keys.octoboard-lock";

/// The lock another change held for as long as this one tried (`ChangeError::Locked`), as the owner
/// is told of it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub struct HeldLock {
    /// What a change that was cut off would have left on the host; `None` on a Windows host, which
    /// lets the lock go by itself. Never what the host said: the name is this module's own.
    pub folder: Option<&'static str>,
}

impl HeldLock {
    /// The lock `err` tells of, on a host whose commands `shell` runs.
    pub fn of(err: &ChangeError, shell: Shell) -> Option<Self> {
        (*err == ChangeError::Locked).then(|| Self {
            folder: (shell == Shell::Posix).then_some(POSIX_LOCK_FOLDER),
        })
    }
}

/// The command that makes `change` as the host's `shell` runs it: through `sh` on a POSIX host,
/// through PowerShell on a Windows one.
fn change_command(shell: Shell, change: KeyChange<'_>) -> String {
    match (shell, change) {
        (Shell::Posix, KeyChange::Add { line, body }) => posix_install_command(line, body),
        (Shell::Posix, KeyChange::Remove { body }) => posix_remove_command(body),
        (Shell::Cmd | Shell::PowerShell, change) => windows_command(&windows_change(change)),
    }
}

/// The PowerShell that makes `change` to `$file`, under the lock.
fn windows_change(change: KeyChange<'_>) -> String {
    match change {
        KeyChange::Add { line, body } => format!(
            "$line = {}\n$body = {}\n{WINDOWS_LOCK}{WINDOWS_INSTALL_SCRIPT}",
            powershell_value(line),
            powershell_value(body)
        ),
        KeyChange::Remove { body } => format!(
            "$body = {}\n{WINDOWS_LOCK}{WINDOWS_REMOVE_SCRIPT}",
            powershell_value(body)
        ),
    }
}

/// Runs the change that follows it while no other one runs: `POSIX_UNLOCK` closes it. The lock is a
/// folder beside the file, `POSIX_LOCK_FOLDER`, since making one either succeeds or finds it there,
/// on every host and file system, with no program the change does not run anyway. Where it is there,
/// the change ends with `LOCKED_STATUS`; where it cannot be made for another reason, it fails with
/// that reason. The second `mkdir` tells the two apart, or gets the lock where it was let go in
/// between.
///
/// From before the lock is made, the signals that end a program are ignored, so a change that has
/// begun is made whole and lets go of its lock, however it ends. Only a host that stops, or a
/// process killed outright, leaves the lock behind, and then every later change is refused: nothing
/// here can tell that lock from one in use, so nothing removes it. The folder in the lock, named
/// for the process, keeps a change from letting go of a lock that is not its own.
const POSIX_LOCK: &str = r#"l=$f.octoboard-lock
trap '' HUP INT TERM PIPE
if ! mkdir "$l" 2>/dev/null; then
if ! [ -e "$l" ] && ! [ -L "$l" ] && e=$(mkdir "$l" 2>&1); then :
elif [ -e "$l" ] || [ -L "$l" ]; then printf file-locked; exit 5
else echo "$l could not be made: $e" >&2; exit 1
fi
fi
if ! mkdir "$l/$$"; then rmdir "$l"; exit 1; fi
(
"#;

/// Ends what `POSIX_LOCK` began: lets go of the lock, and ends as the change did.
const POSIX_UNLOCK: &str = r#")
s=$?
rmdir "$l/$$" && rmdir "$l"
exit "$s"
"#;

/// The command that runs the change `script` through `sh`, under the lock. `first` is what the lock
/// needs: the folder it is made in, for an install; that there is a file at all, for a removal,
/// which makes nothing where there is none.
fn posix_command(first: &str, script: &str) -> String {
    format!(
        "sh -c {}",
        shell_word(&format!(
            "umask 077\ncd || exit 1\nf=.ssh/authorized_keys\n{first}\n{POSIX_LOCK}{script}{POSIX_UNLOCK}"
        ))
    )
}

/// The command that appends `line`, whose key body is `body`, to the remote user's
/// `~/.ssh/authorized_keys`, as `ssh-copy-id` does: run through `sh` whatever the login shell is;
/// `~/.ssh` and the file made private where they are made, and left as they are where they exist;
/// nothing appended when the key is already there; a last line with no line ending ended first, so
/// the entry above is not disturbed. The file is searched as bytes (`LC_ALL=C`, `-a`): a line in
/// another encoding, or a NUL, does not hide what follows it.
fn posix_install_command(line: &str, body: &str) -> String {
    let script = format!(
        "umask 077\n\
         cd || exit 1\n\
         mkdir -p .ssh || exit 1\n\
         f=.ssh/authorized_keys\n\
         if [ -f \"$f\" ] && LC_ALL=C grep -a -qF -- {body} \"$f\"; then exit 0; fi\n\
         if [ -s \"$f\" ] && [ -n \"$(tail -c 1 \"$f\")\" ]; then echo >> \"$f\" || exit 1; fi\n\
         printf '%s\\n' {line} >> \"$f\"\n",
        body = shell_word(body),
        line = shell_word(line),
    );
    posix_command("mkdir -p .ssh || exit 1", &script)
}

/// The command that takes the line carrying the key body `body` out of the remote user's
/// `~/.ssh/authorized_keys`, exiting with `NOT_FOUND_STATUS` where there is no such file or no
/// such line.
///
/// The lines are filtered as bytes (`LC_ALL=C grep -a`): in a UTF-8 locale `grep` drops a line it
/// cannot decode, or stops at a NUL, and another key would be lost with ours. A last line with no
/// line ending keeps having none (`grep` ends every line it prints).
///
/// The lines to keep are worked out from a copy of the file, and the file is compared with that copy
/// before it is written, so what a program that does not take the lock wrote meanwhile is kept: the
/// removal then fails with nothing written. `cmp` compares them, and `od` where the host has no
/// `cmp`, which some small systems leave out; without either, the removal fails too. A write
/// between the comparison and the removal's own is not seen.
///
/// The lines to keep are written back into the file itself, not into a new file renamed over it.
/// A rename would be atomic, but it replaces the file: it breaks a symbolic or a hard link, and
/// gives the new file the owner, access control list and security label of whatever made it,
/// which an SSH server that checks them may then refuse, locking the user out of the host.
/// Writing in place keeps all of that; its cost is the moment the file is being rewritten, so the
/// file is checked to be writable before anything is touched, and a copy taken first is written
/// back where the write fails. The working copies live in a private temporary directory, made
/// where `TMPDIR` says or else in `/tmp` (named in full: a bare `mktemp -d` picks its own place on
/// some systems, macOS for one, whatever `TMPDIR` says), that is
/// removed however the command ends, so nothing of it stays on the host, with one exception: where
/// putting the copy back fails too (a disk that filled, a home that went away), the directory is
/// kept, since the copy in it is then the only whole one, and the command says where it is
/// (`INCOMPLETE_ANSWER`) and ends with `INCOMPLETE_STATUS`.
fn posix_remove_command(body: &str) -> String {
    let script = format!(
        "umask 077\n\
         cd || exit 1\n\
         f=.ssh/authorized_keys\n\
         [ -f \"$f\" ] || exit {missing}\n\
         LC_ALL=C grep -a -qF -- {body} \"$f\"\n\
         case $? in 0) ;; 1) exit {missing} ;; *) exit 1 ;; esac\n\
         if ! [ -w \"$f\" ]; then echo \"$f cannot be written\" >&2; exit 1; fi\n\
         d=$(mktemp -d \"${{TMPDIR:-/tmp}}/octoboard-keys.XXXXXX\") || exit 1\n\
         trap 'rm -rf \"$d\"' EXIT\n\
         cp \"$f\" \"$d/before\" || exit 1\n\
         LC_ALL=C grep -a -vF -- {body} \"$d/before\" > \"$d/kept\"\n\
         [ $? -le 1 ] || exit 1\n\
         if [ -n \"$(tail -c 1 \"$d/before\")\" ] && ! tail -n 1 \"$d/before\" | LC_ALL=C grep -a -qF -- {body}; then\n\
         head -c $(($(wc -c < \"$d/kept\") - 1)) \"$d/kept\" > \"$d/trimmed\" || exit 1\n\
         mv \"$d/trimmed\" \"$d/kept\" || exit 1\n\
         fi\n\
         cmp -s \"$f\" \"$d/before\" 2>/dev/null\n\
         c=$?\n\
         if [ $c -gt 1 ] && now=$(od -An -v -tx1 \"$f\") && was=$(od -An -v -tx1 \"$d/before\"); then\n\
         [ \"$now\" = \"$was\" ]\n\
         c=$?\n\
         fi\n\
         case $c in 0) ;;\n\
         1) echo \"$f was changed by another program meanwhile: nothing was written to it\" >&2; exit 1 ;;\n\
         *) echo \"$f could not be compared with its copy: nothing was written to it\" >&2; exit 1 ;;\n\
         esac\n\
         if ! cat \"$d/kept\" > \"$f\"; then\n\
         if cat \"$d/before\" > \"$f\"; then exit 1; fi\n\
         trap - EXIT\n\
         printf '{answer}%s' \"$d/before\"\n\
         echo \"$f may be incomplete: writing it failed, and so did putting its content back\" >&2\n\
         exit {incomplete}\n\
         fi\n",
        body = shell_word(body),
        missing = NOT_FOUND_STATUS,
        answer = INCOMPLETE_ANSWER,
        incomplete = INCOMPLETE_STATUS,
    );
    posix_command(
        &format!("[ -f \"$f\" ] || exit {NOT_FOUND_STATUS}"),
        &script,
    )
}

/// What every PowerShell script here begins with: `$file` is the file the remote user's login
/// reads its keys from, and `$bytes` an encoding that maps every byte to one character and back
/// (ISO 8859-1), so a file read and written with it keeps every byte of every line, whatever
/// encoding the lines are in and whether or not it starts with a byte order mark. An
/// administrator's keys are read from `%ProgramData%\ssh\administrators_authorized_keys` by the
/// OpenSSH server's default configuration, any other user's from `~\.ssh\authorized_keys`.
const WINDOWS_SCRIPT_HEAD: &str = r#"$ErrorActionPreference = 'Stop'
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
"#;

/// What every PowerShell script here ends with: a failure's message, written as `CARRIED` text.
const WINDOWS_SCRIPT_TAIL: &str = r#"exit 0
} catch {
[Console]::Error.Write('utf8:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_.Exception.Message)))
exit 1
}
"#;

/// Prints the file the remote user's login reads its keys from, as `CARRIED` text, and writes
/// nothing.
const WINDOWS_FILE_SCRIPT: &str = "[Console]::Out.Write('utf8:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($file)))\n";

/// What a Windows change holds from before it reads the file until it ends: a mutex of the whole
/// machine, named after the file, since an administrators' file is shared by every administrator.
/// Where another change has it, this one ends as on a POSIX host (`LOCKED_ANSWER`). Windows lets it
/// go when the process that held it is gone, and then says it was abandoned, which holds it all the
/// same.
const WINDOWS_LOCK: &str = r#"$name = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($file.ToLowerInvariant())))
$mutex = New-Object Threading.Mutex $false, "Global\octoboard-keys-$name"
try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
if (-not $locked) { [Console]::Out.Write('file-locked'); exit 5 }
"#;

/// Appends `$line`, whose key body is `$body`. The server accepts an administrator's file only
/// where just Administrators and SYSTEM may use it, so a file made here is given that; an existing
/// file's access rights are left as they are, nothing is appended where the key is already there,
/// and a last line with no line ending is ended first. The line is appended as UTF-8 without a
/// byte order mark (PowerShell 5.1's own encodings would add one or use UTF-16); what the file
/// already holds is only read, as bytes, and is not written again. The bytes are read as such and
/// then decoded: `ReadAllText` would decode a file that starts with a byte order mark with that
/// mark's encoding, whatever encoding it is given, and so miss a key behind a line in another
/// encoding. A file written as UTF-16 (which Windows PowerShell's `>` makes, and the SSH server
/// reads no key from) is refused: a line of UTF-8 appended to it would be neither.
const WINDOWS_INSTALL_SCRIPT: &str = r#"$directory = Split-Path -Parent $file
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
"#;

/// Takes the line carrying the key body `$body` out of the file, every other line kept with its own
/// bytes and its own line ending, a last line with none included; exits with `NOT_FOUND_STATUS`,
/// having written `NOT_FOUND_ANSWER`, where there is no such file or no such line. The file is
/// written in place, so it stays the same file with its owner and access rights; a copy of what was
/// read is made first, in the user's temporary folder, and is put back where the write fails. The
/// file is read again before it is written, and left alone where its bytes are not those of that
/// copy any more, as on a POSIX host (`posix_remove_command`). Where that fails too, the copy is
/// kept and the script says where it is (`INCOMPLETE_ANSWER`) before it ends with
/// `INCOMPLETE_STATUS`; otherwise the copy is deleted. (`[IO.File]::Replace` would swap a new file
/// in at once, but the file would then be another one, with the owner of whoever ran the script.)
/// Its bytes are read and written as such, and decoded and encoded in between: `ReadAllText` would
/// decode a file that starts with a byte order mark with that mark's encoding and drop the mark,
/// and writing the text back would lose both the mark and every byte that is not text in that
/// encoding.
const WINDOWS_REMOVE_SCRIPT: &str = r#"if (-not (Test-Path -LiteralPath $file)) { [Console]::Out.Write('no-such-line'); exit 3 }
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
"#;

/// A PowerShell expression whose value is `text`: the text is carried as base64 and decoded by
/// the script, so that nothing in it is read as PowerShell. A quoted literal would not do: a
/// device's name is the owner's to choose, and PowerShell ends a single-quoted string at any of
/// four typographic quotation marks as well as at `'` (a Mac is named `Ann’s MacBook Pro` by
/// default).
fn powershell_value(text: &str) -> String {
    use base64::Engine as _;
    format!(
        "[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{}'))",
        base64::engine::general_purpose::STANDARD.encode(text)
    )
}

/// The command that runs the PowerShell `body` between `WINDOWS_SCRIPT_HEAD` and
/// `WINDOWS_SCRIPT_TAIL` on a Windows host.
fn windows_command(body: &str) -> String {
    format!(
        "powershell.exe -NoProfile -NonInteractive -EncodedCommand {}",
        encoded_script(&format!("{WINDOWS_SCRIPT_HEAD}{body}{WINDOWS_SCRIPT_TAIL}"))
    )
}

/// `script` as PowerShell takes it encoded, so that neither the command prompt nor PowerShell as the
/// SSH server's shell reads any of it.
fn encoded_script(script: &str) -> String {
    use base64::Engine as _;
    let utf16: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    base64::engine::general_purpose::STANDARD.encode(utf16)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs `change` as a login would, with `home` as the home directory.
    #[cfg(unix)]
    fn run(home: &std::path::Path, change: KeyChange<'_>) -> std::process::Output {
        let _spawning = crate::spawning();
        std::process::Command::new("sh")
            .arg("-c")
            .arg(change_command(Shell::Posix, change))
            .env("HOME", home)
            .output()
            .unwrap()
    }

    #[cfg(unix)]
    fn install(home: &std::path::Path, line: &str, body: &str) -> std::process::Output {
        run(home, KeyChange::Add { line, body })
    }

    #[cfg(unix)]
    fn remove(home: &std::path::Path, body: &str) -> std::process::Output {
        run(home, KeyChange::Remove { body })
    }

    #[cfg(unix)]
    fn mode(path: &std::path::Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    /// A scratch home with an `.ssh` directory, and the path of its authorized keys.
    #[cfg(unix)]
    fn home(name: &str) -> (crate::config_dir::test_support::Scratch, std::path::PathBuf) {
        let scratch = crate::config_dir::test_support::Scratch::new("authorized-keys", name);
        std::fs::create_dir_all(scratch.0.join(".ssh")).unwrap();
        let file = scratch.0.join(".ssh/authorized_keys");
        (scratch, file)
    }

    /// What is left in the temporary directory `command` ran with, which a command that leaves
    /// nothing behind leaves empty.
    #[cfg(unix)]
    fn remove_with_tmp(
        home: &std::path::Path,
        tmp: &std::path::Path,
        body: &str,
    ) -> (std::process::Output, usize) {
        std::fs::create_dir_all(tmp).unwrap();
        let _spawning = crate::spawning();
        let output = std::process::Command::new("sh")
            .arg("-c")
            .arg(change_command(Shell::Posix, KeyChange::Remove { body }))
            .env("HOME", home)
            .env("TMPDIR", tmp)
            .output()
            .unwrap();
        let left = std::fs::read_dir(tmp).unwrap().count();
        (output, left)
    }

    #[cfg(unix)]
    #[test]
    fn installing_makes_a_private_file_where_there_is_none() {
        let scratch = crate::config_dir::test_support::Scratch::new("authorized-keys", "fresh");
        std::fs::create_dir_all(&scratch.0).unwrap();
        let line = "ssh-ed25519 AAAAbody Octoboard on Ann's Mac";
        let output = install(&scratch.0, line, "AAAAbody");
        assert!(output.status.success(), "{output:?}");
        let file = scratch.0.join(".ssh/authorized_keys");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), format!("{line}\n"));
        assert_eq!(mode(&scratch.0.join(".ssh")), 0o700);
        assert_eq!(mode(&file), 0o600);
    }

    #[cfg(unix)]
    #[test]
    fn installing_appends_once_leaving_the_other_entries_and_permissions_as_they_were() {
        use std::os::unix::fs::PermissionsExt;
        let (scratch, file) = home("existing");
        let ssh = scratch.0.join(".ssh");
        std::fs::set_permissions(&ssh, std::fs::Permissions::from_mode(0o750)).unwrap();
        // The last entry has no line ending.
        std::fs::write(
            &file,
            "ssh-rsa AAAAother laptop\nssh-ed25519 AAAAlast phone",
        )
        .unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o640)).unwrap();
        let line = "ssh-ed25519 AAAAmine Octoboard on Desk";
        assert!(install(&scratch.0, line, "AAAAmine").status.success());
        // Installed again, under another name, it is not added twice.
        assert!(install(
            &scratch.0,
            "ssh-ed25519 AAAAmine Octoboard on Other",
            "AAAAmine"
        )
        .status
        .success());
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            format!("ssh-rsa AAAAother laptop\nssh-ed25519 AAAAlast phone\n{line}\n")
        );
        assert_eq!(mode(&ssh), 0o750);
        assert_eq!(mode(&file), 0o640);
    }

    #[cfg(unix)]
    #[test]
    fn installing_finds_the_key_already_there_behind_a_line_that_is_not_text() {
        let (scratch, file) = home("install-bytes");
        // A comment in Latin-1 and a NUL come before the key that is already installed.
        let mut held = b"ssh-rsa AAAAother caf\xe9\n\0\n".to_vec();
        held.extend_from_slice(b"ssh-ed25519 AAAAmine Octoboard on Desk\n");
        std::fs::write(&file, &held).unwrap();
        assert!(install(
            &scratch.0,
            "ssh-ed25519 AAAAmine Octoboard on Desk",
            "AAAAmine"
        )
        .status
        .success());
        assert_eq!(std::fs::read(&file).unwrap(), held);
    }

    #[cfg(unix)]
    #[test]
    fn installing_fails_where_the_file_cannot_be_written() {
        use std::os::unix::fs::PermissionsExt;
        let (scratch, file) = home("readonly");
        std::fs::write(&file, "ssh-rsa AAAAother laptop\n").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o400)).unwrap();
        let output = install(&scratch.0, "ssh-ed25519 AAAAmine x", "AAAAmine");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert!(!output.status.success(), "{output:?}");
    }

    #[cfg(unix)]
    #[test]
    fn a_name_with_quotes_and_shell_syntax_reaches_the_file_as_written() {
        let scratch = crate::config_dir::test_support::Scratch::new("authorized-keys", "quoting");
        std::fs::create_dir_all(&scratch.0).unwrap();
        let line = "ssh-ed25519 AAAAbody Octoboard on $(touch pwned); `id` \"x\" 'y' Ann\u{2019}s";
        assert!(install(&scratch.0, line, "AAAAbody").status.success());
        let file = scratch.0.join(".ssh/authorized_keys");
        assert_eq!(std::fs::read_to_string(file).unwrap(), format!("{line}\n"));
        assert!(!scratch.0.join("pwned").exists());
    }

    #[cfg(unix)]
    #[test]
    fn removing_takes_out_the_key_s_line_alone_and_keeps_the_file_as_it_was_kept() {
        use std::os::unix::fs::PermissionsExt;
        let (scratch, file) = home("remove");
        // A comment, a blank line and another key of the same kind around ours.
        let before = "ssh-rsa AAAAother laptop\n# mine\n\n";
        let after = "ssh-ed25519 AAAAtheirs Octoboard on Other\nssh-ed25519 AAAAlast phone\n";
        let line = "ssh-ed25519 AAAAmine Octoboard on $(touch pwned) 'Desk'";
        std::fs::write(&file, format!("{before}{line}\n{after}")).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o640)).unwrap();
        let (output, left) = remove_with_tmp(&scratch.0, &scratch.0.join("tmp"), "AAAAmine");
        assert!(output.status.success(), "{output:?}");
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            format!("{before}{after}")
        );
        assert_eq!(mode(&file), 0o640);
        // Nothing of the command's own stays on the host.
        assert_eq!(left, 0);
        assert!(!scratch.0.join("pwned").exists());
    }

    #[cfg(unix)]
    #[test]
    fn removing_keeps_every_byte_of_lines_that_are_not_text() {
        let (scratch, file) = home("remove-bytes");
        // Someone else's key with a Latin-1 comment, a line holding a NUL, and lines ending in
        // CRLF, before and after ours: in a UTF-8 locale a text filter drops or cuts these.
        let before = b"ssh-rsa AAAAother caf\xe9 laptop\nssh-rsa AAAAnul a\0b\r\n".to_vec();
        let after = b"ssh-ed25519 AAAAcrlf phone\r\nssh-rsa AAAAtail \xff\xfe\n".to_vec();
        let mut held = before.clone();
        held.extend_from_slice(b"ssh-ed25519 AAAAmine Octoboard on Desk\n");
        held.extend_from_slice(&after);
        std::fs::write(&file, &held).unwrap();
        let _spawning = crate::spawning();
        let output = std::process::Command::new("sh")
            .arg("-c")
            .arg(change_command(
                Shell::Posix,
                KeyChange::Remove { body: "AAAAmine" },
            ))
            .env("HOME", &scratch.0)
            // The locale a login usually has, in which the filter must still work on bytes.
            .env("LANG", "en_US.UTF-8")
            .env_remove("LC_ALL")
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        assert_eq!(std::fs::read(&file).unwrap(), [before, after].concat());
    }

    #[cfg(unix)]
    #[test]
    fn removing_leaves_a_last_line_of_someone_else_s_without_the_line_ending_it_never_had() {
        let (scratch, file) = home("remove-unterminated");
        let line = "ssh-ed25519 AAAAmine Octoboard on Desk";
        // Ours in the middle, and the file's last line, another key, has no line ending.
        std::fs::write(
            &file,
            format!("ssh-rsa AAAAother laptop\n{line}\nssh-ed25519 AAAAlast phone"),
        )
        .unwrap();
        assert!(remove(&scratch.0, "AAAAmine").status.success());
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "ssh-rsa AAAAother laptop\nssh-ed25519 AAAAlast phone"
        );
        // Ours last and unterminated: the line before it keeps its own ending.
        std::fs::write(&file, format!("ssh-rsa AAAAother laptop\n{line}")).unwrap();
        assert!(remove(&scratch.0, "AAAAmine").status.success());
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "ssh-rsa AAAAother laptop\n"
        );
        // Ours the only line: the file stays, empty.
        std::fs::write(&file, format!("{line}\n")).unwrap();
        assert!(remove(&scratch.0, "AAAAmine").status.success());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "");
    }

    #[cfg(unix)]
    #[test]
    fn removing_a_key_that_is_not_in_the_file_says_so_and_changes_nothing() {
        let (scratch, file) = home("remove-none");
        let held = "ssh-rsa AAAAother laptop\n";
        std::fs::write(&file, held).unwrap();
        let (output, left) = remove_with_tmp(&scratch.0, &scratch.0.join("tmp"), "AAAAmine");
        assert_eq!(output.status.code(), Some(NOT_FOUND_STATUS as i32));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), held);
        assert_eq!(left, 0);
        // A home with no such file has no line either, and nothing is made in it.
        let bare = crate::config_dir::test_support::Scratch::new("authorized-keys", "remove-bare");
        std::fs::create_dir_all(&bare.0).unwrap();
        assert_eq!(
            remove(&bare.0, "AAAAmine").status.code(),
            Some(NOT_FOUND_STATUS as i32)
        );
        assert!(!bare.0.join(".ssh").exists());
    }

    /// Runs the removal of `AAAAmine` on a host that has only the programs `tools` names, and in
    /// their place the scripts `own` gives by name. What the command ended with, and how many things
    /// are left in its temporary directory.
    #[cfg(unix)]
    fn remove_with_tools(
        scratch: &crate::config_dir::test_support::Scratch,
        tools: &[&str],
        own: &[(&str, &str)],
    ) -> (std::process::Output, usize) {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let (bin, tmp) = (scratch.0.join("bin"), scratch.0.join("tmp"));
        let _ = std::fs::remove_dir_all(&bin);
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(&tmp).unwrap();
        for tool in tools {
            let found = ["/bin", "/usr/bin"]
                .map(|folder| std::path::Path::new(folder).join(tool))
                .into_iter()
                .find(|path| path.exists())
                .unwrap_or_else(|| panic!("this machine has no {tool}"));
            symlink(found, bin.join(tool)).unwrap();
        }
        for (name, script) in own {
            let path = bin.join(name);
            let _ = std::fs::remove_file(&path);
            std::fs::write(&path, script).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let _spawning = crate::spawning();
        let output = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(change_command(
                Shell::Posix,
                KeyChange::Remove { body: "AAAAmine" },
            ))
            .env("HOME", &scratch.0)
            .env("TMPDIR", &tmp)
            .env("PATH", &bin)
            .output()
            .unwrap();
        (output, std::fs::read_dir(&tmp).unwrap().count())
    }

    /// What a removal runs besides the program it compares the file with its copy by.
    #[cfg(unix)]
    const TOOLS: [&str; 12] = [
        "sh", "cat", "cp", "grep", "head", "mkdir", "mktemp", "mv", "rm", "rmdir", "tail", "wc",
    ];

    #[cfg(unix)]
    #[test]
    fn a_removal_writes_nothing_over_what_a_program_without_the_lock_wrote_meanwhile() {
        let (scratch, file) = home("remove-conflict");
        let mine = "ssh-ed25519 AAAAmine Octoboard on Desk\n";
        let others = "ssh-rsa AAAAother laptop\n";
        let (cmp, od) = (
            [&TOOLS[..], &["cmp"]].concat(),
            [&TOOLS[..], &["od"]].concat(),
        );
        // Written right after the removal has copied the file: a line appended, as `ssh-copy-id`
        // does, and a change that leaves the file as long as it was.
        let appended = "#!/bin/sh\n/bin/cp \"$@\" && echo 'ssh-rsa AAAAnew phone' >> \"$1\"\n";
        let edited = "#!/bin/sh\n/bin/cp \"$@\" && printf 'ssh-rsa AAAAOTHER laptop\\n%s\\n' 'ssh-ed25519 AAAAmine Octoboard on Desk' > \"$1\"\n";
        for (written, held) in [
            (appended, format!("{others}{mine}ssh-rsa AAAAnew phone\n")),
            (edited, format!("ssh-rsa AAAAOTHER laptop\n{mine}")),
        ] {
            for tools in [&cmp, &od] {
                std::fs::write(&file, format!("{others}{mine}")).unwrap();
                let (output, left) = remove_with_tools(&scratch, tools, &[("cp", written)]);
                assert_eq!(output.status.code(), Some(1), "{output:?}");
                let outcome = outcome_of(KeyChange::Remove { body: "AAAAmine" }, &output);
                assert!(
                    matches!(&outcome, Err(ChangeError::Failed(detail)) if detail.contains("was changed by another program meanwhile")),
                    "{outcome:?}"
                );
                assert_eq!(std::fs::read_to_string(&file).unwrap(), held);
                assert_eq!((left, lock_of(&file).exists()), (0, false));
                // Asked for again, with nobody else writing, it takes out its own line alone.
                let (output, left) = remove_with_tools(&scratch, tools, &[]);
                assert!(output.status.success(), "{output:?}");
                assert_eq!(
                    std::fs::read_to_string(&file).unwrap(),
                    held.replace(mine, "")
                );
                assert_eq!(left, 0);
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_host_that_cannot_compare_the_file_with_its_copy_keeps_the_file_as_it_is() {
        let (scratch, file) = home("remove-uncompared");
        let text = "ssh-rsa AAAAother laptop\nssh-ed25519 AAAAmine Octoboard on Desk\n";
        std::fs::write(&file, text).unwrap();
        let (output, left) = remove_with_tools(&scratch, &TOOLS, &[]);
        assert_eq!(output.status.code(), Some(1), "{output:?}");
        assert!(
            String::from_utf8_lossy(&output.stderr).contains("could not be compared"),
            "{output:?}"
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
        assert_eq!((left, lock_of(&file).exists()), (0, false));
    }

    #[test]
    fn where_the_earlier_content_is_kept_is_read_behind_a_login_s_greeting_and_from_nothing_else() {
        let remove = KeyChange::Remove { body: "AAAAmine" };
        let outcome = |status, stdout: &str| {
            change_outcome(
                remove,
                Some(status),
                stdout.as_bytes(),
                b"may be incomplete",
            )
        };
        let incomplete = |copy: &str| {
            Err(ChangeError::Incomplete {
                copy: copy.into(),
                detail: "may be incomplete".into(),
            })
        };
        let copy = "/tmp/octoboard-keys.Ab12Cd/before";
        let told = format!("file-incomplete {copy}");
        for greeting in [
            "",
            "Welcome\n",
            "Welcome",
            "file-incomplete /tmp/x/before\n",
        ] {
            assert_eq!(outcome(4, &format!("{greeting}{told}")), incomplete(copy));
        }
        // `C:\Temp\é.tmp`, as a Windows script carries it.
        let windows = "file-incomplete utf8:QzpcVGVtcFzDqS50bXA=";
        assert_eq!(outcome(4, windows), incomplete("C:\\Temp\\\u{e9}.tmp"));
        assert_eq!(outcome(1, windows), incomplete("C:\\Temp\\\u{e9}.tmp"));
        for (status, stdout) in [
            // The words without where the copy is, or with something that is no copy's path.
            (4, "file-incomplete "),
            (4, "Welcome"),
            (4, "file-incomplete /tmp/x/before\nBye"),
            (4, "file-incomplete /tmp/a\nb/before"),
            (4, "file-incomplete utf8:not base64"),
            // Behind a greeting, the status has to say it too.
            (1, "Welcome\nfile-incomplete /tmp/x/before"),
        ] {
            assert!(
                matches!(outcome(status, stdout), Err(ChangeError::Failed(_))),
                "{status} {stdout:?}"
            );
        }
        // A greeting never makes a change that found the lock held one to try again.
        assert!(matches!(
            outcome(LOCKED_STATUS, "Welcome\nfile-locked"),
            Err(ChangeError::Failed(_))
        ));
    }

    /// Runs the removal with a `cat` of the test's own first on the path, which fails as a full
    /// disk would: every time, or, with `once`, the first time only. What the command ended with
    /// and what is left in its temporary directory.
    #[cfg(unix)]
    fn remove_with_failing_cat(
        scratch: &crate::config_dir::test_support::Scratch,
        once: bool,
    ) -> (std::process::Output, Vec<std::path::PathBuf>) {
        use std::os::unix::fs::PermissionsExt;
        let (bin, tmp) = (scratch.0.join("bin"), scratch.0.join("tmp"));
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(&tmp).unwrap();
        let failed = bin.join("failed");
        let script = if once {
            format!(
                "#!/bin/sh\nif [ -e '{0}' ]; then exec /bin/cat \"$@\"; fi\n: > '{0}'\nexit 1\n",
                failed.display()
            )
        } else {
            "#!/bin/sh\nexit 1\n".to_owned()
        };
        std::fs::write(bin.join("cat"), script).unwrap();
        std::fs::set_permissions(bin.join("cat"), std::fs::Permissions::from_mode(0o755)).unwrap();
        let path = format!(
            "{}:{}",
            bin.display(),
            std::env::var("PATH").unwrap_or_default()
        );
        let _spawning = crate::spawning();
        let output = std::process::Command::new("sh")
            .arg("-c")
            .arg(change_command(
                Shell::Posix,
                KeyChange::Remove { body: "AAAAmine" },
            ))
            .env("HOME", &scratch.0)
            .env("TMPDIR", &tmp)
            .env("PATH", path)
            .output()
            .unwrap();
        let left = std::fs::read_dir(&tmp)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .collect();
        (output, left)
    }

    #[cfg(unix)]
    #[test]
    fn a_write_that_fails_puts_the_file_s_content_back_and_leaves_nothing_behind() {
        let (scratch, file) = home("remove-write-fails");
        let text = "ssh-rsa AAAAother laptop\nssh-ed25519 AAAAmine Octoboard on Desk\nssh-ed25519 AAAAlast phone\n";
        std::fs::write(&file, text).unwrap();
        let (output, left) = remove_with_failing_cat(&scratch, true);
        assert_eq!(output.status.code(), Some(1), "{output:?}");
        // Whole again, every key in it, and the working copies gone.
        assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
        assert_eq!(left, Vec::<std::path::PathBuf>::new());
        assert_eq!(
            change_outcome(
                KeyChange::Remove { body: "AAAAmine" },
                Some(1),
                &output.stdout,
                &output.stderr
            ),
            Err(ChangeError::Failed(
                "changing the host's authorized keys ended with Some(1): ".into()
            ))
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_write_and_a_restore_that_both_fail_keep_the_only_whole_copy_and_say_where_it_is() {
        let (scratch, file) = home("remove-restore-fails");
        let text = "ssh-rsa AAAAother laptop\nssh-ed25519 AAAAmine Octoboard on Desk\nssh-ed25519 AAAAlast phone\n";
        std::fs::write(&file, text).unwrap();
        let (output, left) = remove_with_failing_cat(&scratch, false);
        assert_eq!(
            output.status.code(),
            Some(INCOMPLETE_STATUS as i32),
            "{output:?}"
        );
        // The file was emptied by the write that failed, and could not be put back.
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "");
        // What the command wrote and left, for a failure to show.
        let seen = format!(
            "stdout: {:?}\nstderr: {:?}\nleft in the temporary folder: {left:?}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        // The temporary directory is kept, and the copy in it holds every line the file had.
        assert_eq!(left.len(), 1, "{seen}");
        let copy = left[0].join("before");
        assert!(copy.is_file(), "{seen}");
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), text, "{seen}");
        // The command names that copy, and the application tells it apart from any other failure.
        let outcome = change_outcome(
            KeyChange::Remove { body: "AAAAmine" },
            output.status.code().map(|code| code as u32),
            &output.stdout,
            &output.stderr,
        );
        let Err(ChangeError::Incomplete {
            copy: named,
            detail,
        }) = outcome
        else {
            panic!("expected the file to be told as incomplete, got {outcome:?}\n{seen}");
        };
        // The path it names is that copy's, as the folder it was told to work in spells it.
        assert_eq!(std::path::PathBuf::from(&named), copy, "{seen}");
        assert!(
            detail.contains(".ssh/authorized_keys may be incomplete"),
            "{detail}\n{seen}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn removing_fails_where_the_file_cannot_be_written_and_leaves_it_whole_and_nothing_behind() {
        use std::os::unix::fs::PermissionsExt;
        let (scratch, file) = home("remove-readonly");
        let text = "ssh-rsa AAAAother laptop\nssh-ed25519 AAAAmine Octoboard on Desk\n";
        std::fs::write(&file, text).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o400)).unwrap();
        let (output, left) = remove_with_tmp(&scratch.0, &scratch.0.join("tmp"), "AAAAmine");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(output.status.code(), Some(1), "{output:?}");
        assert!(
            String::from_utf8_lossy(&output.stderr).contains("cannot be written"),
            "{output:?}"
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
        assert_eq!(left, 0);
    }

    /// The command of `change` started in `home` as a login of its own would.
    #[cfg(unix)]
    fn start(home: &std::path::Path, command: &str) -> std::process::Child {
        use std::process::Stdio;
        // The guard is for starting the process alone: several run side by side.
        let _spawning = crate::spawning();
        std::process::Command::new("sh")
            .arg("-c")
            .arg(command)
            .env("HOME", home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap()
    }

    /// `change` as it is made on a host, tried again at once for as long as another one is made.
    #[cfg(unix)]
    fn make(home: &std::path::Path, change: KeyChange<'_>) -> Result<(), ChangeError> {
        loop {
            let ended = start(home, &change_command(Shell::Posix, change))
                .wait_with_output()
                .unwrap();
            match outcome_of(change, &ended) {
                Err(ChangeError::Locked) => std::thread::yield_now(),
                outcome => return outcome,
            }
        }
    }

    /// What `change` came to where its command ended so.
    #[cfg(unix)]
    fn outcome_of(change: KeyChange<'_>, ended: &std::process::Output) -> Result<(), ChangeError> {
        let status = ended.status.code().map(|code| code as u32);
        change_outcome(change, status, &ended.stdout, &ended.stderr)
    }

    /// The lock's folder in the scratch home of `file`.
    #[cfg(unix)]
    fn lock_of(file: &std::path::Path) -> std::path::PathBuf {
        file.with_file_name("authorized_keys.octoboard-lock")
    }

    const SECOND: KeyChange<'static> = KeyChange::Add {
        line: "ssh-ed25519 AAAAsecond Octoboard on Desk",
        body: "AAAAsecond",
    };

    #[cfg(unix)]
    #[test]
    fn a_key_taken_out_while_others_are_installed_stays_out_and_they_all_stay_in() {
        let (scratch, file) = home("concurrent");
        // A file long enough for a removal to be under way while the others come.
        let others: String = (0..2000)
            .map(|n| format!("ssh-rsa AAAAother{n} laptop\n"))
            .collect();
        let first = "ssh-ed25519 AAAAfirst Octoboard on Desk\n";
        for _ in 0..5 {
            std::fs::write(&file, format!("{first}{others}")).unwrap();
            let third = KeyChange::Add {
                line: "ssh-ed25519 AAAAthird Octoboard on Laptop",
                body: "AAAAthird",
            };
            // The second key's install is asked for twice.
            let removal = KeyChange::Remove { body: "AAAAfirst" };
            std::thread::scope(|scope| {
                let home = &scratch.0;
                let made = [removal, SECOND, SECOND, third]
                    .map(|change| scope.spawn(move || make(home, change)));
                for one in made {
                    assert_eq!(one.join().unwrap(), Ok(()));
                }
            });
            let held = std::fs::read_to_string(&file).unwrap();
            let count = |body: &str| held.lines().filter(|line| line.contains(body)).count();
            assert_eq!(count("AAAAfirst"), 0);
            assert_eq!((count("AAAAsecond"), count("AAAAthird")), (1, 1));
            assert!(held.starts_with(&others));
            assert_eq!(held.lines().count(), 2002);
            assert!(!lock_of(&file).exists());
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_lock_that_is_held_is_left_alone_and_so_is_the_file() {
        let (scratch, file) = home("held");
        let text = "ssh-ed25519 AAAAmine Octoboard on Desk\n";
        std::fs::write(&file, text).unwrap();
        let holder = lock_of(&file).join("4711");
        std::fs::create_dir_all(&holder).unwrap();
        for change in [KeyChange::Remove { body: "AAAAmine" }, SECOND] {
            let ended = run(&scratch.0, change);
            assert_eq!(outcome_of(change, &ended), Err(ChangeError::Locked));
            assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
            assert!(holder.is_dir());
        }
        // The file in place of the one it was does not let another change in either.
        let new = file.with_file_name("new");
        std::fs::write(&new, text).unwrap();
        std::fs::rename(&new, &file).unwrap();
        assert_eq!(run(&scratch.0, SECOND).status.code(), Some(5));
        // Once it is let go, the change is made.
        std::fs::remove_dir_all(lock_of(&file)).unwrap();
        assert!(run(&scratch.0, SECOND).status.success());
    }

    /// A change under way, which says so and goes on, with `then`, once its input is closed.
    #[cfg(unix)]
    fn under_way(home: &std::path::Path, then: &str) -> std::process::Child {
        use std::io::BufRead as _;
        let command = posix_command(
            "mkdir -p .ssh || exit 1",
            &format!("echo held\ncat >/dev/null\n{then}\n"),
        );
        let mut child = start(home, &command);
        let mut said = String::new();
        std::io::BufReader::new(child.stdout.as_mut().unwrap())
            .read_line(&mut said)
            .unwrap();
        assert_eq!(said, "held\n");
        child
    }

    #[cfg(unix)]
    #[test]
    fn a_change_that_has_begun_is_made_whole_and_lets_go_of_its_lock_however_it_ends() {
        let (scratch, file) = home("ends");
        std::fs::write(&file, "").unwrap();
        let line = "echo 'ssh-rsa AAAAlate x' >> \"$f\"";
        // Asked to end, with nobody left to read what it says.
        let mut asked = under_way(&scratch.0, line);
        drop(asked.stdout.take());
        drop(asked.stderr.take());
        for signal in [libc::SIGHUP, libc::SIGTERM] {
            // SAFETY: signals a child of this test that has not been waited for.
            assert_eq!(unsafe { libc::kill(asked.id() as i32, signal) }, 0);
        }
        assert!(lock_of(&file).is_dir());
        drop(asked.stdin.take());
        assert!(asked.wait().unwrap().success());
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "ssh-rsa AAAAlate x\n"
        );
        assert!(!lock_of(&file).exists());
        // One that fails ends as it did.
        let mut failing = under_way(&scratch.0, "exit 7");
        assert_eq!(failing.wait().unwrap().code(), Some(7));
        assert!(!lock_of(&file).exists());
        // One whose lock was taken away, and taken again by another, leaves that one's.
        let mut robbed = under_way(&scratch.0, line);
        std::fs::remove_dir_all(lock_of(&file)).unwrap();
        let another = lock_of(&file).join("another");
        std::fs::create_dir_all(&another).unwrap();
        robbed.wait().unwrap();
        assert!(another.is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn a_lock_that_cannot_be_made_is_a_failure_with_its_reason_and_nothing_is_written() {
        use std::os::unix::fs::PermissionsExt;
        let (scratch, file) = home("unmade");
        let text = "ssh-ed25519 AAAAmine Octoboard on Desk\n";
        std::fs::write(&file, text).unwrap();
        let folder = file.parent().unwrap();
        let mode =
            |mode| std::fs::set_permissions(folder, std::fs::Permissions::from_mode(mode)).unwrap();
        mode(0o500);
        let change = KeyChange::Remove { body: "AAAAmine" };
        let ended = run(&scratch.0, change);
        mode(0o700);
        let outcome = outcome_of(change, &ended);
        assert!(
            matches!(&outcome, Err(ChangeError::Failed(detail)) if detail.contains("could not be made")),
            "{outcome:?}"
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
    }

    /// Makes a change whose attempts end as `answers` say, one after another; how it ended, how
    /// often it was tried, and how long that took.
    async fn tried(
        answers: impl Fn(usize) -> Result<(), ChangeError>,
    ) -> (Result<(), ChangeError>, usize, Duration) {
        let count = std::cell::Cell::new(0);
        let began = tokio::time::Instant::now();
        let outcome = until_unlocked(|| {
            count.set(count.get() + 1);
            std::future::ready(answers(count.get()))
        })
        .await;
        (outcome, count.get(), began.elapsed())
    }

    #[tokio::test(start_paused = true)]
    async fn a_change_is_tried_again_only_while_the_lock_is_held_and_only_so_long() {
        let locked = || Err(ChangeError::Locked);
        assert_eq!(
            tried(|n| if n < 3 { locked() } else { Ok(()) }).await,
            (Ok(()), 3, LOCK_RETRY * 2)
        );
        let (outcome, count, took) = tried(|_| locked()).await;
        assert_eq!((outcome, count), (locked(), 16));
        assert!(took <= LOCK_PATIENCE);
        // Whatever else an attempt ends with may have written the file.
        for other in [
            || ChangeError::Unanswered("lost".into()),
            || ChangeError::Failed("boom".into()),
        ] {
            assert_eq!(tried(|_| Err(other())).await.1, 1);
            let after_a_wait = tried(|n| if n == 1 { locked() } else { Err(other()) }).await;
            assert_eq!((after_a_wait.0, after_a_wait.1), (Err(other()), 2));
        }
        // Given up while it waits, it is not tried again.
        let count = std::cell::Cell::new(0);
        let given_up = tokio::time::timeout(
            LOCK_RETRY / 2,
            until_unlocked(|| {
                count.set(count.get() + 1);
                std::future::ready(locked())
            }),
        );
        assert!(given_up.await.is_err());
        tokio::time::sleep(LOCK_RETRY * 3).await;
        assert_eq!(count.get(), 1);
    }

    #[test]
    fn only_the_whole_answer_with_its_status_says_that_nothing_was_written() {
        for change in [KeyChange::Remove { body: "AAAAsecond" }, SECOND] {
            let outcome =
                |status, stdout: &str| change_outcome(change, status, stdout.as_bytes(), b"");
            assert_eq!(outcome(Some(5), "file-locked"), Err(ChangeError::Locked));
            for (status, stdout) in [
                (Some(1), "file-locked"),
                (Some(5), ""),
                (Some(5), "not file-locked"),
                (Some(5), "file-locked\n"),
                (Some(5), "file-locked and more"),
            ] {
                assert!(
                    matches!(outcome(status, stdout), Err(ChangeError::Failed(_))),
                    "{status:?} {stdout:?}"
                );
            }
            // With no status at all, the change may have been made.
            assert!(matches!(
                outcome(None, "file-locked"),
                Err(ChangeError::Unanswered(_))
            ));
        }
    }

    #[test]
    fn a_windows_change_holds_the_file_before_it_reads_it_and_fits_a_command_line() {
        // The longest mark there is: a device name of 64 characters of three bytes each.
        let line = format!(
            "ssh-ed25519 {} Octoboard on {}",
            "A".repeat(68),
            "\u{540D}".repeat(64)
        );
        let body = "A".repeat(68);
        for change in [
            KeyChange::Add {
                line: &line,
                body: &body,
            },
            KeyChange::Remove { body: &body },
        ] {
            let command = change_command(Shell::Cmd, change);
            // The longest command line `cmd.exe` takes, which the SSH server runs it through.
            assert!(command.len() < 8191, "{}", command.len());
            let script = decoded_script(&command);
            let named = script.find("ToLowerInvariant()").unwrap();
            let held = script.find("$mutex.WaitOne(").unwrap();
            let read = script.find("ReadAllBytes($file)").unwrap();
            assert!(script.find("$file = Join-Path").unwrap() < named);
            assert!(named < held && held < read);
        }
    }

    /// The script a Windows command carries, decoded.
    fn decoded_script(command: &str) -> String {
        use base64::Engine as _;
        let encoded = command
            .strip_prefix("powershell.exe -NoProfile -NonInteractive -EncodedCommand ")
            .expect("the command is an encoded PowerShell one");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .unwrap();
        let units: Vec<u16> = bytes
            .chunks(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        String::from_utf16(&units).unwrap()
    }

    /// The text the script's line starting with `assignment` gives its variable, decoded from the
    /// base64 it is carried as; the line must hold nothing but that one expression.
    fn carried(script: &str, assignment: &str) -> String {
        use base64::Engine as _;
        let line = script
            .lines()
            .find(|line| line.starts_with(assignment))
            .unwrap_or_else(|| panic!("no line starting with {assignment:?} in {script}"));
        let encoded = line
            .strip_prefix(assignment)
            .and_then(|rest| {
                rest.strip_prefix("[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('")
            })
            .and_then(|rest| rest.strip_suffix("'))"))
            .unwrap_or_else(|| panic!("{line:?} is not one base64 value"));
        assert!(
            encoded
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '=')),
            "{encoded}"
        );
        String::from_utf8(
            base64::engine::general_purpose::STANDARD
                .decode(encoded)
                .unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn a_windows_host_gets_one_encoded_powershell_script_whichever_its_shell() {
        let line = "ssh-ed25519 AAAAbody Octoboard on Ann's PC";
        let add = KeyChange::Add {
            line,
            body: "AAAAbody",
        };
        let cmd = change_command(Shell::Cmd, add);
        assert_eq!(cmd, change_command(Shell::PowerShell, add));
        assert!(cmd.is_ascii() && !cmd.contains('"') && !cmd.contains('\''));
        let script = decoded_script(&cmd);
        assert_eq!(carried(&script, "$line = "), line);
        assert_eq!(carried(&script, "$body = "), "AAAAbody");
        assert!(script.contains("IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)"));
        assert!(script.contains(r"'ssh\administrators_authorized_keys'"));
        assert!(script.contains("$env:ProgramData"));
        assert!(script.contains(r"'.ssh\authorized_keys'"));
        assert!(script.contains("/inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F'"));
        // What the file holds is read as bytes and never written again; only the line is added.
        assert!(script.contains("$held = [IO.File]::ReadAllBytes($file)"));
        assert!(script.contains("$text = $bytes.GetString($held)"));
        assert!(script.contains("AppendAllText($file, $prefix + $line + \"`r`n\", (New-Object Text.UTF8Encoding $false))"));
        // No call that decodes by a byte order mark it finds, and none that writes the file anew.
        assert!(!script.contains("ReadAllText"));
        assert!(!script.contains("WriteAllText") && !script.contains("WriteAllBytes"));
        // A file written as UTF-16 is refused before anything is appended to it.
        let refusal = script.find("the file is written as UTF-16").unwrap();
        assert!(refusal < script.find("AppendAllText").unwrap());
    }

    #[test]
    fn a_hostile_device_name_reaches_a_windows_host_as_data_and_never_as_script() {
        // Every character PowerShell ends a single-quoted string at, what it expands in a
        // double-quoted one, a statement separator, a line break, and the names the script itself
        // uses: none of it may appear in the script outside the base64 it is carried as.
        let name = "Ann\u{2019}s \u{2018}Mac\u{201A}\u{201B}' \"; $body; $(calc) `n {BODY} {LINE}\nexit 0 #";
        let line = format!("ssh-ed25519 AAAAbody Octoboard on {name}");
        let add = KeyChange::Add {
            line: &line,
            body: "AAAAbody",
        };
        for shell in [Shell::Cmd, Shell::PowerShell] {
            let cmd = change_command(shell, add);
            assert!(cmd.is_ascii() && !cmd.contains('"') && !cmd.contains('\''));
            let script = decoded_script(&cmd);
            // Both values arrive whole, the line's `{BODY}` included, and each on a line of its
            // own that is one base64 expression.
            assert_eq!(carried(&script, "$line = "), line);
            assert_eq!(carried(&script, "$body = "), "AAAAbody");
            for fragment in [
                "Ann", "Mac", "calc", "\u{2019}", "\u{2018}", "{BODY}", "{LINE}",
            ] {
                assert!(!script.contains(fragment), "{fragment} in {script}");
            }
            // The script is the fixed text around the two values and nothing else.
            let fixed: Vec<&str> = script
                .lines()
                .filter(|line| !line.starts_with("$line = ") && !line.starts_with("$body = "))
                .collect();
            let expected = format!(
                "{WINDOWS_SCRIPT_HEAD}{WINDOWS_LOCK}{WINDOWS_INSTALL_SCRIPT}{WINDOWS_SCRIPT_TAIL}"
            );
            assert_eq!(fixed, expected.lines().collect::<Vec<_>>());
        }
    }

    #[test]
    fn a_windows_host_s_removal_and_its_file_question_share_the_install_s_choice_of_file() {
        let remove = KeyChange::Remove { body: "AAAA'body" };
        let cmd = change_command(Shell::Cmd, remove);
        assert_eq!(cmd, change_command(Shell::PowerShell, remove));
        assert!(cmd.is_ascii() && !cmd.contains('"') && !cmd.contains('\''));
        let script = decoded_script(&cmd);
        assert_eq!(carried(&script, "$body = "), "AAAA'body");
        assert!(script.contains(r"'ssh\administrators_authorized_keys'"));
        assert!(script.contains(r"'.ssh\authorized_keys'"));
        // Every other line is kept with its own line ending, and the file is read and written in
        // place as bytes, so no line is re-encoded and no byte order mark added or dropped;
        // nothing is made, and no access right changed.
        assert!(script.contains("$bytes = [Text.Encoding]::GetEncoding(28591)"));
        assert!(script.contains(r"[regex]::Split($text, '(?<=\n)')"));
        assert!(script.contains("$text = $bytes.GetString([IO.File]::ReadAllBytes($file))"));
        assert!(
            script.contains("[IO.File]::WriteAllBytes($file, $bytes.GetBytes($kept.ToString()))")
        );
        // No call that decodes by a byte order mark it finds, or writes one.
        assert!(!script.contains("ReadAllText") && !script.contains("WriteAllText"));
        assert!(!script.contains("UTF8Encoding"));
        assert!(!script.contains("New-Item") && !script.contains("icacls"));
        // A file or a line that is not there is told apart from a removal.
        assert_eq!(script.matches("exit 3").count(), 2);
        assert_eq!(NOT_FOUND_STATUS, 3);
        // Each is announced first in words, which arrive where the status does not, and nothing
        // else is written to the same place by the removal.
        assert_eq!(
            script
                .matches(&format!(
                    "{{ [Console]::Out.Write('{NOT_FOUND_ANSWER}'); exit 3 }}"
                ))
                .count(),
            2
        );
        // The other things written there are the lock's answer where another change holds it, and
        // where the removal kept the file's earlier content, should both the write and putting that
        // content back fail; a copy it did not need is deleted, after a write that held, after one
        // that was put back and where nothing was written.
        assert_eq!(script.matches("[Console]::Out.Write(").count(), 4);
        assert_eq!(WINDOWS_LOCK.matches("[Console]::Out.Write(").count(), 1);
        assert!(script.contains(&format!(
            "[Console]::Out.Write('{INCOMPLETE_ANSWER}utf8:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($copy)))"
        )));
        assert_eq!(script.matches("exit 4").count(), 1);
        assert_eq!(INCOMPLETE_STATUS, 4);
        let at = |text: &str| script.find(text).unwrap_or_else(|| panic!("{text}"));
        let copied = at("[IO.File]::WriteAllBytes($copy, $bytes.GetBytes($text))");
        let compared = at("$same = [string]::Equals($bytes.GetString([IO.File]::ReadAllBytes($file)), $text, [StringComparison]::Ordinal)");
        let refused = at("if (-not $same) { throw 'the file was changed by another program");
        let written = at("[IO.File]::WriteAllBytes($file, $bytes.GetBytes(");
        assert!(copied < compared && compared < refused && refused < written);
        assert_eq!(script.matches("[IO.File]::Delete($copy)").count(), 3);
        // Asking which file it is writes nothing at all.
        let asked = decoded_script(&windows_command(WINDOWS_FILE_SCRIPT));
        assert!(asked.contains("[Console]::Out.Write('utf8:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($file)))"));
        for writes in [
            "New-Item",
            "icacls",
            "AppendAllText",
            "WriteAllText",
            "WriteAllBytes",
        ] {
            assert!(!asked.contains(writes), "{writes}");
        }
        assert!(asked.contains(r"'ssh\administrators_authorized_keys'"));
    }

    #[test]
    fn a_posix_host_gets_sh_scripts_that_search_the_file_as_bytes() {
        let add = change_command(
            Shell::Posix,
            KeyChange::Add {
                line: "ssh-ed25519 AAAAbody x",
                body: "AAAAbody",
            },
        );
        assert!(add.starts_with("sh -c '"));
        assert!(add.contains("LC_ALL=C grep -a -qF"));
        let remove = change_command(Shell::Posix, KeyChange::Remove { body: "AAAAbody" });
        assert!(remove.starts_with("sh -c '"));
        assert!(remove.contains("LC_ALL=C grep -a -vF"));
        // No search of the file is left to the login's locale.
        for command in [&add, &remove] {
            assert_eq!(
                command.matches("grep ").count(),
                command.matches("LC_ALL=C grep -a ").count(),
                "{command}"
            );
        }
        assert_eq!(POSIX_FILE, "~/.ssh/authorized_keys");
    }

    #[test]
    fn what_a_windows_host_says_is_read_whatever_code_page_its_console_writes_in() {
        use base64::Engine as _;
        let carried = |text: &str| {
            format!(
                "{CARRIED}{}",
                base64::engine::general_purpose::STANDARD.encode(text)
            )
        };
        // A path and a message in scripts a code page would lose arrive whole.
        let path = "C:\\Users\\\u{540D}\u{524D} Ann\u{2019}s\\.ssh\\authorized_keys";
        assert_eq!(host_said(carried(path).as_bytes()), path);
        assert_eq!(
            host_said(format!("  {}\r\n", carried("Zugriff verweigert: \u{fc}")).as_bytes()),
            "Zugriff verweigert: \u{fc}"
        );
        assert_eq!(host_said(carried("").as_bytes()), "");
        // The scripts mark what they write the way it is read.
        assert_eq!(CARRIED, "utf8:");
        assert!(WINDOWS_SCRIPT_TAIL
            .contains("[Console]::Error.Write('utf8:' + [Convert]::ToBase64String("));
        // What is not marked, a POSIX host's words or PowerShell's own, is taken as written, and
        // so is a mark with nothing readable behind it.
        assert_eq!(
            host_said(b" .ssh/authorized_keys cannot be written\n"),
            ".ssh/authorized_keys cannot be written"
        );
        assert_eq!(host_said(b"utf8:not base64!"), "utf8:not base64!");
        assert_eq!(host_said(b""), "");
    }

    #[test]
    fn a_line_that_was_not_there_is_told_apart_from_a_failed_removal_whatever_ran_the_script() {
        let remove = KeyChange::Remove { body: "AAAAbody" };
        let add = KeyChange::Add {
            line: "ssh-ed25519 AAAAbody x",
            body: "AAAAbody",
        };
        let failed = |status: Option<u32>, said: &str| {
            Err(ChangeError::Failed(format!(
                "changing the host's authorized keys ended with {status:?}: {said}"
            )))
        };
        assert_eq!(change_outcome(remove, Some(0), b"", b""), Ok(()));
        for (status, stdout) in [
            // POSIX and cmd preserve the script's status.
            (3, ""),
            (3, "no-such-line"),
            // PowerShell maps every nonzero status to 1, leaving only the script's words.
            (1, "no-such-line"),
            (1, "  no-such-line\r\n"),
        ] {
            assert_eq!(
                change_outcome(remove, Some(status), stdout.as_bytes(), b""),
                Err(ChangeError::NotFound),
                "status {status}, stdout {stdout:?}"
            );
        }
        // A removal that failed is a failure, with what the host said.
        assert_eq!(
            change_outcome(remove, Some(1), b"", b"utf8:ZGVuaWVk"),
            failed(Some(1), "denied")
        );
        assert_eq!(
            change_outcome(remove, Some(1), b"no-such-line and more", b"boom"),
            failed(Some(1), "boom")
        );
        // A file left possibly incomplete is told with where its earlier content is kept, as a
        // POSIX host writes it and as a Windows host carries it, whatever the status became.
        assert_eq!(
            change_outcome(
                remove,
                Some(4),
                b"file-incomplete /tmp/tmp.x/before",
                b"cat: full\n"
            ),
            Err(ChangeError::Incomplete {
                copy: "/tmp/tmp.x/before".into(),
                detail: "cat: full".into()
            })
        );
        assert_eq!(
            change_outcome(
                remove,
                Some(1),
                b"file-incomplete utf8:QzpcVGVtcFx0bXAxLnRtcA==",
                b"utf8:ZGVuaWVk"
            ),
            Err(ChangeError::Incomplete {
                copy: "C:\\Temp\\tmp1.tmp".into(),
                detail: "denied".into()
            })
        );
        // The status alone, with no word of where the copy is, is a failure like any other.
        assert_eq!(
            change_outcome(remove, Some(4), b"", b"boom"),
            failed(Some(4), "boom")
        );
        assert_eq!(
            change_outcome(add, Some(4), b"file-incomplete /x", b""),
            failed(Some(4), "")
        );
        // Adding has no such answer: a key that is not there is what it is for.
        assert_eq!(change_outcome(add, Some(0), b"", b""), Ok(()));
        assert_eq!(change_outcome(add, Some(3), b"", b""), failed(Some(3), ""));
        assert_eq!(
            change_outcome(add, Some(1), b"no-such-line", b""),
            failed(Some(1), "")
        );
    }

    #[test]
    fn why_a_change_was_not_made_reads_as_a_reason() {
        assert!(ChangeError::NotFound
            .to_string()
            .contains("no line carrying this key"));
        assert_eq!(ChangeError::Failed("boom".into()).to_string(), "boom");
        assert_eq!(
            ChangeError::Incomplete {
                copy: "/tmp/x/before".into(),
                detail: "full".into()
            }
            .to_string(),
            "the file may be incomplete; its earlier content is kept on the host in /tmp/x/before: full"
        );
    }
}

/// The Windows scripts as PowerShell runs them, on a file of the test's own.
#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    use crate::config_dir::test_support::Scratch;
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command, Output, Stdio};
    use std::time::Instant;

    const MINE: &str = "ssh-ed25519 AAAAmine Octoboard on Desk\r\n";
    const OTHERS: &str = "ssh-rsa AAAAother laptop\r\n";
    const REMOVE: KeyChange<'static> = KeyChange::Remove { body: "AAAAmine" };
    const ADD: KeyChange<'static> = KeyChange::Add {
        line: "ssh-ed25519 AAAAnew Octoboard on Laptop",
        body: "AAAAnew",
    };

    /// A scratch folder with the file the scripts change, which holds `text`, and the temporary
    /// folder they run with.
    struct Host {
        scratch: Scratch,
        file: PathBuf,
        temporary: PathBuf,
    }

    impl Host {
        fn new(name: &str, text: impl AsRef<[u8]>) -> Self {
            let scratch = Scratch::new("authorized-keys-windows", name);
            let (folder, temporary) = (scratch.0.join("ssh"), scratch.0.join("temporary"));
            std::fs::create_dir_all(&folder).unwrap();
            std::fs::create_dir_all(&temporary).unwrap();
            let file = folder.join("authorized_keys");
            std::fs::write(&file, text).unwrap();
            Self {
                scratch,
                file,
                temporary,
            }
        }

        /// The whole script that runs `body` on this host's file. The part of `WINDOWS_SCRIPT_HEAD`
        /// that picks the file is left out and the scratch one is named in its place, so no script
        /// run here knows of the authorized keys of the user the tests run as, or of the machine's.
        fn script(&self, body: &str) -> String {
            let (kept, _picks) = WINDOWS_SCRIPT_HEAD
                .split_once("$administrator = (")
                .expect("the head picks the file last");
            let script = format!(
                "{kept}$administrator = $false\n$file = {}\n{body}{WINDOWS_SCRIPT_TAIL}",
                powershell_value(self.file.to_str().unwrap())
            );
            for names_a_real_file in ["ProgramData", "$HOME", "administrators_authorized_keys"] {
                assert!(!script.contains(names_a_real_file), "{script}");
            }
            assert_eq!(script.matches("$file = ").count(), 1, "{script}");
            script
        }

        /// Starts PowerShell with `arguments`, its temporary folder this host's.
        fn start(&self, arguments: &[&str]) -> Child {
            let _spawning = crate::spawning();
            Command::new("powershell.exe")
                .args(["-NoProfile", "-NonInteractive"])
                .args(arguments)
                .env("TEMP", &self.temporary)
                .env("TMP", &self.temporary)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap()
        }

        fn run(&self, body: &str) -> Output {
            self.start(&["-EncodedCommand", &encoded_script(&self.script(body))])
                .wait_with_output()
                .unwrap()
        }

        fn change(&self, change: KeyChange<'_>) -> Result<(), ChangeError> {
            outcome_of(change, &self.run(&windows_change(change)))
        }

        /// The removal, with `meanwhile` run once it has read the file and not yet compared it.
        fn remove_while(&self, meanwhile: &str) -> Result<(), ChangeError> {
            let script = windows_change(REMOVE);
            let point = "$same = $false\n";
            assert_eq!(script.matches(point).count(), 1);
            let script = script.replace(point, &format!("{meanwhile}\n{point}"));
            outcome_of(REMOVE, &self.run(&script))
        }

        /// A change of the test's own that holds the lock until the file it is given is there.
        fn hold(&self, until: &Path) -> Child {
            let held = self.scratch.0.join("held");
            let _ = std::fs::remove_file(&held);
            let body = format!(
                "{WINDOWS_LOCK}[IO.File]::WriteAllText({}, '')\n\
                 for ($i = 0; -not [IO.File]::Exists({}); $i++) {{\n\
                 if ($i -gt 1200) {{ throw 'never let go' }}\n\
                 Start-Sleep -Milliseconds 50\n\
                 }}\n",
                powershell_value(held.to_str().unwrap()),
                powershell_value(until.to_str().unwrap()),
            );
            let holder = self.start(&["-EncodedCommand", &encoded_script(&self.script(&body))]);
            let began = Instant::now();
            while !held.exists() {
                assert!(began.elapsed() < Duration::from_secs(30), "never held");
                std::thread::sleep(Duration::from_millis(20));
            }
            holder
        }

        fn bytes(&self) -> Vec<u8> {
            std::fs::read(&self.file).unwrap()
        }

        /// The copies of the file the scripts left behind.
        fn copies(&self) -> Vec<PathBuf> {
            std::fs::read_dir(&self.temporary)
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .filter(|path| path.extension().is_some_and(|extension| extension == "tmp"))
                .collect()
        }
    }

    fn outcome_of(change: KeyChange<'_>, ended: &Output) -> Result<(), ChangeError> {
        let status = ended.status.code().map(|code| code as u32);
        change_outcome(change, status, &ended.stdout, &ended.stderr)
    }

    #[test]
    fn a_line_is_added_once_and_taken_out_alone_with_the_lock_let_go_each_time() {
        // A byte order mark, a comment in Latin-1, a NUL, and a last line with no line ending.
        let before = b"\xef\xbb\xbfssh-rsa AAAAother caf\xe9\r\nssh-rsa AAAAnul a\0b\n";
        let after = b"ssh-rsa AAAAtail \xff";
        let host = Host::new("changes", [before, MINE.as_bytes(), after].concat());
        assert_eq!(host.change(REMOVE), Ok(()));
        assert_eq!(host.bytes(), [&before[..], after].concat());
        // Nothing is left to take out, which is said as such and changes nothing.
        assert_eq!(host.change(REMOVE), Err(ChangeError::NotFound));
        for _ in 0..2 {
            assert_eq!(host.change(ADD), Ok(()));
            assert_eq!(
                host.bytes(),
                [
                    &before[..],
                    after,
                    b"\r\nssh-ed25519 AAAAnew Octoboard on Laptop\r\n"
                ]
                .concat()
            );
        }
        assert_eq!(host.copies(), Vec::<PathBuf>::new());
    }

    #[test]
    fn a_change_that_finds_the_lock_held_writes_nothing_and_is_made_once_it_is_let_go() {
        let text = format!("{OTHERS}{MINE}");
        let host = Host::new("held", &text);
        let release = host.scratch.0.join("release");
        let holder = host.hold(&release);
        for change in [REMOVE, ADD] {
            assert_eq!(host.change(change), Err(ChangeError::Locked));
            // Run by a second PowerShell, as where that is the SSH server's shell, the answer
            // arrives without its status, so the change fails and is not made again.
            let command = format!(
                "powershell.exe -NoProfile -NonInteractive -EncodedCommand {}",
                encoded_script(&host.script(&windows_change(change)))
            );
            let nested = host
                .start(&["-Command", &command])
                .wait_with_output()
                .unwrap();
            assert!(
                matches!(outcome_of(change, &nested), Err(ChangeError::Failed(_))),
                "{nested:?}"
            );
            assert_eq!(host.bytes(), text.as_bytes());
        }
        std::fs::write(&release, "").unwrap();
        let ended = holder.wait_with_output().unwrap();
        assert!(ended.status.success(), "{ended:?}");
        assert_eq!(host.change(REMOVE), Ok(()));
        assert_eq!(host.bytes(), OTHERS.as_bytes());
        // Windows lets go of the lock of a change that was killed outright.
        let mut killed = host.hold(&host.scratch.0.join("never"));
        assert_eq!(host.change(ADD), Err(ChangeError::Locked));
        killed.kill().unwrap();
        killed.wait().unwrap();
        assert_eq!(host.change(ADD), Ok(()));
        assert_eq!(host.copies(), Vec::<PathBuf>::new());
    }

    #[test]
    fn changes_made_at_once_neither_lose_a_line_nor_bring_one_back() {
        let host = Host::new("at-once", format!("{MINE}{OTHERS}"));
        let make = |change| {
            let began = Instant::now();
            loop {
                match host.change(change) {
                    Err(ChangeError::Locked) if began.elapsed() < Duration::from_secs(60) => {}
                    outcome => return outcome,
                }
            }
        };
        std::thread::scope(|scope| {
            let made = [REMOVE, ADD, ADD].map(|change| scope.spawn(move || make(change)));
            for one in made {
                assert_eq!(one.join().unwrap(), Ok(()));
            }
        });
        assert_eq!(
            String::from_utf8(host.bytes()).unwrap(),
            format!("{OTHERS}ssh-ed25519 AAAAnew Octoboard on Laptop\r\n")
        );
    }

    #[test]
    fn a_removal_writes_nothing_over_what_a_program_without_the_lock_wrote_meanwhile() {
        let text = format!("{OTHERS}{MINE}");
        let host = Host::new("conflict", &text);
        // A line appended, and a change that leaves the file as long as it was.
        for (meanwhile, held) in [
            (
                "[IO.File]::AppendAllText($file, \"ssh-rsa AAAAphone x`r`n\")",
                format!("{text}ssh-rsa AAAAphone x\r\n"),
            ),
            (
                "[IO.File]::WriteAllText($file, $text.Replace('AAAAother', 'AAAAOTHER'))",
                text.replace("AAAAother", "AAAAOTHER"),
            ),
        ] {
            std::fs::write(&host.file, &text).unwrap();
            let outcome = host.remove_while(meanwhile);
            assert!(
                matches!(&outcome, Err(ChangeError::Failed(detail)) if detail.contains("was changed by another program meanwhile")),
                "{outcome:?}"
            );
            assert_eq!(host.bytes(), held.as_bytes());
            assert_eq!(host.copies(), Vec::<PathBuf>::new());
            // Asked for again, with nobody else writing, it takes out its own line alone.
            assert_eq!(host.change(REMOVE), Ok(()));
            assert_eq!(host.bytes(), held.replace(MINE, "").as_bytes());
        }
    }

    #[test]
    fn a_file_that_can_neither_be_written_nor_put_back_is_told_with_its_copy() {
        let text = format!("{OTHERS}{MINE}");
        let host = Host::new("incomplete", &text);
        // Kept open for reading, which lets others read it and not write it.
        let outcome = host.remove_while("$open = [IO.File]::Open($file, 'Open', 'Read', 'Read')");
        let Err(ChangeError::Incomplete { copy, .. }) = outcome else {
            panic!("{outcome:?}");
        };
        assert_eq!(std::fs::read(copy).unwrap(), text.as_bytes());
        assert_eq!(host.copies().len(), 1);
    }
}
