//! Signing Octoboard in to and out of a connector's remote server with OAuth, once for the whole
//! application (`sign_in_connector`, `cancel_connector_sign_in`, `sign_out_connector`), and
//! completing a waiting sign-in from a pasted callback address (`submit_connector_sign_in_callback`).
//!
//! A sign-in finds the server's authorization server and a client (the connector's own, or one
//! registered for the sign-in), then waits on a loopback address of the daemon's host for the
//! browser to come back from the sign-in page whose address the request answers with, for up to
//! [`SIGN_IN_WAIT`]. The code it comes back with is exchanged for the tokens, which are kept whole
//! in one item of the system's credential store or secrets file; the database records the item's
//! reference and that the connector is signed in. The item is kept before the record that refers
//! to it is written, and the one a record no longer refers to is removed after, as for the
//! connector's secrets.
//!
//! The same requests sign in to a plugin's MCP server that Octoboard signs in to (`server` given;
//! see `plugin_servers`): the sign-in is for the address the server's URL settles to as the user
//! signs in, kept with the tokens, and the tokens go to that address alone.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::Result;
use axum::extract::{Query, State};
use axum::response::Html;
use axum::routing::get;
use axum::Router;

use super::callback_page::{outcome_page, Outcome};
use super::{announce, announce_off_thread, invalid, not_a_connector};
use crate::extensions::oauth::live::Waiting;
use crate::extensions::oauth::{self, Grant, Net, SignIn};
use crate::extensions::plugin_servers as pure;
use crate::extensions::secrets;
use crate::protocol::{
    error_code, AddressChangedThrough, CodedError, ConnectorOAuth, ConnectorSecretField,
    ConnectorServer, ConnectorSignInOutcome, ConnectorSignInState, ConnectorTransport, Event,
    ExtensionKind, ExtensionPackage, LoopbackCallback, OAUTH_CLIENT_SECRET,
};
use crate::state::AppState;
use crate::store::Store;

use crate::time::now_millis;

/// How long a sign-in waits for the browser to come back.
pub const SIGN_IN_WAIT: Duration = Duration::from_secs(600);
/// The path of the loopback address the browser comes back to.
const CALLBACK_PATH: &str = "/callback";

/// What a sign-in is to: a connector (`server` absent) or the MCP server `server` of a plugin,
/// both by the package's id.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Subject {
    pub id: String,
    pub server: Option<String>,
}

impl Subject {
    pub fn new(id: impl Into<String>, server: Option<String>) -> Self {
        Self {
            id: id.into(),
            server,
        }
    }

    /// The key the daemon's memory holds its sign-in, grants and sessions under.
    pub fn key(&self) -> String {
        oauth::target_key(&self.id, self.server.as_deref())
    }

    /// `connector_sign_in_ended` for this subject's run `run`.
    pub fn ended(&self, run: u64, outcome: ConnectorSignInOutcome, error: Option<String>) -> Event {
        Event::ConnectorSignInEnded {
            extension: self.id.clone(),
            server: self.server.clone(),
            run,
            outcome,
            error,
        }
    }
}

/// A sign-in as the records hold it, for either kind of subject.
pub(super) struct Recorded {
    /// The reference its tokens are kept under; absent once they were removed.
    pub reference: Option<String>,
    pub state: ConnectorSignInState,
    pub error: Option<String>,
    /// For a plugin's server whose sign-in expired because its address changed: what moved it.
    pub address_changed_through: Option<AddressChangedThrough>,
}

/// The records of `subject`'s sign-in; `None` while it is signed out.
pub(super) fn recorded(store: &Store, subject: &Subject) -> Result<Option<Recorded>> {
    Ok(match &subject.server {
        None => store
            .connector_sign_in(&subject.id)?
            .map(|(reference, state)| Recorded {
                reference: Some(reference),
                state,
                error: None,
                address_changed_through: None,
            }),
        Some(server) => store
            .plugin_server_sign_in(&subject.id, server)?
            .map(|record| Recorded {
                reference: record.reference,
                state: record.state,
                error: record.error,
                address_changed_through: record.address_changed_through,
            }),
    })
}

/// Marks `subject`'s sign-in whose tokens are kept under `reference` as expired for `reason`.
pub(super) fn expire_recorded(
    store: &Store,
    subject: &Subject,
    reference: &str,
    reason: &str,
) -> Result<bool> {
    Ok(match &subject.server {
        None => store.expire_connector_sign_in(&subject.id, reference, reason)?,
        Some(server) => {
            store.expire_plugin_server_sign_in(&subject.id, server, reference, reason)?
        }
    })
}

/// Moves `subject`'s sign-in from the tokens' reference `from` to `to`.
pub(super) fn replace_reference(
    store: &Store,
    subject: &Subject,
    from: &str,
    to: &str,
) -> Result<bool> {
    Ok(match &subject.server {
        None => store.replace_connector_sign_in_reference(&subject.id, from, to)?,
        Some(server) => {
            store.replace_plugin_server_sign_in_reference(&subject.id, server, from, to)?
        }
    })
}

/// Signs `subject` out; the reference its tokens were kept under, if it had any.
fn delete_recorded(store: &Store, subject: &Subject) -> Result<Option<String>> {
    Ok(match &subject.server {
        None => store.delete_connector_sign_in(&subject.id)?,
        Some(server) => store.delete_plugin_server_sign_in(&subject.id, server)?,
    })
}

/// `sign_in_connector`: begins the sign-in of the connector `extension`, or with `server` of that
/// MCP server of the plugin `extension`, and answers with the address of its sign-in page.
pub async fn sign_in(
    state: &Arc<AppState>,
    request_id: Option<String>,
    extension: String,
    server: Option<String>,
) -> Result<Option<Event>> {
    let subject = Subject::new(extension, server);
    let prepared = {
        let state = state.clone();
        let subject = subject.clone();
        tokio::task::spawn_blocking(move || prepare(&state, &subject)).await??
    };
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    let callback =
        LoopbackCallback::http("127.0.0.1", listener.local_addr()?.port(), CALLBACK_PATH);
    let redirect_uri = callback.redirect_uri();
    let Prepared {
        name,
        endpoints,
        client,
        env,
        address,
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
    let waiting_address = address.clone();
    let task = tokio::spawn(wait_for_browser(
        state.clone(),
        subject.clone(),
        name,
        address,
        exchange_env,
        listener,
        sign_in,
        generation,
    ));
    // A sign-in replaced here is ended as a cancelled one, so that the client that started it stops
    // waiting; the client that started this one hears of it from the answer.
    let replaced = state.connector_auth.start_waiting(
        &subject.key(),
        Waiting {
            generation,
            task: task.abort_handle(),
            address: waiting_address,
            callback: callback.clone(),
        },
    );
    // The library as clients are served it says the sign-in waits.
    announce_off_thread(state).await;
    if let Some(earlier) = replaced {
        state.broadcast(subject.ended(earlier, ConnectorSignInOutcome::Cancelled, None));
    }
    Ok(Some(Event::ConnectorSignInStarted {
        id: request_id,
        extension: subject.id,
        server: subject.server,
        authorization_url,
        run: generation,
        callback: Some(callback),
    }))
}

/// `cancel_connector_sign_in`: ends the connector `extension`'s waiting sign-in, or with `server`
/// that of the plugin's MCP server.
pub async fn cancel(state: &Arc<AppState>, extension: &str, server: Option<String>) -> Result<()> {
    let subject = Subject::new(extension, server);
    let Some(run) = state.connector_auth.cancel_waiting(&subject.key()) else {
        return Err(not_waiting(&subject));
    };
    announce_off_thread(state).await;
    state.broadcast(subject.ended(run, ConnectorSignInOutcome::Cancelled, None));
    Ok(())
}

/// `submit_connector_sign_in_callback`: requests `address`, the callback address pasted for the
/// connector `extension`'s waiting sign-in (or with `server`, that of the plugin's MCP server),
/// once at the loopback callback the sign-in waits on; see [`crate::sign_in_callback`].
/// The sign-in's outcome is announced by its own listener, as for a browser on this host.
pub async fn submit_callback(
    state: &Arc<AppState>,
    extension: &str,
    server: Option<String>,
    address: &str,
) -> Result<()> {
    let subject = Subject::new(extension, server);
    let Some(callback) = state.connector_auth.waiting_callback(&subject.key()) else {
        return Err(not_waiting(&subject));
    };
    crate::sign_in_callback::submit(&callback, address).await
}

/// The refusal of a request for a sign-in of `subject` that does not wait.
fn not_waiting(subject: &Subject) -> anyhow::Error {
    let extension = subject.id.as_str();
    let mut params = vec![("extension", extension)];
    if let Some(server) = subject.server.as_deref() {
        params.push(("server", server));
    }
    CodedError::raised(
        error_code::CONNECTOR_SIGN_IN_NOT_RUNNING,
        format!("no sign-in to `{extension}`'s server waits for the browser"),
        &params,
    )
}

/// `sign_out_connector`: signs the connector `extension` out, or with `server` that MCP server of
/// the plugin.
pub async fn sign_out(
    state: &Arc<AppState>,
    extension: String,
    server: Option<String>,
) -> Result<()> {
    let state = state.clone();
    let subject = Subject::new(extension, server);
    tokio::task::spawn_blocking(move || {
        oauth_subject(&state, &subject)?;
        if let Some(reference) = delete_recorded(&state.store, &subject)? {
            state.secrets.remove_all([reference]);
        }
        state.connector_auth.forget_sessions(&subject.key());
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
    let subject = Subject::new(extension, None);
    if let Some(run) = state.connector_auth.cancel_waiting(&subject.key()) {
        // The change that called this announces the library once it is made.
        state.broadcast(subject.ended(run, ConnectorSignInOutcome::Cancelled, None));
    }
    match delete_recorded(&state.store, &subject) {
        Ok(Some(reference)) => state.secrets.remove_all([reference]),
        Ok(None) => {}
        Err(err) => tracing::warn!(extension, "could not sign a changed connector out: {err}"),
    }
    state.connector_auth.forget_sessions(&subject.key());
}

/// What a sign-in starts from, read before it waits on anything.
struct Prepared {
    name: String,
    endpoints: oauth::Endpoints,
    /// The connector's own client, where it names one.
    client: Option<oauth::Client>,
    env: HashMap<String, String>,
    /// For a plugin's server, the address its URL settled to, which the sign-in is for.
    address: Option<String>,
}

/// The subject's OAuth settings, refused unless it is a connector, or a plugin's MCP server,
/// that signs in with OAuth.
fn oauth_subject(state: &AppState, subject: &Subject) -> Result<()> {
    match &subject.server {
        None => oauth_connector(state, &subject.id).map(|_| ()),
        Some(server) => plugin_oauth(state, &subject.id, server).map(|_| ()),
    }
}

/// The plugin `extension`'s MCP server `server` with the OAuth settings Octoboard signs in to it
/// by, refused with `unknown_extension` for a package that is no plugin declaring it and with
/// `connector_invalid` (field `oauth`) for a server Octoboard does not sign in to.
fn plugin_oauth(
    state: &AppState,
    extension: &str,
    server: &str,
) -> Result<(ExtensionPackage, ConnectorServer, ConnectorOAuth)> {
    let package = state.store.require_extension(extension)?;
    let definition = super::super::plugin_servers::require_server(&package, server)?;
    let given = state.store.plugin_server_given(extension, server)?;
    match (definition, given.and_then(|given| given.oauth)) {
        (
            Some(
                definition @ ConnectorServer::Remote {
                    transport: ConnectorTransport::StreamableHttp,
                    ..
                },
            ),
            Some(oauth),
        ) => Ok((package, definition, oauth)),
        _ => Err(invalid(
            "oauth",
            "is not set: Octoboard does not sign in to this server",
        )),
    }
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

fn prepare(state: &AppState, subject: &Subject) -> Result<Prepared> {
    let env = oauth::network_env();
    let (name, url, settings, address) = match &subject.server {
        None => {
            let (package, url, settings) = oauth_connector(state, &subject.id)?;
            (package.name, url, settings, None)
        }
        Some(server) => {
            let (package, definition, settings) = plugin_oauth(state, &subject.id, server)?;
            let url = settled_url(state, &subject.id, server, &definition, &env)?;
            (
                format!("{} {server}", package.name),
                url.clone(),
                settings,
                Some(url),
            )
        }
    };
    let net = Net { env: &env };
    let endpoints = oauth::discover(&net, &url).map_err(sign_in_failed)?;
    let client = match settings.client_id {
        Some(id) => {
            let secret = match settings.client_secret {
                Some(crate::protocol::ConnectorValue::Secret { set: true }) => {
                    Some(match &subject.server {
                        None => secrets::resolve(
                            &state.store,
                            &state.secrets,
                            &subject.id,
                            ConnectorSecretField::OAuth,
                            OAUTH_CLIENT_SECRET,
                        )?,
                        Some(server) => secrets::resolve_plugin(
                            &state.store,
                            &state.secrets,
                            &subject.id,
                            server,
                            ConnectorSecretField::OAuth,
                            OAUTH_CLIENT_SECRET,
                        )?,
                    })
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
        name,
        endpoints,
        client,
        env,
        address,
    })
}

/// The address the URL of the plugin `extension`'s server `server` settles to in `env`, with the
/// values given to its variables: refused with `connector_invalid` (field `oauth`) where it names a
/// variable nothing fills, or settles to an `http` address other than a loopback one, and with
/// `connector_secret_failed` or `connector_secret_file_failed` where a secret of a variable it
/// names cannot be read.
pub(crate) fn settled_url(
    state: &AppState,
    extension: &str,
    server: &str,
    definition: &ConnectorServer,
    env: &HashMap<String, String>,
) -> Result<String> {
    let url = settled_address(state, extension, server, definition, env)?;
    oauth::check_endpoint(&url)
        .map_err(|reason| invalid("oauth", &format!("cannot be used: {reason}")))?;
    Ok(url)
}

/// The address the URL of the plugin `extension`'s server `server` settles to, as `settled_url`
/// has it but without holding it to what a sign-in may be started at: that is no part of which
/// address it is, which is what a sign-in already begun is compared by.
pub(crate) fn settled_address(
    state: &AppState,
    extension: &str,
    server: &str,
    definition: &ConnectorServer,
    env: &HashMap<String, String>,
) -> Result<String> {
    let given = state
        .store
        .plugin_server_given(extension, server)?
        .unwrap_or_default();
    let Some(url) = pure::settle_url(
        &state.store,
        &state.secrets,
        extension,
        server,
        definition,
        &given.variables,
        env,
    )?
    else {
        let values = pure::Values {
            variables: given.variables,
            env: given.env,
            headers: given.headers,
        };
        let missing = pure::missing_variables(definition, &values, env);
        return Err(invalid(
            "oauth",
            &format!(
                "cannot be signed in to until its URL is filled in: {} has no value",
                if missing.is_empty() {
                    "a variable".to_string()
                } else {
                    missing.join(", ")
                }
            ),
        ));
    };
    Ok(url)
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
    subject: Subject,
    name: String,
    address: Option<String>,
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
#[allow(clippy::too_many_arguments)]
async fn wait_for_browser(
    state: Arc<AppState>,
    subject: Subject,
    name: String,
    address: Option<String>,
    env: HashMap<String, String>,
    listener: tokio::net::TcpListener,
    sign_in: SignIn,
    generation: u64,
) {
    let (done, ended) = tokio::sync::oneshot::channel();
    let callback = Arc::new(Callback {
        state: state.clone(),
        subject: subject.clone(),
        name,
        address,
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
            if state.connector_auth.end_waiting(&subject.key(), generation) {
                announce_off_thread(&state).await;
                state.broadcast(subject.ended(generation, ConnectorSignInOutcome::TimedOut, None));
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
    let language = interface_language(&callback.state).await;
    if answer.state.as_deref() != Some(callback.sign_in.state.as_str()) {
        return outcome_page(
            language.as_deref(),
            Outcome::NotThisSignIn,
            &callback.name,
            None,
        );
    }
    let Some(done) = callback.done.lock().ok().and_then(|mut done| done.take()) else {
        return outcome_page(
            language.as_deref(),
            Outcome::AlreadyEnded,
            &callback.name,
            None,
        );
    };
    let outcome = match (answer.code, answer.error) {
        (Some(code), None) => {
            let finishing = callback.clone();
            tokio::task::spawn_blocking(move || finish(&finishing, &code))
                .await
                .unwrap_or_else(|err| Err(NotFinished::Failed(err.to_string())))
        }
        (_, error) => Err(NotFinished::Failed(
            match (error, answer.error_description) {
                (Some(error), Some(description)) => format!("{error}: {description}"),
                (Some(error), None) => error,
                (None, _) => NO_CODE.to_string(),
            },
        )),
    };
    let _ = done.send(());
    let ended_by_finish = callback
        .ended_by_finish
        .load(std::sync::atomic::Ordering::SeqCst);
    let ended_here = !ended_by_finish
        && callback
            .state
            .connector_auth
            .end_waiting(&callback.subject.key(), callback.generation);
    // Announced where the wait ended here, and where `finish` ended it but its outcome is a
    // failure (it announces only a sign-in it recorded).
    if ended_here || (ended_by_finish && outcome.is_err()) {
        announce_off_thread(&callback.state).await;
    }
    let still_waiting = ended_by_finish || ended_here;
    let (outcome, error) = match &outcome {
        Ok(()) => (ConnectorSignInOutcome::Succeeded, None),
        Err(NotFinished::Failed(error)) => (ConnectorSignInOutcome::Failed, Some(error.clone())),
        Err(NotFinished::AddressMoved) => (ConnectorSignInOutcome::Cancelled, None),
    };
    let moved = matches!(outcome, ConnectorSignInOutcome::Cancelled);
    if still_waiting {
        callback.state.broadcast(callback.subject.ended(
            callback.generation,
            outcome,
            error.clone(),
        ));
    }
    let outcome = match (&error, moved) {
        (Some(_), _) => Outcome::Failed,
        (None, true) => Outcome::AddressMoved,
        (None, false) => Outcome::SignedIn,
    };
    // The page shows what the server or the system said, not the daemon's own note that no code came.
    let detail = error.as_deref().filter(|error| *error != NO_CODE);
    outcome_page(language.as_deref(), outcome, &callback.name, detail)
}

/// The failure of an answer with neither a code nor an error, for the ended event.
const NO_CODE: &str = "the server sent no code";

/// The language the user chose for the interface, if one has been chosen (the page the browser
/// lands on is in it); read off the async thread, like the module's other store work.
async fn interface_language(state: &Arc<AppState>) -> Option<String> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || state.store.interface_language().ok().flatten())
        .await
        .ok()
        .flatten()
}

/// Why a sign-in that came back did not finish.
enum NotFinished {
    /// The sign-in failed, for the reason given.
    Failed(String),
    /// The server's address moved while the browser was away, so the sign-in is for an address it
    /// no longer has: it ends as cancelled, like one a change of the address ends as it waits.
    AddressMoved,
}

/// Exchanges `code` for the tokens, keeps them and records the connector as signed in.
fn finish(callback: &Callback, code: &str) -> Result<(), NotFinished> {
    let state = &callback.state;
    let net = Net { env: &callback.env };
    let mut grant = oauth::exchange_code(&net, &callback.sign_in, code, now_millis())
        .map_err(NotFinished::Failed)?;
    grant.address = callback.address.clone();
    let reference = secrets::new_reference();
    keep_grant(
        state,
        &named(&callback.subject, &callback.name),
        &reference,
        &grant,
    )
    .map_err(|err| NotFinished::Failed(format!("{err:#}")))?;
    // Under the library's lock, as every change to a connector's record is: a delete, or an edit
    // of its server that the sign-in no longer holds for, cancels the waiting sign-in under the
    // same lock, so a sign-in still waiting here is one the connector still holds for.
    let _writes = super::lock_library_writes();
    // The waiting ends here, before the library is announced, so that its listing no longer says
    // the sign-in waits.
    let still_waiting = state
        .connector_auth
        .end_waiting(&callback.subject.key(), callback.generation);
    callback
        .ended_by_finish
        .store(still_waiting, std::sync::atomic::Ordering::SeqCst);
    let recorded = if still_waiting && address_moved(state, callback) {
        Err(NotFinished::AddressMoved)
    } else if still_waiting {
        record_signed_in(state, callback, &reference)
            .map_err(|err| NotFinished::Failed(err.to_string()))
            .and_then(|earlier| {
                earlier.ok_or_else(|| {
                    NotFinished::Failed("the connector was deleted meanwhile".to_string())
                })
            })
    } else {
        Err(NotFinished::Failed("the sign-in was cancelled".to_string()))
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
    state
        .connector_auth
        .forget_sessions(&callback.subject.key());
    super::super::connection_test::test_in_background(
        &callback.state,
        &callback.subject.id,
        callback.subject.server.as_deref(),
    );
    announce(state);
    Ok(())
}

/// `connector <name>`, or `plugin <name>` for a plugin's server, as the credential store's manager
/// labels the items.
pub(super) fn named(subject: &Subject, name: &str) -> String {
    match subject.server {
        None => format!("connector {name}"),
        Some(_) => format!("plugin {name}"),
    }
}

/// Whether the URL of the plugin server this sign-in is for settles, as of now, to another address
/// than the one the sign-in began at: a value given to a variable, a new version or the
/// environment moved it while the browser was away. A URL that cannot be settled decides nothing.
fn address_moved(state: &AppState, callback: &Callback) -> bool {
    let (Some(server), Some(address)) = (&callback.subject.server, &callback.address) else {
        return false;
    };
    let env = super::super::last_captured_environment().unwrap_or_else(|| callback.env.clone());
    let Ok(package) = state.store.require_extension(&callback.subject.id) else {
        return false;
    };
    let Some(definition) = package
        .plugin_servers
        .iter()
        .find(|entry| &entry.name == server)
        .and_then(|entry| entry.definition.as_ref())
    else {
        return false;
    };
    match settled_address(state, &callback.subject.id, server, definition, &env) {
        Ok(now) => pure::address_digest(&now) != pure::address_digest(address),
        Err(_) => false,
    }
}

/// Records the callback's subject as signed in, its tokens kept under `reference`; the reference
/// the sign-in it replaced kept its tokens under, or `None` where the subject is gone.
fn record_signed_in(
    state: &AppState,
    callback: &Callback,
    reference: &str,
) -> Result<Option<Option<String>>> {
    Ok(match &callback.subject.server {
        None => state
            .store
            .set_connector_sign_in(&callback.subject.id, reference, now_millis())?,
        Some(server) => state.store.set_plugin_server_sign_in(
            &callback.subject.id,
            server,
            reference,
            now_millis(),
            &pure::address_digest(callback.address.as_deref().unwrap_or_default()),
        )?,
    })
}

/// Keeps `grant` under `reference` in the credential store, or in the secrets file where the store
/// does not take it; a reference is put once, and a new grant takes a new one. `of` names the
/// connector or the plugin's server (`connector <name>`, `plugin <name>`), which the store's manager
/// shows.
pub(super) fn keep_grant(state: &AppState, of: &str, reference: &str, grant: &Grant) -> Result<()> {
    let label = format!("{} {of}: OAuth sign-in", crate::APP_NAME);
    let value = serde_json::to_string(grant)?;
    state.secrets.put(reference, &label, &value)
}

/// The grant kept under `reference`.
pub(super) fn read_grant(state: &AppState, reference: &str) -> Result<Grant> {
    let value = state.secrets.resolve(reference)?;
    Ok(serde_json::from_str(&value)?)
}
