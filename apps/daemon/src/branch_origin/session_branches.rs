//! Where the branches a session is responsible for stand in git, read for a handoff package: the
//! worktree each is checked out in, its head, what it has committed against the branch it was cut
//! from, and whether its worktree holds uncommitted changes. Reading only; nothing is checked out,
//! fetched or written. The worktree of named branches can also be read alone ([`worktrees_of`]), as
//! a branch transfer reports it, and the branches a session is responsible for can be read with
//! their worktrees alone ([`responsible_for`]) or by name only ([`names_by_session`], which runs no
//! process), as the MCP tools report them. The tips of named local branches are read with one
//! `git for-each-ref` ([`tips_of`]), and one branch's entry in an answer (its worktree and its
//! status) is [`branch_entry`].
//!
//! What a branch is compared with follows the project pane's Git mode ("Committed changes" in
//! `docs/product/project-pane-git-change-list.md`): any branch but the main working copy's has the
//! main working copy's branch as its base, and the main working copy's own branch has its remote
//! branch, which is the one it tracks when that is a remote-tracking branch, else the branch of
//! its name on a configured remote (`origin`'s preferred). A branch with no base has only its head
//! and worktree read, where the Git mode would list the main working copy's whole history.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use anyhow::Result;
use serde_json::{json, Value};

use super::bound::bound_in;
use super::transfer::branch_name;
use crate::browse::compare;
use crate::git::isolated::IsolatedGit;
use crate::git::run::{arg_from_bytes, GitError, Policy, Runner};
use crate::git::worktrees::{changes, worktrees, Listed, WORKTREE_GIT_LIMITS};
use crate::protocol::{Session, UpstreamInfo};
use crate::state::AppState;
use crate::wire_path;

/// The `git` of these reads: the user's own, as the host tools hand it out, under the plain policy
/// and [`WORKTREE_GIT_LIMITS`].
fn branch_git(state: &AppState) -> Result<Runner> {
    (state.host_tools.get().git)().map(|git| Runner::new(git, Policy::PLAIN, WORKTREE_GIT_LIMITS))
}

/// How many commits and changed files are listed; the totals are always given.
const LISTED_COMMITS: usize = 50;
const LISTED_FILES: usize = 200;

/// Where a branch is checked out.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum Worktree {
    /// No worktree has it checked out.
    #[default]
    NotCheckedOut,
    /// It could not be told, and why.
    Unknown(String),
    /// The worktree that has it checked out is gone from disk, and only git's record is left.
    Gone(PathBuf),
    CheckedOut {
        path: PathBuf,
        /// Whether it has modified or untracked files; `None` when that could not be read.
        uncommitted: Option<bool>,
    },
}

/// One branch and where it stands, as an answer lists it: `worktree` (its path when it has one),
/// `worktree_status` and `uncommitted_changes`.
pub fn branch_entry(branch: &str, worktree: &Worktree) -> Value {
    json!({
        "branch": branch,
        "worktree": worktree_path(worktree),
        "worktree_status": worktree_status(worktree),
        "uncommitted_changes": uncommitted(worktree),
    })
}

/// The worktree a branch is checked out in, when it has one.
fn worktree_path(worktree: &Worktree) -> Option<&PathBuf> {
    match worktree {
        Worktree::CheckedOut { path, .. } | Worktree::Gone(path) => Some(path),
        Worktree::NotCheckedOut | Worktree::Unknown(_) => None,
    }
}

/// How the result says a branch stands: `checked_out`, `gone` (git's record of the worktree is
/// left, the directory is not), `none` (no worktree has it) or `unknown` (it could not be read).
fn worktree_status(worktree: &Worktree) -> &'static str {
    match worktree {
        Worktree::CheckedOut { .. } => "checked_out",
        Worktree::Gone(_) => "gone",
        Worktree::NotCheckedOut => "none",
        Worktree::Unknown(_) => "unknown",
    }
}

/// Whether the branch's worktree holds uncommitted changes; `None` with no worktree or when that
/// could not be read.
fn uncommitted(worktree: &Worktree) -> Option<bool> {
    match worktree {
        Worktree::CheckedOut { uncommitted, .. } => *uncommitted,
        _ => None,
    }
}

/// One branch a session is responsible for, as git has it now.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BranchState {
    pub branch: String,
    pub worktree: Worktree,
    /// The full id of its tip.
    pub head: Option<String>,
    /// The branch it is compared with, and why there is none when it is `None`.
    pub base: Option<String>,
    pub base_note: Option<String>,
    /// Its commits not in the base, newest first, as `(abbreviated id, subject)`.
    pub commits: Vec<(String, String)>,
    pub commit_count: usize,
    /// Its changes since it forked from the base, as `(status letter, path)`.
    pub files: Vec<(char, String)>,
    pub file_count: usize,
    /// What could not be read.
    pub problems: Vec<String>,
}

/// The branches `session` is responsible for, in git's order. Blocking. Runs no `git` when it is
/// responsible for none, which is most sessions.
pub fn of_session(state: &AppState, session: &Session) -> Result<Vec<BranchState>> {
    let bound = bound_in(state, std::slice::from_ref(session))?;
    if bound.is_empty() {
        return Ok(Vec::new());
    }
    let git = branch_git(state)?;
    let mut states = Vec::new();
    for repo in &bound {
        let names: Vec<Vec<u8>> = repo
            .branches
            .iter()
            .map(|branch| wire_path::decode(&branch.branch).unwrap_or_default())
            .collect();
        states.extend(read_branches(&git, &repo.repo, &names));
    }
    Ok(states)
}

/// The names of the branches each of `sessions` is responsible for, by session id; a session
/// responsible for none has no entry. Read from the store and the reflog files only, so it starts
/// no process, and the repositories of the sessions' projects are read once between them.
/// Blocking.
pub fn names_by_session(
    state: &AppState,
    sessions: &[Session],
) -> Result<HashMap<String, Vec<String>>> {
    let mut names: HashMap<String, Vec<String>> = HashMap::new();
    for repo in bound_in(state, sessions)? {
        for branch in repo.branches {
            names
                .entry(branch.session)
                .or_default()
                .push(branch_name(&branch.branch));
        }
    }
    Ok(names)
}

/// A branch a session is responsible for, with the project it is in and where it is checked out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResponsibleBranch {
    pub project: String,
    /// The branch as text.
    pub branch: String,
    /// The branch as a wire path, which names it to [`crate::branch_cleanup`].
    pub wire: String,
    pub worktree: Worktree,
    /// The branch it was created from, as text; `None` when it was created from something that is
    /// no local branch.
    pub target_branch: Option<String>,
    /// The commit it was created at.
    pub fork_point: String,
    /// When its session became responsible for it, in milliseconds since the epoch.
    pub since: i64,
}

/// The branches `session` is responsible for with their worktrees, in the store's order. Blocking.
/// Runs no `git` when it is responsible for none; the worktrees are as [`worktrees_of`] reads them.
pub fn responsible_for(state: &AppState, session: &Session) -> Result<Vec<ResponsibleBranch>> {
    let mut responsible = Vec::new();
    for repo in bound_in(state, std::slice::from_ref(session))? {
        let wires: Vec<String> = repo
            .branches
            .iter()
            .map(|branch| branch.branch.clone())
            .collect();
        let worktrees = worktrees_of(state, &repo.repo, &wires);
        responsible.extend(repo.branches.into_iter().zip(worktrees).map(
            |(bound, (_, branch, worktree))| ResponsibleBranch {
                project: bound.project,
                branch,
                wire: bound.branch,
                worktree,
                target_branch: bound.target_branch.as_deref().map(branch_name),
                fork_point: bound.birth_commit,
                since: bound.since,
            },
        ));
    }
    Ok(responsible)
}

/// The object id at the tip of each of `branches` (wire paths) that exists as a local branch of the
/// repository `repo`, by branch; one that does not exist is left out. Read with one
/// `git for-each-ref` of `refs/heads/` and matched on the exact reference name, so a revision
/// expression (`main~1`, `main@{1}`) names no branch; asked of `git`, since a reftable repository
/// keeps its references where no file can be read. Blocking.
pub fn tips_of(
    state: &AppState,
    repo: &Path,
    branches: &[String],
) -> Result<HashMap<String, String>> {
    local_tips(&branch_git(state)?, repo, None, |name| {
        branches.iter().any(|branch| branch == name)
    })
}

/// Read local tips, optionally limiting the listing to branches missing a known commit.
pub(super) fn local_tips(
    git: &Runner,
    repo: &Path,
    missing: Option<&str>,
    include: impl Fn(&str) -> bool,
) -> Result<HashMap<String, String>> {
    let mut args = vec!["for-each-ref", "--format=%(refname) %(objectname)"];
    if let Some(commit) = missing {
        args.extend(["--no-contains", commit]);
    }
    args.push("refs/heads/");
    let mut command = git.command(
        crate::git::run::Access::Read,
        crate::git::run::WorkDir::At(repo),
        args,
    );
    command.env("GIT_NO_LAZY_FETCH", "1");
    let stdout = git
        .run(&mut command)
        .map_err(|err| anyhow::Error::new(err).context("listing the local branches"))?;
    let mut tips = HashMap::new();
    // A reference name holds no space or newline, so each line is a name and an object id.
    for line in stdout.split(|&b| b == b'\n') {
        let Some(at) = line.iter().rposition(|&b| b == b' ') else {
            continue;
        };
        let Some(name) = line[..at].strip_prefix(b"refs/heads/") else {
            continue;
        };
        let wire = wire_path::encode(name);
        if include(&wire) {
            tips.insert(wire, String::from_utf8_lossy(&line[at + 1..]).into_owned());
        }
    }
    Ok(tips)
}

/// Where each of `branches` (wire paths) of the repository `repo` is checked out, and whether that
/// worktree holds uncommitted changes, in the order given: the worktrees are listed once and only
/// the checked-out ones are asked for their changes. Each entry holds the branch's wire path as
/// given, its name as text and its worktree, so that a caller finds a branch again by its wire path
/// without keeping a second list in step. Blocking. When `git` cannot be run, or the worktrees
/// cannot be listed, every branch is [`Worktree::Unknown`]; a failure to run `git` is logged.
pub fn worktrees_of(
    state: &AppState,
    repo: &Path,
    branches: &[String],
) -> Vec<(String, String, Worktree)> {
    let unknown = |reason: String| {
        branches
            .iter()
            .map(|wire| {
                (
                    wire.clone(),
                    branch_name(wire),
                    Worktree::Unknown(reason.clone()),
                )
            })
            .collect()
    };
    let git = match branch_git(state) {
        Ok(git) => git,
        Err(err) => {
            tracing::warn!(%err, "reading the worktrees of branches failed");
            return unknown(format!("{err:#}"));
        }
    };
    let listed = match worktrees(&git, repo) {
        Ok(listed) => listed,
        Err(detail) => return unknown(format!("the worktrees could not be listed: {detail}")),
    };
    branches
        .iter()
        .map(|wire| {
            let name = wire_path::decode(wire).unwrap_or_default();
            let worktree = worktree_of(&git, &listed, &name).0;
            (
                wire.clone(),
                String::from_utf8_lossy(&name).into_owned(),
                worktree,
            )
        })
        .collect()
}

/// Where the branch `name` is checked out among `listed`, and why its changes could not be read
/// when they could not.
fn worktree_of(git: &Runner, listed: &[Listed], name: &[u8]) -> (Worktree, Option<String>) {
    let Some(worktree) = listed
        .iter()
        .find(|worktree| worktree.branch.as_deref() == Some(name))
    else {
        return (Worktree::NotCheckedOut, None);
    };
    if worktree.prunable {
        return (Worktree::Gone(worktree.root.clone()), None);
    }
    let (uncommitted, problem) = match changes(git, &worktree.root) {
        Ok(uncommitted) => (Some(uncommitted), None),
        Err(detail) => (
            None,
            Some(format!(
                "its worktree's changes could not be read: {detail}"
            )),
        ),
    };
    (
        Worktree::CheckedOut {
            path: worktree.root.clone(),
            uncommitted,
        },
        problem,
    )
}

/// Reads each of `names`, branches of `repo`, against one listing of its worktrees.
fn read_branches(git: &Runner, repo: &Path, names: &[Vec<u8>]) -> Vec<BranchState> {
    let listed = worktrees(git, repo);
    let main_branch = listed
        .as_ref()
        .ok()
        .and_then(|listed| listed.iter().find(|worktree| worktree.main))
        .and_then(|main| main.branch.clone());
    // Only the main working copy's own branch needs its remote branch looked up.
    let upstream = match &main_branch {
        Some(main) if names.contains(main) => main_upstream(git, repo, main),
        _ => Ok(None),
    };
    names
        .iter()
        .map(|name| match &listed {
            Ok(listed) => read_branch(git, repo, listed, name, &upstream),
            Err(detail) => BranchState {
                branch: String::from_utf8_lossy(name).into_owned(),
                worktree: Worktree::Unknown(format!("the worktrees could not be listed: {detail}")),
                ..BranchState::default()
            },
        })
        .collect()
}

/// The remote branch of the main working copy's branch `main`: the one it tracks, else the one of
/// its name on a remote. The remote default branch the Git mode falls back to is not looked for.
fn main_upstream(git: &Runner, repo: &Path, main: &[u8]) -> Result<Option<UpstreamInfo>, String> {
    let list = compare::branches_in(
        &IsolatedGit::of(git.git().clone()),
        repo,
        repo,
        false,
        &AtomicBool::new(false),
    )
    .map_err(|err| format!("{err:#}"))?;
    if !list.complete || !list.upstreams_complete {
        return Err("the repository's branch list was cut short".to_owned());
    }
    let wire = wire_path::encode(main);
    Ok(list
        .branches
        .into_iter()
        .find(|branch| branch.name == wire)
        .and_then(|branch| branch.upstream))
}

fn read_branch(
    git: &Runner,
    repo: &Path,
    listed: &[Listed],
    name: &[u8],
    upstream: &Result<Option<UpstreamInfo>, String>,
) -> BranchState {
    let mut state = BranchState {
        branch: String::from_utf8_lossy(name).into_owned(),
        ..BranchState::default()
    };
    let reference = [b"refs/heads/", name].concat();
    let reference_arg = arg_from_bytes(&reference);
    match text(
        git,
        repo,
        &[
            OsStr::new("rev-parse"),
            OsStr::new("--verify"),
            &reference_arg,
        ],
    ) {
        Ok(head) => state.head = Some(head),
        Err(detail) => {
            state.worktree = Worktree::Unknown(format!("its head could not be read: {detail}"));
            return state;
        }
    }
    let (worktree, problem) = worktree_of(git, listed, name);
    state.worktree = worktree;
    state.problems.extend(problem);

    let main_branch = listed
        .iter()
        .find(|worktree| worktree.main)
        .and_then(|main| main.branch.as_deref());
    let base = match (main_branch, upstream) {
        (Some(main), _) if main != name => Ok([b"refs/heads/", main].concat()),
        (Some(_), Ok(Some(upstream))) => Ok([
            b"refs/remotes/".as_slice(),
            &wire_path::decode(&upstream.name).unwrap_or_default(),
        ]
        .concat()),
        (Some(_), Ok(None)) => {
            Err("it is the main working copy's branch and has no remote branch".to_owned())
        }
        (Some(_), Err(detail)) => Err(format!(
            "its remote branch could not be looked up: {detail}"
        )),
        (None, _) => Err("the main working copy has no branch checked out".to_owned()),
    };
    let base = match base {
        Ok(base) => base,
        Err(note) => {
            state.base_note = Some(note);
            return state;
        }
    };
    state.base = Some(shortened(&base));
    compare(git, repo, &mut state, &base, &reference);
    state
}

/// A reference without its `refs/heads/` or `refs/remotes/` prefix.
fn shortened(reference: &[u8]) -> String {
    let name = ["refs/heads/", "refs/remotes/"]
        .iter()
        .find_map(|prefix| reference.strip_prefix(prefix.as_bytes()))
        .unwrap_or(reference);
    String::from_utf8_lossy(name).into_owned()
}

/// Fills in the commits and changed files of `branch` against `base`: what it has done since the
/// two forked, as `git diff base...branch` takes it.
fn compare(git: &Runner, repo: &Path, state: &mut BranchState, base: &[u8], branch: &[u8]) {
    let range = arg_from_bytes(&[base, b"..", branch].concat());
    let count = text(
        git,
        repo,
        &[
            OsStr::new("rev-list"),
            OsStr::new("--count"),
            &range,
            OsStr::new("--"),
        ],
    );
    match count.map(|count| count.parse::<usize>()) {
        Ok(Ok(count)) => state.commit_count = count,
        Ok(Err(_)) | Err(_) => {
            state
                .problems
                .push("its commits could not be counted".to_owned());
            return;
        }
    }
    let limit = format!("-n{LISTED_COMMITS}");
    match git.read(
        repo,
        &[
            OsStr::new("log"),
            OsStr::new("--no-show-signature"),
            OsStr::new("--format=%h%x09%s"),
            OsStr::new(&limit),
            &range,
            OsStr::new("--"),
        ],
    ) {
        Ok(stdout) => {
            state.commits = String::from_utf8_lossy(&stdout)
                .lines()
                .filter_map(|line| line.split_once('\t'))
                .map(|(id, subject)| (id.to_owned(), subject.to_owned()))
                .collect();
        }
        Err(detail) => state
            .problems
            .push(format!("its commits could not be listed: {detail}")),
    }
    let triple = arg_from_bytes(&[base, b"...", branch].concat());
    match git.read(
        repo,
        &[
            OsStr::new("diff"),
            OsStr::new("--no-ext-diff"),
            OsStr::new("--no-renames"),
            OsStr::new("--ignore-submodules=all"),
            OsStr::new("--name-status"),
            OsStr::new("-z"),
            &triple,
            OsStr::new("--"),
        ],
    ) {
        Ok(stdout) => {
            let mut fields = stdout
                .split(|&byte| byte == 0)
                .filter(|field| !field.is_empty());
            while let (Some(status), Some(path)) = (fields.next(), fields.next()) {
                state.file_count += 1;
                if state.files.len() < LISTED_FILES {
                    let letter = status.first().map_or('?', |&byte| char::from(byte));
                    state
                        .files
                        .push((letter, String::from_utf8_lossy(path).into_owned()));
                }
            }
        }
        Err(detail) => state
            .problems
            .push(format!("its changed files could not be listed: {detail}")),
    }
}

/// The trimmed text a read prints.
fn text(git: &Runner, repo: &Path, args: &[&OsStr]) -> Result<String, GitError> {
    let stdout = git.read(repo, args)?;
    Ok(String::from_utf8_lossy(&stdout).trim().to_owned())
}
