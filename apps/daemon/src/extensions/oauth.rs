//! Octoboard as the OAuth client of a connector's remote server, as the MCP specification's
//! authorization section has it: finding the server's authorization server ([`discover`]),
//! registering a client where the connector names none ([`register`]), the address of the browser
//! sign-in with PKCE ([`SignIn::authorization_url`]), and the token requests that end a sign-in
//! and refresh its token ([`exchange_code`], [`refresh`]). [`forward`] sends a session's MCP
//! messages to the server with the token.
//!
//! What a sign-in holds ([`Grant`]: the tokens, the client and the token endpoint) is kept whole in
//! one item of the system's credential store or secrets file (`crate::extensions::secrets`), under
//! a reference the store's `connector_sign_ins` row names. Every function here blocks on the
//! network: a request runs it on a blocking thread.
//!
//! An endpoint is reached over `https`, or over `http` only at a loopback address, so that no
//! token or code crosses the network in the clear.

pub mod forward;
pub mod live;

use std::collections::HashMap;
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::Digest;

use crate::http_client::{exchange, Request};
use crate::text::percent_encode;

/// The bound on one request of a sign-in or a refresh.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// The most of an answer to a sign-in's request that is read.
const ANSWER_LIMIT: u64 = 256 * 1024;
/// How long before its stated end a token is refreshed, so that a request it is sent with does
/// not arrive after it ran out.
pub const REFRESH_MARGIN_MILLIS: i64 = 60_000;

/// What a sign-in holds, kept whole in the credential store or secrets file: the tokens, when the
/// access token runs out, and what refreshing it takes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Grant {
    pub access_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    /// When the access token runs out, in milliseconds since the epoch; absent where the server
    /// did not say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
    pub token_endpoint: String,
    pub client: Client,
    /// The server's canonical URL, sent as the token's `resource`.
    pub resource: String,
    /// For a plugin's MCP server, the address its URL settled to when the user signed in, to which
    /// the tokens are sent and to no other; absent for a connector's, whose URL is its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
}

impl Grant {
    /// Whether the access token runs out within [`REFRESH_MARGIN_MILLIS`] of `now`.
    pub fn runs_out(&self, now: i64) -> bool {
        self.expires_at
            .is_some_and(|expires_at| expires_at - REFRESH_MARGIN_MILLIS <= now)
    }
}

/// The client a sign-in signs in as: the connector's own, or one registered for the sign-in.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Client {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secret: Option<String>,
    /// Whether the secret goes in the token request's form (`client_secret_post`) rather than in
    /// its `Authorization` header (`client_secret_basic`).
    #[serde(default)]
    pub secret_in_form: bool,
}

/// What [`discover`] found of the server's authorization server.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Endpoints {
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub registration_endpoint: Option<String>,
    /// Whether the token endpoint takes a client secret in its form only.
    pub secret_in_form: bool,
    /// The server's canonical URL, sent as `resource`.
    pub resource: String,
    /// The scopes to ask for, separated by spaces; absent to ask for none by name.
    pub scope: Option<String>,
}

/// The key under which the daemon's memory (`live::Live`) holds the sign-in of a connector (its
/// package id) or of a plugin's MCP server (the plugin's package id, `/` and the server's name:
/// neither a package id nor a server's name holds a `/`).
pub fn target_key(id: &str, server: Option<&str>) -> String {
    match server {
        Some(server) => format!("{id}/{server}"),
        None => id.to_string(),
    }
}

/// The environment a sign-in's and a forwarding's requests go through a proxy by, and a header of
/// the `env` kind is expanded from: the one a launch gets. A test build uses none, so no test
/// starts a login shell or goes through the user's proxy.
pub fn network_env() -> HashMap<String, String> {
    #[cfg(test)]
    return HashMap::new();
    #[cfg(not(test))]
    return crate::env_shell::launch_env().vars;
}

/// [`network_env`] for a forwarding, which runs per message: the last capture of the login shell,
/// however old, never a fresh one, and none (no proxy) where nothing was captured yet.
pub fn forwarding_env() -> HashMap<String, String> {
    #[cfg(test)]
    return HashMap::new();
    #[cfg(not(test))]
    return crate::env_shell::last_captured().unwrap_or_default();
}

/// The environment the sign-in's requests go through a proxy by.
pub struct Net<'a> {
    pub env: &'a HashMap<String, String>,
    /// The whole preparation budget, where a login is waiting for the browser to open.
    pub deadline: Option<tokio::time::Instant>,
}

impl Net<'_> {
    fn send<T>(
        &self,
        url: &str,
        request: &Request<'_>,
        read: impl FnOnce(u16, Option<&str>, &[u8]) -> Result<T, String>,
    ) -> Result<T, String> {
        check_endpoint(url)?;
        let proxy = crate::env_shell::proxy_for_url(self.env, url)?;
        let timeout = match self.deadline {
            Some(deadline) => {
                let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
                if remaining.is_zero() {
                    return Err("preparing the sign-in timed out".to_string());
                }
                remaining.min(request.timeout)
            }
            None => request.timeout,
        };
        let request = Request {
            timeout,
            ..*request
        };
        exchange(url, proxy, &request, ANSWER_LIMIT, |head, body| {
            let mut bytes = Vec::new();
            body.read_to_end(&mut bytes)
                .map_err(|err| format!("{url} could not be read: {err}"))?;
            read(head.status, head.header("www-authenticate"), &bytes)
        })
    }

    /// The JSON object `url` answers a GET with; `None` for any answer that is not one.
    fn get_json(&self, url: &str) -> Option<serde_json::Map<String, Value>> {
        let request = Request {
            method: "GET",
            timeout: REQUEST_TIMEOUT,
            https_only: false,
            headers: &[("Accept", "application/json")],
            body: &[],
        };
        self.send(url, &request, |status, _, body| {
            if !(200..300).contains(&status) {
                return Err(String::new());
            }
            match serde_json::from_slice(body) {
                Ok(Value::Object(object)) => Ok(object),
                _ => Err(String::new()),
            }
        })
        .ok()
    }
}

/// Refused where `url` is no `https` address, or an `http` one at a loopback address.
pub fn check_endpoint(url: &str) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("https://") {
        return Ok(());
    }
    if lower.starts_with("http://") && is_loopback(host_of(url).unwrap_or_default()) {
        return Ok(());
    }
    Err(format!(
        "{url} is not an https address, which an OAuth sign-in takes everywhere but at a loopback \
         address"
    ))
}

fn is_loopback(host: &str) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    host.eq_ignore_ascii_case("localhost")
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|address| address.is_loopback())
}

/// The host of an `http` or `https` URL, without its port.
fn host_of(url: &str) -> Option<&str> {
    let authority = authority_of(url)?;
    let authority = authority.rsplit('@').next()?;
    if let Some(rest) = authority.strip_prefix('[') {
        return rest.split(']').next();
    }
    authority.split(':').next()
}

fn authority_of(url: &str) -> Option<&str> {
    let rest = url.split_once("://")?.1;
    rest.split(['/', '?', '#']).next()
}

/// `(origin, path)` of an `http` or `https` URL: the scheme and authority, and the path without
/// a query, a fragment or a trailing `/` (empty for the root).
pub fn origin_and_path(url: &str) -> Option<(String, String)> {
    let (scheme, rest) = url.split_once("://")?;
    let authority = rest.split(['/', '?', '#']).next()?;
    let after = &rest[authority.len()..];
    let path = after.split(['?', '#']).next().unwrap_or_default();
    Some((
        format!(
            "{}://{}",
            scheme.to_ascii_lowercase(),
            authority.to_ascii_lowercase()
        ),
        path.trim_end_matches('/').to_string(),
    ))
}

/// The server's canonical URL, which a token is asked for (`resource`): its origin in lower case
/// and its path, without a query, a fragment or a trailing `/`.
pub fn canonical_resource(server_url: &str) -> String {
    match origin_and_path(server_url) {
        Some((origin, path)) => format!("{origin}{path}"),
        None => server_url.to_string(),
    }
}

/// Finds the authorization server of the MCP server at `server_url`: its protected resource
/// metadata, from the address a `401` to an unauthenticated request names or else the well-known
/// addresses (RFC 9728), then the authorization server's metadata (RFC 8414, or OpenID Connect
/// discovery). A server with no protected resource metadata is taken as its own authorization
/// server, and one whose metadata cannot be found as having `/authorize`, `/token` and `/register`
/// at its origin, as earlier versions of the specification have it.
pub fn discover(net: &Net<'_>, server_url: &str) -> Result<Endpoints, String> {
    check_endpoint(server_url)?;
    discover_endpoints(net, server_url, probe(net, server_url).as_deref(), false)
}

/// A default needs evidence of both a protected resource and a usable authorization server.
/// Never register a client or use the legacy guessed endpoints during this check.
pub fn requires_oauth(net: &Net<'_>, server_url: &str, challenge: Option<&str>) -> bool {
    discover_endpoints(net, server_url, challenge, true).is_ok()
}

fn discover_endpoints(
    net: &Net<'_>,
    server_url: &str,
    challenge: Option<&str>,
    detecting: bool,
) -> Result<Endpoints, String> {
    check_endpoint(server_url)?;
    let (origin, path) =
        origin_and_path(server_url).ok_or_else(|| format!("{server_url} is no URL"))?;
    if detecting
        && !challenge
            .and_then(|value| value.split_whitespace().next())
            .is_some_and(|scheme| scheme.eq_ignore_ascii_case("bearer"))
    {
        return Err("the server did not require a bearer token".into());
    }
    let mut metadata_urls = Vec::new();
    if let Some(url) = challenge.and_then(|header| auth_param(header, "resource_metadata")) {
        metadata_urls.push(url);
    }
    if !path.is_empty() {
        metadata_urls.push(format!(
            "{origin}/.well-known/oauth-protected-resource{path}"
        ));
    }
    metadata_urls.push(format!("{origin}/.well-known/oauth-protected-resource"));
    let resource_metadata = metadata_urls.iter().find_map(|url| net.get_json(url));
    let issuer = resource_metadata
        .as_ref()
        .and_then(|metadata| metadata.get("authorization_servers"))
        .and_then(Value::as_array)
        .and_then(|servers| servers.first())
        .and_then(Value::as_str)
        .map(str::to_string);
    let scope = challenge
        .and_then(|header| auth_param(header, "scope"))
        .or_else(|| {
            let scopes = resource_metadata
                .as_ref()?
                .get("scopes_supported")?
                .as_array()?
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>();
            (!scopes.is_empty()).then(|| scopes.join(" "))
        });
    let resource = resource_metadata
        .as_ref()
        .and_then(|metadata| metadata.get("resource"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| canonical_resource(server_url));
    let issuer = issuer.unwrap_or_else(|| origin.clone());
    let server_metadata = authorization_metadata_urls(&issuer)
        .iter()
        .find_map(|url| net.get_json(url));
    let endpoints = match server_metadata {
        Some(metadata) => {
            let text = |name: &str| {
                metadata
                    .get(name)
                    .and_then(Value::as_str)
                    .map(str::to_string)
            };
            let methods = metadata
                .get("token_endpoint_auth_methods_supported")
                .and_then(Value::as_array)
                .map(|methods| methods.iter().filter_map(Value::as_str).collect::<Vec<_>>())
                .unwrap_or_default();
            Endpoints {
                authorization_endpoint: text("authorization_endpoint").ok_or_else(|| {
                    format!("the authorization server {issuer} names no authorization endpoint")
                })?,
                token_endpoint: text("token_endpoint").ok_or_else(|| {
                    format!("the authorization server {issuer} names no token endpoint")
                })?,
                registration_endpoint: text("registration_endpoint"),
                secret_in_form: methods.contains(&"client_secret_post")
                    && !methods.contains(&"client_secret_basic"),
                resource,
                scope,
            }
        }
        None if !detecting && resource_metadata.is_none() => {
            let base = origin_and_path(&issuer)
                .map(|(origin, _)| origin)
                .unwrap_or(origin);
            Endpoints {
                authorization_endpoint: format!("{base}/authorize"),
                token_endpoint: format!("{base}/token"),
                registration_endpoint: Some(format!("{base}/register")),
                secret_in_form: false,
                resource,
                scope,
            }
        }
        None => {
            return Err(format!(
                "the metadata of the authorization server {issuer} could not be read"
            ))
        }
    };
    check_endpoint(&endpoints.authorization_endpoint)?;
    check_endpoint(&endpoints.token_endpoint)?;
    if let Some(registration) = &endpoints.registration_endpoint {
        check_endpoint(registration)?;
    }
    if detecting {
        for endpoint in [&endpoints.authorization_endpoint, &endpoints.token_endpoint] {
            if !endpoint
                .parse::<hyper::Uri>()
                .is_ok_and(|uri| uri.host().is_some())
            {
                return Err("invalid OAuth endpoint".into());
            }
        }
    }
    Ok(endpoints)
}

/// The `WWW-Authenticate` header of the server's answer to an unauthenticated `initialize`, where
/// it answers `401`.
fn probe(net: &Net<'_>, server_url: &str) -> Option<String> {
    let body = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 0,
        "method": "initialize",
        "params": {
            "protocolVersion": forward::PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": {"name": crate::APP_NAME, "version": env!("CARGO_PKG_VERSION")},
        },
    })
    .to_string();
    let request = Request {
        method: "POST",
        timeout: REQUEST_TIMEOUT,
        https_only: false,
        headers: &[
            ("Content-Type", "application/json"),
            ("Accept", "application/json, text/event-stream"),
        ],
        body: body.as_bytes(),
    };
    net.send(server_url, &request, |status, challenge, _| {
        Ok((status == 401)
            .then(|| challenge.map(str::to_string))
            .flatten())
    })
    .ok()
    .flatten()
}

/// Where the metadata of the authorization server `issuer` is looked for, in the order the
/// specification gives.
fn authorization_metadata_urls(issuer: &str) -> Vec<String> {
    let Some((origin, path)) = origin_and_path(issuer) else {
        return Vec::new();
    };
    if path.is_empty() {
        vec![
            format!("{origin}/.well-known/oauth-authorization-server"),
            format!("{origin}/.well-known/openid-configuration"),
        ]
    } else {
        vec![
            format!("{origin}/.well-known/oauth-authorization-server{path}"),
            format!("{origin}/.well-known/openid-configuration{path}"),
            format!("{origin}{path}/.well-known/openid-configuration"),
        ]
    }
}

/// The value of the parameter `name` of a `WWW-Authenticate` header's `Bearer` challenge.
pub fn auth_param(header: &str, name: &str) -> Option<String> {
    let mut rest = header.trim();
    if rest.len() >= 6 && rest[..6].eq_ignore_ascii_case("bearer") {
        rest = &rest[6..];
    }
    loop {
        rest = rest.trim_start_matches([' ', ',']);
        if rest.is_empty() {
            return None;
        }
        let (key, after) = rest.split_once('=')?;
        let after = after.trim_start();
        let (value, next) = if let Some(quoted) = after.strip_prefix('"') {
            let end = quoted.find('"')?;
            (&quoted[..end], &quoted[end + 1..])
        } else {
            let end = after.find(',').unwrap_or(after.len());
            (after[..end].trim(), &after[end..])
        };
        if key.trim().eq_ignore_ascii_case(name) {
            return Some(value.to_string());
        }
        rest = next;
    }
}

/// Registers a client for a sign-in that sends the browser back to `redirect_uri`, with dynamic
/// client registration (RFC 7591), as a public client.
pub fn register(
    net: &Net<'_>,
    endpoints: &Endpoints,
    redirect_uri: &str,
) -> Result<Client, String> {
    let Some(registration) = &endpoints.registration_endpoint else {
        return Err(
            "the server offers no dynamic client registration; enter the client id its operator \
             issued in the connector's settings"
                .to_string(),
        );
    };
    let body = serde_json::json!({
        "client_name": crate::APP_NAME,
        "redirect_uris": [redirect_uri],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    })
    .to_string();
    let request = Request {
        method: "POST",
        timeout: REQUEST_TIMEOUT,
        https_only: false,
        headers: &[
            ("Content-Type", "application/json"),
            ("Accept", "application/json"),
        ],
        body: body.as_bytes(),
    };
    net.send(registration, &request, |status, _, body| {
        let answer: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
        if !(200..300).contains(&status) {
            return Err(format!(
                "the server refused to register a client ({status}){}",
                oauth_error(&answer)
            ));
        }
        let id = answer
            .get("client_id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .ok_or("the server's client registration gave no client id")?;
        Ok(Client {
            id: id.to_string(),
            secret: answer
                .get("client_secret")
                .and_then(Value::as_str)
                .map(str::to_string),
            secret_in_form: endpoints.secret_in_form,
        })
    })
}

/// One browser sign-in under way: what its address carries and its token request needs.
pub struct SignIn {
    pub endpoints: Endpoints,
    pub client: Client,
    pub redirect_uri: String,
    /// The `state` the browser comes back with, which tells this sign-in's answer from any other.
    pub state: String,
    verifier: String,
}

impl SignIn {
    /// A sign-in as `client`, sending the browser back to `redirect_uri`, with a fresh `state` and
    /// PKCE verifier.
    pub fn new(endpoints: Endpoints, client: Client, redirect_uri: String) -> Self {
        let random = || uuid::Uuid::new_v4().simple().to_string();
        Self {
            endpoints,
            client,
            redirect_uri,
            state: random(),
            // 64 characters, all unreserved: within the 43 to 128 RFC 7636 asks for.
            verifier: format!("{}{}", random(), random()),
        }
    }

    /// The address of the sign-in page the browser opens: the authorization request with PKCE
    /// (`S256`) and the server as its `resource`.
    pub fn authorization_url(&self) -> String {
        let mut query = vec![
            ("response_type", "code".to_string()),
            ("client_id", self.client.id.clone()),
            ("redirect_uri", self.redirect_uri.clone()),
            ("state", self.state.clone()),
            ("code_challenge", challenge_of(&self.verifier)),
            ("code_challenge_method", "S256".to_string()),
            ("resource", self.endpoints.resource.clone()),
        ];
        if let Some(scope) = &self.endpoints.scope {
            query.push(("scope", scope.clone()));
        }
        let endpoint = &self.endpoints.authorization_endpoint;
        let separator = if endpoint.contains('?') { '&' } else { '?' };
        format!("{endpoint}{separator}{}", form(&query))
    }
}

/// The PKCE `S256` challenge of `verifier`.
pub fn challenge_of(verifier: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(verifier))
}

/// Ends `sign_in` with the `code` the browser came back with: the token request, which answers
/// the sign-in's grant.
pub fn exchange_code(
    net: &Net<'_>,
    sign_in: &SignIn,
    code: &str,
    now: i64,
) -> Result<Grant, String> {
    let fields = vec![
        ("grant_type", "authorization_code".to_string()),
        ("code", code.to_string()),
        ("redirect_uri", sign_in.redirect_uri.clone()),
        ("code_verifier", sign_in.verifier.clone()),
        ("resource", sign_in.endpoints.resource.clone()),
    ];
    let tokens = token_request(
        net,
        &sign_in.endpoints.token_endpoint,
        &sign_in.client,
        fields,
        now,
    )?;
    Ok(Grant {
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        expires_at: tokens.expires_at,
        token_endpoint: sign_in.endpoints.token_endpoint.clone(),
        client: sign_in.client.clone(),
        resource: sign_in.endpoints.resource.clone(),
        address: None,
    })
}

/// `grant` with its access token refreshed; refused where it has no refresh token or the server
/// refuses it. A refresh token the answer leaves out is kept.
pub fn refresh(net: &Net<'_>, grant: &Grant, now: i64) -> Result<Grant, String> {
    let Some(refresh_token) = &grant.refresh_token else {
        return Err("the sign-in ran out and the server gave no refresh token".to_string());
    };
    let fields = vec![
        ("grant_type", "refresh_token".to_string()),
        ("refresh_token", refresh_token.clone()),
        ("resource", grant.resource.clone()),
    ];
    let tokens = token_request(net, &grant.token_endpoint, &grant.client, fields, now)?;
    Ok(Grant {
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token.or_else(|| grant.refresh_token.clone()),
        expires_at: tokens.expires_at,
        ..grant.clone()
    })
}

struct Tokens {
    access_token: String,
    refresh_token: Option<String>,
    expires_at: Option<i64>,
}

fn token_request(
    net: &Net<'_>,
    endpoint: &str,
    client: &Client,
    mut fields: Vec<(&str, String)>,
    now: i64,
) -> Result<Tokens, String> {
    let mut authorization = None;
    match &client.secret {
        Some(secret) if !client.secret_in_form => {
            let pair = format!(
                "{}:{}",
                percent_encode(&client.id, ""),
                percent_encode(secret, "")
            );
            authorization = Some(format!(
                "Basic {}",
                base64::engine::general_purpose::STANDARD.encode(pair)
            ));
        }
        Some(secret) => {
            fields.push(("client_id", client.id.clone()));
            fields.push(("client_secret", secret.clone()));
        }
        None => fields.push(("client_id", client.id.clone())),
    }
    let body = form(&fields);
    let mut headers = vec![
        ("Content-Type", "application/x-www-form-urlencoded"),
        ("Accept", "application/json"),
    ];
    if let Some(authorization) = &authorization {
        headers.push(("Authorization", authorization));
    }
    let request = Request {
        method: "POST",
        timeout: REQUEST_TIMEOUT,
        https_only: false,
        headers: &headers,
        body: body.as_bytes(),
    };
    net.send(endpoint, &request, |status, _, body| {
        let answer: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
        if !(200..300).contains(&status) {
            return Err(format!(
                "the server refused the token request ({status}){}",
                oauth_error(&answer)
            ));
        }
        let access_token = answer
            .get("access_token")
            .and_then(Value::as_str)
            .filter(|token| !token.is_empty())
            .ok_or("the server's token answer holds no access token")?;
        Ok(Tokens {
            access_token: access_token.to_string(),
            refresh_token: answer
                .get("refresh_token")
                .and_then(Value::as_str)
                .map(str::to_string),
            expires_at: answer
                .get("expires_in")
                .and_then(Value::as_i64)
                .map(|seconds| now.saturating_add(seconds.saturating_mul(1000))),
        })
    })
}

/// `: <error>: <description>` of an OAuth error answer, for a message; empty for any other.
fn oauth_error(answer: &Value) -> String {
    let error = answer.get("error").and_then(Value::as_str);
    let description = answer.get("error_description").and_then(Value::as_str);
    match (error, description) {
        (Some(error), Some(description)) => format!(": {error}: {description}"),
        (Some(error), None) => format!(": {error}"),
        _ => String::new(),
    }
}

/// `fields` as an `application/x-www-form-urlencoded` text.
fn form(fields: &[(&str, String)]) -> String {
    fields
        .iter()
        .map(|(name, value)| format!("{}={}", percent_encode(name, ""), percent_encode(value, "")))
        .collect::<Vec<_>>()
        .join("&")
}

#[cfg(test)]
pub(crate) mod test_server;
#[cfg(test)]
mod tests;
