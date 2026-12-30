//! A local user client. Neither the launch key nor a session's MCP token grants access here.

mod catalogue;
mod tools;

use anyhow::Result;
use axum::extract::{Request, State};
use axum::http::{header, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::Router;
use octoboard_direct::CancellationToken;
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
    ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig,
};
use rmcp::service::RequestContext;
use rmcp::transport::streamable_http_server::{
    session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
};
use rmcp::{ErrorData, RoleServer, ServerHandler};
use sha2::{Digest, Sha256};
use std::net::Ipv4Addr;
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio::sync::{watch, Mutex};
use tokio::task::JoinHandle;

use crate::coordinator::validate;
use crate::protocol::{error_code, CodedError, Event, RequestBody};
use crate::request_guard;
use crate::state::AppState;
use crate::time::now_millis;

#[derive(Default)]
pub(crate) struct Access {
    serving: Mutex<Option<Listener>>,
    revoked: watch::Sender<()>,
}

struct Listener {
    stop: CancellationToken,
    task: JoinHandle<()>,
}

async fn stop_listener(listener: Option<Listener>) {
    if let Some(listener) = listener {
        listener.stop.cancel();
        listener.task.abort();
        let _ = listener.task.await;
    }
}

pub(crate) async fn restore(state: &Arc<AppState>) {
    match state.store.external_mcp_settings() {
        Ok((true, _)) => {
            if let Err(err) =
                manage(state, None, RequestBody::SetExternalMcp { enabled: true }).await
            {
                tracing::warn!(%err, "could not restore the external MCP listener");
            }
        }
        Ok(_) => {}
        Err(err) => tracing::warn!(%err, "could not read external MCP settings"),
    }
}

pub(crate) const TOKEN_NAME_LIMIT: usize = 100;
const TOKEN_PREFIX: &str = "obmcp_";

pub(crate) fn valid_secret(secret: &str) -> bool {
    secret
        .strip_prefix(TOKEN_PREFIX)
        .is_some_and(request_guard::is_key)
}

pub(crate) fn token_name(input: &str) -> Result<String> {
    let name = validate::required_text("name", input)?;
    validate::check_text_length("name", &name, TOKEN_NAME_LIMIT)?;
    Ok(name)
}

/// Only the control connection can enter here, after checking local launch authority.
pub(crate) async fn manage(
    state: &Arc<AppState>,
    id: Option<String>,
    request: RequestBody,
) -> Result<Event> {
    let mut serving = state.external_mcp.serving.lock().await;
    let (mut enabled, mut port) = state.store.external_mcp_settings()?;
    let mut secret = None;
    let mut port_change_tokens = None;
    match request {
        RequestBody::GetExternalMcp => {}
        RequestBody::SetExternalMcp { enabled: on } => {
            if on
                && serving
                    .as_ref()
                    .is_none_or(|listener| listener.task.is_finished())
            {
                // Tokio permits immediate rebind after shutdown even while old connections
                // are in TIME_WAIT, without permitting two listeners on the same address.
                match TcpListener::bind((Ipv4Addr::LOCALHOST, port.unwrap_or(0))).await {
                    Ok(socket) => {
                        port = Some(socket.local_addr()?.port());
                        state.store.set_external_mcp(true, port)?;
                        *serving = Some(serve(state.clone(), socket));
                    }
                    Err(err) => {
                        // Never silently move a credential-bearing URL to another port.
                        tracing::warn!(%err, "could not bind the external MCP listener");
                        state.store.set_external_mcp(true, port)?;
                    }
                }
            } else if !on {
                state.store.set_external_mcp(false, port)?;
                stop_listener(serving.take()).await;
            }
            enabled = on;
        }
        RequestBody::SetExternalMcpPort { port: requested } => {
            // A failed token read must not report failure after the old address is released.
            port_change_tokens = Some(state.store.external_mcp_tokens()?);
            let next = requested.get();
            let live = serving
                .as_ref()
                .is_some_and(|listener| !listener.task.is_finished());
            if port != Some(next) || !live {
                // Reserve the replacement before changing either the saved URL or the live listener.
                let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, next))
                    .await
                    .map_err(|err| {
                        tracing::warn!(%err, "could not bind the requested MCP port");
                        CodedError::raised(
                            error_code::EXTERNAL_MCP_PORT_UNAVAILABLE,
                            "The local MCP port is unavailable.",
                            &[],
                        )
                    })?;
                port = Some(next);
                state.store.set_external_mcp(enabled, port)?;
                if enabled {
                    let old = serving.replace(serve(state.clone(), socket));
                    stop_listener(old).await;
                }
            }
        }
        RequestBody::IssueExternalMcpToken { name } => {
            let name = token_name(&name)?;
            let token = format!("{TOKEN_PREFIX}{}", request_guard::generate_key()?);
            state.store.issue_external_mcp_token(
                &name,
                &Sha256::digest(token.as_bytes()),
                now_millis(),
            )?;
            secret = Some(token);
        }
        RequestBody::RenameExternalMcpToken { token_id, name } => {
            let name = token_name(&name)?;
            if !state.store.rename_external_mcp_token(&token_id, &name)? {
                return Err(CodedError::raised(
                    error_code::EXTERNAL_MCP_TOKEN_REVOKED,
                    "This token has been revoked.",
                    &[],
                ));
            }
        }
        RequestBody::RevokeExternalMcpToken { token_id } => {
            state.store.revoke_external_mcp_token(&token_id)?;
            state.external_mcp.revoked.send_replace(());
        }
        _ => anyhow::bail!("expected an external MCP management request"),
    }
    let address = port
        .filter(|_| {
            serving
                .as_ref()
                .is_some_and(|listener| !listener.task.is_finished())
        })
        .map(|port| format!("http://127.0.0.1:{port}/mcp"));
    let unavailable_port = port.filter(|_| enabled && address.is_none());
    Ok(Event::ExternalMcpStatus {
        id,
        enabled,
        address,
        configured_port: port,
        unavailable_port,
        tokens: match port_change_tokens {
            Some(tokens) => tokens,
            None => state.store.external_mcp_tokens()?,
        },
        secret,
    })
}

#[derive(Clone)]
struct Endpoint {
    state: Arc<AppState>,
    stop: CancellationToken,
}

fn serve(state: Arc<AppState>, socket: TcpListener) -> Listener {
    let stop = CancellationToken::new();
    let endpoint = Endpoint {
        state: state.clone(),
        stop: stop.clone(),
    };
    let app = Router::new()
        .route("/mcp", axum::routing::any(handle))
        .with_state(endpoint.clone())
        .layer(middleware::from_fn(crate::request_body::buffer))
        .layer(middleware::from_fn_with_state(endpoint, authorize))
        .layer(middleware::from_fn(crate::request_body::drain_unread));
    let closed = stop.clone();
    let task = tokio::spawn(async move {
        tokio::select! {
            _ = state.await_stop() => {}
            result = axum::serve(socket, app) => {
                if let Err(err) = result {
                    tracing::warn!(%err, "external MCP listener stopped");
                }
            }
        }
        closed.cancel();
    });
    Listener { stop, task }
}

fn unauthorized() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        [(header::WWW_AUTHENTICATE, "Bearer")],
    )
        .into_response()
}

#[derive(Clone)]
struct Grant([u8; 32]);

impl Grant {
    fn accepted(&self, endpoint: &Endpoint) -> bool {
        !endpoint.stop.is_cancelled()
            && endpoint
                .state
                .store
                .accept_external_mcp_token(&self.0, now_millis())
                .unwrap_or(false)
    }
}

async fn authorize(State(endpoint): State<Endpoint>, mut request: Request, next: Next) -> Response {
    if !request_guard::headers_allowed(request.headers()) || request.uri().query().is_some() {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut values = request.headers().get_all(header::AUTHORIZATION).iter();
    let Some((scheme, token)) = values
        .next()
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.split_once(' '))
    else {
        return unauthorized();
    };
    if values.next().is_some() || !scheme.eq_ignore_ascii_case("Bearer") || !valid_secret(token) {
        return unauthorized();
    }
    let grant = Grant(Sha256::digest(token.as_bytes()).into());
    if !grant.accepted(&endpoint) {
        return unauthorized();
    }
    request.headers_mut().remove(header::AUTHORIZATION);
    request.extensions_mut().insert(grant);
    next.run(request).await
}

async fn handle(State(endpoint): State<Endpoint>, request: Request) -> Response {
    let Some(grant) = request.extensions().get::<Grant>().cloned() else {
        return unauthorized();
    };
    let mut revoked = endpoint.state.external_mcp.revoked.subscribe();
    if !grant.accepted(&endpoint) {
        return unauthorized();
    }
    let client = UserClient {
        endpoint: endpoint.clone(),
        grant: grant.clone(),
    };
    let service = StreamableHttpService::new(
        move || Ok(client.clone()),
        Arc::new(LocalSessionManager::default()),
        StreamableHttpServerConfig::default()
            .with_legacy_session_mode(false)
            .with_json_response(true)
            .with_max_request_body_bytes(crate::request_body::REQUEST_BODY_LIMIT),
    );
    let answer = service.handle(request);
    tokio::pin!(answer);
    loop {
        tokio::select! {
            biased;
            _ = endpoint.stop.cancelled() => return unauthorized(),
            _ = revoked.changed() => if !grant.accepted(&endpoint) { return unauthorized() },
            response = &mut answer => return response.into_response(),
        }
    }
}

#[derive(Clone)]
struct UserClient {
    endpoint: Endpoint,
    grant: Grant,
}

impl ServerHandler for UserClient {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build()).with_server_info(
            Implementation::new("octoboard", env!("CARGO_PKG_VERSION")).with_title("Octoboard"),
        )
    }

    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(catalogue::list()))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        if !self.grant.accepted(&self.endpoint) {
            return Err(ErrorData::invalid_request("Access revoked", None));
        }
        let name = request.name.to_string();
        let args = request.arguments.unwrap_or_default();
        let state = self.endpoint.state.clone();
        let result = tools::call(&state, &name, args).await;
        let result = match result {
            Ok(value) => CallToolResult::success(vec![ContentBlock::text(value.to_string())]),
            Err(err) => CallToolResult::error(vec![ContentBlock::text(err.to_string())]),
        };
        Ok(result.into())
    }
}

#[cfg(test)]
mod tests;
