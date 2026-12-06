//! Signing Octoboard in to and out of a connector's remote server with OAuth, once for the whole
//! application (`sign_in_connector`, `cancel_connector_sign_in`, `sign_out_connector`).
//!
//! A sign-in finds the server's authorization server and a client (the connector's own, or one
//! registered for the sign-in), then waits on a loopback address of the daemon's host for the
//! browser to come back from the sign-in page whose address the request answers with, for up to
//! [`SIGN_IN_WAIT`]. The code it comes back with is exchanged for the tokens, which are kept whole
//! in one item of the system's credential store; the store records the item's reference and that
//! the connector is signed in. The item is kept before the record that refers to it is written,
//! and the one a record no longer refers to is removed after, as for the connector's secrets.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::Result;
use axum::extract::{Query, State};
use axum::response::Html;
use axum::routing::get;
use axum::Router;

use super::{announce, announce_off_thread, invalid, not_a_connector};
use crate::extensions::oauth::live::Waiting;
use crate::extensions::oauth::{self, Grant, Net, SignIn};
use crate::extensions::secrets;
use crate::protocol::{
    error_code, CodedError, ConnectorSecretField, ConnectorServer, ConnectorSignInOutcome, Event,
    ExtensionKind, ExtensionPackage, OAUTH_CLIENT_SECRET,
};
use crate::state::AppState;

use crate::time::now_millis;

/// How long a sign-in waits for the browser to come back.
pub const SIGN_IN_WAIT: Duration = Duration::from_secs(600);
/// The path of the loopback address the browser comes back to.
const CALLBACK_PATH: &str = "/callback";

/// `sign_in_connector`: begins the sign-in of the connector `extension` and answers with the
/// address of its sign-in page.
pub async fn sign_in(
    state: &Arc<AppState>,
    request_id: Option<String>,
    extension: String,
) -> Result<Option<Event>> {
    let prepared = {
        let state = state.clone();
        let extension = extension.clone();
        tokio::task::spawn_blocking(move || prepare(&state, &extension)).await??
    };
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    let redirect_uri = format!(
        "http://127.0.0.1:{}{CALLBACK_PATH}",
        listener.local_addr()?.port()
    );
    let Prepared {
        name,
        endpoints,
        client,
        env,
    } = prepared;
    let exchange_env = env.clone();
    let sign_in = tokio::task::spawn_blocking(move || -> Result<SignIn> {
        let net = Net { env: &env };
        let client = match client {
            Some(client) => client,
            None => oauth::register(&net, &endpoints, &redirect_uri).map_err(sign_in_failed)?,
        };
        Ok(SignIn::new(endpoints, client, redirect_uri))
    })
    .await??;
    let authorization_url = sign_in.authorization_url();
    let generation = state.connector_auth.next_generation();
    let task = tokio::spawn(wait_for_browser(
        state.clone(),
        extension.clone(),
        name,
        exchange_env,
        listener,
        sign_in,
        generation,
    ));
    // A sign-in replaced here is ended as a cancelled one, so that the client that started it stops
    // waiting; the client that started this one hears of it from the answer.
    let replaced = state.connector_auth.start_waiting(
        &extension,
        Waiting {
            generation,
            task: task.abort_handle(),
        },
    );
    // The library as clients are served it says the sign-in waits.
    announce_off_thread(state).await;
    if let Some(earlier) = replaced {
        state.broadcast(Event::ConnectorSignInEnded {
            extension: extension.clone(),
            run: earlier,
            outcome: ConnectorSignInOutcome::Cancelled,
            error: None,
        });
    }
    Ok(Some(Event::ConnectorSignInStarted {
        id: request_id,
        extension,
        authorization_url,
        run: generation,
    }))
}

/// `cancel_connector_sign_in`: ends the connector `extension`'s waiting sign-in.
pub async fn cancel(state: &Arc<AppState>, extension: &str) -> Result<()> {
    let Some(run) = state.connector_auth.cancel_waiting(extension) else {
        return Err(CodedError::raised(
            error_code::CONNECTOR_SIGN_IN_NOT_RUNNING,
            format!("no sign-in to the connector `{extension}` waits for the browser"),
            &[("extension", extension)],
        ));
    };
    announce_off_thread(state).await;
    state.broadcast(Event::ConnectorSignInEnded {
        extension: extension.to_string(),
        run,
        outcome: ConnectorSignInOutcome::Cancelled,
        error: None,
    });
    Ok(())
}

/// `sign_out_connector`: signs the connector `extension` out.
pub async fn sign_out(state: &Arc<AppState>, extension: String) -> Result<()> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        oauth_connector(&state, &extension)?;
        if let Some(reference) = state.store.delete_connector_sign_in(&extension)? {
            state.secrets.remove_all([reference]);
        }
        state.connector_auth.forget_sessions(&extension);
        announce(&state);
        Ok(())
    })
    .await?
}

/// Whether a connector's server changed from `before` to `after` in a way a sign-in to it no
/// longer holds for: another URL, OAuth turned off, or another client.
pub(super) fn same_sign_in(before: &ConnectorServer, after: &ConnectorServer) -> bool {
    match (before, after) {
        (
            ConnectorServer::Remote {
                url: url_before,
                oauth: Some(before),
                ..
            },
            ConnectorServer::Remote {
                url: url_after,
                oauth: Some(after),
                ..
            },
        ) => {
            oauth::canonical_resource(url_before) == oauth::canonical_resource(url_after)
                && before.client_id == after.client_id
        }
        _ => false,
    }
}

/// Signs the connector `extension` out and ends its waiting sign-in, as a change to its server
/// that the sign-in no longer holds for does; what fails is logged, as the change is made.
pub(super) fn drop_sign_in(state: &Arc<AppState>, extension: &str) {
    if let Some(run) = state.connector_auth.cancel_waiting(extension) {
        // The change that called this announces the library once it is made.
        state.broadcast(Event::ConnectorSignInEnded {
            extension: extension.to_string(),
            run,
            outcome: ConnectorSignInOutcome::Cancelled,
            error: None,
        });
    }
    match state.store.delete_connector_sign_in(extension) {
        Ok(Some(reference)) => state.secrets.remove_all([reference]),
        Ok(None) => {}
        Err(err) => tracing::warn!(extension, "could not sign a changed connector out: {err}"),
    }
    state.connector_auth.forget_sessions(extension);
}

/// What a sign-in starts from, read before it waits on anything.
struct Prepared {
    name: String,
    endpoints: oauth::Endpoints,
    /// The connector's own client, where it names one.
    client: Option<oauth::Client>,
    env: HashMap<String, String>,
}

/// The connector `extension`, refused unless it is a connector whose server signs in with OAuth.
pub(super) fn oauth_connector(
    state: &AppState,
    extension: &str,
) -> Result<(ExtensionPackage, String, crate::protocol::ConnectorOAuth)> {
    let package = state.store.require_extension(extension)?;
    if package.kind != ExtensionKind::Connector {
        return Err(not_a_connector(extension));
    }
    match package.connector.clone() {
        Some(ConnectorServer::Remote {
            url,
            oauth: Some(oauth),
            ..
        }) => Ok((package, url, oauth)),
        _ => Err(invalid(
            "oauth",
            "is not set: the connector does not sign in with OAuth",
        )),
    }
}

fn prepare(state: &AppState, extension: &str) -> Result<Prepared> {
    let (package, url, settings) = oauth_connector(state, extension)?;
    let env = oauth::network_env();
    let net = Net { env: &env };
    let endpoints = oauth::discover(&net, &url).map_err(sign_in_failed)?;
    let client = match settings.client_id {
        Some(id) => {
            let secret = match settings.client_secret {
                Some(crate::protocol::ConnectorValue::Secret { set: true }) => {
                    Some(secrets::resolve(
                        &state.store,
                        &state.secrets,
                        extension,
                        ConnectorSecretField::OAuth,
                        OAUTH_CLIENT_SECRET,
                    )?)
                }
                _ => None,
            };
            Some(oauth::Client {
                id,
                secret,
                secret_in_form: endpoints.secret_in_form,
            })
        }
        None => None,
    };
    Ok(Prepared {
        name: package.name,
        endpoints,
        client,
        env,
    })
}

fn sign_in_failed(reason: String) -> anyhow::Error {
    CodedError::raised(
        error_code::CONNECTOR_SIGN_IN_FAILED,
        format!("the sign-in to the connector's server could not begin: {reason}"),
        &[],
    )
}

/// What the loopback address's handler works with.
struct Callback {
    state: Arc<AppState>,
    extension: String,
    name: String,
    env: HashMap<String, String>,
    sign_in: Arc<SignIn>,
    generation: u64,
    /// Whether [`finish`] ended the waiting itself, under the library's lock, before announcing
    /// the library: the answer then reports the outcome without ending it again, and announces
    /// the library itself where `finish` ended the wait but failed to record the sign-in.
    ended_by_finish: std::sync::atomic::AtomicBool,
    /// Taken by the answer that ends the sign-in, which stops the server.
    done: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
}

#[derive(serde::Deserialize)]
struct Answer {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

/// Serves the loopback address until the browser comes back with this sign-in's answer, or
/// [`SIGN_IN_WAIT`] runs out; the task is aborted where the sign-in is cancelled or replaced.
async fn wait_for_browser(
    state: Arc<AppState>,
    extension: String,
    name: String,
    env: HashMap<String, String>,
    listener: tokio::net::TcpListener,
    sign_in: SignIn,
    generation: u64,
) {
    let (done, ended) = tokio::sync::oneshot::channel();
    let callback = Arc::new(Callback {
        state: state.clone(),
        extension: extension.clone(),
        name,
        env,
        sign_in: Arc::new(sign_in),
        generation,
        ended_by_finish: std::sync::atomic::AtomicBool::new(false),
        done: Mutex::new(Some(done)),
    });
    let router = Router::new()
        .route(CALLBACK_PATH, get(come_back))
        .with_state(callback);
    let serving = axum::serve(listener, router).with_graceful_shutdown(async move {
        let _ = ended.await;
    });
    match tokio::time::timeout(SIGN_IN_WAIT, serving).await {
        Ok(_) => {}
        Err(_) => {
            if state.connector_auth.end_waiting(&extension, generation) {
                announce_off_thread(&state).await;
                state.broadcast(Event::ConnectorSignInEnded {
                    extension,
                    run: generation,
                    outcome: ConnectorSignInOutcome::TimedOut,
                    error: None,
                });
            }
        }
    }
}

/// The browser coming back to the loopback address: an answer of another `state` is turned away
/// and the sign-in goes on waiting; this sign-in's ends it, its code exchanged for the tokens.
async fn come_back(
    State(callback): State<Arc<Callback>>,
    Query(answer): Query<Answer>,
) -> Html<String> {
    if answer.state.as_deref() != Some(callback.sign_in.state.as_str()) {
        return page(
            "This is not the sign-in Octoboard is waiting for. Start it again in Octoboard.",
        );
    }
    let Some(done) = callback.done.lock().ok().and_then(|mut done| done.take()) else {
        return page("This sign-in has already ended.");
    };
    let outcome = match (answer.code, answer.error) {
        (Some(code), None) => {
            let finishing = callback.clone();
            tokio::task::spawn_blocking(move || finish(&finishing, &code))
                .await
                .unwrap_or_else(|err| Err(err.to_string()))
        }
        (_, error) => Err(match (error, answer.error_description) {
            (Some(error), Some(description)) => format!("{error}: {description}"),
            (Some(error), None) => error,
            (None, _) => "the server sent no code".to_string(),
        }),
    };
    let _ = done.send(());
    let ended_by_finish = callback
        .ended_by_finish
        .load(std::sync::atomic::Ordering::SeqCst);
    let ended_here = !ended_by_finish
        && callback
            .state
            .connector_auth
            .end_waiting(&callback.extension, callback.generation);
    // Announced where the wait ended here, and where `finish` ended it but its outcome is a
    // failure (it announces only a sign-in it recorded).
    if ended_here || (ended_by_finish && outcome.is_err()) {
        announce_off_thread(&callback.state).await;
    }
    let still_waiting = ended_by_finish || ended_here;
    let (outcome, error) = match &outcome {
        Ok(()) => (ConnectorSignInOutcome::Succeeded, None),
        Err(error) => (ConnectorSignInOutcome::Failed, Some(error.clone())),
    };
    if still_waiting {
        callback.state.broadcast(Event::ConnectorSignInEnded {
            extension: callback.extension.clone(),
            run: callback.generation,
            outcome,
            error: error.clone(),
        });
    }
    match error {
        None => page(&format!(
            "Octoboard is signed in to {}. You can close this window.",
            callback.name
        )),
        Some(error) => page(&format!(
            "Octoboard could not sign in to {}: {error}",
            callback.name
        )),
    }
}

/// Exchanges `code` for the tokens, keeps them and records the connector as signed in.
fn finish(callback: &Callback, code: &str) -> Result<(), String> {
    let state = &callback.state;
    let net = Net { env: &callback.env };
    let grant = oauth::exchange_code(&net, &callback.sign_in, code, now_millis())?;
    let reference = secrets::new_reference();
    keep_grant(state, &callback.name, &reference, &grant).map_err(|err| format!("{err:#}"))?;
    // Under the library's lock, as every change to a connector's record is: a delete, or an edit
    // of its server that the sign-in no longer holds for, cancels the waiting sign-in under the
    // same lock, so a sign-in still waiting here is one the connector still holds for.
    let _writes = super::lock_library_writes();
    // The waiting ends here, before the library is announced, so that its listing no longer says
    // the sign-in waits.
    let still_waiting = state
        .connector_auth
        .end_waiting(&callback.extension, callback.generation);
    callback
        .ended_by_finish
        .store(still_waiting, std::sync::atomic::Ordering::SeqCst);
    let recorded = if still_waiting {
        state
            .store
            .set_connector_sign_in(&callback.extension, &reference, now_millis())
            .map_err(|err| err.to_string())
            .and_then(|earlier| {
                earlier.ok_or_else(|| "the connector was deleted meanwhile".to_string())
            })
    } else {
        Err("the sign-in was cancelled".to_string())
    };
    match recorded {
        Ok(earlier) => {
            state
                .secrets
                .remove_all(earlier.filter(|earlier| *earlier != reference));
        }
        Err(error) => {
            state.secrets.remove_all([reference]);
            return Err(error);
        }
    }
    state.connector_auth.forget_sessions(&callback.extension);
    announce(state);
    Ok(())
}

/// Keeps `grant` under `reference` in the credential store, replacing what was kept there.
pub(super) fn keep_grant(
    state: &AppState,
    connector: &str,
    reference: &str,
    grant: &Grant,
) -> Result<()> {
    let label = format!("{} connector {connector}: OAuth sign-in", crate::APP_NAME);
    let value = serde_json::to_string(grant)?;
    state.secrets.put(reference, &label, &value)
}

/// The grant kept under `reference`.
pub(super) fn read_grant(state: &AppState, reference: &str) -> Result<Grant> {
    let value = state.secrets.resolve(reference)?;
    Ok(serde_json::from_str(&value)?)
}

/// A small page for the browser that came back, which tells the user what happened.
fn page(text: &str) -> Html<String> {
    let text = text
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    Html(format!(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>{}</title></head>\
         <body style=\"font-family: system-ui, sans-serif; margin: 3em\"><p>{text}</p></body></html>",
        crate::APP_NAME
    ))
}
