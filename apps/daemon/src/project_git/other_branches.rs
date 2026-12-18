//! The automatic pull of a repository's local branches other than the one checked out in the
//! project's own directory: each branch behind its upstream with no commits of its own is
//! fast-forwarded, under the same rule as the project's branch (see "Automatically pulling
//! repositories" in `docs/product/project-git-status.md`). A branch checked out in another worktree
//! is fast-forwarded there with `git merge --ff-only`, so its working tree moves with it; a branch
//! checked out nowhere has only its ref moved. A branch checked out in another project's directory
//! is left to that project's own check, which pulls it under that project's claim.
//!
//! Everything here is silent: a branch `git` refuses to fast-forward, or a remote that cannot be
//! fetched, is logged and passed over, since the badge describes the project's own branch alone.

use std::collections::BTreeSet;
use std::path::Path;

use crate::git::env::SshConfiguration;
use crate::git::repo_files::repository_of;
use crate::git::run::{Runner, WorkDir};
use crate::hostfs::identity::{DirectoryIdentities, Resolved};
use crate::project_git::projects_in_repository;
use crate::state::AppState;

/// Whether the remotes of the other branches' upstreams are fetched before they are pulled.
#[derive(Clone, Debug)]
pub(crate) enum Fetch {
    /// No fetch: the remote refs fetched earlier are used as they are.
    No,
    /// Every remote of an upstream but the one named, which the check has fetched already.
    OthersThan(Option<String>),
}

/// One local branch as `for-each-ref` lists it with [`LIST_ARGS`].
#[derive(Debug, PartialEq, Eq)]
struct Branch {
    /// The full ref, `refs/heads/<name>`.
    refname: String,
    /// Whether it is the branch checked out in the directory the list was read in.
    here: bool,
    /// The upstream's full ref, empty when there is none.
    upstream: String,
    /// The upstream's remote, `.` for a local upstream, empty when there is none.
    remote: String,
    /// `%(upstream:track,nobracket)`: `behind 2`, `ahead 1, behind 2`, `gone` or empty. Printed
    /// untranslated: `for-each-ref` uses git's porcelain messages for it whatever the locale.
    track: String,
    /// The worktree it is checked out in, empty when none.
    worktree: String,
}

impl Branch {
    /// The same rule as the project's own branch: an upstream, behind it, no commits of its own.
    fn pullable(&self) -> bool {
        !self.upstream.is_empty() && self.track.starts_with("behind ")
    }
}

const LIST_ARGS: &[&str] = &[
    "for-each-ref",
    "--format=%(refname)%00%(HEAD)%00%(upstream)%00%(upstream:remotename)%00%(upstream:track,nobracket)%00%(worktreepath)",
    "refs/heads",
];

/// Parses [`LIST_ARGS`]'s output; a line of another shape is skipped.
fn parse_branches(output: &str) -> Vec<Branch> {
    output
        .lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.split('\0').collect();
            let [refname, head, upstream, remote, track, worktree] = fields.as_slice() else {
                return None;
            };
            Some(Branch {
                refname: refname.to_string(),
                here: *head == "*",
                upstream: upstream.to_string(),
                remote: remote.to_string(),
                track: track.to_string(),
                worktree: worktree.to_string(),
            })
        })
        .collect()
}

fn list_branches(git: &Runner, path: &Path) -> Vec<Branch> {
    match git.read(path, LIST_ARGS) {
        Ok(out) => parse_branches(&String::from_utf8_lossy(&out)),
        Err(err) => {
            tracing::debug!(%err, "listing the local branches failed");
            Vec::new()
        }
    }
}

/// The remotes the other branches' upstreams live on that the check has not fetched already
/// (`fetched`), each once; a local upstream (`.`) has nothing to fetch.
fn remotes_to_fetch(branches: &[Branch], fetched: Option<&str>) -> BTreeSet<String> {
    branches
        .iter()
        .filter(|b| !b.here && !b.remote.is_empty() && b.remote != ".")
        .map(|b| b.remote.clone())
        .filter(|remote| Some(remote.as_str()) != fetched)
        .collect()
}

/// The directories of the stored projects in the repository at `path`, its own included. A store
/// that cannot be read yields none, which leaves every worktree to this pass.
fn project_directories(state: &AppState, path: &Path) -> DirectoryIdentities {
    let projects = repository_of(path)
        .and_then(|repository| projects_in_repository(state, &repository).ok())
        .unwrap_or_default();
    DirectoryIdentities::from_paths(projects.iter().map(|project| project.path.as_str()))
}

/// Fast-forwards every pullable local branch of the repository at `path` but the one checked out
/// there and those checked out in another project's directory. `fetch` says whether the remotes
/// of their upstreams are fetched first. `ssh` is the repository's `core.sshCommand` reading, for
/// the fetches and for a fast-forward that may fetch objects in a partial clone.
pub(crate) fn fast_forward_other_branches(
    state: &AppState,
    git: &Runner,
    path: &Path,
    ssh: &SshConfiguration,
    fetch: Fetch,
) {
    if let Fetch::OthersThan(fetched) = fetch {
        for remote in remotes_to_fetch(&list_branches(git, path), fetched.as_deref()) {
            // `--no-write-fetch-head` keeps the check's own `FETCH_HEAD`.
            let args = ["fetch", "--quiet", "--no-write-fetch-head", remote.as_str()];
            if let Err(err) = git.write_remote(WorkDir::At(path), args, ssh) {
                tracing::debug!(%err, %remote, "fetching another branch's remote failed");
            }
        }
    }
    // Resolving every stored project's directory is only worth it once a worktree is to be moved.
    let mut projects = None;
    for branch in list_branches(git, path) {
        if branch.here || !branch.pullable() {
            continue;
        }
        let result = if branch.worktree.is_empty() {
            move_ref(git, path, &branch)
        } else {
            let worktree = Path::new(&branch.worktree);
            let projects = projects.get_or_insert_with(|| project_directories(state, path));
            if projects.contains_resolved(&Resolved::of(worktree)) {
                continue;
            }
            fast_forward_worktree(git, worktree, &branch, ssh)
        };
        if let Err(err) = result {
            tracing::debug!(%err, refname = %branch.refname, "fast-forwarding a branch failed");
        }
    }
}

/// Moves a branch checked out nowhere onto its upstream. A refspec without `+` lets `git` take
/// only a fast-forward, and `git fetch` refuses a branch checked out in any worktree, so a branch
/// checked out since the list was read is left alone. `--no-write-fetch-head` keeps the check's
/// own `FETCH_HEAD`.
fn move_ref(git: &Runner, path: &Path, branch: &Branch) -> Result<(), String> {
    let refspec = format!("{}:{}", branch.upstream, branch.refname);
    git.write(
        path,
        [
            "fetch",
            "--quiet",
            "--no-write-fetch-head",
            ".",
            refspec.as_str(),
        ],
    )
    .map(drop)
    .map_err(|err| err.to_string())
}

/// Fast-forwards a branch in the worktree it is checked out in, moving that working tree too, as
/// the project's own branch is. The worktree's `HEAD` is read first, since `@{upstream}` follows
/// whatever is checked out there now: a worktree that switched branch since the list was read is
/// left alone.
fn fast_forward_worktree(
    git: &Runner,
    worktree: &Path,
    branch: &Branch,
    ssh: &SshConfiguration,
) -> Result<(), String> {
    let head = git
        .read(worktree, ["symbolic-ref", "--quiet", "HEAD"])
        .map_err(|err| err.to_string())?;
    if String::from_utf8_lossy(&head).trim() != branch.refname {
        return Ok(());
    }
    git.write_remote(
        WorkDir::At(worktree),
        crate::project_git::status::FAST_FORWARD,
        ssh,
    )
    .map(drop)
    .map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_tools::Pace;
    use crate::project_git::project_git;
    use crate::test_support::tracked_repo::TrackedRepo;

    fn line(fields: [&str; 6]) -> String {
        fields.join("\0")
    }

    #[test]
    fn parses_the_listing_and_skips_malformed_lines() {
        let output = [
            line([
                "refs/heads/main",
                "*",
                "refs/remotes/origin/main",
                "origin",
                "behind 1",
                "/repo",
            ]),
            "garbage".to_string(),
            line(["refs/heads/topic", " ", "", "", "", ""]),
        ]
        .join("\n");
        let branches = parse_branches(&output);
        assert_eq!(branches.len(), 2);
        assert!(branches[0].here);
        assert_eq!(branches[0].worktree, "/repo");
        assert!(!branches[1].here);
        assert!(!branches[1].pullable());
    }

    #[test]
    fn only_a_branch_behind_with_nothing_of_its_own_is_pullable() {
        let branch = |track: &str| Branch {
            refname: "refs/heads/b".into(),
            here: false,
            upstream: "refs/remotes/origin/b".into(),
            remote: "origin".into(),
            track: track.into(),
            worktree: String::new(),
        };
        assert!(branch("behind 2").pullable());
        assert!(!branch("ahead 1, behind 2").pullable());
        assert!(!branch("ahead 1").pullable());
        assert!(!branch("gone").pullable());
        assert!(!branch("").pullable());
    }

    #[test]
    fn fetches_each_other_remote_once_and_not_the_checks_own() {
        let branch = |here: bool, remote: &str| Branch {
            refname: "refs/heads/b".into(),
            here,
            upstream: "refs/remotes/x/b".into(),
            remote: remote.into(),
            track: String::new(),
            worktree: String::new(),
        };
        let branches = [
            branch(true, "fork"),
            branch(false, "origin"),
            branch(false, "upstream"),
            branch(false, "upstream"),
            branch(false, "."),
            branch(false, ""),
        ];
        let remotes = remotes_to_fetch(&branches, Some("origin"));
        assert_eq!(remotes.into_iter().collect::<Vec<_>>(), vec!["upstream"]);
    }

    /// Moving a branch's ref leaves the `FETCH_HEAD` of the check's own fetch as it was, and a
    /// branch ahead of its upstream stays where it is.
    #[test]
    fn moving_a_ref_keeps_the_projects_fetch_head() {
        let (state, _dir) = crate::test_support::app_state("other-branches-fetch-head");
        let repo = TrackedRepo::new("other-branches-fetch-head-repo");
        repo.track("origin", "loose");
        repo.track("origin", "ahead");
        repo.commit_on("ahead", "own.txt");
        let ahead = repo.tip("ahead");
        let moved = repo.advance("origin", "loose", "l.txt", "loose\n");
        repo.advance("origin", "ahead", "a.txt", "remote\n");
        repo.fetch("origin");
        let fetch_head = || std::fs::read(repo.project.join(".git/FETCH_HEAD")).unwrap();
        let before = fetch_head();
        assert!(!before.is_empty(), "the fetch wrote its FETCH_HEAD");

        let runner = project_git(&state, Pace::Scheduled).unwrap();
        let ssh = runner.git().ssh_configuration(&repo.project);
        fast_forward_other_branches(&state, &runner, &repo.project, &ssh, Fetch::No);

        assert_eq!(repo.tip("loose"), moved);
        assert_eq!(repo.tip("ahead"), ahead);
        assert_eq!(fetch_head(), before);
    }

    /// A branch checked out in another stored project's directory of the repository is that
    /// project's to pull, under its own check; one checked out in a worktree that is no project
    /// is moved here.
    #[test]
    fn a_branch_in_another_projects_worktree_is_left_to_that_project() {
        let (state, dir) = crate::test_support::app_state("other-branches-projects");
        let repo = TrackedRepo::new("other-branches-projects-repo");
        repo.track("origin", "of-project");
        repo.track("origin", "of-plain-worktree");
        let project_worktree = repo.worktree("wt-project", "of-project");
        let plain_worktree = repo.worktree("wt-plain", "of-plain-worktree");
        let stays = repo.tip("of-project");
        let moved = repo.advance("origin", "of-plain-worktree", "p.txt", "plain\n");
        repo.advance("origin", "of-project", "q.txt", "project\n");
        repo.fetch("origin");
        crate::test_support::checked_project(&state, &dir, &repo.project);
        crate::test_support::insert_project_with_id(&state, "p2", &project_worktree);

        let runner = project_git(&state, Pace::Scheduled).unwrap();
        let ssh = runner.git().ssh_configuration(&repo.project);
        fast_forward_other_branches(&state, &runner, &repo.project, &ssh, Fetch::No);

        assert_eq!(repo.tip("of-project"), stays);
        assert!(!project_worktree.join("q.txt").exists());
        assert_eq!(repo.tip("of-plain-worktree"), moved);
        assert!(plain_worktree.join("p.txt").exists());
    }

    /// With a remote beyond the one the check fetched, its branches are fetched and moved, and
    /// the `FETCH_HEAD` the check's own fetch left is exactly as it was.
    #[test]
    fn fetching_the_other_remotes_keeps_the_fetch_head_of_the_checks_own_fetch() {
        let (state, _dir) = crate::test_support::app_state("other-branches-others-fetch-head");
        let repo = TrackedRepo::new("other-branches-others-fetch-head-repo");
        repo.add_remote("second");
        repo.track("second", "other");
        let moved = repo.advance("second", "other", "o.txt", "second\n");
        repo.fetch("origin");
        let fetch_head = || std::fs::read(repo.project.join(".git/FETCH_HEAD")).unwrap();
        let before = fetch_head();
        assert!(!before.is_empty(), "the check's own fetch wrote it");

        let runner = project_git(&state, Pace::Scheduled).unwrap();
        let ssh = runner.git().ssh_configuration(&repo.project);
        fast_forward_other_branches(
            &state,
            &runner,
            &repo.project,
            &ssh,
            Fetch::OthersThan(Some("origin".to_string())),
        );

        assert_eq!(repo.tip("other"), moved, "the other remote was fetched");
        assert_eq!(fetch_head(), before);
    }
}
