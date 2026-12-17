//! Forwarding a session's MCP messages to the server of a connector that signs in with OAuth
//! (`POST /connector/:token/:id`, through Octoboard's bridge `octoboardd connector`): the token
//! names the launch, the id the connector's package, or with `/:server` a plugin's MCP server the
//! launch was given the bridge for; the messages go on to the server with the sign-in's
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
use super::sign_in::{
    expire_recorded, keep_grant, named, read_grant, recorded, replace_reference, Subject,
};
use crate::extensions::oauth::forward::{self, Answer, Outgoing, SendFailure};
use crate::extensions::oauth::live::RemoteSession;
use crate::extensions::oauth::{self, Grant, Net};
use crate::extensions::secrets;
use crate::messaging::texts;
use crate::protocol::ConnectorSecretField;
use crate::protocol::{ConnectorServer, ConnectorSignInState, ConnectorValue};
use crate::state::AppState;
use crate::time::now_millis;

/// Forwards `body`, what the agent of the launch of `token` wrote to the connector of package
/// `id`'s server (or the plugin `id`'s MCP server `server`), and answers `{"messages": [...]}`: the
/// messages to write back to the agent.
pub async fn forward(
    state: Arc<AppState>,
    token: String,
    id: String,
    server: Option<String>,
    body: Vec<u8>,
) -> Value {
    let subject = Subject::new(id, server);
    let messages = match forward_messages(&state, &token, &subject, &body).await {
        Ok(messages) => messages,
        Err(text) => forward::errors_for(&body, &text),
    };
    json!({ "messages": messages })
}

/// Why a signed-in request to a server came back with no messages of the server's: what a
/// forwarding words for the agent (`Failed::text`) and the connection test tells apart.
#[derive(Debug)]
pub(crate) enum Failed {
    /// Octoboard is not signed in, or the sign-in expired, could not be refreshed or is no longer
    /// taken; `reason` is what the record or the refusal said, where it said.
    SignInNeeded { reason: Option<String> },
    /// The request was not sent, or the server's answer was not read.
    Sending(SendFailure),
    /// The server answered a status of 400 or more (other than the `401` and `404` below), with
    /// what it said.
    Refused { status: u16, text: String },
    /// The server ended the session it had given.
    SessionGone,
    /// Octoboard's own end failed (a record it could not read, a task that ended abnormally); the
    /// text is worded for the agent already, and a client of the daemon is told none of it.
    Internal(String),
}

impl Failed {
    /// The text each request of a forwarding is answered with, for the server called `name`;
    /// `None` where the server could not be loaded, whose failures (`Internal`) carry their own
    /// text and name no server.
    fn text(self, name: Option<&str>) -> String {
        let name = name.unwrap_or_default();
        match self {
            Self::SignInNeeded { reason } => {
                texts::connector_sign_in_needed(name, reason.as_deref())
            }
            Self::Sending(failure) => {
                // The words that tell an agent what broke; the connection test's `message` holds
                // only the transport's own text.
                let said = match &failure {
                    SendFailure::Transport(text) => {
                        format!("the exchange with the server failed: {text}")
                    }
                    other => other.to_string(),
                };
                texts::connector_forward_failed(name, &said)
            }
            Self::Refused { status, text } => {
                let said = if text.is_empty() {
                    String::new()
                } else {
                    format!(": {}", crate::text::truncate(&text, 500))
                };
                texts::connector_forward_failed(
                    name,
                    &format!("the server answered {status}{said}"),
                )
            }
            Self::SessionGone => texts::connector_forward_failed(
                name,
                "the server ended this session; reconnect the MCP server to start a new one",
            ),
            Self::Internal(text) => text,
        }
    }

    fn joined(err: tokio::task::JoinError) -> Self {
        tracing::warn!("a task of a signed-in request ended abnormally: {err}");
        Self::Internal("an internal error ended the request".to_string())
    }
}

async fn forward_messages(
    state: &Arc<AppState>,
    token: &str,
    subject: &Subject,
    body: &[u8],
) -> Result<Vec<Value>, String> {
    if state.session_for_mcp_token(token).is_none() {
        return Err(texts::connector_connection_invalid());
    }
    if !state.connector_auth.is_granted(token, &subject.key()) {
        return Err(texts::connector_not_found());
    }
    let target = load_target(state, subject)
        .await
        .map_err(|failed| failed.text(None))?;
    let key = target.subject.key();
    let remote = state.connector_auth.session(token, &key);
    let remember = |session: RemoteSession| {
        state
            .connector_auth
            .set_session(token, &key, session, |token| {
                state.session_for_mcp_token(token).is_some()
            });
    };
    match send_signed_in(
        state,
        &target,
        body,
        &remote,
        forward::FORWARD_TIMEOUT,
        true,
    )
    .await
    {
        Ok(sent) => {
            if sent.session != remote {
                remember(sent.session);
            }
            Ok(sent.messages)
        }
        Err(Failed::SessionGone) => {
            remember(RemoteSession::default());
            Err(Failed::SessionGone.text(Some(&target.name)))
        }
        Err(failed) => Err(failed.text(Some(&target.name))),
    }
}

/// One request of Octoboard's own to the signed-in server of `subject`, as a launch's forwarding
/// would send it, for the connection test: with the sign-in's token (refreshed once where the
/// server refuses it), within `timeout`. `session` is the server's `Mcp-Session-Id` and protocol
/// version so far, updated from the answer.
pub(crate) async fn call_signed_in(
    state: &Arc<AppState>,
    subject: &Subject,
    body: Vec<u8>,
    session: &mut RemoteSession,
    timeout: std::time::Duration,
) -> Result<Vec<Value>, Failed> {
    let target = load_target(state, subject).await?;
    let sent = send_signed_in(state, &target, &body, session, timeout, false).await?;
    *session = sent.session;
    Ok(sent.messages)
}

/// The server of `subject` as a request goes to it, read off the runtime's threads.
async fn load_target(state: &Arc<AppState>, subject: &Subject) -> Result<Target, Failed> {
    let (state, subject) = (state.clone(), subject.clone());
    tokio::task::spawn_blocking(move || target_of(&state, &subject))
        .await
        .map_err(Failed::joined)?
}

/// What the server answered to a signed-in request, and the session as it stands after.
struct Sent {
    messages: Vec<Value>,
    session: RemoteSession,
}

/// Sends `body` to the server `target` is, with the sign-in's token, within `timeout`: the one
/// step a forwarding and a connection test share. The address is the connector's URL, or for a
/// plugin's server the one its sign-in is for, and no other; a token the server refuses is
/// refreshed once; with `expire_when_refused` a token it still refuses expires the sign-in.
/// `session` is what the server gave so far, and the answer's updates are in `Sent::session`.
async fn send_signed_in(
    state: &Arc<AppState>,
    target: &Target,
    body: &[u8],
    session: &RemoteSession,
    timeout: std::time::Duration,
    expire_when_refused: bool,
) -> Result<Sent, Failed> {
    let mut grant = current_grant(state, target, false).await?;
    let mut refreshed = false;
    loop {
        let url = match (&target.subject.server, &grant.address) {
            (None, _) => target.url.clone(),
            (Some(_), Some(address)) => address.clone(),
            (Some(_), None) => return Err(Failed::SignInNeeded { reason: None }),
        };
        let answer = {
            let (target, grant, body, remote) = (
                target.clone(),
                grant.clone(),
                body.to_vec(),
                session.clone(),
            );
            tokio::task::spawn_blocking(move || {
                forward::send(
                    &target.env,
                    &Outgoing {
                        url: &url,
                        access_token: &grant.access_token,
                        headers: &target.headers,
                        session_id: remote.session_id.as_deref(),
                        protocol_version: remote.protocol_version.as_deref(),
                        body: &body,
                        timeout,
                    },
                )
            })
            .await
            .map_err(Failed::joined)?
            .map_err(Failed::Sending)?
        };
        match answer {
            Answer::Messages {
                messages,
                session_id,
            } => {
                let mut learned = session.clone();
                if let Some(version) = messages.iter().find_map(|message| {
                    message
                        .pointer("/result/protocolVersion")
                        .and_then(Value::as_str)
                }) {
                    learned.protocol_version = Some(version.to_string());
                }
                if session_id.is_some() {
                    learned.session_id = session_id;
                }
                return Ok(Sent {
                    messages,
                    session: learned,
                });
            }
            Answer::Unauthorized(_) if !refreshed && grant.refresh_token.is_some() => {
                refreshed = true;
                grant = current_grant(state, target, true).await?;
            }
            Answer::Unauthorized(_) => {
                let reason = "the server no longer takes the sign-in";
                if expire_when_refused {
                    expire(state, target, reason).await;
                }
                return Err(Failed::SignInNeeded {
                    reason: Some(reason.to_string()),
                });
            }
            Answer::SessionGone => return Err(Failed::SessionGone),
            Answer::Refused { status, text } => return Err(Failed::Refused { status, text }),
        }
    }
}

/// What a forwarding goes to, read once per request: a connector's server, or a plugin's.
#[derive(Clone)]
struct Target {
    subject: Subject,
    name: String,
    /// Where the messages go: a connector's URL; for a plugin's server the address the sign-in is
    /// for, read from the sign-in's tokens' item (`current_grant`), so `url` is empty until then.
    url: String,
    headers: Vec<(String, String)>,
    env: HashMap<String, String>,
}

/// The server of `subject`, refused unless it signs in with OAuth, with its request headers
/// settled: a plain value as written, an `env` one expanded from the environment as last captured,
/// a secret read from the credential store. By id, so a connector renamed while a session runs is
/// still reached under its new name.
fn target_of(state: &AppState, subject: &Subject) -> Result<Target, Failed> {
    let unknown = || Failed::Internal(texts::connector_not_found());
    let package = state
        .store
        .get_extension(&subject.id)
        .map_err(|err| Failed::Internal(err.to_string()))?
        .ok_or_else(unknown)?;
    let env = oauth::forwarding_env();
    if let Some(server) = &subject.server {
        return plugin_target(state, subject, server, package, env);
    }
    let id = subject.id.clone();
    let Some(ConnectorServer::Remote {
        url,
        headers,
        oauth: Some(_),
        ..
    }) = package.connector
    else {
        return Err(unknown());
    };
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
                return Err(Failed::Internal(texts::connector_forward_failed(
                    &package.name,
                    &format!("its request header `{header}` has no value"),
                )))
            }
        }
    }
    Ok(Target {
        subject: subject.clone(),
        name: package.name,
        url,
        headers: settled,
        env,
    })
}

/// [`target_of`] for the plugin's MCP server `server`: its headers settled from the definition and
/// what the user gave it, against the environment as last captured.
fn plugin_target(
    state: &AppState,
    subject: &Subject,
    server: &str,
    package: crate::protocol::ExtensionPackage,
    env: HashMap<String, String>,
) -> Result<Target, Failed> {
    use crate::extensions::plugin_servers as pure;
    let unknown = || Failed::Internal(texts::connector_not_found());
    let name = format!("{} {server}", package.name);
    let entry = package
        .plugin_servers
        .iter()
        .find(|entry| entry.name == server && entry.oauth.is_some())
        .ok_or_else(unknown)?;
    let definition = entry.definition.clone().ok_or_else(unknown)?;
    let values = pure::Values {
        variables: entry.variables.clone(),
        env: entry.env.clone(),
        headers: entry.headers.clone(),
    };
    let read = pure::read_secrets(&state.store, &state.secrets, &subject.id, server, &values)
        .map_err(|err| {
            Failed::Internal(texts::connector_forward_failed(&name, &format!("{err:#}")))
        })?;
    let Some(pure::Settled::Remote { headers, .. }) =
        pure::settle(&definition, &values, &read, &env)
    else {
        return Err(Failed::Internal(texts::connector_forward_failed(
            &name,
            "its URL or a request header names a variable that has no value",
        )));
    };
    Ok(Target {
        subject: subject.clone(),
        name,
        url: String::new(),
        headers: headers.into_iter().collect(),
        env,
    })
}

/// The sign-in's grant, refreshed where its access token runs out, or with `force`, where it was
/// refused. Refused as `SignInNeeded` where there is none or it expired; a refresh that fails
/// expires it.
async fn current_grant(
    state: &Arc<AppState>,
    target: &Target,
    force: bool,
) -> Result<Grant, Failed> {
    let read = {
        let state = state.clone();
        let target = target.clone();
        move || -> Result<(String, Grant), Failed> {
            let signed_in = recorded(&state.store, &target.subject)
                .map_err(|err| Failed::Internal(err.to_string()))?;
            let reference = match signed_in {
                Some(record) => match (record.state, record.reference) {
                    (ConnectorSignInState::SignedIn, Some(reference)) => reference,
                    _ => {
                        let reason = match (record.error, record.address_changed_through) {
                            (Some(error), _) => error,
                            (None, Some(_)) => "the server's address is no longer the one this \
                                                sign-in was made for"
                                .to_string(),
                            (None, None) => "it could not be refreshed".to_string(),
                        };
                        return Err(Failed::SignInNeeded {
                            reason: Some(reason),
                        });
                    }
                },
                None => return Err(Failed::SignInNeeded { reason: None }),
            };
            let grant = read_grant(&state, &reference).map_err(|err| {
                Failed::Internal(texts::connector_forward_failed(
                    &target.name,
                    &format!("{err:#}"),
                ))
            })?;
            Ok((reference, grant))
        }
    };
    let (reference, grant) = tokio::task::spawn_blocking(read.clone())
        .await
        .map_err(Failed::joined)??;
    if !force && !grant.runs_out(now_millis()) {
        return Ok(grant);
    }
    let _refreshing = state.connector_auth.refreshing.lock().await;
    // Another request may have refreshed it while this one waited.
    let (now_reference, now_grant) = tokio::task::spawn_blocking(read)
        .await
        .map_err(Failed::joined)??;
    if now_reference != reference || now_grant.access_token != grant.access_token {
        return Ok(now_grant);
    }
    let refreshed = {
        let env = target.env.clone();
        tokio::task::spawn_blocking(move || {
            oauth::refresh(
                &Net {
                    env: &env,
                    deadline: None,
                },
                &now_grant,
                now_millis(),
            )
        })
        .await
        .map_err(Failed::joined)?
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
                    keep_grant(
                        &state,
                        &named(&target.subject, &target.name),
                        &fresh,
                        &grant,
                    )?;
                    match replace_reference(&state.store, &target.subject, &reference, &fresh) {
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
                            Err(err)
                        }
                    }
                })
                .await
                .map_err(Failed::joined)?
            };
            match kept {
                Ok(true) => Ok(grant),
                Ok(false) => Err(Failed::SignInNeeded { reason: None }),
                Err(err) => Err(Failed::Internal(texts::connector_forward_failed(
                    &target.name,
                    &format!("{err:#}"),
                ))),
            }
        }
        Err(reason) => {
            expire(state, target, &reason).await;
            Err(Failed::SignInNeeded {
                reason: Some(reason),
            })
        }
    }
}

/// Records the sign-in as expired for `reason`, and tells every client.
async fn expire(state: &Arc<AppState>, target: &Target, reason: &str) {
    let (state, subject, reason) = (state.clone(), target.subject.clone(), reason.to_string());
    let _ = tokio::task::spawn_blocking(move || {
        let Ok(Some(record)) = recorded(&state.store, &subject) else {
            return;
        };
        let (ConnectorSignInState::SignedIn, Some(reference)) = (record.state, record.reference)
        else {
            return;
        };
        match expire_recorded(&state.store, &subject, &reference, &reason) {
            Ok(true) => announce(&state),
            Ok(false) => {}
            Err(err) => {
                tracing::warn!(extension = %subject.id, "could not record an expired sign-in: {err}")
            }
        }
    })
    .await;
}
