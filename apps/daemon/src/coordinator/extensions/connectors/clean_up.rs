//! The connectors' and the plugins' MCP servers' part of the clean-up before Octoboard is uninstalled
//! (`crate::coordinator::system_changes`): every item they keep in the system's credential store
//! (service [`crate::extensions::secrets::SERVICE`]) or in Octoboard's secrets file (the secrets of
//! environment variables and headers, OAuth client secrets and OAuth tokens), which deleting the
//! application does not remove.
//!
//! One item of the clean-up is one connector, or one plugin whose MCP servers were given secrets or a
//! sign-in, however many items of the store it has. Clearing
//! removes each item of the connector from the store and then records what is gone: a secret
//! removed reads as not set and an OAuth sign-in whose tokens are removed reads as signed out, so
//! the connector is left as a user who had cleared its secrets by hand would find it, to be filled
//! in again. An item the store cannot remove keeps its record; the connector is then answered with
//! the failure and stays listed. The store cannot list its items, so only those the database
//! refers to are known: an item nothing refers to is not removed here.

use std::sync::Arc;

use anyhow::Result;

use super::sign_in::Subject;
use super::{announce, lock_library_writes};
use crate::coordinator::system_changes::{
    ClearAll, Exception, SystemChange, SystemChangeFailure, SystemChangeResult,
};
use crate::protocol::{error_parts, ConnectorSignInOutcome};
use crate::state::AppState;
use crate::store::{ConnectorStoredSecrets, Store};

/// The connectors' items in the credential store or the secrets file as the daemon registers them
/// for the clean-up.
pub const EXCEPTION: Exception = Exception {
    kind: "connector_secrets",
    in_effect,
    clear_all: clear_all_boxed,
};

fn change_of(connector: &ConnectorStoredSecrets) -> SystemChange {
    SystemChange::ConnectorSecrets {
        extension: connector.id.clone(),
        name: connector.name.clone(),
        items: connector.references.len(),
    }
}

/// Every connector and plugin that has an item in the credential store or the secrets file, each
/// with whether it is a plugin, read from the database alone.
fn with_items(store: &Store) -> Result<Vec<(ConnectorStoredSecrets, bool)>> {
    let mut all: Vec<(ConnectorStoredSecrets, bool)> = store
        .connectors_with_stored_secrets()?
        .into_iter()
        .map(|connector| (connector, false))
        .collect();
    all.extend(
        store
            .plugins_with_stored_secrets()?
            .into_iter()
            .map(|plugin| (plugin, true)),
    );
    Ok(all)
}

/// The connectors and plugins that have an item in the credential store or the secrets file.
fn in_effect(store: &Store) -> Result<Vec<SystemChange>> {
    Ok(with_items(store)?
        .iter()
        .map(|(connector, _)| change_of(connector))
        .collect())
}

fn clear_all_boxed(state: &Arc<AppState>) -> ClearAll<'_> {
    Box::pin(clear_all(state))
}

/// Removes every item of every connector, one connector after another, and answers what became of
/// each: the failure of the first item the store would not remove, for a connector it stays listed
/// by.
async fn clear_all(state: &Arc<AppState>) -> Result<Vec<SystemChangeResult>> {
    let connectors = {
        let state = state.clone();
        tokio::task::spawn_blocking(move || with_items(&state.store)).await??
    };
    let mut results = Vec::with_capacity(connectors.len());
    for (connector, is_plugin) in connectors {
        // Held while the connector's items are read and removed, so that a refresh of its token
        // does not swap a fresh item in between: it would be left behind with a record to match.
        let _refreshing = state.connector_auth.refreshing.lock().await;
        let state = state.clone();
        let found = tokio::task::spawn_blocking(move || -> Result<Option<SystemChangeResult>> {
            let now = with_items(&state.store)?
                .into_iter()
                .find(|(now, plugin)| now.id == connector.id && *plugin == is_plugin);
            Ok(now.map(|(now, plugin)| clear(&state, &now, plugin)))
        })
        .await??;
        results.extend(found);
    }
    Ok(results)
}

fn clear(
    state: &Arc<AppState>,
    connector: &ConnectorStoredSecrets,
    is_plugin: bool,
) -> SystemChangeResult {
    let subjects: Vec<Subject> = if is_plugin {
        state
            .store
            .get_extension(&connector.id)
            .ok()
            .flatten()
            .map(|package| package.servers)
            .unwrap_or_default()
            .into_iter()
            .map(|server| Subject::new(connector.id.clone(), Some(server)))
            .collect()
    } else {
        vec![Subject::new(connector.id.clone(), None)]
    };
    for subject in &subjects {
        if let Some(run) = state.connector_auth.cancel_waiting(&subject.key()) {
            announce(state);
            state.broadcast(subject.ended(run, ConnectorSignInOutcome::Cancelled, None));
        }
    }
    let mut removed = Vec::new();
    let mut failure: Option<anyhow::Error> = None;
    for reference in &connector.references {
        match state.secrets.remove(reference) {
            Ok(()) => removed.push(reference.clone()),
            Err(err) => {
                failure.get_or_insert(err);
            }
        }
    }
    if !removed.is_empty() {
        let _writes = lock_library_writes();
        let forgotten = if is_plugin {
            state.store.forget_plugin_secrets(&connector.id, &removed)
        } else {
            state
                .store
                .forget_connector_secrets(&connector.id, &removed)
        };
        if let Err(err) = forgotten {
            failure.get_or_insert(err.into());
        }
        for subject in &subjects {
            state.connector_auth.forget_sessions(&subject.key());
        }
        announce(state);
    }
    SystemChangeResult {
        change: change_of(connector),
        failure: failure.map(|err| {
            let (code, params, message) = error_parts(&err);
            SystemChangeFailure {
                code,
                params,
                message,
            }
        }),
        kept: None,
    }
}

#[cfg(test)]
mod tests;
