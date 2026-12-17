//! The console session's tools that create and change a connector of the extension library:
//! `create_connector`, from a definition or from an MCP JSON, and `update_connector`. Turning a
//! connector on and off, its rules and its deletion are the library's package tools.
//!
//! A secret's value never passes through a tool: a value an agent could give would already be in
//! its conversation. A secret is given as an environment reference (`{kind: "env", text:
//! "${TOKEN}"}`), or left a secret that is not set for the user to fill in Settings; an update
//! keeps one that is set by sending it back as the reads show it (`{kind: "secret", set: true}`).
//! A secret with a `value` is refused before the user is asked, and no tool ever returns one.

use std::collections::BTreeMap;
use std::sync::Arc;

use anyhow::{anyhow, bail, Result};
use serde_json::{json, Map, Value};

use super::{added, asked_of, optional_rules, package_now, submit, CallFuture, NEW_SESSIONS_ONLY};
use crate::coordinator::extensions::{self, McpJsonServer};
use crate::mcp::lookup::{present_text, raw_text, required_str};
use crate::protocol::{
    error_code, CodedError, ConnectorServer, ConnectorServerInput, ConnectorValue,
    ConnectorValueInput, Event, ExtensionAsked, ExtensionKind, ExtensionOrigin, Session,
    SessionRequestAction,
};
use crate::state::AppState;

pub(in crate::mcp) fn create_connector<'a>(
    state: &'a Arc<AppState>,
    caller: &'a Session,
    arguments: &'a Map<String, Value>,
) -> CallFuture<'a> {
    Box::pin(async move {
        let (name, server) = definition_argument(arguments)?;
        let name = extensions::checked_connector_name(&name)?;
        let description = extensions::checked_connector_description(
            raw_text(arguments, "description")?.as_deref(),
        )?;
        let server = checked_server_argument(server, None)?;
        refuse_taken_name(state, &name, None)?;
        let rules = optional_rules(state, arguments)?;
        let asked = ExtensionAsked {
            name: Some(name.clone()),
            kind: Some(ExtensionKind::Connector),
            description: description.clone(),
            connector: Some(server.shown()),
            rules: Some(rules.clone().unwrap_or_else(extensions::default_rules)),
            ..Default::default()
        };
        let state_for_run = state.clone();
        submit(
            state,
            caller,
            "create_connector",
            SessionRequestAction::CreateConnector,
            asked,
            async move {
                match extensions::create_connector(
                    &state_for_run,
                    None,
                    name,
                    description,
                    server,
                    false,
                )
                .await?
                {
                    Some(Event::ConnectorCreated { extension, .. }) => {
                        added(&state_for_run, &extension, rules, "Created").await
                    }
                    _ => bail!("the connector was not created"),
                }
            },
        )
        .await
    })
}

pub(in crate::mcp) fn update_connector<'a>(
    state: &'a Arc<AppState>,
    caller: &'a Session,
    arguments: &'a Map<String, Value>,
) -> CallFuture<'a> {
    Box::pin(async move {
        let package = state
            .store
            .require_extension(required_str(arguments, "extension")?)?;
        let Some(current) = package
            .connector
            .clone()
            .filter(|_| package.kind == ExtensionKind::Connector)
        else {
            return Err(CodedError::raised(
                error_code::UNKNOWN_EXTENSION,
                format!(
                    "the package `{}` ({}) is no connector; `update_connector` changes only a \
                     connector",
                    package.id, package.name
                ),
                &[("extension", &package.id)],
            ));
        };
        let name = raw_text(arguments, "name")?
            .map(|name| extensions::checked_connector_name(&name))
            .transpose()?
            .filter(|name| *name != package.name);
        let description = present_text(arguments, "description")?
            .map(|text| extensions::checked_connector_description(text.as_deref()))
            .transpose()?
            .filter(|text| *text != package.description);
        let server = match arguments.get("server") {
            None | Some(Value::Null) => None,
            Some(value) => Some(checked_server_argument(
                server_argument(value)?,
                Some(&current),
            )?),
        };
        if name.is_none() && description.is_none() && server.is_none() {
            bail!(
                "nothing to change: give `name`, `description` or `server` with a value the \
                 connector does not have already"
            );
        }
        if let Some(name) = &name {
            refuse_taken_name(state, name, Some(&package.id))?;
        }
        let asked = ExtensionAsked {
            new_name: name.clone(),
            description: description.clone().flatten(),
            description_cleared: matches!(description, Some(None)),
            connector: server.as_ref().map(ConnectorServerInput::shown),
            ..asked_of(&package)
        };
        let (state_for_run, id) = (state.clone(), package.id.clone());
        submit(
            state,
            caller,
            "update_connector",
            SessionRequestAction::UpdateConnector,
            asked,
            async move {
                extensions::update_connector(
                    &state_for_run,
                    id.clone(),
                    name,
                    description,
                    server,
                    None,
                )
                .await?;
                Ok(json!({
                    "extension": package_now(&state_for_run, &id)?,
                    "note": format!("Changed the connector `{id}`. {NEW_SESSIONS_ONLY}"),
                }))
            },
        )
        .await
    })
}

/// The name and server `create_connector` is given: `name` and `server`, or a server of the MCP
/// JSON `mcp_json`, the one keyed by `name` where it holds several (else its only one, which
/// `name`, when given, renames).
fn definition_argument(arguments: &Map<String, Value>) -> Result<(String, ConnectorServerInput)> {
    let name = raw_text(arguments, "name")?;
    let server = arguments.get("server").filter(|value| !value.is_null());
    let mcp_json = match arguments.get("mcp_json") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) => Some(text.clone()),
        Some(value @ Value::Object(_)) => Some(value.to_string()),
        Some(_) => bail!("`mcp_json` must be the MCP JSON, as a string or an object"),
    };
    match (server, mcp_json) {
        (Some(_), Some(_)) => bail!("give `server` or `mcp_json`, not both"),
        (None, None) => bail!("give the connector's `server`, or an `mcp_json` defining it"),
        (Some(server), None) => {
            let name = name.ok_or_else(|| anyhow!("`name` is required with `server`"))?;
            Ok((name, server_argument(server)?))
        }
        (None, Some(text)) => {
            let mut servers = extensions::parse_mcp_json_servers(&text)?;
            if servers.len() == 1 {
                let McpJsonServer { name: key, server } = servers.remove(0);
                return Ok((name.unwrap_or(key), server));
            }
            let keys: Vec<String> = servers
                .iter()
                .map(|server| format!("`{}`", server.name))
                .collect();
            let Some(wanted) = name else {
                bail!(
                    "the MCP JSON defines {} servers ({}): name the one to create with `name`, \
                     and call again for each other",
                    servers.len(),
                    keys.join(", ")
                );
            };
            let Some(index) = servers
                .iter()
                .position(|server| server.name.eq_ignore_ascii_case(wanted.trim()))
            else {
                bail!(
                    "the MCP JSON defines no server named `{wanted}`; it defines {}",
                    keys.join(", ")
                );
            };
            let McpJsonServer { name, server } = servers.remove(index);
            Ok((name, server))
        }
    }
}

fn server_argument(value: &Value) -> Result<ConnectorServerInput> {
    serde_json::from_value(value.clone())
        .map_err(|err| anyhow!("`server` is not a connector's server: {err}"))
}

/// `server` checked as the library checks it, refused before the user is asked where it gives a
/// secret a value, or, for an update of the connector whose server is `current`, keeps a secret
/// that entry does not have set.
fn checked_server_argument(
    server: ConnectorServerInput,
    current: Option<&ConnectorServer>,
) -> Result<ConnectorServerInput> {
    let server = extensions::checked_connector_server(server)?;
    // Each value of the server that may be a secret: by field and name, with whether the
    // connector holds it set now.
    let mut values: Vec<(&str, &str, &ConnectorValueInput, bool)> = Vec::new();
    match &server {
        ConnectorServerInput::Local { env, .. } => {
            let held = match current {
                Some(ConnectorServer::Local { env, .. }) => Some(env),
                _ => None,
            };
            for (name, value) in env {
                values.push(("env", name, value, is_set(held, name)));
            }
        }
        ConnectorServerInput::Remote { headers, oauth, .. } => {
            let (held, held_oauth) = match current {
                Some(ConnectorServer::Remote { headers, oauth, .. }) => {
                    (Some(headers), oauth.as_ref())
                }
                _ => (None, None),
            };
            for (name, value) in headers {
                values.push(("headers", name, value, is_set(held, name)));
            }
            if let Some(value) = oauth
                .as_ref()
                .and_then(|oauth| oauth.client_secret.as_ref())
            {
                let set = matches!(
                    held_oauth.and_then(|oauth| oauth.client_secret.as_ref()),
                    Some(ConnectorValue::Secret { set: true })
                );
                values.push(("oauth", "client_secret", value, set));
            }
        }
    }
    for (field, name, value, held) in values {
        match value {
            ConnectorValueInput::Secret { value: Some(_), .. } => {
                return Err(CodedError::raised(
                    error_code::CONNECTOR_INVALID,
                    format!(
                        "the connector's `{field}` gives the secret `{name}` a value, which a \
                         tool may not: give it as an environment reference (`{{\"kind\": \
                         \"env\", \"text\": \"${{VAR}}\"}}`), or as a secret that is not set \
                         (`{{\"kind\": \"secret\"}}`) for the user to fill in Settings"
                    ),
                    &[("field", field)],
                ));
            }
            ConnectorValueInput::Secret {
                value: None,
                set: true,
            } if !held => {
                return Err(CodedError::raised(
                    error_code::CONNECTOR_INVALID,
                    format!(
                        "the connector's `{field}` keeps a secret `{name}` that is not set; only \
                         a secret `list_extensions` shows as set can be kept"
                    ),
                    &[("field", field)],
                ));
            }
            _ => {}
        }
    }
    Ok(server)
}

fn is_set(held: Option<&BTreeMap<String, ConnectorValue>>, name: &str) -> bool {
    matches!(
        held.and_then(|entries| entries.get(name)),
        Some(ConnectorValue::Secret { set: true })
    )
}

/// Refuses `name` while another connector than `except` is named so, compared without regard to
/// case, as the store would.
fn refuse_taken_name(state: &Arc<AppState>, name: &str, except: Option<&str>) -> Result<()> {
    let taken = state
        .store
        .extension_named(ExtensionOrigin::Created, None, name)?
        .filter(|id| Some(id.as_str()) != except);
    match taken {
        Some(id) => Err(CodedError::raised(
            error_code::EXTENSION_NAME_TAKEN,
            format!(
                "the extension library already holds a connector named {name} (`{id}`); \
                 `update_connector` changes it"
            ),
            &[("name", name), ("kind", ExtensionKind::Connector.as_str())],
        )),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests;
