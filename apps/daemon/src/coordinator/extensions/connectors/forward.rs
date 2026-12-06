//! Forwarding a session's MCP messages to the server of a connector that signs in with OAuth
//! (`POST /connector/:token/:id`, through Octoboard's bridge `octoboardd connector`): the token
//! names the launch, the id the connector's package; the messages go on to the server with the sign-in's
//! access token, refreshed where it runs out, and the server's answers come back to the bridge.
//! The agent never sees the token.
//!
//! Where Octoboard is not signed in, the sign-in expired, or the refresh fails, every request
//! among the messages is answered with a JSON-RPC error saying to sign in again
//! (`messaging::texts::connector_sign_in_needed`), and an expiry is recorded and told to every
//! client.

use std::collections::HashMap;
use std::sync::Arc;

use serde_json::{json, Value};

use super::announce;
use super::sign_in::{keep_grant, read_grant};
use crate::extensions::oauth::forward::{self, Answer, Outgoing};
use crate::extensions::oauth::live::RemoteSession;
use crate::extensions::oauth::{self, Grant, Net};
use crate::extensions::secrets;
use crate::messaging::texts;
use crate::protocol::ConnectorSecretField;
use crate::protocol::{ConnectorServer, ConnectorSignInState, ConnectorValue};
use crate::state::AppState;
use crate::time::now_millis;

/// Forwards `body`, what the agent of the launch of `token` wrote to the connector of package
/// `id`'s server, and answers `{"messages": [...]}`: the messages to write back to the agent.
pub async fn forward(state: Arc<AppState>, token: String, id: String, body: Vec<u8>) -> Value {
    let messages = match forward_messages(&state, &token, &id, &body).await {
        Ok(messages) => messages,
        Err(text) => forward::errors_for(&body, &text),
    };
    json!({ "messages": messages })
}

/// Why a forwarding answered no messages of the server's: the text each request is answered with.
type Refusal = String;

async fn forward_messages(
    state: &Arc<AppState>,
    token: &str,
    id: &str,
    body: &[u8],
) -> Result<Vec<Value>, Refusal> {
    if state.session_for_mcp_token(token).is_none() {
        return Err(texts::connector_connection_invalid());
    }
    if !state.connector_auth.is_granted(token, id) {
        return Err(texts::connector_not_found());
    }
    let target = {
        let (state, id) = (state.clone(), id.to_string());
        tokio::task::spawn_blocking(move || target_of(&state, &id))
            .await
            .map_err(|err| err.to_string())??
    };
    let mut grant = current_grant(state, &target, false).await?;
    let mut refreshed = false;
    loop {
        let remote = state.connector_auth.session(token, &target.id);
        let answer = {
            let (target, grant, body, remote) =
                (target.clone(), grant.clone(), body.to_vec(), remote.clone());
            tokio::task::spawn_blocking(move || {
                forward::send(
                    &target.env,
                    &Outgoing {
                        url: &target.url,
                        access_token: &grant.access_token,
                        headers: &target.headers,
                        session_id: remote.session_id.as_deref(),
                        protocol_version: remote.protocol_version.as_deref(),
                        body: &body,
                    },
                )
            })
            .await
            .map_err(|err| err.to_string())?
            .map_err(|reason| texts::connector_forward_failed(&target.name, &reason))?
        };
        match answer {
            Answer::Messages {
                messages,
                session_id,
            } => {
                let protocol_version = messages.iter().find_map(|message| {
                    message
                        .pointer("/result/protocolVersion")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                });
                if session_id.is_some() || protocol_version.is_some() {
                    let session = RemoteSession {
                        session_id: session_id.or(remote.session_id),
                        protocol_version: protocol_version.or(remote.protocol_version),
                    };
                    state
                        .connector_auth
                        .set_session(token, &target.id, session, |token| {
                            state.session_for_mcp_token(token).is_some()
                        });
                }
                return Ok(messages);
            }
            Answer::Unauthorized if !refreshed && grant.refresh_token.is_some() => {
                refreshed = true;
                grant = current_grant(state, &target, true).await?;
            }
            Answer::Unauthorized => {
                let reason = "the server no longer takes the sign-in";
                expire(state, &target, reason).await;
                return Err(texts::connector_sign_in_needed(&target.name, Some(reason)));
            }
            Answer::SessionGone => {
                state.connector_auth.set_session(
                    token,
                    &target.id,
                    RemoteSession::default(),
                    |token| state.session_for_mcp_token(token).is_some(),
                );
                return Err(texts::connector_forward_failed(
                    &target.name,
                    "the server ended this session; reconnect the MCP server to start a new one",
                ));
            }
            Answer::Refused { status, text } => {
                let said = if text.is_empty() {
                    String::new()
                } else {
                    format!(": {}", crate::text::truncate(&text, 500))
                };
                return Err(texts::connector_forward_failed(
                    &target.name,
                    &format!("the server answered {status}{said}"),
                ));
            }
        }
    }
}

/// The connector a forwarding goes to, read once per request.
#[derive(Clone)]
struct Target {
    id: String,
    name: String,
    url: String,
    headers: Vec<(String, String)>,
    env: HashMap<String, String>,
}

/// The connector of package `id`, refused unless it is one whose server signs in with OAuth, with
/// its request headers settled: a plain value as written, an `env` one expanded from the
/// environment a launch gets, a secret read from the credential store. By id, so a connector
/// renamed while a session runs is still reached under its new name.
fn target_of(state: &AppState, id: &str) -> Result<Target, Refusal> {
    let unknown = texts::connector_not_found;
    let id = id.to_string();
    let package = state
        .store
        .get_extension(&id)
        .map_err(|err| err.to_string())?
        .ok_or_else(unknown)?;
    let Some(ConnectorServer::Remote {
        url,
        headers,
        oauth: Some(_),
        ..
    }) = package.connector
    else {
        return Err(unknown());
    };
    let env = oauth::forwarding_env();
    let mut settled = Vec::new();
    for (header, value) in headers {
        let text = match value {
            ConnectorValue::Plain { text } => Some(text),
            ConnectorValue::Env { text } => crate::adapter::launch_servers::expand(&text, &env),
            ConnectorValue::Secret { set: true } => secrets::resolve(
                &state.store,
                &state.secrets,
                &id,
                ConnectorSecretField::Headers,
                &header,
            )
            .ok(),
            ConnectorValue::Secret { set: false } => None,
        };
        match text {
            Some(text) => settled.push((header, text)),
            None => {
                return Err(texts::connector_forward_failed(
                    &package.name,
                    &format!("its request header `{header}` has no value"),
                ))
            }
        }
    }
    Ok(Target {
        id,
        name: package.name,
        url,
        headers: settled,
        env,
    })
}

/// The sign-in's grant, refreshed where its access token runs out, or with `force`, where it was
/// refused. Refused with the text saying to sign in again where there is none or it expired; a
/// refresh that fails expires it.
async fn current_grant(
    state: &Arc<AppState>,
    target: &Target,
    force: bool,
) -> Result<Grant, Refusal> {
    let read = {
        let state = state.clone();
        let target = target.clone();
        move || -> Result<(String, Grant), Refusal> {
            let signed_in = state
                .store
                .connector_sign_in(&target.id)
                .map_err(|err| err.to_string())?;
            let reference = match signed_in {
                Some((reference, ConnectorSignInState::SignedIn)) => reference,
                Some((_, _)) => {
                    let reason = state
                        .store
                        .get_extension(&target.id)
                        .ok()
                        .flatten()
                        .and_then(|package| package.connector_sign_in)
                        .and_then(|sign_in| sign_in.error);
                    return Err(texts::connector_sign_in_needed(
                        &target.name,
                        Some(reason.as_deref().unwrap_or("it could not be refreshed")),
                    ));
                }
                None => return Err(texts::connector_sign_in_needed(&target.name, None)),
            };
            let grant = read_grant(&state, &reference).map_err(|err| {
                texts::connector_forward_failed(&target.name, &format!("{err:#}"))
            })?;
            Ok((reference, grant))
        }
    };
    let (reference, grant) = tokio::task::spawn_blocking(read.clone())
        .await
        .map_err(|err| err.to_string())??;
    if !force && !grant.runs_out(now_millis()) {
        return Ok(grant);
    }
    let _refreshing = state.connector_auth.refreshing.lock().await;
    // Another request may have refreshed it while this one waited.
    let (now_reference, now_grant) = tokio::task::spawn_blocking(read)
        .await
        .map_err(|err| err.to_string())??;
    if now_reference != reference || now_grant.access_token != grant.access_token {
        return Ok(now_grant);
    }
    let refreshed = {
        let env = target.env.clone();
        tokio::task::spawn_blocking(move || {
            oauth::refresh(&Net { env: &env }, &now_grant, now_millis())
        })
        .await
        .map_err(|err| err.to_string())?
    };
    match refreshed {
        Ok(grant) => {
            // Under a reference of its own, swapped in only where the sign-in still holds the old
            // one: a sign-out meanwhile has removed the old item, and writing over it would leave
            // an item nothing refers to.
            let kept = {
                let (state, target, reference, grant) = (
                    state.clone(),
                    target.clone(),
                    reference.clone(),
                    grant.clone(),
                );
                tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
                    let fresh = secrets::new_reference();
                    keep_grant(&state, &target.name, &fresh, &grant)?;
                    match state
                        .store
                        .replace_connector_sign_in_reference(&target.id, &reference, &fresh)
                    {
                        Ok(true) => {
                            state.secrets.remove_all([reference]);
                            Ok(true)
                        }
                        Ok(false) => {
                            state.secrets.remove_all([fresh]);
                            Ok(false)
                        }
                        Err(err) => {
                            state.secrets.remove_all([fresh]);
                            Err(err.into())
                        }
                    }
                })
                .await
                .map_err(|err| err.to_string())?
            };
            match kept {
                Ok(true) => Ok(grant),
                Ok(false) => Err(texts::connector_sign_in_needed(&target.name, None)),
                Err(err) => Err(texts::connector_forward_failed(
                    &target.name,
                    &format!("{err:#}"),
                )),
            }
        }
        Err(reason) => {
            expire(state, target, &reason).await;
            Err(texts::connector_sign_in_needed(&target.name, Some(&reason)))
        }
    }
}

/// Records the connector's sign-in as expired for `reason`, and tells every client.
async fn expire(state: &Arc<AppState>, target: &Target, reason: &str) {
    let (state, id, reason) = (state.clone(), target.id.clone(), reason.to_string());
    let _ = tokio::task::spawn_blocking(move || {
        let Ok(Some((reference, ConnectorSignInState::SignedIn))) =
            state.store.connector_sign_in(&id)
        else {
            return;
        };
        match state
            .store
            .expire_connector_sign_in(&id, &reference, &reason)
        {
            Ok(true) => announce(&state),
            Ok(false) => {}
            Err(err) => {
                tracing::warn!(extension = %id, "could not record an expired sign-in: {err}")
            }
        }
    })
    .await;
}
