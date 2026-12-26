//! The agent and account of a session one session starts for another.

use std::sync::Arc;

use anyhow::Result;

use super::automatic::{automatic_open_choice, opening_choice};
use super::standing::agent_can_open;
use super::{session_account, session_agent};
use crate::protocol::{AgentId, Project, Session, SessionKind, Workspace};
use crate::state::AppState;

/// The agent and the account of a session `caller` starts in `project` of `workspace` (none for a
/// hub session), for the agent the call names (`chosen_agent`) or none. `named_account` reads
/// the account the call names, for the agent the session will be of, which is settled first, as
/// `Some(account)` (`Some(None)` the default account) or `None` when the call names none. Returns
/// the agent to open with, `None` leaving it to the project's default agent, else the workspace's,
/// and the account: the one the call names, else what [`automatic_open_choice`] picks among the
/// settled agent's, `None` when it picks nothing.
pub(crate) fn choice_for_started_session(
    state: &Arc<AppState>,
    caller: &Session,
    workspace: &Workspace,
    project: Option<&Project>,
    chosen_agent: Option<AgentId>,
    named_account: impl FnOnce(AgentId) -> Result<Option<Option<String>>>,
) -> Result<(Option<AgentId>, Option<Option<String>>)> {
    // Only in the caller's own workspace does a session follow the caller's agent and account:
    // another workspace is set up apart, and its sessions run on what it and its projects set. A
    // hub session does not follow its own agent into a project either: the project's default
    // agent is what its sessions run on, unless the call names one.
    let in_own_workspace = caller.workspace_id == workspace.id;
    let follows_callers_agent =
        in_own_workspace && !(caller.kind == SessionKind::Hub && project.is_some());
    let agent = match chosen_agent {
        Some(agent) => Some(agent),
        None if follows_callers_agent && agent_can_open(state, caller.agent)? => Some(caller.agent),
        None => None,
    };
    // An account is one agent's, so it is read for the agent the session will be of.
    let preferred = session_agent(agent, project, workspace);
    if let Some(account) = named_account(preferred)? {
        return Ok((agent, Some(account)));
    }
    // Work a session hands out goes on in the same agent and account unless the user asked
    // otherwise, so the caller's own account is what the session inherits in the caller's workspace.
    let inherited = in_own_workspace.then(|| (caller.agent, caller.account_id.clone()));
    Ok(
        match automatic_open_choice(state, preferred, workspace, project, inherited, false)? {
            Some((agent, account)) => (Some(agent), Some(account)),
            None => (agent, None),
        },
    )
}

/// The account a session of `agent` that `caller` started now in `project` of `workspace` (none for
/// a hub session) without naming an account would open on: [`choice_for_started_session`]'s
/// account, settled as the opening settles it ([`opening_choice`], then [`session_account`]). The
/// automatic choice can change before a later opening, as quotas move.
pub(crate) fn started_session_account(
    state: &Arc<AppState>,
    caller: &Session,
    workspace: &Workspace,
    project: Option<&Project>,
    agent: AgentId,
) -> Result<Option<String>> {
    let (_, chosen) =
        choice_for_started_session(state, caller, workspace, project, Some(agent), |_| Ok(None))?;
    let (agent, chosen) = opening_choice(state, agent, workspace, project, chosen, false)?;
    Ok(session_account(state, agent, workspace, project, chosen)?.0)
}
