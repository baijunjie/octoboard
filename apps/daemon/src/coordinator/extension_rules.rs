//! The client requests on the assignment rules of the extension library's packages
//! (`crate::protocol::ExtensionRule`): reading a package's rules and replacing them. A replacement
//! reaches new and restarted sessions only, and every client hears of it, and of a workspace
//! deletion taking the workspace out of the rules naming it, from an `extension_rules` broadcast.

use std::sync::Arc;

use anyhow::Result;

use crate::protocol::{Event, ExtensionRule, EXTENSION_MAX_RULES};
use crate::state::AppState;
use crate::store::PackageRules;

/// Answers `get_extension_rules`.
pub fn get(
    state: &Arc<AppState>,
    request_id: Option<String>,
    extension: String,
) -> Result<Option<Event>> {
    let rules = state.store.extension_rules_at_revision(&extension)?;
    Ok(Some(rules_event(request_id, extension, rules)))
}

/// `set_extension_rules`: replaces the package's rules, unless `base_revision` names a revision
/// they are no longer at, answers with them as stored and tells every client. Taken under the
/// library's writes lock, as every change to a package is, so that it is never lost to one made
/// beside it.
pub async fn set(
    state: &Arc<AppState>,
    request_id: Option<String>,
    extension: String,
    rules: Vec<ExtensionRule>,
    base_revision: Option<i64>,
) -> Result<Option<Event>> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        let stored = {
            let _writes = super::extensions::lock_library_writes();
            state
                .store
                .replace_extension_rules(&extension, &rules, base_revision)?;
            state.store.extension_rules_at_revision(&extension)?
        };
        state.broadcast(rules_event(None, extension.clone(), stored.clone()));
        Ok(Some(rules_event(request_id, extension, stored)))
    })
    .await?
}

/// Tells every client the rules of each package of `packages` as they now stand, after a change
/// that was no replacement of them (a workspace deleted, which is taken out of the rules naming it). A package read
/// in vain is logged.
pub(super) fn announce(state: &AppState, packages: &[String]) {
    for package in packages {
        match state.store.extension_rules_at_revision(package) {
            Ok(stored) => state.broadcast(rules_event(None, package.clone(), stored)),
            Err(err) => {
                tracing::warn!(package = %package, "could not read a package's rules to announce them: {err:#}");
            }
        }
    }
}

fn rules_event(request_id: Option<String>, extension: String, stored: PackageRules) -> Event {
    Event::ExtensionRules {
        id: request_id,
        extension,
        rules: stored.rules,
        revision: stored.revision,
        max_rules: EXTENSION_MAX_RULES,
    }
}

#[cfg(test)]
mod tests;
