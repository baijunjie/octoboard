//! A repository that tracks a remote the way a project's does: a bare `origin`, a `project`
//! cloned from it, and a `pusher` clone through which the remote moves on, for the tests of what
//! happens to the project's local branches when their upstreams are ahead.

use std::path::{Path, PathBuf};

use super::{git, ScratchDir};

/// The three repositories of one test, all under one scratch directory. `origin` has the branch
/// `main` with one commit, `project` is a clone of it with `main` checked out, and `pusher` is the
/// clone the remote's later commits are made in.
pub(crate) struct TrackedRepo {
    pub(crate) dir: ScratchDir,
    pub(crate) project: PathBuf,
    pusher: PathBuf,
}

impl TrackedRepo {
    pub(crate) fn new(label: &str) -> Self {
        let dir = ScratchDir::new(label);
        let origin = dir.join("origin.git");
        let pusher = dir.join("pusher");
        let project = dir.join("project");
        for path in [&origin, &pusher] {
            std::fs::create_dir(path).unwrap();
        }
        git(&origin, &["init", "-q", "--bare"]);
        git(&pusher, &["init", "-q"]);
        std::fs::write(pusher.join("base.txt"), "base\n").unwrap();
        git(&pusher, &["add", "-A"]);
        git(&pusher, &["commit", "-q", "-m", "base"]);
        git(&pusher, &["remote", "add", "origin", path_arg(&origin)]);
        git(&pusher, &["push", "-q", "origin", "main"]);
        git(&dir, &["clone", "-q", path_arg(&origin), "project"]);
        Self {
            dir,
            project,
            pusher,
        }
    }

    /// A second remote `name`, a bare repository, known to `pusher` and `project`.
    pub(crate) fn add_remote(&self, name: &str) {
        let path = self.dir.join(format!("{name}.git"));
        std::fs::create_dir(&path).unwrap();
        git(&path, &["init", "-q", "--bare"]);
        for repo in [&self.pusher, &self.project] {
            git(repo, &["remote", "add", name, path_arg(&path)]);
        }
    }

    /// Creates `branch` on `remote` from `main` and in `project`, as a local branch whose upstream
    /// it is, nothing of its own on it.
    pub(crate) fn track(&self, remote: &str, branch: &str) {
        git(
            &self.pusher,
            &["push", "-q", remote, &format!("main:refs/heads/{branch}")],
        );
        git(&self.project, &["fetch", "-q", remote]);
        git(
            &self.project,
            &["branch", "-q", branch, &format!("{remote}/{branch}")],
        );
    }

    /// Commits `file` holding `body` on `branch` of `remote` (made by [`Self::track`], or `main`
    /// of `origin`) and returns the commit. `project` does not learn of it until it fetches.
    pub(crate) fn advance(&self, remote: &str, branch: &str, file: &str, body: &str) -> String {
        git(&self.pusher, &["fetch", "-q", remote]);
        git(
            &self.pusher,
            &["switch", "-q", "-C", branch, &format!("{remote}/{branch}")],
        );
        std::fs::write(self.pusher.join(file), body).unwrap();
        git(&self.pusher, &["add", "-A"]);
        git(&self.pusher, &["commit", "-q", "-m", file]);
        git(&self.pusher, &["push", "-q", remote, branch]);
        rev(&self.pusher, "HEAD")
    }

    /// Fetches `remote` in `project` and nothing else.
    pub(crate) fn fetch(&self, remote: &str) {
        git(&self.project, &["fetch", "-q", remote]);
    }

    /// Checks `branch` out in a new worktree of `project`, `name` under the scratch directory.
    pub(crate) fn worktree(&self, name: &str, branch: &str) -> PathBuf {
        let path = self.dir.join(name);
        git(
            &self.project,
            &["worktree", "add", "-q", path_arg(&path), branch],
        );
        path
    }

    /// The commit `refs/heads/<branch>` of `project` names.
    pub(crate) fn tip(&self, branch: &str) -> String {
        rev(&self.project, &format!("refs/heads/{branch}"))
    }

    /// A commit of its own on `branch`, which must not be checked out anywhere.
    pub(crate) fn commit_on(&self, branch: &str, file: &str) {
        let path = self.worktree(&format!("scratch-{branch}"), branch);
        std::fs::write(path.join(file), "own\n").unwrap();
        git(&path, &["add", "-A"]);
        git(&path, &["commit", "-q", "-m", file]);
        git(&self.project, &["worktree", "remove", path_arg(&path)]);
    }
}

fn path_arg(path: &Path) -> &str {
    path.to_str().expect("a scratch path is UTF-8")
}

/// The commit `name` names in the repository at `repo`.
pub(crate) fn rev(repo: &Path, name: &str) -> String {
    String::from_utf8(git(repo, &["rev-parse", name]))
        .unwrap()
        .trim()
        .to_string()
}
