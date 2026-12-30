//! Claiming branches that have no responsible session, for the session that asks and the user who
//! approves: `claim_branches`, which is the only way a branch the session's own git never reported
//! creating gets a responsible session. The record it writes has the shape attribution writes (see
//! [`super`]); what differs is that nothing says who created the branch, so the session is named
//! only because the user said so.
//!
//! A branch is claimable when it is a local branch and either has no record, or its record names a
//! session that no longer exists, or its record was made for an earlier branch of the same name
//! (the row [`super::is_same_branch`] rejects, which the next listing drops). A branch held by a
//! session that exists, archived or not, is not: only its owner's transfer moves it. A branch whose
//! creation cannot be read from its reflog is not either, since a record cannot be made without
//! the commit and time it was born at; a reftable repository keeps no reflog files, so there the
//! branch's tip and the time of the claim stand in, as a report's do for attribution.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use anyhow::{anyhow, Result};

use super::{creation_of, is_same_branch, recorded_title, repo_key, session_branches};
use crate::browse::budget;
use crate::git::repo_files::uses_reftable;
use crate::protocol::{error_code, CodedError, Session};
use crate::state::AppState;
use crate::store::{BranchOrigin, BranchesClaimed};
use crate::time::{now_millis, now_secs};

/// The branches of one repository that a session claims, checked to be claimable when the call was
/// made.
#[derive(Debug, Clone)]
pub struct BranchClaim {
    /// The canonical common directory of the repository, as `super::repository_of` gives it.
    pub repository: PathBuf,
    /// Names below `refs/heads/`, as wire paths. Never empty.
    pub branches: Vec<String>,
    /// The target branch given for each of `branches` that has one, by the claimed branch's wire
    /// path, as a wire path: the local branch it will be merged into.
    pub targets: HashMap<String, String>,
}

/// Why a branch cannot be claimed.
pub enum Unclaimable {
    /// It is no local branch of the repository.
    NoBranch,
    /// Its reflog does not begin with its creation, or there is none.
    NoReflog,
    /// A session that exists is responsible for it.
    Held(Box<Session>),
}

/// A branch that can be claimed: the commit and time (seconds) it was born at, and whether it has
/// a row made for an earlier branch of its name, which the claim replaces.
struct Claimable {
    birth_commit: String,
    birth_time: i64,
    stale: bool,
}

/// What stands in the way of a claim, as far as it can be told before the user is asked.
pub struct Refusals {
    /// The first of the claimed branches that cannot be claimed, with why.
    pub unclaimable: Option<(String, Unclaimable)>,
    /// The first target branch (a wire path) that is no local branch.
    pub missing_target: Option<String>,
}

/// What stands in the way of claiming `branches` of `repo` with the target branches `targets`
/// (wire paths): the first branch that cannot be claimed and the first target that is no local
/// branch, both from one listing of the repository's branches. The answer is a snapshot:
/// [`claim_records`] compares again when it writes. Blocking.
pub fn first_refusals(
    state: &AppState,
    repo: &Path,
    branches: &[String],
    targets: &[String],
) -> Result<Refusals> {
    let rows = state.store.branch_origins(&repo_key(repo))?;
    let wanted: Vec<String> = branches.iter().chain(targets).cloned().collect();
    let tips = session_branches::tips_of(state, repo, &wanted)?;
    let missing_target = targets
        .iter()
        .find(|target| !tips.contains_key(*target))
        .cloned();
    for branch in branches {
        if let Err(why) = assess(state, repo, &rows, &tips, branch)? {
            return Ok(Refusals {
                unclaimable: Some((branch.clone(), why)),
                missing_target,
            });
        }
    }
    Ok(Refusals {
        unclaimable: None,
        missing_target,
    })
}

/// Whether `branch` can be claimed, from the rows the repository has and the tips of its branches.
fn assess(
    state: &AppState,
    repo: &Path,
    rows: &[BranchOrigin],
    tips: &HashMap<String, String>,
    branch: &str,
) -> Result<std::result::Result<Claimable, Unclaimable>> {
    let Some(tip) = tips.get(branch) else {
        return Ok(Err(Unclaimable::NoBranch));
    };
    let row = rows.iter().find(|row| row.branch == branch);
    let mut stale = false;
    let mut kept = None;
    if let Some(row) = row {
        if is_same_branch(repo, row) {
            if let Some(holder) = state.store.get_session(&row.responsible_session)? {
                return Ok(Err(Unclaimable::Held(Box::new(holder))));
            }
            kept = Some((row.birth_commit.clone(), row.birth_time));
        } else {
            stale = true;
        }
    }
    let born = if uses_reftable(repo) {
        // The row of a branch that stays is still the one that holds its birth.
        Some(kept.unwrap_or_else(|| (tip.clone(), now_secs())))
    } else {
        creation_of(repo, branch).map(|entry| (entry.commit, entry.time))
    };
    Ok(match born {
        Some((birth_commit, birth_time)) => Ok(Claimable {
            birth_commit,
            birth_time,
            stale,
        }),
        None => Err(Unclaimable::NoReflog),
    })
}

/// Makes `session` the responsible session of each of `claim`'s branches that is still claimable,
/// and says which were claimed and which were not. Under the repository's gate, as every other
/// write to its rows is: a reconcile that has read its snapshot would otherwise write the old row
/// back over the claim. Blocking.
pub fn claim_records(
    state: &AppState,
    claim: &BranchClaim,
    session: &Session,
) -> Result<BranchesClaimed> {
    let repo = claim.repository.as_path();
    let key = repo_key(repo);
    let title = recorded_title(&session.title);
    let project = session
        .project_id
        .as_deref()
        .ok_or_else(|| anyhow!("a hub session is responsible for no branch"))?;
    state.branch_origins.serialized(repo, || {
        // Read before the claim is written, under the gate: a deletion that has cleared the
        // repository since would leave what is written now with nothing to clear it.
        if state.store.get_project(project)?.is_none() {
            return Err(CodedError::raised(
                error_code::UNKNOWN_PROJECT,
                "the project of the session is no longer on record, so nothing was claimed",
                &[("project", project)],
            ));
        }
        let rows = state.store.branch_origins(&key)?;
        let tips = session_branches::tips_of(state, repo, &claim.branches)?;
        let since = now_millis();
        let mut put = Vec::new();
        let mut stale = Vec::new();
        let mut unclaimed = Vec::new();
        for branch in &claim.branches {
            match assess(state, repo, &rows, &tips, branch)? {
                Ok(claimable) => {
                    if claimable.stale {
                        stale.push(branch.clone());
                    }
                    put.push(BranchOrigin {
                        repository: key.clone(),
                        branch: branch.clone(),
                        created_at: claimable.birth_time * 1000,
                        birth_commit: claimable.birth_commit,
                        birth_time: claimable.birth_time,
                        responsible_session: session.id.clone(),
                        responsible_since: since,
                        responsible_title: title.clone(),
                        target_branch: claim.targets.get(branch).cloned(),
                    });
                }
                Err(_) => unclaimed.push(branch.clone()),
            }
        }
        let mut written =
            state
                .store
                .claim_branch_origins(&key, &put, &stale, budget::MAX_BRANCH_ORIGINS)?;
        if !written.claimed.is_empty() {
            state.branch_origins.wrote(repo, Instant::now());
        }
        written.unclaimed.extend(unclaimed);
        Ok(written)
    })
}

/// Claims `claim`'s branches for `session` through [`claim_records`], on a blocking thread.
pub async fn claim_branches(
    state: &Arc<AppState>,
    claim: &BranchClaim,
    session: &Session,
) -> Result<BranchesClaimed> {
    let result = tokio::task::spawn_blocking({
        let state = state.clone();
        let (claim, session) = (claim.clone(), session.clone());
        move || claim_records(&state, &claim, &session)
    })
    .await??;
    if !result.claimed.is_empty() {
        super::target_moves::schedule(state, claim.repository.clone());
    }
    Ok(result)
}
