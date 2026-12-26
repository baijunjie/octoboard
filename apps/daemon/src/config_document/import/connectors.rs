//! Importing the document's connectors into the extension library: what inspecting says of each,
//! and creating them once the workspaces are, so a rule naming one of the document's workspaces binds
//! to the workspace the import created for it.
//!
//! A connector whose name the library has already, compared without regard to case, is kept as it
//! is and never modified, as an account of an existing name is (`accounts.rs`). Every other one is
//! created as `create_connector` creates one (`coordinator::extensions::create_imported_connector`),
//! with every secret not set, since a document carries no secret's value, and signed out; a
//! connector the request would refuse, or one whose name an earlier connector of the document has,
//! is reported as such instead.

use std::sync::Arc;

use anyhow::Result;

use super::progress::Progress;
use crate::config_document::connectors::{creation_input, secret_count};
use crate::coordinator;
use crate::protocol::{
    error_code, CodedError, ConfigurationDocument, ConnectorImportStatus, ConnectorOutcome,
    ConnectorServer, DocumentConnector, ExtensionOrigin, ExtensionRule, ImportFailure, ImportItem,
    ImportItemState, ImportedConnector, InspectedConnector, EXTENSION_MAX_RULES,
};
use crate::state::AppState;

/// Refuses, with what is wrong, connectors no export writes: a rule naming a workspace by a place the
/// document's workspaces do not have, or more rules than a package holds. Only a hand-edited document
/// meets this, and it is refused as unreadable before anything is created, the inspection included.
pub(super) fn check_connectors(
    document: &ConfigurationDocument,
) -> std::result::Result<(), String> {
    for connector in document.connectors.iter().flatten() {
        if connector.rules.len() > EXTENSION_MAX_RULES {
            return Err(format!(
                "the connector {:?} has {} rules; a connector has at most {EXTENSION_MAX_RULES}",
                connector.name,
                connector.rules.len()
            ));
        }
        if let Some(workspace) = connector
            .rules
            .iter()
            .filter_map(|rule| rule.workspaces.as_deref())
            .flatten()
            .find(|workspace| **workspace >= document.workspaces.len())
        {
            return Err(format!(
                "a rule of the connector {:?} names the workspace at {workspace}, which the document \
                 does not have",
                connector.name
            ));
        }
    }
    Ok(())
}

/// What importing each of `connectors` would do, in the document's order.
pub(super) fn inspect_connectors(
    state: &Arc<AppState>,
    connectors: &[DocumentConnector],
) -> Result<Vec<InspectedConnector>> {
    let mut inspected = Vec::new();
    for (index, connector) in connectors.iter().enumerate() {
        // A name an earlier connector of the document has fails whether or not the library has it,
        // as applying finds it: by then the earlier one may have been created.
        let (status, error) = if let Some(err) = earlier_of_name(connectors, index) {
            (
                ConnectorImportStatus::Invalid,
                Some(ImportFailure::of(&err)),
            )
        } else if existing(state, &connector.name)?.is_some() {
            (ConnectorImportStatus::Existing, None)
        } else if let Some(err) = refusal(connectors, index) {
            (
                ConnectorImportStatus::Invalid,
                Some(ImportFailure::of(&err)),
            )
        } else {
            (ConnectorImportStatus::New, None)
        };
        inspected.push(InspectedConnector {
            name: connector.name.clone(),
            description: connector.description.clone(),
            status,
            error,
            enabled: connector.enabled,
            secrets_to_set: secret_count(&connector.server),
            signs_in: matches!(
                connector.server,
                ConnectorServer::Remote { oauth: Some(_), .. }
            ),
        });
    }
    Ok(inspected)
}

/// Announces every connector of `connectors` as waiting, in their order.
pub(super) fn announce_connectors(connectors: &[DocumentConnector], progress: &Progress) {
    for connector in 0..connectors.len() {
        progress.waiting(ImportItem::Connector { connector });
    }
}

/// Creates each of `connectors` that the library has no connector of the name of, reporting each
/// as it goes; nothing fails the import as a whole. `workspaces` is the id of the workspace the import
/// created for each workspace of the document, in its order (`None` for one it did not create, and
/// empty when it created none): a rule naming a workspace binds to it, and one naming a workspace
/// that was not created is left out.
pub(super) async fn apply_connectors(
    state: &Arc<AppState>,
    connectors: Vec<DocumentConnector>,
    workspaces: &[Option<String>],
    progress: &Progress,
) -> Vec<ImportedConnector> {
    let mut imported = Vec::new();
    for (index, connector) in connectors.iter().enumerate() {
        let item = ImportItem::Connector { connector: index };
        let outcome = match earlier_of_name(connectors.as_slice(), index)
            .map_or_else(|| existing(state, &connector.name), Err)
        {
            Ok(Some(id)) => ImportedConnector {
                name: connector.name.clone(),
                status: ConnectorOutcome::Existing,
                extension: Some(id),
                error: None,
            },
            Ok(None) => {
                progress.report(item.clone(), ImportItemState::Creating);
                match create(state, connectors.as_slice(), index, workspaces).await {
                    Ok(id) => ImportedConnector {
                        name: connector.name.clone(),
                        status: ConnectorOutcome::Created,
                        extension: Some(id),
                        error: None,
                    },
                    Err(err) => failed(&connector.name, &err),
                }
            }
            Err(err) => failed(&connector.name, &err),
        };
        match &outcome.error {
            Some(failure) => progress.failed(item, failure),
            None => progress.report(item, ImportItemState::Done),
        }
        imported.push(outcome);
    }
    imported
}

/// Creates the `index`th of `connectors`, whose name no earlier one of the document has, and
/// answers the id it was given.
async fn create(
    state: &Arc<AppState>,
    connectors: &[DocumentConnector],
    index: usize,
    workspaces: &[Option<String>],
) -> Result<String> {
    let connector = connectors[index].clone();
    let rules: Vec<ExtensionRule> = connector
        .rules
        .iter()
        .filter_map(|rule| {
            let workspace_ids = match &rule.workspaces {
                None => None,
                Some(places) => {
                    let ids: Vec<String> = places
                        .iter()
                        .filter_map(|place| workspaces.get(*place).cloned().flatten())
                        .collect();
                    if ids.is_empty() {
                        return None;
                    }
                    Some(ids)
                }
            };
            Some(ExtensionRule {
                workspace_ids,
                session_kinds: rule.session_kinds,
                agents: rule.agents.clone(),
            })
        })
        .collect();
    let state = state.clone();
    let created = tokio::task::spawn_blocking(move || {
        coordinator::extensions::create_imported_connector(
            &state,
            &connector.name,
            connector.description.as_deref(),
            creation_input(connector.server),
            connector.enabled,
            &rules,
        )
    })
    .await??;
    Ok(created.id)
}

/// The id of the library's connector named `name`, compared without regard to case.
fn existing(state: &AppState, name: &str) -> Result<Option<String>> {
    Ok(state
        .store
        .extension_named(ExtensionOrigin::Created, None, name.trim())?)
}

/// Why the `index`th of `connectors` cannot be created: an earlier one of the document has its
/// name, or `create_connector` would refuse its name, description or server.
fn refusal(connectors: &[DocumentConnector], index: usize) -> Option<anyhow::Error> {
    if let Some(err) = earlier_of_name(connectors, index) {
        return Some(err);
    }
    let connector = &connectors[index];
    let checked = coordinator::extensions::checked_connector_name(&connector.name)
        .and_then(|_| {
            coordinator::extensions::checked_connector_description(connector.description.as_deref())
        })
        .and_then(|_| {
            coordinator::extensions::checked_connector_server(creation_input(
                connector.server.clone(),
            ))
        });
    checked.err()
}

/// `extension_name_taken`, as creating it would answer, when a connector before the `index`th of
/// `connectors` has its name, compared trimmed and without regard to case; such a connector is
/// never created, whether or not the earlier one could be.
fn earlier_of_name(connectors: &[DocumentConnector], index: usize) -> Option<anyhow::Error> {
    let name = connectors[index].name.trim();
    connectors[..index]
        .iter()
        .any(|earlier| earlier.name.trim().eq_ignore_ascii_case(name))
        .then(|| {
            CodedError::raised(
                error_code::EXTENSION_NAME_TAKEN,
                format!("the extension library already holds a package named {name}"),
                &[
                    ("name", name),
                    ("kind", crate::protocol::ExtensionKind::Connector.as_str()),
                ],
            )
        })
}

fn failed(name: &str, err: &anyhow::Error) -> ImportedConnector {
    ImportedConnector {
        name: name.to_string(),
        status: ConnectorOutcome::Failed,
        extension: None,
        error: Some(ImportFailure::of(err)),
    }
}
