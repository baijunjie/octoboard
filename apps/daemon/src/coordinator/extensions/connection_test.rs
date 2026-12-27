//! The connection test of a connector's or a plugin's MCP server (`test_connector`): the server
//! settled as a launch would give it, connected to as an agent would (MCP `initialize` then
//! `tools/list`; a remote server over its transport, a local one started in a process group of its
//! own and ended after), within [`TEST_TIMEOUT`], and what it came to kept for the listing
//! (`state::connection_checks`). A server a launch would leave out (a variable nothing fills, a
//! secret that is not set) is not tried. A daemon tests at start each server that is on, since no
//! result outlives it. One test of a server runs at a time: a request made while one runs joins
//! it, unless the server changed since that test read it; at most [`MAX_RUNNING`] servers are
//! tested at once, each read only once its turn comes.
//!
//! A test that does not connect says why in a code (`ConnectionFailure`, classified from the
//! typed failure of the transport, never from the words of one), with the server's own words or
//! the system's only where a code cannot hold them.

use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Result;
use serde_json::{json, Value};

use super::connectors::forward::{call_signed_in, Failed as CallFailed};
use super::connectors::sign_in::Subject;
use super::{announce_off_thread, plugin_servers};
use crate::extensions::oauth::forward::{self, Answer, Outgoing, SendFailure};
use crate::extensions::oauth::live::RemoteSession;
use crate::extensions::plugin_servers as pure;
use crate::extensions::secrets;
use crate::http_client::{ExchangeError, TransportError};
use crate::platform::proc::Reach;
use crate::processes::subprocess::{
    run_conversation_traced, Bounds, Conversation, ExchangeFailure, ExchangeTrace, Framing, Heard,
};
use crate::protocol::{
    ConnectionCheck, ConnectionFailure, ConnectionLeftOut, ConnectionResult, ConnectorSecretField,
    ConnectorServer, ConnectorTransport, ConnectorValue, Event, ExtensionKind, ExtensionPackage,
};
use crate::state::connection_checks::{Test, MAX_RUNNING};
use crate::state::AppState;
use crate::time::now_millis;

/// How long a test may take, from the start to the server let go.
pub(crate) const TEST_TIMEOUT: Duration = Duration::from_secs(20);

/// The most of a local server's output a test reads.
const STDOUT_LIMIT: usize = 1024 * 1024;
/// The pages of a server's tool list a test follows.
const MAX_PAGES: usize = 5;

/// `test_connector`: tests the connector `extension`'s server, or with `server` that MCP server of
/// the plugin `extension`, and answers with the result after announcing the listing that carries
/// it.
pub async fn test_connector(
    state: &Arc<AppState>,
    request_id: Option<String>,
    extension: String,
    server: Option<String>,
) -> Result<Option<Event>> {
    let connection = test(state, &extension, server.as_deref()).await?;
    Ok(Some(Event::ConnectorTested {
        id: request_id,
        extension,
        server,
        connection,
    }))
}

/// Tests the server, or joins the test running, and announces the listing. Refused with
/// `unknown_extension` for a package that is no connector (without `server`) or no plugin
/// declaring `server`. A test running on the server as it was before a change is not joined: this
/// one waits for it to end and runs its own.
pub async fn test(
    state: &Arc<AppState>,
    extension: &str,
    server: Option<&str>,
) -> Result<ConnectionCheck> {
    test_with_default(state, extension, server, None).await
}

pub(super) async fn test_with_default(
    state: &Arc<AppState>,
    extension: &str,
    server: Option<&str>,
    installed_version: Option<&str>,
) -> Result<ConnectionCheck> {
    // Refused before it waits for anything; what the test runs on is read again once it has its
    // turn.
    tested_package(state, extension, server).await?;
    let subject = Subject::new(extension, server.map(str::to_string));
    let key = subject.key();
    let mut retry_challenge = installed_version.is_some();
    let started = loop {
        match state.begin_connection_test(&key) {
            // A test that ends without a result (its task was cancelled or panicked) releases its
            // claim and closes the channel: the last result noted stands, and where none was, the
            // request fails, never answers an empty result.
            Test::Joined(mut joined) => {
                return match joined.recv().await {
                    // A shared result never publishes the challenge. Only a refusal needs
                    // another initialize, and only the initial discovery may retry it.
                    Ok(check) if retry_challenge && check.status == Some(401) => {
                        retry_challenge = false;
                        continue;
                    }
                    Ok(check) => Ok(check),
                    Err(_) => state
                        .connection_check(&key)
                        .ok_or_else(|| anyhow::anyhow!("the connection test did not finish")),
                };
            }
            // Its end, with a result or without, frees the server for a test of its own.
            Test::Outdated(mut outdated) => {
                let _ = outdated.recv().await;
            }
            Test::Started(started) => break started,
        }
    };
    // The wait for a turn is the claim's too, so a request meanwhile joins it; the server is read
    // only once the turn is had, so what a test runs on is never older than its start.
    let _turn = state.connection_test_turn().await;
    started.reads_now();
    let package = tested_package(state, extension, server).await?;
    let target = if let Some(version) = installed_version {
        if !package.enabled
            || package.current_version != version
            || server.is_some_and(|name| {
                package
                    .disabled_servers
                    .iter()
                    .any(|disabled| disabled == name)
            })
        {
            anyhow::bail!("the new server is no longer active");
        }
        // A test requested by a later edit may already have joined this one.
        // Test the current configuration, but never apply defaults to the edit.
        super::auto_oauth::unchanged(&package, server, version).map(|url| (url.to_owned(), version))
    } else {
        None
    };
    let env = {
        let state = state.clone();
        tokio::task::spawn_blocking(move || environment(&state))
            .await
            .unwrap_or_default()
    };
    // A refresh may invalidate the previous token on the server. Once
    // admitted, finish recording the replacement even after revocation.
    let daemon = state.admit_job()?;
    let state = &*daemon;
    let outcome = tokio::time::timeout(
        TEST_TIMEOUT + Duration::from_secs(5),
        run(state, &subject, package, env),
    )
    .await;
    let mut outcome = outcome.unwrap_or_else(|_| Err(Fail::timed_out()));
    let challenge = outcome
        .as_mut()
        .err()
        .and_then(|fail| fail.challenge.take());
    let check = check_of(outcome);
    state.finish_connection_test(started, &check);
    announce_off_thread(state).await;
    if let (Some((url, version)), Some(challenge)) = (target, challenge) {
        super::auto_oauth::confirm(state, subject, url, version.to_owned(), challenge).await;
    }
    Ok(check)
}

/// The package whose server `test` tests, or the refusal: `unknown_extension` for a package that
/// is no connector (without `server`) or no plugin declaring `server`.
async fn tested_package(
    state: &Arc<AppState>,
    extension: &str,
    server: Option<&str>,
) -> Result<ExtensionPackage> {
    let package = {
        let (state, extension) = (state.clone(), extension.to_string());
        tokio::task::spawn_blocking(move || state.store.require_extension(&extension)).await??
    };
    match server {
        Some(server) => {
            plugin_servers::require_server(&package, server)?;
        }
        None if package.kind != ExtensionKind::Connector => {
            return Err(super::connectors::not_a_connector(extension));
        }
        None => {}
    }
    Ok(package)
}

/// A test after a change that may have settled the server differently or a sign-in that completed,
/// run in the background; its result reaches clients with the listing. A test of the server that
/// already read it is outdated first, so neither this test nor a request after the change takes
/// its result. Called once the change is stored and before it is announced, so no client can see
/// the change and still join a test of the server as it was.
pub(crate) fn test_in_background(
    state: crate::state::DaemonState,
    extension: &str,
    server: Option<&str>,
) {
    state.outdate_connection_test(&crate::extensions::oauth::target_key(extension, server));
    // The unit tests of a request run the test themselves where they want it: one started behind
    // them would announce the listing and reach their stand-in servers at times they do not expect.
    #[cfg(test)]
    if true {
        let _ = (state, extension, server);
        return;
    }
    let (extension, server) = (extension.to_string(), server.map(str::to_string));
    // Every caller is on the daemon's runtime or on a thread of the daemon's own that holds a
    // handle to it (the sign-in's callback runs in a `spawn_blocking`).
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        tracing::debug!(%extension, "the connection test after a change was not run: no runtime");
        return;
    };
    runtime.spawn(async move {
        if let Err(err) = test(&state, &extension, server.as_deref()).await {
            tracing::debug!(%extension, "the connection test after a change was not run: {err:#}");
        }
    });
}

/// Tests, in the background, every server that is on and has no result yet: results live only in
/// memory (`state::connection_checks`), so a daemon that just started knows none, and the library
/// would read Not tested and show no tool counts until each was tested by hand. At most
/// [`MAX_RUNNING`] are in flight, each started only once one before it ends, so the pass holds no
/// claim on a server it has not come to, and a server that got a result while the pass waited is
/// left out.
pub fn spawn_start_tests(state: &Arc<AppState>) {
    let state = state.daemon_state();
    tokio::spawn(async move {
        let listed = state.clone();
        let extensions =
            match tokio::task::spawn_blocking(move || listed.store.list_extensions()).await {
                Ok(Ok(extensions)) => extensions,
                Ok(Err(err)) => {
                    tracing::warn!("the connection tests at start were not run: {err:#}");
                    return;
                }
                Err(err) => {
                    tracing::warn!("the connection tests at start were not run: {err}");
                    return;
                }
            };
        let mut pending =
            untested(&extensions, |key| state.connection_check(key).is_some()).into_iter();
        let mut running = tokio::task::JoinSet::new();
        loop {
            while running.len() < MAX_RUNNING {
                let Some((extension, server)) = pending.next() else {
                    break;
                };
                let key = crate::extensions::oauth::target_key(&extension, server.as_deref());
                if state.connection_check(&key).is_some() {
                    continue;
                }
                let state = state.clone();
                running.spawn(async move {
                    if let Err(err) = test(&state, &extension, server.as_deref()).await {
                        tracing::debug!(
                            %extension,
                            "the connection test at start was not run: {err:#}"
                        );
                    }
                });
            }
            if running.join_next().await.is_none() {
                return;
            }
        }
    });
}

/// The servers of `extensions` a start tests: each connector that is on, and each MCP server of a
/// plugin that is on that is not turned off itself, leaving out those `tested` (by the server's
/// key) already holds a result for. Each as the package's id and, for a plugin's, the server's
/// name.
fn untested(
    extensions: &[ExtensionPackage],
    tested: impl Fn(&str) -> bool,
) -> Vec<(String, Option<String>)> {
    let mut found = Vec::new();
    for package in extensions.iter().filter(|package| package.enabled) {
        match package.kind {
            ExtensionKind::Connector => found.push((package.id.clone(), None)),
            ExtensionKind::Plugin => found.extend(
                package
                    .plugin_servers
                    .iter()
                    .filter(|server| !package.disabled_servers.contains(&server.name))
                    .map(|server| (package.id.clone(), Some(server.name.clone()))),
            ),
            _ => {}
        }
    }
    found.retain(|(extension, server)| {
        !tested(&crate::extensions::oauth::target_key(
            extension,
            server.as_deref(),
        ))
    });
    found
}

/// The environment a launch would settle the server in: the login shell's as last captured, else
/// one taken now (blocking).
fn environment(_state: &AppState) -> HashMap<String, String> {
    // A test supplies its own environment to `run`, and never takes a login shell's.
    #[cfg(test)]
    return HashMap::new();
    #[cfg(not(test))]
    super::last_captured_environment()
        .or_else(|| crate::env_shell::cached_snapshot().ok())
        .unwrap_or_default()
}

/// Why a test ended in other than a connection.
#[derive(Debug)]
struct Fail {
    result: ConnectionResult,
    reason: Option<ConnectionLeftOut>,
    failure: Option<ConnectionFailure>,
    status: Option<u16>,
    exit_code: Option<i32>,
    message: Option<String>,
    challenge: Option<String>,
}

impl Fail {
    fn new(result: ConnectionResult, failure: ConnectionFailure) -> Self {
        Self {
            result,
            reason: None,
            failure: Some(failure),
            status: None,
            exit_code: None,
            message: None,
            challenge: None,
        }
    }

    /// With the server's own words, or the system's, of why: shortened, and never a secret's.
    fn said(mut self, text: impl AsRef<str>) -> Self {
        self.message = Some(crate::text::truncate(text.as_ref(), 200));
        self
    }

    fn left_out(reason: ConnectionLeftOut) -> Self {
        Self {
            result: ConnectionResult::LeftOut,
            reason: Some(reason),
            failure: None,
            status: None,
            exit_code: None,
            message: None,
            challenge: None,
        }
    }

    fn timed_out() -> Self {
        Self::new(ConnectionResult::Unreachable, ConnectionFailure::TimedOut)
    }

    /// A refusal the server answered with its status: needing a credential for `401` and `403`.
    fn refused(status: u16) -> Self {
        let result = if status == 401 || status == 403 {
            ConnectionResult::AuthRequired
        } else {
            ConnectionResult::Failed
        };
        let mut fail = Self::new(result, ConnectionFailure::HttpStatus);
        fail.status = Some(status);
        fail
    }

    /// The daemon's own end failed; the log says why, and the client is told none of it.
    fn internal(detail: impl std::fmt::Display) -> Self {
        tracing::warn!("a connection test could not be carried out: {detail}");
        Self::new(ConnectionResult::Failed, ConnectionFailure::InternalError)
    }

    /// The failure of a request that was sent or its answer read.
    fn of_send(failure: SendFailure) -> Self {
        match failure {
            SendFailure::NotSent(detail) => {
                tracing::debug!("a connection test's request was not sent: {detail}");
                Self::new(ConnectionResult::Failed, ConnectionFailure::RequestRefused)
            }
            SendFailure::TimedOut(_) => Self::timed_out(),
            SendFailure::Unreachable(text) => Self::new(
                ConnectionResult::Unreachable,
                ConnectionFailure::ConnectFailed,
            )
            .said(text),
            SendFailure::Transport(text) => {
                Self::new(ConnectionResult::Failed, ConnectionFailure::TransportFailed).said(text)
            }
            SendFailure::AnswerNotJson(_) => {
                Self::new(ConnectionResult::Failed, ConnectionFailure::AnswerNotJson)
            }
        }
    }

    /// The failure of a request to a server Octoboard signs in to.
    fn of_call(failed: CallFailed) -> Self {
        match failed {
            CallFailed::SignInNeeded { .. } => Self::new(
                ConnectionResult::AuthRequired,
                ConnectionFailure::SignInNeeded,
            ),
            CallFailed::Sending(failure) => Self::of_send(failure),
            CallFailed::Refused { status, .. } => Self::refused(status),
            CallFailed::SessionGone => {
                Self::new(ConnectionResult::Failed, ConnectionFailure::SessionEnded)
            }
            CallFailed::Internal(detail) => Self::internal(detail),
        }
    }

    /// The failure of an exchange whose reader made `Fail` of the answer, or whose transport
    /// failed.
    fn of_exchange(error: ExchangeError<Fail>) -> Self {
        match error {
            ExchangeError::Reader(fail) => fail,
            ExchangeError::Transport(TransportError { kind, text }) => {
                Self::of_send(SendFailure::of_transport(kind, text))
            }
        }
    }
}

type Outcome = Result<Option<u32>, Fail>;

/// What is left of the time the whole test may take, or the failure of having run out of it.
fn remaining(deadline: Instant) -> Result<Duration, Fail> {
    let left = deadline.saturating_duration_since(Instant::now());
    if left.is_zero() {
        Err(Fail::timed_out())
    } else {
        Ok(left)
    }
}

fn check_of(outcome: Outcome) -> ConnectionCheck {
    let at = now_millis();
    match outcome {
        Ok(tools) => ConnectionCheck {
            result: ConnectionResult::Connected,
            tools,
            reason: None,
            failure: None,
            status: None,
            exit_code: None,
            message: None,
            at,
        },
        Err(fail) => ConnectionCheck {
            result: fail.result,
            tools: None,
            reason: fail.reason,
            failure: fail.failure,
            status: fail.status,
            exit_code: fail.exit_code,
            message: fail.message,
            at,
        },
    }
}

/// What a test connects to.
enum Plan {
    LeftOut(ConnectionLeftOut),
    Local {
        command: String,
        args: Vec<String>,
        env: BTreeMap<String, String>,
        cwd: Option<String>,
    },
    Remote {
        url: String,
        headers: Vec<(String, String)>,
        sse: bool,
        /// Octoboard signs in to the server: the test goes through the sign-in's token.
        signed_in: bool,
    },
}

/// The result of testing `package`'s server `subject` in `env`, within [`TEST_TIMEOUT`] in all.
async fn run(
    state: &Arc<AppState>,
    subject: &Subject,
    package: ExtensionPackage,
    env: HashMap<String, String>,
) -> Outcome {
    let deadline = Instant::now() + TEST_TIMEOUT;
    let plan = {
        let (state, subject, env) = (state.clone(), subject.clone(), env.clone());
        tokio::task::spawn_blocking(move || plan_of(&state, &subject, &package, &env)).await
    };
    match plan {
        Err(err) => Err(Fail::internal(err)),
        Ok(Plan::LeftOut(reason)) => Err(Fail::left_out(reason)),
        Ok(Plan::Local {
            command,
            args,
            env: server_env,
            cwd,
        }) => tokio::task::spawn_blocking(move || {
            test_local(&command, &args, &server_env, cwd, &env, deadline)
        })
        .await
        .unwrap_or_else(|err| Err(Fail::internal(err))),
        Ok(Plan::Remote {
            url,
            headers,
            sse: true,
            ..
        }) => tokio::task::spawn_blocking(move || test_sse(&url, &headers, &env, deadline))
            .await
            .unwrap_or_else(|err| Err(Fail::internal(err))),
        Ok(Plan::Remote {
            url,
            headers,
            signed_in,
            ..
        }) => test_streamable(state, subject, &url, &headers, signed_in, &env, deadline).await,
    }
}

/// The server settled as a launch would give it, or why a launch would leave it out.
fn plan_of(
    state: &AppState,
    subject: &Subject,
    package: &ExtensionPackage,
    env: &HashMap<String, String>,
) -> Plan {
    match &subject.server {
        None => connector_plan(state, package, env),
        Some(server) => plugin_plan(state, package, server, env),
    }
}

fn connector_plan(
    state: &AppState,
    package: &ExtensionPackage,
    env: &HashMap<String, String>,
) -> Plan {
    let Some(server) = &package.connector else {
        return Plan::LeftOut(ConnectionLeftOut::NoServer);
    };
    let value = |field: ConnectorSecretField, name: &str, value: &ConnectorValue| match value {
        ConnectorValue::Plain { text } => Ok(text.clone()),
        ConnectorValue::Env { text } => crate::adapter::launch_servers::expand(text, env)
            .ok_or(ConnectionLeftOut::VariableNotSet),
        ConnectorValue::Secret { .. } => {
            secrets::resolve(&state.store, &state.secrets, &package.id, field, name)
                .map_err(|_| ConnectionLeftOut::SecretNotSet)
        }
    };
    let settle = |field: ConnectorSecretField, entries: &BTreeMap<String, ConnectorValue>| {
        entries
            .iter()
            .map(|(name, entry)| Ok((name.clone(), value(field, name, entry)?)))
            .collect::<Result<BTreeMap<String, String>, ConnectionLeftOut>>()
    };
    match server {
        ConnectorServer::Local {
            command,
            args,
            env: entries,
            cwd,
        } => match settle(ConnectorSecretField::Env, entries) {
            Ok(env) => Plan::Local {
                command: command.clone(),
                args: args.clone(),
                env,
                cwd: cwd.clone(),
            },
            Err(reason) => Plan::LeftOut(reason),
        },
        ConnectorServer::Remote {
            url,
            transport,
            headers,
            oauth,
        } => match settle(ConnectorSecretField::Headers, headers) {
            Ok(headers) => Plan::Remote {
                url: url.clone(),
                headers: headers.into_iter().collect(),
                sse: *transport == ConnectorTransport::Sse,
                signed_in: oauth.is_some(),
            },
            Err(reason) => Plan::LeftOut(reason),
        },
    }
}

fn plugin_plan(
    state: &AppState,
    package: &ExtensionPackage,
    server: &str,
    env: &HashMap<String, String>,
) -> Plan {
    let Some(definition) = package
        .plugin_servers
        .iter()
        .find(|entry| entry.name == server)
        .and_then(|entry| entry.definition.clone())
    else {
        return Plan::LeftOut(ConnectionLeftOut::DefinitionUnreadable);
    };
    let given = match state.store.plugin_server_given(&package.id, server) {
        Ok(given) => given.unwrap_or_default(),
        Err(err) => {
            tracing::warn!("a plugin server's given values could not be read: {err}");
            return Plan::LeftOut(ConnectionLeftOut::GivenUnreadable);
        }
    };
    let signed_in = given.oauth.is_some();
    let values = pure::Values {
        variables: given.variables,
        env: given.env,
        headers: given.headers,
    };
    let read = match pure::read_secrets(&state.store, &state.secrets, &package.id, server, &values)
    {
        Ok(read) => read,
        Err(_) => return Plan::LeftOut(ConnectionLeftOut::SecretNotSet),
    };
    match pure::settle(&definition, &values, &read, env) {
        Some(pure::Settled::Local { command, args, env }) => Plan::Local {
            command,
            args,
            env,
            cwd: None,
        },
        Some(pure::Settled::Remote { url, headers, sse }) => Plan::Remote {
            url,
            headers: headers.into_iter().collect(),
            sse,
            signed_in,
        },
        None => Plan::LeftOut(ConnectionLeftOut::VariableNotSet),
    }
}

fn initialize_request() -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": forward::PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": {"name": "octoboard", "version": env!("CARGO_PKG_VERSION")},
        },
    })
}

fn initialized_notification() -> Value {
    json!({"jsonrpc": "2.0", "method": "notifications/initialized"})
}

fn list_request(id: u64, cursor: Option<&str>) -> Value {
    let params = cursor
        .map(|cursor| json!({"cursor": cursor}))
        .unwrap_or(json!({}));
    json!({"jsonrpc": "2.0", "id": id, "method": "tools/list", "params": params})
}

/// What the response with `id` among `messages` says: its `result`, or the failure its `error`
/// makes.
fn result_of(messages: &[Value], id: u64) -> Result<Value, Fail> {
    let no_answer = || Fail::new(ConnectionResult::Failed, ConnectionFailure::NoAnswer);
    let Some(message) = messages
        .iter()
        .find(|message| message.get("id").and_then(Value::as_u64) == Some(id))
    else {
        return Err(no_answer());
    };
    if let Some(error) = message.get("error") {
        let fail = Fail::new(ConnectionResult::Failed, ConnectionFailure::ServerError);
        return Err(match error.get("message").and_then(Value::as_str) {
            Some(text) => fail.said(text),
            None => fail,
        });
    }
    message.get("result").cloned().ok_or_else(no_answer)
}

fn tool_count(result: &Value) -> Result<(usize, Option<String>), Fail> {
    let tools = result
        .get("tools")
        .and_then(Value::as_array)
        .ok_or_else(|| Fail::new(ConnectionResult::Failed, ConnectionFailure::ToolsNotAList))?;
    let next = result
        .get("nextCursor")
        .and_then(Value::as_str)
        .map(str::to_string);
    Ok((tools.len(), next))
}

/// A server over streamable HTTP: `initialize`, the `initialized` notification, `tools/list`, all
/// within `deadline`.
async fn test_streamable(
    state: &Arc<AppState>,
    subject: &Subject,
    url: &str,
    headers: &[(String, String)],
    signed_in: bool,
    env: &HashMap<String, String>,
    deadline: Instant,
) -> Outcome {
    let mut session = RemoteSession::default();
    let post = {
        let state = state.clone();
        let subject = subject.clone();
        let (url, headers, env) = (url.to_string(), headers.to_vec(), env.clone());
        move |body: Value, session: RemoteSession| {
            let (state, subject, url, headers, env) = (
                state.clone(),
                subject.clone(),
                url.clone(),
                headers.clone(),
                env.clone(),
            );
            async move {
                let timeout = remaining(deadline)?;
                let initializing = body["method"] == "initialize";
                let body = body.to_string().into_bytes();
                let mut session = session;
                if signed_in {
                    let messages = call_signed_in(&state, &subject, body, &mut session, timeout)
                        .await
                        .map_err(Fail::of_call)?;
                    return Ok((messages, session));
                }
                tokio::task::spawn_blocking(move || {
                    let answer = forward::send(
                        &env,
                        &Outgoing {
                            url: &url,
                            access_token: "",
                            headers: &headers,
                            session_id: session.session_id.as_deref(),
                            protocol_version: session.protocol_version.as_deref(),
                            body: &body,
                            timeout,
                        },
                    )
                    .map_err(Fail::of_send)?;
                    match answer {
                        Answer::Messages {
                            messages,
                            session_id,
                        } => {
                            for message in &messages {
                                if let Some(version) = message
                                    .pointer("/result/protocolVersion")
                                    .and_then(Value::as_str)
                                {
                                    session.protocol_version = Some(version.to_string());
                                }
                            }
                            if session_id.is_some() {
                                session.session_id = session_id;
                            }
                            Ok((messages, session))
                        }
                        Answer::Unauthorized(challenge) => {
                            let mut fail = Fail::refused(401);
                            if initializing {
                                fail.challenge = challenge;
                            }
                            Err(fail)
                        }
                        Answer::SessionGone => Err(Fail::new(
                            ConnectionResult::Failed,
                            ConnectionFailure::SessionEnded,
                        )),
                        Answer::Refused { status, .. } => Err(Fail::refused(status)),
                    }
                })
                .await
                .map_err(Fail::internal)?
            }
        }
    };
    let (messages, next) = post(initialize_request(), session.clone()).await?;
    session = next;
    result_of(&messages, 1)?;
    let (_, next) = post(initialized_notification(), session.clone()).await?;
    session = next;
    let mut count = 0;
    let mut cursor: Option<String> = None;
    for page in 0..MAX_PAGES {
        let id = 2 + page as u64;
        let (messages, next) = post(list_request(id, cursor.as_deref()), session.clone()).await?;
        session = next;
        let (found, more) = tool_count(&result_of(&messages, id)?)?;
        count += found;
        match more {
            Some(more) => cursor = Some(more),
            None => break,
        }
    }
    Ok(Some(count as u32))
}

/// A server over the older SSE transport: opening its stream and hearing its `endpoint` event is
/// as far as a test goes (the tool list comes over a second connection of that transport), within
/// `deadline`.
fn test_sse(
    url: &str,
    headers: &[(String, String)],
    env: &HashMap<String, String>,
    deadline: Instant,
) -> Outcome {
    let mut sent: Vec<(&str, &str)> = headers
        .iter()
        .filter(|(name, _)| !name.eq_ignore_ascii_case("accept"))
        .map(|(name, value)| (name.as_str(), value.as_str()))
        .collect();
    sent.push(("Accept", "text/event-stream"));
    let request = crate::http_client::Request {
        method: "GET",
        timeout: remaining(deadline)?,
        https_only: false,
        headers: &sent,
        body: &[],
    };
    let proxy = crate::env_shell::proxy_for_url(env, url)
        .map_err(|detail| Fail::of_send(SendFailure::NotSent(detail)))?;
    crate::http_client::exchange_typed(url, proxy, &request, 64 * 1024, |head, body| {
        if head.status >= 400 {
            return Err(Fail::refused(head.status));
        }
        for line in BufReader::new(body).lines() {
            let Ok(line) = line else { break };
            if line.trim_start().starts_with("event: endpoint")
                || line.trim_start().starts_with("event:endpoint")
            {
                return Ok(None);
            }
        }
        Err(Fail::new(
            ConnectionResult::Failed,
            ConnectionFailure::NoSseEndpoint,
        ))
    })
    .map_err(Fail::of_exchange)
}

/// A local server: started with the settled command, arguments and environment in a process group
/// of its own, asked `initialize` then `tools/list` over its standard input and output, and ended,
/// within `deadline`.
fn test_local(
    command: &str,
    args: &[String],
    server_env: &BTreeMap<String, String>,
    cwd: Option<String>,
    env: &HashMap<String, String>,
    deadline: Instant,
) -> Outcome {
    let program = crate::env_shell::resolve_program(command, env)
        .map_err(|_| Fail::new(ConnectionResult::Failed, ConnectionFailure::CommandNotFound))?;
    let mut process = std::process::Command::new(program);
    process.args(args).env_clear().envs(env).envs(server_env);
    let dir = cwd
        .map(std::path::PathBuf::from)
        .filter(|dir| dir.is_dir())
        .unwrap_or_else(std::env::temp_dir);
    process.current_dir(dir);
    let steps = [
        vec![initialize_request().to_string()],
        vec![
            initialized_notification().to_string(),
            list_request(2, None).to_string(),
        ],
    ];
    let bounds = Bounds {
        timeout: remaining(deadline)?,
        stdout_limit: STDOUT_LIMIT,
        stderr_limit: 4096,
        reach: Reach::Group,
        term_grace: Duration::from_secs(1),
    };
    let mut initialized: Option<Result<Value, Fail>> = None;
    let mut trace = ExchangeTrace::default();
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let reply = run_conversation_traced(
        &mut process,
        Conversation {
            framing: Framing::Lines,
            steps: &steps,
        },
        &bounds,
        &cancel,
        Duration::ZERO,
        &mut trace,
        |line| {
            let Ok(message) = serde_json::from_str::<Value>(line) else {
                return Heard::Nothing;
            };
            match message.get("id").and_then(Value::as_u64) {
                Some(1) => {
                    let answered = result_of(std::slice::from_ref(&message), 1);
                    let failed = answered.is_err();
                    initialized = Some(answered);
                    // A server that refused `initialize` is not asked more: stop with its answer.
                    if failed {
                        Heard::Reply
                    } else {
                        Heard::Next
                    }
                }
                Some(2) => Heard::Reply,
                _ => Heard::Nothing,
            }
        },
    );
    match reply {
        Ok(line) => {
            if let Some(Err(fail)) = initialized {
                return Err(fail);
            }
            let message: Value = serde_json::from_str(&line).map_err(|_| {
                Fail::new(ConnectionResult::Failed, ConnectionFailure::AnswerNotJson)
            })?;
            let (count, _) = tool_count(&result_of(&[message], 2)?)?;
            Ok(Some(count as u32))
        }
        Err(ExchangeFailure::TimedOut(_)) => Err(Fail::new(
            ConnectionResult::Failed,
            ConnectionFailure::TimedOut,
        )),
        Err(ExchangeFailure::ClosedWithoutReply { status, .. }) => {
            let mut fail = Fail::new(ConnectionResult::Failed, ConnectionFailure::ProcessExited);
            fail.exit_code = status.and_then(|status| status.code());
            Err(fail)
        }
        Err(ExchangeFailure::StdoutExceeded(_)) => Err(Fail::new(
            ConnectionResult::Failed,
            ConnectionFailure::OutputTooLarge,
        )),
        // The test's cancel flag is never set, so this cannot happen; read as no answer.
        Err(ExchangeFailure::Cancelled) => Err(Fail::new(
            ConnectionResult::Failed,
            ConnectionFailure::NoAnswer,
        )),
        Err(ExchangeFailure::Failed(err)) => Err(Fail::new(
            ConnectionResult::Failed,
            ConnectionFailure::StartFailed,
        )
        .said(err.root_cause().to_string())),
    }
}

#[cfg(test)]
mod tests;
