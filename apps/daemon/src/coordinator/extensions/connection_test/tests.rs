//! The connection test: a remote server over streamable HTTP on a loopback port, a local server
//! as a tiny script on its standard input and output, and the cases a launch would leave out.

use std::sync::Mutex;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};

use super::*;
use crate::coordinator::handle;
use crate::protocol::{
    error_code, ConnectorServerInput, ConnectorTransport, ConnectorValueInput, RequestBody,
};
use crate::test_support::{app_state, code_of, within, PATIENCE};

/// What the stand-in saw: the `X-Key` header of each request.
type Keys = Arc<Mutex<Vec<String>>>;

async fn mcp(State(keys): State<Keys>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let key = headers
        .get("x-key")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();
    keys.lock().unwrap().push(key.clone());
    if key != "sesame" {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let id = body.get("id").cloned();
    match body["method"].as_str() {
        Some("initialize") => Json(json!({
            "jsonrpc": "2.0", "id": id,
            "result": {"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "t", "version": "1"}},
        }))
        .into_response(),
        Some("tools/list") => Json(json!({
            "jsonrpc": "2.0", "id": id, "result": {"tools": [{"name": "a"}, {"name": "b"}]},
        }))
        .into_response(),
        _ => StatusCode::ACCEPTED.into_response(),
    }
}

async fn serve() -> (String, Keys) {
    let keys = Keys::default();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!(
        "http://127.0.0.1:{}/mcp",
        listener.local_addr().unwrap().port()
    );
    let app = Router::new()
        .route("/mcp", post(mcp))
        .with_state(keys.clone());
    tokio::spawn(async move { axum::serve(listener, app).await });
    (url, keys)
}

fn remote(url: &str, key: ConnectorValueInput) -> ConnectorServerInput {
    ConnectorServerInput::Remote {
        url: url.to_string(),
        transport: ConnectorTransport::StreamableHttp,
        headers: BTreeMap::from([("X-Key".to_string(), key)]),
        oauth: None,
    }
}

async fn connector(state: &Arc<AppState>, name: &str, server: ConnectorServerInput) -> String {
    match handle(
        state,
        None,
        RequestBody::CreateConnector {
            detect_oauth: false,
            name: name.to_string(),
            description: None,
            server,
        },
    )
    .await
    .unwrap()
    {
        Some(Event::ConnectorCreated { extension, .. }) => extension.id,
        other => panic!("{other:?}"),
    }
}

async fn tested(state: &Arc<AppState>, id: &str, env: HashMap<String, String>) -> ConnectionCheck {
    let package = state.store.require_extension(id).unwrap();
    check_of(run(state, &Subject::new(id, None), package, env).await)
}

#[cfg(unix)]
fn path_env() -> HashMap<String, String> {
    HashMap::from([(
        "PATH".to_string(),
        std::env::var("PATH").unwrap_or_default(),
    )])
}

/// A connection test that connected to a server listing `tools` tools, ended at `at`.
fn connected(tools: u32, at: i64) -> ConnectionCheck {
    ConnectionCheck {
        result: ConnectionResult::Connected,
        tools: Some(tools),
        reason: None,
        failure: None,
        status: None,
        exit_code: None,
        message: None,
        at,
    }
}

/// A remote server is connected to with its settled headers (an `env` value expanded, a secret
/// read from the store), and its tools counted; a refused key reads as needing a credential, a
/// closed port as unreachable.
#[tokio::test]
async fn a_remote_server_is_connected_to_with_its_settled_headers() {
    let (state, _dir) = app_state("connection-test-remote");
    let (url, keys) = serve().await;
    let env = HashMap::from([("KEY".to_string(), "sesame".to_string())]);

    let by_reference = connector(
        &state,
        "by-reference",
        remote(
            &url,
            ConnectorValueInput::Env {
                text: "${KEY}".to_string(),
            },
        ),
    )
    .await;
    let check = tested(&state, &by_reference, env.clone()).await;
    assert_eq!(check.result, ConnectionResult::Connected, "{check:?}");
    assert_eq!(check.tools, Some(2));
    assert!(keys.lock().unwrap().iter().all(|key| key == "sesame"));

    let by_secret = connector(
        &state,
        "by-secret",
        remote(
            &url,
            ConnectorValueInput::Secret {
                value: Some("sesame".to_string()),
                set: true,
            },
        ),
    )
    .await;
    assert_eq!(
        tested(&state, &by_secret, HashMap::new()).await.result,
        ConnectionResult::Connected
    );

    let wrong = connector(
        &state,
        "wrong-key",
        remote(
            &url,
            ConnectorValueInput::Plain {
                text: "nope".to_string(),
            },
        ),
    )
    .await;
    let check = tested(&state, &wrong, HashMap::new()).await;
    assert_eq!(check.result, ConnectionResult::AuthRequired, "{check:?}");
    assert_eq!(check.failure, Some(ConnectionFailure::HttpStatus));
    assert_eq!(check.status, Some(401));
    assert_eq!(check.message, None);

    let closed = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        format!(
            "http://127.0.0.1:{}/mcp",
            listener.local_addr().unwrap().port()
        )
    };
    let nowhere = connector(
        &state,
        "nowhere",
        remote(
            &closed,
            ConnectorValueInput::Plain {
                text: "x".to_string(),
            },
        ),
    )
    .await;
    let check = tested(&state, &nowhere, HashMap::new()).await;
    assert_eq!(check.result, ConnectionResult::Unreachable, "{check:?}");
    assert_eq!(check.failure, Some(ConnectionFailure::ConnectFailed));
}

/// A server a launch would leave out is not tried: the check says why by a reason code, with no
/// message.
#[tokio::test]
async fn a_server_a_launch_leaves_out_is_not_tried() {
    let (state, _dir) = app_state("connection-test-left-out");
    let (url, keys) = serve().await;
    let id = connector(
        &state,
        "left-out",
        remote(
            &url,
            ConnectorValueInput::Env {
                text: "${NOT_SET}".to_string(),
            },
        ),
    )
    .await;
    let check = tested(&state, &id, HashMap::new()).await;
    assert_eq!(check.result, ConnectionResult::LeftOut);
    assert_eq!(check.reason, Some(ConnectionLeftOut::VariableNotSet));
    assert_eq!(check.message, None);
    assert!(keys.lock().unwrap().is_empty(), "no request was made");
}

/// A local server is started with the settled command, arguments and environment, asked
/// `initialize` then `tools/list`, and let go; one that ends without answering, or is not there,
/// fails with a message.
#[cfg(unix)]
#[tokio::test]
async fn a_local_server_is_started_asked_and_ended() {
    let (state, _dir) = app_state("connection-test-local");
    let script = r#"[ "$TOKEN" = "literal" ] || exit 3
read first
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18"}}'
read second
read third
printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"tools":[{},{},{}]}}'
sleep 30"#;
    let local = |command: &str, args: Vec<String>, token: &str| ConnectorServerInput::Local {
        command: command.to_string(),
        args,
        env: BTreeMap::from([(
            "TOKEN".to_string(),
            ConnectorValueInput::Plain {
                text: token.to_string(),
            },
        )]),
        cwd: None,
    };
    let args = vec!["-c".to_string(), script.to_string()];
    let ok = connector(&state, "stdio-ok", local("sh", args.clone(), "literal")).await;
    let started = std::time::Instant::now();
    let check = tested(&state, &ok, path_env()).await;
    assert_eq!(check.result, ConnectionResult::Connected, "{check:?}");
    assert_eq!(check.tools, Some(3));
    assert!(
        started.elapsed() < Duration::from_secs(15),
        "the server that sleeps on was ended, not waited for"
    );

    let wrong_env = connector(&state, "stdio-exits", local("sh", args, "other")).await;
    let check = tested(&state, &wrong_env, path_env()).await;
    assert_eq!(check.result, ConnectionResult::Failed);
    assert_eq!(check.failure, Some(ConnectionFailure::ProcessExited));
    assert_eq!(check.exit_code, Some(3));
    assert_eq!(check.message, None);

    let missing = connector(
        &state,
        "stdio-missing",
        local("no-such-program-anywhere", Vec::new(), "x"),
    )
    .await;
    let check = tested(&state, &missing, path_env()).await;
    assert_eq!(check.result, ConnectionResult::Failed);
    assert_eq!(check.failure, Some(ConnectionFailure::CommandNotFound));
}

/// A test whose task ends without finishing (cancelled, or panicked) gives its claim back when its
/// guard drops: the next request starts a test of its own instead of joining one that never ends,
/// and a request that joined it is answered with the last result noted, or fails, never with an
/// empty result.
#[tokio::test]
async fn a_test_that_ends_without_finishing_releases_its_claim() {
    let (state, _dir) = app_state("connection-test-dropped");
    let (url, _keys) = serve().await;
    let id = connector(
        &state,
        "dropped",
        remote(
            &url,
            ConnectorValueInput::Plain {
                text: "sesame".to_string(),
            },
        ),
    )
    .await;
    let key = Subject::new(&id, None).key();

    // Nothing was noted: the joiner fails, and a new test may start.
    let Test::Started(first) = state.begin_connection_test(&key) else {
        panic!("nothing was running");
    };
    let joiner = tokio::spawn({
        let (state, id) = (state.clone(), id.clone());
        async move { test(&state, &id, None).await }
    });
    assert!(
        listening(&state, &key, 1).await,
        "the request joined the running test"
    );
    assert!(!joiner.is_finished());
    drop(first);
    let joined = tokio::time::timeout(Duration::from_secs(5), joiner)
        .await
        .expect("the joiner does not hang")
        .unwrap();
    assert!(joined.is_err(), "no result stands for an empty answer");

    // Something was noted: the joiner is answered with it.
    let Test::Started(noted) = state.begin_connection_test(&key) else {
        panic!("the dropped test's claim was released");
    };
    state.finish_connection_test(noted, &connected(2, 7));
    let Test::Started(second) = state.begin_connection_test(&key) else {
        panic!("a finished test's claim was released");
    };
    let joiner = tokio::spawn({
        let (state, id) = (state.clone(), id.clone());
        async move { test(&state, &id, None).await }
    });
    assert!(
        listening(&state, &key, 1).await,
        "the request joined the running test"
    );
    drop(second);
    let answered = tokio::time::timeout(Duration::from_secs(5), joiner)
        .await
        .expect("the joiner does not hang")
        .unwrap()
        .unwrap();
    assert_eq!(answered, connected(2, 7));
    assert!(matches!(
        state.begin_connection_test(&key),
        Test::Started(_)
    ));
}

/// A test has the time of one whole test, not of each of its requests: with none left, it is a
/// timeout.
#[test]
fn a_test_with_no_time_left_is_a_timeout() {
    let fail = remaining(Instant::now()).unwrap_err();
    assert_eq!(fail.result, ConnectionResult::Unreachable);
    assert_eq!(fail.failure, Some(ConnectionFailure::TimedOut));
    assert!(remaining(Instant::now() + TEST_TIMEOUT).unwrap() > Duration::from_secs(1));
}

/// A second request for a server joins the test running, and the latest result is kept for the
/// listing, not for a server nobody tested.
#[tokio::test]
async fn a_request_joins_the_running_test_and_the_result_reaches_the_listing() {
    let (state, _dir) = app_state("connection-test-join");
    let Test::Started(first) = state.begin_connection_test("c") else {
        panic!("nothing was running");
    };
    let Test::Joined(mut joined) = state.begin_connection_test("c") else {
        panic!("the second request starts its own test");
    };
    let check = connected(1, 5);
    state.finish_connection_test(first, &check);
    assert_eq!(joined.recv().await.unwrap(), check);
    assert_eq!(state.connection_check("c"), Some(check));
    assert!(state.connection_check("other").is_none());
    assert!(matches!(state.begin_connection_test("c"), Test::Started(_)));
}

/// A test claimed before a change but not yet reading the server is still joined after it; once it
/// reads the server, a request with no change since joins it, and one after a change waits for it
/// to end. Those that joined before the change are answered with its result, but it is not kept
/// over the earlier one, and the server is free for a test of its own.
#[tokio::test]
async fn a_change_outdates_only_the_test_that_read_the_server() {
    let (state, _dir) = app_state("connection-test-outdated");
    let Test::Started(earlier) = state.begin_connection_test("c") else {
        panic!("nothing was running");
    };
    state.finish_connection_test(earlier, &connected(1, 5));

    let Test::Started(running) = state.begin_connection_test("c") else {
        panic!("nothing was running");
    };
    state.outdate_connection_test("c");
    assert!(
        matches!(state.begin_connection_test("c"), Test::Joined(_)),
        "a test that has not read the server reads it as changed"
    );
    running.reads_now();
    let Test::Joined(mut joined) = state.begin_connection_test("c") else {
        panic!("with no change since it read the server, the test is joined");
    };
    state.outdate_connection_test("c");
    let Test::Outdated(mut waiting) = state.begin_connection_test("c") else {
        panic!("a request after the change does not join the outdated test");
    };

    state.finish_connection_test(running, &connected(3, 9));
    assert_eq!(joined.recv().await.unwrap(), connected(3, 9));
    assert!(
        waiting.recv().await.is_ok(),
        "the waiting request hears it end"
    );
    assert_eq!(state.connection_check("c"), Some(connected(1, 5)));
    assert!(matches!(state.begin_connection_test("c"), Test::Started(_)));
}

/// A server forgotten (deleted) while a test of it runs keeps no result from that test.
#[tokio::test]
async fn a_server_forgotten_while_tested_keeps_no_result() {
    let (state, _dir) = app_state("connection-test-forgotten");
    let Test::Started(running) = state.begin_connection_test("c") else {
        panic!("nothing was running");
    };
    state.forget_connection_check("c");
    state.finish_connection_test(running, &connected(1, 5));
    assert!(state.connection_check("c").is_none());
}

/// A test waiting for its turn has claimed the server but not read it: a change saved meanwhile is
/// what it runs on once its turn comes.
#[tokio::test]
async fn a_waiting_test_reads_the_server_once_its_turn_comes() {
    let (state, _dir) = app_state("connection-test-turn");
    let (url, _keys) = serve().await;
    let id = connector(
        &state,
        "turn",
        remote(
            &url,
            ConnectorValueInput::Plain {
                text: "nope".to_string(),
            },
        ),
    )
    .await;
    let key = Subject::new(&id, None).key();

    // Every turn taken, so the test claims the server and waits; held until the change is saved.
    let turns = state.take_connection_test_turns().await;
    let waiting = tokio::spawn({
        let (state, id) = (state.clone(), id.clone());
        async move { test(&state, &id, None).await }
    });
    let claimed = crate::test_support::within(crate::test_support::PATIENCE, {
        let (state, key) = (state.clone(), key.clone());
        move || state.connection_test_read(&key) == Some(false)
    })
    .await;
    assert!(
        claimed,
        "the test claimed the server and waits for its turn"
    );
    update_key(&state, &id, &url).await;
    // The queued test has read nothing yet, so a request after the change joins it.
    let joiner = tokio::spawn({
        let (state, id) = (state.clone(), id.clone());
        async move { test(&state, &id, None).await }
    });
    assert!(
        listening(&state, &key, 1).await,
        "a request after the change joins the test still waiting for its turn"
    );
    drop(turns);

    let check = waiting.await.unwrap().unwrap();
    assert_eq!(check.result, ConnectionResult::Connected, "{check:?}");
    assert_eq!(check.tools, Some(2));
    assert_eq!(joiner.await.unwrap().unwrap(), check);
    assert_eq!(state.connection_check(&key), Some(check));
}

fn anonymous(url: String) -> ConnectorServerInput {
    ConnectorServerInput::Remote {
        url,
        transport: ConnectorTransport::StreamableHttp,
        headers: BTreeMap::new(),
        oauth: None,
    }
}

#[tokio::test]
async fn queued_discovery_tests_an_edit_for_joiners_without_applying_a_default() {
    let (state, _dir) = app_state("connection-test-queued-discovery");
    let (initial, original_requests) = serve().await;
    let replacement = crate::extensions::oauth::test_server::serve().await;
    let id = connector(&state, "docs", anonymous(initial)).await;
    let key = Subject::new(&id, None).key();
    let turns = state.take_connection_test_turns().await;
    let discovery = tokio::spawn({
        let (state, id) = (state.clone(), id.clone());
        async move { test_with_default(&state, &id, None, Some("")).await }
    });
    assert!(
        within(PATIENCE, {
            let (state, key) = (state.clone(), key.clone());
            move || state.connection_test_read(&key) == Some(false)
        })
        .await
    );
    handle(
        &state,
        None,
        RequestBody::UpdateConnector {
            extension: id.clone(),
            name: None,
            description: None,
            server: Some(anonymous(replacement.mcp_url())),
            base_revision: Some(0),
        },
    )
    .await
    .unwrap();
    let joiner = tokio::spawn({
        let (state, id) = (state.clone(), id.clone());
        async move { test(&state, &id, None).await }
    });
    assert!(listening(&state, &key, 1).await);
    drop(turns);

    let check = discovery.await.unwrap().unwrap();
    assert_eq!(check.status, Some(401));
    assert_eq!(joiner.await.unwrap().unwrap(), check);
    assert!(original_requests.lock().unwrap().is_empty());
    assert_eq!(replacement.seen.lock().unwrap().mcp_authorizations, [""]);
    let edited = state.store.require_extension(&id).unwrap();
    assert_eq!(edited.connector_revision, Some(1));
    assert!(edited.connector_sign_in.is_none());
}

#[tokio::test]
async fn discovery_that_joins_a_401_retries_once_for_the_private_challenge() {
    let (state, _dir) = app_state("connection-test-joined-discovery");
    let server = crate::extensions::oauth::test_server::serve().await;
    let id = connector(&state, "docs", anonymous(server.mcp_url())).await;
    let key = Subject::new(&id, None).key();
    let Test::Started(started) = state.begin_connection_test(&key) else {
        panic!("expected a fresh connection test");
    };
    started.reads_now();
    let discovery = tokio::spawn({
        let (state, id) = (state.clone(), id.clone());
        async move { test_with_default(&state, &id, None, Some("")).await }
    });
    assert!(listening(&state, &key, 1).await);
    state.finish_connection_test(started, &check_of(Err(Fail::refused(401))));

    let check = discovery.await.unwrap().unwrap();
    assert_eq!(check.status, Some(401));
    assert!(check.message.is_none());
    assert_eq!(server.seen.lock().unwrap().mcp_authorizations, [""]);
    let detected = state.store.require_extension(&id).unwrap();
    assert_eq!(detected.connector_revision, Some(1));
    assert!(detected.connector_sign_in.is_some());
}

/// Whether `listeners` requests wait on the test of the server `key` within [`PATIENCE`].
async fn listening(state: &Arc<AppState>, key: &str, listeners: usize) -> bool {
    let (state, key) = (state.clone(), key.to_string());
    within(PATIENCE, move || {
        state.connection_test_listeners(&key) == listeners
    })
    .await
}

/// A request that no test can run for (an unknown package, a package that is no connector, a
/// plugin without that server) is refused with the same code a turn or no turn, so with every turn
/// taken it is refused at once, not after the tests ahead of it.
#[tokio::test]
async fn a_request_that_cannot_be_tested_is_refused_without_waiting_for_a_turn() {
    let (state, _dir) = app_state("connection-test-refused");
    let id = connector(
        &state,
        "refused",
        remote(
            "http://127.0.0.1:9/mcp",
            ConnectorValueInput::Plain {
                text: "nope".to_string(),
            },
        ),
    )
    .await;
    state
        .store
        .insert_extension_with_servers(
            &listed("plugin", ExtensionKind::Plugin, true, &["docs"]),
            &BTreeMap::new(),
        )
        .unwrap();

    let _turns = state.take_connection_test_turns().await;
    for (extension, server) in [
        ("missing", None),
        (id.as_str(), Some("docs")),
        ("plugin", None),
        ("plugin", Some("other")),
    ] {
        let refused = tokio::time::timeout(PATIENCE, test(&state, extension, server))
            .await
            .unwrap_or_else(|_| panic!("{extension} {server:?} waited for a turn"))
            .expect_err("the request is refused");
        assert_eq!(
            code_of(&refused),
            error_code::UNKNOWN_EXTENSION,
            "{extension} {server:?}: {refused:#}"
        );
        let key = crate::extensions::oauth::target_key(extension, server);
        assert_eq!(state.connection_test_read(&key), None, "{key} was claimed");
    }
}

/// A server that takes a connection and never answers: tests of it hold their turns until they
/// are ended. Once it drops, the connections it took are let go and the ones it takes after are
/// not kept, so a test still reading from it ends at once.
struct Stalling {
    url: String,
    held: Arc<Mutex<Option<Vec<std::net::TcpStream>>>>,
}

impl Drop for Stalling {
    fn drop(&mut self) {
        self.held.lock().unwrap().take();
    }
}

fn stalling() -> Stalling {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!(
        "http://127.0.0.1:{}/mcp",
        listener.local_addr().unwrap().port()
    );
    let held = Arc::new(Mutex::new(Some(Vec::new())));
    let keeping = held.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            if let Some(held) = keeping.lock().unwrap().as_mut() {
                held.push(stream);
            }
        }
    });
    Stalling { url, held }
}

/// At most [`MAX_RUNNING`] servers are tested at once: the test of one more, with every other turn
/// held by a test that has not ended, has claimed its server and waits without reading it.
#[tokio::test]
async fn at_most_the_running_limit_of_servers_are_tested_at_once() {
    let (state, _dir) = app_state("connection-test-limit");
    let server = stalling();
    let mut keys = Vec::new();
    let mut tests = Vec::new();
    for index in 0..=MAX_RUNNING {
        let id = connector(
            &state,
            &format!("limit-{index}"),
            remote(
                &server.url,
                ConnectorValueInput::Plain {
                    text: "sesame".to_string(),
                },
            ),
        )
        .await;
        keys.push(Subject::new(&id, None).key());
        tests.push(tokio::spawn({
            let state = state.clone();
            async move { test(&state, &id, None).await }
        }));
    }

    // Four read their server and hold their turns (the server never answers), the fifth has
    // claimed its server and waits for a turn, so it has read nothing.
    let settled = |state: &AppState, keys: &[String]| {
        let read = |expected| {
            keys.iter()
                .filter(|key| state.connection_test_read(key) == Some(expected))
                .count()
        };
        read(true) == MAX_RUNNING
            && read(false) == 1
            && state.connection_tests_waiting_for_turn() == 1
    };
    let full = within(PATIENCE, {
        let (state, keys) = (state.clone(), keys.clone());
        move || settled(&state, &keys)
    })
    .await;
    assert!(
        full,
        "{MAX_RUNNING} servers are read at once and one more waits for a turn"
    );
    for running in &tests {
        running.abort();
    }
    drop(server);
}

/// A change saved while a test of the server runs, having read it, outdates that test: the test
/// after the change does not take its result but runs on the changed server once it ends, and the
/// outdated result is never kept.
#[tokio::test]
async fn a_test_after_a_change_runs_on_the_changed_server() {
    let (state, _dir) = app_state("connection-test-after-change");
    let (url, _keys) = serve().await;
    let id = connector(
        &state,
        "after-change",
        remote(
            &url,
            ConnectorValueInput::Plain {
                text: "nope".to_string(),
            },
        ),
    )
    .await;
    let key = Subject::new(&id, None).key();
    let Test::Started(outdated) = state.begin_connection_test(&key) else {
        panic!("nothing was running");
    };
    outdated.reads_now();

    update_key(&state, &id, &url).await;
    let after = tokio::spawn({
        let (state, id) = (state.clone(), id.clone());
        async move { test(&state, &id, None).await }
    });
    let waits = crate::test_support::within(crate::test_support::PATIENCE, {
        let (state, key) = (state.clone(), key.clone());
        move || state.connection_test_listeners(&key) == 1
    })
    .await;
    assert!(waits, "the test after the change waits on the outdated one");
    let refused = ConnectionCheck {
        result: ConnectionResult::AuthRequired,
        tools: None,
        reason: None,
        failure: Some(ConnectionFailure::HttpStatus),
        status: Some(401),
        exit_code: None,
        message: None,
        at: 3,
    };
    state.finish_connection_test(outdated, &refused);
    assert_ne!(state.connection_check(&key), Some(refused));

    let check = after.await.unwrap().unwrap();
    assert_eq!(check.result, ConnectionResult::Connected, "{check:?}");
    assert_eq!(check.tools, Some(2));
    assert_eq!(state.connection_check(&key), Some(check));
}

/// Saves the connector `id`'s server as the stand-in at `url` with the key it takes.
async fn update_key(state: &Arc<AppState>, id: &str, url: &str) {
    handle(
        state,
        None,
        RequestBody::UpdateConnector {
            extension: id.to_string(),
            name: None,
            description: None,
            server: Some(remote(
                url,
                ConnectorValueInput::Plain {
                    text: "sesame".to_string(),
                },
            )),
            base_revision: None,
        },
    )
    .await
    .unwrap();
}

fn listed(id: &str, kind: ExtensionKind, enabled: bool, servers: &[&str]) -> ExtensionPackage {
    use crate::protocol::{ExtensionOrigin, PluginServer};
    ExtensionPackage {
        id: id.to_string(),
        kind,
        origin: ExtensionOrigin::Import,
        name: id.to_string(),
        description: None,
        skills: Vec::new(),
        version: None,
        auto_update: false,
        enabled,
        servers: servers.iter().map(|name| name.to_string()).collect(),
        disabled_skills: Vec::new(),
        disabled_servers: Vec::new(),
        created_at: 1,
        current_version: String::new(),
        connector: None,
        versions: Vec::new(),
        marketplace: None,
        marketplace_name: None,
        connector_revision: None,
        connector_sign_in: None,
        connector_missing_variables: Vec::new(),
        overridden_by: Vec::new(),
        connection: None,
        plugin_servers: servers
            .iter()
            .map(|name| PluginServer {
                name: name.to_string(),
                definition: None,
                named_variables: Vec::new(),
                variables: BTreeMap::new(),
                env: BTreeMap::new(),
                headers: BTreeMap::new(),
                oauth: None,
                sign_in: None,
                revision: 0,
                missing_variables: Vec::new(),
                overridden_by: Vec::new(),
                connection: None,
            })
            .collect(),
    }
}

/// A start tests each connector that is on and each MCP server of a plugin that is on that is not
/// turned off itself; a package that is off, a skill, and a turned-off server are left out.
#[test]
fn a_start_tests_the_servers_that_are_on() {
    let mut plugin = listed(
        "plugin",
        ExtensionKind::Plugin,
        true,
        &["docs", "tool", "off"],
    );
    plugin.disabled_servers = vec!["off".to_string()];
    let extensions = [
        listed("connector", ExtensionKind::Connector, true, &[]),
        listed("connector-off", ExtensionKind::Connector, false, &[]),
        listed("skill", ExtensionKind::Skill, true, &[]),
        plugin,
        listed("plugin-off", ExtensionKind::Plugin, false, &["docs"]),
        listed("plugin-bare", ExtensionKind::Plugin, true, &[]),
    ];
    assert_eq!(
        untested(&extensions, |_| false),
        vec![
            ("connector".to_string(), None),
            ("plugin".to_string(), Some("docs".to_string())),
            ("plugin".to_string(), Some("tool".to_string())),
        ]
    );
}

/// A server that already has a result is left out, by its key: the connector's id, or the plugin's
/// id and the server's name.
#[test]
fn a_start_leaves_out_the_servers_that_have_a_result() {
    let extensions = [
        listed("c1", ExtensionKind::Connector, true, &[]),
        listed("c2", ExtensionKind::Connector, true, &[]),
        listed("p", ExtensionKind::Plugin, true, &["docs", "tool"]),
    ];
    let has = ["c1", "p/docs"];
    assert_eq!(
        untested(&extensions, |key| has.contains(&key)),
        vec![
            ("c2".to_string(), None),
            ("p".to_string(), Some("tool".to_string())),
        ]
    );
    assert!(untested(&extensions, |_| true).is_empty());
}

/// A daemon that just started tests the connector it holds in the background, and its result
/// reaches the listing without a request for it.
#[tokio::test]
async fn a_start_tests_a_connector_in_the_background() {
    let (state, _dir) = app_state("connection-test-start");
    let (url, _keys) = serve().await;
    let id = connector(
        &state,
        "at-start",
        remote(
            &url,
            ConnectorValueInput::Plain {
                text: "sesame".to_string(),
            },
        ),
    )
    .await;
    let key = Subject::new(&id, None).key();
    assert!(state.connection_check(&key).is_none());

    spawn_start_tests(&state);

    let reached = crate::test_support::within(crate::test_support::PATIENCE, {
        let (state, key) = (state.clone(), key.clone());
        move || state.connection_check(&key).is_some()
    })
    .await;
    assert!(reached, "the start tested the connector");
    let check = state.connection_check(&key).unwrap();
    assert_eq!(check.result, ConnectionResult::Connected, "{check:?}");
    assert_eq!(check.tools, Some(2));
}
