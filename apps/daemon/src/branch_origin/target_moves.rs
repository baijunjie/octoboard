//! Local target changes for working sessions. Both ref event sources and the periodic project
//! check share one ordered read per repository, including across linked worktrees.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::Result;

use super::session_branches::local_tips;
use super::{is_same_branch, repo_key, transfer::branch_name};
use crate::git::object_id::is_object_id;
use crate::git::repo_files::repository_of;
use crate::git::run::Limits;
use crate::host_tools::Pace;
use crate::project_git::{
    debounced::{Debounced, Timing},
    project_git,
};
use crate::protocol::{Project, SessionStatus};
use crate::state::AppState;
use crate::store::BranchOrigin;

type Tips = HashMap<String, String>;
const LIMITS: Limits = Limits {
    timeout: Duration::from_secs(5),
    stdout: crate::browse::budget::BRANCH_LIST_STDOUT,
    stderr: 8192,
};

pub(super) struct Targets {
    reads: Arc<Debounced<PathBuf>>,
    previous: Mutex<HashMap<PathBuf, Tips>>,
}

impl Default for Targets {
    fn default() -> Self {
        Self {
            reads: Arc::new(Debounced::new(Timing {
                debounce: Duration::from_millis(450),
                max_delay: Some(Duration::from_secs(2)),
                owed: Duration::from_millis(450),
            })),
            previous: Mutex::default(),
        }
    }
}

impl Targets {
    pub(super) fn forget(&self, repo: &Path) {
        self.previous
            .lock()
            .expect("target tips poisoned")
            .remove(repo);
    }
}

pub(crate) fn observe_project(state: &Arc<AppState>, project: &Project) {
    if let Some(repo) = repository_of(Path::new(&project.path)) {
        schedule(state, repo);
    }
}

pub(crate) fn schedule(state: &Arc<AppState>, repo: PathBuf) {
    state.branch_origins.targets.reads.report(repo.clone(), || {
        let state = state.daemon_state();
        move || {
            if let Err(err) = check(&state, &repo) {
                tracing::debug!(%err, "reading local target branches failed");
            }
        }
    });
}

fn working(state: &AppState, id: &str) -> bool {
    state
        .live_session(id)
        .is_some_and(|live| live.turn_reading().hooks() == Some(SessionStatus::Working))
}

fn check(state: &Arc<AppState>, repo: &Path) -> Result<()> {
    let key = repo_key(repo);
    let rows = state.store.branch_origins(&key)?;
    let targets = &state.branch_origins.targets;
    if !rows.iter().any(|row| row.target_branch.is_some()) {
        targets.forget(repo);
        return Ok(());
    }
    let git = project_git(state, Pace::Scheduled)?.with_limits(LIMITS);
    let all = local_tips(&git, repo, None, |_| true)?;
    let mut current = Tips::new();
    for target in rows.iter().filter_map(|row| row.target_branch.as_ref()) {
        if let Some(oid) = all.get(target).filter(|oid| is_object_id(oid)) {
            current.insert(target.clone(), oid.clone());
        }
    }
    let previous = targets
        .previous
        .lock()
        .expect("target tips poisoned")
        .get(repo)
        .cloned()
        .unwrap_or_default();
    if current == previous {
        return Ok(());
    }
    let mut groups = BTreeMap::<_, Vec<_>>::new();
    for row in &rows {
        let Some(target) = &row.target_branch else {
            continue;
        };
        let (Some(old), Some(new)) = (previous.get(target), all.get(target)) else {
            continue;
        };
        if old != new
            && current.contains_key(target)
            && all.contains_key(&row.branch)
            && working(state, &row.responsible_session)
        {
            groups.entry(new).or_default().push((row, target, old));
        }
    }
    let mut pending = HashMap::new();
    for (new, group) in groups {
        // A rebase or merge may already have taken the update. Walk the graph once per
        // changed tip and retain only the affected branches from that walk.
        let names: HashSet<_> = group.iter().map(|(row, ..)| row.branch.as_str()).collect();
        match local_tips(&git, repo, Some(new), |name| names.contains(name)) {
            Ok(behind) => {
                for (row, target, old) in group {
                    if behind.contains_key(&row.branch) {
                        pending.insert(
                            row.branch.as_str(),
                            Change {
                                row,
                                target,
                                old,
                                new,
                            },
                        );
                    }
                }
            }
            Err(err) => {
                tracing::debug!(%err, "keeping the previous target tip for another check");
                for (_, target, old) in group {
                    current.insert(target.clone(), old.clone());
                }
            }
        }
    }
    state.branch_origins.serialized(repo, || -> Result<()> {
        if !state.store.branch_origins(&key)?.is_empty() {
            targets
                .previous
                .lock()
                .expect("target tips poisoned")
                .insert(repo.to_owned(), current);
        }
        Ok(())
    })?;
    deliver(state, repo, &key, pending)
}

struct Change<'a> {
    row: &'a BranchOrigin,
    target: &'a str,
    old: &'a str,
    new: &'a str,
}

fn deliver(
    state: &Arc<AppState>,
    repo: &Path,
    key: &str,
    mut pending: HashMap<&str, Change<'_>>,
) -> Result<()> {
    // Writing one notice may wait. Look up the next recipient only after it returns,
    // so a transfer during delivery goes to the new session.
    while !pending.is_empty() {
        let mut changes = Vec::new();
        let mut recipient = None;
        for row in state.store.branch_origins(key)? {
            let Some(change) = pending.get(row.branch.as_str()) else {
                continue;
            };
            if recipient
                .as_ref()
                .is_some_and(|id| id != &row.responsible_session)
            {
                continue;
            }
            if row.birth_commit != change.row.birth_commit
                || row.birth_time != change.row.birth_time
                || row.target_branch.as_deref() != Some(change.target)
                || !is_same_branch(repo, &row)
            {
                pending.remove(row.branch.as_str());
                continue;
            }
            recipient = Some(row.responsible_session);
            changes.push((
                branch_name(&row.branch),
                branch_name(change.target),
                change.old.to_owned(),
                change.new.to_owned(),
            ));
            pending.remove(row.branch.as_str());
        }
        let Some(id) = recipient else { break };
        if working(state, &id) {
            state.notify_target_moves(&id, &changes);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
