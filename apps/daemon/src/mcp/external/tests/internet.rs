use std::{fs::OpenOptions, io::Write, net::Ipv4Addr};

use axum::{
    body::{to_bytes, Body},
    http::{header, Request, StatusCode},
    Router,
};
use hyper::service::Service;
use hyper_util::service::TowerToHyperService;
use octoboard_mcp_device::DeviceKey;

use super::{
    issue, request, rpc, set_enabled, settings, Arc, Event, RequestBody, Value, MCP_VERSION,
    TEST_KEY,
};
use crate::{
    platform::fs,
    protocol::{McpInternetState, McpInternetStatus},
    state::AppState,
    test_support::app_state,
};

use super::super::{internet::Target, manage, restore, router, CancellationToken, Endpoint};

const HOST: &str = "0123456789abcdef0123456789abcdef.secure.example.test";
const OTHER_HOST: &str = "fedcba9876543210fedcba9876543210.secure.example.test";
const PROFILE_CA: &str = include_str!("../../../../testdata/mcp_profile_test_ca.pem");

fn profile_file(state: &AppState, filename: &str, value: &[u8]) {
    let dir = &state.external_mcp.directory;
    fs::create_private_dir(dir).unwrap();
    fs::keep_private_below(dir).unwrap();
    fs::create_private(
        &dir.join(filename),
        OpenOptions::new().write(true).create(true).truncate(true),
    )
    .unwrap()
    .write_all(value)
    .unwrap();
}

fn write_profile(state: &AppState, port: u16, signer_name: &str, seed: [u8; 32]) {
    let key = DeviceKey::from_private_seed(&[7; 32]);
    let binding = octoboard_mcp_device::Binding {
        device_id: [4; 16],
        hostname: HOST.into(),
        public_key: key.public_key(),
        generation: 1,
    };
    let setup = serde_json::json!({
        "binding": binding,
        "relay": format!("wss://localhost:{port}"),
        "relay_ca": PROFILE_CA,
        "signer": format!("127.0.0.1:{port}"),
        "signer_name": signer_name,
        "signer_ca": PROFILE_CA,
    });
    profile_file(state, "device.key", &seed);
    profile_file(state, "secure.json", setup.to_string().as_bytes());
}

fn internet(reply: Event) -> McpInternetStatus {
    let Event::ExternalMcpStatus {
        internet: Some(status),
        ..
    } = reply
    else {
        panic!("expected private MCP status");
    };
    status
}

async fn current(state: &Arc<AppState>) -> McpInternetStatus {
    internet(
        manage(state, None, RequestBody::GetExternalMcp)
            .await
            .unwrap(),
    )
}

fn enable(audience: &str) -> RequestBody {
    RequestBody::EnableExternalMcpInternet {
        audience: audience.into(),
    }
}

async fn require_profile(state: &Arc<AppState>, request: RequestBody) {
    let error = manage(state, None, request).await.unwrap_err();
    let reply = serde_json::to_value(Event::from_error(None, &error)).unwrap();
    assert_eq!(reply["code"], "external_mcp_profile_changed", "{reply}");
}

fn grant_request(audience: &str, name: &str) -> RequestBody {
    RequestBody::IssueExternalMcpInternetToken {
        name: name.into(),
        audience: audience.into(),
    }
}

async fn issue_internet(state: &Arc<AppState>, audience: &str, name: &str) -> (String, String) {
    let reply = manage(state, None, grant_request(audience, name))
        .await
        .unwrap();
    let Event::ExternalMcpStatus {
        secret: Some(ref secret),
        ref tokens,
        ..
    } = reply
    else {
        panic!("expected a credential in the issue reply");
    };
    let suffix = secret
        .strip_prefix("obmcp_")
        .expect("shared loopback and TLS passthrough credential prefix");
    assert!(crate::request_guard::is_key(suffix));
    let listed = tokens.iter().find(|entry| entry.name == name).unwrap();
    assert_eq!(listed.audience.as_deref(), Some(audience));
    let listed_id = listed.id.clone();
    let secret = secret.clone();
    let token = internet(reply)
        .tokens
        .into_iter()
        .find(|token| token.name == name)
        .unwrap();
    assert_eq!(token.id, listed_id);
    assert_eq!(token.audience.as_deref(), Some(audience));
    assert!(token.last_used_at.is_none());
    (token.id, secret)
}

fn endpoint(state: &Arc<AppState>, host: &str, audience: &str) -> Router {
    router(Endpoint {
        state: state.clone(),
        stop: CancellationToken::new(),
        remote: Some(Arc::new(Target {
            host: host.into(),
            audience: audience.into(),
        })),
    })
}

async fn send(
    app: &Router,
    path: &str,
    host: &str,
    bearer: Option<&str>,
    headers: &[(&str, &str)],
    body: Value,
) -> axum::response::Response {
    let mut request = Request::post(path)
        .header(header::HOST, host)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json, text/event-stream")
        .header("MCP-Protocol-Version", MCP_VERSION);
    if let Some(token) = bearer {
        request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    TowerToHyperService::new(app.clone())
        .call(request.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap()
}

#[tokio::test]
async fn absent_or_mismatched_device_identity_cannot_be_approved() {
    let (state, _dir) = app_state("mcp-internet-profile");
    let initial = current(&state).await;
    assert_eq!(initial.state, McpInternetState::SetupRequired);
    assert!(!initial.enabled);
    assert!(initial.address.is_none());
    assert!(initial.audience.is_none());

    // Hold a real loopback port throughout. Nothing can start a service at
    // these fixture addresses while the test is exercising profile validation.
    let local = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = local.local_addr().unwrap().port();
    write_profile(&state, port, "signer.example.test", [8; 32]);
    restore(&state).await;
    assert_eq!(
        current(&state).await.state,
        McpInternetState::InvalidConfiguration
    );
    require_profile(&state, enable("invalid")).await;
    require_profile(&state, grant_request("invalid", "Denied")).await;

    std::fs::remove_file(state.external_mcp.directory.join("device.key")).unwrap();
    restore(&state).await;
    assert_eq!(
        current(&state).await.state,
        McpInternetState::InvalidConfiguration
    );
    assert!(!current(&state).await.enabled);
    assert_eq!(state.store.internet_audience().unwrap(), None);
}

#[tokio::test]
async fn changed_profile_requires_fresh_consent_and_separate_credentials() {
    let (state, _dir) = app_state("mcp-internet-profile-replaced");
    let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    write_profile(&state, port, "first-signer.example.test", [7; 32]);
    restore(&state).await;
    let first = current(&state).await;
    assert_eq!(first.state, McpInternetState::Disabled);
    let old = first.audience.unwrap();
    let (_, old_secret) = issue_internet(&state, &old, "Old client").await;
    let error = manage(&state, None, enable(&old)).await.unwrap_err();
    let reply = serde_json::to_value(Event::from_error(None, &error)).unwrap();
    assert_eq!(reply["code"], "external_mcp_disabled", "{reply}");

    // Model persisted approval for the previous profile. A restart reads
    // the new trust destination and must not start it automatically.
    state.store.set_external_mcp(true, None).unwrap();
    state.store.set_internet_audience(Some(&old)).unwrap();
    write_profile(&state, port, "second-signer.example.test", [7; 32]);
    restore(&state).await;
    let changed = current(&state).await;
    assert_eq!(changed.state, McpInternetState::Disabled);
    assert!(!changed.enabled);
    let next = changed.audience.unwrap();
    assert_ne!(next, old);
    require_profile(&state, enable(&old)).await;
    require_profile(&state, grant_request(&old, "Retired audience")).await;

    let approved = manage(&state, None, enable(&next)).await.unwrap();
    assert!(internet(approved).enabled);
    let (_, new_secret) = issue_internet(&state, &next, "New client").await;
    let app = endpoint(&state, HOST, &next);
    let ping = || request("ping", serde_json::json!({}));
    assert_eq!(
        send(&app, "/mcp", HOST, Some(&old_secret), &[], ping())
            .await
            .status(),
        401
    );
    assert_eq!(
        send(&app, "/mcp", HOST, Some(&new_secret), &[], ping())
            .await
            .status(),
        200
    );
    set_enabled(&state, false).await;
    assert_eq!(state.store.internet_audience().unwrap(), None);
    set_enabled(&state, true).await;
    assert!(!current(&state).await.enabled);
    assert_eq!(
        send(&app, "/mcp", HOST, Some(&new_secret), &[], ping())
            .await
            .status(),
        401
    );
    set_enabled(&state, false).await;
}

#[tokio::test]
async fn secure_requests_are_scoped_to_the_approved_profile_and_authority() {
    let (state, _dir) = app_state("mcp-internet-requests");
    let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    write_profile(
        &state,
        listener.local_addr().unwrap().port(),
        "signer.example.test",
        [7; 32],
    );
    restore(&state).await;
    let port = set_enabled(&state, true).await.port();
    let audience = current(&state).await.audience.unwrap();
    assert!(internet(manage(&state, None, enable(&audience)).await.unwrap()).enabled);

    let (_, local) = issue(&state, "Local client").await;
    let (id, token) = issue_internet(&state, &audience, "Remote client").await;
    let (_, other) = issue_internet(&state, &audience, "Other remote client").await;
    let snapshot = manage(&state, None, RequestBody::GetExternalMcp)
        .await
        .unwrap();
    let json = serde_json::to_value(snapshot).unwrap();
    assert!(json.get("secret").is_none());
    let grants = json["tokens"].as_array().unwrap();
    assert_eq!(grants.len(), 3);
    let local_grant = grants
        .iter()
        .find(|grant| grant["name"] == "Local client")
        .unwrap();
    assert!(local_grant["audience"].is_null());
    let shared = grants.iter().find(|grant| grant["id"] == id).unwrap();
    assert_eq!(shared["audience"], audience);
    assert!(!json.to_string().contains(&token));

    let app = endpoint(&state, HOST, &audience);
    let list = || request("tools/list", serde_json::json!({}));
    for bearer in [None, Some(TEST_KEY), Some(local.as_str())] {
        let denied = send(&app, "/mcp", HOST, bearer, &[], list()).await;
        assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(denied.headers()[header::WWW_AUTHENTICATE], "Bearer");
    }
    let repeated = format!("Bearer {token}");
    let denied = send(
        &app,
        "/mcp",
        HOST,
        Some(&token),
        &[("authorization", &repeated)],
        list(),
    )
    .await;
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(denied.headers()[header::WWW_AUTHENTICATE], "Bearer");
    let same_site = format!("https://{HOST}");
    let absolute = format!("{same_site}/mcp");
    let wrong_port = format!("{HOST}:8443");
    for (path, host, headers) in [
        ("/mcp", OTHER_HOST, &[][..]),
        ("/other", HOST, &[][..]),
        ("/mcp", wrong_port.as_str(), &[][..]),
        (absolute.as_str(), HOST, &[][..]),
        (
            "/mcp",
            HOST,
            &[
                ("origin", same_site.as_str()),
                ("origin", same_site.as_str()),
            ][..],
        ),
        ("/mcp?token=fixture", HOST, &[][..]),
        (
            "/mcp",
            HOST,
            &[("origin", "https://elsewhere.example.test")][..],
        ),
        ("/mcp", HOST, &[("origin", "null")][..]),
        ("/mcp", HOST, &[("host", OTHER_HOST)][..]),
    ] {
        assert_eq!(
            send(&app, path, host, Some(&token), headers, list())
                .await
                .status(),
            403
        );
    }
    let okay = send(
        &app,
        "/mcp",
        HOST,
        Some(&token),
        &[("origin", &same_site)],
        list(),
    )
    .await;
    assert_eq!(okay.status(), StatusCode::OK);
    let body: Value =
        serde_json::from_slice(&to_bytes(okay.into_body(), 1024 * 1024).await.unwrap()).unwrap();
    let tools = body["result"]["tools"].as_array().unwrap();
    assert!(tools.iter().any(|tool| tool["name"] == "list_workspaces"));
    for management in [
        "issue_external_mcp_internet_token",
        "set_external_mcp_token_internet",
        "enable_external_mcp_internet",
        "disable_external_mcp_internet",
    ] {
        assert!(!tools.iter().any(|tool| tool["name"] == management));
    }

    let attempt = send(
        &app,
        "/mcp",
        HOST,
        Some(&token),
        &[],
        request(
            "tools/call",
            serde_json::json!({
                "name":"disable_external_mcp_internet", "arguments":{},
            }),
        ),
    )
    .await;
    assert_eq!(attempt.status(), StatusCode::OK);
    let body: Value =
        serde_json::from_slice(&to_bytes(attempt.into_body(), 1024 * 1024).await.unwrap()).unwrap();
    let refusal = &body["result"];
    assert_eq!(refusal["isError"], true, "{body}");
    assert!(refusal["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("Unknown tool"));

    let status = current(&state).await;
    assert!(status.enabled);
    assert!(status
        .tokens
        .iter()
        .find(|entry| entry.id == id)
        .unwrap()
        .last_used_at
        .is_some());
    assert_eq!(rpc(port, &token, list()).await.status, 200);
    assert_eq!(rpc(port, &local, list()).await.status, 200);

    settings(&state, RequestBody::RevokeExternalMcpToken { token_id: id }).await;
    assert_eq!(rpc(port, &token, list()).await.status, 401);
    assert_eq!(rpc(port, &other, list()).await.status, 200);
    assert_eq!(
        send(&app, "/mcp", HOST, Some(&token), &[], list())
            .await
            .status(),
        401
    );
    assert_eq!(
        send(&app, "/mcp", HOST, Some(&other), &[], list())
            .await
            .status(),
        200
    );
    let stopped = manage(&state, None, RequestBody::DisableExternalMcpInternet)
        .await
        .unwrap();
    assert!(!internet(stopped).enabled);
    assert_eq!(
        send(&app, "/mcp", HOST, Some(&other), &[], list())
            .await
            .status(),
        401
    );
    assert_eq!(rpc(port, &other, list()).await.status, 200);
    assert_eq!(rpc(port, &local, list()).await.status, 200);
    set_enabled(&state, false).await;
}

fn set_grant_internet(token_id: &str, audience: &str, enabled: bool) -> RequestBody {
    RequestBody::SetExternalMcpTokenInternet {
        token_id: token_id.into(),
        audience: audience.into(),
        enabled,
    }
}

async fn ping_status(app: &Router, token: &str) -> StatusCode {
    send(
        app,
        "/mcp",
        HOST,
        Some(token),
        &[],
        request("ping", serde_json::json!({})),
    )
    .await
    .status()
}

#[tokio::test]
async fn only_the_selected_app_token_gains_access_to_the_approved_tls_address() {
    let (state, _dir) = app_state("mcp-local-grant-opt-in");
    let relay = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    write_profile(
        &state,
        relay.local_addr().unwrap().port(),
        "signer.example.test",
        [7; 32],
    );
    restore(&state).await;
    let (id, secret) = issue(&state, "Editor").await;
    let (_, other_secret) = issue(&state, "Other editor").await;
    let port = set_enabled(&state, true).await.port();
    let audience = current(&state).await.audience.unwrap();
    let app = endpoint(&state, HOST, &audience);

    require_profile(&state, set_grant_internet(&id, &audience, true)).await;
    manage(&state, None, enable(&audience)).await.unwrap();
    let local = || rpc(port, &secret, request("ping", serde_json::json!({})));
    assert_eq!(local().await.status, 200);
    assert_eq!(ping_status(&app, &secret).await, StatusCode::UNAUTHORIZED);

    require_profile(&state, set_grant_internet(&id, "stale", true)).await;
    let allowed = manage(&state, None, set_grant_internet(&id, &audience, true))
        .await
        .unwrap();
    let allowed = serde_json::to_value(allowed).unwrap();
    assert_eq!(allowed["type"], "external_mcp_status");
    assert!(allowed.get("secret").is_none());
    assert!(allowed.get("issued_token_id").is_none());
    assert_eq!(allowed["tokens"].as_array().unwrap().len(), 2);
    let public_grants = allowed["internet"]["tokens"].as_array().unwrap();
    assert_eq!(public_grants.len(), 1);
    assert_eq!(public_grants[0]["id"], id);
    assert_eq!(public_grants[0]["audience"], audience);
    assert_eq!(local().await.status, 200);
    assert_eq!(ping_status(&app, &secret).await, StatusCode::OK);
    assert_eq!(
        ping_status(&app, &other_secret).await,
        StatusCode::UNAUTHORIZED
    );

    require_profile(&state, set_grant_internet(&id, "stale", false)).await;
    assert_eq!(ping_status(&app, &secret).await, StatusCode::OK);
    let withdrawn = manage(&state, None, set_grant_internet(&id, &audience, false))
        .await
        .unwrap();
    assert!(internet(withdrawn).tokens.is_empty());
    assert_eq!(ping_status(&app, &secret).await, StatusCode::UNAUTHORIZED);
    assert_eq!(local().await.status, 200);
    set_enabled(&state, false).await;
}

#[tokio::test]
async fn a_grant_cannot_move_to_a_new_tls_address_without_withdrawing_the_old_approval() {
    let (state, _dir) = app_state("mcp-grant-retarget");
    let relay = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let relay_port = relay.local_addr().unwrap().port();
    write_profile(&state, relay_port, "previous-signer.example.test", [7; 32]);
    restore(&state).await;
    let port = set_enabled(&state, true).await.port();
    let old = current(&state).await.audience.unwrap();
    manage(&state, None, enable(&old)).await.unwrap();
    let (id, secret) = issue_internet(&state, &old, "Editor").await;

    manage(&state, None, RequestBody::DisableExternalMcpInternet)
        .await
        .unwrap();
    write_profile(&state, relay_port, "next-signer.example.test", [7; 32]);
    let refreshed = manage(&state, None, RequestBody::RefreshExternalMcpProfiles)
        .await
        .unwrap();
    let new = internet(refreshed).audience.unwrap();
    assert_ne!(old, new);
    manage(&state, None, enable(&new)).await.unwrap();
    let app = endpoint(&state, HOST, &new);

    require_profile(&state, set_grant_internet(&id, &new, true)).await;
    assert_eq!(ping_status(&app, &secret).await, StatusCode::UNAUTHORIZED);
    manage(&state, None, RequestBody::DisableExternalMcpInternet)
        .await
        .unwrap();
    let withdrawn = manage(&state, None, set_grant_internet(&id, &old, false))
        .await
        .unwrap();
    assert!(internet(withdrawn).tokens.is_empty());
    assert_eq!(
        rpc(port, &secret, request("ping", serde_json::json!({})))
            .await
            .status,
        200
    );

    manage(&state, None, enable(&new)).await.unwrap();
    assert_eq!(ping_status(&app, &secret).await, StatusCode::UNAUTHORIZED);
    manage(&state, None, set_grant_internet(&id, &new, true))
        .await
        .unwrap();
    assert_eq!(ping_status(&app, &secret).await, StatusCode::OK);
    set_enabled(&state, false).await;
}

#[tokio::test(start_paused = true)]
async fn remote_body_deadline_does_not_reset_after_partial_data_or_a_refusal() {
    use std::task::Poll;

    use axum::body::Bytes;
    use futures_util::{poll, stream};
    use tokio::{sync::mpsc, time::advance};

    use super::super::{internet::BODY_TIMEOUT, issue};

    let (state, _dir) = app_state("mcp-internet-body-deadline");
    let audience = "body-deadline-fixture";
    state.store.set_external_mcp(true, None).unwrap();
    state.store.set_internet_audience(Some(audience)).unwrap();
    let (secret, _) = issue(&state, "Slow connector", Some(audience)).unwrap();
    let service = TowerToHyperService::new(endpoint(&state, HOST, audience));

    for bearer in [Some(secret.as_str()), None] {
        let mut request = Request::post("/mcp")
            .header(header::HOST, HOST)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::ACCEPT, "application/json, text/event-stream")
            .header("MCP-Protocol-Version", MCP_VERSION);
        if let Some(token) = bearer {
            request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }

        let (data, receiver) = mpsc::unbounded_channel();
        let body = Body::from_stream(stream::unfold(receiver, |mut receiver| async {
            receiver
                .recv()
                .await
                .map(|chunk| (Ok::<_, std::io::Error>(chunk), receiver))
        }));
        let request = request.body(body).unwrap();
        let mut response = std::pin::pin!(service.call(request));

        data.send(Bytes::from_static(b"{")).unwrap();
        assert!(poll!(response.as_mut()).is_pending());
        advance(BODY_TIMEOUT / 2).await;
        data.send(Bytes::from_static(b"\"jsonrpc\":\"2.0\""))
            .unwrap();
        assert!(poll!(response.as_mut()).is_pending());

        // Delay observation past the original cutoff, while staying before
        // the cutoff a sliding deadline would have after the second chunk.
        advance(BODY_TIMEOUT / 2 + BODY_TIMEOUT / 4).await;
        let Poll::Ready(Ok(reply)) = poll!(response.as_mut()) else {
            panic!("the original body deadline must have elapsed");
        };
        assert_eq!(reply.status(), StatusCode::REQUEST_TIMEOUT);
        assert_eq!(reply.headers()[header::CONNECTION], "close");
    }
}

#[tokio::test(start_paused = true)]
async fn completed_upload_does_not_put_a_deadline_on_tool_work() {
    use std::task::Poll;

    use axum::{body::Bytes, middleware, routing::post};
    use futures_util::poll;
    use tokio::{
        sync::{mpsc, Notify},
        time::advance,
    };

    use super::super::internet::{limit_upload, BODY_TIMEOUT};

    let (arrived, mut body) = mpsc::unbounded_channel();
    let finish = Arc::new(Notify::new());
    let running = finish.clone();
    let app = Router::new()
        .route(
            "/mcp",
            post(move |bytes: Bytes| async move {
                arrived.send(bytes).unwrap();
                running.notified().await;
                StatusCode::OK
            }),
        )
        .layer(middleware::from_fn(limit_upload));
    let service = TowerToHyperService::new(app);
    let request = Request::post("/mcp")
        .body(Body::from("complete body"))
        .unwrap();
    let mut response = std::pin::pin!(service.call(request));

    assert!(poll!(response.as_mut()).is_pending());
    assert_eq!(
        body.try_recv().unwrap(),
        Bytes::from_static(b"complete body")
    );
    advance(BODY_TIMEOUT + BODY_TIMEOUT / 4).await;
    assert!(poll!(response.as_mut()).is_pending());
    finish.notify_one();
    let Poll::Ready(Ok(reply)) = poll!(response.as_mut()) else {
        panic!("completed tool work must produce a response");
    };
    assert_eq!(reply.status(), StatusCode::OK);
    assert!(reply.headers().get(header::CONNECTION).is_none());
}

async fn wait_for_subscribers(state: &AppState, expected: usize) {
    tokio::time::timeout(crate::test_support::PATIENCE, async {
        while state.subscriber_count() != expected {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("the connector waiter must enter or leave as expected");
}

#[tokio::test]
async fn disconnecting_a_remote_request_releases_its_session_waiter() {
    use serde_json::json;

    use super::super::issue;

    let (state, _dir) = crate::mcp::test_support::peer_state("mcp-internet-cancel");
    let audience = "disconnect-fixture";
    state.store.set_external_mcp(true, None).unwrap();
    state.store.set_internet_audience(Some(audience)).unwrap();
    let (secret, _) = issue(&state, "Waiting connector", Some(audience)).unwrap();
    let disconnected = CancellationToken::new();
    let app = router(Endpoint {
        state: state.clone(),
        stop: disconnected.clone(),
        remote: Some(Arc::new(Target {
            host: HOST.into(),
            audience: audience.into(),
        })),
    });

    let call = |arguments| {
        request(
            "tools/call",
            json!({"name":"get_session","arguments":arguments}),
        )
    };
    let initial = send(
        &app,
        "/mcp",
        HOST,
        Some(&secret),
        &[],
        call(json!({"session":"mine"})),
    )
    .await;
    assert_eq!(initial.status(), StatusCode::OK);
    let wire: Value =
        serde_json::from_slice(&to_bytes(initial.into_body(), 1024 * 1024).await.unwrap()).unwrap();
    let record = super::tool_value(wire["result"].clone());
    let revision = record["revision"]
        .as_str()
        .expect("get_session returns a revision");
    let baseline = state.subscriber_count();
    let mut pending = Box::pin(send(
        &app,
        "/mcp",
        HOST,
        Some(&secret),
        &[],
        call(json!({"session":"mine","since":revision,"timeout_seconds":60})),
    ));

    tokio::select! {
        _ = wait_for_subscribers(&state, baseline + 1) => {}
        response = &mut pending => panic!("get_session returned before waiting: {}", response.status()),
    }
    drop(pending);
    disconnected.cancel();
    wait_for_subscribers(&state, baseline).await;
}

#[tokio::test]
async fn revoking_one_shared_grant_cancels_pending_calls_on_both_addresses() {
    use serde_json::json;

    let (state, _dir) = crate::mcp::test_support::peer_state("mcp-grant-revokes-both");
    let relay = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    write_profile(
        &state,
        relay.local_addr().unwrap().port(),
        "signer.example.test",
        [7; 32],
    );
    restore(&state).await;
    let port = set_enabled(&state, true).await.port();
    let audience = current(&state).await.audience.unwrap();
    manage(&state, None, enable(&audience)).await.unwrap();
    let (id, secret) = issue(&state, "Editor").await;
    manage(&state, None, set_grant_internet(&id, &audience, true))
        .await
        .unwrap();

    let app = endpoint(&state, HOST, &audience);
    let call = |arguments| {
        request(
            "tools/call",
            json!({"name":"get_session","arguments":arguments}),
        )
    };
    let initial = rpc(port, &secret, call(json!({"session":"mine"}))).await;
    let record = super::tool_value(initial.result());
    let revision = record["revision"]
        .as_str()
        .expect("get_session returns a revision");
    let wait = || call(json!({"session":"mine","since":revision,"timeout_seconds":60}));
    let baseline = state.subscriber_count();
    let mut local = Box::pin(rpc(port, &secret, wait()));
    let mut internet = Box::pin(send(&app, "/mcp", HOST, Some(&secret), &[], wait()));
    tokio::select! {
        _ = wait_for_subscribers(&state, baseline + 2) => {}
        reply = &mut local => panic!("loopback call returned before waiting: {}", reply.status),
        reply = &mut internet => panic!("internet call returned before waiting: {}", reply.status()),
    }
    settings(&state, RequestBody::RevokeExternalMcpToken { token_id: id }).await;

    let (local, internet) = tokio::time::timeout(crate::test_support::PATIENCE, async {
        tokio::join!(local, internet)
    })
    .await
    .expect("revocation ends both pending calls");
    assert_eq!(local.status, 401);
    assert!(local
        .headers
        .lines()
        .any(|line| line == "www-authenticate: bearer"));
    assert_eq!(internet.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(internet.headers()[header::WWW_AUTHENTICATE], "Bearer");
    wait_for_subscribers(&state, baseline).await;
    set_enabled(&state, false).await;
}

#[tokio::test(start_paused = true)]
async fn pending_remote_calls_share_slots_and_disconnect_releases_one() {
    use serde_json::json;

    use super::super::issue;
    use crate::test_support::tasks_idle;

    let (state, _dir) = crate::mcp::test_support::peer_state("mcp-call-concurrency");
    let audience = "shared-call-budget";
    state.store.set_external_mcp(true, None).unwrap();
    state.store.set_internet_audience(Some(audience)).unwrap();
    let (first, _) = issue(&state, "Waiting connector", Some(audience)).unwrap();
    let (other, _) = issue(&state, "Another connector", Some(audience)).unwrap();
    let app = endpoint(&state, HOST, audience);
    let other_app = endpoint(&state, HOST, audience);
    let local = router(Endpoint {
        state: state.clone(),
        stop: CancellationToken::new(),
        remote: None,
    });

    let call = |arguments| {
        request(
            "tools/call",
            json!({"name":"get_session","arguments":arguments}),
        )
    };
    let discovery = send(
        &local,
        "/mcp",
        "127.0.0.1",
        Some(&first),
        &[],
        call(json!({"session":"mine"})),
    )
    .await;
    assert_eq!(discovery.status(), StatusCode::OK);
    let wire: Value =
        serde_json::from_slice(&to_bytes(discovery.into_body(), 1024 * 1024).await.unwrap())
            .unwrap();
    let record = super::tool_value(wire["result"].clone());
    let revision = record["revision"].as_str().expect("a session revision");
    let baseline = state.subscriber_count();

    let mut calls = Vec::new();
    for _ in 0..8 {
        let mut waiting = Box::pin(send(
            &app,
            "/mcp",
            HOST,
            Some(&first),
            &[],
            call(json!({"session":"mine","since":revision})),
        ));
        assert!(futures_util::poll!(waiting.as_mut()).is_pending());
        calls.push(waiting);
    }
    tasks_idle().await;
    assert_eq!(state.subscriber_count(), baseline + 8);
    assert_eq!(
        ping_status(&other_app, &other).await,
        StatusCode::TOO_MANY_REQUESTS
    );

    let local_ping = send(
        &local,
        "/mcp",
        "127.0.0.1",
        Some(&other),
        &[],
        request("ping", json!({})),
    )
    .await;
    assert_eq!(local_ping.status(), StatusCode::OK);

    drop(calls.pop().unwrap());
    tasks_idle().await;
    assert_eq!(state.subscriber_count(), baseline + 7);
    assert_eq!(ping_status(&other_app, &other).await, StatusCode::OK);
    assert_eq!(ping_status(&other_app, &other).await, StatusCode::OK);

    drop(calls);
    tasks_idle().await;
    assert_eq!(state.subscriber_count(), baseline);
}

#[test]
fn diagnostic_filter_excludes_mcp_library_payload_logs() {
    for target in [
        "rmcp",
        "rmcp::service",
        "rmcp::transport::streamable_http_server",
    ] {
        assert!(!crate::public_log_target(target), "{target}");
    }
    for target in ["octoboardd", "octoboardd::mcp::external"] {
        assert!(crate::public_log_target(target), "{target}");
    }
}

#[tokio::test]
async fn retired_profile_and_grant_never_restore_external_access() {
    use sha2::{Digest, Sha256};

    let (state, mut dir) = app_state("mcp-retired-profile");
    let relay = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = relay.local_addr().unwrap().port();
    let seed = [7; 32];

    // Serialize in the field order the retired relay used for its audience.
    #[derive(serde::Serialize)]
    struct LegacyProfile {
        relay: String,
        relay_ca: &'static str,
        public_key: [u8; 32],
    }

    let profile = serde_json::to_vec(&LegacyProfile {
        relay: format!("wss://localhost:{port}"),
        relay_ca: PROFILE_CA,
        public_key: DeviceKey::from_private_seed(&seed).public_key(),
    })
    .unwrap();
    let audience = format!("compat:{:x}", Sha256::digest(&profile));
    profile_file(&state, "device.key", &seed);
    profile_file(&state, "compatibility.json", &profile);

    let (local_id, local_secret) = issue(&state, "Local app").await;
    let retired_secret = format!("obmcp_compat_{TEST_KEY}");
    let retired_id = state
        .store
        .issue_external_mcp_token(
            "Retired app",
            Sha256::digest(retired_secret.as_bytes()).as_slice(),
            Some(&audience),
            1_000,
        )
        .unwrap();
    state.store.set_external_mcp(true, None).unwrap();
    state.store.set_internet_audience(Some(&audience)).unwrap();
    drop(state);

    let restarted = crate::test_support::app_state_again(&mut dir);
    restore(&restarted).await;
    let status = current(&restarted).await;
    assert_eq!(status.state, McpInternetState::SetupRequired);
    assert!(!status.enabled);
    assert!(status.audience.is_none());
    assert!(status.address.is_none());
    assert!(status.tokens.is_empty());
    let local = settings(&restarted, RequestBody::GetExternalMcp).await;
    assert!(local.enabled);
    assert_eq!(local.tokens.len(), 1);
    assert_eq!(local.tokens[0].id, local_id);
    assert!(local.tokens[0].audience.is_none());

    let ping = || request("ping", serde_json::json!({}));
    assert_eq!(rpc(local.port(), &local_secret, ping()).await.status, 200);
    let reply = rpc(local.port(), &retired_secret, ping()).await;
    assert_eq!(reply.status, 401);
    assert!(reply
        .headers
        .lines()
        .any(|line| line == "www-authenticate: bearer"));
    require_profile(&restarted, enable(&audience)).await;
    require_profile(&restarted, grant_request(&audience, "Retired route")).await;
    require_profile(
        &restarted,
        set_grant_internet(&retired_id, &audience, false),
    )
    .await;

    profile_file(&restarted, "secure.json", b"invalid profile");
    restore(&restarted).await;
    let invalid = current(&restarted).await;
    assert_eq!(invalid.state, McpInternetState::InvalidConfiguration);
    assert!(!invalid.enabled);
    assert!(invalid.address.is_none());
    write_profile(&restarted, port, "signer.example.test", seed);
    restore(&restarted).await;
    let secure = current(&restarted).await;
    assert_eq!(secure.state, McpInternetState::Disabled);
    assert!(!secure.enabled);
    assert!(secure.address.is_none());

    let approved = secure.audience.unwrap();
    let enabled = manage(&restarted, None, enable(&approved)).await.unwrap();
    assert!(internet(enabled).enabled);
    let app = endpoint(&restarted, HOST, &approved);
    assert_eq!(
        ping_status(&app, &retired_secret).await,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(rpc(local.port(), &local_secret, ping()).await.status, 200);
    set_enabled(&restarted, false).await;
}

#[tokio::test(start_paused = true)]
async fn the_rolling_call_budget_follows_the_daemon_across_apps_and_internet_services() {
    use super::super::{issue, REMOTE_CALL_WINDOW};
    use serde_json::json;
    use tokio::time::advance;

    let (state, _dir) = app_state("mcp-rolling-call-budget");
    let secure_audience = "secure-call-fixture";
    state.store.set_external_mcp(true, None).unwrap();
    state
        .store
        .set_internet_audience(Some(secure_audience))
        .unwrap();
    let (secure, _) = issue(&state, "TLS app", Some(secure_audience)).unwrap();
    let tls = endpoint(&state, HOST, secure_audience);
    let other_audience = "other-call-fixture";
    let (other, _) = issue(&state, "Other TLS app", Some(other_audience)).unwrap();
    let replacement = endpoint(&state, OTHER_HOST, other_audience);
    let local = router(Endpoint {
        state: state.clone(),
        stop: CancellationToken::new(),
        remote: None,
    });
    let unissued = format!("obmcp_{TEST_KEY}");
    let local_ping = || {
        send(
            &local,
            "/mcp",
            "127.0.0.1",
            Some(&secure),
            &[],
            request("ping", json!({})),
        )
    };
    let unauthorized_ping = || {
        send(
            &tls,
            "/mcp",
            HOST,
            Some(&unissued),
            &[],
            request("ping", json!({})),
        )
    };

    assert_eq!(local_ping().await.status(), StatusCode::OK);
    for _ in 0..60 {
        let reply = unauthorized_ping().await;
        assert_eq!(reply.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(reply.headers()[header::WWW_AUTHENTICATE], "Bearer");
    }
    assert_eq!(ping_status(&tls, &secure).await, StatusCode::OK);
    advance(REMOTE_CALL_WINDOW / 2).await;
    for _ in 1..60 {
        assert_eq!(ping_status(&tls, &secure).await, StatusCode::OK);
    }
    assert_eq!(
        ping_status(&tls, &secure).await,
        StatusCode::TOO_MANY_REQUESTS
    );
    let reply = unauthorized_ping().await;
    assert_eq!(reply.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(reply.headers()[header::WWW_AUTHENTICATE], "Bearer");

    state
        .store
        .set_internet_audience(Some(other_audience))
        .unwrap();
    let other_ping = || {
        send(
            &replacement,
            "/mcp",
            OTHER_HOST,
            Some(&other),
            &[],
            request("ping", json!({})),
        )
    };
    advance(REMOTE_CALL_WINDOW / 4).await;
    assert_eq!(other_ping().await.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(local_ping().await.status(), StatusCode::OK);

    advance(REMOTE_CALL_WINDOW / 4).await;
    assert_eq!(other_ping().await.status(), StatusCode::OK);
    assert_eq!(other_ping().await.status(), StatusCode::TOO_MANY_REQUESTS);
}
