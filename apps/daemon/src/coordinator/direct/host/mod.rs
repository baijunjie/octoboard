//! Direct management and the local registration lifecycle. The claim serializes
//! roster changes with admission. Neither a network wait nor a key store call holds it.
pub(crate) mod cleanup;
mod keys;
mod local;
mod pairing;
mod rooms;
mod sessions;
#[cfg(test)]
mod tests;

#[cfg(test)]
use crate::server::{
    access::Admission,
    direct::{control_caller, streams},
};

use crate::{
    authority::Principal,
    coordinator::direct::Refusal,
    protocol::{
        DirectChannel, DirectDevice, DirectDeviceKind, DirectFailure, DirectOperation,
        DirectResult, DirectService, DirectSource, Event,
    },
    state::AppState,
    store::direct::{Device, Host},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use futures_util::{future::BoxFuture, FutureExt};
use keys::Keys;
use octoboard_direct::clock::Instant;
use octoboard_direct::{
    computer::Registration, CancellationToken, DeviceKind, Error, Network, Rendezvous,
};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio_util::task::TaskTracker;

type Answer = Result<DirectResult, Refusal>;
type Id = [u8; 32];

#[cfg(test)]
thread_local! {
    static SAVE_WAIT_OVERRIDE: std::cell::Cell<Option<Duration>> = const { std::cell::Cell::new(None) };
}

fn save_wait() -> Duration {
    #[cfg(test)]
    {
        SAVE_WAIT_OVERRIDE
            .with(std::cell::Cell::get)
            .unwrap_or(crate::test_support::PATIENCE)
    }
    #[cfg(not(test))]
    Duration::from_millis(300)
}

/// No roster lock is held while the blocking pool, connection or SQLite
/// writer is busy. Only run the final authority check once the write can start.
async fn write_roster<T: Send + 'static>(
    state: &Arc<AppState>,
    apply: impl FnOnce(crate::store::direct::DirectWrite<'_>, &Arc<AppState>) -> Result<T, Refusal>
        + Send
        + 'static,
) -> Result<T, Refusal> {
    let until = tokio::time::Instant::now() + save_wait();
    let cancelled = CancellationToken::new();
    let _guard = cancelled.clone().drop_guard();
    let mut operation = Some(apply);
    loop {
        // A roster transaction owns its own SQLite hooks. The callback rechecks the
        // issuer under the live claim, and any new room outlives the issuing grant.
        let writer = state.daemon_state();
        let cancel = cancelled.clone();
        let (saved, pending) = tokio::task::spawn_blocking(move || {
            let result = writer.store.try_direct_write(|db| {
                if cancel.is_cancelled() {
                    return Err(Refusal::Cancelled);
                }
                operation
                    .take()
                    .expect("only a reservation consumes the operation")(db, &writer)
            });
            (result, operation)
        })
        .await
        .map_err(|_| Refusal::Storage("other"))?;
        if let Some(result) = saved.map_err(Refusal::storage)? {
            return result;
        }
        operation = pending;
        if let Some(service) = state.direct.get() {
            if service.stopping.is_cancelled() {
                return Err(Refusal::Stopping);
            }
            #[cfg(test)]
            service.writer_busy.notify_one();
        }
        if tokio::time::Instant::now() >= until {
            return Err(Refusal::Storage("other"));
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

fn encode(id: Id) -> String {
    URL_SAFE_NO_PAD.encode(id)
}

fn random() -> Result<String, Refusal> {
    let mut bytes = [0; 32];
    crate::platform::random::fill(&mut bytes).map_err(|_| Refusal::KeyUnavailable)?;
    Ok(encode(bytes))
}

fn display(kind: DeviceKind) -> DirectDeviceKind {
    match kind {
        DeviceKind::Phone => DirectDeviceKind::Phone,
        DeviceKind::Tablet => DirectDeviceKind::Tablet,
        DeviceKind::Computer => DirectDeviceKind::Computer,
        DeviceKind::Unknown => DirectDeviceKind::Unknown,
    }
}

fn receipt(device: &Device, connected: bool, current: bool) -> DirectDevice {
    DirectDevice {
        device: encode(device.grant.device),
        name: device.profile.name.clone(),
        kind: display(device.profile.kind),
        connected,
        current: current.then_some(true),
        paired_at: device.paired_at,
        last_used_at: device.last_used_at,
        source: DirectSource {
            channel: if device.shared_owner {
                DirectChannel::SharedOwner
            } else {
                DirectChannel::Local
            },
        },
    }
}

/// One control upgrade. Clones in handlers cannot extend its lifetime.
#[derive(Clone)]
pub(crate) struct Caller {
    principal: Principal,
    revoked: Arc<dyn Fn() -> BoxFuture<'static, ()> + Send + Sync>,
    connection: String,
    gone: CancellationToken,
}

impl Caller {
    pub(crate) fn new(
        principal: Principal,
        gone: CancellationToken,
        revoked: impl Fn() -> BoxFuture<'static, ()> + Send + Sync + 'static,
    ) -> Self {
        Self {
            principal,
            revoked: Arc::new(revoked),
            connection: uuid::Uuid::new_v4().to_string(),
            gone,
        }
    }
    /// Whether both came over the same control connection.
    pub(crate) fn same_connection(&self, other: &Self) -> bool {
        self.connection == other.connection
    }
    pub(crate) fn current(&self) -> bool {
        !self.gone.is_cancelled() && (self.revoked)().now_or_never().is_none()
    }
}

struct Room {
    local: Option<local::Sender>,
    live: CancellationToken,
    connected: usize,
    online: bool,
    failure: Option<DirectFailure>,
}

/// The entry layer supplies the application protocol for an authenticated connection.
/// The host retains the authority to close the session and tracks every spawned stream.
pub(crate) type Dispatch = fn(
    Arc<AppState>,
    Id,
    CancellationToken,
    Arc<octoboard_direct::Connection>,
    TaskTracker,
) -> BoxFuture<'static, ()>;

pub(crate) struct Service {
    dispatch: Dispatch,
    keys: Keys,
    network: Arc<dyn Network>,
    tasks: TaskTracker,
    stopping: CancellationToken,
    live: Mutex<Live>,
    room_added: tokio::sync::Notify,
    registration: Mutex<tokio::time::Instant>,
    changed: tokio::sync::watch::Sender<u64>,
    retry_released: tokio::sync::watch::Sender<()>,
    #[cfg(test)]
    retrying_save: tokio::sync::Notify,
    #[cfg(test)]
    writer_busy: tokio::sync::Notify,
}

struct Live {
    host: Host,
    revision: String,
    enabled: CancellationToken,
    rooms: HashMap<Id, Room>,
    pending: Option<pairing::Pending>,
    spent: Vec<pairing::Spent>,
    stopped: bool,
    unsaved: usize,
    unreadable: Option<Refusal>,
    start: Instant,
}

impl Live {
    fn add_room(&mut self, device: Id) {
        self.rooms.insert(
            device,
            Room {
                local: None,
                live: self.enabled.child_token(),
                connected: 0,
                online: false,
                failure: None,
            },
        );
    }
    fn notify(&self, state: &AppState) {
        state.broadcast(Event::DirectAccessChanged {
            revision: self.revision.clone(),
        });
    }

    fn report(&self) -> (DirectService, Option<DirectFailure>) {
        if !self.host.enabled {
            return (DirectService::Off, None);
        }
        if self.pending.as_ref().is_some_and(|p| p.registered)
            || self.rooms.is_empty()
            || self.rooms.values().any(|r| r.online)
        {
            return (DirectService::Online, None);
        }
        // A shared retry delay can leave another room waiting for its first attempt.
        if self
            .rooms
            .values()
            .any(|r| r.failure == Some(DirectFailure::ServiceLimited))
        {
            return (DirectService::Offline, Some(DirectFailure::ServiceLimited));
        }
        if self.rooms.values().any(|r| r.failure.is_none()) {
            return (DirectService::Connecting, None);
        }
        (
            DirectService::Offline,
            self.rooms.values().find_map(|r| r.failure),
        )
    }
    fn check(&self, caller: &Caller, op: &DirectOperation) -> Result<(), Refusal> {
        if self.stopped {
            return Err(Refusal::Stopping);
        }
        if let Some(error) = self.unreadable {
            return Err(error);
        }
        if !caller.current() {
            return Err(Refusal::Forbidden);
        }
        self.authorize(caller, op)?;
        if self.unsaved > 0
            && matches!(
                op,
                DirectOperation::Enable { .. }
                    | DirectOperation::Issue { .. }
                    | DirectOperation::Approve { .. }
            )
        {
            return Err(
                if !self.host.enabled && !matches!(op, DirectOperation::Enable { .. }) {
                    Refusal::Disabled
                } else {
                    Refusal::Storage("other")
                },
            );
        }
        Ok(())
    }
    fn applied(&self) -> Answer {
        Ok(DirectResult::Applied {
            revision: self.revision.clone(),
        })
    }
}

pub(crate) fn start(state: &Arc<AppState>, data: PathBuf, dispatch: Dispatch) {
    if install_with(state, data, Arc::new(Rendezvous::default()), dispatch).is_err() {
        tracing::warn!("Direct storage unavailable, admission is closed");
    }
}

#[cfg(test)]
fn install(state: &Arc<AppState>, data: PathBuf, network: Arc<dyn Network>) -> Result<(), Refusal> {
    install_with(state, data, network, streams::dispatch)
}

fn install_with(
    state: &Arc<AppState>,
    data: PathBuf,
    network: Arc<dyn Network>,
    dispatch: Dispatch,
) -> Result<(), Refusal> {
    let records = read_host(&state.store);
    let unreadable = records.as_ref().err().copied();
    let (host, retired) = records.unwrap_or_default();
    let mut live = Live {
        host,
        revision: random()?,
        enabled: CancellationToken::new(),
        rooms: HashMap::new(),
        pending: None,
        spent: Vec::new(),
        stopped: false,
        unsaved: 0,
        unreadable,
        start: Instant::now(),
    };
    if live.host.enabled {
        for row in live.host.devices.clone() {
            live.add_room(row.grant.device);
        }
    }
    let service = Arc::new(Service {
        dispatch,
        live: Mutex::new(live),
        network,
        keys: Keys::new(data, &state.store),
        tasks: TaskTracker::new(),
        stopping: CancellationToken::new(),
        room_added: tokio::sync::Notify::new(),
        registration: Mutex::new(tokio::time::Instant::now()),
        changed: tokio::sync::watch::channel(0).0,
        retry_released: tokio::sync::watch::channel(()).0,
        #[cfg(test)]
        retrying_save: tokio::sync::Notify::new(),
        #[cfg(test)]
        writer_busy: tokio::sync::Notify::new(),
    });
    state
        .direct
        .set(service.clone())
        .map_err(|_| Refusal::Unavailable)?;
    if unreadable.is_some() {
        let worker = service.clone();
        let state = state.daemon_state();
        service.tasks.spawn(async move {
            let mut pause = Duration::from_secs(1);
            loop {
                tokio::select! {
                    _ = worker.stopping.cancelled() => return,
                    _ = tokio::time::sleep(pause) => {}
                }
                let store = state.store.clone();
                if let Ok(Ok((host, retired))) =
                    tokio::task::spawn_blocking(move || read_host(&store)).await
                {
                    {
                        let mut live = worker.live.lock().unwrap();
                        if live.stopped {
                            return;
                        }
                        if host.enabled {
                            for row in &host.devices {
                                live.add_room(row.grant.device);
                            }
                        }
                        live.host = host;
                        live.unreadable = None;
                        live.notify(&state);
                    }
                    worker.reconcile(&state, retired);
                    return;
                }
                pause = (pause * 2).min(Duration::from_secs(60));
            }
        });
    } else {
        service.reconcile(state, retired);
    }
    Ok(())
}

// Snapshot orphan references before making the service available. A concurrent
// approval can then stage a new key without a startup sweep deleting it.
fn read_host(store: &crate::store::Store) -> Result<(Host, Vec<String>), Refusal> {
    let host = store.direct_host().map_err(Refusal::storage)?;
    let retired = store
        .direct_key_references(true)
        .map_err(Refusal::storage)?;
    Ok((host, retired))
}

pub(crate) async fn stop(state: &AppState) {
    if let Some(service) = state.direct.get() {
        {
            let mut live = service.live.lock().unwrap();
            live.stopped = true;
            service.stopping.cancel();
            live.enabled.cancel();
        }
        service.tasks.close();
        if tokio::time::timeout(Duration::from_secs(2), service.tasks.wait())
            .await
            .is_err()
        {
            tracing::warn!("Direct shutdown timed out while draining tasks");
        }
    }
}

impl Service {
    fn reconcile(self: &Arc<Self>, state: &Arc<AppState>, retired: Vec<String>) {
        for reference in retired {
            self.discard(reference);
        }
        self.restore(state);
    }

    pub(crate) async fn handle(
        self: &Arc<Self>,
        state: &Arc<AppState>,
        caller: &Caller,
        op: DirectOperation,
    ) -> Answer {
        use DirectOperation::*;
        let saving = {
            let mut live = self.live.lock().unwrap();
            live.check(caller, &op)?;
            let host = &live.host;
            match &op {
                Status => {
                    let (service, failure) = live.report();
                    return Ok(DirectResult::Status {
                        revision: live.revision.clone(),
                        enabled: host.enabled,
                        service,
                        failure,
                        origin: host.origin.clone().unwrap_or_else(|| {
                            include_str!("../../../../../../contracts/direct/v1/default-origin.txt")
                                .trim()
                                .to_owned()
                        }),
                    });
                }
                List => {
                    return Ok(DirectResult::Devices {
                        revision: live.revision.clone(),
                        devices: host
                            .devices
                            .iter()
                            .map(|d| {
                                receipt(
                                    d,
                                    live.rooms
                                        .get(&d.grant.device)
                                        .is_some_and(|r| r.connected > 0),
                                    caller.principal == Principal::Paired(d.grant.device),
                                )
                            })
                            .collect(),
                    })
                }
                Disable { .. } => {
                    let revision = random()?;
                    live.enabled.cancel();
                    live.pending = None;
                    live.rooms.clear();
                    live.host.enabled = false;
                    live.revision = revision;
                    live.notify(state);
                    Some(self.disconnected(state, &mut live, None))
                }
                Revoke { device, .. } => {
                    let index = host
                        .devices
                        .iter()
                        .position(|d| encode(d.grant.device) == *device)
                        .ok_or(Refusal::UnknownDevice)?;
                    let row = &host.devices[index];
                    if caller.principal == Principal::Paired(row.grant.device) {
                        return Err(Refusal::Forbidden);
                    }
                    let token = live
                        .rooms
                        .get(&row.grant.device)
                        .map(|r| r.live.clone())
                        .unwrap_or_default();
                    let revision = random()?;
                    token.cancel();
                    self.retire(row.clone());
                    let removed = live.host.devices.remove(index);
                    live.rooms.remove(&removed.grant.device);
                    live.revision = revision;
                    live.notify(state);
                    Some(self.disconnected(state, &mut live, Some(removed)))
                }
                Pending { .. } => return live.pending.as_ref().ok_or(Refusal::Cancelled)?.view(),
                Cancel { .. } => {
                    if let Some(pending) = live.pending.take() {
                        pending.cancel.cancel();
                    }
                    return live.applied();
                }
                _ => None,
            }
        };
        if let Some(reply) = saving {
            return match tokio::time::timeout(save_wait(), reply).await {
                Ok(Ok(answer)) => answer,
                _ => Err(Refusal::Unsaved),
            };
        }
        match &op {
            Enable { origin, .. } => self.enable(state, caller, &op, origin).await,
            Issue { detached, .. } => self.issue(state, caller, &op, *detached).await,
            Rename { .. } => {
                let service = self.clone();
                let caller = caller.clone();
                write_roster(state, move |db, state| {
                    let mut live = service.live.lock().unwrap();
                    live.check(&caller, &op)?;
                    let Rename { device, name, .. } = op else {
                        unreachable!()
                    };
                    let name = name.trim();
                    Registration::validate_display(name).map_err(|_| Refusal::InvalidName)?;
                    let row = live
                        .host
                        .devices
                        .iter_mut()
                        .find(|row| encode(row.grant.device) == device)
                        .ok_or(Refusal::UnknownDevice)?;
                    let revision = random()?;
                    let mut profile = row.profile.clone();
                    profile.name = name.to_owned();
                    db.rename_direct(row, &profile).map_err(Refusal::storage)?;
                    row.profile = profile;
                    live.revision = revision;
                    live.notify(state);
                    live.applied()
                })
                .await
            }
            Approve { .. } | Reject { .. } => self.decide(caller, op).await,
            _ => unreachable!(),
        }
    }

    /// The live roster has already lost the grant. Fence re-enablement and
    /// replacement grants until all pending writes reach this database.
    fn disconnected(
        self: &Arc<Self>,
        state: &Arc<AppState>,
        live: &mut Live,
        removed: Option<Device>,
    ) -> tokio::sync::oneshot::Receiver<Answer> {
        let (reply, outcome) = tokio::sync::oneshot::channel();
        live.unsaved += 1;
        let service = self.clone();
        let state = state.daemon_state();
        self.tasks.spawn(async move {
            // The task owns the retry even if the owner's socket disappears.
            let mut delay = Duration::from_millis(10);
            let mut stop_deadline = None;
            loop {
                let store = state.store.clone();
                let row = removed.clone();
                let saved =
                    tokio::task::spawn_blocking(move || store.disconnect_direct(row.as_ref()))
                        .await;
                if matches!(saved, Ok(Ok(()))) {
                    let mut claim = service.live.lock().unwrap();
                    claim.unsaved -= 1;
                    claim.notify(&state);
                    let _ = reply.send(claim.applied());
                    return;
                }
                if stop_deadline.is_some_and(|end| Instant::now() >= end) {
                    tracing::warn!(?saved, "could not persist Direct shutdown changes");
                    return;
                }
                // The request owns the receiver until its wait ends. Starting
                // backoff any earlier can miss a lock released during that wait.
                if stop_deadline.is_none() && reply.is_closed() {
                    if delay < Duration::from_secs(1) {
                        tracing::warn!(?saved, "Direct access blocked locally, retrying storage");
                    }
                    delay = (delay * 2).clamp(Duration::from_secs(1), Duration::from_secs(60));
                }
                #[cfg(test)]
                service.retrying_save.notify_one();
                tokio::select! {
                    biased;
                    _ = service.stopping.cancelled(), if stop_deadline.is_none() => {
                        // A final checkout can coincide with retiring the key.
                        stop_deadline = Some(Instant::now() + Duration::from_millis(200));
                        delay = Duration::from_millis(10);
                    },
                    _ = tokio::time::sleep(delay) => {},
                }
            }
        });
        outcome
    }

    // A corrupt database reference must never authorize deleting the identity
    // or a different device's private key.
    fn retire(&self, row: Device) {
        let keys = self.keys.clone();
        self.tasks.spawn_blocking(move || {
            if keys
                .load_room(&row)
                .and_then(|_| keys.remove(&row.reference))
                .is_err()
            {
                tracing::warn!("could not remove retired Direct grant");
            }
        });
    }

    pub(crate) fn refresh_connections(&self, event: &mut Event) {
        let devices = match event {
            Event::DirectDevicePaired { device } => std::slice::from_mut(device),
            Event::DirectResult {
                result: DirectResult::Devices { devices, .. },
                ..
            } => devices.as_mut_slice(),
            _ => return,
        };
        let live = self.live.lock().unwrap();
        for device in devices {
            device.connected = live.rooms.iter().any(|(id, room)| {
                room.connected > 0 && !room.live.is_cancelled() && encode(*id) == device.device
            });
        }
    }

    fn discard(&self, reference: String) {
        let keys = self.keys.clone();
        self.tasks.spawn_blocking(move || {
            if keys.remove(&reference).is_err() {
                tracing::warn!("could not remove retired Direct material");
            }
        });
    }

    // Waking retry waiters must not displace registrations that a different
    // computer connection has already replaced.
    fn reopen(&self, origin: &str, computer: Id) {
        self.network.reopened(origin, computer);
        self.retry_released.send_modify(|_| {});
    }

    async fn enable(
        self: &Arc<Self>,
        state: &Arc<AppState>,
        caller: &Caller,
        op: &DirectOperation,
        origin: &str,
    ) -> Answer {
        if Registration::validate_service(origin).is_err() {
            return Err(Refusal::InvalidOrigin);
        }
        let previous = {
            let live = self.live.lock().unwrap();
            live.check(caller, op)?;
            if (live.host.enabled || !live.host.devices.is_empty())
                && live.host.origin.as_deref() != Some(origin)
            {
                return Err(Refusal::OriginPinned);
            }
            if live.host.enabled {
                let computer = live
                    .host
                    .identity
                    .as_ref()
                    .ok_or(Refusal::KeyUnavailable)?
                    .0;
                let result = live.applied();
                drop(live);
                self.reopen(origin, computer);
                return result;
            }
            live.host.identity.clone()
        };
        let keys = self.keys.clone();
        let service = self.clone();
        let (identity, staged) = self
            .tasks
            .spawn_blocking(move || {
                if let Some(saved) = previous {
                    keys.identity(&saved)?;
                    Ok::<_, Error>((saved, None))
                } else {
                    let private = Registration::generate_identity()?;
                    let pin = Registration::identity_pin(&private)?;
                    let reference = keys.reference();
                    keys.put(&reference, &private)?;
                    let staged = keys::Staged::new(service, reference.clone());
                    Ok(((pin, reference), Some(staged)))
                }
            })
            .await
            .map_err(|_| Refusal::KeyUnavailable)?
            .map_err(Refusal::from_storage)?;
        let computer = identity.0;
        let DirectOperation::Enable { revision, .. } = op else {
            unreachable!()
        };
        let op = DirectOperation::Enable {
            revision: revision.clone(),
            origin: origin.to_owned(),
        };
        let origin = origin.to_owned();
        let caller = caller.clone();
        let service = self.clone();
        write_roster(state, move |db, state| {
            let mut live = service.live.lock().unwrap();
            live.check(&caller, &op)?;
            let revision = random()?;
            db.enable_direct(&origin, &identity.0, &identity.1)
                .map_err(Refusal::storage)?;
            if let Some(staged) = staged {
                staged.publish();
            }
            live.host.identity = Some(identity);
            live.host.origin = Some(origin.clone());
            live.host.enabled = true;
            live.enabled = CancellationToken::new();
            for row in live.host.devices.clone() {
                live.add_room(row.grant.device);
            }
            live.revision = revision;
            live.notify(state);
            let result = live.applied();
            drop(live);
            service.reopen(&origin, computer);
            service.restore(state);
            result
        })
        .await
    }
}
