//! Remembers which launch contexts a listing can check against the current provider configuration.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use anyhow::{bail, Result};

use super::AppState;
use crate::adapter::ServerOverrideCheck;
use crate::blocking_pass::{within_deadline, StalledPasses};
use crate::protocol::{AgentId, ServerOverriddenBy, ServerOverrideSource};

/// An agent's launches are told apart by account and project.
pub(super) type OverrideKey = (AgentId, Option<String>, Option<String>);

struct Check {
    input: Arc<ServerOverrideCheck>,
    latest: Vec<(String, ServerOverrideSource)>,
}

#[derive(Default)]
pub(super) struct ServerOverrides {
    checks: Mutex<HashMap<OverrideKey, Check>>,
    refreshing: Mutex<bool>,
    refreshed: Condvar,
    stalled: StalledPasses<(PathBuf, PathBuf)>,
}

const READ_DEADLINE: Duration = Duration::from_secs(1);

struct Refresh<'a>(&'a ServerOverrides);

impl Drop for Refresh<'_> {
    fn drop(&mut self) {
        let mut refreshing = self
            .0
            .refreshing
            .lock()
            .expect("server overrides refresh lock poisoned");
        *refreshing = false;
        self.0.refreshed.notify_all();
    }
}

impl AppState {
    /// Replaces the check for the last launch in the same agent, account and project.
    pub fn record_server_overrides(
        &self,
        agent: AgentId,
        account: Option<String>,
        project: Option<String>,
        check: Option<ServerOverrideCheck>,
    ) -> bool {
        let mut records = self
            .server_overrides
            .checks
            .lock()
            .expect("server overrides lock poisoned");
        let key = (agent, account, project);
        match check {
            Some(check) if records.get(&key).is_none_or(|entry| *entry.input != check) => {
                records.insert(
                    key,
                    Check {
                        input: Arc::new(check),
                        latest: Vec::new(),
                    },
                );
                true
            }
            Some(_) => false,
            None => records.remove(&key).is_some(),
        }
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
            .checks
            .lock()
            .expect("server overrides lock poisoned");
        let before = records.len();
        records
            .retain(|(_, account, project), _| !forgotten(account.as_deref(), project.as_deref()));
        records.len() != before
    }

    /// Reads current configuration on demand. Overlapping reads share the in-flight result.
    pub fn refresh_server_overrides(
        &self,
        read: impl Fn(AgentId, &ServerOverrideCheck) -> Vec<(String, ServerOverrideSource)>
            + Send
            + Sync
            + 'static,
    ) -> Result<bool> {
        let overrides = &self.server_overrides;
        let mut refreshing = overrides
            .refreshing
            .lock()
            .expect("server overrides refresh lock poisoned");
        if *refreshing {
            let (_refreshing, waited) = overrides
                .refreshed
                .wait_timeout_while(refreshing, READ_DEADLINE * 2, |active| *active)
                .expect("server overrides refresh lock poisoned");
            if waited.timed_out() {
                bail!("timed out waiting for the MCP server configuration check");
            }
            return Ok(false);
        }
        *refreshing = true;
        drop(refreshing);
        let _refresh = Refresh(overrides);
        let mut due: HashMap<_, Vec<_>> = HashMap::new();
        for (key, entry) in &*self
            .server_overrides
            .checks
            .lock()
            .expect("server overrides lock poisoned")
        {
            let paths = (entry.input.config_home.clone(), entry.input.cwd.clone());
            due.entry(paths)
                .or_default()
                .push((key.clone(), Arc::clone(&entry.input)));
        }
        let pass = within_deadline(
            &self.server_overrides.stalled,
            due,
            READ_DEADLINE,
            move |(key, input)| Some(read(key.0, input)),
        );
        let mut changed = false;
        for ((key, input), latest) in pass.found {
            let mut records = self
                .server_overrides
                .checks
                .lock()
                .expect("server overrides lock poisoned");
            if let Some(entry) = records
                .get_mut(&key)
                .filter(|entry| Arc::ptr_eq(&entry.input, &input))
            {
                if entry.latest != latest {
                    entry.latest = latest;
                    changed = true;
                }
            }
        }
        Ok(changed)
    }

    pub fn current_server_overrides(&self) -> HashMap<String, Vec<ServerOverriddenBy>> {
        let records = self
            .server_overrides
            .checks
            .lock()
            .expect("server overrides lock poisoned");
        let mut all: HashMap<String, Vec<ServerOverriddenBy>> = HashMap::new();
        for ((agent, account, project), check) in &*records {
            for (server, source) in &check.latest {
                let entry = ServerOverriddenBy {
                    agent: *agent,
                    account: account.clone(),
                    source: *source,
                    project: project
                        .clone()
                        .filter(|_| *source == ServerOverrideSource::ProjectConfig),
                };
                let found = all.entry(server.clone()).or_default();
                if !found.contains(&entry) {
                    found.push(entry);
                }
            }
        }
        for found in all.values_mut() {
            found.sort_by_key(|entry| {
                (
                    format!("{:?}", entry.agent),
                    entry.account.clone(),
                    entry.source,
                    entry.project.clone(),
                )
            });
        }
        all
    }
}

#[cfg(test)]
mod tests;
