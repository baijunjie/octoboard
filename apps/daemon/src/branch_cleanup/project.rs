//! What removing a project with its folder moved to the Trash takes along beyond the folder: the
//! linked worktrees outside it, and, when the repository survives the folder, the bound branches.
//!
//! Removing a project without moving its folder to the Trash takes nothing. With the folder, the
//! user asked for everything to go, so no worktree waits on git's judgement of what is safe: an
//! outside worktree is moved to the Trash whatever it holds, as recoverably as the folder itself.
//! Only a locked worktree, and an unmerged bound branch (below), wait for the user's own word
//! (`force_remove`), given for each as it was shown — a worktree that has gained changes since
//! stays — and a worktree that is another project's folder, or holds one, is never touched, nor one
//! that is the home directory, the root of a disk or holds Octoboard's data. Nor is one of which
//! that cannot be told ([`WorktreeRemovability`]): it is listed as staying, and stays with the
//! removal, which reports it as left. An inspection that held one back keeps it under a token that
//! the removal confirmed after it sends back
//! (`crate::removal_safety::project::UnresolvedRemovals`), so that worktree stays even once it can
//! be told: the confirmation showed it staying. As the removal runs only once the project's
//! sessions have no process, it looks again just before it carries out: an outside worktree that
//! has come to be or hold another project's folder by then stays too, and one of which that can no
//! longer be told is held back.
//!
//! When the folder holds the repository — the common directory is inside it — every linked worktree
//! of the repository outside the folder goes, bound to a session or not, since none of them works
//! once the repository is gone; the branches go with the repository. Otherwise (the folder is a
//! part of a bigger repository, or a linked worktree of one) the repository stays: only the
//! worktrees bound to the project's sessions go, a locked one unlocked once it is in the Trash, the
//! records the moves left behind are pruned, and the bound branches are deleted: with
//! `git branch -D` one the confirmation named and that still points at the commit it showed, with
//! `git branch -d` any other that is merged, and an unmerged one that has moved since, or was never
//! shown, is left and reported. One still checked out in a worktree that stays is left too, and
//! reported only when that worktree was to go and did not (a locked one the user chose to keep was
//! not). Every command runs in the repository's common directory, which outlives the folder however
//! the repository is laid out. The main worktree is never touched.

use std::collections::HashSet;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Result;

use super::remove::{names, wait_until_stopped};
use super::survey::{
    exists, failed, is_merged, item_of, tip, BoundListing, Removability, WorktreeRemovability,
    PROJECT_FOLDER_UNTOLD,
};
use crate::branch_origin::bound::bound_in;
use crate::git::repo_files::repository_of;
use crate::git::run::Runner;
use crate::git::worktrees::{changes, worktrees, Listed};
use crate::host_tools::Pace;
use crate::hostfs::trash::TrashFailure;
use crate::platform::names;
use crate::protocol::{
    Project, SessionBranchItem, SessionBranchKind, SessionBranchState, SessionBranchTarget,
};
use crate::state::{AppState, ChangeAdmission};
use crate::wire_path;

/// What a plan reads of where each item stands: everything, for a confirmation to show, or only
/// what the removal itself needs. A removal plan runs no merge check, and a `git status` only for
/// a locked outside worktree whose repository goes with the folder.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Reads {
    Inspection,
    Removal,
}

/// What the removal of one project, folder and all, takes along.
pub struct Removal {
    /// The project removed, whose own folder no worktree counts as holding.
    project: String,
    repo: PathBuf,
    /// Whether the repository outlives the project's folder.
    survives: bool,
    worktrees: Vec<(SessionBranchItem, PathBuf)>,
    branches: Vec<(SessionBranchItem, Vec<u8>)>,
    /// The outside worktrees it would take but for not being able to tell whether they are or hold
    /// another project's folder, as `failed` items with the cause `project_folder_unknown`, each
    /// with its root.
    held_back: Vec<(SessionBranchItem, PathBuf)>,
    /// The roots of the worktrees that go, or may: those inside the folder, which go with it, one
    /// whose record a prune takes, and the outside ones it takes.
    going: HashSet<PathBuf>,
}

impl Removal {
    /// Every item it may take along, as a confirmation lists them: a `locked` worktree goes only
    /// when forced, and a branch it has checked out only with it; and the worktrees it holds back,
    /// which stay.
    pub fn items(&self) -> Vec<SessionBranchItem> {
        self.worktrees
            .iter()
            .chain(&self.held_back)
            .map(|(item, _)| item.clone())
            .chain(self.branches.iter().map(|(item, _)| item.clone()))
            .collect()
    }

    /// Its items, apart: what it would carry out, and what it holds back.
    fn clone_items(&self) -> Items {
        Items {
            carried: self
                .worktrees
                .iter()
                .map(|(item, _)| item.clone())
                .chain(self.branches.iter().map(|(item, _)| item.clone()))
                .collect(),
            held_back: self
                .held_back
                .iter()
                .map(|(item, _)| item.clone())
                .collect(),
        }
    }

    /// The roots of the outside worktrees it holds back, as `git worktree list` gives them.
    pub fn held_back(&self) -> Vec<PathBuf> {
        self.held_back
            .iter()
            .map(|(_, root)| root.clone())
            .collect()
    }

    fn is_empty(&self) -> bool {
        self.worktrees.is_empty() && self.branches.is_empty() && self.held_back.is_empty()
    }

    /// Looks again at whether each outside worktree it takes is or holds another project's folder,
    /// as one may have come to since the plan: one that is stays, unreported, as one known to be so
    /// at the plan does, and one of which that cannot be told now is held back. Blocking, as
    /// [`WorktreeRemovability::look`] says.
    fn look_again(&mut self, state: &AppState) {
        self.look_again_with(
            state,
            crate::paths::known_home_dir(),
            crate::paths::data_dir(),
        );
    }

    /// [`Removal::look_again`], with `home` and `data` the home directory and Octoboard's data
    /// directory.
    pub(super) fn look_again_with(
        &mut self,
        state: &AppState,
        home: Option<PathBuf>,
        data: PathBuf,
    ) {
        let mut judge = WorktreeRemovability::of(state, Some(&self.project), home, data);
        if let Ok(judge) = &mut judge {
            judge.look(state, self.worktrees.iter().map(|(_, root)| root.clone()));
        }
        for (item, root) in std::mem::take(&mut self.worktrees) {
            let removability = judge.as_ref().map_or_else(
                |_| Removability::Untold(PROJECT_FOLDER_UNTOLD.to_string()),
                |judge| judge.removability(&root),
            );
            match removability {
                Removability::Removable => self.worktrees.push((item, root)),
                Removability::ProjectFolder | Removability::Protected => {
                    self.going.remove(&root);
                }
                Removability::Untold(detail) => {
                    self.going.remove(&root);
                    self.held_back
                        .push((super::survey::untold(item, detail), root));
                }
            }
        }
    }
}

/// What removing `project` with its folder would take along now; `None` when nothing. Runs no
/// `git` for a project in no repository, nor where the repository survives and none of the
/// project's sessions is responsible for a branch. An outside worktree whose root is among
/// `held_back`, those its inspection held back, is held back again however it stands now.
/// Only a person's request reaches it (the inspection and the removal), so a `git` that cannot be
/// found is looked for once more (`Pace::Person`). Blocking, waiting for its looks as
/// [`WorktreeRemovability::look`] says.
pub fn plan(
    state: &AppState,
    project: &Project,
    reads: Reads,
    held_back: &[PathBuf],
) -> Result<Option<Removal>> {
    plan_with(
        state,
        project,
        reads,
        held_back,
        crate::paths::known_home_dir(),
        crate::paths::data_dir(),
    )
}

/// [`plan`], with `home` and `data` the home directory and Octoboard's data directory.
pub(super) fn plan_with(
    state: &AppState,
    project: &Project,
    reads: Reads,
    held_back: &[PathBuf],
    home: Option<PathBuf>,
    data: PathBuf,
) -> Result<Option<Removal>> {
    let Some(repo) = repository_of(Path::new(&project.path)) else {
        return Ok(None);
    };
    let folder = crate::hostfs::canonical(&project.path)?;
    let survives = !repo.starts_with(&folder);
    let sessions: Vec<_> = state
        .store
        .list_sessions()?
        .into_iter()
        .filter(|session| session.project_id.as_deref() == Some(project.id.as_str()))
        .collect();
    let bound = bound_in(state, &sessions)?
        .into_iter()
        .find(|bound| bound.repo == repo)
        .map(|bound| bound.branches)
        .unwrap_or_default();
    if survives && bound.is_empty() {
        return Ok(None);
    }
    let git = super::cleanup_git(&state.host_tools.get(), Pace::Person)?;
    let mut judge = WorktreeRemovability::of(state, Some(&project.id), home, data)?;
    let listing = BoundListing::of(&git, &repo, &bound)?;
    let full = reads == Reads::Inspection;
    // The outside worktrees it would take, but for another project's folder.
    let outside = |worktree: &&Listed| {
        !worktree.main
            && !worktree.root.starts_with(&folder)
            && !worktree.prunable
            && !(survives && listing.bound_branch(worktree).is_none())
    };
    judge.look(
        state,
        listing
            .listed
            .iter()
            .filter(outside)
            .map(|worktree| worktree.root.clone()),
    );

    // The worktrees that go, or may: every one inside the folder, which goes with it, one whose
    // directory is gone and whose record a prune takes, and the outside ones taken, a locked one
    // among them only if it is forced.
    let mut going: HashSet<PathBuf> = HashSet::new();
    let mut taken = Vec::new();
    let mut untold = Vec::new();
    for worktree in &listing.listed {
        if worktree.main {
            continue;
        }
        if worktree.root.starts_with(&folder) || (worktree.prunable && !worktree.locked) {
            going.insert(worktree.root.clone());
            continue;
        }
        if !outside(&worktree) {
            continue;
        }
        let bound_by = listing.bound_branch(worktree);
        let item = |state| {
            item_of(
                &repo,
                SessionBranchKind::Worktree,
                worktree.branch.as_deref().map(wire_path::encode),
                Some(wire_path::encode(&names::name_bytes(
                    worktree.root.as_os_str(),
                ))),
                bound_by.map_or(&project.id, |branch| &branch.project),
                bound_by.map(|branch| branch.session.as_str()),
                state,
            )
        };
        // One known to hold another project's folder, or to be protected, never counts, whatever
        // its inspection said.
        let untold_why = match judge.removability(&worktree.root) {
            Removability::ProjectFolder | Removability::Protected => continue,
            Removability::Removable if !held_back.contains(&worktree.root) => None,
            Removability::Removable => Some(PROJECT_FOLDER_UNTOLD.to_string()),
            Removability::Untold(detail) => Some(detail),
        };
        if let Some(detail) = untold_why {
            untold.push((
                super::survey::untold(item(SessionBranchState::Failed), detail),
                worktree.root.clone(),
            ));
            continue;
        }
        // A status that cannot be read counts as changes, so they are shown. A locked one is read
        // for the removal too where the repository goes with the folder: its status can no longer
        // be read by the time a force of it is carried out, and this reading stands in for it.
        let read = full || (worktree.locked && !survives);
        let uncommitted = read && changes(&git, &worktree.root).unwrap_or(true);
        let state = if worktree.locked {
            SessionBranchState::Locked
        } else if uncommitted {
            SessionBranchState::UncommittedChanges
        } else {
            SessionBranchState::Removable
        };
        let mut item = item(state);
        item.uncommitted = uncommitted;
        going.insert(worktree.root.clone());
        taken.push((item, worktree.root.clone()));
    }

    let mut branches = Vec::new();
    if survives {
        for (name, branch) in listing.names {
            let stays = listing.listed.iter().any(|worktree| {
                worktree.branch.as_deref() == Some(name.as_slice())
                    && !going.contains(&worktree.root)
            });
            if stays {
                continue;
            }
            let state = if full && !is_merged(&git, &repo, &name) {
                SessionBranchState::Unmerged
            } else {
                SessionBranchState::Removable
            };
            let item = SessionBranchItem {
                tip: full.then(|| tip(&git, &repo, &name)).flatten(),
                ..item_of(
                    &repo,
                    SessionBranchKind::Branch,
                    Some(branch.branch.clone()),
                    None,
                    &branch.project,
                    Some(&branch.session),
                    state,
                )
            };
            branches.push((item, name));
        }
    }
    let removal = Removal {
        project: project.id.clone(),
        repo,
        survives,
        worktrees: taken,
        branches,
        held_back: untold,
        going,
    };
    Ok((!removal.is_empty()).then_some(removal))
}

/// Carries `removal` out once the project's folder has gone and its sessions `ids` have no process,
/// a locked worktree only where `forced` names it as it stands, and an unmerged branch only where
/// `forced` names it at the commit it points at. Returns what is left; the project's removal stands
/// either way.
///
/// A planned stop waits for it through `covered`, counted by the caller while the removal of the
/// project was still admitted past the handover barrier. Once the wait for the processes is over,
/// nothing is carried out if the planned stop has stopped waiting, as a terminal handed over may
/// work in what would go: what was to go is returned as left.
pub async fn carry_out_once_stopped(
    state: Arc<AppState>,
    ids: Vec<String>,
    removal: Removal,
    forced: Vec<SessionBranchTarget>,
    covered: &ChangeAdmission,
) -> Vec<SessionBranchItem> {
    wait_until_stopped(&state, &ids).await;
    if covered.still_covered().is_err() {
        return removal
            .clone_items()
            .all_failed("the daemon is stopping to hand its terminals over to the next daemon");
    }
    let unfinished = removal.clone_items();
    let done = tokio::task::spawn_blocking(move || {
        let tools = state.host_tools.get();
        match super::cleanup_git(&tools, Pace::Scheduled) {
            Ok(git) => {
                let repo = removal.repo.clone();
                state.branch_cleanups.serialized(&repo, || {
                    let mut removal = removal;
                    removal.look_again(&state);
                    carry_out(&git, removal, &forced, tools.trash)
                })
            }
            Err(err) => removal.clone_items().all_failed(&format!("{err:#}")),
        }
    })
    .await;
    done.unwrap_or_else(|err| unfinished.all_failed(&format!("the removal did not finish: {err}")))
}

/// The items of a [`Removal`], apart: what it would carry out, and what it holds back.
struct Items {
    carried: Vec<SessionBranchItem>,
    held_back: Vec<SessionBranchItem>,
}

impl Items {
    /// Every item left, for a removal that could not be carried out at all: what it would carry
    /// out as `failed` with `detail`; what it holds back as it is, whose own reason still holds.
    fn all_failed(self, detail: &str) -> Vec<SessionBranchItem> {
        self.carried
            .into_iter()
            .map(|item| failed(item, detail.to_string()))
            .chain(self.held_back)
            .collect()
    }
}

/// Whether `target`, which names the locked worktree `item`, forces it as it stands.
fn covers_locked(target: &SessionBranchTarget, item: &SessionBranchItem) -> bool {
    target.state == SessionBranchState::Locked && (!item.uncommitted || target.uncommitted)
}

/// Whether `target`, which names the branch `item`, forces it at the commit it points at.
fn covers_branch(target: &SessionBranchTarget, item: &SessionBranchItem) -> bool {
    target.tip == item.tip
}

/// For each of `items`, as a [`Reads::Inspection`] plan lists them, whether a removal forcing
/// `forced` takes it, as [`carry_out`] decides.
pub(crate) fn goes(items: &[SessionBranchItem], forced: &[SessionBranchTarget]) -> Vec<bool> {
    let named = |item: &SessionBranchItem| forced.iter().find(|target| names(target, item));
    let worktree_goes = |item: &SessionBranchItem| match item.state {
        // Held back.
        SessionBranchState::Failed => false,
        SessionBranchState::Locked => named(item).is_some_and(|target| covers_locked(target, item)),
        _ => true,
    };
    items
        .iter()
        .map(|item| match item.kind {
            SessionBranchKind::Worktree => worktree_goes(item),
            SessionBranchKind::Branch => {
                let held = items.iter().any(|other| {
                    other.kind == SessionBranchKind::Worktree
                        && other.repository == item.repository
                        && other.branch == item.branch
                        && !worktree_goes(other)
                });
                !held
                    && (item.state == SessionBranchState::Removable
                        || named(item).is_some_and(|target| covers_branch(target, item)))
            }
        })
        .collect()
}

/// The outside worktrees go to the Trash first, a locked one unlocked after where the repository
/// survives, so that the prune after can drop its record. Then, where the repository survives, the
/// records the moves left behind are pruned and every branch no worktree still has checked out is
/// deleted as the module says. What the removal holds back is left.
pub(crate) fn carry_out(
    git: &Runner,
    removal: Removal,
    forced: &[SessionBranchTarget],
    trash: impl Fn(&Path) -> Result<(), TrashFailure>,
) -> Vec<SessionBranchItem> {
    let mut left: Vec<SessionBranchItem> = removal
        .held_back
        .into_iter()
        .map(|(item, _)| item)
        .collect();
    let mut kept: HashSet<PathBuf> = HashSet::new();
    for (mut item, root) in removal.worktrees {
        if item.state == SessionBranchState::Locked {
            let Some(target) = forced.iter().find(|target| names(target, &item)) else {
                kept.insert(root);
                continue;
            };
            // Read now rather than at the plan where the repository survives: the user agreed to
            // what they were shown. Where it went with the folder, `git` can no longer read the
            // worktree, and the plan's reading, made while it was there, stands. One that cannot
            // be read counts as changes, which a force without them does not take.
            if removal.survives {
                item.uncommitted = changes(git, &root).unwrap_or(true);
            }
            if !covers_locked(target, &item) {
                left.push(item);
                continue;
            }
        }
        if let Err(err) = trash(&root) {
            if !std::fs::symlink_metadata(&root)
                .is_err_and(|err| err.kind() == std::io::ErrorKind::NotFound)
            {
                left.push(failed(item, format!("{err:#}")));
            }
            continue;
        }
        // Unlocked only once its directory is in the Trash, so a move that fails leaves the lock;
        // the prune below then drops its record.
        if item.state == SessionBranchState::Locked && removal.survives {
            let unlock = [
                OsStr::new("worktree"),
                OsStr::new("unlock"),
                OsStr::new("--"),
                root.as_os_str(),
            ];
            if let Err(detail) = git.write(&removal.repo, &unlock) {
                left.push(failed(item, detail));
            }
        }
    }
    if !removal.survives {
        return left;
    }
    if let Err(detail) = git.write(
        &removal.repo,
        &[OsStr::new("worktree"), OsStr::new("prune")],
    ) {
        tracing::warn!(%detail, "pruning the worktree records of a removed project failed");
    }
    let listed = match worktrees(git, &removal.repo) {
        Ok(listed) => listed,
        Err(detail) => {
            let detail = detail.to_string();
            left.extend(
                removal
                    .branches
                    .into_iter()
                    .map(|(item, _)| failed(item, detail.clone())),
            );
            return left;
        }
    };
    for (mut item, name) in removal.branches {
        if let Some(holder) = listed
            .iter()
            .find(|worktree| worktree.branch.as_deref() == Some(name.as_slice()))
        {
            // Only a holder that was to go and did not is reported. One a locked worktree the user
            // chose to keep has checked out stays with it, as they were shown; one any other
            // worktree has checked out, the removal never took or no longer takes.
            if removal.going.contains(&holder.root) && !kept.contains(&holder.root) {
                item.state = SessionBranchState::CheckedOut;
                left.push(item);
            }
            continue;
        }
        // Forced only as the confirmation listed it, at the commit it showed, so that commits made
        // since are not deleted with it; otherwise only if merged, as without asking.
        let named = forced.iter().find(|target| names(target, &item));
        if named.is_some() {
            item.tip = tip(git, &removal.repo, &name);
        }
        let flag = if named.is_some_and(|target| covers_branch(target, &item)) {
            "-D"
        } else if is_merged(git, &removal.repo, &name) {
            "-d"
        } else {
            item.state = SessionBranchState::Unmerged;
            left.push(item);
            continue;
        };
        let Some(branch) = names::name_from_bytes(&name) else {
            left.push(failed(
                item,
                "the branch name is not one this host can pass to git",
            ));
            continue;
        };
        let args = [
            OsStr::new("branch"),
            OsStr::new(flag),
            OsStr::new("--"),
            &branch,
        ];
        if let Err(detail) = git.write(&removal.repo, &args) {
            if exists(git, &removal.repo, &name) {
                left.push(failed(item, detail));
            }
        }
    }
    left
}
