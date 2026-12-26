//! Listing the skills a session's agent offers (`list_session_skills`), for the picker a client
//! shows when the user types the agent's skill prefix. Which skills there are is the provider's to
//! say (`AgentProvider::skills`); this gives it the launch's own view: the session's working
//! directory, the shell environment with the session's account directory exported as a launch
//! exports it, the compatibility sources its launch settings turn on, and the extension library's
//! packages its assignment rules resolve, as its provider takes them natively, or those the
//! running launch's agent took where it was asked. The scan reads the
//! disk, so it runs on a thread of its own and is waited for only until [`SCAN_DEADLINE`].

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;

use super::launch::{launch_provider_settings, session_cwd};
use crate::adapter::{compatibility_sources_of, config_dir_export_of, provider, SkillScope};
use crate::extensions::launch::LaunchExtensions;
use crate::protocol::{error_code, AgentId, CodedError, Event, SessionSkill};
use crate::state::AppState;

/// How long a listing is waited for; a directory that stalls past it refuses the request with `session_skills_timed_out`.
const SCAN_DEADLINE: Duration = Duration::from_secs(5);

pub(super) async fn list_session_skills(
    state: &Arc<AppState>,
    request_id: Option<String>,
    session: String,
) -> Result<Option<Event>> {
    let record = state.session_record(&session)?;
    let agent = record.agent;
    let skills = if agent.descriptor().capabilities.skill_mention.is_none() {
        Vec::new()
    } else {
        let cwd = session_cwd(state, &record)?;
        let settings = launch_provider_settings(state, &record)?;
        let pinned = record.config_dir.clone();
        // What a launch now would be given; read only, so nothing is recorded as the session's.
        let resolved = state
            .store
            .resolve_extensions(&record.workspace_id, record.kind, agent)?;
        let tools = state.host_tools.get();
        // The scheduled snapshot, which never forks a login shell; a failed one reads the agent's
        // default configuration directory.
        let shell_env = tools.scheduled_shell_env;
        let given = state
            .live_session(&session)
            .map(|live| live.given_skills.clone())
            .unwrap_or_default();
        let (owned, key, scanned) = (state.clone(), session.clone(), cwd.clone());
        let found = tokio::task::spawn_blocking(move || -> Result<Option<Vec<SessionSkill>>> {
            let mut env = shell_env().unwrap_or_default();
            export_account_dir(&mut env, agent, pinned.as_deref().map(Path::new))?;
            let sources = compatibility_sources_of(agent, &settings);
            let pass = crate::blocking_pass::within_deadline(
                &owned.skill_scans,
                HashMap::from([(key, vec![()])]),
                SCAN_DEADLINE,
                move |()| {
                    let sources = sources.clone();
                    let (extensions, _) = LaunchExtensions::gather(&resolved).for_provider(
                        agent.descriptor().capabilities.extensions,
                        agent.descriptor().capabilities.connector_cwd,
                    );
                    let scope = SkillScope::new(&env, &scanned, &sources)
                        .with_extensions(&extensions)
                        .with_given(&given);
                    Some(provider(agent).skills(&scope))
                },
            );
            Ok(pass.found.into_iter().next().map(|(_, skills)| skills))
        })
        .await??;
        // Never an empty list for a scan that did not finish: a directory did not answer.
        found.ok_or_else(|| {
            CodedError::raised(
                error_code::SESSION_SKILLS_TIMED_OUT,
                format!("listing the skills for `{}` timed out", cwd.display()),
                &[],
            )
        })?
    };
    Ok(Some(Event::SessionSkillsListed {
        id: request_id,
        session,
        skills,
    }))
}

/// Puts the session's pinned account directory into `env` as its agent's own variable names it,
/// as a launch does; a session on the default account leaves `env` as it is. Refused for a
/// directory the variable cannot name, rather than listing the default account's skills for it.
fn export_account_dir(
    env: &mut HashMap<String, String>,
    agent: AgentId,
    pinned: Option<&Path>,
) -> Result<()> {
    if let Some(dir) = pinned {
        let (var, value) = config_dir_export_of(agent, dir)?;
        env.insert(var, value);
    }
    Ok(())
}

#[cfg(test)]
mod tests;
