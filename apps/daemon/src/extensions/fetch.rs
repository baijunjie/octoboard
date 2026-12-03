//! Fetching a marketplace or a plugin from a git repository: a clone into a directory of the
//! library's own, by the user's `git` with their credentials, never by an agent's plugin command.
//! The clone's `.git` is removed once its commit is read, so what is kept is the files alone.

use std::ffi::OsStr;
use std::path::Path;
use std::time::Duration;

use anyhow::Result;

use crate::git::run::{Access, GitError, Limits, Policy, Runner, UserGit, WorkDir};
use crate::protocol::{error_code, CodedError};

/// How long a clone may run: a marketplace or a plugin is small, but a slow connection is not
/// refused for it.
const CLONE_LIMITS: Limits = Limits::deadline(Duration::from_secs(5 * 60));

/// How long reading a local repository's commit may run.
const READ_LIMITS: Limits = Limits::deadline(Duration::from_secs(10));

/// The `git` of the extension library's fetches: the user's own, under the plain policy.
pub fn runner(git: UserGit) -> Runner {
    Runner::new(git, Policy::PLAIN, CLONE_LIMITS)
}

/// Clones `url` into `into` (which must not exist), at `reference` (a branch or tag) or `sha`
/// where given, reads the commit checked out, removes the clone's `.git` and returns the commit.
/// Refused with `extension_marketplace_fetch_failed`, naming `url`, where `git` fails or `sha` is
/// no commit id ([`is_commit_id`]); `into` is then removed.
pub fn clone(
    git: &Runner,
    url: &str,
    reference: Option<&str>,
    sha: Option<&str>,
    into: &Path,
) -> Result<String> {
    let result = clone_inner(git, url, reference, sha, into);
    if result.is_err() {
        let _ = std::fs::remove_dir_all(into);
    }
    result
}

fn clone_inner(
    git: &Runner,
    url: &str,
    reference: Option<&str>,
    sha: Option<&str>,
    into: &Path,
) -> Result<String> {
    let failed = |err: GitError| fetch_failed(url, &err.to_string());
    if let Some(sha) = sha.filter(|sha| !is_commit_id(sha)) {
        return Err(fetch_failed(url, &format!("`{sha}` is no commit id")));
    }
    let ssh = git.git().ssh_configuration(Path::new("/"));
    let mut args: Vec<&OsStr> = vec![OsStr::new("clone"), OsStr::new("--quiet")];
    // A commit asked for by its sha may lie anywhere in the history, so only a clone without one
    // is shallow.
    if sha.is_none() {
        args.extend([OsStr::new("--depth"), OsStr::new("1")]);
    }
    if let Some(reference) = reference {
        args.extend([OsStr::new("--branch"), OsStr::new(reference)]);
    }
    args.extend([OsStr::new("--"), OsStr::new(url), into.as_os_str()]);
    git.run(&mut git.remote_command(Access::Write, WorkDir::Inherited, args, &ssh))
        .map_err(failed)?;
    if let Some(sha) = sha {
        git.write(into, ["checkout", "--quiet", "--detach", sha, "--"])
            .map_err(failed)?;
    }
    let commit = head_commit(&git.with_limits(READ_LIMITS), into)
        .ok_or_else(|| fetch_failed(url, "the clone has no commit checked out"))?;
    std::fs::remove_dir_all(into.join(".git"))
        .map_err(|err| fetch_failed(url, &format!("removing the clone's .git: {err}")))?;
    Ok(commit)
}

/// The commit checked out in the git repository whose top is `dir`, where it is one. A folder
/// that only lies inside a repository has none: the commit would be the enclosing one's.
pub fn head_commit(git: &Runner, dir: &Path) -> Option<String> {
    if std::fs::symlink_metadata(dir.join(".git")).is_err() {
        return None;
    }
    let stdout = git
        .with_limits(READ_LIMITS)
        .read(dir, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
        .ok()?;
    let commit = String::from_utf8_lossy(&stdout).trim().to_string();
    is_commit_id(&commit).then_some(commit)
}

/// Whether `text` is a commit id, whole or abbreviated: 7 to 64 hexadecimal digits. Nothing else
/// is handed to `git checkout` as a commit, which would read a word starting with `-` as an option
/// and a branch or tag name as what it names.
pub fn is_commit_id(text: &str) -> bool {
    (7..=64).contains(&text.len()) && text.chars().all(|c| c.is_ascii_hexdigit())
}

/// The version a commit gives a package whose manifest states none: its first 12 hex digits.
pub fn commit_version(commit: &str) -> String {
    commit.chars().take(12).collect()
}

/// `extension_marketplace_fetch_failed` for `source`, with `git`'s own `detail`.
pub fn fetch_failed(source: &str, detail: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::EXTENSION_MARKETPLACE_FETCH_FAILED,
        format!("`{source}` could not be fetched: {detail}"),
        &[("source", source), ("detail", detail)],
    )
}

#[cfg(test)]
mod tests;
