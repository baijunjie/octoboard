mod deadlines;
pub(crate) mod sessions;

use std::{
    ffi::c_void,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex,
    },
};

use super::*;
use crate::{
    abi::{exports::*, store::FIXTURE},
    computer::{Authority, ComputerGrant, Incoming, Registration},
    wire::*,
};
use serde_json::Value;
use tokio::sync::mpsc;

struct Boxed {
    tx: mpsc::Sender<String>,
    rx: mpsc::Receiver<String>,
}

impl Mailbox for Boxed {
    fn send(&mut self, text: String) -> BoxFuture<'_, Result<()>> {
        Box::pin(async move {
            let v: Value = serde_json::from_str(&text).unwrap();
            assert!(
                text.len() <= 4096
                    && !text.contains("Studio")
                    && !text.contains("Tablet")
                    && !text.contains("secret")
            );
            assert!(matches!(
                v["body"]["kind"].as_str(),
                Some("offer" | "proof")
            ));
            self.tx.send(text).await.map_err(|_| Error::Discovery)
        })
    }
    fn receive(&mut self) -> BoxFuture<'_, Result<String>> {
        Box::pin(async { self.rx.recv().await.ok_or(Error::Discovery) })
    }
    fn complete(&mut self) -> BoxFuture<'_, Result<()>> {
        Box::pin(async { Ok(()) })
    }
}

struct Fake {
    reopened: Mutex<Option<(String, [u8; 32])>>,
    calls: AtomicUsize,
    servers: Servers,
    room: Mutex<Option<Boxed>>,
}
impl Network for Fake {
    fn reopened(&self, origin: &str, computer: [u8; 32]) {
        *self.reopened.lock().unwrap() = Some((origin.to_string(), computer));
    }
    fn connect<'a>(
        &'a self,
        origin: &'a str,
        computer: [u8; 32],
        authorization: String,
    ) -> BoxFuture<'a, Result<Box<dyn Mailbox>>> {
        Box::pin(async move {
            self.calls.fetch_add(1, Ordering::SeqCst);
            let mut v: Value = serde_json::from_slice(
                &decode(authorization.strip_prefix("Direct ").unwrap()).unwrap(),
            )
            .unwrap();
            assert_eq!(v["origin"], origin);
            assert!(!authorization.contains(&encode(computer)));
            let signature = v.as_object_mut().unwrap().remove("signature").unwrap();
            let register = v["role"] == "computer";
            let signer = key(v[if register { "room" } else { "client" }]
                .as_str()
                .unwrap())
            .unwrap();
            v.sort_all_objects();
            verify(
                signer,
                &frame("admission", &v).unwrap(),
                signature.as_str().unwrap(),
            )
            .unwrap();
            let mail = if register {
                let (at, br) = mpsc::channel(2);
                let (bt, ar) = mpsc::channel(2);
                *self.room.lock().unwrap() = Some(Boxed { tx: bt, rx: br });
                Boxed { tx: at, rx: ar }
            } else {
                self.room.lock().unwrap().take().ok_or(Error::Discovery)?
            };
            Ok(Box::new(mail) as Box<dyn Mailbox>)
        })
    }
    fn servers(&self) -> BoxFuture<'_, Result<Servers>> {
        Box::pin(async { Ok(self.servers) })
    }
}

#[derive(Default)]
pub(crate) struct Store(pub(crate) Mutex<Option<ComputerGrant>>);
impl Authority for Store {
    fn authorize(&self) -> BoxFuture<'_, Result<()>> {
        Box::pin(async { Ok(()) })
    }
    fn commit<'a>(
        &'a self,
        previous: Option<&'a Grant>,
        next: &'a ComputerGrant,
    ) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            let mut stored = self.0.lock().unwrap();
            assert!(previous == stored.as_ref().map(|s| &s.grant));
            *stored = Some(ComputerGrant {
                grant: next.grant.clone(),
                client: next.client,
                admission: next.admission,
                private_room: next.private_room.clone(),
            });
            Ok(())
        })
    }
}

// Independent fixture runtimes share the production four-dial process limit.
async fn client_slots(count: u32) -> tokio::sync::SemaphorePermit<'static> {
    static CLIENTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    CLIENTS.acquire_many(count).await.unwrap()
}

mod callbacks;
use callbacks::*;

#[tokio::test]
async fn swift_abi_pairs_approves_reconnects_and_remembers_only_authenticated_revocation() {
    let _slot = client_slots(1).await;
    let stun = Stun::new(Route::V4).await;
    let network = Arc::new(Fake {
        reopened: Mutex::default(),
        calls: AtomicUsize::new(0),
        servers: stun.servers,
        room: Mutex::new(None),
    });
    FIXTURE
        .scope(network.clone(), async {
            let store = Store::default();
            let private = Registration::generate_identity().unwrap();
            let (link, mut computer) = Registration::invite(
                &private,
                "Studio".into(),
                "wss://direct.example.org".into(),
                None,
            )
            .unwrap();
            let uri = link.expose().as_bytes();
            assert_eq!(od_v1_version(), 1);
            assert_eq!(
                submit(|c| unsafe { od_v1_inspect(span(&[]), c, Some(complete)) }).0,
                0
            );
            let inspected = outcome(
                submit(|c| unsafe { od_v1_inspect(span(uri), c, Some(complete)) }),
                0,
            )
            .await;
            let target: Value = serde_json::from_slice(&inspected.data).unwrap();
            assert_eq!(target["name"], "Studio");
            assert!(target.get("secret").is_none());
            assert_eq!(network.calls.load(Ordering::SeqCst), 0);
            let mut mailbox = computer
                .register(&*network, &CancellationToken::new())
                .await
                .unwrap();
            let start = || {
                submit(|c| unsafe {
                    od_v1_pair(
                        span(uri),
                        span(br#"{"kind":"tablet","name":"Tablet"}"#),
                        c,
                        Some(complete),
                    )
                })
            };
            let (incoming, paired, ()) = within(async {
                tokio::join!(
                    computer.accept(&mut *mailbox, &*network, &store, CancellationToken::new()),
                    outcome(start(), 0),
                    async {
                        stun.answer().await;
                        stun.answer().await;
                    }
                )
            })
            .await;
            let Incoming::Pending(pending) = incoming.unwrap() else {
                panic!("early application session")
            };
            assert_eq!(paired.data, pending.code());
            assert!(computer.spent());
            assert_eq!(submit(|c| od_v1_open(paired.id, c, Some(complete))).0, 0);
            outcome(start(), 1).await;
            assert_eq!(network.calls.load(Ordering::SeqCst), 2);
            let wait = submit(|c| od_v1_wait_approval(paired.id, c, Some(complete)));
            assert_eq!(
                submit(|c| od_v1_wait_approval(paired.id, c, Some(complete))).0,
                0
            );
            let (server, session) =
                within(async { tokio::join!(pending.approve(&store), outcome(wait, 0)) }).await;
            let server = server.unwrap();
            od_v1_release(paired.id);
            let saved: Value = serde_json::from_slice(&session.data).unwrap();
            let grant = saved["grant"].to_string();
            let keys = saved["keys"].to_string();
            let calls = network.calls.load(Ordering::SeqCst);
            let reopen =
                |bytes: &[u8]| submit(|c| unsafe { od_v1_reopen(span(bytes), c, Some(complete)) });
            outcome(reopen(b"{}"), 1).await;
            assert!(network.reopened.lock().unwrap().is_none());
            let done = outcome(reopen(grant.as_bytes()), 0).await;
            assert!(done.data.is_empty() && done.id == 0);
            let target: Grant = record(grant.as_bytes(), 1024).unwrap();
            assert_eq!(
                network.reopened.lock().unwrap().take(),
                Some((target.origin, target.computer))
            );
            assert_eq!(network.calls.load(Ordering::SeqCst), calls);
            let stream = outcome(submit(|c| od_v1_open(session.id, c, Some(complete))), 0)
                .await
                .id;
            let read = submit(|c| od_v1_read(stream, 65536, c, Some(complete)));
            assert_eq!(submit(|c| od_v1_read(stream, 1, c, Some(complete))).0, 0);
            let mut data = b"direct bytes".to_vec();
            let write = submit(|c| unsafe { od_v1_write(stream, span(&data), c, Some(complete)) });
            data.fill(0);
            outcome(write, 0).await;
            outcome(submit(|c| od_v1_finish(stream, c, Some(complete))), 0).await;
            assert_eq!(
                submit(|c| unsafe { od_v1_write(stream, span(&data), c, Some(complete)) }).0,
                0
            );
            let (mut outgoing, mut incoming) = within(server.connection.accept()).await.unwrap();
            let mut buffer = [0; 32];
            assert_eq!(incoming.read(&mut buffer).await.unwrap(), Some(12));
            assert_eq!(&buffer[..12], b"direct bytes");
            assert_eq!(incoming.read(&mut buffer).await.unwrap(), None);
            outgoing.write(b"response").await.unwrap();
            outgoing.finish().unwrap();
            assert_eq!(outcome(read, 0).await.data, b"response");
            assert!(
                outcome(submit(|c| od_v1_read(stream, 1, c, Some(complete))), 0)
                    .await
                    .data
                    .is_empty()
            );
            od_v1_close(stream);
            od_v1_release(stream);
            assert_eq!(submit(|c| od_v1_read(stream, 1, c, Some(complete))).0, 0);
            // Fill the receive window without reading the application data. Once a
            // prefix is accepted, cancellation must produce a reset, never clean EOF.
            let blocked = outcome(submit(|c| od_v1_open(session.id, c, Some(complete))), 0)
                .await
                .id;
            let chunk = vec![1u8; 65536];
            let send =
                || submit(|c| unsafe { od_v1_write(blocked, span(&chunk), c, Some(complete)) });
            outcome(send(), 0).await;
            let (_write, mut read) = within(server.connection.accept()).await.unwrap();
            for _ in 0..3 {
                outcome(send(), 0).await;
            }
            let operation = send();
            od_v1_cancel(operation.0);
            outcome(operation, 11).await;
            assert_eq!(submit(|c| od_v1_read(blocked, 1, c, Some(complete))).0, 0);
            let mut buffer = vec![0u8; 65536];
            within(async {
                loop {
                    match read.read(&mut buffer).await {
                        Ok(Some(_)) => continue,
                        Err(Error::Closed) => break,
                        other => panic!("unexpected reset result {other:?}"),
                    }
                }
            })
            .await;
            od_v1_release(blocked);
            od_v1_close(session.id);
            od_v1_release(session.id);
            drop(server);

            let mut altered = saved["keys"].clone();
            altered["grant_hash"] = Value::String(encode([0u8; 32]));
            let count = network.calls.load(Ordering::SeqCst);
            outcome(redial(grant.as_bytes(), altered.to_string().as_bytes()), 6).await;
            let mut altered = saved["grant"].clone();
            altered["origin"] = Value::String("wss://other.example".into());
            outcome(redial(altered.to_string().as_bytes(), keys.as_bytes()), 6).await;
            assert_eq!(network.calls.load(Ordering::SeqCst), count);

            // A missing registration and an ordinary transport close do not revoke.
            outcome(redial(grant.as_bytes(), keys.as_bytes()), 3).await;
            let previous = store.0.lock().unwrap().take().unwrap();
            let mut computer = Registration::reconnect(
                &private,
                ComputerGrant {
                    grant: previous.grant.clone(),
                    private_room: previous.private_room.clone(),
                    client: previous.client,
                    admission: previous.admission,
                },
            )
            .unwrap();
            *store.0.lock().unwrap() = Some(previous);
            let mut mailbox = computer
                .register(&*network, &CancellationToken::new())
                .await
                .unwrap();
            let (incoming, live, ()) = within(async {
                tokio::join!(
                    computer.accept(&mut *mailbox, &*network, &store, CancellationToken::new()),
                    outcome(redial(grant.as_bytes(), keys.as_bytes()), 0),
                    async {
                        stun.answer().await;
                        stun.answer().await;
                    }
                )
            })
            .await;
            let Incoming::Ready(server) = incoming.unwrap() else {
                panic!("unexpected comparison")
            };
            assert!(live.data.is_empty());
            let stream = outcome(submit(|c| od_v1_open(live.id, c, Some(complete))), 0)
                .await
                .id;
            let pending = submit(|c| od_v1_read(stream, 4, c, Some(complete)));
            od_v1_cancel(pending.0);
            od_v1_cancel(pending.0);
            outcome(pending, 11).await;
            let read = submit(|c| od_v1_read(stream, 4, c, Some(complete)));
            let count = network.calls.load(Ordering::SeqCst);
            server.revoked();
            outcome(read, 10).await;
            outcome(submit(|c| od_v1_open(live.id, c, Some(complete))), 10).await;
            outcome(redial(grant.as_bytes(), keys.as_bytes()), 10).await;
            assert_eq!(network.calls.load(Ordering::SeqCst), count);
            od_v1_release(stream);
            od_v1_release(live.id);
        })
        .await;
}
