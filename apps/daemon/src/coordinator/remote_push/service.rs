//! The push service as the daemon speaks to it: the requests it signs and what it makes of the
//! answers. How a request travels is a [`Transport`]'s.

use std::future::Future;
use std::pin::Pin;

use anyhow::{anyhow, ensure, Result};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ring::signature::{Ed25519KeyPair, KeyPair};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::ledger::{Alert, BindingState, RevokeOutcome, SendOutcome};
use crate::http_client::Reply;

/// The longest wait the service can ask for before a retry, in seconds. An alert expires sooner.
const LONGEST_RETRY_AFTER: i64 = 24 * 60 * 60;

/// Carries a signed request to the service and brings its answer, `None` where none came. It
/// follows no redirect and logs neither the request nor the answer.
pub trait Transport: Send + Sync + 'static {
    fn exchange(
        &self,
        request: SignedRequest,
        allowed: Box<dyn FnOnce() -> bool + Send>,
    ) -> Pin<Box<dyn Future<Output = Option<Reply>> + Send + '_>>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Environment {
    Sandbox,
    Production,
}

/// The service the daemon was configured with, which is what a client is told of it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Service {
    origin: String,
    pub topic: String,
    pub environment: Environment,
}

impl Service {
    /// Refuses an origin not written the one way every side signs it: `https://`, a lowercase host
    /// and at most a port.
    pub fn new(origin: &str, topic: &str, environment: Environment) -> Result<Self> {
        let host = origin.strip_prefix("https://").unwrap_or_default();
        let (domain, port) = host
            .split_once(':')
            .map_or((host, None), |(name, port)| (name, Some(port)));
        ensure!(
            port.is_none_or(|s| s
                .parse::<u16>()
                .is_ok_and(|p| p > 0 && p != 443 && p.to_string() == s))
                && domain.len() <= 253
                && domain.split('.').all(|s| !s.is_empty()
                    && s.len() <= 63
                    && !s.starts_with('-')
                    && !s.ends_with('-')),
            "invalid push host"
        );
        ensure!(
            topic.len() <= 155
                && topic
                    .split('.')
                    .all(|s| !s.is_empty()
                        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')),
            "invalid push topic"
        );
        let is_plain = |byte: u8| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'.' | b'-' | b':')
        };
        ensure!(
            !host.is_empty() && host.bytes().all(is_plain) && !host.ends_with(":443"),
            "the push service's origin is not a plain https origin"
        );
        Ok(Self {
            origin: origin.to_string(),
            topic: topic.to_string(),
            environment,
        })
    }

    pub fn origin(&self) -> &str {
        &self.origin
    }
}

/// The daemon's own key pair, whose public half the service's operator authorizes.
pub struct Identity(Ed25519KeyPair);

impl Identity {
    /// The key pair of a 32-byte secret seed.
    pub fn from_seed(seed: &[u8]) -> Result<Self> {
        Ed25519KeyPair::from_seed_unchecked(seed)
            .map(Self)
            .map_err(|_| anyhow!("the push identity's seed is not 32 bytes"))
    }

    pub fn public_key(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.0.public_key().as_ref())
    }
}

/// Whether `key` is written as an Ed25519 public key is on the wire.
pub fn is_public_key(key: &str) -> bool {
    URL_SAFE_NO_PAD
        .decode(key)
        .is_ok_and(|bytes| bytes.len() == 32)
}

/// What the daemon asks of the service. Each body holds these fields and nothing else.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(untagged)]
pub enum Operation<'a> {
    Pair {
        installation: &'a str,
        topic: &'a str,
        environment: Environment,
    },
    Send(&'a Alert),
    Status {
        binding: &'a str,
    },
    Revoke {
        binding: &'a str,
    },
}

impl Operation<'_> {
    fn path(&self) -> &'static str {
        match self {
            Self::Pair { .. } => "/v1/pair",
            Self::Send(_) => "/v1/send",
            Self::Status { .. } => "/v1/status",
            Self::Revoke { .. } => "/v1/revoke",
        }
    }
}

/// A `POST` ready to be sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignedRequest {
    pub url: String,
    pub headers: [(&'static str, String); 4],
    pub body: String,
}

/// Signs `operation` for `service` as made at `timestamp`, in seconds. Every attempt takes a `nonce`
/// of its own.
pub fn sign(
    service: &Service,
    identity: &Identity,
    operation: &Operation<'_>,
    timestamp: i64,
    nonce: [u8; 16],
) -> Result<SignedRequest> {
    let body = serde_json::to_string(operation)?;
    let path = operation.path();
    let timestamp = timestamp.to_string();
    let nonce = URL_SAFE_NO_PAD.encode(nonce);
    let digest = URL_SAFE_NO_PAD.encode(Sha256::digest(body.as_bytes()));
    let signed = [
        "octoboard-push-v1",
        service.origin(),
        path,
        &timestamp,
        &nonce,
        &digest,
    ]
    .join("\n");
    let signature = URL_SAFE_NO_PAD.encode(identity.0.sign(signed.as_bytes()));
    Ok(SignedRequest {
        url: format!("{}{path}", service.origin()),
        headers: [
            ("Octoboard-Key", identity.public_key()),
            ("Octoboard-Timestamp", timestamp),
            ("Octoboard-Nonce", nonce),
            ("Octoboard-Signature", signature),
        ],
        body,
    })
}

/// Every field the daemon reads of any answer.
#[derive(Debug, Default, Deserialize)]
struct Answer {
    reset_at: Option<i64>,
    scope: Option<String>,
    result: Option<String>,
    reason: Option<String>,
    error: Option<String>,
    state: Option<String>,
    retry_after: Option<i64>,
    generation: Option<u64>,
    binding: Option<String>,
    grant_expires_at: Option<i64>,
    expires_at: Option<i64>,
    needs_token: Option<bool>,
}

impl Answer {
    /// How long the service asks to be left alone for, in milliseconds.
    fn retry_after(&self) -> Option<i64> {
        self.retry_after
            .map(|seconds| seconds.clamp(0, LONGEST_RETRY_AFTER) * 1000)
    }
}

fn read(reply: Option<&Reply>) -> (u16, Answer) {
    reply.map_or_else(
        || (0, Answer::default()),
        |reply| {
            (
                reply.status,
                serde_json::from_str(&reply.body).unwrap_or_default(),
            )
        },
    )
}

pub fn pair_delay(reply: Option<&Reply>) -> Option<i64> {
    let (status, answer) = read(reply);
    match status {
        403 if answer.error.as_deref() == Some("installation_blocked") => None,
        429 => Some(answer.retry_after().unwrap_or(60_000).max(1000)),
        403 => Some(6 * 60 * 60 * 1000),
        _ => None,
    }
}

pub fn send_limit(reply: Option<&Reply>, now: i64) -> Option<(i64, bool)> {
    let (status, answer) = read(reply);
    match (status, answer.error.as_deref(), answer.result.as_deref()) {
        (429, Some("rate_limited"), _) => {
            return Some((
                now.saturating_add(answer.retry_after().unwrap_or(60_000).max(1000)),
                false,
            ))
        }
        (429, Some("daily_limit"), _) | (200, None, Some("accepted" | "unknown")) => {}
        _ => return None,
    }
    let reset = answer.reset_at?.checked_mul(1000)?;
    (reset > now && reset <= now.saturating_add(86_400_000 + super::ledger::CLOCK_SKEW)).then_some(
        (
            reset,
            matches!(answer.scope.as_deref(), Some("daemon" | "deployment")),
        ),
    )
}

/// What the answer to [`Operation::Send`] means. One that is not the service's own, such as a page
/// of something in between, is as good as none.
pub fn send_outcome(reply: Option<&Reply>) -> SendOutcome {
    let (status, answer) = read(reply);
    let retry = SendOutcome::Retry {
        after: answer.retry_after(),
    };
    if let (200, Some(result)) = (status, answer.result.as_deref()) {
        return match (result, answer.reason.as_deref()) {
            ("accepted" | "unknown", _) => SendOutcome::Done,
            ("retry", _) => retry,
            ("inactive", Some("token_invalid")) => SendOutcome::TokenRefused {
                generation: answer.generation,
            },
            ("inactive", Some("revoked")) => SendOutcome::Ended(BindingState::Revoked),
            ("inactive", Some("expired")) => SendOutcome::Ended(BindingState::Expired),
            _ => SendOutcome::Dropped,
        };
    }
    match (status, answer.error.as_deref()) {
        (300..=399, _) => SendOutcome::Halted,
        (429, Some("daily_limit")) => SendOutcome::Dropped,
        (403, Some("installation_blocked")) => SendOutcome::Ended(BindingState::Revoked),
        (404, Some("unknown_binding")) | (410, Some("revoked")) => {
            SendOutcome::Ended(BindingState::Revoked)
        }
        (410, Some("expired")) => SendOutcome::Ended(BindingState::Expired),
        // Each attempt is signed anew, by the clock as it is then.
        (401, Some("stale_timestamp")) | (409, Some("replayed")) | (429, _) => retry,
        (401 | 403, Some(_)) | (503, Some("disabled")) => SendOutcome::Halted,
        (400..=499, Some(_)) => SendOutcome::Dropped,
        _ => retry,
    }
}

/// What the answer to [`Operation::Revoke`] means. A binding the service does not know can be sent
/// nothing, so that confirms it too.
pub fn revoke_outcome(reply: Option<&Reply>) -> RevokeOutcome {
    let (status, answer) = read(reply);
    match (status, answer.state.as_deref(), answer.error.as_deref()) {
        (200, Some("revoked"), _) | (404, _, Some("unknown_binding")) => {
            RevokeOutcome::Ended(BindingState::Revoked)
        }
        (200, Some("expired"), _) => RevokeOutcome::Ended(BindingState::Expired),
        _ => RevokeOutcome::NotConfirmed {
            after: answer.retry_after(),
        },
    }
}

/// The binding made and when its grant ends, in milliseconds, from the answer to
/// [`Operation::Pair`]. Never echo a service-controlled value in an error.
pub fn paired(reply: Option<&Reply>) -> Result<(String, i64)> {
    let (status, answer) = read(reply);
    match (status, answer.binding, answer.grant_expires_at) {
        (200, Some(binding), Some(expires_at))
            if (1..=128).contains(&binding.len())
                && binding
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')) =>
        {
            Ok((binding, expires_at.saturating_mul(1000)))
        }
        _ => Err(anyhow!(
            "the push service made no binding (status {status})"
        )),
    }
}

/// A pending grant alone cannot replace an active binding. Only the service saw the installation
/// prove possession of its key.
pub fn enrolled(reply: Option<&Reply>, generation: u64, expires_at: i64) -> bool {
    let (status, answer) = read(reply);
    status == 200
        && answer.state.as_deref() == Some("active")
        && answer.needs_token == Some(false)
        && answer.generation == Some(generation)
        && answer
            .expires_at
            .and_then(|seconds| seconds.checked_mul(1000))
            == Some(expires_at)
}
