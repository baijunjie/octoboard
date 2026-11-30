//! The daemon's outbound HTTP: one GET of a short text answer, used for the npm registry's version
//! and for the OpenCode Go usage request. It goes through the proxy the user's shell environment
//! names (`env_shell::proxy_for_url`), trusts the system's certificate store and is bounded in
//! time and size. The self-updater keeps its own fetcher for the release download
//! (`self_update/fetch.rs`).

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
