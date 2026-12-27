//! When the readings are taken: the poller, a refresh on request or on demand, and the kicks that
//! start a window. It decides which accounts are due (the timing constants below, and the
//! scheduling methods of [`AccountQuotas`] in this file, which claim the due accounts and claim
//! each kick), runs the probe and the kick for each under the daemon-wide limit on CLI runs, and
//! records what they return in the registry `mod.rs` keeps.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use anyhow::Context;
use tokio::sync::broadcast;
use tokio::task::JoinSet;

use super::diagnostics::{classify, log_stop, Outcome, ProbeTrace};
use super::email::account_email;
use super::judgement::{is_account_state, is_failure};
use super::kick::{kick, KICK_TIMEOUT};
use super::probe::{config_dir_missing, failed, not_signed_in, probe, PROBE_TIMEOUT};
use super::sign_in::SignInReading;
use super::{retain_locked, window_id, AccountQuotas, Claim, Entry, Inner, Key, WindowId};
use crate::adapter::provider;
use crate::protocol::{
    quota_unavailable_code as code, AccountQuota, AgentId, Availability, Event, QuotaUnavailable,
};
use crate::state::AppState;
use crate::time::now_millis;

/// How old an account's last attempt must be before it is read again.
pub(super) const POLL_INTERVAL: Duration = Duration::from_secs(5 * 60);

/// How old the last attempt on an account holding no windows because it is not signed in or has no
/// quota to report must be for a client's request to read it before it is due. It may have
/// been signed in outside Octoboard since; this bounds how often a client opening a panel can
/// start its CLI.
pub(super) const MIN_REREAD_INTERVAL: Duration = Duration::from_secs(30);

/// How long after a held window's reset time the account is read again. The service is given a
/// moment to roll the window over, so that the reading taken shows the new window and not the old
/// one.
pub(super) const RESET_GRACE: Duration = Duration::from_secs(30);

/// How old an account's last attempt must be before a request for a refresh on demand
/// ([`refresh_on_demand`]) reads it again, whatever the poller's own interval: bounds how often
/// an agent asking can start a CLI for one account, and every attempt counts, the poller's
/// included.
const ON_DEMAND_INTERVAL: Duration = Duration::from_secs(60);

/// How often the poller looks for accounts that are due. Much shorter than [`POLL_INTERVAL`] so
/// that an account created, or an agent found available, after the poller's start is read within
/// moments rather than after a whole interval; only a due account costs a subprocess.
const POLL_TICK: Duration = Duration::from_secs(15);

/// How many consecutive failures keep stretching the wait before an account is tried again: the
/// wait doubles with each, so at most `POLL_INTERVAL * 2^3`.
const MAX_BACKOFF_DOUBLINGS: u32 = 3;

/// How many CLIs run at once across the whole daemon, a poll, any refresh requests and the kicks
/// together. Each is a whole agent process.
pub(super) const MAX_CONCURRENT_CLI_RUNS: usize = 4;

/// How long after an attempt an account is read again, given how many in a row ended unavailable.
fn wait_after(failures: u32) -> Duration {
    POLL_INTERVAL * 2u32.pow(failures.min(MAX_BACKOFF_DOUBLINGS))
}

/// Whether `quota` holds no windows because the account is not signed in or has no quota to
/// report, which a login done outside Octoboard could have changed.
fn may_have_signed_in_since(quota: &AccountQuota) -> bool {
    quota.windows.is_empty()
        && quota
            .unavailable
            .as_ref()
            .is_some_and(|u| u.code == code::NOT_SIGNED_IN || u.code == code::NO_WINDOWS)
}

/// Whether a window held for the entry's account reset after its last attempt, at least
/// [`RESET_GRACE`] before `wall` (wall-clock milliseconds). Windows kept out of date after a
/// failure count, as they are still held. A read that happens moves the attempt past the
/// reset, so it does not fire again.
fn reset_since_attempt(entry: &Entry, wall: i64) -> bool {
    let settled = wall.saturating_sub(RESET_GRACE.as_millis() as i64);
    entry.quota.windows.iter().any(|window| {
        window
            .resets_at
            .is_some_and(|at| at > entry.attempted_at && at <= settled)
    })
}

/// What started a refresh.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Trigger {
    /// The poller, or a login that ended.
    Poll,
    /// A client asked, as it does on opening a panel that shows quotas.
    Request,
    /// A session asked for fresh readings, and is waiting for them: each account is read again
    /// once [`ON_DEMAND_INTERVAL`] has passed since its last attempt. Starts no quota window (see
    /// [`refresh_on_demand`]).
    Demand,
}

/// Which accounts a refresh covers; the default is all of them.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Scope {
    pub agent: Option<AgentId>,
    pub account: Option<String>,
}

/// The accounts worth reading: the default account and every stored account of each agent whose
/// binary was found on the login shell's `PATH` and that has accounts to read (a quota probe, or
/// else a sign-in reading), except the ones the user turned off, which no trigger reads unless a
/// session is running on them (the rail's indicator and the automatic account switch go on needing
/// their reading).
fn targets(state: &AppState) -> anyhow::Result<Vec<Key>> {
    let accounts = state.store.list_accounts()?;
    let disabled_defaults = state.store.disabled_default_accounts()?;
    let in_use: HashSet<(AgentId, Option<String>)> =
        if disabled_defaults.is_empty() && accounts.iter().all(|account| !account.disabled) {
            HashSet::new()
        } else {
            state
                .store
                .list_sessions()?
                .into_iter()
                .filter(|session| !session.status.has_no_process())
                .map(|session| (session.agent, session.account_id))
                .collect()
        };
    let mut keys = Vec::new();
    for agent in AgentId::ALL {
        if state.agent_availability_of(agent).availability != Availability::Available
            || provider(agent).accounts().is_none()
        {
            continue;
        }
        if !disabled_defaults.contains(agent.wire_name()) || in_use.contains(&(agent, None)) {
            keys.push(Key::of(agent, None, None));
        }
        keys.extend(
            accounts
                .iter()
                .filter(|account| {
                    account.agent == agent
                        && (!account.disabled
                            || in_use.contains(&(agent, Some(account.id.clone()))))
                })
                .map(|account| Key::of(agent, Some(&account.id), Some(&account.config_dir))),
        );
    }
    Ok(keys)
}

/// Drops the readings of the accounts that are not among [`targets`], announcing it when one
/// went, and returns the targets. Under the lock of `inner`, which the caller holds.
fn retain_targets(inner: &mut Inner, state: &AppState) -> anyhow::Result<Vec<Key>> {
    let all = targets(state)?;
    if retain_locked(inner, &all) {
        state.broadcast(Event::AccountQuotasUpdated {
            account_quotas: inner.list(),
        });
    }
    Ok(all)
}

impl AccountQuotas {
    /// A claim on each of `selected` that is due at `now` and not already running. Due is: never
    /// read, made due by [`AccountQuotas::make_due`], last attempted longer ago than
    /// [`wait_after`] its consecutive failures, or holding a window that reset since its last
    /// attempt (see [`reset_since_attempt`]).
    #[cfg(test)]
    fn claim_due(&self, selected: Vec<Key>, now: Instant) -> Vec<Claim> {
        self.claim_due_at(selected, now, now_millis())
    }

    /// [`AccountQuotas::claim_due`] with `wall` as the wall-clock time in milliseconds.
    #[cfg(test)]
    fn claim_due_at(&self, selected: Vec<Key>, now: Instant, wall: i64) -> Vec<Claim> {
        self.claim_due_locked(&mut self.lock(), selected, now, wall, Trigger::Poll)
    }

    /// [`AccountQuotas::claim_due`] as a client's request would, which also claims an account
    /// holding no windows because it is not signed in or has no quota to report once
    /// [`MIN_REREAD_INTERVAL`] has passed.
    #[cfg(test)]
    fn claim_requested(&self, selected: Vec<Key>, now: Instant) -> Vec<Claim> {
        self.claim_due_locked(
            &mut self.lock(),
            selected,
            now,
            now_millis(),
            Trigger::Request,
        )
    }

    fn claim_due_locked(
        &self,
        inner: &mut Inner,
        selected: Vec<Key>,
        now: Instant,
        wall: i64,
        trigger: Trigger,
    ) -> Vec<Claim> {
        let mut claims = Vec::new();
        for key in selected {
            if inner.in_flight.contains_key(&key) {
                continue;
            }
            let is_due = inner.entries.get(&key).is_none_or(|entry| {
                let since = now.saturating_duration_since(entry.attempted);
                // Whatever else makes an account due, a session asking is held to the limit.
                if trigger == Trigger::Demand {
                    return since >= ON_DEMAND_INTERVAL;
                }
                entry.due
                    || since >= wait_after(entry.failures)
                    || reset_since_attempt(entry, wall)
                    || (trigger == Trigger::Request
                        && since >= MIN_REREAD_INTERVAL
                        && may_have_signed_in_since(&entry.quota))
            });
            if is_due {
                claims.push(self.claim_locked(inner, key, wall));
            }
        }
        claims
    }

    /// Drops the readings of the accounts that are no longer worth reading, such as one the user
    /// just turned off with no session running on it, and announces the change.
    pub fn drop_untargeted(&self, state: &AppState) -> anyhow::Result<()> {
        let mut inner = self.lock();
        retain_targets(&mut inner, state)?;
        Ok(())
    }

    /// What `scope` selects among the accounts worth reading, claimed if due. The accounts are
    /// listed and the readings of any that are not among them dropped (an account that was
    /// deleted, repointed, or turned off with no session running on it, or belongs to an agent that
    /// is not available), in the same lock as the claiming, so a refresh working from an older list
    /// can never cancel a claim another one just made. A refresh on demand also leaves out every
    /// turned-off account: a session asking is never the reason one is read.
    fn claim_scope(
        &self,
        state: &AppState,
        scope: &Scope,
        now: Instant,
        trigger: Trigger,
    ) -> anyhow::Result<Vec<Claim>> {
        let mut inner = self.lock();
        let all = retain_targets(&mut inner, state)?;
        let selected = all
            .into_iter()
            .filter(|key| scope.agent.is_none_or(|agent| key.agent == agent))
            .filter(|key| {
                scope
                    .account
                    .as_ref()
                    .is_none_or(|account| key.account.as_ref() == Some(account))
            })
            .filter(|key| {
                trigger != Trigger::Demand
                    || !state
                        .store
                        .account_disabled(key.agent, key.account.as_deref())
                        .unwrap_or(false)
            })
            .collect();
        Ok(self.claim_due_locked(&mut inner, selected, now, now_millis(), trigger))
    }

    /// The claim for a kick of the account `key`, when its held reading calls for one: the setting
    /// is on, the account is not disabled, nothing is running for the account, the reading is a
    /// successful one and shows a window with no reset time, other than a model's own one,
    /// that has not been kicked in its episode. Every such window then counts as kicked, as the one
    /// request is meant to start them all. None once the daemon is shutting down, with no window
    /// counted as kicked.
    fn claim_kick(&self, state: &AppState, key: &Key) -> Option<Claim> {
        if !self.kick_allowed(state, key) {
            return None;
        }
        let mut guard = self.lock();
        let inner = &mut *guard;
        let fresh = unkicked_windows(inner, key)?;
        inner.kicked.entry(key.clone()).or_default().extend(fresh);
        Some(self.claim_locked(inner, key.clone(), now_millis()))
    }

    /// Marks the account's reading due when [`Self::claim_kick`] would claim a kick for it, without
    /// claiming one: the next poll then reads it and kicks. For a reading that is not followed by
    /// a kick itself (see [`refresh_on_demand`]), so that the window the user's setting would
    /// start is not left unstarted until the account's next ordinary reading.
    fn make_due_for_kick(&self, state: &AppState, key: &Key) {
        if !self.kick_allowed(state, key) {
            return;
        }
        let mut inner = self.lock();
        if unkicked_windows(&inner, key).is_some() {
            if let Some(entry) = inner.entries.get_mut(key) {
                entry.due = true;
            }
        }
    }

    /// Whether the daemon, the user's setting and the account allow a kick at all: it is not
    /// shutting down, the setting that starts quota windows is on, and the account is not disabled.
    /// An account found not logged in needs no check of its own: its reading carries a reason it
    /// is unavailable, and `unkicked_windows` offers no window from such a reading.
    fn kick_allowed(&self, state: &AppState, key: &Key) -> bool {
        if self.stopping.load(Ordering::Relaxed) {
            return false;
        }
        match state.store.auto_start_quota_windows() {
            Ok(true) => {}
            Ok(false) => return false,
            Err(err) => {
                tracing::warn!(%err, "reading the setting that starts quota windows failed");
                return false;
            }
        }
        // A disabled account is left alone: no window is started on it.
        match state
            .store
            .account_disabled(key.agent, key.account.as_deref())
        {
            Ok(disabled) => !disabled,
            Err(err) => {
                tracing::warn!(%err, "reading whether the account is disabled failed");
                false
            }
        }
    }

    /// Whether the kick `claim` covers should go on to the reading after it: the daemon is not
    /// shutting down and the claim still counts, as a login that ended or a deleted account
    /// makes it not.
    fn kick_is_wanted(&self, claim: &Claim) -> bool {
        !self.stopping.load(Ordering::Relaxed)
            && self.lock().in_flight.get(&claim.key) == Some(&claim.token)
    }
}

/// The windows of the account `key` that a kick would start and that no kick has started in their
/// episode, or `None` when nothing is running for the account, its reading is not a successful one
/// or no window is such.
fn unkicked_windows(inner: &Inner, key: &Key) -> Option<Vec<WindowId>> {
    if inner.in_flight.contains_key(key) {
        return None;
    }
    let quota = &inner.entries.get(key)?.quota;
    if quota.unavailable.is_some() {
        return None;
    }
    let kicked = inner.kicked.get(key).map_or(&[][..], Vec::as_slice);
    let fresh: Vec<WindowId> = quota
        .windows
        .iter()
        .filter(|window| window.resets_at.is_none() && !window.kind.is_model_own())
        .map(window_id)
        .filter(|id| !kicked.contains(id))
        .collect();
    (!fresh.is_empty()).then_some(fresh)
}

/// Starts the poller. It holds the state weakly, so a test or a shutdown can release it. Which
/// agents are installed is found out after the poller's start, and is looked at as soon as it is
/// known rather than at the next tick.
pub fn spawn(state: &Arc<AppState>) {
    let weak = Arc::downgrade(state);
    let mut events = state.subscribe();
    tokio::spawn(async move {
        loop {
            let Some(state) = weak.upgrade() else { return };
            refresh(&state, &Scope::default()).await;
            drop(state);
            tokio::select! {
                _ = tokio::time::sleep(POLL_TICK) => {}
                _ = availability_updated(&mut events) => {}
            }
        }
    });
}

/// Ends once the availability of the agents is announced, or may have been among events that were
/// missed.
async fn availability_updated(events: &mut broadcast::Receiver<Event>) {
    while !matches!(
        events.recv().await,
        Ok(Event::AgentAvailabilityUpdated { .. }) | Err(_)
    ) {}
}

/// Waits until the poller has read every account once, or found that it cannot be read: which
/// agents are installed is determined, and each account worth reading holds a reading. Ends early
/// when the state is gone.
pub(crate) async fn first_readings_taken(state: Weak<AppState>) {
    let Some(mut events) = state.upgrade().map(|state| state.subscribe()) else {
        return;
    };
    loop {
        match state.upgrade() {
            Some(state) if !every_account_read(&state) => {}
            _ => return,
        }
        if let Err(broadcast::error::RecvError::Closed) = events.recv().await {
            return;
        }
    }
}

/// Whether the installed agents are determined and every account worth reading holds a reading.
fn every_account_read(state: &AppState) -> bool {
    let determined = AgentId::ALL.iter().all(|agent| {
        state.agent_availability_of(*agent).availability != Availability::NotDetermined
    });
    if !determined {
        return false;
    }
    match targets(state) {
        Ok(accounts) => {
            let inner = state.account_quotas.lock();
            accounts.iter().all(|key| inner.entries.contains_key(key))
        }
        Err(err) => {
            tracing::warn!(%err, "listing the accounts to read quotas for failed");
            false
        }
    }
}

/// Where a probe or a kick gets the shell environment it runs in.
pub(crate) type ShellSource =
    Arc<dyn Fn() -> anyhow::Result<HashMap<String, String>> + Send + Sync>;

/// Reads the accounts of `scope` that are due and broadcasts after each. See [`refresh_with`].
pub async fn refresh(state: &Arc<AppState>, scope: &Scope) {
    let shell = Arc::new(crate::env_shell::cached_snapshot);
    refresh_with(state, scope, Trigger::Poll, shell).await;
}

/// [`refresh`] for a client's request: an account holding no windows because it is not signed in
/// or has no quota to report is read too, if its last attempt is older than [`MIN_REREAD_INTERVAL`].
pub async fn refresh_requested(state: &Arc<AppState>, scope: &Scope) {
    let shell = Arc::new(crate::env_shell::cached_snapshot);
    refresh_with(state, scope, Trigger::Request, shell).await;
}

/// [`refresh`] for a session that asked for fresh readings and waits for them: every account of
/// `scope` whose last attempt, the poller's included, is older than [`ON_DEMAND_INTERVAL`] is read
/// now, due or not; one read more recently keeps its reading. It never starts a quota window,
/// whatever the setting that starts them says: that spends quota, and is the user's setting to
/// act on at the poller's own reads, not something a session's request may set off.
pub(crate) async fn refresh_on_demand(state: &Arc<AppState>, scope: &Scope, shell: ShellSource) {
    refresh_with(state, scope, Trigger::Demand, shell).await;
}

/// Reads the accounts of `scope` that are due for `trigger`, as many at a time as the daemon-wide
/// limit allows, and broadcasts after each. Also drops the readings of accounts no longer
/// targeted. Returns when every reading it started is done; a kick one of them calls for, and
/// the reading after it, goes on in the background (see [`kick_and_read`]).
pub(super) async fn refresh_with(
    state: &Arc<AppState>,
    scope: &Scope,
    trigger: Trigger,
    shell: ShellSource,
) {
    let claims = match state
        .account_quotas
        .claim_scope(state, scope, Instant::now(), trigger)
    {
        Ok(claims) => claims,
        Err(err) => {
            tracing::warn!(%err, "listing the accounts to read quotas for failed");
            return;
        }
    };
    let mut readings = JoinSet::new();
    for claim in claims {
        let (state, shell) = (state.clone(), shell.clone());
        readings.spawn(async move {
            let kicks = trigger != Trigger::Demand;
            if let Some(kick) = read_account(&state, &shell, claim, kicks).await {
                let state = state.daemon_state();
                tokio::spawn(async move { kick_and_read(&state, &shell, kick).await });
            }
        });
    }
    while readings.join_next().await.is_some() {}
}

/// Kicks the accounts whose held readings call for it, as many at a time as the daemon-wide limit
/// allows, and reads each again once its kick has ended. Starts the work in the background and
/// returns at once. Run when the setting that starts quota windows is turned on, so that the
/// readings already held count without waiting for the next one.
pub fn kick_held(state: &Arc<AppState>) {
    let state = state.daemon_state();
    tokio::spawn(async move { kick_held_with(&state, background_shell()).await });
}

/// Reads the accounts of `scope` that are due, as [`refresh`] does, in the background. Run when an
/// account is turned back on.
pub fn refresh_in_background(state: &Arc<AppState>, scope: Scope) {
    let state = state.daemon_state();
    tokio::spawn(
        async move { refresh_with(&state, &scope, Trigger::Poll, background_shell()).await },
    );
}

/// The shell environment the readings and kicks of [`kick_held`] and [`refresh_in_background`] run
/// in. A test has none: a reading or kick under test must not start the agent installed on the
/// machine running it.
#[cfg(not(test))]
fn background_shell() -> ShellSource {
    Arc::new(crate::env_shell::cached_snapshot)
}

#[cfg(test)]
fn background_shell() -> ShellSource {
    Arc::new(|| anyhow::bail!("no shell environment under test"))
}

/// [`kick_held`] in the shell environment `shell` gives, returning when every kick and the reading
/// after it is done.
async fn kick_held_with(state: &Arc<AppState>, shell: ShellSource) {
    let keys: Vec<Key> = state
        .account_quotas
        .lock()
        .entries
        .keys()
        .cloned()
        .collect();
    let mut kicks = JoinSet::new();
    for key in keys {
        let Some(claim) = state.account_quotas.claim_kick(state, &key) else {
            continue;
        };
        let (state, shell) = (state.clone(), shell.clone());
        kicks.spawn(async move { kick_and_read(&state, &shell, claim).await });
    }
    while kicks.join_next().await.is_some() {}
}

/// Reads the account `claim` is on and records the reading. Returns the claim for a kick when the
/// reading calls for one (see [`AccountQuotas::claim_kick`](super::AccountQuotas::claim_kick)) and
/// `kicks` allows it. Holds a slot while the CLI runs.
async fn read_account(
    state: &Arc<AppState>,
    shell: &ShellSource,
    claim: Claim,
    kicks: bool,
) -> Option<Claim> {
    let _slot = state.account_quotas.slots.acquire().await;
    let key = claim.key.clone();
    let shell = shell.clone();
    let stopping = state.account_quotas.stopping.clone();
    let run_homes = state.agent_query_homes.clone();
    let outcome =
        tokio::task::spawn_blocking(move || read(&key, &*shell, &run_homes, &stopping)).await;
    let (quota, trace) = outcome.unwrap_or_else(|err| {
        (
            unavailable_quota(
                &claim.key,
                QuotaUnavailable::new(
                    code::COMMAND_FAILED,
                    format!("reading the quota failed: {err}"),
                    &[
                        ("agent", claim.key.agent.label()),
                        ("detail", &err.to_string()),
                    ],
                ),
            ),
            ProbeTrace::default(),
        )
    });
    // A probe the daemon ended is logged even when the shutdown was the reason.
    log_stop(&claim.key, &trace);
    // A reading that the shutdown cut short says nothing about the account, so it is not recorded.
    if state.account_quotas.stopping.load(Ordering::Relaxed) {
        return None;
    }
    let key = claim.key.clone();
    drop(_slot);
    state.account_quotas.log_reading(&claim, &quota, &trace);
    let signed_in = !trace.sign_in_unknown && classify(&quota) == Outcome::SignedIn;
    let _ = finish_reading(state, claim, quota, signed_in);
    if kicks {
        state.account_quotas.claim_kick(state, &key)
    } else {
        // Left to the poller, which reads it again within a tick and kicks as it always does.
        state.account_quotas.make_due_for_kick(state, &key);
        None
    }
}

/// Records `quota`, the reading `claim` covered, and has what follows a newly recorded reading
/// act on it. `signed_in` is whether the reading found the account signed in (a sign-in reading
/// that could not tell did not), which withdraws the notice of a session opened on it while it
/// read as signed out.
fn finish_reading(
    state: &Arc<AppState>,
    claim: Claim,
    quota: AccountQuota,
    signed_in: bool,
) -> Option<tokio::task::JoinHandle<()>> {
    let (key, started_at) = (claim.key.clone(), claim.started_at);
    if state.account_quotas.finish(state, claim, quota) {
        if signed_in {
            crate::accounts::choice::withdraw_sign_in_unconfirmed(
                state,
                key.agent,
                key.account.as_deref(),
                key.config_dir.as_deref(),
            );
        }
        let switching = state.after_quota_refresh(
            key.agent,
            key.account.clone(),
            key.config_dir.clone(),
            started_at,
        );
        crate::messaging::usage_limit::after_quota_reading(
            state,
            key.agent,
            key.account,
            key.config_dir,
            started_at,
            switching,
        )
    } else {
        None
    }
}

/// [`refresh`] for the tests of other modules, in the shell environment `shell` gives.
#[cfg(test)]
pub(crate) async fn refresh_for_test(state: &Arc<AppState>, scope: &Scope, shell: ShellSource) {
    refresh_with(state, scope, Trigger::Poll, shell).await;
}

#[cfg(test)]
pub(crate) fn finish_probe_for_test(
    state: &Arc<AppState>,
    quota: AccountQuota,
    config_dir: Option<&str>,
) -> Option<tokio::task::JoinHandle<()>> {
    let claim = {
        let mut inner = state.account_quotas.lock();
        state.account_quotas.claim_locked(
            &mut inner,
            Key::of(quota.agent, quota.account.as_deref(), config_dir),
            now_millis(),
        )
    };
    let signed_in = classify(&quota) == Outcome::SignedIn;
    finish_reading(state, claim, quota, signed_in)
}

/// Carries a claim from a kick through the reading after it, and on to a further kick if that
/// reading still calls for one, until a reading calls for none. A step takes a slot of its own, so
/// the claim is held between them but a slot never waits on another.
async fn kick_and_read(state: &Arc<AppState>, shell: &ShellSource, claim: Claim) {
    let mut claim = claim;
    loop {
        {
            let _slot = state.account_quotas.slots.acquire().await;
            let key = claim.key.clone();
            let shell = shell.clone();
            let stopping = state.account_quotas.stopping.clone();
            let run_homes = state.agent_query_homes.clone();
            let outcome = tokio::task::spawn_blocking(move || {
                start_windows(&key, &*shell, &run_homes, &stopping)
            })
            .await;
            if let Err(err) = outcome
                .map_err(anyhow::Error::from)
                .and_then(|result| result)
            {
                tracing::warn!(
                    agent = claim.key.agent.label(),
                    account = ?claim.key.account,
                    %err,
                    "starting the account's quota windows failed"
                );
            }
        }
        if !state.account_quotas.kick_is_wanted(&claim) {
            return;
        }
        match read_account(state, shell, claim, true).await {
            Some(next) => claim = next,
            None => return,
        }
    }
}

/// Reads one account in the shell environment `shell` gives, its quota or, for a provider with no
/// quota source, its sign-in (`read_sign_in`), with what the probe left to log (see
/// `diagnostics.rs`). Blocking: it runs a subprocess, which setting `cancel` stops (for the one
/// provider read by a request of the daemon's own, the request is not sent once it is set).
fn read(
    key: &Key,
    shell: &(dyn Fn() -> anyhow::Result<HashMap<String, String>> + Send + Sync),
    run_homes: &Path,
    cancel: &AtomicBool,
) -> (AccountQuota, ProbeTrace) {
    let mut trace = ProbeTrace::default();
    // Nothing is captured or started once the daemon is shutting down; the caller drops the result.
    if cancel.load(Ordering::Relaxed) {
        let quota = unavailable_quota(key, failed(key.agent, "was cancelled before it started"));
        return (quota, trace);
    }
    if let Some(dir) = missing_config_dir(key) {
        return (
            unavailable_quota(key, config_dir_missing(key.agent, dir)),
            trace,
        );
    }
    let shell_env = shell();
    let Some(ops) = provider(key.agent)
        .accounts()
        .filter(|ops| ops.quota_source().is_some())
    else {
        return (read_sign_in(key, &shell_env, &mut trace), trace);
    };
    let config_dir = key.config_dir.as_deref().map(Path::new);
    let mut result = match &shell_env {
        Ok(shell_env) => probe(
            key.agent,
            shell_env,
            key.config_dir.as_deref().map(Path::new),
            run_homes,
            PROBE_TIMEOUT,
            cancel,
            &mut trace,
        ),
        Err(err) => Err(shell_environment_failed(err)),
    };
    let sign_in = match (&result, &shell_env) {
        (Err(unavailable), Ok(env))
            if is_failure(unavailable.code) && !cancel.load(Ordering::Relaxed) =>
        {
            ops.sign_in_after_quota_failure(config_dir, env)
        }
        _ => SignInReading::CannotTell,
    };
    let fallback_email = match sign_in {
        SignInReading::SignedOut => {
            trace.reason = Some("the provider reads the account as signed out".to_string());
            result = Err(not_signed_in(key.agent));
            None
        }
        SignInReading::SignedIn { email } => email,
        SignInReading::CannotTell => None,
    };
    // An account that is not signed in has no email, whatever a leftover record says. Without a
    // shell environment an owned account's directory is still known, but the default account's
    // follows the user's own variables, so it gets none rather than a guess.
    let no_env = HashMap::new();
    let env = match &shell_env {
        Ok(env) => Some(env),
        Err(_) if key.config_dir.is_some() => Some(&no_env),
        Err(_) => None,
    };
    let email = match &result {
        Err(unavailable) if is_account_state(unavailable.code) => None,
        _ => {
            fallback_email.or_else(|| env.and_then(|env| account_email(key.agent, config_dir, env)))
        }
    };
    let quota = match result {
        Ok(reading) => AccountQuota {
            agent: key.agent,
            account: key.account.clone(),
            fetched_at: now_millis(),
            plan: reading.plan,
            email,
            windows: reading.windows,
            unavailable: None,
            reset_credits: reading.reset_credits,
        },
        Err(unavailable) => AccountQuota {
            email,
            ..unavailable_quota(key, unavailable)
        },
    };
    (quota, trace)
}

fn shell_environment_failed(err: &anyhow::Error) -> QuotaUnavailable {
    let detail = format!("{err:#}");
    QuotaUnavailable::new(
        code::SHELL_ENVIRONMENT_FAILED,
        format!("the shell environment could not be captured: {detail}"),
        &[("detail", &detail)],
    )
}

/// The reading of an account of a provider with no quota probe: its sign-in reading
/// (`AccountOps::sign_in_state`) in the shape of a quota reading, with no plan and no windows. Signed
/// out is the not-signed-in state; one that cannot be told carries no reason, as a failed quota
/// reading says nothing of the sign-in. Blocking: the provider may run a short query.
fn read_sign_in(
    key: &Key,
    shell_env: &anyhow::Result<HashMap<String, String>>,
    trace: &mut ProbeTrace,
) -> AccountQuota {
    let shell_env = match shell_env {
        Ok(shell_env) => shell_env,
        Err(err) => return unavailable_quota(key, shell_environment_failed(err)),
    };
    let ops = provider(key.agent).accounts();
    let config_dir = key.config_dir.as_deref().map(Path::new);
    let reading = ops.map_or(SignInReading::CannotTell, |ops| {
        ops.sign_in_state(config_dir, shell_env)
    });
    let (email, unavailable) = match reading {
        // The email of the sign-in reading, else the one the provider's email reader finds.
        SignInReading::SignedIn { email } => (
            email.or_else(|| ops.and_then(|ops| ops.email(config_dir, shell_env))),
            None,
        ),
        SignInReading::SignedOut => {
            trace.reason = Some("the provider reads the account as signed out".to_string());
            (None, Some(not_signed_in(key.agent)))
        }
        SignInReading::CannotTell => {
            trace.sign_in_unknown = true;
            (None, None)
        }
    };
    AccountQuota {
        email,
        unavailable,
        ..empty_reading(key)
    }
}

/// The account's configuration directory when it is gone. Looked for before anything is run:
/// Claude Code and Grok Build would create the directory, empty, and then call the account not
/// signed in, and a poll or a kick would keep bringing back one a user deleted. Only `NotFound`
/// says it is gone: a directory that cannot be looked at, or a regular file in its place, is left
/// to the CLI to report. The default account pins nothing, so Codex's own refusal of a missing
/// home is what tells that case (see `probe`).
fn missing_config_dir(key: &Key) -> Option<&str> {
    key.config_dir
        .as_deref()
        .filter(|dir| crate::accounts::shared_config::is_missing(Path::new(dir)))
}

/// Kicks one account in the shell environment `shell` gives, unless its directory is gone: the
/// reading after the kick records that. Blocking: it runs a subprocess. Setting `cancel` stops it,
/// and a kick begun with it set is refused before anything is run.
fn start_windows(
    key: &Key,
    shell: &(dyn Fn() -> anyhow::Result<HashMap<String, String>> + Send + Sync),
    run_homes: &Path,
    cancel: &AtomicBool,
) -> anyhow::Result<()> {
    if cancel.load(Ordering::Relaxed) {
        anyhow::bail!("the kick was cancelled before it started");
    }
    if let Some(dir) = missing_config_dir(key) {
        anyhow::bail!("the account's configuration directory {dir} does not exist");
    }
    let shell_env = shell().context("the shell environment could not be captured")?;
    kick(
        key.agent,
        &shell_env,
        key.config_dir.as_deref().map(Path::new),
        run_homes,
        KICK_TIMEOUT,
        cancel,
    )
}

fn unavailable_quota(key: &Key, unavailable: QuotaUnavailable) -> AccountQuota {
    AccountQuota {
        unavailable: Some(unavailable),
        ..empty_reading(key)
    }
}

/// A reading of `key`'s account at this moment holding nothing: no plan, email, windows or reason.
fn empty_reading(key: &Key) -> AccountQuota {
    AccountQuota {
        agent: key.agent,
        account: key.account.clone(),
        fetched_at: now_millis(),
        plan: None,
        email: None,
        windows: Vec::new(),
        unavailable: None,
        reset_credits: None,
    }
}

#[cfg(test)]
mod tests;
