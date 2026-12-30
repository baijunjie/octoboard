//! A single invitation, tied to its issuer until the exact comparison is consumed.
use super::*;
use crate::{
    coordinator::direct::{Issuer, PairingClaim},
    protocol::DirectClient,
    request_guard::same_secret,
};
use futures_util::future::BoxFuture;
use octoboard_direct::{
    computer::{Authority, CloseReason, Comparison, ComputerGrant, Incoming},
    Grant, Mailbox,
};
use tokio::sync::oneshot;

struct Decision {
    caller: Caller,
    operation: DirectOperation,
    reply: oneshot::Sender<Answer>,
}

pub(super) struct Pending {
    pub registered: bool,
    handle: String,
    issuer: Option<Caller>,
    expires: Instant,
    wall: i64,
    pub cancel: CancellationToken,
    client: Option<DirectClient>,
    decision: Option<oneshot::Sender<Decision>>,
}

pub(super) struct Spent {
    handle: String,
    issuer: Option<String>,
    until: Instant,
    consumed: bool,
}

impl Pending {
    pub(super) fn view(&self) -> Answer {
        Ok(DirectResult::Pending {
            expires_at: self.wall,
            client: self.client.clone(),
        })
    }
}

fn issuer(id: Option<&str>) -> Issuer<'_> {
    id.map_or(Issuer::Detached, Issuer::Connection)
}

fn handle(op: &DirectOperation) -> Option<&str> {
    use DirectOperation::*;
    match op {
        Pending { pairing }
        | Cancel { pairing }
        | Approve { pairing, .. }
        | Reject { pairing, .. } => Some(pairing),
        _ => None,
    }
}

impl Live {
    pub(super) fn authorize(&self, caller: &Caller, op: &DirectOperation) -> Result<(), Refusal> {
        let now = Instant::now();
        let claim = handle(op).and_then(|key| {
            if let Some(p) = self
                .pending
                .as_ref()
                .filter(|p| same_secret(key, &p.handle))
            {
                if p.cancel.is_cancelled() || p.issuer.as_ref().is_some_and(|c| !c.current()) {
                    return None;
                }
                let deadline = p.expires.duration_since(self.start).as_millis() as i64;
                return Some(PairingClaim {
                    issuer: issuer(p.issuer.as_ref().map(|c| c.connection.as_str())),
                    enabled: self.host.enabled,
                    channel_active: p.client.is_some(),
                    consumed: false,
                    expires_at: deadline,
                    decision_deadline: if crate::time::now_millis() >= p.wall {
                        0
                    } else {
                        deadline
                    },
                    client: p.client.as_ref(),
                });
            }
            self.spent
                .iter()
                .find(|p| now < p.until && same_secret(key, &p.handle))
                .map(|p| PairingClaim {
                    issuer: issuer(p.issuer.as_deref()),
                    enabled: self.host.enabled,
                    channel_active: false,
                    consumed: p.consumed,
                    expires_at: 0,
                    decision_deadline: 0,
                    client: None,
                })
        });
        op.authorize(
            caller.principal,
            &caller.connection,
            &self.revision,
            now.duration_since(self.start).as_millis() as i64,
            claim,
        )
    }

    fn retire_claim(&mut self, consumed: bool) {
        let current = self.pending.take().expect("checked under the same claim");
        self.spent.retain(|s| s.until > Instant::now());
        self.spent.push(Spent {
            handle: current.handle,
            issuer: current.issuer.map(|c| c.connection),
            until: current.expires + Duration::from_secs(30),
            consumed,
        });
    }
}

struct Claim {
    service: Arc<Service>,
    state: Arc<AppState>,
    handle: String,
}

impl Drop for Claim {
    fn drop(&mut self) {
        let mut live = self.service.live.lock().unwrap();
        if live
            .pending
            .as_ref()
            .is_some_and(|p| same_secret(&p.handle, &self.handle))
        {
            let pending = live.pending.as_ref().unwrap();
            pending.cancel.cancel();
            if pending.expires <= Instant::now() || crate::time::now_millis() >= pending.wall {
                live.retire_claim(false);
            } else {
                live.pending = None;
            }
        }
    }
}

impl Authority for Claim {
    fn authorize(&self) -> BoxFuture<'_, octoboard_direct::Result<()>> {
        Box::pin(async move {
            let live = self.service.live.lock().unwrap();
            let p = live.pending.as_ref().ok_or(Error::Cancelled)?;
            if live.stopped
                || !same_secret(&p.handle, &self.handle)
                || p.cancel.is_cancelled()
                || p.issuer.as_ref().is_some_and(|c| !c.current())
                || p.expires <= Instant::now()
                || crate::time::now_millis() >= p.wall
            {
                return Err(Error::Cancelled);
            }
            Ok(())
        })
    }
    fn commit<'a>(
        &'a self,
        _: Option<&'a Grant>,
        _: &'a ComputerGrant,
    ) -> BoxFuture<'a, octoboard_direct::Result<()>> {
        Box::pin(async { Err(Error::Rejected) })
    }
}

impl Service {
    async fn first_use(
        self: &Arc<Self>,
        state: &Arc<AppState>,
        row: &Device,
        admission: &CancellationToken,
    ) {
        let service = self.clone();
        let room = row.grant.room;
        let token = admission.clone();
        let used = crate::time::now_millis();
        let saved = write_roster(state, move |db, state| {
            let mut live = service.live.lock().unwrap();
            if token.is_cancelled() {
                return Ok(());
            }
            let Some(current) = live
                .host
                .devices
                .iter_mut()
                .find(|d| d.grant.room == room && d.last_used_at.is_none())
            else {
                return Ok(());
            };
            db.reconnect_direct(
                &current.grant,
                &current.grant,
                &current.reference,
                &current.reference,
                used,
            )
            .map_err(Refusal::storage)?;
            current.last_used_at = Some(used);
            live.notify(state);
            Ok(())
        })
        .await;
        if let Err(error) = saved {
            tracing::warn!(?error, "could not record first Direct use");
        }
    }

    pub(super) async fn issue(
        self: &Arc<Self>,
        state: &Arc<AppState>,
        caller: &Caller,
        op: &DirectOperation,
        detached: bool,
    ) -> Answer {
        let (identity, origin) = {
            let live = self.live.lock().unwrap();
            live.check(caller, op)?;
            if !live.host.enabled {
                return Err(Refusal::Disabled);
            }
            if live.pending.is_some() {
                return Err(Refusal::Busy);
            }
            if live.host.devices.len() >= 32 {
                return Err(Refusal::Limit);
            }
            (
                live.host.identity.clone().ok_or(Refusal::KeyUnavailable)?,
                live.host.origin.clone().ok_or(Refusal::InvalidOrigin)?,
            )
        };
        let keys = self.keys.clone();
        let computer = identity.0;
        let service = origin.clone();
        let (link, mut registration) = tokio::task::spawn_blocking(move || {
            let name = crate::platform::net::host_name()
                .filter(|n| Registration::validate_display(n).is_ok())
                .unwrap_or_else(|| "Computer".into());
            Registration::invite(&keys.identity(&identity)?, name, service, None)
        })
        .await
        .map_err(|_| Refusal::KeyUnavailable)?
        .map_err(|_| Refusal::KeyUnavailable)?;
        let wall = registration.expires_at().ok_or(Refusal::Expired)?;
        let expires = Instant::now()
            + Duration::from_millis((wall - crate::time::now_millis()).clamp(0, 120_000) as u64);
        let pairing = random()?;
        let cancel = {
            let mut live = self.live.lock().unwrap();
            live.check(caller, op)?;
            if live.pending.is_some() {
                return Err(Refusal::Busy);
            }
            let cancel = live.enabled.child_token();
            live.pending = Some(Pending {
                registered: false,
                handle: pairing.clone(),
                issuer: (!detached).then(|| caller.clone()),
                expires,
                wall,
                cancel: cancel.clone(),
                client: None,
                decision: None,
            });
            cancel
        };
        let claim = Claim {
            service: self.clone(),
            state: state.clone(),
            handle: pairing.clone(),
        };
        let mut mail = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(Refusal::Cancelled),
            _ = octoboard_direct::clock::sleep_until(expires) => return Err(Refusal::Expired),
            result = self.register(&registration, &origin, computer, rooms::Purpose::Pair, &cancel) => result.map_err(|e| match e {
                Error::Expired => Refusal::Expired,
                Error::Incompatible => Refusal::Incompatible,
                Error::Cancelled => Refusal::Cancelled,
                _ => Refusal::Offline,
            })?,
        };
        {
            let mut live = self.live.lock().unwrap();
            let pending = live
                .pending
                .as_mut()
                .filter(|p| same_secret(&p.handle, &pairing))
                .ok_or(Refusal::Cancelled)?;
            pending.registered = true;
            live.notify(state);
        }
        let uri = link.expose().to_owned();
        let qr = crate::connection_details::qr_modules(&uri)
            .map_err(|_| Refusal::Unavailable)?
            .into_iter()
            .map(|row| row.into_iter().map(|b| if b { '1' } else { '0' }).collect())
            .collect();
        claim.authorize().await.map_err(|_| Refusal::Cancelled)?;
        let owner = caller.clone();
        self.tasks.spawn(async move {
            let interrupted = async {
                tokio::select! {
                    biased;
                    _ = cancel.cancelled() => {
                        if claim.service.live.lock().unwrap().host.enabled {
                            CloseReason::Cancelled
                        } else {
                            CloseReason::Disabled
                        }
                    }
                    _ = octoboard_direct::clock::sleep_until(expires) => CloseReason::Expired,
                    _ = owner.gone.cancelled(), if !detached => CloseReason::Cancelled,
                    _ = (owner.revoked)() => CloseReason::Cancelled,
                }
            };
            claim.wait(&mut registration, &mut *mail, interrupted).await;
        });
        Ok(DirectResult::Invitation {
            pairing,
            expires_at: wall,
            uri,
            qr,
        })
    }

    pub(super) async fn decide(&self, caller: &Caller, operation: DirectOperation) -> Answer {
        let (reply, rx) = oneshot::channel();
        {
            let mut live = self.live.lock().unwrap();
            live.check(caller, &operation)?;
            let pending = live.pending.as_mut().ok_or(Refusal::Cancelled)?;
            pending
                .decision
                .take()
                .ok_or(Refusal::Replay)?
                .send(Decision {
                    caller: caller.clone(),
                    operation,
                    reply,
                })
                .map_err(|_| Refusal::Cancelled)?;
        }
        rx.await.unwrap_or(Err(Refusal::Cancelled))
    }
}

impl Claim {
    async fn wait(
        &self,
        registration: &mut Registration,
        mail: &mut dyn Mailbox,
        interrupted: impl std::future::Future<Output = CloseReason>,
    ) {
        tokio::pin!(interrupted);
        let transport = CancellationToken::new();
        let mut comparison = loop {
            let incoming = tokio::select! {
                biased;
                _ = &mut interrupted => return,
                result = registration.accept(mail, &*self.service.network, self, transport.clone()) => result,
            };
            match incoming {
                Ok(Incoming::Pending(pending)) => break pending,
                Err(_) if !registration.spent() && mail.registered() => continue,
                _ => return,
            }
        };
        let (tx, rx) = oneshot::channel();
        let Ok(device) = comparison.device() else {
            return;
        };
        {
            let mut live = self.service.live.lock().unwrap();
            let Some(active) = live
                .pending
                .as_mut()
                .filter(|p| same_secret(&self.handle, &p.handle))
            else {
                return;
            };
            active.client = Some(DirectClient {
                device: encode(device),
                exchange: encode(comparison.exchange()),
                code: String::from_utf8(comparison.code().to_vec()).expect("decimal comparison"),
                name: comparison.profile.name.clone(),
                kind: display(comparison.profile.kind),
            });
            active.decision = Some(tx);
        }
        let decision = tokio::select! {
            biased;
            reason = &mut interrupted => {
                comparison.close(reason).await;
                return;
            }
            _ = comparison.disconnected() => return,
            result = rx => match result { Ok(d) => d, Err(_) => return },
        };
        let Decision {
            caller,
            operation,
            reply,
        } = decision;
        // The owner learns the durable outcome even if expiry or a disconnect
        // interrupts sending the decision to the peer after commit.
        let reply = Arc::new(Mutex::new(Some(reply)));
        let outcome = tokio::select! {
            biased;
            reason = &mut interrupted => match reason {
                CloseReason::Expired => Err(Refusal::Expired),
                _ => Err(Refusal::Cancelled),
            },
            outcome = self.finish(*comparison, caller, operation, &reply) => outcome,
        };
        if let Some(reply) = reply.lock().unwrap().take() {
            let _ = reply.send(outcome);
        };
    }

    async fn finish(
        &self,
        comparison: Comparison,
        caller: Caller,
        operation: DirectOperation,
        reply: &Reply,
    ) -> Answer {
        if matches!(operation, DirectOperation::Reject { .. }) {
            let result = {
                let mut live = self.service.live.lock().unwrap();
                live.check(&caller, &operation)?;
                live.retire_claim(true);
                live.applied()
            };
            if let Some(reply) = reply.lock().unwrap().take() {
                let _ = reply.send(result.clone());
            }
            comparison.reject().await;
            return result;
        }
        let approval = Approval {
            claim: self,
            reply,
            caller,
            operation: Arc::new(operation),
            profile: comparison.profile.clone(),
            staged: Mutex::new(None),
            result: Arc::default(),
        };
        let committed = comparison.commit(&approval).await;
        if let Some((row, admission, result)) = approval.result.lock().unwrap().take() {
            let service = self.service.clone();
            let state = self.state.clone();
            self.service.tasks.spawn(async move {
                if let Ok(delivery) = committed {
                    if let Ok(session) = delivery.deliver(&admission).await {
                        service.serve(&state, &row, admission.clone(), session);
                        service.first_use(&state, &row, &admission).await;
                    }
                }
            });
            return result;
        }
        Err(match committed {
            Err(Error::Identity | Error::Permission) => Refusal::KeyUnavailable,
            Err(Error::Internal) => Refusal::Storage("other"),
            Err(Error::Expired) => Refusal::Expired,
            Err(Error::Limit) => Refusal::Limit,
            _ => Refusal::Cancelled,
        })
    }
}

type Reply = Arc<Mutex<Option<oneshot::Sender<Answer>>>>;
type Committed = (Device, CancellationToken, Answer);

struct Approval<'a> {
    claim: &'a Claim,
    reply: &'a Reply,
    caller: Caller,
    operation: Arc<DirectOperation>,
    profile: octoboard_direct::Profile,
    staged: Mutex<Option<(Device, keys::Staged)>>,
    result: Arc<Mutex<Option<Committed>>>,
}

impl Authority for Approval<'_> {
    fn authorize(&self) -> BoxFuture<'_, octoboard_direct::Result<()>> {
        self.claim.authorize()
    }

    fn prepare<'a>(
        &'a self,
        next: &'a ComputerGrant,
    ) -> BoxFuture<'a, octoboard_direct::Result<()>> {
        Box::pin(async move {
            let keys = self.claim.service.keys.clone();
            let mut row = Device {
                grant: next.grant.clone(),
                client: next.client,
                admission: next.admission,
                paired_at: crate::time::now_millis(),
                last_used_at: None,
                profile: self.profile.clone(),
                shared_owner: self.caller.principal != Principal::LocalLaunch,
                reference: String::new(),
            };
            let private = next.private_room.clone();
            let service = self.claim.service.clone();
            let row = self
                .claim
                .service
                .tasks
                .spawn_blocking(move || {
                    row.reference = keys.reference();
                    keys.save_room(&row, &private)?;
                    let staged = keys::Staged::new(service, row.reference.clone());
                    Ok::<_, Error>((row, staged))
                })
                .await
                .map_err(|_| Error::Internal)??;
            *self.staged.lock().unwrap() = Some(row);
            Ok(())
        })
    }

    fn commit<'a>(
        &'a self,
        previous: Option<&'a Grant>,
        next: &'a ComputerGrant,
    ) -> BoxFuture<'a, octoboard_direct::Result<()>> {
        Box::pin(async move {
            let (row, staged) = self.staged.lock().unwrap().take().ok_or(Error::Identity)?;
            if previous.is_some() || row.grant != next.grant {
                return Err(Error::Identity);
            }
            let service = self.claim.service.clone();
            let operation = self.operation.clone();
            let caller = self.caller.clone();
            let reply = self.reply.clone();
            let result = self.result.clone();
            write_roster(&self.claim.state, move |db, state| {
                let mut live = service.live.lock().unwrap();
                live.check(&caller, &operation)?;
                // An interrupted decision and a blocking commit must agree on
                // which outcome the owner receives.
                let mut answer = reply.lock().unwrap();
                if answer.is_none() {
                    return Err(Refusal::Cancelled);
                }
                if live.host.devices.len() >= 32 {
                    return Err(Refusal::Limit);
                }
                let revision = random()?;
                db.pair_direct(&row).map_err(Refusal::storage)?;
                staged.publish();
                live.retire_claim(true);
                live.add_room(row.grant.device);
                live.host.devices.push(row.clone());
                live.revision = revision;
                state.broadcast(Event::DirectDevicePaired {
                    device: receipt(&row, false, false),
                });
                live.notify(state);
                *result.lock().unwrap() = Some((
                    row.clone(),
                    live.rooms[&row.grant.device].live.child_token(),
                    live.applied(),
                ));
                if let Some(reply) = answer.take() {
                    let _ = reply.send(live.applied());
                }
                drop(answer);
                drop(live);
                service.spawn_room(state, row);
                Ok(())
            })
            .await
            .map_err(|error| match error {
                Refusal::Storage(_) => Error::Internal,
                Refusal::Limit => Error::Limit,
                Refusal::KeyUnavailable => Error::Identity,
                _ => Error::Cancelled,
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{candidate, pair_row, Local};
    use super::*;

    #[tokio::test]
    async fn a_staged_key_cannot_commit_after_withdrawal_or_a_competing_decision() {
        for (paired, withdraw) in [(false, true), (false, false), (true, false)] {
            let (state, dir) = crate::test_support::app_state_for_sockets("direct-claim");
            let keys = Keys::new(dir.to_path_buf(), &state.store);
            let issuer = paired.then(|| pair_row(&state, &keys).grant.device);
            let (row, private_room) = candidate(&state, &keys);
            install(&state, dir.to_path_buf(), Arc::new(Local::default())).unwrap();
            let service = state.direct.get().unwrap();
            let (control, caller) = if let Some(issuer) = issuer {
                let grant = service.live.lock().unwrap().rooms[&issuer].live.clone();
                (
                    state.for_grant(grant.clone()),
                    Caller::new(Principal::Paired(issuer), grant.clone(), move || {
                        let grant = grant.clone();
                        Box::pin(async move { grant.cancelled().await })
                    }),
                )
            } else {
                (
                    state.clone(),
                    control_caller(Admission::local(), CancellationToken::new()),
                )
            };
            let pairing = random().unwrap();
            let next = ComputerGrant {
                grant: row.grant.clone(),
                client: row.client,
                admission: row.admission,
                private_room,
            };
            let device = encode(next.grant.device);
            let exchange = random().unwrap();
            let code = "001234".to_owned();
            service.live.lock().unwrap().pending = Some(Pending {
                registered: false,
                handle: pairing.clone(),
                issuer: Some(caller.clone()),
                expires: Instant::now() + Duration::from_secs(60),
                wall: crate::time::now_millis() + 60_000,
                cancel: CancellationToken::new(),
                client: Some(DirectClient {
                    device: device.clone(),
                    exchange: exchange.clone(),
                    code: code.clone(),
                    kind: display(row.profile.kind),
                    name: row.profile.name.clone(),
                }),
                decision: None,
            });
            let claim = Claim {
                service: service.clone(),
                state: control.clone(),
                handle: pairing.clone(),
            };
            let (reply, mut receipt) = oneshot::channel();
            let reply = Arc::new(Mutex::new(Some(reply)));
            let decision = || Approval {
                claim: &claim,
                reply: &reply,
                caller: caller.clone(),
                operation: Arc::new(DirectOperation::Approve {
                    pairing: pairing.clone(),
                    device: device.clone(),
                    exchange: exchange.clone(),
                    code: code.clone(),
                }),
                profile: row.profile.clone(),
                staged: Mutex::new(None),
                result: Arc::default(),
            };
            let first = decision();
            let late = decision();
            late.prepare(&next).await.unwrap();
            let stale = late
                .staged
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .0
                .reference
                .clone();
            if withdraw {
                service
                    .handle(
                        &state,
                        &caller,
                        DirectOperation::Cancel {
                            pairing: pairing.clone(),
                        },
                    )
                    .await
                    .unwrap();
            } else {
                first.prepare(&next).await.unwrap();
                first.commit(None, &next).await.unwrap();
                // No approval response reached the peer. Storage still committed
                // and the local caller already has the durable outcome.
                assert!(receipt.try_recv().unwrap().is_ok());
                let (saved, room, _) = first.result.lock().unwrap().take().unwrap();
                assert!(saved.last_used_at.is_none());
                service.first_use(&state, &saved, &room).await;
                assert!(state
                    .store
                    .direct_host()
                    .unwrap()
                    .devices
                    .iter()
                    .any(|device| device.grant == next.grant && device.last_used_at.is_some()));
                assert!(matches!(
                    service.live.lock().unwrap().check(&caller, &late.operation),
                    Err(Refusal::Replay)
                ));
            }
            assert_eq!(late.commit(None, &next).await, Err(Error::Cancelled));
            stop(&state).await;
            assert!(service.keys.get(&stale).is_err());
            let host = state.store.direct_host().unwrap();
            assert_eq!(
                host.devices.len(),
                usize::from(paired) + usize::from(!withdraw)
            );
            let saved = host
                .devices
                .iter()
                .find(|device| device.grant == next.grant);
            assert_eq!(saved.is_some(), !withdraw);
            if let Some(saved) = saved {
                assert!(service.keys.load_room(saved).is_ok());
            }
        }
    }
}
