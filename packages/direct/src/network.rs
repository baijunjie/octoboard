//! The rendezvous endpoint is always the inspected WSS origin. Issue the
//! upgrade directly to avoid redirects, cookies and logging signed headers.
use std::{
    net::SocketAddr,
    sync::Arc,
    time::{Duration, SystemTime},
};

use bytes::Bytes;
use futures_util::{future::BoxFuture, FutureExt, SinkExt, StreamExt};
use http_body_util::{BodyExt, Empty, Limited};
use hyper::{client::conn::http1, header, upgrade::Upgraded, Request, StatusCode};
use hyper_util::rt::TokioIo;
use rustls_platform_verifier::BuilderVerifierExt;
use serde::{Deserialize, Serialize};
use tokio::net::{lookup_host, TcpStream};
use tokio_rustls::TlsConnector;
use tokio_tungstenite::{
    tungstenite::{
        handshake::{client::generate_key, derive_accept_key},
        protocol::{Role, WebSocketConfig},
        Message,
    },
    WebSocketStream,
};

use crate::{wire::*, Error, Mailbox, Network, Result, Servers};

mod retry;
pub use retry::Rendezvous;
use retry::Scope;

impl Rendezvous {
    async fn dial(
        &self,
        scope: &Scope,
        operation: impl std::future::Future<Output = Result<Box<dyn Mailbox>>>,
    ) -> Result<Box<dyn Mailbox>> {
        self.allowed(scope)?;
        let result = crate::signal::bounded(
            crate::clock::Instant::now() + Duration::from_secs(10),
            &crate::CancellationToken::new(),
            operation,
        )
        .await;
        if let Err(e) = &result {
            if self.allowed(scope).is_ok() {
                let reason = if matches!(e, Error::Invalid | Error::Incompatible | Error::Closed) {
                    Error::Discovery
                } else {
                    *e
                };
                self.defer(scope, reason, Duration::ZERO);
            }
        }
        result
    }

    async fn upgrade(&self, scope: &Scope, authorization: String) -> Result<Box<dyn Mailbox>> {
        let origin = scope.origin.as_str();
        let (host, port) = validate_origin(origin)?;
        let server = rustls::pki_types::ServerName::try_from(host.to_string())
            .map_err(|_| Error::Invalid)?;
        let config = rustls::ClientConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .map_err(|_| Error::Internal)?
        .with_platform_verifier()
        .map_err(|_| Error::Discovery)?
        .with_no_client_auth();
        let tcp = TcpStream::connect((host, port)).await.map_err(|e| {
            if e.kind() == std::io::ErrorKind::PermissionDenied {
                Error::Permission
            } else {
                Error::Discovery
            }
        })?;
        let tls = TlsConnector::from(Arc::new(config))
            .connect(server, tcp)
            .await
            .map_err(|_| Error::Discovery)?;
        self.handshake(scope, authorization, tls).await
    }

    #[cfg(all(test, feature = "worker-probe"))]
    pub async fn local_worker(
        &self,
        origin: &str,
        computer: [u8; 32],
        authorization: String,
        root: rustls::pki_types::CertificateDer<'static>,
    ) -> Result<Box<dyn Mailbox>> {
        let (host, port) = validate_origin(origin)?;
        require(host == "direct.test" && port >= 1024)?;
        let scope = Scope::target(origin, computer);
        self.dial(&scope, async {
            let provider = Arc::new(rustls::crypto::ring::default_provider());
            let verifier =
                rustls_platform_verifier::Verifier::new_with_extra_roots([root], provider.clone())
                    .map_err(|_| Error::Identity)?;
            let cfg = rustls::ClientConfig::builder_with_provider(provider)
                .with_safe_default_protocol_versions()
                .map_err(|_| Error::Internal)?
                .dangerous()
                .with_custom_certificate_verifier(Arc::new(verifier))
                .with_no_client_auth();
            let tcp = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port))
                .await
                .map_err(|_| Error::Discovery)?;
            let tls = TlsConnector::from(Arc::new(cfg))
                .connect("direct.test".try_into().unwrap(), tcp)
                .await
                .map_err(|_| Error::Identity)?;
            self.handshake(&scope, authorization, tls).await
        })
        .await
    }
    async fn handshake<T>(
        &self,
        scope: &Scope,
        authorization: String,
        io: T,
    ) -> Result<Box<dyn Mailbox>>
    where
        T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
    {
        let origin = &scope.origin;
        let (mut sender, connection) = http1::Builder::new()
            .max_buf_size(16 * 1024)
            .handshake(TokioIo::new(io))
            .await
            .map_err(|_| Error::Discovery)?;
        let task = tokio::spawn(connection.with_upgrades());
        // Dropping a dial at any point in the upgrade must also drop its socket.
        struct Driver(tokio::task::JoinHandle<std::result::Result<(), hyper::Error>>);
        impl Drop for Driver {
            fn drop(&mut self) {
                self.0.abort();
            }
        }
        let _driver = Driver(task);
        let challenge = generate_key();
        let mut auth = header::HeaderValue::from_str(&authorization).map_err(|_| Error::Invalid)?;
        auth.set_sensitive(true);
        let request = Request::get("/v1")
            .header(header::HOST, &origin[6..])
            .header(header::AUTHORIZATION, auth)
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header(header::SEC_WEBSOCKET_VERSION, "13")
            .header(header::SEC_WEBSOCKET_KEY, &challenge)
            .body(Empty::<Bytes>::new())
            .map_err(|_| Error::Invalid)?;
        let response = sender
            .send_request(request)
            .await
            .map_err(|_| Error::Discovery)?;
        if response.status() != StatusCode::SWITCHING_PROTOCOLS {
            let delay = response
                .headers()
                .get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .and_then(retry_after)
                .unwrap_or_default();
            let fallback = if response.status() == StatusCode::TOO_MANY_REQUESTS {
                Error::Limit
            } else {
                Error::Discovery
            };
            if !delay.is_zero() || matches!(response.status().as_u16(), 429 | 503) {
                self.defer(scope, fallback, delay);
            }
            if !matches!(
                response.status().as_u16(),
                400 | 401 | 403 | 409 | 429 | 503
            ) {
                return Err(fallback);
            }
            let failure = Limited::new(response.into_body(), 128)
                .collect()
                .await
                .ok()
                .and_then(|b| refusal(&b.to_bytes()));
            let error = failure.as_ref().map_or(fallback, |f| f.error);
            if failure.is_some_and(|f| f.limited) && !delay.is_zero() {
                self.limited(scope, delay);
            } else if error != fallback || (delay.is_zero() && self.allowed(scope).is_ok()) {
                self.defer(scope, error, delay);
            }
            return Err(error);
        }
        let h = response.headers();
        let matches = |name: header::HeaderName, value: &str| {
            h.get_all(&name).iter().count() == 1
                && h.get(name)
                    .is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(value.as_bytes()))
        };
        require(
            matches(header::UPGRADE, "websocket")
                && matches(header::CONNECTION, "upgrade")
                && h.get_all(header::SEC_WEBSOCKET_ACCEPT).iter().count() == 1
                && h.get(header::SEC_WEBSOCKET_ACCEPT)
                    .is_some_and(|v| v == derive_accept_key(challenge.as_bytes()).as_str())
                && !h.contains_key(header::SEC_WEBSOCKET_EXTENSIONS)
                && !h.contains_key(header::SEC_WEBSOCKET_PROTOCOL),
        )?;
        let lan = matches(header::HeaderName::from_static("direct-lan"), "1");
        let io = hyper::upgrade::on(response)
            .await
            .map_err(|_| Error::Discovery)?;
        let config = WebSocketConfig {
            max_message_size: Some(4096),
            max_frame_size: Some(4096),
            write_buffer_size: 0,
            max_write_buffer_size: 8192,
            ..Default::default()
        };
        let ws =
            WebSocketStream::from_raw_socket(TokioIo::new(io), Role::Client, Some(config)).await;
        Ok(Box::new(Socket {
            lan,
            ws,
            policy: self.clone(),
            scope: scope.clone(),
            replaced: false,
            registered: true,
            confirmed: false,
            pong: None,
            busy: None,
            deadline: None,
        }))
    }
}

fn retry_after(value: &str) -> Option<Duration> {
    const MAX: Duration = Duration::from_secs(25 * 3600);
    if !value.is_empty() && value.bytes().all(|b| b.is_ascii_digit()) {
        return Some(Duration::from_secs(value.parse().unwrap_or(u64::MAX)).min(MAX));
    }
    Some(
        httpdate::parse_http_date(value)
            .ok()?
            .duration_since(SystemTime::now())
            .unwrap_or_default()
            .min(MAX),
    )
}

impl Network for Rendezvous {
    fn local_discovery(&self) -> bool {
        true
    }

    fn reopened(&self, origin: &str, computer: [u8; 32]) {
        self.resume(origin, computer);
    }

    fn retry_in(&self, origin: &str, computer: [u8; 32]) -> Duration {
        self.remaining(origin, computer)
    }

    fn check_retry(&self, origin: &str, computer: [u8; 32]) -> Result<()> {
        self.allowed(&Scope::target(origin, computer))
    }

    fn registration_timeout(&self, origin: &str, computer: [u8; 32]) {
        if self.remaining(origin, computer).is_zero() {
            self.defer(
                &Scope::target(origin, computer),
                Error::TimedOut,
                Duration::ZERO,
            );
        }
    }

    fn connect<'a>(
        &'a self,
        origin: &'a str,
        computer: [u8; 32],
        authorization: String,
    ) -> BoxFuture<'a, Result<Box<dyn Mailbox>>> {
        Box::pin(async move {
            let scope = Scope::target(origin, computer);
            self.dial(&scope, self.upgrade(&scope, authorization)).await
        })
    }
    fn servers(&self) -> BoxFuture<'_, Result<Servers>> {
        Box::pin(async {
            let mut servers = Servers::default();
            for addr in lookup_host(("stun.cloudflare.com", 3478))
                .await
                .map_err(|_| Error::Unreachable)?
            {
                if !crate::stun::valid(addr) {
                    continue;
                }
                match addr {
                    SocketAddr::V4(v4) if servers.ipv4.is_none() => servers.ipv4 = Some(v4),
                    SocketAddr::V6(v6) if servers.ipv6.is_none() => servers.ipv6 = Some(v6),
                    _ => {}
                }
            }
            Ok(servers)
        })
    }
}

struct Refused {
    error: Error,
    busy: bool,
    limited: bool,
}

fn refusal(bytes: &[u8]) -> Option<Refused> {
    #[derive(Serialize, Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Refusal {
        error: String,
        v: u16,
    }
    let r: Refusal = record(bytes, 128).ok()?;
    let error = if r.v != 1 {
        Error::Incompatible
    } else {
        match r.error.as_str() {
            "invalid" | "replay" => Error::Invalid,
            "expired" => Error::Expired,
            "busy" | "limited" => Error::Limit,
            "offline" => Error::Discovery,
            "disabled" => Error::Disabled,
            "incompatible" => Error::Incompatible,
            _ => Error::Invalid,
        }
    };
    Some(Refused {
        error,
        busy: r.v == 1 && r.error == "busy",
        limited: r.v == 1 && r.error == "limited",
    })
}

struct Socket {
    lan: bool,
    ws: WebSocketStream<TokioIo<Upgraded>>,
    policy: Rendezvous,
    scope: Scope,
    replaced: bool,
    registered: bool,
    confirmed: bool,
    pong: Option<(Vec<u8>, crate::clock::Instant)>,
    busy: Option<crate::clock::Instant>,
    deadline: Option<crate::clock::Instant>,
}

impl Socket {
    // A 101 response alone can be followed by an immediate disconnect.
    // Only the first sign of a working registration resets the shared retry
    // counter. Later pongs must leave another room's failures alone.
    fn confirm(&mut self) {
        if !self.confirmed && self.deadline.is_none() {
            self.confirmed = true;
            self.policy.success(&self.scope);
        }
    }

    fn failed(&mut self) -> Error {
        self.registered = false;
        self.policy
            .defer(&self.scope, Error::Discovery, Duration::ZERO);
        Error::Discovery
    }

    async fn transmit(&mut self, message: Message) -> Result<()> {
        if !matches!(
            tokio::time::timeout(Duration::from_secs(10), self.ws.send(message)).await,
            Ok(Ok(()))
        ) {
            return Err(self.failed());
        }
        Ok(())
    }

    // Keep the deadline on the socket. A successful QUIC path can end the
    // current receive between the busy record and its replacement close.
    async fn finish_busy(&mut self, end: crate::clock::Instant) -> Result<String> {
        let close = tokio::select! {
            biased;
            _ = crate::clock::sleep_until(end) => None,
            result = self.frame() => result.ok(),
        };
        self.busy = None;
        self.registered = false;
        self.replaced = matches!(close, Some(Message::Close(Some(c))) if u16::from(c.code) == 1008 && c.reason == "Registration replaced");
        if !self.replaced {
            self.policy.defer(&self.scope, Error::Limit, Duration::ZERO);
        }
        Err(Error::Limit)
    }

    async fn frame(&mut self) -> Result<Message> {
        use crate::clock::{sleep_until, Instant};
        let interval = Duration::from_secs(30);
        loop {
            let deadline = self
                .pong
                .as_ref()
                .map_or_else(|| Instant::now() + interval, |p| p.1);
            tokio::select! {
                biased;
                _ = sleep_until(deadline) => {
                    if self.pong.is_some() {return Err(self.failed());}
                    let token = fresh()?[..8].to_vec();
                    self.transmit(Message::Ping(token.clone())).await?;
                    self.pong = Some((token,Instant::now()+interval));
                }
                incoming = self.ws.next() => match incoming {
                    Some(Ok(Message::Ping(_))) => {
                        if !matches!(tokio::time::timeout(Duration::from_secs(10),self.ws.flush()).await,Ok(Ok(()))) { return Err(self.failed()); }
                    }
                    Some(Ok(Message::Pong(bytes))) => {
                        if self.pong.as_ref().is_some_and(|p| p.0 == bytes) {
                            self.pong = None;
                            self.confirm();
                        }
                    }
                    Some(Ok(frame)) => return Ok(frame),
                    _ => return Err(self.failed()),
                }
            }
        }
    }
}

impl Drop for Socket {
    fn drop(&mut self) {
        // The total deadline can drop the receive future before the WebSocket
        // itself has returned an error. A user cancellation is not a failure.
        if self.registered
            && self
                .deadline
                .is_some_and(|end| crate::clock::Instant::now() >= end)
        {
            self.policy
                .defer(&self.scope, Error::TimedOut, Duration::ZERO);
        }
    }
}

impl Mailbox for Socket {
    fn supports_lan(&self) -> bool {
        self.lan
    }

    fn valid_offer(&mut self) {
        self.confirm();
    }

    fn expect_proof_by(&mut self, deadline: crate::clock::Instant) {
        self.deadline = Some(deadline);
    }

    fn registered(&self) -> bool {
        self.registered
    }

    fn replaced(&self) -> bool {
        self.replaced
    }

    fn send(&mut self, text: String) -> BoxFuture<'_, Result<()>> {
        Box::pin(async move {
            require(text.len() <= 4096)?;
            self.transmit(Message::Text(text)).await
        })
    }

    fn receive(&mut self) -> BoxFuture<'_, Result<String>> {
        Box::pin(async move {
            if let Some(end) = self.busy {
                return self.finish_busy(end).await;
            }
            if !self.registered {
                return Err(Error::Discovery);
            }
            let text = match self.frame().await? {
                Message::Text(text) => text,
                Message::Close(_) => return Err(self.failed()),
                _ => {
                    self.failed();
                    return Err(Error::Invalid);
                }
            };
            let Some(failure) = refusal(text.as_bytes()) else {
                return Ok(text);
            };
            if failure.busy {
                let end = crate::clock::Instant::now() + Duration::from_secs(1);
                self.busy = Some(end);
                return self.finish_busy(end).await;
            }
            self.registered = false;
            let reason = if matches!(failure.error, Error::Disabled | Error::Limit) {
                failure.error
            } else {
                Error::Discovery
            };
            self.policy.defer(&self.scope, reason, Duration::ZERO);
            Err(failure.error)
        })
    }
    fn complete(&mut self) -> BoxFuture<'_, Result<()>> {
        Box::pin(async move {
            // Do not require the service to remain online after both proofs.
            if let Some(Some(Ok(Message::Text(_) | Message::Binary(_)))) =
                self.ws.next().now_or_never()
            {
                self.failed();
                return Err(Error::Invalid);
            }
            self.deadline = None;
            self.policy.success(&self.scope);
            Ok(())
        })
    }
}

#[cfg(test)]
mod upgrade_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_discovery_refusal_can_revoke_a_grant() {
        for (name, expected) in [
            ("invalid", Error::Invalid),
            ("revoked", Error::Invalid),
            ("replay", Error::Invalid),
            ("expired", Error::Expired),
            ("offline", Error::Discovery),
            ("busy", Error::Limit),
            ("limited", Error::Limit),
            ("disabled", Error::Disabled),
            ("incompatible", Error::Incompatible),
        ] {
            let bytes = format!(r#"{{"v":1,"error":"{name}"}}"#);
            assert_eq!(refusal(bytes.as_bytes()).map(|f| f.error), Some(expected));
        }
        assert!(refusal(br#"{"v":1,"error":"disabled","error":"offline"}"#).is_none());
    }
}
