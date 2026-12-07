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
use crate::protocol::{ConnectorServerInput, ConnectorTransport, ConnectorValueInput, RequestBody};
use crate::test_support::app_state;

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
    run(state, &Subject::new(id, None), package, env).await
}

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
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!joiner.is_finished(), "the request joined the running test");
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
    tokio::time::sleep(Duration::from_millis(100)).await;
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
    let first = match state.begin_connection_test("c") {
        Test::Started(started) => started,
        Test::Joined(_) => panic!("nothing was running"),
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
