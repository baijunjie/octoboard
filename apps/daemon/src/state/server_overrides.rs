//! Which of the extension library's MCP servers an agent kept its own server of the name in place
//! of, as of its last launch per account and project, for the library's listing to show
//! (`protocol::ServerOverriddenBy`). Memory only: a launch reads the agent's own configuration
//! again, so the record is made anew by the next launch and a daemon that restarts shows none until
//! then.

use super::AppState;
use crate::protocol::{AgentId, ServerOverriddenBy, ServerOverrideSource};

/// An agent's launches are told apart by account and project.
pub(super) type OverrideKey = (AgentId, Option<String>, Option<String>);

impl AppState {
    /// Records the servers the launch of `agent` under `account` for `project` (the id of the
    /// project of a project session) kept its own of, in place of what the previous launch of that
    /// agent, account and project recorded. Answers whether what the listing shows changed.
    pub fn record_server_overrides(
        &self,
        agent: AgentId,
        account: Option<String>,
        project: Option<String>,
        overridden: Vec<(String, ServerOverrideSource)>,
    ) -> bool {
        let mut records = self
            .server_overrides
            .lock()
            .expect("server overrides lock poisoned");
        let key = (agent, account, project);
        let before = records.get(&key).cloned().unwrap_or_default();
        if before == overridden {
            return false;
        }
        if overridden.is_empty() {
            records.remove(&key);
        } else {
            records.insert(key, overridden);
        }
        true
    }

    /// Drops what is recorded for the projects `ids`, whose records are gone; whether it held any,
    /// in which case the caller announces the library, whose listing carried it.
    #[must_use]
    pub fn forget_server_overrides_of_projects(&self, ids: &[impl AsRef<str>]) -> bool {
        self.forget_server_overrides_where(|_, project| {
            project.is_some_and(|project| ids.iter().any(|id| id.as_ref() == project))
        })
    }

    /// Drops what is recorded for the account `id`, whose record is gone; whether it held any, as
    /// [`Self::forget_server_overrides_of_projects`].
    #[must_use]
    pub fn forget_server_overrides_of_account(&self, id: &str) -> bool {
        self.forget_server_overrides_where(|account, _| account == Some(id))
    }

    fn forget_server_overrides_where(
        &self,
        forgotten: impl Fn(Option<&str>, Option<&str>) -> bool,
    ) -> bool {
        let mut records = self
            .server_overrides
            .lock()
            .expect("server overrides lock poisoned");
        let before = records.len();
        records
            .retain(|(_, account, project), _| !forgotten(account.as_deref(), project.as_deref()));
        records.len() != before
    }

    /// The agents that kept their own server named `name`, sorted and without repeats; a project
    /// is named only for its own configuration's.
    pub fn overridden_by(&self, name: &str) -> Vec<ServerOverriddenBy> {
        let records = self
            .server_overrides
            .lock()
            .expect("server overrides lock poisoned");
        let mut found: Vec<ServerOverriddenBy> = Vec::new();
        let all = records
            .iter()
            .flat_map(|((agent, account, project), overridden)| {
                overridden
                    .iter()
                    .filter(|(server, _)| server == name)
                    .map(|(_, source)| ServerOverriddenBy {
                        agent: *agent,
                        account: account.clone(),
                        source: *source,
                        project: project
                            .clone()
                            .filter(|_| *source == ServerOverrideSource::ProjectConfig),
                    })
            });
        for entry in all {
            if !found.contains(&entry) {
                found.push(entry);
            }
        }
        found.sort_by_key(|entry| {
            (
                format!("{:?}", entry.agent),
                entry.account.clone(),
                entry.source,
                entry.project.clone(),
            )
        });
        found
    }
}

#[cfg(test)]
mod tests;
