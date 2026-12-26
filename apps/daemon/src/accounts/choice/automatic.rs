//! Choosing a new session's agent and account, and the accounts of an agent in the order the choice
//! weighs them.

use std::sync::Arc;

use anyhow::Result;

use super::session_account;
use super::standing::{
    agent_can_open, agent_is_available, blocked_by, candidate_dir, cannot_open, CannotOpen,
};
use crate::accounts::quotas;
use crate::protocol::{AgentId, Project, Workspace};
use crate::state::AppState;
use crate::time::now_millis;

/// The agents an opening whose agent starts at `preferred` takes in turn: `preferred`, then, with
/// `other_agents`, the other added agents in the order they were added, whether or not each can
/// open a session.
fn agents_in_order(
    state: &Arc<AppState>,
    preferred: AgentId,
    other_agents: bool,
) -> Result<Vec<AgentId>> {
    let mut agents = vec![preferred];
    if other_agents {
        let added = state
            .store
            .added_agents()?
            .unwrap_or_else(|| AgentId::ALL.to_vec());
        agents.extend(added.into_iter().filter(|agent| *agent != preferred));
    }
    Ok(agents)
}

/// [`agents_in_order`] without one that is not added or is known to be missing.
fn agents_to_try(
    state: &Arc<AppState>,
    preferred: AgentId,
    other_agents: bool,
) -> Result<Vec<AgentId>> {
    let mut openable = Vec::new();
    for agent in agents_in_order(state, preferred, other_agents)? {
        if agent_can_open(state, agent)? {
            openable.push(agent);
        }
    }
    Ok(openable)
}

/// The agent an opening that starts at `preferred` and may go on to the other added agents runs on
/// as far as the agents alone decide it, whatever their accounts: `preferred` unless it is missing
/// or not added and another one is not.
pub(crate) fn first_openable_agent(state: &Arc<AppState>, preferred: AgentId) -> Result<AgentId> {
    Ok(agents_to_try(state, preferred, true)?
        .first()
        .copied()
        .unwrap_or(preferred))
}

/// Chooses the agent and account of a new session that names no account. Every usable account of
/// an agent comes before the next agent ([`agents_to_try`]; `other_agents` is set only for a
/// scheduled task that leaves its agent to the run, every other opening keeping to its agent). An
/// agent's account is, first, while `auto_select_account` is on, the one whose weekly quota is to
/// be spent first ([`preferred_weekly_account`]); then the one it inherits: `inherited`, for its
/// agent, else the project's or workspace's ([`session_account`]); then the first in the saved order
/// ([`account_candidates`]). The setting decides only where the choice starts, never whether it
/// moves on to another account.
///
/// With no usable account anywhere, one kept off by a used-up quota alone is taken, as a session
/// may open on it, agent by agent in the same order: while the setting is on the one that becomes
/// usable soonest ([`soonest_available_account`]), else the inherited one, then the saved order.
/// `None` when there is none of those either.
///
/// The clients settle a dialog's first account by the same rule (`agentOpeningChoice` in
/// `packages/ui/src/accounts/openingChoice.ts`, `AccountRules.agentOpening` in the iOS app's
/// `AccountChoices.swift`). The cases in `apps/daemon/testdata/opening_account_cases.json` pin the
/// three together.
pub(crate) fn automatic_open_choice(
    state: &Arc<AppState>,
    preferred: AgentId,
    workspace: &Workspace,
    project: Option<&Project>,
    inherited: Option<(AgentId, Option<String>)>,
    other_agents: bool,
) -> Result<Option<(AgentId, Option<String>)>> {
    let by_reset = state.store.auto_select_account()?;
    let agents = agents_to_try(state, preferred, other_agents)?;
    let in_order = |agent: AgentId| -> Result<Vec<Option<String>>> {
        let mut accounts = Vec::new();
        if let Some((_, account)) = inherited.as_ref().filter(|(of, _)| *of == agent) {
            accounts.push(account.clone());
        }
        accounts.push(session_account(state, agent, workspace, project, None)?.0);
        accounts.extend(account_candidates(state, agent)?);
        Ok(accounts)
    };
    for &agent in &agents {
        if by_reset {
            if let Some(account) = preferred_weekly_account(state, agent)? {
                return Ok(Some((agent, account)));
            }
        }
        for account in in_order(agent)? {
            if cannot_open(state, agent, account.as_deref())?.is_none() {
                return Ok(Some((agent, account)));
            }
        }
    }
    for &agent in &agents {
        if by_reset {
            if let Some(account) = soonest_available_account(state, agent)? {
                return Ok(Some((agent, account)));
            }
            continue;
        }
        for account in in_order(agent)? {
            if used_up_alone(state, agent, account.as_deref())?.is_some() {
                return Ok(Some((agent, account)));
            }
        }
    }
    Ok(None)
}

/// The agent and the account an opening of `preferred` takes, before its account is resolved
/// against the project and workspace ([`session_account`]): `preferred` and the account the opening
/// names (`named`, `Some(None)` the default account), or what [`automatic_open_choice`] picks for
/// one that names none (`None`), of `preferred` alone unless `other_agents`. The account is `None`
/// when nothing could be picked.
pub(crate) fn opening_choice(
    state: &Arc<AppState>,
    preferred: AgentId,
    workspace: &Workspace,
    project: Option<&Project>,
    named: Option<Option<String>>,
    other_agents: bool,
) -> Result<(AgentId, Option<Option<String>>)> {
    if named.is_some() {
        return Ok((preferred, named));
    }
    Ok(
        match automatic_open_choice(state, preferred, workspace, project, None, other_agents)? {
            Some((agent, account)) => (agent, Some(account)),
            None => (preferred, None),
        },
    )
}

/// What an opening that names no account passed over.
pub(super) enum PassedOver {
    /// An agent that is not installed.
    Agent(AgentId),
    /// An account (`None` the default account) that cannot be used, and why.
    Account(AgentId, Option<String>, CannotOpen),
}

/// What [`automatic_open_choice`] passes over from `preferred`, agent by agent: each account that
/// cannot be used, and each agent that is not installed. For the refusal of an opening that found
/// no account.
pub(super) fn passed_over(
    state: &Arc<AppState>,
    preferred: AgentId,
    other_agents: bool,
) -> Result<Vec<PassedOver>> {
    let mut passed = Vec::new();
    for agent in agents_in_order(state, preferred, other_agents)? {
        if !agent_is_available(state, agent) {
            passed.push(PassedOver::Agent(agent));
            continue;
        }
        if !state.store.agent_is_added(agent)? {
            continue;
        }
        for account in account_candidates(state, agent)? {
            if let Some(why) = cannot_open(state, agent, account.as_deref())? {
                passed.push(PassedOver::Account(agent, account, why));
            }
        }
    }
    Ok(passed)
}

/// The used-up window of an account that nothing else keeps off: it is not turned off or logged
/// out, and no sharing change runs on it.
fn used_up_alone(
    state: &Arc<AppState>,
    agent: AgentId,
    account_id: Option<&str>,
) -> Result<Option<quotas::Exhausted>> {
    if account_id.is_some_and(|id| state.sharing_locked(id).is_some()) {
        return Ok(None);
    }
    Ok(match blocked_by(state, agent, account_id)? {
        Some(CannotOpen::QuotaUsedUp(exhausted)) => Some(exhausted),
        _ => None,
    })
}

/// Every account of `agent`, `None` the default account, in the order the user keeps them in
/// (`Store::account_order`), which the session dialog lists them in: where an automatic choice
/// finds candidates alike, the earlier one wins. Accounts the saved order does not name follow, the
/// default account first and then the stored accounts as they are kept. The window's dialogs rank
/// in the same order to preselect what this would pick
/// (`packages/ui/src/accounts/accountRanking.ts` and `openingChoice.ts`, and the iOS app's
/// `AccountChoices.swift`), so a change to the ranking or its order is made on every side.
fn account_candidates(state: &Arc<AppState>, agent: AgentId) -> Result<Vec<Option<String>>> {
    let mut candidates = vec![None];
    for account in state.store.list_accounts()? {
        if account.agent == agent {
            candidates.push(Some(account.id));
        }
    }
    let order = state.store.account_order(agent)?;
    candidates.sort_by_key(|candidate| {
        order
            .iter()
            .position(|id| id == candidate)
            .unwrap_or(usize::MAX)
    });
    Ok(candidates)
}

/// An account of an agent as a listing shows it.
pub(crate) struct Candidate {
    /// `None` for the default account.
    pub(crate) id: Option<String>,
    /// The account's directory; `None` for the default account, which has none of its own.
    pub(crate) config_dir: Option<String>,
    pub(crate) name: String,
    pub(crate) disabled: bool,
}

/// The accounts of `agent` in the order of [`account_candidates`], each as a listing shows it: the
/// default account under the name and the on/off setting the user gave it.
pub(crate) fn candidate_accounts(state: &Arc<AppState>, agent: AgentId) -> Result<Vec<Candidate>> {
    let stored = state.store.list_accounts()?;
    let mut listed = Vec::new();
    for id in account_candidates(state, agent)? {
        listed.push(match id {
            None => Candidate {
                id: None,
                config_dir: None,
                name: state.store.default_account_name(agent)?,
                disabled: state.store.account_disabled(agent, None)?,
            },
            Some(id) => {
                let Some(account) = stored
                    .iter()
                    .find(|account| account.agent == agent && account.id == id)
                else {
                    continue;
                };
                Candidate {
                    id: Some(id),
                    config_dir: Some(account.config_dir.clone()),
                    name: account.name.clone(),
                    disabled: account.disabled,
                }
            }
        });
    }
    Ok(listed)
}

/// The account of `agent` that becomes usable soonest, for a new session that leaves its account
/// out while `auto_select_account` is on and no account of the agent can be used. `Some(None)` is
/// the default account. Only an account kept off by a used-up quota alone qualifies (not one turned
/// off, logged out or with a sharing change running); it is usable when the window that blocks it
/// resets, and a blocking window with no reset time counts as never. The earlier candidate in
/// [`account_candidates`] keeps a tie. `None` when an account of the agent is usable, or none
/// qualifies.
pub(crate) fn soonest_available_account(
    state: &Arc<AppState>,
    agent: AgentId,
) -> Result<Option<Option<String>>> {
    let mut soonest: Option<(i64, Option<String>)> = None;
    for account_id in account_candidates(state, agent)? {
        if cannot_open(state, agent, account_id.as_deref())?.is_none() {
            return Ok(None);
        }
        let Some(exhausted) = used_up_alone(state, agent, account_id.as_deref())? else {
            continue;
        };
        let at = exhausted.resets_at.unwrap_or(i64::MAX);
        if soonest.as_ref().is_none_or(|(best, _)| at < *best) {
            soonest = Some((at, account_id));
        }
    }
    Ok(soonest.map(|(_, account)| account))
}

/// The account of `agent` to use when a new session leaves its account out and
/// `auto_select_account` is on. `Some(Some(id))` is a stored account, `Some(None)` the default
/// account, and `None` when no account has a weekly window that still has quota and resets
/// ahead, skipping a disabled account, one found logged out, and an account whose sharing change
/// is running (a launch on it would be refused as `account_sharing_in_progress`). The soonest
/// weekly reset wins, except that weekly resets less than one session window apart from the
/// soonest count as tied. Among the tied, an account whose 5-hour session window is running goes
/// first, then the sooner session reset, the sooner weekly reset and the larger remainder, in
/// that order (see [`quotas::preferred_signal`]); the earlier candidate in
/// [`account_candidates`] wins one that is still tied. Rank
/// from the reading held for the account's current directory. The list of readings carries no
/// directory, so one still stored under another directory would be chosen.
pub(crate) fn preferred_weekly_account(
    state: &Arc<AppState>,
    agent: AgentId,
) -> Result<Option<Option<String>>> {
    ranked_by_weekly(state, agent, &[], false)
}

/// The account a session that is to be moved off its own is switched to, without the accounts in
/// `except` (`None` the default account). For a provider with a quota window it is
/// [`preferred_weekly_account`] without those accounts; with `readable_only` also without an
/// account whose last attempt to read its quota failed, whatever the reading still holds: a
/// session is not moved onto an account that cannot be seen to have quota left. A provider with no
/// quota window has none to weigh, so it takes the first usable account in the saved order, and
/// `readable_only` does not apply to it: the default sign-in reading cannot tell, so requiring a
/// readable account would mean never switching.
pub(crate) fn switch_target_except(
    state: &Arc<AppState>,
    agent: AgentId,
    except: &[Option<String>],
    readable_only: bool,
) -> Result<Option<Option<String>>> {
    // A provider with no quota window has no quota to weigh: the first usable account in the
    // saved order is the target.
    if agent.descriptor().quota_windows.kinds.is_empty() {
        for account_id in account_candidates(state, agent)? {
            if !except.contains(&account_id)
                && cannot_open(state, agent, account_id.as_deref())?.is_none()
            {
                return Ok(Some(account_id));
            }
        }
        return Ok(None);
    }
    ranked_by_weekly(state, agent, except, readable_only)
}

/// The weekly-window ranking behind [`preferred_weekly_account`] and
/// [`switch_target_except`].
fn ranked_by_weekly(
    state: &Arc<AppState>,
    agent: AgentId,
    except: &[Option<String>],
    readable_only: bool,
) -> Result<Option<Option<String>>> {
    let mut candidates = account_candidates(state, agent)?;
    candidates.retain(|candidate| !except.contains(candidate));
    let now = now_millis();
    let mut signals = Vec::new();
    let mut accounts = Vec::new();
    for account_id in candidates {
        if cannot_open(state, agent, account_id.as_deref())?.is_some() {
            continue;
        }
        let Some(config_dir) = candidate_dir(state, agent, account_id.as_deref())? else {
            continue;
        };
        let Some(quota) =
            state
                .account_quotas
                .held(agent, account_id.as_deref(), config_dir.as_deref())
        else {
            continue;
        };
        if readable_only && quota.unavailable.is_some() {
            continue;
        }
        let Some(signal) = quotas::AccountSignal::of(&quota.windows, now) else {
            continue;
        };
        signals.push(signal);
        accounts.push(account_id);
    }
    Ok(quotas::preferred_signal(&signals).map(|index| accounts.swap_remove(index)))
}
