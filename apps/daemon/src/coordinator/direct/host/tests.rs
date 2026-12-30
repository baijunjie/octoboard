//! Real owner and application sockets over a scratch database. No test uses
//! the login keychain, a public service or a running daemon.
use super::*;
use crate::test_support::{app_state_again, app_state_for_sockets, PATIENCE};
use futures_util::{future::BoxFuture, SinkExt, StreamExt};
use octoboard_direct::{Grant, Mailbox, Profile, Servers};
use serde_json::{json, Value};
use tokio::sync::oneshot;
use tokio_tungstenite::{connect_async, tungstenite::Message, MaybeTlsStream, WebSocketStream};

const ORIGIN: &str = "wss://service.example.org";

#[derive(Default)]
pub(super) struct Local {
    registrations: tokio::sync::Notify,
    paused: std::sync::atomic::AtomicBool,
    first_close: Mutex<Option<oneshot::Receiver<SocketClose>>>,
    refusal: Mutex<Option<Error>>,
    first_receive: Mutex<Option<Error>>,
    on_register: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl Local {
    fn limit_next_registration(self: &Arc<Self>) {
        *self.refusal.lock().unwrap() = Some(Error::Limit);
        let network = Arc::downgrade(self);
        *self.on_register.lock().unwrap() = Some(Box::new(move || {
            network
                .upgrade()
                .unwrap()
                .paused
                .store(true, std::sync::atomic::Ordering::SeqCst);
        }));
    }
}

#[derive(Clone, Copy, Debug)]
enum SocketClose {
    Lost,
    Replaced,
}

struct RegistrationSocket {
    close: Option<oneshot::Receiver<SocketClose>>,
    closed: Option<SocketClose>,
    first_receive: Option<Error>,
}

impl Mailbox for RegistrationSocket {
    fn registered(&self) -> bool {
        self.closed.is_none()
    }
    fn replaced(&self) -> bool {
        matches!(self.closed, Some(SocketClose::Replaced))
    }
    fn send(&mut self, _: String) -> BoxFuture<'_, octoboard_direct::Result<()>> {
        unreachable!()
    }
    fn receive(&mut self) -> BoxFuture<'_, octoboard_direct::Result<String>> {
        Box::pin(async move {
            if let Some(error) = self.first_receive.take() {
                return Err(error);
            }
            if let Some(close) = self.close.as_mut() {
                let closed = close.await.unwrap();
                self.closed = Some(closed);
                return Err(match closed {
                    SocketClose::Lost => Error::Discovery,
                    SocketClose::Replaced => Error::Limit,
                });
            }
            std::future::pending().await
        })
    }
    fn complete(&mut self) -> BoxFuture<'_, octoboard_direct::Result<()>> {
        unreachable!()
    }
}
impl Network for Local {
    fn retry_in(&self, _: &str, _: Id) -> Duration {
        if self.paused.load(std::sync::atomic::Ordering::SeqCst) {
            Duration::from_secs(3600)
        } else {
            Duration::ZERO
        }
    }
    fn reopened(&self, _: &str, _: Id) {
        self.paused
            .store(false, std::sync::atomic::Ordering::SeqCst);
    }
    fn connect<'a>(
        &'a self,
        origin: &'a str,
        _: Id,
        auth: String,
    ) -> BoxFuture<'a, octoboard_direct::Result<Box<dyn Mailbox>>> {
        assert_eq!(origin, ORIGIN);
        assert!(auth.starts_with("Direct "));
        if let Some(action) = self.on_register.lock().unwrap().take() {
            action();
        }
        self.registrations.notify_one();
        if let Some(error) = self.refusal.lock().unwrap().take() {
            return Box::pin(async move { Err(error) });
        }
        Box::pin(async move {
            Ok(Box::new(RegistrationSocket {
                close: self.first_close.lock().unwrap().take(),
                closed: None,
                first_receive: self.first_receive.lock().unwrap().take(),
            }) as Box<dyn Mailbox>)
        })
    }
    fn servers(&self) -> BoxFuture<'_, octoboard_direct::Result<Servers>> {
        unreachable!()
    }
}

fn pin() -> Id {
    Registration::identity_pin(&Registration::generate_identity().unwrap()).unwrap()
}

pub(super) fn candidate(state: &AppState, keys: &Keys) -> (Device, zeroize::Zeroizing<Vec<u8>>) {
    let host = state.store.direct_host().unwrap();
    let computer = match host.identity {
        Some((id, _)) => id,
        None => {
            let secret = Registration::generate_identity().unwrap();
            let id = Registration::identity_pin(&secret).unwrap();
            let reference = keys.reference();
            keys.put(&reference, &secret).unwrap();
            state
                .store
                .try_direct_write(|db| db.enable_direct(ORIGIN, &id, &reference))
                .unwrap()
                .unwrap()
                .unwrap();
            id
        }
    };
    let client = pin();
    let mut bytes = b"octoboard-direct/v1/device\0".to_vec();
    bytes.extend(serde_json::to_vec(&encode(client)).unwrap());
    let device = ring::digest::digest(&ring::digest::SHA256, &bytes)
        .as_ref()
        .try_into()
        .unwrap();
    let room = Registration::generate_identity().unwrap();
    let row = Device {
        grant: Grant {
            client_max: 1,
            computer_max: 1,
            version: 1,
            origin: ORIGIN.into(),
            computer,
            device,
            room: Registration::identity_pin(&room).unwrap(),
        },
        client,
        admission: pin(),
        reference: keys.reference(),
        shared_owner: false,
        profile: Profile {
            name: "Laptop".into(),
            kind: DeviceKind::Computer,
        },
        paired_at: crate::time::now_millis(),
        last_used_at: None,
    };
    (row, room)
}

pub(super) fn pair_row(state: &AppState, keys: &Keys) -> Device {
    let (row, room) = candidate(state, keys);
    keys.save_room(&row, &room).unwrap();
    state
        .store
        .try_direct_write(|db| db.pair_direct(&row))
        .unwrap()
        .unwrap()
        .unwrap();
    row
}

type Socket = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

async fn socket(router: axum::Router) -> Socket {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let (mut socket, _) = connect_async(format!("ws://{address}/ws/control"))
        .await
        .unwrap();
    for kind in ["hello", "snapshot"] {
        let frame = receive(&mut socket).await;
        assert_eq!(frame["type"], kind);
    }
    socket
}

async fn receive(socket: &mut Socket) -> Value {
    let frame = tokio::time::timeout(PATIENCE, socket.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    serde_json::from_str(frame.to_text().unwrap()).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn durable_owner_revocation_stops_an_accepted_request_before_it_can_commit() {
    let (state, mut dir) = app_state_for_sockets("revoke-pending");
    let keys = Keys::new(dir.to_path_buf(), &state.store);
    let target = pair_row(&state, &keys);
    let other = pair_row(&state, &keys);
    install(&state, dir.to_path_buf(), Arc::new(Local::default())).unwrap();
    let service = state.direct.get().unwrap();
    let (revision, grant, sibling) = {
        let claim = service.live.lock().unwrap();
        (
            claim.revision.clone(),
            claim.rooms[&target.grant.device].live.clone(),
            claim.rooms[&other.grant.device].live.clone(),
        )
    };
    let mut owner = socket(streams::owner_routes(state.clone())).await;
    let mut paired = socket(streams::routes(state.clone(), grant.clone())).await;
    let (ready, waiting) = oneshot::channel();
    let (resume, wait) = std::sync::mpsc::channel();
    state.store.before_paired_access(move || {
        let _ = ready.send(());
        let _ = wait.recv_timeout(PATIENCE);
    });
    let (attempted, blocked) = oneshot::channel();
    state.store.before_paired_commit(move || {
        let _ = attempted.send(());
    });
    let edit = json!({"type":"update_settings","id":"write","auto_pull_repositories":true});
    paired.send(Message::Text(edit.to_string())).await.unwrap();
    tokio::time::timeout(PATIENCE, waiting)
        .await
        .unwrap()
        .unwrap();
    let revoke = json!({"type":"direct","id":"revoke","operation":{"kind":"revoke",
        "device":encode(target.grant.device),"revision":revision}});
    owner.send(Message::Text(revoke.to_string())).await.unwrap();
    loop {
        let event = receive(&mut owner).await;
        if event["id"] == "revoke" {
            assert_eq!(event["result"]["kind"], "applied");
            break;
        }
    }
    assert!(grant.is_cancelled());
    assert!(!sibling.is_cancelled());
    resume.send(()).unwrap();
    tokio::time::timeout(PATIENCE, blocked)
        .await
        .unwrap()
        .unwrap();
    assert!(!state.store.auto_pull_repositories().unwrap());
    assert!(state
        .store
        .try_direct_write(|db| db.reconnect_direct(
            &target.grant,
            &target.grant,
            &target.reference,
            &target.reference,
            1
        ))
        .unwrap()
        .unwrap()
        .is_err());
    let persisted = app_state_again(&mut dir);
    let host = persisted.store.direct_host().unwrap();
    assert!(host.enabled && host.devices.len() == 1 && host.devices[0].grant == other.grant);
    assert!(!persisted.store.auto_pull_repositories().unwrap());
    stop(&state).await;
    assert!(sibling.is_cancelled());
}

#[tokio::test]
async fn private_record_binds_all_pins_and_versions_and_a_missing_identity_never_regenerates() {
    let (state, mut dir) = app_state_for_sockets("direct-restart");
    let keys = Keys::new(dir.to_path_buf(), &state.store);
    let row = pair_row(&state, &keys);
    let (computer, reference) = state.store.direct_host().unwrap().identity.unwrap();
    for mut changed in [row.clone(), row.clone(), row.clone()]
        .into_iter()
        .enumerate()
    {
        match changed.0 {
            0 => changed.1.client = pin(),
            1 => changed.1.admission = pin(),
            _ => changed.1.grant.client_max = 2,
        }
        assert!(matches!(keys.load_room(&changed.1), Err(Error::Identity)));
    }
    let private = keys.load_room(&row).unwrap().private_room;
    let mut upgraded = row.clone();
    upgraded.grant.client_max = 2;
    assert!(keys.save_room(&upgraded, &private).is_err());
    upgraded.reference = keys.reference();
    keys.save_room(&upgraded, &private).unwrap();
    state
        .store
        .try_direct_write(|db| {
            db.reconnect_direct(
                &row.grant,
                &upgraded.grant,
                &row.reference,
                &upgraded.reference,
                2,
            )
        })
        .unwrap()
        .unwrap()
        .unwrap();
    keys.remove(&row.reference).unwrap();
    assert!(keys.load_room(&row).is_err());
    assert!(keys.load_room(&upgraded).is_ok());
    assert!(state
        .store
        .try_direct_write(|db| db.reconnect_direct(
            &upgraded.grant,
            &row.grant,
            &upgraded.reference,
            &row.reference,
            3
        ))
        .unwrap()
        .unwrap()
        .is_err());
    state.store.disconnect_direct(None).unwrap();
    keys.remove(&reference).unwrap();
    let next = app_state_again(&mut dir);
    install(&next, dir.to_path_buf(), Arc::new(Local::default())).unwrap();
    let service = next.direct.get().unwrap();
    let revision = service.live.lock().unwrap().revision.clone();
    let caller = control_caller(Admission::local(), CancellationToken::new());
    assert!(matches!(
        service
            .handle(
                &next,
                &caller,
                DirectOperation::Enable {
                    revision,
                    origin: ORIGIN.into()
                }
            )
            .await,
        Err(Refusal::KeyUnavailable)
    ));
    let host = next.store.direct_host().unwrap();
    assert!(!host.enabled && host.identity == Some((computer, reference)));
    stop(&next).await;
}

#[tokio::test]
async fn issued_links_are_private_single_and_invalidated_by_disconnect_or_disable() {
    let (state, dir) = app_state_for_sockets("direct-issue");
    install(&state, dir.to_path_buf(), Arc::new(Local::default())).unwrap();
    let service = state.direct.get().unwrap();
    let caller = control_caller(Admission::local(), CancellationToken::new());
    let other = control_caller(Admission::local(), CancellationToken::new());
    let start = service.live.lock().unwrap().revision.clone();
    let DirectResult::Applied { revision } = service
        .handle(
            &state,
            &caller,
            DirectOperation::Enable {
                revision: start.clone(),
                origin: ORIGIN.into(),
            },
        )
        .await
        .unwrap()
    else {
        panic!()
    };
    assert!(matches!(
        service
            .handle(
                &state,
                &caller,
                DirectOperation::Disable { revision: start }
            )
            .await,
        Err(Refusal::Stale)
    ));
    let issue = || DirectOperation::Issue {
        revision: revision.clone(),
        detached: false,
    };
    let DirectResult::Invitation {
        pairing, uri, qr, ..
    } = service.handle(&state, &caller, issue()).await.unwrap()
    else {
        panic!()
    };
    assert!(uri.starts_with("octoboard+direct://v1/") && !qr.is_empty());
    let pending = || DirectOperation::Pending {
        pairing: pairing.clone(),
    };
    assert!(matches!(
        service.handle(&state, &other, pending()).await,
        Err(Refusal::Forbidden)
    ));
    assert!(matches!(
        service.handle(&state, &caller, issue()).await,
        Err(Refusal::Busy)
    ));
    caller.gone.cancel();
    assert!(matches!(
        service.handle(&state, &other, pending()).await,
        Err(Refusal::Cancelled)
    ));
    service
        .handle(&state, &other, DirectOperation::Disable { revision })
        .await
        .unwrap();
    assert!(!state.store.direct_host().unwrap().enabled);
    stop(&state).await;
}

#[tokio::test]
async fn network_changes_keep_a_healthy_registration_and_socket_loss_retries() {
    let (state, dir) = app_state_for_sockets("direct-network-changes");
    pair_row(&state, &Keys::new(dir.to_path_buf(), &state.store));
    let (close, first_close) = oneshot::channel();
    let local = Arc::new(Local {
        first_close: Mutex::new(Some(first_close)),
        ..Default::default()
    });
    install(&state, dir.to_path_buf(), local.clone()).unwrap();
    let service = state.direct.get().unwrap();
    let caller = control_caller(Admission::local(), CancellationToken::new());
    let status = || service.handle(&state, &caller, DirectOperation::Status);

    tokio::time::timeout(PATIENCE, local.registrations.notified())
        .await
        .unwrap();
    for _ in 0..3 {
        service.changed.send_modify(|n| *n += 1);
        crate::test_support::runtime_settled().await;
        assert!(matches!(
            status().await.unwrap(),
            DirectResult::Status {
                service: DirectService::Online,
                failure: None,
                ..
            }
        ));
        assert!(local.registrations.notified().now_or_never().is_none());
    }
    close.send(SocketClose::Lost).unwrap();
    tokio::time::timeout(PATIENCE, local.registrations.notified())
        .await
        .unwrap();
    crate::test_support::runtime_settled().await;
    assert!(matches!(
        status().await.unwrap(),
        DirectResult::Status {
            service: DirectService::Online,
            failure: None,
            ..
        }
    ));
    stop(&state).await;
}

#[tokio::test]
async fn replacement_stops_registration_until_a_new_network_change() {
    let (state, dir) = app_state_for_sockets("direct-replaced");
    pair_row(&state, &Keys::new(dir.to_path_buf(), &state.store));
    let (close, first_close) = oneshot::channel();
    let local = Arc::new(Local {
        first_close: Mutex::new(Some(first_close)),
        ..Default::default()
    });
    install(&state, dir.to_path_buf(), local.clone()).unwrap();
    let service = state.direct.get().unwrap();
    let caller = control_caller(Admission::local(), CancellationToken::new());
    let status = || service.handle(&state, &caller, DirectOperation::Status);
    tokio::time::timeout(PATIENCE, local.registrations.notified())
        .await
        .unwrap();
    service.changed.send_modify(|n| *n += 1);
    close.send(SocketClose::Replaced).unwrap();

    // Advance past even the longest ordinary retry before checking the mailbox.
    crate::test_support::runtime_advanced(Duration::from_secs(65)).await;
    assert!(matches!(
        status().await.unwrap(),
        DirectResult::Status {
            service: DirectService::Offline,
            ..
        }
    ));
    assert!(local.registrations.notified().now_or_never().is_none());

    service.changed.send_modify(|n| *n += 1);
    tokio::time::timeout(PATIENCE, local.registrations.notified())
        .await
        .unwrap();
    stop(&state).await;
}

#[tokio::test(start_paused = true)]
async fn a_limit_is_visible_while_another_room_waits_for_its_first_registration() {
    let (state, dir) = app_state_for_sockets("direct-shared-limit");
    let keys = Keys::new(dir.to_path_buf(), &state.store);
    let row = pair_row(&state, &keys);
    pair_row(&state, &keys);
    let (close, first_close) = oneshot::channel();
    let local = Arc::new(Local {
        first_close: Mutex::new(Some(first_close)),
        ..Default::default()
    });
    local.limit_next_registration();
    install(&state, dir.to_path_buf(), local.clone()).unwrap();
    let service = state.direct.get().unwrap();
    let caller = control_caller(Admission::local(), CancellationToken::new());
    let status = || service.handle(&state, &caller, DirectOperation::Status);
    tokio::time::timeout(PATIENCE, local.registrations.notified())
        .await
        .unwrap();
    crate::test_support::clock::tasks_idle().await;
    assert!(matches!(
        status().await.unwrap(),
        DirectResult::Status {
            service: DirectService::Offline,
            failure: Some(DirectFailure::ServiceLimited),
            ..
        }
    ));
    assert!(local.registrations.notified().now_or_never().is_none());

    service.reopen(ORIGIN, row.grant.computer);
    tokio::time::timeout(PATIENCE, local.registrations.notified())
        .await
        .unwrap();
    local.limit_next_registration();
    tokio::time::timeout(PATIENCE, local.registrations.notified())
        .await
        .unwrap();
    crate::test_support::clock::tasks_idle().await;
    assert!(matches!(
        status().await.unwrap(),
        DirectResult::Status {
            service: DirectService::Online,
            failure: None,
            ..
        }
    ));
    close.send(SocketClose::Lost).unwrap();
    crate::test_support::clock::tasks_idle().await;
    assert!(matches!(
        status().await.unwrap(),
        DirectResult::Status {
            service: DirectService::Offline,
            failure: Some(DirectFailure::ServiceLimited),
            ..
        }
    ));
    stop(&state).await;
}

#[tokio::test]
async fn rotating_the_owner_key_ends_the_shared_invitation_and_preserves_the_roster() {
    let (state, dir) = app_state_for_sockets("direct-owner-rotation");
    let row = pair_row(&state, &Keys::new(dir.to_path_buf(), &state.store));
    let network = Arc::new(Local::default());
    install(&state, dir.to_path_buf(), network.clone()).unwrap();
    let service = state.direct.get().unwrap();
    tokio::time::timeout(PATIENCE, network.registrations.notified())
        .await
        .unwrap();
    let owner = &state.owner_key;
    owner.enable(&crate::owner_key::path_in(&dir)).unwrap();
    let query = format!("key={}", owner.current().unwrap());
    let remote = control_caller(
        Admission::owner(owner.admit(Some(&query)).unwrap()),
        CancellationToken::new(),
    );
    let local = control_caller(Admission::local(), CancellationToken::new());

    let DirectResult::Status {
        revision,
        enabled: true,
        ..
    } = service
        .handle(&state, &remote, DirectOperation::Status)
        .await
        .unwrap()
    else {
        panic!("the remote owner can read the enabled status")
    };
    let DirectResult::Devices { devices, .. } = service
        .handle(&state, &remote, DirectOperation::List)
        .await
        .unwrap()
    else {
        panic!("the remote owner can read the paired devices")
    };
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0].device, encode(row.grant.device));

    let issue = || DirectOperation::Issue {
        revision: revision.clone(),
        detached: false,
    };
    let DirectResult::Invitation { pairing, .. } =
        service.handle(&state, &remote, issue()).await.unwrap()
    else {
        panic!("the remote owner can issue an invitation");
    };
    let pending = || DirectOperation::Pending {
        pairing: pairing.clone(),
    };
    assert!(matches!(
        service.handle(&state, &remote, pending()).await,
        Ok(DirectResult::Pending { .. })
    ));
    assert!(matches!(
        service.handle(&state, &local, pending()).await,
        Err(Refusal::Forbidden)
    ));

    owner.rotate().unwrap();
    assert!(matches!(
        service
            .handle(&state, &remote, DirectOperation::Status)
            .await,
        Err(Refusal::Forbidden)
    ));
    assert!(matches!(
        service.handle(&state, &local, pending()).await,
        Err(Refusal::Cancelled)
    ));
    assert!(!service.live.lock().unwrap().rooms[&row.grant.device]
        .live
        .is_cancelled());
    assert!(state.store.direct_host().unwrap().devices[0].grant == row.grant);
    stop(&state).await;
}

#[tokio::test]
async fn rename_changes_only_the_named_devices_display_profile_after_commit() {
    let (state, mut dir) = app_state_for_sockets("direct-device-rename");
    let keys = Keys::new(dir.to_path_buf(), &state.store);
    let row = pair_row(&state, &keys);
    let other = pair_row(&state, &keys);
    let last_used_at = row.paired_at + 1;
    state
        .store
        .try_direct_write(|db| {
            db.reconnect_direct(
                &row.grant,
                &row.grant,
                &row.reference,
                &row.reference,
                last_used_at,
            )
        })
        .unwrap()
        .unwrap()
        .unwrap();
    install(&state, dir.to_path_buf(), Arc::new(Local::default())).unwrap();
    let service = state.direct.get().unwrap();
    let live_grant = service.live.lock().unwrap().rooms[&row.grant.device]
        .live
        .clone();
    let local = control_caller(Admission::local(), CancellationToken::new());
    let list = || async {
        let DirectResult::Devices { revision, devices } = service
            .handle(&state, &local, DirectOperation::List)
            .await
            .unwrap()
        else {
            panic!("a list of paired devices");
        };
        (revision, devices)
    };
    let (before, original) = list().await;
    let device = encode(row.grant.device);
    let rename = |revision: &str, name: &str| DirectOperation::Rename {
        revision: revision.into(),
        device: device.clone(),
        name: name.into(),
    };

    for (caller, operation, expected) in [
        (&local, rename("stale", "Stale rename"), Refusal::Stale),
        (&local, rename(&before, " \t"), Refusal::InvalidName),
        (
            &local,
            rename(&before, &"x".repeat(65)),
            Refusal::InvalidName,
        ),
        (
            &local,
            rename(&before, &"\u{540d}".repeat(43)),
            Refusal::InvalidName,
        ),
        (
            &local,
            rename(&before, "Name\ncontinued"),
            Refusal::InvalidName,
        ),
    ] {
        let refused = service.handle(&state, caller, operation).await.unwrap_err();
        assert_eq!(refused, expected);
    }

    let db = rusqlite::Connection::open(dir.join("octoboard.db")).unwrap();
    db.execute_batch(
        "CREATE TRIGGER refuse_profile_change BEFORE UPDATE OF profile ON direct_devices
         BEGIN SELECT RAISE(ABORT, 'refuse profile change'); END;",
    )
    .unwrap();
    let failed = service
        .handle(&state, &local, rename(&before, "Write refused"))
        .await;
    assert!(matches!(failed, Err(Refusal::Storage(_))), "{failed:?}");
    let (unchanged, devices) = list().await;
    assert_eq!(unchanged, before);
    assert_eq!(
        serde_json::to_value(devices).unwrap(),
        serde_json::to_value(original).unwrap()
    );
    assert!(state
        .store
        .direct_host()
        .unwrap()
        .devices
        .iter()
        .all(|saved| saved.profile.name == row.profile.name));
    db.execute_batch("DROP TRIGGER refuse_profile_change")
        .unwrap();
    drop(db);

    let mut events = state.subscribe();
    let DirectResult::Applied { revision } = service
        .handle(&state, &local, rename(&before, " Travel laptop "))
        .await
        .unwrap()
    else {
        panic!("an applied rename");
    };
    assert_ne!(revision, before);
    assert!(std::iter::from_fn(|| events.try_recv().ok()).any(
        |event| matches!(event, Event::DirectAccessChanged { revision: announced } if announced == revision)
    ));

    let (listed, devices) = list().await;
    assert_eq!(listed, revision);
    let renamed = devices.iter().find(|entry| entry.device == device).unwrap();
    assert_eq!(renamed.name, "Travel laptop");
    assert_eq!(renamed.paired_at, row.paired_at);
    assert_eq!(renamed.last_used_at, Some(last_used_at));
    assert_eq!(
        devices
            .iter()
            .find(|entry| entry.device == encode(other.grant.device))
            .unwrap()
            .name,
        other.profile.name
    );
    assert!(!live_grant.is_cancelled());

    stop(&state).await;
    let reopened = app_state_again(&mut dir);
    let saved = reopened
        .store
        .direct_host()
        .unwrap()
        .devices
        .into_iter()
        .find(|saved| saved.grant.device == row.grant.device)
        .unwrap();
    assert_eq!(saved.profile.name, "Travel laptop");
    assert!(saved.profile.kind == row.profile.kind);
    assert!(saved.grant == row.grant);
    assert_eq!(saved.client, row.client);
    assert_eq!(saved.admission, row.admission);
    assert_eq!(saved.reference, row.reference);
    assert_eq!(saved.shared_owner, row.shared_owner);
    assert_eq!(saved.paired_at, row.paired_at);
    assert_eq!(saved.last_used_at, Some(last_used_at));
}

#[tokio::test]
async fn retiring_a_corrupt_room_cannot_delete_another_record() {
    let (state, dir) = app_state_for_sockets("direct-key-reference");
    let keys = Keys::new(dir.to_path_buf(), &state.store);
    let mut row = pair_row(&state, &keys);
    let saved = state.store.direct_host().unwrap().identity.unwrap();
    install(&state, dir.to_path_buf(), Arc::new(Local::default())).unwrap();
    row.reference = saved.1.clone();
    state.direct.get().unwrap().retire(row);
    stop(&state).await;
    assert!(keys.identity(&saved).is_ok());
}

#[test]
fn transport_dependencies_stay_quiet_even_when_trace_is_enabled() {
    use tracing_subscriber::{layer::SubscriberExt, EnvFilter};
    let subscriber = tracing_subscriber::registry()
        .with(tracing_subscriber::filter::filter_fn(|meta| {
            octoboard_direct::public_log_target(meta.target())
        }))
        .with(EnvFilter::new("trace"));
    tracing::subscriber::with_default(subscriber, || {
        assert!(tracing::enabled!(target:"octoboardd::server", tracing::Level::INFO));
        assert!(!tracing::enabled!(target:"quinn::endpoint",tracing::Level::TRACE));
        assert!(!tracing::enabled!(target:"quinn_proto::connection",tracing::Level::DEBUG));
        assert!(!tracing::enabled!(target:"quinn_udp",tracing::Level::WARN));
        assert!(!tracing::enabled!(target:"rustls::client",tracing::Level::DEBUG));
        assert!(!tracing::enabled!(target:"tungstenite::protocol",tracing::Level::TRACE));
    });
}

#[tokio::test]
async fn an_unconfigured_host_reports_the_contract_default_without_registration() {
    let (state, dir) = app_state_for_sockets("direct-default");
    install(&state, dir.to_path_buf(), Arc::new(Local::default())).unwrap();
    let service = state.direct.get().unwrap();
    let caller = control_caller(Admission::local(), CancellationToken::new());
    let DirectResult::Status {
        origin,
        enabled,
        service: status,
        ..
    } = service
        .handle(&state, &caller, DirectOperation::Status)
        .await
        .unwrap()
    else {
        panic!()
    };
    assert!(!enabled && matches!(status, DirectService::Off));
    assert_eq!(
        origin,
        include_str!("../../../../../../contracts/direct/v1/default-origin.txt").trim()
    );
    assert!(state.store.direct_host().unwrap().identity.is_none());
    stop(&state).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn disconnect_after_admission_does_not_cancel_the_request() {
    let (state, mut dir) = app_state_for_sockets("direct-disconnect");
    let grant = CancellationToken::new();
    let connection = grant.child_token();
    let mut paired = socket(streams::connected_routes(
        state.clone(),
        [1; 32],
        grant.clone(),
        connection.clone(),
    ))
    .await;
    let (ready, waiting) = oneshot::channel();
    let (resume, wait) = std::sync::mpsc::channel();
    state.store.before_paired_access(move || {
        let _ = ready.send(());
        let _ = wait.recv_timeout(PATIENCE);
    });
    let edit = json!({"type":"update_settings","id":"write","auto_pull_repositories":true});
    paired.send(Message::Text(edit.to_string())).await.unwrap();
    tokio::time::timeout(PATIENCE, waiting)
        .await
        .unwrap()
        .unwrap();
    connection.cancel();
    drop(paired);
    resume.send(()).unwrap();
    tokio::time::timeout(PATIENCE, async {
        while !state.store.auto_pull_repositories().unwrap() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert!(!grant.is_cancelled());
    assert!(app_state_again(&mut dir)
        .store
        .auto_pull_repositories()
        .unwrap());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn model_restart_records_exit_after_socket_and_grant_are_gone() {
    restart_from_paired_socket(Restart::RevokeAfter).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn revocation_during_an_unsuccessful_relaunch_restores_interrupted_status() {
    restart_from_paired_socket(Restart::Fail).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn revoking_while_changing_model_still_starts_the_replacement() {
    restart_from_paired_socket(Restart::RevokeDuring).await;
}

#[derive(Clone, Copy, PartialEq)]
enum Restart {
    RevokeAfter,
    RevokeDuring,
    Fail,
}

async fn restart_from_paired_socket(case: Restart) {
    use crate::protocol::{AgentId, SessionStatus};
    use crate::test_support::{
        idle_stand_in, project_session, stand_in_launch, workspace_with_project_and_accounts,
    };
    let (state, mut dir) = workspace_with_project_and_accounts("direct-model");
    let mut project = state.store.get_project("project-1").unwrap().unwrap();
    project.path = dir.to_string_lossy().into_owned();
    state.store.update_project(&project).unwrap();
    state
        .store
        .insert_session(&project_session("s", AgentId::CLAUDE, SessionStatus::Idle))
        .unwrap();
    let first = idle_stand_in("s");
    state.register_live(first.clone());
    crate::coordinator::exit_watch::watch_exit(&state, first.clone());
    let processes = Arc::new(Mutex::new(Vec::new()));
    let keep = processes.clone();
    let grant = CancellationToken::new();
    let revoke = grant.clone();
    let saved = state.store.clone();
    *state.model_launcher.lock().unwrap() = Some(Arc::new(move |request| {
        if case != Restart::RevokeAfter {
            assert_eq!(
                saved.get_session("s").unwrap().unwrap().status,
                SessionStatus::Idle
            );
            revoke.cancel();
            if case == Restart::Fail {
                anyhow::bail!("the replacement could not start");
            }
        }
        stand_in_launch(&keep, &Default::default(), || {})(request)
    }));
    let connection = grant.child_token();
    let mut paired = socket(streams::connected_routes(
        state.clone(),
        [1; 32],
        grant.clone(),
        connection.clone(),
    ))
    .await;
    let edit = json!({"type":"set_session_model","session":"s","id":"model","model":"opus"});
    paired.send(Message::Text(edit.to_string())).await.unwrap();
    if case == Restart::Fail {
        tokio::time::timeout(PATIENCE, async {
            grant.cancelled().await;
            while state.is_launching("s")
                || state.session_record("s").unwrap().status == SessionStatus::Idle
            {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        assert!(state.live_session("s").is_none());
        assert_eq!(
            app_state_again(&mut dir)
                .session_record("s")
                .unwrap()
                .status,
            SessionStatus::Interrupted
        );
        return;
    }
    if case == Restart::RevokeDuring {
        tokio::time::timeout(PATIENCE, async {
            grant.cancelled().await;
            while state.is_launching("s") || state.live_session("s").is_none() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            state.session_record("s").unwrap().status,
            SessionStatus::Idle
        );
    } else {
        loop {
            let reply = receive(&mut paired).await;
            if reply["id"] == "model" {
                assert_eq!(reply["type"], "session_model_set", "{reply}");
                break;
            }
        }
    }
    assert_ne!(state.live_session("s").unwrap().launch_id, first.launch_id);
    drop(paired);
    connection.cancel();
    grant.cancel();
    assert_eq!(processes.lock().unwrap().len(), 1);
    processes.lock().unwrap().clear();
    tokio::time::timeout(PATIENCE, async {
        while state.live_session("s").is_some()
            || state.session_record("s").unwrap().status != SessionStatus::Interrupted
        {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        app_state_again(&mut dir)
            .session_record("s")
            .unwrap()
            .status,
        SessionStatus::Interrupted
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_locked_database_never_delays_disconnect_and_both_writes_are_retried() {
    let (state, mut dir) = app_state_for_sockets("direct-unsaved");
    let keys = Keys::new(dir.to_path_buf(), &state.store);
    let row = pair_row(&state, &keys);
    let other = pair_row(&state, &keys);
    install(&state, dir.to_path_buf(), Arc::new(Local::default())).unwrap();
    let service = state.direct.get().unwrap();
    let revision = || service.live.lock().unwrap().revision.clone();
    let token = |id: Id| service.live.lock().unwrap().rooms[&id].live.clone();
    let target = token(row.grant.device);
    let sibling = token(other.grant.device);
    let mut paired = socket(streams::routes(state.clone(), target.clone())).await;
    let blocker = rusqlite::Connection::open(dir.join("octoboard.db")).unwrap();
    blocker.execute_batch("BEGIN IMMEDIATE").unwrap();
    let caller = control_caller(Admission::local(), CancellationToken::new());
    let revoke = DirectOperation::Revoke {
        revision: revision(),
        device: encode(row.grant.device),
    };
    SAVE_WAIT_OVERRIDE.with(|wait| wait.set(Some(Duration::ZERO)));
    assert!(matches!(
        service.handle(&state, &caller, revoke).await,
        Err(Refusal::Unsaved)
    ));
    assert!(target.is_cancelled() && !sibling.is_cancelled());
    assert!(!service
        .live
        .lock()
        .unwrap()
        .rooms
        .contains_key(&row.grant.device));
    let disable = DirectOperation::Disable {
        revision: revision(),
    };
    assert!(matches!(
        service.handle(&state, &caller, disable).await,
        Err(Refusal::Unsaved)
    ));
    SAVE_WAIT_OVERRIDE.with(|wait| wait.set(None));
    assert!(sibling.is_cancelled());
    assert!(!service.live.lock().unwrap().host.enabled);
    let enable = DirectOperation::Enable {
        revision: revision(),
        origin: ORIGIN.into(),
    };
    assert!(matches!(
        service.handle(&state, &caller, enable).await,
        Err(Refusal::Storage("other"))
    ));
    // A roster update already queued may reach the client before the socket closes.
    tokio::time::timeout(PATIENCE, async {
        loop {
            match paired.next().await {
                None | Some(Err(_) | Ok(Message::Close(_))) => return,
                Some(Ok(Message::Text(text))) => {
                    let event: Value = serde_json::from_str(&text).unwrap();
                    assert_eq!(event["type"], "direct_access_changed");
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                Some(Ok(frame)) => panic!("unexpected frame before disconnect: {frame:?}"),
            }
        }
    })
    .await
    .expect("the paired connection closes while the database is still locked");
    // Key removal cannot wait for the database to become writable.
    tokio::time::timeout(PATIENCE, async {
        while keys.get(&row.reference).is_ok() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert!(keys.load_room(&other).is_ok());
    blocker.execute_batch("ROLLBACK").unwrap();
    tokio::time::timeout(PATIENCE, async {
        while service.live.lock().unwrap().unsaved != 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    let host = app_state_again(&mut dir).store.direct_host().unwrap();
    assert!(!host.enabled && host.devices.len() == 1 && host.devices[0].grant == other.grant);
    stop(&state).await;
}

#[tokio::test]
async fn the_browser_port_can_issue_an_invitation_with_its_owner_key() {
    let (state, dir) = app_state_for_sockets("direct-browser-invitation");
    pair_row(&state, &Keys::new(dir.to_path_buf(), &state.store));
    install(&state, dir.to_path_buf(), Arc::new(Local::default())).unwrap();
    state
        .owner_key
        .enable(&crate::owner_key::path_in(&dir))
        .unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = listener.local_addr().unwrap();
    let _served =
        crate::browser::serve_on_port(listener, crate::server::browser_router(state.clone()));
    let key = state.owner_key.current().unwrap();
    let (mut browser, _) = connect_async(format!("ws://{origin}/ws/control?key={key}"))
        .await
        .unwrap();
    let hello = receive(&mut browser).await;
    assert_eq!(hello["type"], "hello");
    let snapshot = receive(&mut browser).await;
    assert_eq!(snapshot["type"], "snapshot");
    assert_eq!(snapshot["host"]["access_via"], "browser");
    assert_eq!(snapshot["host"]["direct_access"], true);

    let status = json!({"type":"direct","id":"status","operation":{"kind":"status"}});
    browser
        .send(Message::Text(status.to_string()))
        .await
        .unwrap();
    let reply = reply_with_id(&mut browser, "status").await;
    assert_eq!(reply["result"]["kind"], "status");
    assert_eq!(reply["result"]["enabled"], true);
    let revision = &reply["result"]["revision"];
    let pair = json!({"type":"direct","id":"pair","operation":{"kind":"issue","revision":revision,"detached":false}});
    browser.send(Message::Text(pair.to_string())).await.unwrap();
    let reply = reply_with_id(&mut browser, "pair").await;
    assert_eq!(reply["result"]["kind"], "invitation");
    assert!(reply["result"]["uri"]
        .as_str()
        .unwrap()
        .starts_with("octoboard+direct://v1/"));
    assert!(!reply["result"]["qr"].as_array().unwrap().is_empty());

    let pending = json!({"type":"direct","id":"pending","operation":{"kind":"pending","pairing":reply["result"]["pairing"]}});
    browser
        .send(Message::Text(pending.to_string()))
        .await
        .unwrap();
    let reply = reply_with_id(&mut browser, "pending").await;
    assert_eq!(reply["result"]["kind"], "pending");
    drop(browser);
    stop(&state).await;
}

#[tokio::test]
async fn a_paired_socket_can_rename_its_device_and_revoke_only_other_devices() {
    let (state, dir) = app_state_for_sockets("direct-protected-device");
    let keys = Keys::new(dir.to_path_buf(), &state.store);
    let current = pair_row(&state, &keys);
    let other = pair_row(&state, &keys);
    install(&state, dir.to_path_buf(), Arc::new(Local::default())).unwrap();
    let service = state.direct.get().unwrap();
    let grant = service.live.lock().unwrap().rooms[&current.grant.device]
        .live
        .clone();
    let mut paired = socket(streams::connected_routes(
        state.clone(),
        current.grant.device,
        grant.clone(),
        grant.child_token(),
    ))
    .await;
    let request = |id: &str, operation: Value| {
        Message::Text(json!({"type":"direct","id":id,"operation":operation}).to_string())
    };
    paired
        .send(request("list", json!({"kind":"list"})))
        .await
        .unwrap();
    let reply = reply_with_id(&mut paired, "list").await;
    assert_eq!(reply["result"]["kind"], "devices");
    let roster = reply["result"]["devices"].as_array().unwrap();
    assert_eq!(roster.len(), 2);
    let current_id = encode(current.grant.device);
    let other_id = encode(other.grant.device);
    assert_eq!(
        roster
            .iter()
            .find(|row| row["device"] == current_id)
            .unwrap()["current"],
        true
    );
    assert_ne!(
        roster.iter().find(|row| row["device"] == other_id).unwrap()["current"],
        true
    );
    let revision = &reply["result"]["revision"];
    let revoke = |device| json!({"kind":"revoke","revision":revision,"device":device});

    paired
        .send(request("self", revoke(&current_id)))
        .await
        .unwrap();
    let reply = reply_with_id(&mut paired, "self").await;
    assert_eq!(reply["type"], "error");
    assert_eq!(reply["code"], "direct_forbidden");

    let rename = json!({"kind":"rename","revision":revision,"device":current_id,"name":"Renamed"});
    paired.send(request("rename", rename)).await.unwrap();
    let reply = reply_with_id(&mut paired, "rename").await;
    assert_eq!(reply["result"]["kind"], "applied", "{reply}");
    let revision = &reply["result"]["revision"];
    let revoke = |device| json!({"kind":"revoke","revision":revision,"device":device});

    paired
        .send(request("other", revoke(other_id)))
        .await
        .unwrap();
    let reply = reply_with_id(&mut paired, "other").await;
    assert_eq!(reply["result"]["kind"], "applied");
    let remaining = state.store.direct_host().unwrap().devices;
    assert_eq!(remaining.len(), 1);
    assert!(remaining[0].grant == current.grant);
    assert_eq!(remaining[0].profile.name, "Renamed");
    assert!(!grant.is_cancelled());
    stop(&state).await;
}

async fn reply_with_id(socket: &mut Socket, id: &str) -> Value {
    tokio::time::timeout(PATIENCE, async {
        loop {
            let frame = receive(socket).await;
            if frame["id"] == id {
                return frame;
            }
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn a_paired_socket_can_get_ssh_details_without_a_credential() {
    let (state, _dir) = app_state_for_sockets("direct-ssh");
    let mut paired = socket(streams::routes(state, CancellationToken::new())).await;
    paired
        .send(Message::Text(
            json!({"type":"connection_details","id":"ssh","host":"h.example","ssh_port":2200})
                .to_string(),
        ))
        .await
        .unwrap();
    let reply = receive(&mut paired).await;
    assert_eq!(reply["type"], "connection_details");
    assert_eq!(reply["id"], "ssh");
    let details = reply["connection"]["text"].as_str().unwrap();
    assert!(details.contains("@h.example:2200"), "{details}");
    assert!(!details.contains("key="), "{details}");
}

#[tokio::test]
async fn startup_retires_only_orphans_in_the_local_key_journal() {
    let (state, dir) = app_state_for_sockets("direct-orphans");
    let keys = Keys::new(dir.to_path_buf(), &state.store);
    let row = pair_row(&state, &keys);
    let removed = pair_row(&state, &keys);
    state.store.disconnect_direct(Some(&removed)).unwrap();
    let stale = keys.reference();
    keys.put(&stale, &Registration::generate_identity().unwrap())
        .unwrap();
    install(&state, dir.to_path_buf(), Arc::new(Local::default())).unwrap();
    stop(&state).await;
    assert!(keys.get(&stale).is_err() && keys.get(&removed.reference).is_err());
    assert!(keys.load_room(&row).is_ok());
    assert!(state.store.direct_key_references(true).unwrap().is_empty());
    assert_eq!(state.store.direct_key_references(false).unwrap().len(), 2);
}

#[tokio::test]
async fn missing_material_stays_closed_then_rechecks_the_same_pin_on_wake() {
    let (state, dir) = app_state_for_sockets("direct-wake");
    let row = pair_row(&state, &Keys::new(dir.to_path_buf(), &state.store));
    let file = dir
        .join("direct-keys")
        .join(row.reference.split_once('-').unwrap().1);
    let away = dir.join("away");
    std::fs::rename(&file, &away).unwrap();
    let local = Arc::new(Local::default());
    install(&state, dir.to_path_buf(), local.clone()).unwrap();
    let service = state.direct.get().unwrap();
    tokio::time::timeout(PATIENCE, async {
        while service.live.lock().unwrap().report().1 != Some(DirectFailure::KeyUnavailable) {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert!(local.registrations.notified().now_or_never().is_none());
    std::fs::rename(&away, &file).unwrap();
    service.changed.send_modify(|n| *n += 1);
    tokio::time::timeout(PATIENCE, local.registrations.notified())
        .await
        .unwrap();
    stop(&state).await;
}

#[tokio::test]
async fn an_unreadable_roster_refuses_management_with_a_storage_error() {
    let (state, dir) = app_state_for_sockets("direct-store-error");
    let db = rusqlite::Connection::open(dir.join("octoboard.db")).unwrap();
    db.execute_batch("ALTER TABLE direct_devices RENAME TO hidden_devices")
        .unwrap();
    install(&state, dir.to_path_buf(), Arc::new(Local::default())).unwrap();
    let service = state.direct.get().unwrap();
    let caller = control_caller(Admission::local(), CancellationToken::new());
    let status = || service.handle(&state, &caller, DirectOperation::Status);
    assert!(matches!(status().await, Err(Refusal::Storage(_))));
    db.execute_batch("ALTER TABLE hidden_devices RENAME TO direct_devices")
        .unwrap();
    tokio::time::timeout(PATIENCE, async {
        while status().await.is_err() {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    stop(&state).await;
    assert!(matches!(status().await, Err(Refusal::Stopping)));
}

#[tokio::test]
async fn a_replaced_room_does_not_prevent_an_independent_invitation() {
    let (state, dir) = app_state_for_sockets("direct-independent");
    let keys = Keys::new(dir.to_path_buf(), &state.store);
    let row = pair_row(&state, &keys);
    let local = Arc::new(Local::default());
    install(&state, dir.to_path_buf(), local.clone()).unwrap();
    let service = state.direct.get().unwrap();
    tokio::time::timeout(PATIENCE, local.registrations.notified())
        .await
        .unwrap();
    let revision = {
        let mut live = service.live.lock().unwrap();
        let room = live.rooms.get_mut(&row.grant.device).unwrap();
        room.online = false;
        room.failure = Some(DirectFailure::ServiceLimited);
        live.revision.clone()
    };
    let caller = control_caller(Admission::local(), CancellationToken::new());
    let issued = service
        .handle(
            &state,
            &caller,
            DirectOperation::Issue {
                revision,
                detached: false,
            },
        )
        .await
        .unwrap();
    assert!(matches!(issued, DirectResult::Invitation { .. }));
    assert!(matches!(
        service.live.lock().unwrap().report().0,
        DirectService::Online
    ));
    stop(&state).await;
}

#[tokio::test]
async fn a_room_recovers_from_transient_errors_and_rechecks_an_identity_on_wake() {
    for failure in [Error::Internal, Error::Permission, Error::Identity] {
        let (state, dir) = app_state_for_sockets("direct-room-recovery");
        pair_row(&state, &Keys::new(dir.to_path_buf(), &state.store));
        let local = Arc::new(Local::default());
        *local.first_receive.lock().unwrap() = Some(failure);
        install(&state, dir.to_path_buf(), local.clone()).unwrap();
        let service = state.direct.get().unwrap();
        tokio::time::timeout(PATIENCE, async {
            local.registrations.notified().await;
            while service.live.lock().unwrap().report().1.is_none() {
                tokio::task::yield_now().await;
            }
            if failure == Error::Identity {
                service.changed.send_modify(|n| *n += 1);
                local.registrations.notified().await;
            }
            while !matches!(
                service.live.lock().unwrap().report().0,
                DirectService::Online
            ) {
                tokio::task::yield_now().await;
            }
            assert!(local.registrations.notified().now_or_never().is_none());
        })
        .await
        .unwrap();
        stop(&state).await;
    }
}

#[tokio::test(start_paused = true)]
async fn reopening_wakes_backoff_without_reserving_the_invitation_slot() {
    let (state, dir) = app_state_for_sockets("direct-release");
    let local = Arc::new(Local::default());
    local
        .paused
        .store(true, std::sync::atomic::Ordering::SeqCst);
    install(&state, dir.to_path_buf(), local).unwrap();
    let service = state.direct.get().unwrap();
    let private = Registration::generate_identity().unwrap();
    let computer = Registration::identity_pin(&private).unwrap();
    let (_, reg) = Registration::invite(&private, "Host".into(), ORIGIN.into(), None).unwrap();
    let cancel = CancellationToken::new();
    let waiting = service.register(&reg, ORIGIN, computer, rooms::Purpose::Reconnect, &cancel);
    tokio::pin!(waiting);
    assert!(waiting.as_mut().now_or_never().is_none());
    assert!(service.registration.try_lock().is_ok());
    service.reopen(ORIGIN, computer);
    service
        .register(&reg, ORIGIN, computer, rooms::Purpose::Pair, &cancel)
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(3), waiting)
        .await
        .unwrap()
        .unwrap();
    stop(&state).await;
}

#[tokio::test]
async fn a_network_change_during_upgrade_keeps_a_successful_registration() {
    let (state, dir) = app_state_for_sockets("direct-wake-during-upgrade");
    pair_row(&state, &Keys::new(dir.to_path_buf(), &state.store));
    let local = Arc::new(Local::default());
    install(&state, dir.to_path_buf(), local.clone()).unwrap();
    let service = state.direct.get().unwrap();
    let changed = service.changed.clone();
    *local.on_register.lock().unwrap() = Some(Box::new(move || {
        changed.send_modify(|n| *n += 1);
    }));
    let caller = control_caller(Admission::local(), CancellationToken::new());

    tokio::time::timeout(PATIENCE, local.registrations.notified())
        .await
        .unwrap();
    crate::test_support::runtime_advanced(PATIENCE).await;

    assert!(matches!(
        service
            .handle(&state, &caller, DirectOperation::Status)
            .await
            .unwrap(),
        DirectResult::Status {
            service: DirectService::Online,
            failure: None,
            ..
        }
    ));
    assert!(local.registrations.notified().now_or_never().is_none());
    stop(&state).await;
}

#[tokio::test]
async fn invitation_registration_preserves_a_service_refusal_and_drops_its_claim() {
    let (state, dir) = app_state_for_sockets("direct-registration-refusal");
    candidate(&state, &Keys::new(dir.to_path_buf(), &state.store));
    let local = Arc::new(Local::default());
    install(&state, dir.to_path_buf(), local.clone()).unwrap();
    let service = state.direct.get().unwrap();
    let caller = control_caller(Admission::local(), CancellationToken::new());
    for (failure, expected) in [
        (Error::Incompatible, Refusal::Incompatible),
        (Error::Expired, Refusal::Expired),
    ] {
        *local.refusal.lock().unwrap() = Some(failure);
        let revision = service.live.lock().unwrap().revision.clone();
        let result = service
            .handle(
                &state,
                &caller,
                DirectOperation::Issue {
                    revision,
                    detached: false,
                },
            )
            .await;
        assert!(matches!(result, Err(error) if error == expected));
        assert!(service.live.lock().unwrap().pending.is_none());
    }
    stop(&state).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn short_contention_and_shutdown_retry_both_preserve_revocation() {
    for stop_before_retry in [false, true] {
        let (state, mut dir) = app_state_for_sockets("direct-contention");
        let row = pair_row(&state, &Keys::new(dir.to_path_buf(), &state.store));
        install(&state, dir.to_path_buf(), Arc::new(Local::default())).unwrap();
        let service = state.direct.get().unwrap();
        let token = service.live.lock().unwrap().rooms[&row.grant.device]
            .live
            .clone();
        let (ready, waiting) = oneshot::channel();
        let (resume, wait) = std::sync::mpsc::channel();
        state.store.before_paired_commit(move || {
            ready.send(()).unwrap();
            wait.recv_timeout(PATIENCE).unwrap();
        });
        let sibling = state.for_grant(CancellationToken::new());
        let busy = tokio::task::spawn_blocking(move || sibling.store.set_interface_language("ja"));
        tokio::time::timeout(PATIENCE, waiting)
            .await
            .unwrap()
            .unwrap();
        let caller = control_caller(Admission::local(), CancellationToken::new());
        let op = DirectOperation::Revoke {
            revision: service.live.lock().unwrap().revision.clone(),
            device: encode(row.grant.device),
        };
        let request = service.handle(&state, &caller, op);
        let retrying = tokio::time::timeout(PATIENCE, service.retrying_save.notified());
        if stop_before_retry {
            SAVE_WAIT_OVERRIDE.with(|wait| wait.set(Some(Duration::ZERO)));
            assert!(matches!(request.await, Err(Refusal::Unsaved)));
            SAVE_WAIT_OVERRIDE.with(|wait| wait.set(None));
            retrying.await.unwrap();
            assert!(token.is_cancelled());
            resume.send(()).unwrap();
        } else {
            let (result, ()) = tokio::join!(request, async {
                retrying.await.unwrap();
                assert!(token.is_cancelled());
                resume.send(()).unwrap();
            });
            assert!(matches!(result, Ok(DirectResult::Applied { .. })));
        }
        busy.await.unwrap().unwrap();
        stop(&state).await;
        assert!(app_state_again(&mut dir)
            .store
            .direct_host()
            .unwrap()
            .devices
            .is_empty());
    }
}

#[tokio::test]
async fn revocation_never_leaves_a_drained_message_for_replay() {
    use crate::protocol::{AgentId, SessionStatus};
    use crate::test_support::{
        idle_stand_in, project_session, workspace_with_project_and_accounts,
    };

    enum Drain {
        Inline,
        Background,
        Pause,
        Hold,
    }
    for drain in [Drain::Inline, Drain::Background, Drain::Pause, Drain::Hold] {
        let (state, _dir) = workspace_with_project_and_accounts("paired-drain");
        state
            .store
            .insert_session(&project_session("s", AgentId::CLAUDE, SessionStatus::Idle))
            .unwrap();
        let live = idle_stand_in("s");
        state.register_live(live.clone());
        let grant = CancellationToken::new();
        let paired = state.for_grant(grant.clone());
        let row = state.store.add_kept_message("s", "hello").unwrap();
        paired.queue_kept_message("s", "hello", row);
        let before = live.input_writes();
        let pause = matches!(drain, Drain::Pause).then(|| paired.pause_outbox("s"));
        let hold = matches!(drain, Drain::Hold).then(|| paired.hold_outbox("s"));
        grant.cancel();
        match drain {
            Drain::Pause => drop(pause),
            Drain::Hold => drop(hold),
            Drain::Background => paired.spawn_flush_outbox("s", SessionStatus::Idle),
            Drain::Inline => {
                tokio::task::spawn_blocking(move || paired.flush_outbox("s", SessionStatus::Idle))
                    .await
                    .unwrap();
            }
        }
        tokio::time::timeout(PATIENCE, async {
            while !state.store.kept_messages("s").unwrap().is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(live.input_writes(), before + 1);
        assert_eq!(state.queued_count("s"), 0);
    }
}
