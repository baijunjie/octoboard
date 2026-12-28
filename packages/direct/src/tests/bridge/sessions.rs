//! Pairing and resumption tests with temporary identities, in-memory stores
//! and signaling, and real loopback transport.
mod lan;
mod vectors;

use super::*;
use crate::{computer::ComputerSession, ClientStore, DirectClient, Session};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use zeroize::Zeroizing;

#[derive(Default)]
pub(crate) struct ClientKeys(Mutex<Zeroizing<Vec<u8>>>, bool);
impl ClientStore for ClientKeys {
    fn spend<'a>(&'a self, _: &'a Target, _: [u8; 32], _: i64) -> BoxFuture<'a, Result<()>> {
        Box::pin(async { Ok(()) })
    }
    fn load<'a>(&'a self, _: &'a Grant) -> BoxFuture<'a, Result<Zeroizing<Vec<u8>>>> {
        Box::pin(async { Ok(self.0.lock().unwrap().clone()) })
    }
    fn commit<'a>(
        &'a self,
        _: Option<&'a Grant>,
        _: &'a Grant,
        keys: &'a [u8],
    ) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            *self.0.lock().unwrap() = Zeroizing::new(keys.to_vec());
            if self.1 {
                tokio::time::pause();
                tokio::time::advance(Duration::from_secs(180)).await;
            }
            Ok(())
        })
    }
}

#[derive(Default)]
struct Room {
    computer: Option<mpsc::Sender<String>>,
    client: Option<mpsc::Sender<String>>,
    hold: Option<oneshot::Sender<()>>,
    delayed: Option<String>,
    capture_offer: Option<oneshot::Sender<String>>,
    fourth: Option<oneshot::Sender<()>>,
    noise: bool,
    disconnected: bool,
    mutation: Option<vectors::Mutation>,
    lan: Option<lan::Trace>,
}
struct End {
    room: Arc<Mutex<Room>>,
    computer: bool,
    rx: mpsc::Receiver<String>,
}
impl Mailbox for End {
    fn supports_lan(&self) -> bool {
        self.room
            .lock()
            .unwrap()
            .lan
            .as_ref()
            .is_some_and(|lan| lan.supported)
    }

    fn send(&mut self, text: String) -> BoxFuture<'_, Result<()>> {
        Box::pin(async move {
            let frame: Value = serde_json::from_str(&text).unwrap();
            let mut room = self.room.lock().unwrap();
            if let Some(lan) = &mut room.lan {
                lan.frames.push(frame.clone());
            }
            let text = match &room.mutation {
                Some(m) if m.matches(&frame) => m.signed(frame.clone()),
                _ => text,
            };
            if self.computer {
                room.client.as_ref().unwrap().try_send(text).unwrap();
                if frame["body"]["kind"] == "proof" {
                    if let Some(reached) = room.fourth.take() {
                        reached.send(()).unwrap();
                    }
                    if room.noise {
                        let tx = room.computer.as_ref().unwrap();
                        tx.try_send("invalid".into()).unwrap();
                        room.disconnected = true;
                    }
                }
            } else {
                let tx = room.computer.clone().unwrap();
                if frame["body"]["kind"] == "offer" {
                    if let Some(capture) = room.capture_offer.take() {
                        capture.send(text.clone()).unwrap();
                    }
                }
                if frame["body"]["kind"] == "proof" {
                    if let Some(held) = room.hold.take() {
                        room.delayed = Some(text);
                        held.send(()).unwrap();
                        return Ok(());
                    }
                }
                tx.try_send(text).unwrap();
                if let Some(stale) = room.delayed.take() {
                    tx.try_send(stale).unwrap();
                }
            }
            Ok(())
        })
    }
    fn receive(&mut self) -> BoxFuture<'_, Result<String>> {
        Box::pin(async {
            if self.computer && self.room.lock().unwrap().disconnected && self.rx.is_empty() {
                return Err(Error::Discovery);
            }
            self.rx.recv().await.ok_or(Error::Discovery)
        })
    }
    fn complete(&mut self) -> BoxFuture<'_, Result<()>> {
        Box::pin(async { Ok(()) })
    }
}

struct Persistent {
    room: Arc<Mutex<Room>>,
    servers: Servers,
}
impl Network for Persistent {
    fn connect<'a>(
        &'a self,
        _: &'a str,
        _: [u8; 32],
        authorization: String,
    ) -> BoxFuture<'a, Result<Box<dyn Mailbox>>> {
        Box::pin(async move {
            let auth: Value =
                serde_json::from_slice(&decode(authorization.strip_prefix("Direct ").unwrap())?)
                    .unwrap();
            let computer = auth["role"] == "computer";
            let (tx, rx) = mpsc::channel(4);
            let mut room = self.room.lock().unwrap();
            if computer {
                room.computer = Some(tx);
            } else {
                room.client = Some(tx);
            }
            Ok(Box::new(End {
                room: self.room.clone(),
                computer,
                rx,
            }) as Box<dyn Mailbox>)
        })
    }
    fn servers(&self) -> BoxFuture<'_, Result<Servers>> {
        Box::pin(async { Ok(self.servers) })
    }
}

struct Peers {
    _dial: tokio::sync::SemaphorePermit<'static>,
    stun: tokio::task::JoinHandle<()>,
    service: Arc<Persistent>,
    client: DirectClient,
    store: Store,
    private: Zeroizing<Vec<u8>>,
}

impl Drop for Peers {
    fn drop(&mut self) {
        self.stun.abort();
    }
}

impl Peers {
    async fn new() -> Self {
        Self::with_slots(1).await
    }

    async fn with_slots(count: u32) -> Self {
        Self::with_stun(count, |source| source, Room::default()).await
    }

    async fn with_stun(count: u32, translate: fn(SocketAddr) -> SocketAddr, room: Room) -> Self {
        let dial = client_slots(count).await;
        let stun = Stun::new(Route::V4).await;
        let service = Arc::new(Persistent {
            room: Arc::new(Mutex::new(room)),
            servers: stun.servers,
        });
        let stun = tokio::spawn(async move {
            loop {
                stun.answer_with(translate).await;
            }
        });
        Self {
            _dial: dial,
            stun,
            client: DirectClient::new(Arc::new(ClientKeys::default()), service.clone()),
            service,
            store: Store::default(),
            private: Registration::generate_identity().unwrap(),
        }
    }

    fn registration(&self) -> Registration {
        let stored = self.store.0.lock().unwrap();
        let saved = stored.as_ref().unwrap();
        Registration::reconnect(
            &self.private,
            ComputerGrant {
                grant: saved.grant.clone(),
                private_room: saved.private_room.clone(),
                client: saved.client,
                admission: saved.admission,
            },
        )
        .unwrap()
    }

    async fn pending(
        &self,
    ) -> (
        Box<crate::computer::Comparison>,
        Box<dyn crate::Provisional>,
    ) {
        let (link, mut registration) = Registration::invite(
            &self.private,
            "Studio".into(),
            "wss://direct.example.org".into(),
            None,
        )
        .unwrap();
        self.client.inspect(link.expose()).unwrap();
        let mut mail = registration
            .register(&*self.service, &CancellationToken::new())
            .await
            .unwrap();
        let profile = Profile {
            name: "Laptop".into(),
            kind: DeviceKind::Computer,
        };
        let client_local = self
            .service
            .room
            .lock()
            .unwrap()
            .lan
            .as_ref()
            .and_then(|lan| lan.client_local);
        let (incoming, pending) = tokio::join!(
            registration.accept(
                &mut *mail,
                &*self.service,
                &self.store,
                CancellationToken::new()
            ),
            async {
                let pair = self.client.pair(link, profile, CancellationToken::new());
                match client_local {
                    Some(addr) => crate::lan::TEST_LOCAL.scope(addr, pair).await,
                    None => pair.await,
                }
            }
        );
        let Incoming::Pending(comparison) = incoming.unwrap() else {
            panic!("missing comparison")
        };
        let pending = pending.unwrap();
        assert_eq!(comparison.code(), pending.code());
        (comparison, pending)
    }

    async fn pair(&self) -> (ComputerSession, Grant, Box<dyn Session>) {
        let (comparison, pending) = self.pending().await;
        let (server, done) = tokio::join!(
            comparison.approve(&self.store),
            pending.wait_for_approval(CancellationToken::new())
        );
        let (grant, session) = done.unwrap();
        (server.unwrap(), grant, session)
    }
}

#[tokio::test]
async fn a_new_signed_dial_displaces_an_abandoned_one_and_ignores_its_late_proof() {
    let peers = Peers::new().await;
    let (server, grant, client) = within(peers.pair()).await;
    client.close();
    drop(server);
    let mut registration = peers.registration();
    let mut mail = registration
        .register(&*peers.service, &CancellationToken::new())
        .await
        .unwrap();
    let (tx, rx) = oneshot::channel();
    peers.service.room.lock().unwrap().hold = Some(tx);
    let calls = async {
        let cancel = CancellationToken::new();
        let (first, ()) = tokio::join!(
            peers.client.reconnect(grant.clone(), cancel.clone()),
            async {
                rx.await.unwrap();
                cancel.cancel();
            }
        );
        assert_eq!(first.err(), Some(Error::Cancelled));
        peers
            .client
            .reconnect(grant, CancellationToken::new())
            .await
    };
    let (host, client) = within(async {
        tokio::join!(
            registration.accept(
                &mut *mail,
                &*peers.service,
                &peers.store,
                CancellationToken::new()
            ),
            calls
        )
    })
    .await;
    assert!(matches!(host, Ok(Incoming::Ready(_))));
    assert!(client.is_ok());
}

#[tokio::test]
async fn the_decision_stream_distinguishes_remote_loss_local_close_and_revocation() {
    let peers = Peers::new().await;
    for expected in [
        Error::Closed,
        Error::Cancelled,
        Error::Disabled,
        Error::Revoked,
    ] {
        let (host, grant, session) = within(peers.pair()).await;
        let mut stream = session.open().await.unwrap();
        let mut bytes = [0; 4];
        let mut read = pin!(stream.read(&mut bytes));
        assert!(futures_util::FutureExt::now_or_never(read.as_mut()).is_none());
        match expected {
            Error::Closed => drop(host),
            Error::Cancelled => session.close(),
            Error::Revoked => host.revoked(),
            Error::Disabled => host.close(crate::computer::CloseReason::Disabled),
            _ => unreachable!(),
        }
        let failure = within(read).await.unwrap_err();
        let reason = failure.get_ref().and_then(|e| e.downcast_ref::<Error>());
        assert_eq!(reason, Some(&expected));
        assert_eq!(session.open().await.err(), Some(expected));
        if expected == Error::Revoked {
            assert_eq!(
                peers
                    .client
                    .reconnect(grant, CancellationToken::new())
                    .await
                    .err(),
                Some(expected)
            );
        }
        peers.store.0.lock().unwrap().take();
    }
}

#[tokio::test]
async fn revocation_closes_queued_streams_and_live_io_before_notification() {
    let peers = Peers::new().await;
    let (host, _, session) = within(peers.pair()).await;
    let connection = host.connection.clone();
    let mut first = session.open().await.unwrap();
    first.write_all(b"queued").await.unwrap();
    let (mut writer, mut reader) = within(connection.accept()).await.unwrap();
    let mut second = session.open().await.unwrap();
    second.write_all(b"queued").await.unwrap();
    host.revoked();
    assert_eq!(
        within(connection.accept()).await.err(),
        Some(Error::Cancelled)
    );
    assert_eq!(
        within(reader.read(&mut [0; 1])).await,
        Err(Error::Cancelled)
    );
    assert_eq!(within(writer.write(b"late")).await, Err(Error::Cancelled));
    let err = within(second.read(&mut [0; 1])).await.unwrap_err();
    assert_eq!(
        err.get_ref().and_then(|e| e.downcast_ref::<Error>()),
        Some(&Error::Revoked)
    );
}

#[tokio::test]
async fn owner_rejection_and_an_abandoned_comparison_cannot_create_a_grant() {
    let peers = Peers::new().await;
    let (comparison, pending) = within(peers.pending()).await;
    let (_, result) = within(async {
        tokio::join!(
            comparison.reject(),
            pending.wait_for_approval(CancellationToken::new())
        )
    })
    .await;
    assert_eq!(result.err(), Some(Error::Rejected));
    let (mut comparison, pending) = within(peers.pending()).await;
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(121)).await;
    assert_eq!(
        pending
            .wait_for_approval(CancellationToken::new())
            .await
            .err(),
        Some(Error::Expired)
    );
    assert!(matches!(
        within(comparison.disconnected()).await,
        Error::Closed | Error::Cancelled
    ));
    assert!(peers.store.0.lock().unwrap().is_none());
}

#[tokio::test]
async fn a_durable_approval_is_not_reported_as_expired_after_a_slow_store_commit() {
    let mut peers = Peers::new().await;
    let store = Arc::new(ClientKeys(Mutex::default(), true));
    peers.client.store = store.clone();
    let (comparison, pending) = within(peers.pending()).await;
    let (host, result) = tokio::join!(
        comparison.approve(&peers.store),
        pending.wait_for_approval(CancellationToken::new())
    );
    assert!(host.is_ok());
    let (grant, _) = result.unwrap();
    assert!(!store.load(&grant).await.unwrap().is_empty());
    assert!(peers.store.0.lock().unwrap().as_ref().unwrap().grant == grant);
}

#[tokio::test]
async fn withdrawing_the_comparison_sends_the_authenticated_reason() {
    let peers = Peers::new().await;
    let (comparison, pending) = within(peers.pending()).await;
    let (_, result) = within(async {
        tokio::join!(
            comparison.close(crate::computer::CloseReason::Cancelled),
            pending.wait_for_approval(CancellationToken::new())
        )
    })
    .await;
    assert_eq!(result.err(), Some(Error::Cancelled));
    assert!(peers.store.0.lock().unwrap().is_none());
}

async fn redial_after_fourth_message(freeze: bool) {
    // A frozen dial holds its process slot until its replacement completes.
    let peers = Peers::with_slots(if freeze { 2 } else { 1 }).await;
    let (server, grant, session) = within(peers.pair()).await;
    session.close();
    drop(server);
    let mut registration = peers.registration();
    let token = CancellationToken::new();
    let mut mail = registration
        .register(&*peers.service, &token)
        .await
        .unwrap();
    let (sent, fourth) = oneshot::channel();
    peers.service.room.lock().unwrap().fourth = Some(sent);
    let caller = async {
        let cancel = CancellationToken::new();
        let mut first = peers.client.reconnect(grant.clone(), cancel.clone());
        // Deliver the fourth message, then stop polling this dial before
        // it can read the computer proof and send its first UDP probe.
        tokio::select! {
            biased;
            result = fourth => result.unwrap(),
            _ = &mut first => panic!("the first dial escaped the barrier"),
        }
        if !freeze {
            cancel.cancel();
            assert_eq!(first.as_mut().await.err(), Some(Error::Cancelled));
        }
        let next = peers.client.reconnect(grant, token.child_token()).await;
        drop(first);
        next
    };
    let (server, client) = within(async {
        tokio::join!(
            registration.accept(
                &mut *mail,
                &*peers.service,
                &peers.store,
                token.child_token()
            ),
            caller
        )
    })
    .await;
    assert!(matches!(server, Ok(Incoming::Ready(_))));
    client.unwrap().close();
}

#[tokio::test]
async fn redial_replaces_a_cancelled_client_after_the_fourth_message() {
    redial_after_fourth_message(false).await;
}

#[tokio::test]
async fn redial_replaces_a_frozen_client_after_the_fourth_message() {
    redial_after_fourth_message(true).await;
}

#[tokio::test]
async fn a_bad_frame_then_mailbox_loss_cannot_interrupt_an_authenticated_path() {
    let peers = Peers::new().await;
    let (server, grant, session) = within(peers.pair()).await;
    session.close();
    drop(server);
    let mut registration = peers.registration();
    let token = CancellationToken::new();
    let mut mail = registration
        .register(&*peers.service, &token)
        .await
        .unwrap();
    peers.service.room.lock().unwrap().noise = true;
    let (host, client) = within(async {
        tokio::join!(
            registration.accept(
                &mut *mail,
                &*peers.service,
                &peers.store,
                token.child_token()
            ),
            peers.client.reconnect(grant, token.child_token())
        )
    })
    .await;
    assert!(matches!(host, Ok(Incoming::Ready(_))));
    client.unwrap().close();
}

#[tokio::test]
async fn a_committed_approval_only_depends_on_its_new_room() {
    let peers = Peers::new().await;
    let (comparison, pending) = within(peers.pending()).await;
    let committed = comparison.commit(&peers.store).await.unwrap();
    let room = CancellationToken::new();
    room.cancel();
    assert!(matches!(
        committed.deliver(&room).await,
        Err(Error::Cancelled)
    ));
    drop(pending);
    assert!(peers.store.0.lock().unwrap().is_some());
}

#[tokio::test]
async fn a_peer_stopping_a_backpressured_upload_can_still_send_a_final_response() {
    use futures_util::FutureExt;

    let peers = Peers::new().await;
    let (server, _, session) = within(peers.pair()).await;
    let mut client = crate::forward(session.open().await.unwrap());
    within(async {
        let block = vec![0; 65536];
        // A pending flush proves the adapter owns a blocked prefix. The
        // computer never reads it and stops the upload after replying.
        loop {
            assert!(client.write(&block).await.unwrap() > 0);
            if client.flush().now_or_never().is_none() {
                break;
            }
        }
        let mut host = server.connection.accept_stream().await.unwrap();
        host.write_all(b"final answer").await.unwrap();
        host.shutdown().await.unwrap();
        drop(host);
        let error = client.flush().await.unwrap_err();
        assert_ne!(error.kind(), std::io::ErrorKind::TimedOut);
        assert!(client.write(b"late").await.is_err());
        let mut response = Vec::new();
        client.read_to_end(&mut response).await.unwrap();
        assert_eq!(response, b"final answer");
    })
    .await;
    session.close();
}
