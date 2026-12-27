//! A connector that signs in with OAuth, end to end against a local stand-in for its server
//! (`crate::extensions::oauth::test_server`): signed in through the browser flow, a session's
//! requests forwarded with the token, the token refreshed, an expired sign-in and a sign-out
//! answering the session's requests with the text saying to sign in again, and the sign-in
//! cancelled.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use serde_json::{json, Value};

use super::sign_in::{keep_grant, read_grant};
use super::*;
use crate::coordinator::handle;
use crate::extensions::oauth::test_server::{self, StandIn};
use crate::protocol::{
    AddressChangedThrough, ConnectorSignInOutcome, ConnectorSignInState, ConnectorTransport,
    RequestBody, SignInExpiry,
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
            detect_oauth: false,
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
        None,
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
async fn an_admitted_connection_test_keeps_the_token_rotated_during_revocation() {
    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-paired-refresh");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    sign_in(&state, &created.id).await;
    run_out(&state, &created.id);
    let grant = octoboard_direct::CancellationToken::new();
    let paired = state.for_grant(grant.clone());
    stand_in.seen.lock().unwrap().revoke_on_refresh = Some(grant.clone());
    crate::coordinator::extensions::connection_test::test(&paired, &created.id, None)
        .await
        .unwrap();
    assert!(grant.is_cancelled());
    let (reference, _) = state.store.connector_sign_in(&created.id).unwrap().unwrap();
    assert!(state.secrets.memory().items()[&reference].contains("access-2"));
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
    assert!(
        shown.contains("glyph success") && shown.contains(">remote<"),
        "{shown}"
    );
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
            server: None,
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
        match handle(
            &state,
            None,
            RequestBody::SignInConnector {
                extension: id,
                server: None,
                confirm_browser_open: None,
            },
        )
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
            server: None,
            run: None,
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
    start_sign_in_with_browser_confirmation(state, id, None).await
}

async fn start_sign_in_with_browser_confirmation(
    state: &Arc<AppState>,
    id: &str,
    confirm_browser_open: Option<bool>,
) -> (u64, String) {
    match handle(
        state,
        None,
        RequestBody::SignInConnector {
            extension: id.to_string(),
            server: None,
            confirm_browser_open,
        },
    )
    .await
    .unwrap()
    {
        Some(Event::ConnectorSignInStarted {
            run,
            authorization_url,
            confirm_browser_open: asks_confirmation,
            ..
        }) => {
            assert_eq!(asks_confirmation, confirm_browser_open);
            (run, authorization_url)
        }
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

    let deadline = super::sign_in::SIGN_IN_WAIT;
    assert_eq!(deadline, std::time::Duration::from_secs(10 * 60));
    crate::test_support::runtime_advanced(deadline).await;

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

async fn wait_for_sign_in_end(
    events: &mut tokio::sync::broadcast::Receiver<Event>,
    run: u64,
) -> ConnectorSignInOutcome {
    tokio::time::timeout(crate::test_support::PATIENCE, async {
        loop {
            if let Event::ConnectorSignInEnded {
                run: ended,
                outcome,
                ..
            } = events.recv().await.unwrap()
            {
                if ended == run {
                    return outcome;
                }
            }
        }
    })
    .await
    .expect("the sign-in ended")
}

#[tokio::test]
async fn a_browser_that_has_not_opened_holds_the_sign_in_only_for_the_preparation_budget() {
    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-open-timeout");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    let mut events = state.subscribe();
    let (run, _) = start_sign_in_with_browser_confirmation(&state, &created.id, Some(true)).await;

    let opening = super::sign_in::OPEN_BROWSER_WAIT;
    assert_eq!(opening, std::time::Duration::from_secs(30));
    crate::test_support::runtime_advanced(opening).await;
    assert_eq!(
        wait_for_sign_in_end(&mut events, run).await,
        ConnectorSignInOutcome::TimedOut
    );
    assert_eq!(state.connector_auth.waiting_run(&created.id), None);
}

#[tokio::test]
async fn confirming_the_open_browser_starts_one_authorization_budget() {
    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-confirm-browser");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    let mut events = state.subscribe();
    let (run, _) = start_sign_in_with_browser_confirmation(&state, &created.id, Some(true)).await;
    let confirm = || RequestBody::ConfirmConnectorSignInOpen {
        extension: created.id.clone(),
        server: None,
        run,
    };
    handle(&state, None, confirm()).await.unwrap();

    let half = super::sign_in::SIGN_IN_WAIT / 2;
    crate::test_support::runtime_advanced(half).await;
    assert_eq!(state.connector_auth.waiting_run(&created.id), Some(run));
    handle(&state, None, confirm()).await.unwrap();

    crate::test_support::runtime_advanced(half).await;
    assert_eq!(
        wait_for_sign_in_end(&mut events, run).await,
        ConnectorSignInOutcome::TimedOut
    );
    assert_eq!(state.connector_auth.waiting_run(&created.id), None);
}

#[tokio::test]
async fn a_stale_cancel_or_confirmation_does_not_touch_the_replacement_sign_in() {
    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-stale-browser-operation");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    let mut events = state.subscribe();
    let (first, _) = start_sign_in_with_browser_confirmation(&state, &created.id, Some(true)).await;
    let (second, url) =
        start_sign_in_with_browser_confirmation(&state, &created.id, Some(true)).await;
    assert_ne!(first, second);
    assert_eq!(
        wait_for_sign_in_end(&mut events, first).await,
        ConnectorSignInOutcome::Cancelled
    );
    for stale in [
        RequestBody::CancelConnectorSignIn {
            extension: created.id.clone(),
            server: None,
            run: Some(first),
        },
        RequestBody::ConfirmConnectorSignInOpen {
            extension: created.id.clone(),
            server: None,
            run: first,
        },
    ] {
        let refused = handle(&state, None, stale).await.unwrap_err();
        assert_eq!(
            code_of(&refused),
            crate::protocol::error_code::CONNECTOR_SIGN_IN_NOT_RUNNING
        );
        assert_eq!(state.connector_auth.waiting_run(&created.id), Some(second));
    }

    // A callback can arrive before the window has sent its confirmation.
    let shown = come_back_with(url, "code=the-code").await;
    assert!(shown.contains("glyph success"), "{shown}");
    assert_eq!(
        wait_for_sign_in_end(&mut events, second).await,
        ConnectorSignInOutcome::Succeeded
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

/// A sign-in that finishes while a test of the connector runs, having read it, outdates that test:
/// the sign-in changed what the server answers, so a request after it waits for that test to end
/// and its result is not kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_finished_sign_in_outdates_the_connection_test_that_read_the_connector() {
    use crate::state::connection_checks::Test;

    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-oauth-outdates-test");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    let key = crate::extensions::oauth::target_key(&created.id, None);
    let Test::Started(running) = state.begin_connection_test(&key) else {
        panic!("no test is running");
    };
    running.reads_now();
    assert!(matches!(state.begin_connection_test(&key), Test::Joined(_)));

    sign_in(&state, &created.id).await;

    assert!(matches!(
        state.begin_connection_test(&key),
        Test::Outdated(_)
    ));
    state.finish_connection_test(running, &signed_out_check());
    assert!(state.connection_check(&key).is_none());
}

fn signed_out_check() -> crate::protocol::ConnectionCheck {
    crate::protocol::ConnectionCheck {
        result: crate::protocol::ConnectionResult::AuthRequired,
        tools: None,
        reason: None,
        failure: None,
        status: Some(401),
        exit_code: None,
        message: None,
        at: 1,
    }
}

/// The page the browser lands on is in the language the user chose for the interface.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_page_the_browser_comes_back_to_is_in_the_chosen_interface_language() {
    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-oauth-page-language");
    state.store.set_interface_language("ja").unwrap();
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    let (_run, authorization_url) = start_sign_in(&state, &created.id).await;

    let shown = come_back_with(authorization_url, "error=access_denied").await;
    assert!(shown.contains("lang=\"ja\" dir=\"ltr\""), "{shown}");
    assert!(
        shown.contains("glyph error") && shown.contains(">remote<"),
        "{shown}"
    );
}

/// The reply to a sign-in names the loopback address it registered and waits on: the
/// `redirect_uri` of its sign-in page, where the browser is sent back to.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sign_in_names_the_loopback_address_it_waits_on() {
    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-oauth-callback");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    let reply = handle(
        &state,
        None,
        RequestBody::SignInConnector {
            extension: created.id.clone(),
            server: None,
            confirm_browser_open: None,
        },
    )
    .await
    .unwrap();
    let Some(Event::ConnectorSignInStarted {
        authorization_url,
        callback: Some(callback),
        ..
    }) = reply
    else {
        panic!("answered with connector_sign_in_started and a callback, not {reply:?}");
    };
    assert_eq!(
        (
            callback.scheme.as_str(),
            callback.host.as_str(),
            callback.path.as_str()
        ),
        ("http", "127.0.0.1", "/callback")
    );
    assert_ne!(callback.port, 0);
    assert_eq!(
        crate::sign_in_callback::loopback_callback_in(&authorization_url, "redirect_uri"),
        Some(callback.clone())
    );
    let (status, location, _) = browse(authorization_url).await;
    assert_eq!(status, 302);
    let location = location.expect("sent back");
    assert!(
        location.starts_with(&format!("{}?", callback.redirect_uri())),
        "{location}"
    );
    let (status, _, _) = browse(location).await;
    assert_eq!(status, 200);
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
    assert!(shown.contains("glyph error"), "{shown}");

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
            server: None,
            confirm_browser_open: None,
        },
    )
    .await
    .unwrap();
    handle(
        &state,
        None,
        RequestBody::CancelConnectorSignIn {
            extension: created.id.clone(),
            server: None,
            run: None,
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
            server: None,
            run: None,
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
            server: None,
            confirm_browser_open: None,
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
            server: None,
            confirm_browser_open: None,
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
            detect_oauth: false,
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
            server: None,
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
                detect_oauth: false,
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
            detect_oauth: false,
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

/// A plugin's server that Octoboard signs in to is signed in through the same flow as a
/// connector's, bound to the address its URL settles to: a session's request to it is forwarded with
/// the token (to the stored address only), and moving the address by a value given to its variable
/// signs it out with the reason, whereupon a request is answered with the text saying to sign in.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_plugins_server_is_signed_in_forwarded_to_and_expired_when_its_address_moves() {
    use crate::coordinator::extensions::plugin_servers::{recheck_addresses, update};
    use crate::extensions::oauth::target_key;
    use crate::protocol::{
        ConnectorServer, ConnectorValueInput, ExtensionKind, ExtensionOrigin, ExtensionVersion,
    };

    let stand_in: StandIn = test_server::serve().await;
    let (state, _dir) = app_state("plugin-server-oauth");
    let host = stand_in.base.trim_start_matches("http://").to_string();
    let plugin = ExtensionPackage {
        id: "p".to_string(),
        kind: ExtensionKind::Plugin,
        origin: ExtensionOrigin::Import,
        name: "p".to_string(),
        description: None,
        skills: Vec::new(),
        version: None,
        auto_update: false,
        enabled: true,
        servers: vec!["docs".to_string()],
        disabled_skills: Vec::new(),
        disabled_servers: Vec::new(),
        created_at: 1,
        current_version: "p-v1".to_string(),
        connector: None,
        versions: vec![ExtensionVersion {
            id: "p-v1".to_string(),
            version: None,
            path: "/library/p".to_string(),
            installed_at: 1,
        }],
        marketplace: None,
        marketplace_name: None,
        connector_revision: None,
        connector_sign_in: None,
        connector_missing_variables: Vec::new(),
        overridden_by: Vec::new(),
        connection: None,
        plugin_servers: Vec::new(),
    };
    let definition = ConnectorServer::Remote {
        url: "http://${HOST}/mcp".to_string(),
        transport: ConnectorTransport::StreamableHttp,
        headers: BTreeMap::new(),
        oauth: None,
    };
    state
        .store
        .insert_extension_with_servers(&plugin, &BTreeMap::from([("docs".to_string(), definition)]))
        .unwrap();
    update(
        &state,
        "p".to_string(),
        "docs".to_string(),
        Some(Some(BTreeMap::from([(
            "HOST".to_string(),
            ConnectorValueInput::Plain { text: host },
        )]))),
        None,
        None,
        Some(Some(ConnectorOAuthInput::default())),
        None,
    )
    .await
    .unwrap();

    let key = target_key("p", Some("docs"));
    let token = launched(&state, "s1", [key.clone()]);
    let forward = |message: Value| {
        let (state, token) = (state.clone(), token.clone());
        async move {
            crate::coordinator::extensions::forward_to_connector(
                state,
                token,
                "p".to_string(),
                Some("docs".to_string()),
                message.to_string().into_bytes(),
            )
            .await["messages"]
                .as_array()
                .cloned()
                .unwrap_or_default()
        }
    };
    let text = error_text(&forward(initialize()).await);
    assert!(text.contains("not signed in"), "{text}");

    let run = match handle(
        &state,
        None,
        RequestBody::SignInConnector {
            extension: "p".to_string(),
            server: Some("docs".to_string()),
            confirm_browser_open: None,
        },
    )
    .await
    .unwrap()
    {
        Some(Event::ConnectorSignInStarted {
            authorization_url,
            server,
            ..
        }) => {
            assert_eq!(server.as_deref(), Some("docs"));
            authorization_url
        }
        other => panic!("{other:?}"),
    };
    let shown = come_back_with(run, "code=the-code").await;
    assert!(shown.contains("glyph success"), "{shown}");
    let listed = state.store.require_extension("p").unwrap().plugin_servers;
    assert_eq!(
        listed[0].sign_in.as_ref().map(|sign_in| sign_in.state),
        Some(ConnectorSignInState::SignedIn)
    );

    let answered = forward(initialize()).await;
    assert!(answered[0].get("result").is_some(), "{answered:?}");
    assert_eq!(
        stand_in
            .seen
            .lock()
            .unwrap()
            .mcp_authorizations
            .last()
            .map(String::as_str),
        Some("Bearer access-1")
    );

    // Another value for the variable moves the address: the sign-in is gone, with the reason.
    update(
        &state,
        "p".to_string(),
        "docs".to_string(),
        Some(Some(BTreeMap::from([(
            "HOST".to_string(),
            ConnectorValueInput::Plain {
                text: "127.0.0.1:9".to_string(),
            },
        )]))),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    // A launch's recheck, with the environment it captured, is what expires it.
    assert!(recheck_addresses(
        &state,
        &HashMap::new(),
        AddressChangedThrough::Variable
    ));
    let expired = state.store.require_extension("p").unwrap().plugin_servers;
    let sign_in = expired[0]
        .sign_in
        .as_ref()
        .expect("the sign-in is kept as expired");
    assert_eq!(sign_in.state, ConnectorSignInState::Expired);
    assert_eq!(sign_in.expiry, Some(SignInExpiry::AddressChanged));
    assert_eq!(
        sign_in.address_changed_through,
        Some(AddressChangedThrough::Variable)
    );
    assert_eq!(sign_in.error, None);
    let text = error_text(&forward(initialize()).await);
    assert!(text.contains("sign in"), "{text}");
    assert!(
        !recheck_addresses(&state, &HashMap::new(), AddressChangedThrough::Variable),
        "an expired sign-in is not expired again"
    );
}

/// A server Octoboard signs in to is tested with its token: one that answers an error is a
/// failure to answer with its status, not an unreachable server; one that does not take the
/// token any more is a sign-in needed.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_signed_in_connectors_test_tells_a_refusal_from_a_server_that_is_down() {
    use crate::protocol::{ConnectionFailure, ConnectionResult};

    let stand_in: StandIn = test_server::serve().await;
    let (state, _dir) = app_state("connector-oauth-test");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    sign_in(&state, &created.id).await;

    let check = crate::coordinator::extensions::test_connector_now(&state, &created.id, None)
        .await
        .unwrap();
    assert_eq!(check.result, ConnectionResult::Connected, "{check:?}");

    stand_in.seen.lock().unwrap().mcp_status = Some(500);
    let check = crate::coordinator::extensions::test_connector_now(&state, &created.id, None)
        .await
        .unwrap();
    assert_eq!(check.result, ConnectionResult::Failed, "{check:?}");
    assert_eq!(check.failure, Some(ConnectionFailure::HttpStatus));
    assert_eq!(check.status, Some(500));
    assert_eq!(check.message, None);
}

/// A plugin `p` declaring one remote server `docs` at `http://${HOST}/mcp`, given `host` for the
/// variable and a sign-in with OAuth.
async fn plugin_at(state: &Arc<AppState>, host: &str) {
    use crate::coordinator::extensions::plugin_servers::update;
    use crate::protocol::{
        ConnectorServer, ConnectorValueInput, ExtensionKind, ExtensionOrigin, ExtensionVersion,
    };

    let plugin = ExtensionPackage {
        id: "p".to_string(),
        kind: ExtensionKind::Plugin,
        origin: ExtensionOrigin::Import,
        name: "p".to_string(),
        description: None,
        skills: Vec::new(),
        version: None,
        auto_update: false,
        enabled: true,
        servers: vec!["docs".to_string()],
        disabled_skills: Vec::new(),
        disabled_servers: Vec::new(),
        created_at: 1,
        current_version: "p-v1".to_string(),
        connector: None,
        versions: vec![ExtensionVersion {
            id: "p-v1".to_string(),
            version: None,
            path: "/library/p".to_string(),
            installed_at: 1,
        }],
        marketplace: None,
        marketplace_name: None,
        connector_revision: None,
        connector_sign_in: None,
        connector_missing_variables: Vec::new(),
        overridden_by: Vec::new(),
        connection: None,
        plugin_servers: Vec::new(),
    };
    let definition = ConnectorServer::Remote {
        url: "http://${HOST}/mcp".to_string(),
        transport: ConnectorTransport::StreamableHttp,
        headers: BTreeMap::new(),
        oauth: None,
    };
    state
        .store
        .insert_extension_with_servers(&plugin, &BTreeMap::from([("docs".to_string(), definition)]))
        .unwrap();
    update(
        state,
        "p".to_string(),
        "docs".to_string(),
        Some(Some(BTreeMap::from([(
            "HOST".to_string(),
            ConnectorValueInput::Plain {
                text: host.to_string(),
            },
        )]))),
        None,
        None,
        Some(Some(ConnectorOAuthInput::default())),
        None,
    )
    .await
    .unwrap();
}

/// A browser that comes back after the server's address moved is not signed in: the tokens it
/// was given are removed, and the sign-in ends as cancelled, not as a failure. The record is
/// changed directly, as the change that races a callback is one that has not yet cancelled the
/// wait.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sign_in_that_comes_back_after_the_address_moved_is_not_kept() {
    use crate::protocol::ConnectorValue;
    use crate::store::PluginServerChange;

    let stand_in: StandIn = test_server::serve().await;
    let (state, _dir) = app_state("plugin-server-moved-callback");
    plugin_at(&state, stand_in.base.trim_start_matches("http://")).await;
    let mut events = state.subscribe();
    let authorization_url = match handle(
        &state,
        None,
        RequestBody::SignInConnector {
            extension: "p".to_string(),
            server: Some("docs".to_string()),
            confirm_browser_open: None,
        },
    )
    .await
    .unwrap()
    {
        Some(Event::ConnectorSignInStarted {
            authorization_url, ..
        }) => authorization_url,
        other => panic!("{other:?}"),
    };
    let items = state.secrets.memory().items().len();
    let (status, location, _) = browse(authorization_url).await;
    assert_eq!(status, 302);
    let mut given = state
        .store
        .plugin_server_given("p", "docs")
        .unwrap()
        .unwrap();
    given.variables.insert(
        "HOST".to_string(),
        ConnectorValue::Plain {
            text: "127.0.0.1:9".to_string(),
        },
    );
    state
        .store
        .update_plugin_server(
            "p",
            "docs",
            PluginServerChange {
                given: &given,
                references: &[],
                base_revision: None,
                sign_out: false,
            },
        )
        .unwrap();
    let (status, _, shown) = browse(location.expect("sent back")).await;
    assert_eq!(status, 200);
    assert!(
        shown.contains("glyph warning") && shown.contains(">p docs<"),
        "{shown}"
    );
    let ended: Vec<_> = heard(&mut events)
        .into_iter()
        .filter_map(|heard| match heard {
            Heard::Ended(_, outcome, error) => Some((outcome, error)),
            Heard::Listing(_) => None,
        })
        .collect();
    assert_eq!(ended, [(ConnectorSignInOutcome::Cancelled, None)]);
    let listed = state.store.require_extension("p").unwrap().plugin_servers;
    assert_ne!(
        listed[0].sign_in.as_ref().map(|sign_in| sign_in.state),
        Some(ConnectorSignInState::SignedIn)
    );
    assert_eq!(
        state.secrets.memory().items().len(),
        items,
        "no tokens kept"
    );
}

/// What a sign-in may be started at is no part of which address it is for: an address a sign-in
/// would be refused at is still settled, so that a moved one is known to have moved.
#[tokio::test]
async fn an_address_is_settled_without_being_held_to_what_a_sign_in_may_start_at() {
    use super::sign_in::{settled_address, settled_url};

    let (state, _dir) = app_state("plugin-server-settled-address");
    plugin_at(&state, "unused").await;
    let mut given = state
        .store
        .plugin_server_given("p", "docs")
        .unwrap()
        .unwrap();
    given.variables.clear();
    state
        .store
        .update_plugin_server(
            "p",
            "docs",
            crate::store::PluginServerChange {
                given: &given,
                references: &[],
                base_revision: None,
                sign_out: false,
            },
        )
        .unwrap();
    let package = state.store.require_extension("p").unwrap();
    let definition = package.plugin_servers[0].definition.clone().unwrap();
    let env = HashMap::from([("HOST".to_string(), "example.test".to_string())]);
    assert_eq!(
        settled_address(&state, "p", "docs", &definition, &env).unwrap(),
        "http://example.test/mcp"
    );
    assert!(settled_url(&state, "p", "docs", &definition, &env).is_err());
}

/// Submits `address` as the callback pasted for the connector `id`'s waiting sign-in.
async fn submit_callback(state: &Arc<AppState>, id: &str, address: &str) -> anyhow::Result<()> {
    let reply = handle(
        state,
        None,
        RequestBody::SubmitConnectorSignInCallback {
            extension: id.to_string(),
            server: None,
            address: address.to_string(),
        },
    )
    .await?;
    assert!(reply.is_none(), "answered with ack, not {reply:?}");
    Ok(())
}

/// The address a browser on another computer is sent back to, pasted, signs the connector in once
/// requested on the daemon's loopback; one that is not of the sign-in's callback is refused and
/// leaves it waiting, and once it has ended there is nothing left to submit to.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_pasted_callback_address_completes_a_waiting_sign_in() {
    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-oauth-pasted-callback");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    let mut events = state.subscribe();
    let (run, authorization_url) = start_sign_in(&state, &created.id).await;
    let (status, location, _) = browse(authorization_url).await;
    assert_eq!(status, 302);
    // What the browser's address bar holds once it fails to reach this host's loopback.
    let location = location.expect("sent back");
    heard(&mut events);

    let elsewhere = location.replacen("/callback?", "/other?", 1);
    let refused = submit_callback(&state, &created.id, &elsewhere)
        .await
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::SIGN_IN_CALLBACK_MISMATCH);
    assert_eq!(
        state.connector_auth.waiting_run(&created.id),
        Some(run),
        "still waits"
    );

    let as_localhost = location.replacen("127.0.0.1", "localhost", 1);
    submit_callback(&state, &created.id, &as_localhost)
        .await
        .unwrap();
    assert_eq!(
        sign_in_state(&state, &created.id),
        ConnectorSignInState::SignedIn
    );
    assert!(heard(&mut events).contains(&Heard::Ended(
        run,
        ConnectorSignInOutcome::Succeeded,
        None
    )));

    let refused = submit_callback(&state, &created.id, &location)
        .await
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::CONNECTOR_SIGN_IN_NOT_RUNNING);
}

#[tokio::test]
async fn revocation_ends_a_paired_connector_login_before_the_browser_returns() {
    let stand_in = test_server::serve().await;
    let (state, _dir) = app_state("connector-revoked");
    let created = create(
        &state,
        oauth_server(&stand_in.mcp_url(), ConnectorOAuthInput::default()),
    )
    .await;
    let mut events = state.subscribe();
    let grant = octoboard_direct::CancellationToken::new();
    let paired = state.for_grant(grant.clone());
    let (run, _) = start_sign_in(&paired, &created.id).await;
    grant.cancel();
    assert_eq!(
        wait_for_sign_in_end(&mut events, run).await,
        ConnectorSignInOutcome::Cancelled
    );
    assert_eq!(
        sign_in_state(&state, &created.id),
        ConnectorSignInState::SignedOut
    );
}
