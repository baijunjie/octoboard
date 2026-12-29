//! Target-side registration and decision. A registration serializes claims for
//! its room. A pending comparison is deliberately not an application session.
use crate::clock::Instant;
use crate::{
    decision::{device, Decision, Message},
    invitation::{Inspected, Invitation},
    signal::{bounded, dial_deadline, Attempt, Context, Mode, Signal, Trust},
    wire::*,
    CancellationToken, Connection, Error, Grant, Mailbox, Network, Profile, Result, Role,
    SecretLink,
};
use ed25519_dalek::SigningKey;
use futures_util::future::BoxFuture;
use std::{collections::HashMap, sync::Arc, time::Duration};
use zeroize::Zeroizing;

pub use crate::decision::CloseReason;

pub struct ComputerGrant {
    pub grant: Grant,
    pub client: [u8; 32],
    pub admission: [u8; 32],
    pub private_room: Zeroizing<Vec<u8>>,
}

pub trait Authority: Sync {
    fn authorize(&self) -> BoxFuture<'_, Result<()>>;
    /// A cancelled commit future may already have raised the durable floor.
    /// Asynchronous stores must return the current value for this same grant.
    fn committed_client_max(&self, saved: &Grant) -> Result<u16> {
        Ok(saved.client_max)
    }
    /// Stage protected material without holding a claim. The channel is checked
    /// again after this wait and immediately before the commit callback.
    fn prepare<'a>(&'a self, _next: &'a ComputerGrant) -> BoxFuture<'a, Result<()>> {
        Box::pin(async { Ok(()) })
    }
    /// Create only for an explicit live approval, or compare and replace the
    /// current reconnect record. Never recreate a deleted grant.
    fn commit<'a>(
        &'a self,
        previous: Option<&'a Grant>,
        next: &'a ComputerGrant,
    ) -> BoxFuture<'a, Result<()>>;
}

enum Kind {
    Pair { link: Box<Inspected>, spent: bool },
    Reconnect(Box<ComputerGrant>),
}

pub struct Registration {
    identity: SigningKey,
    room: SigningKey,
    client: [u8; 32],
    kind: Kind,
    used: HashMap<[u8; 32], Instant>,
}

pub enum Incoming {
    Pending(Box<Comparison>),
    Ready(ComputerSession),
}

pub struct Comparison {
    pub profile: Profile,
    pub client: [u8; 32],
    code: Zeroizing<[u8; 6]>,
    admission: [u8; 32],
    decision: Decision,
    computer: [u8; 32],
    origin: String,
    expires: Instant,
    wall: i64,
    expiry: tokio_util::sync::DropGuard,
    cancel: CancellationToken,
}

impl Registration {
    #[cfg(test)]
    pub(crate) fn test_room_signer(&self) -> SigningKey {
        self.room.clone()
    }

    pub fn identity_pin(private: &[u8]) -> Result<[u8; 32]> {
        Ok(Secret(Zeroizing::new(private.to_vec()))
            .signing()?
            .verifying_key()
            .to_bytes())
    }

    pub fn validate_service(origin: &str) -> Result<()> {
        validate_origin(origin).map(|_| ())
    }

    pub fn validate_display(display: &str) -> Result<()> {
        name(display)
    }

    pub fn expires_at(&self) -> Option<i64> {
        match &self.kind {
            Kind::Pair { link, .. } => Some(link.target.expires_at),
            Kind::Reconnect(_) => None,
        }
    }

    pub fn generate_identity() -> Result<Zeroizing<Vec<u8>>> {
        Ok(Secret::generate()?.0)
    }
    pub fn invite(
        private: &[u8],
        name: String,
        origin: String,
        ssh: Option<String>,
    ) -> Result<(SecretLink, Self)> {
        let identity = Secret(Zeroizing::new(private.to_vec())).signing()?;
        let room = Secret::generate()?.signing()?;
        let issued = now()?;
        let uri = Invitation::issue(
            &identity,
            room.verifying_key().to_bytes(),
            name,
            origin,
            ssh,
            issued,
        )?;
        let link = Box::new(Invitation::parse(uri.expose(), issued)?);
        let client = link.invitation.admission()?.verifying_key().to_bytes();
        Ok((
            uri,
            Self {
                identity,
                room,
                client,
                kind: Kind::Pair { link, spent: false },
                used: HashMap::new(),
            },
        ))
    }
    pub fn reconnect(private: &[u8], saved: ComputerGrant) -> Result<Self> {
        saved.grant.validate()?;
        let identity = Secret(Zeroizing::new(private.to_vec())).signing()?;
        let room = Secret(saved.private_room.clone()).signing()?;
        for k in [saved.client, saved.admission] {
            crate::discovery::validate_key(k)?;
        }
        let grant = &saved.grant;
        if identity.verifying_key().to_bytes() != grant.computer
            || room.verifying_key().to_bytes() != grant.room
            || device(saved.client)? != grant.device
            || saved.client == saved.admission
            || [saved.client, saved.admission]
                .iter()
                .any(|k| *k == grant.room || *k == grant.computer)
        {
            return Err(Error::Identity);
        }
        version(grant.computer_max)?;
        Ok(Self {
            identity,
            room,
            client: saved.admission,
            kind: Kind::Reconnect(Box::new(saved)),
            used: HashMap::new(),
        })
    }

    fn context(&self) -> Context {
        let (origin, mode, invitation) = match &self.kind {
            Kind::Pair { link, .. } => (
                link.target.origin.clone(),
                Mode::Pair,
                Some(encode(link.digest)),
            ),
            Kind::Reconnect(saved) => (saved.grant.origin.clone(), Mode::Reconnect, None),
        };
        Context {
            v: 1,
            origin,
            mode,
            invitation,
            room: encode(self.room.verifying_key().to_bytes()),
            deadline: 0,
            attempt: String::new(),
        }
    }
    pub fn spent(&self) -> bool {
        matches!(self.kind, Kind::Pair { spent: true, .. })
    }

    pub async fn register(
        &self,
        network: &dyn Network,
        cancel: &CancellationToken,
    ) -> Result<Box<dyn Mailbox>> {
        let mut deadline = dial_deadline();
        let context = self.context();
        let wall = now()?;
        let mut expires = wall + 30_000;
        if let Kind::Pair { link, spent } = &self.kind {
            require(!spent)?;
            if link.target.expires_at <= wall || link.expires <= Instant::now() {
                return Err(Error::Expired);
            }
            expires = expires.min(link.target.expires_at);
            deadline = deadline.min(link.expires);
        }
        let auth = context.admission(Role::Computer, &encode(self.client), &self.room, expires)?;
        let computer = self.identity.verifying_key().to_bytes();
        let outcome = bounded(
            deadline,
            cancel,
            network.connect(&context.origin, computer, auth),
        )
        .await;
        match &outcome {
            Err(Error::TimedOut) if matches!(&self.kind, Kind::Pair{link,..} if link.expires <= Instant::now()) => {
                return Err(Error::Expired)
            }
            Err(Error::TimedOut) => network.registration_timeout(&context.origin, computer),
            _ => {}
        }
        outcome
    }

    pub async fn accept(
        &mut self,
        mail: &mut dyn Mailbox,
        network: &dyn Network,
        authority: &dyn Authority,
        cancel: CancellationToken,
    ) -> Result<Incoming> {
        let expiry = async {
            match &self.kind {
                Kind::Pair { link, .. } => crate::clock::sleep_until(link.expires).await,
                Kind::Reconnect(_) => std::future::pending().await,
            }
        };
        let first = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(Error::Cancelled),
            _ = expiry => return Err(Error::Expired),
            r = mail.receive() => r?,
        };
        let mut signal = Signal::receive(&first, Role::Client, self.client)?;
        if let Kind::Reconnect(saved) = &mut self.kind {
            // Keep the original pins and replay window across a cancelled
            // acceptance, including when a network change replaces the mailbox.
            let committed = authority.committed_client_max(&saved.grant)?;
            if committed < saved.grant.client_max {
                return Err(Error::Incompatible);
            }
            saved.grant.client_max = committed;
        }
        loop {
            let mut next = None;
            let result = self
                .accept_offer(mail, network, authority, &cancel, signal, &mut next)
                .await;
            match next {
                Some(replacement) => signal = replacement,
                None => return result,
            }
        }
    }

    async fn accept_offer(
        &mut self,
        mail: &mut dyn Mailbox,
        network: &dyn Network,
        authority: &dyn Authority,
        cancel: &CancellationToken,
        signal: Signal,
        next: &mut Option<Signal>,
    ) -> Result<Incoming> {
        let start = Instant::now();
        let mut deadline = dial_deadline();
        let wall = now()?;
        let mut context = self.context();
        context.deadline = signal.context.deadline;
        context.attempt = signal.context.attempt.clone();
        require(context == signal.context)?;
        context.check_time(wall)?;
        let nonce = fixed(&context.attempt)?;
        self.used.retain(|_, until| *until > start);
        require(!self.used.contains_key(&nonce))?;
        if self.used.len() >= 60 {
            return Err(Error::Limit);
        }
        let trust = match &self.kind {
            Kind::Pair { link, spent } => {
                require(!spent)?;
                if link.target.expires_at <= wall || link.expires <= start {
                    return Err(Error::Expired);
                }
                deadline = deadline.min(link.expires);
                Trust::Enroll(&link.invitation.secret.0)
            }
            Kind::Reconnect(saved) => Trust::Reconnect {
                pin: saved.client,
                local_max: saved.grant.computer_max,
                remote_max: saved.grant.client_max,
            },
        };
        let offline = mail.local_peer().is_some();
        let first = signal.check_route(trust, offline)?;
        let computer = self.identity.verifying_key().to_bytes();
        let room = self.room.verifying_key().to_bytes();
        require(![self.client, computer, room].contains(&first.0.public_key))?;
        mail.valid_offer();
        self.used.insert(nonce, start + Duration::from_secs(72));
        if let Kind::Pair { spent, .. } = &mut self.kind {
            *spent = true;
        }
        // The first verified offer has already claimed the invitation. Even a
        // failed path or cancelled proof cannot make this registration reusable.
        bounded(deadline, cancel, async {
            let trust = match &self.kind {
                Kind::Pair { link, .. } => Trust::Enroll(&link.invitation.secret.0),
                Kind::Reconnect(saved) => Trust::Reconnect {
                    pin: saved.client,
                    local_max: saved.grant.computer_max,
                    remote_max: saved.grant.client_max,
                },
            };
            let attempt = Attempt {
                context,
                identity: &self.identity,
                admission: &self.room,
                remote_admission: self.client,
                trust,
                deadline,
                cancel: cancel.child_token(),
            };
            let resume = match &self.kind {
                Kind::Reconnect(saved) => Some(saved.grant.device),
                Kind::Pair { .. } => None,
            };
            let mut retry = resume.filter(|_| !offline).map(|_| crate::signal::Retry {
                used: &self.used,
                next,
            });
            let paths = attempt
                .introduce(mail, network, Some(first), retry.as_mut())
                .await?;
            let establish = async {
                let selected = paths
                    .prepare(|| authority.authorize())
                    .await?
                    .select()
                    .await?;
                let mut decision = Decision::new(selected, false).await?;
                if let Some(device) = resume {
                    decision.expect_resume(device).await?;
                }
                Ok::<_, Error>(decision)
            };
            let mut decision = if let Some(retry) = retry {
                tokio::select! {
                    biased;
                    next = attempt.replacement(mail, &retry) => {
                        *retry.next = Some(next);
                        return Err(Error::Cancelled);
                    }
                    ready = establish => ready?,
                }
            } else {
                establish.await?
            };
            let lifetime = attempt.cancel;
            match &mut self.kind {
                Kind::Pair { link, .. } => {
                    let (profile, admission, code) =
                        decision.enrollment(&link.invitation.secret.0).await?;
                    require(![self.client, computer, room].contains(&admission))?;
                    if now()? >= link.target.expires_at {
                        return Err(Error::Expired);
                    }
                    // Even an owner which never polls the comparison cannot keep
                    // an abandoned invitation connected past its deadline.
                    let disarm = CancellationToken::new();
                    let pending = disarm.clone();
                    let expires = link.expires;
                    tokio::spawn(async move {
                        tokio::select! {
                            biased;
                            _ = pending.cancelled() => {},
                            _ = crate::clock::sleep_until(expires) => lifetime.cancel(),
                        }
                    });
                    Ok(Incoming::Pending(Box::new(Comparison {
                        expiry: disarm.drop_guard(),
                        client: decision.selected.peer,
                        profile,
                        admission,
                        code: Zeroizing::new(code),
                        decision,
                        computer,
                        origin: link.target.origin.clone(),
                        expires: link.expires,
                        wall: link.target.expires_at,
                        cancel: cancel.clone(),
                    })))
                }
                Kind::Reconnect(saved) => {
                    let previous = saved.grant.clone();
                    let mut grant = previous.clone();
                    grant.client_max = decision.selected.remote_max;
                    let next = ComputerGrant {
                        grant,
                        client: saved.client,
                        admission: saved.admission,
                        private_room: saved.private_room.clone(),
                    };
                    authority.commit(Some(&previous), &next).await?;
                    **saved = next;
                    authority.authorize().await?;
                    decision
                        .send(Message::Ready {
                            device: encode(previous.device),
                        })
                        .await?;
                    Ok(Incoming::Ready(ComputerSession::start(decision)))
                }
            }
        })
        .await
    }
}

impl Comparison {
    pub fn exchange(&self) -> [u8; 32] {
        self.decision.selected.exchange
    }

    pub fn code(&self) -> [u8; 6] {
        *self.code
    }
    pub fn device(&self) -> Result<[u8; 32]> {
        device(self.client)
    }
    pub async fn disconnected(&mut self) -> Error {
        self.decision.unexpected().await
    }
    pub async fn reject(self) {
        self.close(CloseReason::Rejected).await;
    }
    pub async fn close(self, reason: CloseReason) {
        self.decision.notify(reason).await;
    }
    /// Only the local approval dispatcher can request this transition. Its
    /// store transaction checks the live issuer, expiry and exact pending claim.
    pub async fn approve(self, authority: &dyn Authority) -> Result<ComputerSession> {
        let cancel = self.cancel.clone();
        self.commit(authority).await?.deliver(&cancel).await
    }

    /// The owner decision is final when this returns. A host can now move
    /// delivery out of the invitation task and bind it to the new room.
    pub async fn commit(mut self, authority: &dyn Authority) -> Result<Committed> {
        let cancel = self.cancel.clone();
        let expires = self.expires;
        let outcome = bounded(expires, &cancel, async {
            if now()? >= self.wall {
                return Err(Error::Expired);
            }
            let room = Secret::generate()?;
            let grant = Grant {
                origin: self.origin,
                computer: self.computer,
                client_max: self.decision.selected.remote_max,
                computer_max: 1,
                version: 1,
                device: device(self.client)?,
                room: room.signing()?.verifying_key().to_bytes(),
            };
            let message = Message::Approved {
                room: encode(grant.room),
                device: encode(grant.device),
            };
            let next = ComputerGrant {
                grant,
                client: self.client,
                admission: self.admission,
                private_room: room.0,
            };
            authority.prepare(&next).await?;
            self.decision.require_turn()?;
            if cancel.is_cancelled() {
                return Err(Error::Cancelled);
            }
            if now()? >= self.wall || Instant::now() >= self.expires {
                return Err(Error::Expired);
            }
            drop(self.expiry);
            authority.commit(None, &next).await?;
            Ok(Committed {
                decision: self.decision,
                message,
            })
        })
        .await;
        match outcome {
            Err(Error::TimedOut) if Instant::now() >= expires => Err(Error::Expired),
            other => other,
        }
    }
}

/// A durable approval is independent of the original invitation and issuer.
pub struct Committed {
    decision: Decision,
    message: Message,
}

impl Committed {
    /// A lost reply leaves the saved grant available for reconnect.
    pub async fn deliver(mut self, room: &CancellationToken) -> Result<ComputerSession> {
        bounded(dial_deadline(), room, self.decision.send(self.message)).await?;
        Ok(ComputerSession::start(self.decision))
    }
}

pub struct ComputerSession {
    pub connection: Arc<Connection>,
    notification: tokio::sync::oneshot::Sender<CloseReason>,
}
impl ComputerSession {
    fn start(decision: Decision) -> Self {
        let (notification, rx) = tokio::sync::oneshot::channel();
        Self {
            connection: decision.serve(rx),
            notification,
        }
    }
    /// Remove the grant and prevent further dispatch before this best-effort
    /// notification. Local invalidation must never wait for its delivery.
    pub fn revoked(self) {
        self.close(CloseReason::Revoked);
    }

    pub fn close(self, reason: CloseReason) {
        self.connection.end_application();
        let _ = self.notification.send(reason);
    }
}
