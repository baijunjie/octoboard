//! The connectors of the extension library as a configuration document carries them
//! ([`DocumentConnector`]): what an export writes of each and how an import turns one back into a
//! request to create it. Only connectors travel; the library's skills and plugins stay on their
//! machine.
//!
//! A secret's value never enters a document: every secret is written as one that is not set, an
//! OAuth client secret included, and a sign-in is not written at all. A rule naming a console
//! names it by its place in the document's consoles, since an id means nothing elsewhere; a rule
//! naming a console the document does not carry is left out, which narrows what the connector
//! reaches rather than widening it to every console.

use std::collections::BTreeMap;

use anyhow::Result;

use crate::protocol::{
    ConnectorSecretField, ConnectorServer, ConnectorServerInput, ConnectorValue, DocumentConnector,
    DocumentConnectorRule, ExtensionKind, ExtensionRule,
};
use crate::store::Store;

/// The library's connectors as a document carries them, in name order (compared without regard to
/// case, which is how their names are unique). `consoles` is the ids of the consoles the document
/// carries, in its order: a rule naming one of them names its place, and a rule naming another
/// console is left out.
pub(crate) fn document_connectors(
    store: &Store,
    consoles: &[String],
) -> Result<Vec<DocumentConnector>> {
    let mut connectors: Vec<_> = store
        .list_extensions()?
        .into_iter()
        .filter(|package| package.kind == ExtensionKind::Connector)
        .collect();
    connectors.sort_by(|a, b| {
        (a.name.to_lowercase(), &a.name, &a.id).cmp(&(b.name.to_lowercase(), &b.name, &b.id))
    });
    connectors
        .into_iter()
        .filter_map(|package| {
            let server = package.connector?;
            Some((
                package.id,
                package.name,
                package.description,
                package.enabled,
                server,
            ))
        })
        .map(|(id, name, description, enabled, server)| {
            let rules = store
                .extension_rules(&id)?
                .into_iter()
                .filter_map(|rule| document_rule(rule, consoles))
                .collect();
            Ok(DocumentConnector {
                name,
                description,
                enabled,
                server: without_secrets(server),
                rules,
            })
        })
        .collect()
}

/// `rule` with its console named by its place in `consoles`; `None` for a rule naming a console
/// that is not among them.
fn document_rule(rule: ExtensionRule, consoles: &[String]) -> Option<DocumentConnectorRule> {
    let console = match rule.console_id {
        None => None,
        Some(id) => Some(consoles.iter().position(|console| *console == id)?),
    };
    Some(DocumentConnectorRule {
        console,
        session_kinds: rule.session_kinds,
        agents: rule.agents,
    })
}

/// `server` with every secret one that is not set: its environment variables' or headers', and an
/// OAuth client secret, which is one whatever kind a hand-edited document gives it. A plain value
/// and a `${VAR}` one of an environment variable or a header stay as they are.
pub(crate) fn without_secrets(server: ConnectorServer) -> ConnectorServer {
    server.map_values(|field, _, value| match (field, value) {
        (ConnectorSecretField::OAuth, _) | (_, ConnectorValue::Secret { .. }) => {
            ConnectorValue::Secret { set: false }
        }
        (_, other) => other,
    })
}

/// How many secrets of `server` there are to fill in: its environment variables' or headers' that
/// are secrets, and an OAuth client secret.
pub(crate) fn secret_count(server: &ConnectorServer) -> usize {
    let secrets = |values: &BTreeMap<String, ConnectorValue>| {
        values
            .values()
            .filter(|value| matches!(value, ConnectorValue::Secret { .. }))
            .count()
    };
    match server {
        ConnectorServer::Local { env, .. } => secrets(env),
        ConnectorServer::Remote { headers, oauth, .. } => {
            secrets(headers)
                + oauth
                    .as_ref()
                    .map_or(0, |oauth| usize::from(oauth.client_secret.is_some()))
        }
    }
}

/// The request that creates `server` as an import does: as it stands, but with every secret one
/// that is not set, whatever a hand-edited document says of it.
pub(crate) fn creation_input(server: ConnectorServer) -> ConnectorServerInput {
    without_secrets(server).into_input()
}

#[cfg(test)]
pub(super) mod tests;
