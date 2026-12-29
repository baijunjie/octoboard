//! One HTTP/1 upgrade per stream. There is no key substitution or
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
        .route("/loopback/:family/:port", get(super::loopback::open))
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

    async fn loopback_upgrade(
        router: Router,
        port: u16,
    ) -> tokio::io::BufReader<tokio::io::DuplexStream> {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

        let (mut client, server) = tokio::io::duplex(4096);
        let task = tokio::spawn(upgrade(server, router));
        client
            .write_all(
                format!(
                    "GET /loopback/4/{port} HTTP/1.1\r\nHost: localhost\r\n\
                     Connection: Upgrade\r\nUpgrade: octoboard-loopback-v1\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        let mut client = BufReader::new(client);
        let mut response = String::new();
        loop {
            let mut line = String::new();
            assert_ne!(client.read_line(&mut line).await.unwrap(), 0);
            response.push_str(&line);
            if line == "\r\n" {
                break;
            }
        }
        assert!(
            response.starts_with("HTTP/1.1 101 Switching Protocols\r\n"),
            "{response}"
        );
        assert!(response
            .to_ascii_lowercase()
            .contains("upgrade: octoboard-loopback-v1\r\n"));
        task.await.unwrap();
        client
    }

    #[tokio::test]
    async fn paired_stream_carries_a_reply_after_the_client_half_closes() {
        use crate::test_support::port_probe::accepted_past_probes;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let (state, _dir) = app_state_for_sockets("direct-loopback");
        let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        tokio::time::timeout(PATIENCE, async {
            let mut client = loopback_upgrade(
                routes(state, CancellationToken::new()),
                listener.local_addr().unwrap().port(),
            )
            .await;
            client.write_all(b"preview request").await.unwrap();
            client.shutdown().await.unwrap();

            let mut service = accepted_past_probes(&listener).await;
            let mut request = Vec::new();
            service.read_to_end(&mut request).await.unwrap();
            assert_eq!(request, b"preview request");
            service.write_all(b"preview reply").await.unwrap();
            service.shutdown().await.unwrap();

            let mut response = Vec::new();
            client.read_to_end(&mut response).await.unwrap();
            assert_eq!(response, b"preview reply");
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn revocation_closes_both_ends_of_an_established_forward() {
        use crate::test_support::port_probe::accepted_past_probes;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let (state, _dir) = app_state_for_sockets("direct-loopback-revoked");
        let grant = CancellationToken::new();
        let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        tokio::time::timeout(PATIENCE, async {
            let router = connected_routes(state, [0; 32], grant.clone(), CancellationToken::new());
            let mut client = loopback_upgrade(router, listener.local_addr().unwrap().port()).await;
            client.write_all(b"ready").await.unwrap();
            let mut service = accepted_past_probes(&listener).await;
            let mut bytes = [0; 5];
            service.read_exact(&mut bytes).await.unwrap();
            assert_eq!(&bytes, b"ready");

            grant.cancel();
            assert_eq!(service.read(&mut bytes).await.unwrap(), 0);
            assert_eq!(client.read(&mut bytes).await.unwrap(), 0);
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn a_paired_forward_refuses_the_daemon_port() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let (state, _dir) = app_state_for_sockets("direct-loopback-protected-port");
        let port = state.port;
        let (mut client, server) = tokio::io::duplex(4096);
        let task = tokio::spawn(upgrade(server, routes(state, CancellationToken::new())));
        tokio::time::timeout(PATIENCE, async {
            client
                .write_all(
                    format!(
                        "GET /loopback/4/{port} HTTP/1.1\r\nHost: localhost\r\n\
                         Connection: Upgrade\r\nUpgrade: octoboard-loopback-v1\r\n\r\n"
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
            let mut reply = String::new();
            client.read_to_string(&mut reply).await.unwrap();
            assert!(reply.starts_with("HTTP/1.1 403 Forbidden\r\n"), "{reply}");
            task.await.unwrap();
        })
        .await
        .unwrap();
    }

    #[test]
    fn only_raw_application_upgrades_are_routable() {
        for (path, expected) in [
            ("/ws/control", true),
            ("/loopback/4/3000", true),
            ("/loopback/6/65535", true),
            ("/loopback/127.0.0.1/3000", false),
            ("/loopback/4/0", false),
            ("/loopback/4/65536", false),
            ("/loopback/4/%33%30%30%30", false),
            ("/loopback/4/03000", false),
            ("/loopback/4/3000?key=secret", false),
            ("http://localhost/loopback/4/3000", false),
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
