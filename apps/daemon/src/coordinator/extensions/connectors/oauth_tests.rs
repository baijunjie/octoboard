//! A connector that signs in with OAuth, end to end against a local stand-in for its server
//! (`crate::extensions::oauth::test_server`): signed in through the browser flow, a session's
//! requests forwarded with the token, the token refreshed, an expired sign-in and a sign-out
//! answering the session's requests with the text saying to sign in again, and the sign-in
//! cancelled.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{json, Value};

use super::sign_in::{keep_grant, read_grant};
use super::*;
use crate::coordinator::handle;
use crate::extensions::oauth::test_server::{self, StandIn};
use crate::protocol::{
    ConnectorSignInOutcome, ConnectorSignInState, ConnectorTransport, RequestBody,
};
use crate::test_support::{app_state, code_of};

fn oauth_server(url: &str, oauth: ConnectorOAuthInput) -> ConnectorServerInput {
    ConnectorServerInput::Remote {
        url: url.to_string(),
        transport: ConnectorTransport::StreamableHttp,
        headers: BTreeMap::from([(
            "X-Team".to_string(),
            ConnectorValueInput::Plain {
                text: "blue".to_string(),
            },
        )]),
        oauth: Some(oauth),
    }
}

async fn create(state: &Arc<AppState>, server: ConnectorServerInput) -> ExtensionPackage {
    match handle(
        state,
        Some("r".to_string()),
        RequestBody::CreateConnector {
            name: "remote".to_string(),
            description: None,
            server,
        },
    )
    .await
    .unwrap()
    {
        Some(Event::ConnectorCreated { extension, .. }) => extension,
        other => panic!("answered with connector_created, not {other:?}"),
    }
}

fn package(state: &AppState, id: &str) -> ExtensionPackage {
    state.store.require_extension(id).unwrap()
}

fn sign_in_state(state: &AppState, id: &str) -> ConnectorSignInState {
    package(state, id)
        .connector_sign_in
        .expect("an OAuth connector reports its sign-in")
        .state
}

/// What the agent of the launch of `token` is answered for `message` to the connector `id`.
async fn forwarded(state: &Arc<AppState>, token: &str, id: &str, message: Value) -> Vec<Value> {
    let answer = crate::coordinator::extensions::forward_to_connector(
        state.clone(),
        token.to_string(),
        id.to_string(),
        message.to_string().into_bytes(),
    )
    .await;
    answer["messages"].as_array().cloned().unwrap_or_default()
}

/// The token of a launch of `session` given the connectors `given`.
fn launched(state: &AppState, session: &str, given: impl IntoIterator<Item = String>) -> String {
    let token = state.issue_mcp_token(session);
    state.connector_auth.grant(&token, given, |token| {
        state.session_for_mcp_token(token).is_some()
    });
    token
}

fn error_text(messages: &[Value]) -> String {
    messages[0]["error"]["message"]
        .as_str()
        .unwrap_or_else(|| panic!("an error answer, not {messages:?}"))
        .to_string()
}

/// A GET as a browser makes it, without following a redirect: the answer's status, `Location`
/// and body.
async fn browse(url: String) -> (u16, Option<String>, String) {
    tokio::task::spawn_blocking(move || {
        crate::http_client::exchange(
            &url,
            None,
            &crate::http_client::Request {
                method: "GET",
                timeout: crate::test_support::PATIENCE,
                https_only: false,
                headers: &[],
                body: &[],
            },
            1024 * 1024,
            |head, body| {
                let mut text = String::new();
                body.read_to_string(&mut text)
                    .map_err(|err| err.to_string())?;
                Ok((
                    head.status,
                    head.header("location").map(str::to_string),
                    text,
                ))
            },
        )
        .unwrap()
    })
    .await
    .unwrap()
}

/// Signs the connector `id` in as the user would: the request, then the browser at the sign-in
/// page, sent back to the daemon's loopback address. Answers the sign-in page's address and what
/// the browser was shown at the end.
async fn sign_in(state: &Arc<AppState>, id: &str) -> (String, String) {
    let (_, authorization_url) = start_sign_in(state, id).await;
    let shown = come_back_with(authorization_url.clone(), "code=the-code").await;
    (authorization_url, shown)
}

/// Makes the kept grant of the connector `id` read as run out, so the next request refreshes it.
fn run_out(state: &AppState, id: &str) {
    let (reference, _) = state.store.connector_sign_in(id).unwrap().unwrap();
    let mut grant = read_grant(state, &reference).unwrap();
    grant.expires_at = Some(0);
    keep_grant(state, "remote", &reference, &grant).unwrap();
}

fn initialize() -> Value {
    json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "agent", "version": "1"}}})
}

fn list_tools(id: i64) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "method": "tools/list"})
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_connector_is_signed_in_forwarded_to_refreshed_expired_and_signed_out() {
    let stand_in: StandIn = test_server::serve().await;
    let (state, _dir) = app_state("connector-oauth");
    let mut events = state.subscribe();
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    assert_eq!(
        created
            .connector_sign_in
            .as_ref()
            .map(|sign_in| sign_in.state),
        Some(ConnectorSignInState::SignedOut)
    );
    let token = launched(&state, "s1", [created.id.clone()]);

    // Not signed in: the session's request fails, saying to sign in, and reaches no server.
    let refused = forwarded(&state, &token, &created.id, initialize()).await;
    let text = error_text(&refused);
    assert!(
        text.contains("not signed in") && text.contains("sign in again"),
        "{text}"
    );
    assert!(stand_in.seen.lock().unwrap().mcp_authorizations.is_empty());
    // A notification is answered with nothing.
    let quiet = forwarded(
        &state,
        &token,
        &created.id,
        json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
    )
    .await;
    assert!(quiet.is_empty());

    // Signed in: discovery through the server's 401, a registered client, PKCE and the resource.
    let (authorization_url, shown) = sign_in(&state, &created.id).await;
    assert!(shown.contains("signed in to remote"), "{shown}");
    {
        let seen = stand_in.seen.lock().unwrap();
        assert_eq!(seen.authorization["client_id"], "registered-client");
        assert_eq!(seen.authorization["code_challenge_method"], "S256");
        assert_eq!(seen.authorization["resource"], stand_in.mcp_url());
        assert_eq!(seen.authorization["scope"], "read", "the 401's scope wins");
        assert_eq!(seen.token_requests[0]["grant_type"], "authorization_code");
    }
    assert!(authorization_url.starts_with(&format!("{}/authorize?", stand_in.base)));
    assert_eq!(
        sign_in_state(&state, &created.id),
        ConnectorSignInState::SignedIn
    );
    let mut ended = None;
    let mut last_listing = None;
    while let Ok(event) = events.try_recv() {
        match event {
            Event::ConnectorSignInEnded { outcome, .. } => ended = Some(outcome),
            Event::ExtensionList { extensions, .. } => {
                last_listing = extensions
                    .into_iter()
                    .find_map(|package| package.connector_sign_in)
                    .map(|sign_in| sign_in.waiting_run);
            }
            _ => {}
        }
    }
    assert_eq!(ended, Some(ConnectorSignInOutcome::Succeeded));
    // Every listing announced once the sign-in was recorded says nothing waits any more.
    assert_eq!(last_listing, Some(None));
    // The tokens are in the credential store, never in the database.
    let (reference, _) = state.store.connector_sign_in(&created.id).unwrap().unwrap();
    let kept = state.secrets.memory().items()[&reference].clone();
    assert!(
        kept.contains("access-1") && kept.contains("the-refresh"),
        "{kept}"
    );

    // Forwarded with the token, the server's session kept, its stream of events read.
    let answered = forwarded(&state, &token, &created.id, initialize()).await;
    assert_eq!(answered[0]["result"]["serverInfo"]["name"], "stand-in");
    let listed = forwarded(&state, &token, &created.id, list_tools(2)).await;
    assert_eq!(listed.len(), 2, "{listed:?}");
    assert_eq!(listed[1]["result"]["tools"][0]["name"], "echo");
    {
        let seen = stand_in.seen.lock().unwrap();
        let last = seen.mcp_authorizations.len() - 1;
        assert_eq!(seen.mcp_authorizations[last], "Bearer access-1");
        assert_eq!(seen.mcp_sessions[last], "remote-session");
    }

    // A token that runs out is refreshed before the request, and the new one kept.
    run_out(&state, &created.id);
    let listed = forwarded(&state, &token, &created.id, list_tools(3)).await;
    assert_eq!(listed.last().unwrap()["id"], 3);
    {
        let seen = stand_in.seen.lock().unwrap();
        assert_eq!(seen.mcp_authorizations.last().unwrap(), "Bearer access-2");
        assert_eq!(
            seen.token_requests.last().unwrap()["grant_type"],
            "refresh_token"
        );
        assert_eq!(
            seen.token_requests.last().unwrap()["resource"],
            stand_in.mcp_url()
        );
    }
    // The refreshed grant is kept under a reference of its own, and the old item is gone.
    let (refreshed, _) = state.store.connector_sign_in(&created.id).unwrap().unwrap();
    assert_ne!(refreshed, reference);
    assert!(state.secrets.memory().items()[&refreshed].contains("access-2"));
    assert!(!state.secrets.memory().items().contains_key(&reference));

    // A token the server stops taking is refreshed once and the request sent again.
    stand_in.seen.lock().unwrap().valid_token = Some("access-elsewhere".to_string());
    stand_in.seen.lock().unwrap().refuse_refresh = false;
    let listed = forwarded(&state, &token, &created.id, list_tools(4)).await;
    assert_eq!(listed.last().unwrap()["id"], 4, "{listed:?}");
    assert_eq!(
        stand_in
            .seen
            .lock()
            .unwrap()
            .mcp_authorizations
            .last()
            .unwrap(),
        "Bearer access-3"
    );

    // A refresh the server refuses expires the sign-in: shown so, and the request says to sign in
    // again, as every later one does without asking the server.
    stand_in.seen.lock().unwrap().refuse_refresh = true;
    run_out(&state, &created.id);
    let refused = forwarded(&state, &token, &created.id, list_tools(5)).await;
    let text = error_text(&refused);
    assert!(
        text.contains("has expired") && text.contains("sign in again"),
        "{text}"
    );
    let expired = package(&state, &created.id).connector_sign_in.unwrap();
    assert_eq!(expired.state, ConnectorSignInState::Expired);
    assert!(expired.error.unwrap().contains("invalid_grant"));
    let asked = stand_in.seen.lock().unwrap().mcp_authorizations.len();
    let text = error_text(&forwarded(&state, &token, &created.id, list_tools(6)).await);
    assert!(text.contains("has expired"), "{text}");
    assert_eq!(
        stand_in.seen.lock().unwrap().mcp_authorizations.len(),
        asked
    );

    // Signed in again, then out: the tokens leave the credential store and requests say to sign in.
    stand_in.seen.lock().unwrap().refuse_refresh = false;
    sign_in(&state, &created.id).await;
    assert_eq!(
        sign_in_state(&state, &created.id),
        ConnectorSignInState::SignedIn
    );
    let (again, _) = state.store.connector_sign_in(&created.id).unwrap().unwrap();
    assert!(
        !state.secrets.memory().items().contains_key(&reference),
        "the earlier grant is gone"
    );
    handle(
        &state,
        None,
        RequestBody::SignOutConnector {
            extension: created.id.clone(),
        },
    )
    .await
    .unwrap();
    assert_eq!(
        sign_in_state(&state, &created.id),
        ConnectorSignInState::SignedOut
    );
    assert!(!state.secrets.memory().items().contains_key(&again));
    let text = error_text(&forwarded(&state, &token, &created.id, list_tools(7)).await);
    assert!(text.contains("not signed in"), "{text}");

    // A launch whose token is gone is told its connection no longer holds.
    let text = error_text(&forwarded(&state, "not-a-token", &created.id, list_tools(8)).await);
    assert!(text.contains("no longer valid"), "{text}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_waiting_sign_in_is_served_as_waiting_and_a_replaced_one_ends_as_cancelled() {
    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-oauth-waiting");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    let waiting = |state: &Arc<AppState>| match crate::coordinator::extensions::list(state, None) {
        Ok(Some(Event::ExtensionList { extensions, .. })) => extensions
            .into_iter()
            .find(|package| package.id == created.id)
            .and_then(|package| package.connector_sign_in)
            .map(|sign_in| sign_in.waiting_run),
        other => panic!("answered with extension_list, not {other:?}"),
    };
    assert_eq!(waiting(&state), Some(None));

    let mut events = state.subscribe();
    let start = |state: Arc<AppState>, id: String| async move {
        match handle(&state, None, RequestBody::SignInConnector { extension: id })
            .await
            .unwrap()
        {
            Some(Event::ConnectorSignInStarted { run, .. }) => run,
            other => panic!("answered with connector_sign_in_started, not {other:?}"),
        }
    };
    let first = start(state.clone(), created.id.clone()).await;
    assert_eq!(waiting(&state), Some(Some(first)));
    // The listing announced as the sign-in began says it waits.
    let mut announced = None;
    while let Ok(event) = events.try_recv() {
        if let Event::ExtensionList { extensions, .. } = event {
            announced = extensions
                .into_iter()
                .find_map(|package| package.connector_sign_in)
                .map(|sign_in| sign_in.waiting_run);
        }
    }
    assert_eq!(announced, Some(Some(first)));

    // A second sign-in replaces the first, which is told as cancelled, by its own run.
    let second = start(state.clone(), created.id.clone()).await;
    assert_ne!(first, second);
    let mut ended = Vec::new();
    while let Ok(event) = events.try_recv() {
        if let Event::ConnectorSignInEnded { run, outcome, .. } = event {
            ended.push((run, outcome));
        }
    }
    assert_eq!(ended, [(first, ConnectorSignInOutcome::Cancelled)]);
    assert_eq!(waiting(&state), Some(Some(second)));

    handle(
        &state,
        None,
        RequestBody::CancelConnectorSignIn {
            extension: created.id.clone(),
        },
    )
    .await
    .unwrap();
    assert_eq!(waiting(&state), Some(None));
    // The cancel announced the library with nothing waiting, then ended the run it names.
    let mut last_listing = None;
    let mut ended = Vec::new();
    while let Ok(event) = events.try_recv() {
        match event {
            Event::ExtensionList { extensions, .. } => {
                last_listing = extensions
                    .into_iter()
                    .find_map(|package| package.connector_sign_in)
                    .map(|sign_in| sign_in.waiting_run);
            }
            Event::ConnectorSignInEnded { run, outcome, .. } => ended.push((run, outcome)),
            _ => {}
        }
    }
    assert_eq!(last_listing, Some(None));
    assert_eq!(ended, [(second, ConnectorSignInOutcome::Cancelled)]);
}

/// What a client heard of a sign-in, in the order the daemon sent it.
#[derive(Debug, PartialEq)]
pub(super) enum Heard {
    /// The library, with the run its connector's listing says waits.
    Listing(Option<Option<u64>>),
    Ended(u64, ConnectorSignInOutcome, Option<String>),
}

impl Heard {
    /// What `event` tells of a sign-in, if it does: the library's listing, or an end.
    pub(super) fn of(event: &Event) -> Option<Heard> {
        match event {
            Event::ExtensionList { extensions, .. } => Some(Heard::Listing(
                extensions
                    .iter()
                    .find_map(|package| package.connector_sign_in.as_ref())
                    .map(|sign_in| sign_in.waiting_run),
            )),
            Event::ConnectorSignInEnded {
                run,
                outcome,
                error,
                ..
            } => Some(Heard::Ended(*run, *outcome, error.clone())),
            _ => None,
        }
    }
}

/// What `events` holds of a sign-in, in the order it was sent.
pub(super) fn heard(events: &mut tokio::sync::broadcast::Receiver<Event>) -> Vec<Heard> {
    let mut heard = Vec::new();
    while let Ok(event) = events.try_recv() {
        heard.extend(Heard::of(&event));
    }
    heard
}

/// Starts a sign-in to the connector `id`: its run and the address of its sign-in page.
async fn start_sign_in(state: &Arc<AppState>, id: &str) -> (u64, String) {
    match handle(
        state,
        None,
        RequestBody::SignInConnector {
            extension: id.to_string(),
        },
    )
    .await
    .unwrap()
    {
        Some(Event::ConnectorSignInStarted {
            run,
            authorization_url,
            ..
        }) => (run, authorization_url),
        other => panic!("answered with connector_sign_in_started, not {other:?}"),
    }
}

/// The browser at the sign-in page `authorization_url`, sent back to the daemon with `answer`
/// in the place of the code it was given: what the browser is shown at the end.
async fn come_back_with(authorization_url: String, answer: &str) -> String {
    let (status, location, _) = browse(authorization_url).await;
    assert_eq!(status, 302);
    let location = location
        .expect("sent back")
        .replace("code=the-code", answer);
    let (status, _, shown) = browse(location).await;
    assert_eq!(status, 200);
    shown
}

#[tokio::test]
async fn a_sign_in_the_browser_never_comes_back_to_ends_as_timed_out() {
    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-oauth-timeout");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    let mut events = state.subscribe();
    let (run, _) = start_sign_in(&state, &created.id).await;
    assert_eq!(state.connector_auth.waiting_run(&created.id), Some(run));
    heard(&mut events);

    crate::test_support::runtime_advanced(super::sign_in::SIGN_IN_WAIT).await;

    // Waited for the end itself: the announcement of the library runs off the async threads.
    let mut told = Vec::new();
    tokio::time::timeout(crate::test_support::PATIENCE, async {
        loop {
            let event = events.recv().await.unwrap();
            let ended = matches!(event, Event::ConnectorSignInEnded { .. });
            told.push(event);
            if ended {
                break;
            }
        }
    })
    .await
    .expect("the sign-in ended");
    // The library, no longer saying the sign-in waits, was announced before the end that names it.
    let Some(Event::ConnectorSignInEnded {
        run: ended_run,
        outcome,
        error,
        ..
    }) = told.pop()
    else {
        unreachable!("the wait stopped at the end");
    };
    assert_eq!(
        (ended_run, outcome, error),
        (run, ConnectorSignInOutcome::TimedOut, None)
    );
    let listings: Vec<_> = told
        .iter()
        .filter_map(|event| match Heard::of(event) {
            Some(Heard::Listing(waiting)) => Some(waiting),
            _ => None,
        })
        .collect();
    assert_eq!(listings.last(), Some(&Some(None)), "{listings:?}");
    assert_eq!(state.connector_auth.waiting_run(&created.id), None);
    assert_eq!(
        sign_in_state(&state, &created.id),
        ConnectorSignInState::SignedOut
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sign_in_the_server_refuses_ends_as_failed_after_the_library_is_announced() {
    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-oauth-refused");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    let mut events = state.subscribe();
    let (run, authorization_url) = start_sign_in(&state, &created.id).await;
    heard(&mut events);

    let shown = come_back_with(
        authorization_url,
        "error=access_denied&error_description=not%20today",
    )
    .await;
    assert!(shown.contains("access_denied: not today"), "{shown}");

    // The listing no longer says the sign-in waits, and comes before the end that names it.
    assert_eq!(
        heard(&mut events),
        [
            Heard::Listing(Some(None)),
            Heard::Ended(
                run,
                ConnectorSignInOutcome::Failed,
                Some("access_denied: not today".to_string())
            ),
        ]
    );
    assert_eq!(
        sign_in_state(&state, &created.id),
        ConnectorSignInState::SignedOut
    );
}

/// A connector gone from the store without the waiting sign-in being cancelled (as a delete does)
/// is one `finish` ends the wait of but cannot record the sign-in for: the browser's answer then
/// announces the library itself, since `finish` announces only a sign-in it recorded.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sign_in_that_cannot_be_recorded_ends_as_failed_after_the_library_is_announced() {
    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-oauth-unrecorded");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    let mut events = state.subscribe();
    let (run, authorization_url) = start_sign_in(&state, &created.id).await;
    heard(&mut events);
    assert!(state.store.delete_extension(&created.id).unwrap());

    let shown = come_back_with(authorization_url, "code=the-code").await;
    assert!(shown.contains("could not sign in"), "{shown}");

    let heard = heard(&mut events);
    let listing = heard
        .iter()
        .position(|heard| matches!(heard, Heard::Listing(_)))
        .unwrap_or_else(|| panic!("the library was announced: {heard:?}"));
    let ended = heard
        .iter()
        .position(|heard| matches!(heard, Heard::Ended(..)))
        .unwrap_or_else(|| panic!("the sign-in ended: {heard:?}"));
    assert!(listing < ended, "{heard:?}");
    assert!(
        matches!(&heard[ended], Heard::Ended(ended_run, ConnectorSignInOutcome::Failed, Some(_)) if *ended_run == run),
        "{heard:?}"
    );
    assert_eq!(state.connector_auth.waiting_run(&created.id), None);
    // The tokens that were exchanged are not left in the credential store.
    assert!(state.secrets.memory().items().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sign_in_is_cancelled_and_a_connector_without_oauth_or_registration_is_refused() {
    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-oauth-cancel");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    let mut events = state.subscribe();
    handle(
        &state,
        None,
        RequestBody::SignInConnector {
            extension: created.id.clone(),
        },
    )
    .await
    .unwrap();
    handle(
        &state,
        None,
        RequestBody::CancelConnectorSignIn {
            extension: created.id.clone(),
        },
    )
    .await
    .unwrap();
    let mut ended = None;
    while let Ok(event) = events.try_recv() {
        if let Event::ConnectorSignInEnded { outcome, .. } = event {
            ended = Some(outcome);
        }
    }
    assert_eq!(ended, Some(ConnectorSignInOutcome::Cancelled));
    let refused = handle(
        &state,
        None,
        RequestBody::CancelConnectorSignIn {
            extension: created.id.clone(),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::CONNECTOR_SIGN_IN_NOT_RUNNING);

    // A server with no registration and a connector with no client id cannot begin.
    stand_in.seen.lock().unwrap().no_registration = true;
    let refused = handle(
        &state,
        None,
        RequestBody::SignInConnector {
            extension: created.id.clone(),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::CONNECTOR_SIGN_IN_FAILED);
    // With the operator's client id and secret, the sign-in signs in as that client, its secret
    // kept in the credential store.
    handle(
        &state,
        None,
        RequestBody::UpdateConnector {
            extension: created.id.clone(),
            name: None,
            description: None,
            server: Some(oauth_server(
                &stand_in.mcp_url(),
                ConnectorOAuthInput {
                    client_id: Some(" issued-client ".to_string()),
                    client_secret: Some(ConnectorValueInput::Secret {
                        value: Some("issued-secret".to_string()),
                        set: false,
                    }),
                },
            )),
            base_revision: None,
        },
    )
    .await
    .unwrap();
    let Some(ConnectorServer::Remote {
        oauth: Some(oauth), ..
    }) = package(&state, &created.id).connector
    else {
        panic!("the OAuth settings are kept");
    };
    assert_eq!(oauth.client_id.as_deref(), Some("issued-client"));
    assert_eq!(
        oauth.client_secret,
        Some(ConnectorValue::Secret { set: true })
    );
    assert!(state
        .secrets
        .memory()
        .items()
        .values()
        .any(|value| value == "issued-secret"));
    match handle(
        &state,
        None,
        RequestBody::SignInConnector {
            extension: created.id.clone(),
        },
    )
    .await
    .unwrap()
    {
        Some(Event::ConnectorSignInStarted {
            authorization_url, ..
        }) => assert!(
            authorization_url.contains("client_id=issued-client"),
            "{authorization_url}"
        ),
        other => panic!("answered with connector_sign_in_started, not {other:?}"),
    }

    // A connector that does not sign in with OAuth is refused.
    let plain = handle(
        &state,
        Some("r".to_string()),
        RequestBody::CreateConnector {
            name: "plain".to_string(),
            description: None,
            server: ConnectorServerInput::Remote {
                url: stand_in.mcp_url(),
                transport: ConnectorTransport::StreamableHttp,
                headers: BTreeMap::new(),
                oauth: None,
            },
        },
    )
    .await
    .unwrap();
    let Some(Event::ConnectorCreated {
        extension: plain, ..
    }) = plain
    else {
        panic!("created");
    };
    assert_eq!(plain.connector_sign_in, None);
    let refused = handle(
        &state,
        None,
        RequestBody::SignOutConnector {
            extension: plain.id.clone(),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::CONNECTOR_INVALID);
}

#[tokio::test]
async fn oauth_is_refused_over_sse_in_the_clear_and_with_a_secret_of_another_kind() {
    let (state, _dir) = app_state("connector-oauth-rules");
    let attempt = |url: &str, transport, oauth: ConnectorOAuthInput| ConnectorServerInput::Remote {
        url: url.to_string(),
        transport,
        headers: BTreeMap::new(),
        oauth: Some(oauth),
    };
    let refusals = [
        attempt(
            "https://a.example/mcp",
            ConnectorTransport::Sse,
            ConnectorOAuthInput::default(),
        ),
        attempt(
            "http://a.example/mcp",
            ConnectorTransport::StreamableHttp,
            ConnectorOAuthInput::default(),
        ),
        attempt(
            "https://a.example/mcp",
            ConnectorTransport::StreamableHttp,
            ConnectorOAuthInput {
                client_id: Some("c".to_string()),
                client_secret: Some(ConnectorValueInput::Plain {
                    text: "s".to_string(),
                }),
            },
        ),
        attempt(
            "https://a.example/mcp",
            ConnectorTransport::StreamableHttp,
            ConnectorOAuthInput {
                client_id: None,
                client_secret: Some(ConnectorValueInput::Secret {
                    value: Some("s".to_string()),
                    set: false,
                }),
            },
        ),
    ];
    for server in refusals {
        let refused = handle(
            &state,
            None,
            RequestBody::CreateConnector {
                name: "x".to_string(),
                description: None,
                server,
            },
        )
        .await
        .unwrap_err();
        assert_eq!(code_of(&refused), error_code::CONNECTOR_INVALID);
    }
    // At a loopback address, `http` is taken.
    let created = handle(
        &state,
        None,
        RequestBody::CreateConnector {
            name: "local".to_string(),
            description: None,
            server: attempt(
                "http://127.0.0.1:9/mcp",
                ConnectorTransport::StreamableHttp,
                ConnectorOAuthInput::default(),
            ),
        },
    )
    .await;
    assert!(created.is_ok(), "{created:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_rename_keeps_the_sign_in_and_a_url_change_or_deletion_drops_it() {
    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-oauth-change");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    sign_in(&state, &created.id).await;
    let (reference, _) = state.store.connector_sign_in(&created.id).unwrap().unwrap();
    // A rename keeps it, and a running session's bridge, which reaches the connector by its id,
    // still forwards to it.
    let token = launched(&state, "s1", [created.id.clone()]);
    handle(
        &state,
        None,
        RequestBody::UpdateConnector {
            extension: created.id.clone(),
            name: Some("renamed".to_string()),
            description: None,
            server: None,
            base_revision: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        sign_in_state(&state, &created.id),
        ConnectorSignInState::SignedIn
    );
    let answered = forwarded(&state, &token, &created.id, initialize()).await;
    assert!(
        answered[0].get("result").is_some(),
        "a renamed connector is still reached: {answered:?}"
    );
    // Another URL drops it.
    handle(
        &state,
        None,
        RequestBody::UpdateConnector {
            extension: created.id.clone(),
            name: None,
            description: None,
            server: Some(oauth_server(
                &format!("{}/other", stand_in.base),
                ConnectorOAuthInput::default(),
            )),
            base_revision: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        sign_in_state(&state, &created.id),
        ConnectorSignInState::SignedOut
    );
    assert!(!state.secrets.memory().items().contains_key(&reference));

    // A deletion takes the sign-in's tokens out of the credential store.
    let other = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    sign_in(&state, &other.id).await;
    let (reference, _) = state.store.connector_sign_in(&other.id).unwrap().unwrap();
    handle(
        &state,
        None,
        RequestBody::DeleteExtension {
            extension: other.id.clone(),
        },
    )
    .await
    .unwrap();
    assert!(!state.secrets.memory().items().contains_key(&reference));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_launch_forwards_only_to_the_connectors_it_was_given() {
    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-oauth-granted");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    sign_in(&state, &created.id).await;

    let asked = stand_in.seen.lock().unwrap().mcp_authorizations.len();
    let ungranted = launched(&state, "s1", []);
    let refused = forwarded(&state, &ungranted, &created.id, initialize()).await;
    assert!(
        error_text(&refused).contains("no such connector"),
        "{refused:?}"
    );
    assert_eq!(
        stand_in.seen.lock().unwrap().mcp_authorizations.len(),
        asked
    );

    let granted = launched(&state, "s2", [created.id.clone()]);
    let answered = forwarded(&state, &granted, &created.id, initialize()).await;
    assert!(answered[0].get("result").is_some(), "{answered:?}");
    // Turning the connector off does not cut a launch that was given it.
    state
        .store
        .set_extension_enabled(&created.id, false)
        .unwrap();
    let answered = forwarded(&state, &granted, &created.id, list_tools(2)).await;
    assert!(
        answered.last().unwrap().get("result").is_some(),
        "{answered:?}"
    );
}
