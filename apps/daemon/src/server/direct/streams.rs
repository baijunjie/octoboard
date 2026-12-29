//! One HTTP/1 upgrade per stream. There is no TCP proxy, key substitution or
//! fallback to the regular router. Validate the unmodified target before dispatch.
use super::*;
use axum::{
    extract::{Request, State},
    http::{header, StatusCode, Version},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
    Extension, Router,
};
use futures_util::future::BoxFuture;
use octoboard_direct::Connection;
use std::time::Duration;
use tokio_util::task::TaskTracker;

fn allowed(request: &Request) -> bool {
    let uri = request.uri();
    let headers = request.headers();
    crate::authority::direct_route(request.method().as_str(), uri.path())
        && request.version() == Version::HTTP_11
        && uri.scheme().is_none()
        && uri.authority().is_none()
        && uri.query().is_none_or(|query| {
            uri.path().starts_with("/ws/term/")
                && query.strip_prefix("history=").is_some_and(|n| {
                    !n.is_empty()
                        && n.bytes().all(|b| b.is_ascii_digit())
                        && n.parse::<usize>().is_ok()
                })
        })
        && crate::request_guard::headers_allowed(headers)
        && !headers.contains_key(header::TRANSFER_ENCODING)
        && headers.get(header::CONTENT_LENGTH).is_none_or(|v| v == "0")
        && ![
            "authorization",
            "proxy-authorization",
            "cookie",
            "x-method-override",
            "x-http-method",
            "x-http-method-override",
            "x-original-url",
            "x-rewrite-url",
            "key",
            "x-api-key",
        ]
        .iter()
        .any(|name| headers.contains_key(*name))
}

async fn guard(State(live): State<CancellationToken>, request: Request, next: Next) -> Response {
    let mut response = if live.is_cancelled() || !allowed(&request) {
        StatusCode::FORBIDDEN.into_response()
    } else {
        next.run(request).await
    };
    // Hyper rewrites even a 101 to Connection: close if keep-alive is disabled.
    // Give the stream to the upgraded socket or close it after the first refusal.
    if response.status() != StatusCode::SWITCHING_PROTOCOLS {
        response.headers_mut().insert(
            header::CONNECTION,
            header::HeaderValue::from_static("close"),
        );
    }
    response
}

#[cfg(test)]
pub(crate) fn owner_routes(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/ws/control", get(crate::server::control::control_ws))
        .layer(Extension(Admission::local()))
        .with_state(state)
}

#[cfg(test)]
pub(crate) fn routes(state: Arc<AppState>, token: CancellationToken) -> Router {
    connected_routes(state, [0; 32], token.clone(), token.child_token())
}

pub(crate) fn connected_routes(
    state: Arc<AppState>,
    device: [u8; 32],
    grant: CancellationToken,
    token: CancellationToken,
) -> Router {
    let mut admission = Admission::paired(grant, device);
    admission.connection = Some(token.clone());
    Router::new()
        .route("/ws/control", get(crate::server::control::control_ws))
        .route("/ws/term/:session", get(crate::server::terminal::term_ws))
        .layer(Extension(admission))
        .layer(middleware::from_fn_with_state(token, guard))
        .with_state(state)
}

async fn upgrade(
    stream: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
    router: Router,
) {
    let io = hyper_util::rt::TokioIo::new(stream);
    let service = hyper_util::service::TowerToHyperService::new(router);
    let _ = hyper::server::conn::http1::Builder::new()
        .max_buf_size(16 * 1024)
        .serve_connection(io, service)
        .with_upgrades()
        .await;
}

pub(crate) fn dispatch(
    state: Arc<AppState>,
    device: [u8; 32],
    grant: CancellationToken,
    connection: Arc<Connection>,
    tasks: TaskTracker,
) -> BoxFuture<'static, ()> {
    Box::pin(async move {
        let admission = grant.child_token();
        let _disconnect = admission.clone().drop_guard();
        let router = connected_routes(state, device, grant, admission.clone());
        while let Ok(stream) = connection.accept_stream().await {
            let end = admission.clone();
            let router = router.clone();
            tasks.spawn(async move {
                tokio::select! {
                    biased;
                    () = end.cancelled() => {}
                    _ = tokio::time::timeout(Duration::from_secs(12), upgrade(stream, router)) => {}
                }
            });
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::test_support::{app_state_for_sockets, PATIENCE};

    #[tokio::test]
    async fn a_control_upgrade_delivers_the_greeting_on_the_same_stream() {
        use futures_util::StreamExt;

        let (state, _dir) = app_state_for_sockets("direct-upgrade");
        let (client, server) = tokio::io::duplex(4096);
        let router = routes(state, CancellationToken::new());
        let task = tokio::spawn(upgrade(server, router));
        tokio::time::timeout(PATIENCE, async {
            let (mut socket, _) =
                tokio_tungstenite::client_async("ws://localhost/ws/control", client)
                    .await
                    .unwrap();
            task.await.unwrap();
            let greeting = socket.next().await.unwrap().unwrap();
            let hello: serde_json::Value =
                serde_json::from_str(greeting.to_text().unwrap()).unwrap();
            assert_eq!(hello["type"], "hello");
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn a_refusal_closes_the_stream_before_a_pipelined_request() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let (state, _dir) = app_state_for_sockets("direct-refusal");
        let (mut client, server) = tokio::io::duplex(4096);
        let router = routes(state, CancellationToken::new());
        let task = tokio::spawn(upgrade(server, router));
        tokio::time::timeout(PATIENCE, async {
            client
                .write_all(
                    b"GET /ws/control?key=dummy HTTP/1.1\r\nHost: localhost\r\n\r\n\
                      GET /ws/control HTTP/1.1\r\nHost: localhost\r\n\r\n",
                )
                .await
                .unwrap();
            let mut reply = String::new();
            client.read_to_string(&mut reply).await.unwrap();
            task.await.unwrap();
            assert!(reply.starts_with("HTTP/1.1 403 Forbidden\r\n"));
            assert!(reply.to_ascii_lowercase().contains("connection: close\r\n"));
            assert_eq!(reply.matches("HTTP/1.1 ").count(), 1);
        })
        .await
        .unwrap();
    }

    #[test]
    fn only_raw_application_upgrades_are_routable() {
        for (path, expected) in [
            ("/ws/control", true),
            ("/ws/term/a-__4?history=33", true),
            ("/ws/control?key=secret", false),
            ("/ws/term/a?%6bey=x", false),
            ("/ws/term/a%2Fb", false),
            ("/shutdown", false),
            ("/ws/control?_method=POST", false),
            ("http://localhost/ws/control", false),
        ] {
            let request = Request::builder()
                .uri(path)
                .header("host", "localhost")
                .body(axum::body::Body::empty())
                .unwrap();
            assert_eq!(allowed(&request), expected);
        }
        for (name, value) in [
            ("origin", "https://other.invalid"),
            ("x-http-method-override", "POST"),
            ("authorization", "bearer x"),
            ("cookie", "key=x"),
        ] {
            let request = Request::builder()
                .uri("/ws/control")
                .header("host", "localhost")
                .header(name, value)
                .body(axum::body::Body::empty())
                .unwrap();
            assert!(!allowed(&request));
        }
    }
}
