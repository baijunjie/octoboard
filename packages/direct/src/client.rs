use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, LazyLock, Mutex},
};

use crate::clock::Instant;
use futures_util::future::BoxFuture;
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{
    decision::{device, Decision},
    invitation::Invitation,
    signal::{bounded, dial_deadline, Attempt, Context, Mode, Trust},
    streams::Duplex,
    wire::*,
    CancellationToken, ClientStream, Connection, Error, Grant, Network, Profile, Result, Role,
    SecretLink, Target,
};

// The room, computer and per-target device identify one grant across signed
// version updates. Only authenticated decision records can add a tombstone.
#[derive(Copy, Clone, PartialEq, Eq, Hash)]
pub(crate) struct GrantId([u8; 32], [u8; 32], [u8; 32]);
static REVOKED: LazyLock<Mutex<HashSet<GrantId>>> = LazyLock::new(Mutex::default);

impl GrantId {
    fn of(g: &Grant) -> Self {
        Self(g.computer, g.device, g.room)
    }
    pub fn check(self) -> Result<()> {
        if REVOKED.lock().map_err(|_| Error::Internal)?.contains(&self) {
            Err(Error::Revoked)
        } else {
            Ok(())
        }
    }
    pub fn revoke(self) {
        REVOKED
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(self);
    }
}

pub type ClientResult<T> = Result<T>;

pub trait Client: Send + Sync {
    fn inspect(&self, uri: &str) -> ClientResult<Target>;
    fn pair(
        &self,
        uri: SecretLink,
        profile: Profile,
        cancel: CancellationToken,
    ) -> BoxFuture<'_, ClientResult<Box<dyn Provisional>>>;
    fn reconnect(
        &self,
        grant: Grant,
        cancel: CancellationToken,
    ) -> BoxFuture<'_, ClientResult<Box<dyn Session>>>;
}

pub trait Provisional: Send {
    fn code(&self) -> [u8; 6];
    fn wait_for_approval(
        self: Box<Self>,
        cancel: CancellationToken,
    ) -> BoxFuture<'static, ClientResult<(Grant, Box<dyn Session>)>>;
}
pub trait Session: Send + Sync {
    fn open(&self) -> BoxFuture<'_, ClientResult<Box<dyn ClientStream>>>;
    fn close(&self);
}

/// Implement in the application's protected store. Spend is durable and
/// atomic, including the saved-pin check. Commit must compare the exact live
/// previous grant, even if the negotiated version did not change.
pub trait ClientStore: Send + Sync {
    fn spend<'a>(
        &'a self,
        target: &'a Target,
        digest: [u8; 32],
        retain_until: i64,
    ) -> BoxFuture<'a, Result<()>>;
    fn load<'a>(&'a self, grant: &'a Grant) -> BoxFuture<'a, Result<Zeroizing<Vec<u8>>>>;
    fn commit<'a>(
        &'a self,
        previous: Option<&'a Grant>,
        grant: &'a Grant,
        keys: &'a [u8],
    ) -> BoxFuture<'a, Result<()>>;
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Keys {
    admission: Secret,
    #[serde(with = "binary")]
    grant_hash: [u8; 32],
    identity: Secret,
}

impl Keys {
    pub(crate) fn parse(raw: &[u8], grant: &Grant) -> Result<Self> {
        if raw.len() > 1024 || raw.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
            return Err(Error::Identity);
        }
        let keys: Self = serde_json::from_slice(raw).map_err(|_| Error::Identity)?;
        let id = keys.identity.signing()?.verifying_key().to_bytes();
        let admission = keys.admission.signing()?.verifying_key().to_bytes();
        if !bool::from(keys.grant_hash.ct_eq(&grant.digest()?))
            || device(id)? != grant.device
            || id == admission
            || [id, admission]
                .iter()
                .any(|k| *k == grant.computer || *k == grant.room)
        {
            return Err(Error::Identity);
        }
        Ok(keys)
    }

    async fn commit(
        mut self,
        store: &dyn ClientStore,
        previous: Option<&Grant>,
        grant: &Grant,
    ) -> Result<()> {
        grant.validate()?;
        self.grant_hash = grant.digest()?;
        let bytes = json(&self)?;
        store.commit(previous, grant, &bytes).await
    }
}

struct Scan {
    expires: Instant,
    retain_until: i64,
    spent: bool,
}

#[derive(Default)]
pub(crate) struct Scans(Mutex<HashMap<[u8; 32], Scan>>);

impl Scans {
    fn visit(&self, link: &crate::invitation::Inspected, spend: bool) -> Result<Instant> {
        let wall = now()?;
        let mut scans = self.0.lock().map_err(|_| Error::Internal)?;
        scans.retain(|_, s| s.retain_until > wall);
        if spend && !scans.contains_key(&link.digest) {
            return Err(Error::Invalid);
        }
        if scans.len() >= 128 && !scans.contains_key(&link.digest) {
            return Err(Error::Limit);
        }
        let scan = scans.entry(link.digest).or_insert(Scan {
            expires: link.expires,
            retain_until: link.target.expires_at + SKEW,
            spent: false,
        });
        require(!scan.spent)?;
        scan.expires = scan.expires.min(link.expires);
        if Instant::now() >= scan.expires {
            return Err(Error::Expired);
        }
        scan.spent = spend;
        Ok(scan.expires)
    }
}

pub struct DirectClient {
    pub(crate) store: Arc<dyn ClientStore>,
    pub(crate) network: Arc<dyn Network>,
    pub(crate) scans: Arc<Scans>,
}

static DIALS: Semaphore = Semaphore::const_new(4);

impl DirectClient {
    pub fn new(store: Arc<dyn ClientStore>, network: Arc<dyn Network>) -> Self {
        Self {
            store,
            network,
            scans: Arc::default(),
        }
    }

    async fn dial(
        &self,
        attempt: &Attempt<'_>,
        expires_at: i64,
    ) -> Result<crate::signal::Prepared> {
        let client = encode(attempt.admission.verifying_key().to_bytes());
        let authorization =
            attempt
                .context
                .admission(Role::Client, &client, attempt.admission, expires_at)?;
        let mail = self
            .network
            .connect(
                &attempt.context.origin,
                attempt.trust.pin().ok_or(Error::Invalid)?,
                authorization,
            )
            .await?;
        self.establish(attempt, mail).await
    }

    async fn establish(
        &self,
        attempt: &Attempt<'_>,
        mut mail: Box<dyn crate::Mailbox>,
    ) -> Result<crate::signal::Prepared> {
        mail.expect_proof_by(attempt.deadline);
        let paths = attempt
            .introduce(&mut *mail, &*self.network, None, None)
            .await?;
        drop(mail);
        paths
            .prepare(|| async {
                if attempt.cancel.is_cancelled() {
                    Err(Error::Cancelled)
                } else {
                    Ok(())
                }
            })
            .await
    }
}

impl Client for DirectClient {
    fn inspect(&self, uri: &str) -> Result<Target> {
        let link = Invitation::parse(uri, now()?)?;
        self.scans.visit(&link, false)?;
        Ok(link.target)
    }

    fn pair(
        &self,
        uri: SecretLink,
        profile: Profile,
        cancel: CancellationToken,
    ) -> BoxFuture<'_, Result<Box<dyn Provisional>>> {
        Box::pin(async move {
            let started = now()?;
            let deadline = dial_deadline();
            let link = Invitation::parse(uri.expose(), started)?;
            drop(uri);
            name(&profile.name)?;
            if cancel.is_cancelled() {
                return Err(Error::Cancelled);
            }
            let _dial = DIALS.try_acquire().map_err(|_| Error::Limit)?;
            self.network
                .check_retry(&link.target.origin, link.target.computer)?;
            let expires = self.scans.visit(&link, true)?;
            self.store
                .spend(&link.target, link.digest, link.target.expires_at + SKEW)
                .await?;
            let deadline = deadline.min(expires);
            let setup = async {
                let keys = Keys {
                    identity: Secret::generate()?,
                    admission: Secret::generate()?,
                    grant_hash: [0; 32],
                };
                let identity = keys.identity.signing()?;
                let permanent = keys.admission.signing()?.verifying_key().to_bytes();
                let invite = &link.invitation;
                let admission = invite.admission()?;
                let life = expires
                    .saturating_duration_since(Instant::now())
                    .as_millis() as i64;
                let context = Context {
                    attempt: crate::lan::attempt()?,
                    deadline: started + life.min(12_000),
                    invitation: Some(encode(link.digest)),
                    mode: Mode::Pair,
                    origin: invite.origin.clone(),
                    room: invite.room.clone(),
                    v: 1,
                };
                let attempt = Attempt {
                    context,
                    identity: &identity,
                    admission: &admission,
                    remote_admission: key(&invite.room)?,
                    trust: Trust::Invitation {
                        secret: &invite.secret.0,
                        computer: link.target.computer,
                    },
                    deadline,
                    cancel: cancel.child_token(),
                };
                let prepared = self.dial(&attempt, started + life.min(30_000)).await?;
                let mut decision = Decision::new(prepared.select().await?, true).await?;
                let code = decision
                    .enroll(profile, permanent, &invite.secret.0)
                    .await?;
                let disarm = CancellationToken::new();
                let timer = disarm.clone();
                let lifetime = attempt.cancel;
                tokio::spawn(async move {
                    tokio::select! {
                        biased;
                        _ = timer.cancelled() => {},
                        _ = crate::clock::sleep_until(expires) => lifetime.cancel(),
                    }
                });
                let pending = Pending {
                    code: Zeroizing::new(code),
                    expires,
                    wall: invite.expires_at + SKEW,
                    disarm: disarm.drop_guard(),
                    decision,
                    keys,
                    origin: invite.origin.clone(),
                    device: device(identity.verifying_key().to_bytes())?,
                    pair_room: attempt.remote_admission,
                    store: self.store.clone(),
                };
                Ok(Box::new(pending) as Box<dyn Provisional>)
            };
            let outcome = bounded(deadline, &cancel, setup).await;
            if outcome.is_err() && Instant::now() >= expires {
                Err(Error::Expired)
            } else {
                outcome
            }
        })
    }

    fn reconnect(
        &self,
        grant: Grant,
        cancel: CancellationToken,
    ) -> BoxFuture<'_, Result<Box<dyn Session>>> {
        Box::pin(async move {
            let id = GrantId::of(&grant);
            id.check()?;
            let _dial = DIALS.try_acquire().map_err(|_| Error::Limit)?;
            let deadline = dial_deadline();
            let started = now()?;
            bounded(deadline, &cancel, async {
                grant.validate()?;
                if grant.client_max != 1 {
                    return Err(Error::Incompatible);
                }
                let keys = Keys::parse(&self.store.load(&grant).await?, &grant)?;
                let identity = keys.identity.signing()?;
                let admission = keys.admission.signing()?;
                let context = Context {
                    attempt: crate::lan::attempt()?,
                    deadline: started + 12_000,
                    invitation: None,
                    mode: Mode::Reconnect,
                    origin: grant.origin.clone(),
                    room: encode(grant.room),
                    v: 1,
                };
                let attempt = Attempt {
                    context,
                    identity: &identity,
                    admission: &admission,
                    remote_admission: grant.room,
                    trust: Trust::Reconnect {
                        pin: grant.computer,
                        local_max: grant.client_max,
                        remote_max: grant.computer_max,
                    },
                    deadline,
                    cancel: cancel.child_token(),
                };
                let public = self.dial(&attempt, started + 30_000);
                let prepared = if self.network.local_discovery() {
                    let local = async {
                        let mail = crate::offline::connect(&grant).await?;
                        let mut local = Attempt {
                            context: attempt.context.clone(),
                            cancel: attempt.cancel.child_token(),
                            ..attempt
                        };
                        local.context.attempt = crate::lan::attempt()?;
                        self.establish(&local, mail).await
                    };
                    crate::offline::local_first(local, public).await?
                } else {
                    public.await?
                };
                // Only the winner may send SELECT or resume the grant.
                let mut decision = Decision::new(prepared.select().await?, true).await?;
                if let Err(error) = decision.resume(grant.device).await {
                    if error == Error::Revoked {
                        id.revoke();
                    }
                    return Err(error);
                }
                id.check()?;
                let mut updated = grant.clone();
                updated.computer_max = decision.selected.remote_max;
                keys.commit(&*self.store, Some(&grant), &updated).await?;
                id.check()?;
                Ok(Active::start(decision, id))
            })
            .await
        })
    }
}

struct Pending {
    code: Zeroizing<[u8; 6]>,
    expires: Instant,
    wall: i64,
    disarm: tokio_util::sync::DropGuard,
    decision: Decision,
    keys: Keys,
    origin: String,
    device: [u8; 32],
    pair_room: [u8; 32],
    store: Arc<dyn ClientStore>,
}

impl Provisional for Pending {
    fn code(&self) -> [u8; 6] {
        *self.code
    }
    fn wait_for_approval(
        self: Box<Self>,
        cancel: CancellationToken,
    ) -> BoxFuture<'static, Result<(Grant, Box<dyn Session>)>> {
        Box::pin(async move {
            let Self {
                mut decision,
                expires,
                wall,
                disarm,
                keys,
                origin,
                device,
                pair_room,
                store,
                ..
            } = *self;
            let approval = bounded(expires, &cancel, async {
                if now()? >= wall {
                    return Err(Error::Expired);
                }
                let room = decision.approved(device).await?;
                if now()? >= wall || Instant::now() >= expires {
                    return Err(Error::Expired);
                }
                require(
                    room != pair_room
                        && room != keys.admission.signing()?.verifying_key().to_bytes()
                        && room != keys.identity.signing()?.verifying_key().to_bytes(),
                )?;
                let grant = Grant {
                    origin,
                    computer: decision.selected.peer,
                    version: 1,
                    client_max: 1,
                    computer_max: decision.selected.remote_max,
                    room,
                    device,
                };
                Ok(grant)
            })
            .await;
            if Instant::now() >= expires || now()? >= wall {
                return Err(Error::Expired);
            }
            let grant = approval?;
            // The peer has committed and the approval was verified in time.
            // Never race a durable store commit against the invitation timer.
            drop(disarm);
            keys.commit(&*store, None, &grant).await?;
            let id = GrantId::of(&grant);
            id.check()?;
            Ok((grant, Active::start(decision, id)))
        })
    }
}

struct Active {
    id: GrantId,
    connection: Arc<Connection>,
    ending: crate::streams::Ending,
    streams: Arc<Semaphore>,
}
impl Active {
    fn start(decision: Decision, id: GrantId) -> Box<dyn Session> {
        let (connection, ending) = decision.activate(id);
        Box::new(Self {
            id,
            connection,
            ending,
            streams: Arc::new(Semaphore::new(15)),
        })
    }
}

impl Session for Active {
    fn open(&self) -> BoxFuture<'_, Result<Box<dyn ClientStream>>> {
        Box::pin(async move {
            self.id.check()?;
            if let Some(&reason) = self.ending.peek() {
                return Err(reason);
            }
            let permit = self
                .streams
                .clone()
                .try_acquire_owned()
                .map_err(|_| Error::Limit)?;
            let opened = match self.connection.open().await {
                Err(Error::Cancelled | Error::Closed) => return Err(self.ending.clone().await),
                result => result?,
            };
            self.id.check()?;
            Ok(Box::new(Duplex::new(
                opened,
                permit,
                self.id,
                self.connection.stream_end(self.ending.clone()),
            )) as Box<dyn ClientStream>)
        })
    }
    fn close(&self) {
        self.connection.close();
    }
}
