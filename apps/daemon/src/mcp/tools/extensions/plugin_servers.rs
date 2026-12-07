//! The console session's tool that configures an MCP server a plugin of the extension library
//! declares, `update_plugin_server`, and how `list_extensions` shows such a server.
//!
//! As for a connector (`super::connectors`), a secret's value never passes through a tool: a value
//! is given as plain text or, for an entry, an environment reference, or left a secret that is not
//! set for the user to fill in Settings; a secret that is set is kept by sending it back as the
//! reads show it. No tool ever returns a secret.

use std::collections::BTreeMap;
use std::sync::Arc;

use anyhow::{bail, Result};
use serde_json::{json, Map, Value};

use super::{asked_of, package_now, submit, CallFuture, NEW_SESSIONS_ONLY};
use crate::coordinator::extensions;
use crate::mcp::lookup::required_str;
use crate::protocol::{
    error_code, CodedError, ConnectorOAuth, ConnectorOAuthInput, ConnectorValue,
    ConnectorValueInput, ExtensionAsked, PluginServer, PluginServerAsked, Session,
    SessionRequestAction,
};
use crate::state::AppState;

/// Adds to `shown`, the listing of the plugin's server, what the user gave it and what a launch
/// would make of it.
pub(super) fn describe(server: &PluginServer, shown: &mut Value) {
    let Some(shown) = shown.as_object_mut() else {
        return;
    };
    shown.insert("definition".to_string(), json!(server.definition));
    shown.insert(
        "named_variables".to_string(),
        json!(server
            .named_variables
            .iter()
            .map(|variable| json!({"name": variable.name, "places": variable.places}))
            .collect::<Vec<_>>()),
    );
    shown.insert("variables".to_string(), json!(server.variables));
    shown.insert("env".to_string(), json!(server.env));
    shown.insert("headers".to_string(), json!(server.headers));
    shown.insert("oauth".to_string(), json!(server.oauth));
    shown.insert("sign_in".to_string(), json!(server.sign_in));
    shown.insert("revision".to_string(), json!(server.revision));
    shown.insert(
        "missing_variables".to_string(),
        json!(server.missing_variables),
    );
    shown.insert("overridden_by".to_string(), json!(server.overridden_by));
    shown.insert("connection".to_string(), json!(server.connection));
}

pub(in crate::mcp) fn update_plugin_server<'a>(
    state: &'a Arc<AppState>,
    caller: &'a Session,
    arguments: &'a Map<String, Value>,
) -> CallFuture<'a> {
    Box::pin(async move {
        let package = state
            .store
            .require_extension(required_str(arguments, "extension")?)?;
        let server = required_str(arguments, "server")?.to_string();
        let definition = extensions::plugin_server_definition(&package, &server)?;
        let held = package
            .plugin_servers
            .iter()
            .find(|entry| entry.name == server);
        let variables = entries_argument(arguments, "variables", held.map(|held| &held.variables))?;
        let env = entries_argument(arguments, "env", held.map(|held| &held.env))?;
        let headers = entries_argument(arguments, "headers", held.map(|held| &held.headers))?;
        let oauth = match arguments.get("oauth") {
            None => None,
            Some(Value::Null) => Some(None),
            Some(value) => {
                let input: ConnectorOAuthInput = serde_json::from_value(value.clone())
                    .map_err(|err| anyhow::anyhow!("`oauth` is not a sign-in: {err}"))?;
                let kept = held
                    .and_then(|held| held.oauth.as_ref())
                    .and_then(|oauth| oauth.client_secret.as_ref());
                refuse_secret_value(
                    "oauth",
                    "client_secret",
                    input.client_secret.as_ref(),
                    matches!(kept, Some(ConnectorValue::Secret { set: true })),
                )?;
                Some(Some(input))
            }
        };
        if variables.is_none() && env.is_none() && headers.is_none() && oauth.is_none() {
            bail!("nothing to change: give `variables`, `env`, `headers` or `oauth`");
        }
        extensions::check_plugin_server_change(
            definition.as_ref(),
            &variables,
            &env,
            &headers,
            &oauth,
        )?;
        let shown = |entries: &Option<Option<BTreeMap<String, ConnectorValueInput>>>| {
            entries.as_ref().map(|entries| {
                entries
                    .iter()
                    .flatten()
                    .map(|(name, value)| (name.clone(), shown_value(value)))
                    .collect()
            })
        };
        let asked = ExtensionAsked {
            plugin_server: Some(PluginServerAsked {
                variables: shown(&variables),
                env: shown(&env),
                headers: shown(&headers),
                oauth: oauth.clone().flatten().map(|input| ConnectorOAuth {
                    client_id: input.client_id,
                    client_secret: input.client_secret.as_ref().map(shown_value),
                }),
                oauth_off: matches!(oauth, Some(None)),
            }),
            server: Some(server.clone()),
            ..asked_of(&package)
        };
        let (state_for_run, id) = (state.clone(), package.id.clone());
        submit(
            state,
            caller,
            "update_plugin_server",
            SessionRequestAction::UpdatePluginServer,
            asked,
            async move {
                extensions::update_plugin_server(
                    &state_for_run,
                    id.clone(),
                    server.clone(),
                    variables,
                    env,
                    headers,
                    oauth,
                    None,
                )
                .await?;
                Ok(json!({
                    "extension": package_now(&state_for_run, &id)?,
                    "note": format!(
                        "Changed the MCP server `{server}` of the plugin `{id}`. {NEW_SESSIONS_ONLY}"
                    ),
                }))
            },
        )
        .await
    })
}

/// The argument `name`, an object of entries by name (a value as for a connector's), absent to
/// leave them be, null to take them all back.
fn entries_argument(
    arguments: &Map<String, Value>,
    name: &str,
    held: Option<&BTreeMap<String, ConnectorValue>>,
) -> Result<Option<Option<BTreeMap<String, ConnectorValueInput>>>> {
    let entries: BTreeMap<String, ConnectorValueInput> = match arguments.get(name) {
        None => return Ok(None),
        Some(Value::Null) => return Ok(Some(None)),
        Some(value) => serde_json::from_value(value.clone())
            .map_err(|err| anyhow::anyhow!("`{name}` is not an object of values by name: {err}"))?,
    };
    for (entry, value) in &entries {
        let set = matches!(
            held.and_then(|held| held.get(entry)),
            Some(ConnectorValue::Secret { set: true })
        );
        refuse_secret_value(name, entry, Some(value), set)?;
    }
    Ok(Some(Some(entries)))
}

/// Refuses `value` of the entry `entry` of `field` where it gives a secret a value, or keeps a
/// secret that is not set (`held`).
fn refuse_secret_value(
    field: &str,
    entry: &str,
    value: Option<&ConnectorValueInput>,
    held: bool,
) -> Result<()> {
    match value {
        Some(ConnectorValueInput::Secret { value: Some(_), .. }) => Err(CodedError::raised(
            error_code::CONNECTOR_INVALID,
            format!(
                "`{field}` gives the secret `{entry}` a value, which a tool may not: give it as \
                 plain text{}, or as a secret that is not set (`{{\"kind\": \"secret\"}}`) for \
                 the user to fill in Settings",
                if field == "variables" {
                    ""
                } else {
                    " or an environment reference"
                }
            ),
            &[("field", field)],
        )),
        Some(ConnectorValueInput::Secret {
            value: None,
            set: true,
        }) if !held => Err(CodedError::raised(
            error_code::CONNECTOR_INVALID,
            format!(
                "`{field}` keeps a secret `{entry}` that is not set; only a secret \
                 `list_extensions` shows as set can be kept"
            ),
            &[("field", field)],
        )),
        _ => Ok(()),
    }
}

/// `value` as a client is shown it: a secret only as set or not.
fn shown_value(value: &ConnectorValueInput) -> ConnectorValue {
    match value {
        ConnectorValueInput::Plain { text } => ConnectorValue::Plain { text: text.clone() },
        ConnectorValueInput::Env { text } => ConnectorValue::Env { text: text.clone() },
        ConnectorValueInput::Secret { value, set } => ConnectorValue::Secret {
            set: value.is_some() || *set,
        },
    }
}
