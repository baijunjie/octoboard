//! The daemon's outbound HTTP: one GET of a short text answer, used for the npm registry's version
//! and for the OpenCode Go usage request, and any request whose answer the caller reads itself
//! ([`exchange`]), used for a connector's OAuth sign-in and the requests forwarded to its server
//! (`crate::extensions::oauth`). It goes through the proxy the user's shell environment
//! names (`env_shell::proxy_for_url`), trusts the system's certificate store and is bounded in
//! time and size. The self-updater keeps its own fetcher for the release download
//! (`self_update/fetch.rs`).

use std::io::Read;
use std::time::Duration;

/// How a request is made.
pub struct Get<'a> {
    pub timeout: Duration,
    /// The most of the answer's body that is read; a longer one is an error.
    pub body_limit: u64,
    /// Whether an `http://` address, a redirect's included, is refused. Off only for a test's
    /// server on the loopback.
    pub https_only: bool,
    /// Whether a redirect is followed; off for a request that carries a credential.
    pub follow_redirects: bool,
    /// Whether a status of 400 or more is an error rather than an answer to read.
    pub status_is_error: bool,
    pub headers: &'a [(&'a str, &'a str)],
}

/// What was answered.
#[derive(Debug, PartialEq, Eq)]
pub struct Reply {
    pub status: u16,
    pub body: String,
}

/// The answer to a GET of `url` through `proxy`. The error is the transport's own, which carries no
/// request header.
pub fn get_text(url: &str, proxy: Option<ureq::Proxy>, request: &Get<'_>) -> Result<Reply, String> {
    let mut builder = ureq::Agent::config_builder()
        .timeout_global(Some(request.timeout))
        .https_only(request.https_only)
        .http_status_as_error(request.status_is_error)
        .proxy(proxy)
        .tls_config(
            ureq::tls::TlsConfig::builder()
                .root_certs(ureq::tls::RootCerts::PlatformVerifier)
                .build(),
        );
    if !request.follow_redirects {
        builder = builder.max_redirects(0);
    }
    let agent: ureq::Agent = builder.build().into();
    let mut get = agent.get(url);
    for (name, value) in request.headers {
        get = get.header(*name, *value);
    }
    let mut response = get.call().map_err(|err| err.to_string())?;
    let status = response.status().as_u16();
    let body = response
        .body_mut()
        .with_config()
        .limit(request.body_limit)
        .read_to_string()
        .map_err(|err| err.to_string())?;
    Ok(Reply { status, body })
}

/// A request whose answer the caller reads itself: no redirect is followed (each carries or asks
/// for a credential) and a status of 400 or more is an answer, not an error.
pub struct Request<'a> {
    /// `GET`, `POST` or `DELETE`.
    pub method: &'a str,
    /// The bound on the whole exchange, the reading of the answer included.
    pub timeout: Duration,
    /// Whether an `http://` address is refused. Off only for a test's server on the loopback.
    pub https_only: bool,
    pub headers: &'a [(&'a str, &'a str)],
    /// The body sent with a `POST`.
    pub body: &'a [u8],
}

/// The status and headers of an answer, beside its body, which [`exchange`] hands its reader.
pub struct Head<'a> {
    pub status: u16,
    headers: &'a ureq::http::HeaderMap,
}

impl Head<'_> {
    /// The value of the header `name`, where it is there and is text.
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).and_then(|value| value.to_str().ok())
    }
}

/// How a transport failure came about, for a caller that tells them apart.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransportKind {
    /// The exchange ran out of its time.
    TimedOut,
    /// The server could not be reached or the connection broke: the name did not resolve, the
    /// connection was refused or lost, or the secure channel could not be set up.
    Unreachable,
    /// Anything else (a request that could not be built, a protocol error, an answer over the
    /// limit).
    Other,
}

/// A failure of the transport, with the text the library gave it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TransportError {
    pub kind: TransportKind,
    pub text: String,
}

impl TransportError {
    fn of(err: ureq::Error) -> Self {
        let kind = match &err {
            ureq::Error::Timeout(_) => TransportKind::TimedOut,
            ureq::Error::Io(io) => Self::kind_of_io(io),
            ureq::Error::HostNotFound
            | ureq::Error::ConnectionFailed
            | ureq::Error::Tls(_)
            | ureq::Error::Rustls(_) => TransportKind::Unreachable,
            _ => TransportKind::Other,
        };
        Self {
            kind,
            text: err.to_string(),
        }
    }

    /// A failure to read the body of an answer: a server that answered is not one that cannot
    /// be reached, so only running out of time is told apart.
    pub fn of_read(err: &std::io::Error) -> Self {
        let kind = match Self::kind_of_io(err) {
            TransportKind::TimedOut => TransportKind::TimedOut,
            _ => TransportKind::Other,
        };
        Self {
            kind,
            text: err.to_string(),
        }
    }

    fn kind_of_io(err: &std::io::Error) -> TransportKind {
        use std::io::ErrorKind::{
            BrokenPipe, ConnectionAborted, ConnectionRefused, ConnectionReset, NotConnected,
            TimedOut, UnexpectedEof, WouldBlock,
        };
        match err.kind() {
            TimedOut | WouldBlock => TransportKind::TimedOut,
            ConnectionRefused | ConnectionReset | ConnectionAborted | NotConnected | BrokenPipe
            | UnexpectedEof => TransportKind::Unreachable,
            _ => TransportKind::Other,
        }
    }
}

/// Why an [`exchange_typed`] did not end in what its reader made of the answer: the transport's
/// failure, or the reader's own.
#[derive(Debug, PartialEq, Eq)]
pub enum ExchangeError<E> {
    Transport(TransportError),
    Reader(E),
}

/// Sends `request` to `url` through `proxy`, and answers what `read` makes of the answer's head and
/// at most `body_limit` bytes of its body, read as it arrives. The error is the transport's own,
/// which carries no request header, or `read`'s.
pub fn exchange<T>(
    url: &str,
    proxy: Option<ureq::Proxy>,
    request: &Request<'_>,
    body_limit: u64,
    read: impl FnOnce(&Head<'_>, &mut dyn Read) -> Result<T, String>,
) -> Result<T, String> {
    exchange_typed(url, proxy, request, body_limit, read).map_err(|err| match err {
        ExchangeError::Transport(failure) => failure.text,
        ExchangeError::Reader(text) => text,
    })
}

/// [`exchange`] for a caller that tells a transport failure of one kind from another, and has its
/// reader fail with an error of its own.
pub fn exchange_typed<T, E>(
    url: &str,
    proxy: Option<ureq::Proxy>,
    request: &Request<'_>,
    body_limit: u64,
    read: impl FnOnce(&Head<'_>, &mut dyn Read) -> Result<T, E>,
) -> Result<T, ExchangeError<E>> {
    let other = |text: String| {
        ExchangeError::Transport(TransportError {
            kind: TransportKind::Other,
            text,
        })
    };
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(request.timeout))
        .https_only(request.https_only)
        .http_status_as_error(false)
        .max_redirects(0)
        .proxy(proxy)
        .tls_config(
            ureq::tls::TlsConfig::builder()
                .root_certs(ureq::tls::RootCerts::PlatformVerifier)
                .build(),
        )
        .build()
        .into();
    let mut builder = ureq::http::Request::builder()
        .method(request.method)
        .uri(url);
    for (name, value) in request.headers {
        builder = builder.header(*name, *value);
    }
    let built = builder
        .body(request.body.to_vec())
        .map_err(|err| other(err.to_string()))?;
    let response = agent
        .run(built)
        .map_err(|err| ExchangeError::Transport(TransportError::of(err)))?;
    let (parts, mut body) = response.into_parts();
    let head = Head {
        status: parts.status.as_u16(),
        headers: &parts.headers,
    };
    let mut reader = body.with_config().limit(body_limit).reader();
    read(&head, &mut reader).map_err(ExchangeError::Reader)
}
