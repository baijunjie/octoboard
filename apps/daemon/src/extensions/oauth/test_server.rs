//! A stand-in for a remote MCP server that signs in with OAuth, on a loopback port: its protected
//! resource metadata, an authorization server with dynamic client registration, a sign-in page
//! that sends the browser straight back with a code, a token endpoint that checks PKCE and refreshes,
//! and an MCP endpoint over streamable HTTP that takes only the token it last issued.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Form, Json, Router};
use serde_json::{json, Value};

/// What the stand-in saw and decides by.
#[derive(Default)]
pub struct Seen {
    /// The number of client registration requests.
    pub registrations: usize,
    /// The query of the last sign-in page asked for.
    pub authorization: HashMap<String, String>,
    /// The forms of the token requests, in order.
    pub token_requests: Vec<HashMap<String, String>>,
    /// The `Authorization` headers of the MCP requests, in order.
    pub mcp_authorizations: Vec<String>,
    /// The `Mcp-Session-Id` headers of the MCP requests, in order (empty for none).
    pub mcp_sessions: Vec<String>,
    /// Whether the MCP endpoint also accepts anonymous requests.
    pub anonymous: bool,
    /// The access token the MCP endpoint takes.
    pub valid_token: Option<String>,
    /// How many tokens were issued.
    pub issued: u32,
    /// Whether a refresh is refused.
    pub refuse_refresh: bool,
    /// Revoke the requesting grant just as the server rotates its token.
    pub revoke_on_refresh: Option<octoboard_direct::CancellationToken>,
    /// The `expires_in` of the tokens issued.
    pub expires_in: i64,
    /// Whether the registration endpoint is offered.
    pub no_registration: bool,
    /// The status the MCP endpoint answers a request that carries the valid token with, in place
    /// of serving it.
    pub mcp_status: Option<u16>,
}

pub struct StandIn {
    pub base: String,
    pub seen: Arc<Mutex<Seen>>,
}

impl StandIn {
    /// The MCP endpoint's URL.
    pub fn mcp_url(&self) -> String {
        format!("{}/mcp", self.base)
    }
}

type Shared = (String, Arc<Mutex<Seen>>);

/// Serves the stand-in on the current runtime.
pub async fn serve() -> StandIn {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let seen = Arc::new(Mutex::new(Seen {
        expires_in: 3600,
        ..Seen::default()
    }));
    let shared: Shared = (base.clone(), seen.clone());
    let app = Router::new()
        .route(
            "/.well-known/oauth-protected-resource/mcp",
            get(resource_metadata),
        )
        .route(
            "/.well-known/oauth-authorization-server",
            get(server_metadata),
        )
        .route("/register", post(register))
        .route("/authorize", get(authorize))
        .route("/token", post(token))
        .route("/mcp", post(mcp))
        .with_state(shared);
    tokio::spawn(async move { axum::serve(listener, app).await });
    StandIn { base, seen }
}

async fn resource_metadata(State((base, _)): State<Shared>) -> Json<Value> {
    Json(json!({
        "resource": format!("{base}/mcp"),
        "authorization_servers": [base],
        "scopes_supported": ["read", "write"],
    }))
}

async fn server_metadata(State((base, seen)): State<Shared>) -> Json<Value> {
    let mut metadata = json!({
        "issuer": base,
        "authorization_endpoint": format!("{base}/authorize"),
        "token_endpoint": format!("{base}/token"),
        "code_challenge_methods_supported": ["S256"],
    });
    if !seen.lock().unwrap().no_registration {
        metadata["registration_endpoint"] = json!(format!("{base}/register"));
    }
    Json(metadata)
}

async fn register(State((_, seen)): State<Shared>, Json(body): Json<Value>) -> Response {
    seen.lock().unwrap().registrations += 1;
    if body["redirect_uris"][0].as_str().is_none() {
        return StatusCode::BAD_REQUEST.into_response();
    }
    (
        StatusCode::CREATED,
        Json(json!({"client_id": "registered-client"})),
    )
        .into_response()
}

/// The sign-in page, signing in at once: back to the redirect address with a code and the state.
async fn authorize(
    State((_, seen)): State<Shared>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let location = format!(
        "{}?code=the-code&state={}",
        query["redirect_uri"], query["state"]
    );
    seen.lock().unwrap().authorization = query;
    (StatusCode::FOUND, [(header::LOCATION, location)]).into_response()
}

async fn token(
    State((_, seen)): State<Shared>,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let mut seen = seen.lock().unwrap();
    seen.token_requests.push(form.clone());
    let refused =
        |error: &str| (StatusCode::BAD_REQUEST, Json(json!({"error": error}))).into_response();
    match form.get("grant_type").map(String::as_str) {
        Some("authorization_code") => {
            let challenge = seen.authorization.get("code_challenge").cloned();
            let verifier = form.get("code_verifier").cloned().unwrap_or_default();
            if form.get("code").map(String::as_str) != Some("the-code")
                || challenge.as_deref() != Some(super::challenge_of(&verifier).as_str())
                || form.get("client_id") != seen.authorization.get("client_id")
            {
                return refused("invalid_grant");
            }
        }
        Some("refresh_token") => {
            if let Some(grant) = seen.revoke_on_refresh.take() {
                grant.cancel();
            }
            if seen.refuse_refresh
                || form.get("refresh_token").map(String::as_str) != Some("the-refresh")
            {
                return refused("invalid_grant");
            }
        }
        _ => return refused("unsupported_grant_type"),
    }
    seen.issued += 1;
    let access = format!("access-{}", seen.issued);
    seen.valid_token = Some(access.clone());
    Json(json!({
        "access_token": access,
        "token_type": "Bearer",
        "expires_in": seen.expires_in,
        "refresh_token": "the-refresh",
    }))
    .into_response()
}

/// The MCP endpoint: `initialize` answered as JSON with a session, any other request as a stream
/// of events, a notification accepted; `401` to any other token than the last issued.
async fn mcp(
    State((base, seen)): State<Shared>,
    headers: HeaderMap,
    Json(message): Json<Value>,
) -> Response {
    let authorization = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let session = headers
        .get("mcp-session-id")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let mut seen = seen.lock().unwrap();
    seen.mcp_authorizations.push(authorization.clone());
    seen.mcp_sessions.push(session);
    let valid = seen
        .valid_token
        .as_ref()
        .is_some_and(|token| authorization == format!("Bearer {token}"));
    if !(valid || seen.anonymous && authorization.is_empty()) {
        let challenge = format!(
            "Bearer resource_metadata=\"{base}/.well-known/oauth-protected-resource/mcp\", scope=\"read\""
        );
        return (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, challenge)],
        )
            .into_response();
    }
    if let Some(status) = seen
        .mcp_status
        .and_then(|status| StatusCode::from_u16(status).ok())
    {
        return status.into_response();
    }
    let Some(id) = message.get("id").cloned() else {
        return StatusCode::ACCEPTED.into_response();
    };
    match message["method"].as_str() {
        Some("initialize") => (
            [("mcp-session-id", "remote-session")],
            Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": "2025-06-18",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "stand-in", "version": "1"},
                },
            })),
        )
            .into_response(),
        _ => {
            let progress = json!({"jsonrpc": "2.0", "method": "notifications/message", "params": {"level": "info", "data": "listing"}});
            let result = json!({"jsonrpc": "2.0", "id": id, "result": {"tools": [{"name": "echo", "inputSchema": {"type": "object"}}]}});
            (
                [(header::CONTENT_TYPE, "text/event-stream")],
                format!("event: message\ndata: {progress}\n\nevent: message\ndata: {result}\n\n"),
            )
                .into_response()
        }
    }
}
