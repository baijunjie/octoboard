//! Each room has one reader. Registrations share one retry gate per computer,
//! including after a network transition. Active QUIC channels outlive discovery.
use super::*;
use futures_util::future::BoxFuture;
use octoboard_direct::{
    computer::{Authority, ComputerGrant, Incoming},
    Grant, Mailbox, Result,
};

#[cfg(test)]
thread_local! {
    static RECONNECT_WRITTEN: std::cell::RefCell<Option<Box<dyn FnOnce() + Send>>> = const { std::cell::RefCell::new(None) };
}

#[derive(PartialEq, Eq)]
pub(super) enum Purpose {
    Pair,
    Reconnect,
}

struct Reconnect {
    service: Arc<Service>,
    state: Arc<AppState>,
    row: Device,
    live: CancellationToken,
}

impl Authority for Reconnect {
    fn authorize(&self) -> BoxFuture<'_, Result<()>> {
        Box::pin(async move {
            if self.live.is_cancelled() {
                Err(Error::Revoked)
            } else {
                Ok(())
            }
        })
    }

    fn committed_client_max(&self, saved: &Grant) -> Result<u16> {
        let claim = self.service.live.lock().unwrap();
        if self.live.is_cancelled() {
            return Err(Error::Revoked);
        }
        let row = claim
            .host
            .devices
            .iter()
            .find(|row| row.grant.room == saved.room)
            .ok_or(Error::Revoked)?;
        let mut current = saved.clone();
        current.client_max = row.grant.client_max;
        if row.grant != current
            || row.client != self.row.client
            || row.admission != self.row.admission
        {
            return Err(Error::Identity);
        }
        Ok(current.client_max)
    }

    fn commit<'a>(
        &'a self,
        previous: Option<&'a Grant>,
        next: &'a ComputerGrant,
    ) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            #[cfg(test)]
            let written = RECONNECT_WRITTEN.with(|hook| hook.take());
            self.authorize().await?;
            let previous = previous.ok_or(Error::Identity)?;
            let (mut prior, identity) = {
                let claim = self.service.live.lock().unwrap();
                let row = claim
                    .host
                    .devices
                    .iter()
                    .find(|r| r.grant == *previous)
                    .ok_or(Error::Revoked)?;
                (
                    row.clone(),
                    claim.host.identity.clone().ok_or(Error::Identity)?,
                )
            };
            let service = self.service.clone();
            let updated = next.grant.clone();
            let private = next.private_room.clone();
            let (reference, staged) = self
                .service
                .tasks
                .spawn_blocking(move || {
                    let keys = &service.keys;
                    keys.identity(&identity)?;
                    let held = keys.load_room(&prior)?;
                    if *held.private_room != *private {
                        return Err(Error::Identity);
                    }
                    if prior.grant == updated {
                        return Ok((prior.reference, None));
                    }
                    prior.grant = updated;
                    prior.reference = keys.reference();
                    keys.save_room(&prior, &private)?;
                    let staged = keys::Staged::new(service, prior.reference.clone());
                    Ok((prior.reference, Some(staged)))
                })
                .await
                .map_err(|_| Error::Internal)??;
            let service = self.service.clone();
            // The next offer reads the floor under the same lock. A worker
            // still waiting for that lock cannot publish after cancellation.
            let live = self.live.child_token();
            let _cancel_on_drop = live.clone().drop_guard();
            let previous = previous.clone();
            let (updated, client, admission) = (next.grant.clone(), next.client, next.admission);
            write_roster(&self.state, move |db, state| {
                let mut claim = service.live.lock().unwrap();
                if live.is_cancelled() {
                    return Err(Refusal::Cancelled);
                }
                let row = claim
                    .host
                    .devices
                    .iter_mut()
                    .find(|r| r.grant == previous && r.client == client && r.admission == admission)
                    .ok_or(Refusal::Cancelled)?;
                let now = crate::time::now_millis();
                db.reconnect_direct(&previous, &updated, &row.reference, &reference, now)
                    .map_err(Refusal::storage)?;
                if let Some(staged) = staged {
                    staged.publish();
                    service.discard(std::mem::replace(&mut row.reference, reference));
                }
                row.grant = updated;
                row.last_used_at = Some(now);
                claim.notify(state);
                drop(claim);
                #[cfg(test)]
                if let Some(hook) = written {
                    hook();
                }
                Ok(())
            })
            .await
            .map_err(|error| match error {
                Refusal::Cancelled | Refusal::Stopping => Error::Revoked,
                _ => Error::Internal,
            })
        })
    }
}

impl Service {
    pub(super) fn restore(self: &Arc<Self>, state: &Arc<AppState>) {
        let (enabled, rows) = {
            let claim = self.live.lock().unwrap();
            if !claim.host.enabled {
                return;
            }
            (claim.enabled.clone(), claim.host.devices.clone())
        };
        self.discover(enabled.clone());
        self.watch_network(enabled);
        for row in rows {
            self.spawn_room(state, row);
        }
    }

    fn watch_network(self: &Arc<Self>, enabled: CancellationToken) {
        let changed = self.changed.clone();
        self.tasks.spawn(async move {
            let mut previous = None;
            loop {
                if enabled.is_cancelled() {
                    return;
                }
                let Ok(mut current) =
                    tokio::task::spawn_blocking(crate::platform::net::server_ips).await
                else {
                    return;
                };
                current.sort_unstable();
                let now = Instant::now();
                if let Some((addresses, wall)) = previous {
                    if current != addresses
                        || now.saturating_duration_since(wall) > Duration::from_secs(90)
                    {
                        changed.send_modify(|generation| *generation = generation.wrapping_add(1));
                    }
                }
                previous = Some((current, now));
                tokio::select! {
                    _ = enabled.cancelled() => return,
                    _ = tokio::time::sleep(Duration::from_secs(30)) => {}
                }
            }
        });
    }

    pub(super) async fn register(
        &self,
        reg: &Registration,
        origin: &str,
        computer: Id,
        purpose: Purpose,
        cancel: &CancellationToken,
    ) -> Result<Box<dyn Mailbox>> {
        // A remote hold never reserves an upgrade slot. Subscribe before
        // checking it so an explicit reopen cannot be lost between the two.
        let mut released = self.retry_released.subscribe();
        loop {
            let retry = self.network.retry_in(origin, computer);
            if !retry.is_zero() {
                if purpose == Purpose::Pair {
                    return Err(Error::Discovery);
                }
                tokio::select! {
                    _ = cancel.cancelled() => return Err(Error::Cancelled),
                    _ = released.changed() => {},
                    _ = tokio::time::sleep(retry.min(Duration::from_secs(30))) => {},
                }
                continue;
            }
            // Reserve only the next upgrade. A new invitation has priority
            // over all the sleeping reconnects when that slot opens.
            let pending = purpose == Purpose::Reconnect
                && self
                    .live
                    .lock()
                    .unwrap()
                    .pending
                    .as_ref()
                    .is_some_and(|p| !p.registered);
            let pause = {
                let mut next = self.registration.lock().unwrap();
                let now = tokio::time::Instant::now();
                let stagger = next.saturating_duration_since(now);
                if pending {
                    stagger.max(Duration::from_millis(100))
                } else if stagger.is_zero() {
                    *next = now + Duration::from_millis(2100);
                    break;
                } else {
                    stagger
                }
            };
            tokio::select! {
                _ = cancel.cancelled() => return Err(Error::Cancelled),
                _ = tokio::time::sleep(pause) => {},
            }
        }
        reg.register(&*self.network, cancel).await
    }

    pub(super) fn spawn_room(self: &Arc<Self>, state: &Arc<AppState>, row: Device) {
        let (tx, rx) = tokio::sync::mpsc::channel(2);
        let (live, identity) = {
            let mut claim = self.live.lock().unwrap();
            if !claim.host.devices.iter().any(|d| d.grant == row.grant) {
                return;
            }
            let Some(room) = claim.rooms.get_mut(&row.grant.device) else {
                return;
            };
            room.local = Some(tx);
            self.room_added.notify_one();
            (
                room.live.clone(),
                claim
                    .host
                    .identity
                    .clone()
                    .expect("an enabled host has an identity"),
            )
        };
        let worker = Reconnect {
            service: self.clone(),
            state: state.clone(),
            row,
            live: live.clone(),
        };
        self.tasks.spawn(async move {
            tokio::select! {
                biased;
                () = live.cancelled() => {}
                _ = worker.run(identity.clone()) => {}
                _ = worker.local(&identity,rx) => {}
            }
        });
    }
}

impl Reconnect {
    fn status(&self, failure: Option<Error>) {
        let mut claim = self.service.live.lock().unwrap();
        if self.live.is_cancelled() {
            return;
        }
        let Some(room) = claim.rooms.get_mut(&self.row.grant.device) else {
            return;
        };
        let reason = failure.map(|e| match e {
            Error::Identity | Error::Permission => DirectFailure::KeyUnavailable,
            Error::Incompatible => DirectFailure::Incompatible,
            Error::Limit => DirectFailure::ServiceLimited,
            _ => DirectFailure::Offline,
        });
        if room.failure != reason || room.online != reason.is_none() {
            room.online = reason.is_none();
            room.failure = reason;
            claim.notify(&self.state);
        }
    }

    fn connecting(&self) {
        let mut claim = self.service.live.lock().unwrap();
        if let Some(room) = claim.rooms.get_mut(&self.row.grant.device) {
            if !self.live.is_cancelled() && (room.online || room.failure.is_some()) {
                room.online = false;
                room.failure = None;
                claim.notify(&self.state);
            }
        }
    }

    async fn load_registration(&self, identity: &(Id, String)) -> Result<Registration> {
        let keys = self.service.keys.clone();
        // A prior resume may have raised the negotiated version and moved
        // the protected record. Only the current reference can be reloaded.
        let row = self
            .service
            .live
            .lock()
            .unwrap()
            .host
            .devices
            .iter()
            .find(|row| row.grant.room == self.row.grant.room)
            .cloned()
            .ok_or(Error::Revoked)?;
        let identity = identity.clone();
        tokio::task::spawn_blocking(move || {
            Registration::reconnect(&keys.identity(&identity)?, keys.load_room(&row)?)
        })
        .await
        .unwrap_or(Err(Error::Permission))
    }

    async fn local(
        &self,
        identity: &(Id, String),
        mut incoming: tokio::sync::mpsc::Receiver<Box<dyn Mailbox>>,
    ) {
        let mut registration = None;
        while let Some(mut mail) = incoming.recv().await {
            if registration.is_none() {
                registration = self.load_registration(identity).await.ok();
            }
            let Some(reg) = registration.as_mut() else {
                continue;
            };
            let outcome = tokio::time::timeout(
                Duration::from_secs(12),
                reg.accept(
                    &mut *mail,
                    &*self.service.network,
                    self,
                    CancellationToken::new(),
                ),
            )
            .await;
            if let Ok(Ok(Incoming::Ready(session))) = outcome {
                self.service
                    .serve(&self.state, &self.row, self.live.child_token(), session);
            }
        }
    }

    async fn run(&self, identity: (Id, String)) {
        let mut changes = self.service.changed.subscribe();
        let mut retry = Duration::from_secs(1);
        'reload: loop {
            let mut reg = match self.load_registration(&identity).await {
                Ok(reg) => reg,
                Err(Error::Revoked) => return,
                Err(Error::Permission | Error::Internal) => {
                    self.status(Some(Error::Permission));
                    tokio::time::sleep(retry).await;
                    retry = (retry * 2).min(Duration::from_secs(60));
                    continue;
                }
                Err(_) => {
                    self.status(Some(Error::Identity));
                    // Missing or mismatched keys require a wake or network change.
                    if changes.changed().await.is_err() {
                        return;
                    }
                    self.connecting();
                    continue;
                }
            };
            let target = &self.row.grant;
            'register: loop {
                let registration = self
                    .service
                    .register(
                        &reg,
                        &target.origin,
                        target.computer,
                        Purpose::Reconnect,
                        &self.live,
                    )
                    .await;
                match registration {
                    Ok(mut mail) => {
                        self.status(None);
                        loop {
                            // A fresh transport token lets an established channel send its
                            // authenticated close after the grant token has stopped all dispatch.
                            let admission = self.live.child_token();
                            let transport = CancellationToken::new();
                            let attempt =
                                reg.accept(&mut *mail, &*self.service.network, self, transport);
                            // Interface churn need not break the outbound socket. Let its
                            // Ping/Pong deadline detect loss without interrupting a dial.
                            let outcome = tokio::select! {
                                biased;
                                _ = admission.cancelled() => return,
                                outcome = attempt => outcome,
                            };
                            match outcome {
                                Ok(Incoming::Ready(session)) => {
                                    retry = Duration::from_secs(1);
                                    self.status(None);
                                    self.service
                                        .serve(&self.state, &self.row, admission, session)
                                }
                                Ok(Incoming::Pending(_)) => return,
                                Err(e) if mail.replaced() => {
                                    // Only a change after displacement may reopen the room.
                                    changes.borrow_and_update();
                                    self.status(Some(e));
                                    drop(mail);
                                    let _ = changes.changed().await;
                                    self.connecting();
                                    continue 'register;
                                }
                                Err(Error::Identity) => {
                                    changes.borrow_and_update();
                                    self.status(Some(Error::Identity));
                                    drop(mail);
                                    if changes.changed().await.is_err() {
                                        return;
                                    }
                                    self.connecting();
                                    continue 'reload;
                                }
                                Err(e)
                                    if !mail.registered()
                                        || matches!(e, Error::Discovery | Error::Disabled) =>
                                {
                                    self.status(Some(e));
                                    break;
                                }
                                Err(e @ (Error::Internal | Error::Permission)) => {
                                    self.status(Some(e));
                                    tokio::time::sleep(retry).await;
                                    retry = (retry * 2).min(Duration::from_secs(60));
                                    self.status(None);
                                }
                                // A late offer, stale proof, or failed path ends only this dial.
                                Err(_) => continue,
                            }
                        }
                    }
                    Err(error) => {
                        if error == Error::Limit {
                            let retry = self
                                .service
                                .network
                                .retry_in(&target.origin, target.computer);
                            tracing::warn!(
                                retry_seconds = retry.as_secs(),
                                "Direct registration limited"
                            );
                        }
                        self.status(Some(error));
                    }
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{pair_row, Local};
    use super::*;
    use crate::test_support::{app_state_for_sockets, PATIENCE};

    #[tokio::test]
    async fn a_committed_upgrade_survives_cancelling_before_the_writer_returns() {
        let (state, dir) = app_state_for_sockets("direct-uncollected-upgrade");
        let keys = Keys::new(dir.to_path_buf(), &state.store);
        let row = pair_row(&state, &keys);
        let mut next = keys.load_room(&row).unwrap();
        next.grant.client_max = 2;
        install(&state, dir.to_path_buf(), Arc::new(Local::default())).unwrap();
        let service = state.direct.get().unwrap();
        let live = service.live.lock().unwrap().rooms[&row.grant.device]
            .live
            .clone();
        let reconnect = Reconnect {
            service: service.clone(),
            state: state.clone(),
            row: row.clone(),
            live,
        };
        let (ready, written) = tokio::sync::oneshot::channel();
        let (release, waiting) = std::sync::mpsc::channel();
        RECONNECT_WRITTEN.with(|hook| {
            hook.replace(Some(Box::new(move || {
                ready.send(()).unwrap();
                waiting.recv_timeout(PATIENCE).unwrap();
            })));
        });
        tokio::select! {
            result = reconnect.commit(Some(&row.grant), &next) => panic!("writer returned early: {result:?}"),
            ready = tokio::time::timeout(PATIENCE, written) => ready.unwrap().unwrap(),
        }
        let mut recovered = row.grant.clone();
        recovered.client_max = reconnect.committed_client_max(&row.grant).unwrap();
        release.send(()).unwrap();
        assert!(recovered == next.grant);
        reconnect.commit(Some(&recovered), &next).await.unwrap();
        let current = state.store.direct_host().unwrap().devices.remove(0);
        assert!(current.grant == recovered);
        assert_ne!(current.reference, row.reference);
        assert!(keys.load_room(&current).unwrap().grant == recovered);

        let revision = service.live.lock().unwrap().revision.clone();
        let owner = control_caller(Admission::local(), CancellationToken::new());
        service
            .handle(
                &state,
                &owner,
                DirectOperation::Revoke {
                    revision,
                    device: encode(row.grant.device),
                },
            )
            .await
            .unwrap();
        assert_eq!(
            reconnect.committed_client_max(&row.grant),
            Err(Error::Revoked)
        );
        assert_eq!(
            reconnect.commit(Some(&recovered), &next).await,
            Err(Error::Revoked)
        );
        assert!(state.store.direct_host().unwrap().devices.is_empty());
        stop(&state).await;
    }

    #[tokio::test]
    async fn a_busy_reconnect_allows_immediate_revocation_and_rechecks_its_own_grant() {
        for same_device in [false, true] {
            let (state, dir) = app_state_for_sockets("direct-reconnect-busy");
            let keys = Keys::new(dir.to_path_buf(), &state.store);
            let row = pair_row(&state, &keys);
            let other = pair_row(&state, &keys);
            let next = keys.load_room(&row).unwrap();
            install(&state, dir.to_path_buf(), Arc::new(Local::default())).unwrap();
            let service = state.direct.get().unwrap();
            let victim = if same_device { &row } else { &other };
            let (live, target, revision) = {
                let claim = service.live.lock().unwrap();
                (
                    claim.rooms[&row.grant.device].live.clone(),
                    claim.rooms[&victim.grant.device].live.clone(),
                    claim.revision.clone(),
                )
            };
            let reconnect = Reconnect {
                service: service.clone(),
                state: state.clone(),
                row: row.clone(),
                live,
            };
            // Session publication reads the store under its own lock. It must
            // be independent of Direct notifications, including the commit.
            let (ready, locked) = tokio::sync::oneshot::channel();
            let (release, wait) = std::sync::mpsc::channel();
            let publisher = state.clone();
            let publication = tokio::task::spawn_blocking(move || {
                let _guard = publisher.session_publication.lock().unwrap();
                ready.send(()).unwrap();
                wait.recv_timeout(PATIENCE).unwrap();
            });
            tokio::time::timeout(PATIENCE, locked)
                .await
                .unwrap()
                .unwrap();
            let db = rusqlite::Connection::open(dir.join("octoboard.db")).unwrap();
            db.execute_batch("BEGIN IMMEDIATE").unwrap();
            let caller = control_caller(Admission::local(), CancellationToken::new());
            let op = DirectOperation::Revoke {
                revision,
                device: encode(victim.grant.device),
            };
            let revoke = async {
                service.writer_busy.notified().await;
                let (answer, ()) = tokio::join!(service.handle(&state, &caller, op), async {
                    target.cancelled().await;
                    // Only the fence can release the database. Waiting for SQLite
                    // with the roster locked would prevent this from happening.
                    db.execute_batch("ROLLBACK").unwrap();
                });
                assert!(matches!(answer, Ok(DirectResult::Applied { .. })));
            };
            let (saved, ()) = tokio::time::timeout(PATIENCE, async {
                tokio::join!(reconnect.commit(Some(&row.grant), &next), revoke)
            })
            .await
            .unwrap();
            assert_eq!(
                saved,
                if same_device {
                    Err(Error::Revoked)
                } else {
                    Ok(())
                }
            );
            release.send(()).unwrap();
            publication.await.unwrap();
            let host = state.store.direct_host().unwrap();
            assert_eq!(host.devices.len(), 1);
            assert_ne!(host.devices[0].grant.device, victim.grant.device);
            assert_eq!(host.devices[0].last_used_at.is_some(), !same_device);
            stop(&state).await;
        }
    }
}
