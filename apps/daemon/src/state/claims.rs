//! The claims on a session: launching or resuming its process, the exclusive claim of a switch,
//! a handoff or a binding change, an archive or deletion's claim against lock changes, and an
//! interrupt's claim, each released when its guard drops.

use std::sync::Arc;

use anyhow::Result;

use super::live::LiveSessions;
use super::sharing_lock::locked_over;
use super::{AppState, ChangeAdmission};
use crate::protocol::{error_code, CodedError, Session};

/// A session's claim for one interrupt, taken by [`AppState::claim_interrupt`].
pub struct InterruptClaim {
    state: Arc<AppState>,
    id: String,
}

impl Drop for InterruptClaim {
    fn drop(&mut self) {
        self.state
            .interrupts
            .lock()
            .expect("interrupt lock poisoned")
            .remove(&self.id);
    }
}

/// A workspace's claim for associating projects, taken by [`AppState::claim_project_association`].
/// Released on drop, which also removes the workspace's entry once no other claim for it is held
/// or waiting.
pub struct ProjectAssociationClaim {
    state: Arc<AppState>,
    workspace_id: String,
    guard: Option<tokio::sync::OwnedMutexGuard<()>>,
}

impl Drop for ProjectAssociationClaim {
    fn drop(&mut self) {
        let mut associations = self
            .state
            .project_associations
            .lock()
            .expect("project association lock poisoned");
        // Released under the map's lock, so a claim being taken for the workspace either finds the
        // entry and waits on it, or finds none and makes a new one.
        drop(self.guard.take());
        let unshared = associations
            .get(&self.workspace_id)
            .is_some_and(|lock| Arc::strong_count(lock) == 1);
        if unshared {
            associations.remove(&self.workspace_id);
        }
    }
}

/// What a session's claim is held for (see [`AppState::claim_kind`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClaimKind {
    /// Launching or resuming its process.
    Launch,
    /// An account switch, a handoff, a transfer of branches or a binding change.
    Switch,
}

/// Keeps lock changes out of a removal's preflight and mutations without holding a mutex
/// across awaits. Nested removals each keep their own claim until their caller has finished.
pub struct SessionRemovalClaim {
    state: Arc<AppState>,
}

impl Drop for SessionRemovalClaim {
    fn drop(&mut self) {
        *self.state.session_removals.lock().unwrap() -= 1;
    }
}

/// The exclusive claim on one session — to start a process for it, or (from
/// [`AppState::begin_switch`]) to act on it while its process runs — released on drop, and only
/// then: it outlives `register_live`, so the claim's owner decides how much of what follows it
/// covers.
/// A [`Self::share`]d handle keeps it too: it is released once every handle is gone.
pub struct LaunchClaim {
    held: Arc<ClaimHeld>,
    watches_launch: bool,
    follows_launch: bool,
}

/// What a claim's handles hold between them, and what releases the claim when the last is gone.
struct ClaimHeld {
    state: Arc<AppState>,
    id: String,
}

impl Drop for ClaimHeld {
    fn drop(&mut self) {
        self.state.release_launch(&self.id);
    }
}

impl LaunchClaim {
    pub(super) fn new(state: Arc<AppState>, id: String) -> Self {
        Self {
            held: Arc::new(ClaimHeld { state, id }),
            watches_launch: false,
            follows_launch: false,
        }
    }

    /// Whether the holder watches the process it launches under the claim come up and reports the
    /// outcome itself, so the exit watcher does not tell the owner that it ended on its own
    /// (`LiveSession::watch_under_claim`).
    pub fn watches_launch(&self) -> bool {
        self.watches_launch
    }

    /// Whether the holder watches the process it launches under the claim come up and relaunches
    /// it itself after an early exit (`crate::coordinator::restart::came_up_under_claim`), so the
    /// exit watcher hands such an exit to it (`LiveSession::follow_under_claim`).
    pub fn follows_launch(&self) -> bool {
        self.follows_launch
    }

    /// This claim, for a holder that follows the launch it makes under it come up
    /// ([`Self::follows_launch`]).
    pub(crate) fn following(mut self) -> Self {
        self.follows_launch = true;
        self
    }

    /// Another handle to the same claim, for work that has to keep the session claimed after the
    /// holder of this one is done or gone: a start that no holder has confirmed yet.
    pub(crate) fn share(&self) -> Self {
        Self {
            held: self.held.clone(),
            watches_launch: self.watches_launch,
            follows_launch: self.follows_launch,
        }
    }
}

/// Prevent operations from starting on the old path without holding application-wide locks
/// during filesystem access.
pub struct MigrationClaim {
    state: Arc<AppState>,
    project: String,
}

impl Drop for MigrationClaim {
    fn drop(&mut self) {
        self.state
            .live
            .write()
            .expect("live sessions lock poisoned")
            .migrating
            .remove(&self.project);
    }
}

pub(crate) fn project_busy() -> anyhow::Error {
    CodedError::raised(
        error_code::PROJECT_LOCATION_BUSY,
        "the project directory is in use",
        &[],
    )
}

fn already_starting(id: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::SESSION_ALREADY_STARTING,
        "this session is already being started",
        &[("session", id)],
    )
}

impl AppState {
    /// Hold before looking up the path, through the operation or terminal registration.
    pub(crate) fn hold_project_location(&self, id: &str) -> Result<Arc<()>> {
        let mut held = self
            .project_locations
            .lock()
            .expect("project locations lock poisoned");
        if self
            .live
            .read()
            .expect("live sessions lock poisoned")
            .migrating
            .contains(id)
        {
            return Err(project_busy());
        }
        if let Some(claim) = held.get(id).and_then(std::sync::Weak::upgrade) {
            return Ok(claim);
        }
        held.retain(|_, claim| claim.strong_count() != 0);
        let claim = Arc::new(());
        held.insert(id.to_string(), Arc::downgrade(&claim));
        Ok(claim)
    }

    /// Keep a launch from claiming the old directory between the last check and the write.
    pub(crate) fn claim_migration(
        self: &Arc<Self>,
        project: &crate::protocol::Project,
    ) -> Result<MigrationClaim> {
        let held = self
            .project_locations
            .lock()
            .expect("project locations lock poisoned");
        if held
            .get(&project.id)
            .is_some_and(|claim| claim.strong_count() != 0)
        {
            return Err(project_busy());
        }
        let removals = self.session_removals.lock().unwrap();
        let mut live = self.live.write().expect("live sessions lock poisoned");
        for id in live.sessions.keys().chain(&live.launching) {
            if self
                .store
                .get_session(id)?
                .and_then(|s| s.project_id)
                .as_ref()
                == Some(&project.id)
            {
                return Err(CodedError::raised(
                    error_code::PROJECT_HAS_RUNNING_SESSIONS,
                    "this project still has running or starting sessions",
                    &[],
                ));
            }
        }
        if *removals != 0
            || self.shell_terminals.list().iter().any(|shell| {
                shell.project_id.as_ref() == Some(&project.id)
                    && shell.state == crate::protocol::ShellTerminalState::Running
            })
        {
            return Err(project_busy());
        }
        if !live.migrating.insert(project.id.clone()) {
            return Err(project_busy());
        }
        Ok(MigrationClaim {
            state: self.clone(),
            project: project.id.clone(),
        })
    }

    pub fn claim_session_removal(self: &Arc<Self>) -> SessionRemovalClaim {
        *self.session_removals.lock().unwrap() += 1;
        SessionRemovalClaim {
            state: self.clone(),
        }
    }

    pub fn set_session_locked(&self, id: &str, locked: bool) -> Result<()> {
        let removals = self.session_removals.lock().unwrap();
        if *removals != 0 {
            return Err(CodedError::raised(
                error_code::SESSION_LOCK_BUSY,
                "sessions are being archived or deleted; try changing the lock again when that operation finishes",
                &[("session", id)],
            ));
        }
        if locked {
            if !self.store.set_session_locked_unless_archived(id)? {
                return Err(session_archived(id));
            }
        } else {
            self.store.set_session_locked(id, false)?;
        }
        Ok(())
    }

    /// Claims the right to launch a process for this session. Fails if one is already running or
    /// already being launched; the claim is released only when the returned guard is dropped, and
    /// registering the process as live does not release it — the holder drops it once whatever it
    /// does around the launch is done.
    ///
    /// Cancels the session's pending recoveries first, since a launch supersedes them; an operation
    /// that takes the claim only for exclusivity and may still refuse uses [`Self::begin_switch`]
    /// and cancels them itself once it goes ahead.
    ///
    /// Refused too while the session's account is locked for a change of its sharing (see
    /// [`Self::lock_account_sharing`]): judged under the same lock as the claim, so a change
    /// either sees the claim or the launch sees the change.
    pub fn begin_launch(self: &Arc<Self>, id: &str) -> Result<LaunchClaim> {
        self.cancel_recoveries(id);
        self.claim_to_launch(id)
    }

    fn claim_to_launch(self: &Arc<Self>, id: &str) -> Result<LaunchClaim> {
        self.refuse_while_shutting_down()?;
        // Before anything is recorded or published for a launch a clean-up run will not make.
        self.admit_launch()?;
        let mut live = self.live.write().expect("live sessions lock poisoned");
        if live.sessions.contains_key(id) {
            return Err(CodedError::raised(
                error_code::SESSION_ALREADY_RUNNING,
                "this session is already running",
                &[("session", id)],
            ));
        }
        if !live.sharing_locks.is_empty() {
            if let Some(session) = self.store.get_session(id)? {
                if let Some(entry) = locked_over(&live, &session) {
                    return Err(crate::accounts::shared_config::sharing_in_progress(
                        &entry.account,
                    ));
                }
            }
        }
        self.refuse_while_migrating(&live, id)?;
        if !live.launching.insert(id.to_string()) {
            return Err(already_starting(id));
        }
        drop(live);
        self.publish_account_sharing();
        Ok(LaunchClaim::new(self.clone(), id.to_string()))
    }

    /// Claims the session exclusively, as [`Self::begin_launch`] does but without needing its
    /// process down: it may be taken while the process is still running. It is the claim of
    /// every operation that must have the session to itself while it runs — an account switch,
    /// which ends the process as its first step, a handoff, a transfer of branches, and a binding
    /// change — and it is held for as long as the guard lives, so a resume, a launch, a delete and
    /// another holder are all refused for that whole window. Fails only when a launch or another
    /// holder has it.
    pub fn begin_switch(self: &Arc<Self>, id: &str) -> Result<LaunchClaim> {
        self.refuse_while_shutting_down()?;
        self.claim_switch(id)
    }

    /// Refuses as [`Self::begin_switch`] would as the session now stands, taking no claim: for a
    /// caller that is to ask the user before the operation claims it.
    pub fn refuse_if_claimed(&self, id: &str) -> Result<()> {
        self.refuse_while_shutting_down()?;
        let live = self.live.read().expect("live sessions lock poisoned");
        self.refuse_while_migrating(&live, id)?;
        if live.launching.contains(id) {
            return Err(already_starting(id));
        }
        Ok(())
    }

    /// Refuses a session whose project's directory is being migrated.
    fn refuse_while_migrating(&self, live: &LiveSessions, id: &str) -> Result<()> {
        if !live.migrating.is_empty()
            && self
                .store
                .get_session(id)?
                .and_then(|s| s.project_id)
                .is_some_and(|project| live.migrating.contains(&project))
        {
            return Err(project_busy());
        }
        Ok(())
    }

    fn claim_switch(self: &Arc<Self>, id: &str) -> Result<LaunchClaim> {
        let mut live = self.live.write().expect("live sessions lock poisoned");
        self.refuse_while_migrating(&live, id)?;
        if !live.launching.insert(id.to_string()) {
            return Err(already_starting(id));
        }
        live.switching.insert(id.to_string());
        drop(live);
        self.publish_account_sharing();
        Ok(LaunchClaim::new(self.clone(), id.to_string()))
    }

    /// [`Self::begin_switch`] for an account switch: the session is also shown as switching its
    /// account to every client until the claim is released. `watches_launch` is for Octoboard's own
    /// switch and the restore after it, which watch the process they launch come up and report the
    /// outcome themselves (see [`LaunchClaim::watches_launch`]); a switch someone asked for leaves
    /// the process to the exit watcher, which tells the owner of an end nobody asked for.
    pub fn begin_account_switch(
        self: &Arc<Self>,
        id: &str,
        watches_launch: bool,
    ) -> Result<LaunchClaim> {
        self.refuse_while_shutting_down()?;
        self.claim_account_switch(id, watches_launch)
    }

    /// [`Self::begin_account_switch`] for a step of an operation that is admitted past the
    /// handover barrier (`admission`), which a planned stop is waiting for: the barrier being
    /// raised does not refuse it, so that the operation can finish what it began, such as
    /// bringing back a session its failed switch left down. Refused, as any new claim is, once
    /// the planned stop has stopped waiting for the operation.
    pub fn begin_account_switch_admitted(
        self: &Arc<Self>,
        id: &str,
        watches_launch: bool,
        admission: &ChangeAdmission,
    ) -> Result<LaunchClaim> {
        // Only the barrier is let past: an ordinary stop refuses it, as it refuses every claim.
        if self.is_shutting_down() {
            return Err(super::shutting_down_refusal());
        }
        admission.still_covered()?;
        self.claim_account_switch(id, watches_launch)
    }

    fn claim_account_switch(
        self: &Arc<Self>,
        id: &str,
        watches_launch: bool,
    ) -> Result<LaunchClaim> {
        // Every account switch watches the process it relaunches come up.
        let mut claim = self.claim_switch(id)?.following();
        claim.watches_launch = watches_launch;
        self.live
            .write()
            .expect("live sessions lock poisoned")
            .account_switches
            .insert(id.to_string());
        self.publish_session_by_id(id);
        Ok(claim)
    }

    /// Whether an account switch holds the session's claim (see [`Self::begin_account_switch`]).
    pub fn is_switching_account(&self, id: &str) -> bool {
        let live = self.live.read().expect("live sessions lock poisoned");
        live.account_switches.contains(id)
    }

    /// Marks a session whose claim from [`Self::begin_switch`] the caller holds as restarted for a
    /// change of its model: until the claim is released every client is shown it `starting` (see
    /// [`Self::shown_status`]), so nothing offers to resume it while its process is down. Marked
    /// once the change has the claim, so a change that is then refused shows it starting only
    /// for as long as the checks take.
    pub fn mark_model_change(&self, id: &str) {
        let marked = {
            let mut live = self.live.write().expect("live sessions lock poisoned");
            live.switching.contains(id) && live.model_changes.insert(id.to_string())
        };
        if marked {
            self.publish_session_by_id(id);
        }
    }

    /// Whether a change of its model is restarting the session (see [`Self::mark_model_change`]).
    pub fn is_changing_model(&self, id: &str) -> bool {
        let live = self.live.read().expect("live sessions lock poisoned");
        live.model_changes.contains(id)
    }

    /// Notes that the launch the caller holds the claim of will hand the agent a prompt, which
    /// every client is shown until the claim is released (`Session::prompt_on_launch`). Publishes
    /// nothing, so a caller that has yet to announce the session can note it first; one that has
    /// publishes the session itself.
    pub fn expect_prompt_on_launch(&self, id: &str) {
        let mut live = self.live.write().expect("live sessions lock poisoned");
        if live.launching.contains(id) {
            live.prompted_launches.insert(id.to_string());
        }
    }

    /// Whether the launch holding the session's claim will hand the agent a prompt (see
    /// [`Self::expect_prompt_on_launch`]).
    pub fn is_prompted_on_launch(&self, id: &str) -> bool {
        let live = self.live.read().expect("live sessions lock poisoned");
        live.prompted_launches.contains(id)
    }

    pub(super) fn release_launch(&self, id: &str) {
        let mut live = self.live.write().expect("live sessions lock poisoned");
        live.launching.remove(id);
        live.switching.remove(id);
        let was_switching_account = live.account_switches.remove(id);
        let was_changing_model = live.model_changes.remove(id);
        let was_prompted = live.prompted_launches.remove(id);
        drop(live);
        // An early exit handed to an operation following the launch that is gone without taking
        // it (its future dropped mid `came_up_under_claim`): nothing relaunches the session, which
        // its exit watcher set back to starting with no process, so it is left interrupted, and the
        // entry goes rather than being taken by a later operation's relaunch.
        // Nobody follows or watches the session's process under this claim any more: an early exit
        // from here on is the exit watcher's own to relaunch, not handed to an operation that is
        // gone (`LiveSession::is_followed_under_claim`).
        if let Some(live) = self.live_session(id) {
            live.release_watch();
        }
        let left = self
            .early_exits
            .lock()
            .expect("early exits lock poisoned")
            .remove(id);
        if left.is_some() {
            tracing::info!(session = %id, "an early exit handed to an operation that is gone was dropped");
            if let Err(err) = self.interrupt_session_record(id) {
                tracing::warn!(session = %id, %err, "marking a session whose relaunch was dropped interrupted failed");
            }
        }
        if was_switching_account || was_changing_model || was_prompted {
            self.publish_session_by_id(id);
        }
        self.publish_account_sharing();
    }

    /// Claims the session for one interrupt, or `None` while another holds it. The claim ends when
    /// the guard drops, a panic included.
    pub fn claim_interrupt(self: &Arc<Self>, id: &str) -> Option<InterruptClaim> {
        self.cancel_recoveries(id);
        let mut interrupts = self.interrupts.lock().expect("interrupt lock poisoned");
        interrupts.insert(id.to_string()).then(|| InterruptClaim {
            state: self.clone(),
            id: id.to_string(),
        })
    }

    /// Claims the right to associate projects with the workspace, waiting for another holder to
    /// finish: an association reads the workspace's associated directories and then inserts, and two
    /// of them overlapping would both pass the check. Waiting rather than refusing, so the second
    /// finds the first's projects and refuses or skips them by their own check. Released when the
    /// guard drops, a panic included, which removes the workspace's entry unless another claim for
    /// it is waiting.
    pub async fn claim_project_association(
        self: &Arc<Self>,
        workspace_id: &str,
    ) -> ProjectAssociationClaim {
        let lock = self
            .project_associations
            .lock()
            .expect("project association lock poisoned")
            .entry(workspace_id.to_string())
            .or_default()
            .clone();
        let guard = lock.lock_owned().await;
        ProjectAssociationClaim {
            state: self.clone(),
            workspace_id: workspace_id.to_string(),
            guard: Some(guard),
        }
    }

    /// Whether the session's claim is held (a launch, resume, switch, handoff, transfer of branches
    /// or binding change is under way). Unlike [`Self::has_process`] this is false for a session
    /// whose process is up and whose claim is already released.
    pub fn is_launching(&self, id: &str) -> bool {
        let live = self.live.read().expect("live sessions lock poisoned");
        live.launching.contains(id)
    }

    /// The kind of claim held on the session, if any, read under one lock so a claim released
    /// between two reads cannot make one kind look like the other.
    pub fn claim_kind(&self, id: &str) -> Option<ClaimKind> {
        let live = self.live.read().expect("live sessions lock poisoned");
        if !live.launching.contains(id) {
            return None;
        }
        Some(if live.switching.contains(id) {
            ClaimKind::Switch
        } else {
            ClaimKind::Launch
        })
    }

    /// Whether the session is held by a launch claim proper, one for launching or resuming its
    /// process: in `launching` and not in `switching`, read under one lock so a claim released
    /// between two reads cannot make one kind look like the other.
    pub fn is_held_by_launch(&self, id: &str) -> bool {
        let live = self.live.read().expect("live sessions lock poisoned");
        live.launching.contains(id) && !live.switching.contains(id)
    }

    /// Whether any session holding a launch claim right now matches: being launched, resumed or
    /// switched, until its holder lets go. Its process may not be registered yet, or may be
    /// registered with the holder still judging it, so it cannot be relied on to stop; whatever it
    /// belongs to must not be deleted under it.
    pub fn has_launching_sessions_where(&self, matches: impl Fn(&Session) -> bool) -> Result<bool> {
        let launching: Vec<String> = self
            .live
            .read()
            .expect("live sessions lock poisoned")
            .launching
            .iter()
            .cloned()
            .collect();
        for id in launching {
            if let Some(record) = self.store.get_session(&id)? {
                if matches(&record) {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    /// Gives the exit watcher back the end of the session's process, which a launch under a claim
    /// that watches it (`LaunchClaim::watches_launch`) held: for a launch that failed after the
    /// process was registered, which nothing will see come up.
    pub fn release_launch_watch(&self, id: &str) {
        if let Some(live) = self.live_session(id) {
            live.release_watch();
        }
    }
}

pub(crate) fn session_archived(id: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::SESSION_ARCHIVED,
        "an archived session cannot be locked, switched or handed off; reopen it first",
        &[("session", id)],
    )
}

#[cfg(test)]
mod tests {
    /// An operation following a process under its claim that is gone (its claim released, its
    /// future dropped) follows it no more: an early exit of the process is then the exit watcher's
    /// to relaunch, not handed to nobody.
    #[tokio::test]
    async fn a_process_followed_under_a_claim_is_released_with_the_claim() {
        use crate::protocol::{AgentId, SessionStatus};
        let (state, dir) = crate::test_support::app_state("claims-follow-released");
        crate::state::test_support::insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = crate::test_support::fake_live_session("s", AgentId::TEST, 80, 24, "sleep 30");
        state.register_live(live.clone());
        let claim = state.begin_switch("s").unwrap().following();
        live.follow_under_claim();
        assert!(live.is_followed_under_claim());
        drop(claim);
        assert!(!live.is_followed_under_claim());
        assert!(!live.is_watched_under_claim());
        live.end();
    }

    /// An early exit handed to an operation following the launch that is gone without taking it
    /// goes with the operation's claim, and leaves the session interrupted rather than starting
    /// with no process; a later operation finds nothing to relaunch.
    #[tokio::test]
    async fn an_early_exit_left_by_a_gone_operation_goes_with_its_claim() {
        use crate::protocol::SessionStatus;
        use crate::session::relaunch::{EarlyExitRelaunch, LaunchAsked};
        let (state, dir) = crate::test_support::app_state("claims-early-exit-left");
        crate::state::test_support::insert_record(&state, &dir, "s", SessionStatus::Starting);
        let claim = state.begin_switch("s").unwrap().following();
        state.hand_early_exit(
            "s",
            EarlyExitRelaunch {
                asked: LaunchAsked::new(None, None, None, None, Vec::new()),
                exit: crate::adapter::EarlyExit::default(),
                tier: crate::adapter::LaunchTier::Reduced,
                previous_status: SessionStatus::Idle,
                ran_as: None,
            },
        );
        drop(claim);
        assert!(state.take_early_exit("s").is_none());
        assert_eq!(
            state.session_record("s").unwrap().status,
            SessionStatus::Interrupted
        );
    }

    /// A workspace's entry in the association map goes with its last claim, and stays while another
    /// claim for the workspace waits.
    #[tokio::test(start_paused = true)]
    async fn a_workspaces_association_entry_is_removed_with_its_last_claim() {
        let (state, _dir) = crate::test_support::app_state("claims-project-association-entry");
        let entries = || state.project_associations.lock().unwrap().len();

        drop(state.claim_project_association("workspace-1").await);
        assert_eq!(entries(), 0);

        let first = state.claim_project_association("workspace-1").await;
        let waiting = {
            let state = state.clone();
            tokio::spawn(async move { drop(state.claim_project_association("workspace-1").await) })
        };
        crate::test_support::tasks_idle().await;
        drop(first);
        waiting.await.unwrap();
        assert_eq!(entries(), 0);
    }
}
