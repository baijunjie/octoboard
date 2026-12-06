//! The connectors' part of the clean-up before Octoboard is uninstalled
//! (`crate::coordinator::system_changes`): every item they keep in the system's credential store
//! (service [`crate::extensions::secrets::SERVICE`]: the secrets of environment variables and
//! headers, OAuth client secrets and OAuth tokens), which deleting the application does not remove.
//!
//! One item of the clean-up is one connector, however many items of the store it has. Clearing
//! removes each item of the connector from the store and then records what is gone: a secret
//! removed reads as not set and an OAuth sign-in whose tokens are removed reads as signed out, so
//! the connector is left as a user who had cleared its secrets by hand would find it, to be filled
//! in again. An item the store cannot remove keeps its record; the connector is then answered with
//! the failure and stays listed. The store cannot list its items, so only those the database
//! refers to are known: an item nothing refers to is not removed here.

use std::sync::Arc;

use anyhow::Result;

use super::{announce, lock_library_writes};
use crate::coordinator::system_changes::{
    ClearAll, Exception, SystemChange, SystemChangeFailure, SystemChangeResult,
};
use crate::protocol::{error_parts, ConnectorSignInOutcome, Event};
use crate::state::AppState;
use crate::store::{ConnectorStoredSecrets, Store};

/// The connectors' items in the credential store as the daemon registers them for the clean-up.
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

/// The connectors that have an item in the credential store, read from the database alone.
fn in_effect(store: &Store) -> Result<Vec<SystemChange>> {
    Ok(store
        .connectors_with_stored_secrets()?
        .iter()
        .map(change_of)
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
        tokio::task::spawn_blocking(move || state.store.connectors_with_stored_secrets()).await??
    };
    let mut results = Vec::with_capacity(connectors.len());
    for connector in connectors {
        // Held while the connector's items are read and removed, so that a refresh of its token
        // does not swap a fresh item in between: it would be left behind with a record to match.
        let _refreshing = state.connector_auth.refreshing.lock().await;
        let state = state.clone();
        let found = tokio::task::spawn_blocking(move || -> Result<Option<SystemChangeResult>> {
            let now = state
                .store
                .connectors_with_stored_secrets()?
                .into_iter()
                .find(|now| now.id == connector.id);
            Ok(now.map(|now| clear(&state, &now)))
        })
        .await??;
        results.extend(found);
    }
    Ok(results)
}

fn clear(state: &Arc<AppState>, connector: &ConnectorStoredSecrets) -> SystemChangeResult {
    if let Some(run) = state.connector_auth.cancel_waiting(&connector.id) {
        announce(state);
        state.broadcast(Event::ConnectorSignInEnded {
            extension: connector.id.clone(),
            run,
            outcome: ConnectorSignInOutcome::Cancelled,
            error: None,
        });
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
        if let Err(err) = state
            .store
            .forget_connector_secrets(&connector.id, &removed)
        {
            failure.get_or_insert(err.into());
        }
        state.connector_auth.forget_sessions(&connector.id);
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
