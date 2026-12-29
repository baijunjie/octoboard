//! The network sees only signed admission and signal records. The local
//! endpoint verifies both envelopes, even when the service accepted them.
use crate::clock::Instant;
use ed25519_dalek::{Signer, SigningKey};
use futures_util::future::BoxFuture;
use ring::hmac;
use serde::{Deserialize, Serialize};
use std::{
    net::{IpAddr, SocketAddr},
    time::Duration,
};

use crate::{
    discovery::{self, Peer},
    lan, path, stun, tls,
    wire::*,
    CancellationToken, Connection, Error, Offer, Result, Role, Servers,
};

pub trait Mailbox: Send {
    /// A dedicated local introduction has no public candidates.
    fn local_peer(&self) -> Option<SocketAddr> {
        None
    }

    /// Whether this service can forward an encrypted LAN endpoint on the last proof.
    fn supports_lan(&self) -> bool {
        false
    }

    /// Only the initiating side has a finite wait for the first response.
    /// A listening computer may stay registered across multiple client dials.
    fn expect_proof_by(&mut self, _deadline: Instant) {}

    /// False once the WSS registration itself needs replacing. An invalid
    /// introduction or failed UDP path alone does not invalidate a registration.
    fn registered(&self) -> bool {
        true
    }

    /// The computer authenticated an offer on this registration.
    fn valid_offer(&mut self) {}

    fn replaced(&self) -> bool {
        false
    }
    fn send(&mut self, text: String) -> BoxFuture<'_, Result<()>>;
    /// Must be cancel safe. A successful direct path can stop watching the
    /// registration at any point and resume receiving on the next accept.
    fn receive(&mut self) -> BoxFuture<'_, Result<String>>;
    fn complete(&mut self) -> BoxFuture<'_, Result<()>>;
}

pub trait Network: Sync + Send {
    /// Custom transports opt in to opening sockets on the local network.
    fn local_discovery(&self) -> bool {
        false
    }

    /// Only for an explicit reopen or manual retry. Automated attempts and
    /// network changes must respect the service delay.
    fn reopened(&self, _origin: &str, _computer: [u8; 32]) {}

    fn registration_timeout(&self, _origin: &str, _computer: [u8; 32]) {}

    fn retry_in(&self, _origin: &str, _computer: [u8; 32]) -> Duration {
        Duration::ZERO
    }

    /// Check the same hold as connect before consuming a single-use invitation.
    fn check_retry(&self, origin: &str, computer: [u8; 32]) -> Result<()> {
        if self.retry_in(origin, computer).is_zero() {
            Ok(())
        } else {
            Err(Error::Discovery)
        }
    }

    fn connect<'a>(
        &'a self,
        origin: &'a str,
        computer: [u8; 32],
        authorization: String,
    ) -> BoxFuture<'a, Result<Box<dyn Mailbox>>>;
    fn servers(&self) -> BoxFuture<'_, Result<Servers>>;
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Mode {
    Pair,
    Reconnect,
}

#[derive(Serialize, Deserialize, PartialEq, Eq, Clone)]
#[serde(deny_unknown_fields)]
pub(crate) struct Context {
    pub attempt: String,
    pub deadline: i64,
    pub invitation: Option<String>,
    pub mode: Mode,
    pub origin: String,
    pub room: String,
    pub v: u16,
}

#[derive(Serialize)]
struct Admission<'a> {
    client: &'a str,
    expires_at: i64,
    mode: Mode,
    nonce: &'a str,
    origin: &'a str,
    role: Role,
    room: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    signature: Option<String>,
    v: u16,
}

impl Context {
    pub fn admission(
        &self,
        role: Role,
        client: &str,
        key: &SigningKey,
        expires_at: i64,
    ) -> Result<String> {
        let nonce = match role {
            Role::Computer => encode(fresh()?),
            Role::Client => self.attempt.clone(),
        };
        let mut record = Admission {
            client,
            expires_at,
            mode: self.mode,
            nonce: &nonce,
            origin: &self.origin,
            role,
            room: &self.room,
            signature: None,
            v: 1,
        };
        record.signature = Some(sign(key, &frame("admission", &record)?));
        let auth = format!("Direct {}", encode(&*json(&record)?));
        require(auth.len() <= 1024)?;
        Ok(auth)
    }

    pub fn check_time(&self, wall: i64) -> Result<()> {
        version(self.v)?;
        require((0..=MAX_TIME).contains(&self.deadline))?;
        if wall >= self.deadline + SKEW || self.deadline > wall + 42_000 {
            return Err(Error::Expired);
        }
        fixed::<32>(&self.attempt)?;
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Candidate {
    ip: String,
    port: u16,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Introduction {
    candidates: Vec<Candidate>,
    challenge: String,
    fingerprint: String,
    identity: String,
    kind: String,
    mac: Option<String>,
    max_version: u16,
    signature: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Proof {
    exchange: String,
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    lan: Option<String>,
    signature: String,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Body {
    Offer(Introduction),
    Proof(Proof),
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Signal {
    body: Body,
    pub context: Context,
    role: Role,
    #[serde(skip_serializing_if = "Option::is_none")]
    signature: Option<String>,
}

impl Signal {
    pub(crate) fn signed(mut self, signer: &SigningKey) -> Result<String> {
        self.signature = Some(sign(signer, &frame("signal", &self)?));
        let text = serde_json::to_string(&self).map_err(|_| Error::Internal)?;
        require(text.len() <= 4096)?;
        Ok(text)
    }

    pub fn receive(text: &str, expected: Role, admission: [u8; 32]) -> Result<Self> {
        let mut signal: Self = record(text.as_bytes(), 4096)?;
        if signal.role != expected {
            return Err(Error::Role);
        }
        let signature = signal.signature.take().ok_or(Error::Invalid)?;
        verify(admission, &frame("signal", &signal)?, &signature)?;
        Ok(signal)
    }

    pub(crate) fn offer_bytes(&self) -> Result<zeroize::Zeroizing<Vec<u8>>> {
        let mut unsigned = serde_json::to_value(self).map_err(|_| Error::Internal)?;
        let body = unsigned["body"].as_object_mut().ok_or(Error::Invalid)?;
        body.remove("signature");
        body.remove("mac");
        unsigned.sort_all_objects();
        frame("offer", &unsigned)
    }

    pub(crate) fn offer(
        context: &Context,
        local: &Offer,
        identity: &SigningKey,
        secret: Option<&[u8]>,
    ) -> Result<Self> {
        let candidates = local
            .candidates
            .iter()
            .flatten()
            .map(|addr| Candidate {
                ip: match addr.ip() {
                    IpAddr::V4(ip) => encode(ip.octets()),
                    IpAddr::V6(ip) => encode(ip.octets()),
                },
                port: addr.port(),
            })
            .collect();
        let mut signal = Self {
            context: context.clone(),
            role: local.role,
            signature: None,
            body: Body::Offer(Introduction {
                candidates,
                challenge: encode(local.challenge),
                fingerprint: encode(local.fingerprint),
                identity: encode(local.public_key),
                kind: "offer".into(),
                mac: None,
                max_version: 1,
                signature: String::new(),
            }),
        };
        let bytes = signal.offer_bytes()?;
        if let Body::Offer(body) = &mut signal.body {
            body.signature = sign(identity, &bytes);
            body.mac =
                secret.map(|s| encode(hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, s), &bytes)));
        }
        Ok(signal)
    }

    pub fn check_offer(&self, trust: Trust<'_>) -> Result<(Offer, u16)> {
        self.check_route(trust, false)
    }
    pub fn check_route(&self, trust: Trust<'_>, offline: bool) -> Result<(Offer, u16)> {
        let Body::Offer(body) = &self.body else {
            return Err(Error::Invalid);
        };
        require(
            body.kind == "offer"
                && body.max_version > 0
                && if offline {
                    matches!(trust, Trust::Reconnect { .. }) && body.candidates.is_empty()
                } else {
                    (1..=2).contains(&body.candidates.len())
                },
        )?;
        let public_key = key(&body.identity)?;
        let bytes = self.offer_bytes()?;
        verify(public_key, &bytes, &body.signature)?;
        match (trust.secret(), &body.mac) {
            (Some(secret), Some(mac)) => hmac::verify(
                &hmac::Key::new(hmac::HMAC_SHA256, secret),
                &bytes,
                &fixed::<32>(mac)?,
            )
            .map_err(|_| Error::InvalidProof)?,
            (None, None) => {}
            _ => return Err(Error::InvalidProof),
        }
        if trust.pin().is_some_and(|pin| pin != public_key) {
            return Err(Error::PinMismatch);
        }
        if let Trust::Reconnect {
            local_max,
            remote_max,
            ..
        } = trust
        {
            if local_max != 1 || body.max_version < remote_max {
                return Err(Error::Incompatible);
            }
        }
        let mut candidates = [None; 2];
        for candidate in &body.candidates {
            require(candidate.port >= 1024)?;
            let raw = decode(&candidate.ip)?;
            let (i, ip) = match raw.len() {
                4 if candidates[1].is_none() => (
                    0,
                    IpAddr::from(<[u8; 4]>::try_from(raw.as_slice()).map_err(|_| Error::Invalid)?),
                ),
                16 => (
                    1,
                    IpAddr::from(<[u8; 16]>::try_from(raw.as_slice()).map_err(|_| Error::Invalid)?),
                ),
                _ => return Err(Error::Candidate),
            };
            require(candidates[i].is_none())?;
            candidates[i] = Some(SocketAddr::new(ip, candidate.port));
        }
        Ok((
            Offer {
                role: self.role,
                public_key,
                challenge: fixed(&body.challenge)?,
                fingerprint: fixed(&body.fingerprint)?,
                candidates,
            },
            body.max_version,
        ))
    }

    pub fn check_proof(self, public: [u8; 32], exchange: &[u8; 32]) -> Result<Option<String>> {
        let Body::Proof(proof) = self.body else {
            return Err(Error::Invalid);
        };
        if let Some(value) = &proof.lan {
            require(self.role == Role::Computer && lan::requested(&self.context.attempt))?;
            fixed::<22>(value)?;
        }
        require(proof.kind == "proof" && proof.exchange == encode(exchange))?;
        verify(
            public,
            &discovery::message(exchange, self.role, 0),
            &proof.signature,
        )?;
        Ok(proof.lan)
    }
}

// Only the computer's single-use enrollment path can bind an unknown identity.
#[derive(Clone, Copy)]
pub(crate) enum Trust<'a> {
    Enroll(&'a [u8]),
    Invitation {
        secret: &'a [u8],
        computer: [u8; 32],
    },
    Reconnect {
        pin: [u8; 32],
        local_max: u16,
        remote_max: u16,
    },
}
impl<'a> Trust<'a> {
    fn secret(self) -> Option<&'a [u8]> {
        match self {
            Self::Enroll(s) | Self::Invitation { secret: s, .. } => Some(s),
            Self::Reconnect { .. } => None,
        }
    }
    pub fn pin(self) -> Option<[u8; 32]> {
        match self {
            Self::Enroll(_) => None,
            Self::Invitation { computer, .. } => Some(computer),
            Self::Reconnect { pin, .. } => Some(pin),
        }
    }
}

pub(crate) struct Attempt<'a> {
    pub context: Context,
    pub identity: &'a SigningKey,
    pub admission: &'a SigningKey,
    pub remote_admission: [u8; 32],
    pub trust: Trust<'a>,
    pub deadline: Instant,
    pub cancel: CancellationToken,
}

/// On a persistent computer registration only. A reconnect can replace an abandoned
/// attempt until commit begins. Pairing is single-use and never hands off.
pub(crate) struct Retry<'a> {
    pub used: &'a std::collections::HashMap<[u8; 32], Instant>,
    pub next: &'a mut Option<Signal>,
}

pub(crate) struct Selected {
    pub connection: Connection,
    pub exchange: [u8; 32],
    pub peer: [u8; 32],
    pub remote_max: u16,
}

impl Attempt<'_> {
    async fn receive(
        &self,
        mail: &mut dyn Mailbox,
        role: Role,
        mut retry: Option<&mut Retry<'_>>,
    ) -> Result<Signal> {
        loop {
            let signal = Signal::receive(&mail.receive().await?, role, self.remote_admission)?;
            if signal.context == self.context {
                self.context.check_time(now()?)?;
                return Ok(signal);
            }
            let Some(retry) = retry.as_deref_mut() else {
                return Err(Error::Invalid);
            };
            if self.fresh_replacement(&signal, retry)? {
                *retry.next = Some(signal);
                return Err(Error::Cancelled);
            }
        }
    }

    fn fresh_replacement(&self, signal: &Signal, retry: &Retry<'_>) -> Result<bool> {
        let mut expected = self.context.clone();
        expected.attempt.clone_from(&signal.context.attempt);
        expected.deadline = signal.context.deadline;
        require(expected == signal.context && expected.attempt != self.context.attempt)?;
        if expected.deadline <= self.context.deadline {
            return Ok(false);
        }
        let nonce = fixed(&expected.attempt)?;
        if retry.used.contains_key(&nonce) || retry.used.len() >= 60 {
            return Ok(false);
        }
        expected.check_time(now()?)?;
        signal.check_offer(self.trust)?;
        Ok(true)
    }

    // After both proofs the current path is independent of discovery. The
    // mailbox can only replace it with another fully verified reconnect offer.
    pub async fn replacement(&self, mail: &mut dyn Mailbox, retry: &Retry<'_>) -> Signal {
        loop {
            let Ok(text) = mail.receive().await else {
                return std::future::pending().await;
            };
            if let Ok(signal) = Signal::receive(&text, Role::Client, self.remote_admission) {
                if self.fresh_replacement(&signal, retry).unwrap_or(false) {
                    return signal;
                }
            }
            tokio::task::yield_now().await;
        }
    }

    pub async fn introduce(
        &self,
        mail: &mut dyn Mailbox,
        network: &dyn Network,
        first: Option<(Offer, u16)>,
        retry: Option<&mut Retry<'_>>,
    ) -> Result<IntroductionPaths> {
        let certificate = tls::Certificate::generate()?;
        let paths = if mail.local_peer().is_some() {
            Vec::new()
        } else {
            stun::gather(network.servers().await?).await?
        };
        let (peer, exchange, remote_max, lan) = self
            .authenticate(mail, &certificate, &paths, first, retry)
            .await?;
        Ok(IntroductionPaths {
            lan,
            certificate,
            paths,
            peer,
            exchange,
            remote_max,
            deadline: self.deadline,
            cancel: self.cancel.clone(),
        })
    }

    pub(crate) async fn authenticate(
        &self,
        mail: &mut dyn Mailbox,
        certificate: &tls::Certificate,
        paths: &[stun::Path],
        first: Option<(Offer, u16)>,
        retry: Option<&mut Retry<'_>>,
    ) -> Result<(Peer, [u8; 32], u16, Option<lan::Path>)> {
        let role = if first.is_some() {
            Role::Computer
        } else {
            Role::Client
        };
        let (challenge, public) = lan::Challenge::generate()?;
        let local = discovery::local_offer(
            role,
            self.identity.verifying_key().to_bytes(),
            certificate,
            paths,
            public,
        );
        let offer = Signal::offer(&self.context, &local, self.identity, self.trust.secret())?
            .signed(self.admission)?;
        let offline = mail.local_peer().is_some();
        let (remote, remote_max) = if let Some(first) = first {
            discovery::validate_offer(&local, &first.0, paths)?;
            mail.send(offer).await?;
            first
        } else {
            mail.send(offer).await?;
            let remote = self
                .receive(mail, Role::Computer, None)
                .await?
                .check_route(self.trust, offline)?;
            discovery::validate_offer(&local, &remote.0, paths)?;
            remote
        };
        let binding = hash(&frame("binding", &self.context)?);
        let exchange = discovery::transcript(&binding, &local, &remote);
        let setup = lan::Setup {
            local: &local,
            remote: &remote,
            exchange: &exchange,
            identity: self.identity,
            paths,
            challenge,
        };
        let proof = |lan| {
            Signal {
                context: self.context.clone(),
                role,
                signature: None,
                body: Body::Proof(Proof {
                    lan,
                    exchange: encode(exchange),
                    kind: "proof".into(),
                    signature: sign(self.identity, &discovery::message(&exchange, role, 0)),
                }),
            }
            .signed(self.admission)
        };
        let requested = lan::requested(&self.context.attempt);
        let mut local_path = None;
        if role == Role::Computer {
            self.receive(mail, Role::Client, retry)
                .await?
                .check_proof(remote.public_key, &exchange)?;
            let mut sealed = None;
            if requested && mail.supports_lan() {
                if let Some((path, value)) = setup.prepare_route(None, mail.local_peer()).await {
                    sealed = value;
                    local_path = Some(path);
                }
            }
            mail.send(proof(sealed)?).await?;
        } else {
            mail.send(proof(None)?).await?;
            let sealed = self
                .receive(mail, Role::Computer, None)
                .await?
                .check_proof(remote.public_key, &exchange)?;
            mail.complete().await?;
            if let Some(value) = sealed {
                local_path = setup
                    .prepare_route(Some(&value), mail.local_peer())
                    .await
                    .map(|(path, _)| path);
            }
        }
        let peer = Peer {
            local_role: role,
            public_key: remote.public_key,
            fingerprint: remote.fingerprint,
            candidates: remote.candidates,
            probe: self
                .identity
                .sign(&discovery::message(&exchange, role, 1))
                .to_bytes(),
            expected: discovery::message(&exchange, remote.role, 1),
        };
        Ok((peer, exchange, remote_max, local_path))
    }
}

pub(crate) struct IntroductionPaths {
    lan: Option<lan::Path>,
    certificate: tls::Certificate,
    paths: Vec<stun::Path>,
    peer: Peer,
    exchange: [u8; 32],
    remote_max: u16,
    deadline: Instant,
    cancel: CancellationToken,
}

pub(crate) struct Prepared {
    ready: path::Ready,
    role: Role,
    exchange: [u8; 32],
    peer: [u8; 32],
    remote_max: u16,
    cancel: CancellationToken,
}

impl Prepared {
    pub async fn select(self) -> Result<Selected> {
        if self.cancel.is_cancelled() {
            return Err(Error::Cancelled);
        }
        let selected = self.ready.select(self.role).await?;
        Ok(Selected {
            connection: Connection::new(selected, self.cancel.child_token()),
            exchange: self.exchange,
            peer: self.peer,
            remote_max: self.remote_max,
        })
    }
}

impl IntroductionPaths {
    pub async fn prepare<F: std::future::Future<Output = Result<()>>>(
        self,
        authorize: impl Fn() -> F,
    ) -> Result<Prepared> {
        let Self {
            lan,
            certificate,
            paths,
            peer,
            exchange,
            remote_max,
            deadline,
            cancel,
        } = self;
        let ready = path::best(
            paths,
            lan,
            &peer,
            &certificate,
            tokio::time::Instant::now() + deadline.saturating_duration_since(Instant::now()),
            authorize,
        )
        .await?;
        Ok(Prepared {
            ready,
            role: peer.local_role,
            cancel,
            exchange,
            peer: peer.public_key,
            remote_max,
        })
    }
}

pub(crate) async fn bounded<T>(
    deadline: Instant,
    cancel: &CancellationToken,
    work: impl std::future::Future<Output = Result<T>>,
) -> Result<T> {
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(Error::Cancelled),
        _ = crate::clock::sleep_until(deadline) => Err(Error::TimedOut),
        result = work => result,
    }
}

pub(crate) fn dial_deadline() -> Instant {
    Instant::now() + Duration::from_secs(12)
}
