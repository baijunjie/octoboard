//! Exercise pairing, resumption and selected stream I/O with real UDP sockets
//! and loopback QUIC. The stand-in only controls signaled and STUN addresses.
use super::*;
use std::net::Ipv4Addr;

use crate::lan::TEST_LOCAL;

const MAPPED_IP: Ipv4Addr = Ipv4Addr::new(127, 0, 0, 2);

pub(super) struct Trace {
    pub(super) supported: bool,
    pub(super) client_local: Option<Ipv4Addr>,
    pub(super) frames: Vec<Value>,
}

impl Trace {
    fn new(supported: bool, client_local: Option<Ipv4Addr>) -> Self {
        Self {
            supported,
            client_local,
            frames: Vec::new(),
        }
    }
}

async fn peers(translated: bool, supported: bool, client_local: Option<Ipv4Addr>) -> Peers {
    let translate: fn(SocketAddr) -> SocketAddr = if translated {
        // Both peers see the same translated IP, with different ports. The
        // original sockets bind only the first loopback IP, so the translated
        // endpoint does not accept their packets.
        |source| (MAPPED_IP, source.port()).into()
    } else {
        |source| source
    };
    Peers::with_stun(
        1,
        translate,
        Room {
            lan: Some(Trace::new(supported, client_local)),
            ..Room::default()
        },
    )
    .await
}

fn take_frames(peers: &Peers) -> Vec<Value> {
    std::mem::take(
        &mut peers
            .service
            .room
            .lock()
            .unwrap()
            .lan
            .as_mut()
            .unwrap()
            .frames,
    )
}

fn offers(frames: &[Value]) -> impl Iterator<Item = &Value> {
    frames
        .iter()
        .filter(|record| record["body"]["kind"] == "offer")
}

fn assert_local_selection(host: &ComputerSession, frames: &[Value]) {
    assert_eq!(frames.len(), 4);
    let remote = host.connection.remote();
    assert_eq!(remote.ip(), Ipv4Addr::LOCALHOST);
    let mapped_ip = encode(MAPPED_IP.octets());
    let mut announced = offers(frames).map(|record| {
        let candidates = record["body"]["candidates"].as_array().unwrap();
        let [candidate] = candidates.as_slice() else {
            panic!("unexpected public candidates")
        };
        assert_eq!(candidate["ip"], mapped_ip);
        candidate["port"].as_u64().unwrap()
    });
    let client_mapped = announced.next().unwrap();
    let computer_mapped = announced.next().unwrap();
    assert_ne!(client_mapped, computer_mapped);
    assert_ne!(u64::from(remote.port()), client_mapped);
    for record in &frames[..3] {
        assert!(record["body"].get("lan").is_none());
    }
    let proof = &frames[3];
    assert_eq!(proof["role"], "computer");
    assert_eq!(proof["body"]["kind"], "proof");
    assert_eq!(
        decode(proof["body"]["lan"].as_str().unwrap())
            .unwrap()
            .len(),
        22
    );
}

async fn send_stream(host: &ComputerSession, client: &dyn Session) {
    let mut client = client.open().await.unwrap();
    client.write_all(b"lan").await.unwrap();
    let mut stream = host.connection.accept_stream().await.unwrap();
    let mut payload = [0; 3];
    stream.read_exact(&mut payload).await.unwrap();
    assert_eq!(&payload, b"lan");
}

#[tokio::test]
async fn a_blocked_public_route_still_pairs_and_resumes_the_same_grant_over_lan() {
    TEST_LOCAL
        .scope(
            Ipv4Addr::LOCALHOST,
            within(async {
                let peers = peers(true, true, None).await;
                let (host, grant, session) = peers.pair().await;
                let paired = take_frames(&peers);
                assert_local_selection(&host, &paired);
                send_stream(&host, session.as_ref()).await;
                assert!(peers.store.0.lock().unwrap().as_ref().unwrap().grant == grant);
                session.close();
                drop(host);

                let mut registration = peers.registration();
                let mut mail = registration
                    .register(&*peers.service, &CancellationToken::new())
                    .await
                    .unwrap();
                let (host, client) = tokio::join!(
                    registration.accept(
                        &mut *mail,
                        &*peers.service,
                        &peers.store,
                        CancellationToken::new()
                    ),
                    peers
                        .client
                        .reconnect(grant.clone(), CancellationToken::new())
                );
                let Incoming::Ready(host) = host.unwrap() else {
                    panic!("reconnect requested comparison")
                };
                let client = client.unwrap();
                let resumed = take_frames(&peers);
                assert_local_selection(&host, &resumed);
                assert_ne!(paired[3]["body"]["lan"], resumed[3]["body"]["lan"]);
                assert!(peers.store.0.lock().unwrap().as_ref().unwrap().grant == grant);
                send_stream(&host, client.as_ref()).await;
            }),
        )
        .await;
}

#[tokio::test]
async fn the_public_route_still_works_with_an_unusable_lan_or_an_old_worker() {
    for supported in [true, false] {
        TEST_LOCAL
            .scope(
                Ipv4Addr::LOCALHOST,
                within(async {
                    let client_local = supported.then_some(Ipv4Addr::UNSPECIFIED);
                    let peers = peers(false, supported, client_local).await;
                    let (host, _, session) = peers.pair().await;
                    let frames = take_frames(&peers);
                    assert_eq!(frames.len(), 4);
                    assert_eq!(frames[3]["body"].get("lan").is_some(), supported);
                    let advertised = &offers(&frames).next().unwrap()["body"]["candidates"][0];
                    let remote = host.connection.remote();
                    assert_eq!(advertised["port"], u64::from(remote.port()));
                    send_stream(&host, session.as_ref()).await;
                }),
            )
            .await;
    }
}

#[cfg(not(target_os = "ios"))]
mod offline {
    use super::*;
    use crate::offline::{Listener, TEST_ADDRESS};

    struct NoRendezvous;

    impl Network for NoRendezvous {
        fn local_discovery(&self) -> bool {
            true
        }

        fn connect<'a>(
            &'a self,
            _: &'a str,
            _: [u8; 32],
            _: String,
        ) -> BoxFuture<'a, Result<Box<dyn Mailbox>>> {
            Box::pin(async { Err(Error::Discovery) })
        }

        fn servers(&self) -> BoxFuture<'_, Result<Servers>> {
            panic!("offline reconnect must not ask for STUN servers")
        }
    }

    async fn paired() -> (Peers, Grant) {
        let peers = Peers::new().await;
        let (host, grant, client) = peers.pair().await;
        client.close();
        drop(host);
        (peers, grant)
    }

    async fn reconnect_local(
        peers: &Peers,
        grant: Grant,
        authority: &dyn Authority,
    ) -> (Result<Box<dyn Session>>, Result<Incoming>) {
        let mut registration = peers.registration();
        let (mut listener, address) = Listener::test_bind(peers.private.clone()).await.unwrap();
        let network = Arc::new(NoRendezvous);
        let client = DirectClient::new(peers.client.store.clone(), network.clone());
        tokio::join!(
            TEST_ADDRESS.scope(
                Some(address),
                client.reconnect(grant.clone(), CancellationToken::new())
            ),
            async {
                let (room, mut mailbox) = listener.accept().await.unwrap();
                assert_eq!(room, grant.room);
                registration
                    .accept(
                        &mut *mailbox,
                        &*network,
                        authority,
                        CancellationToken::new(),
                    )
                    .await
            }
        )
    }

    #[tokio::test]
    async fn reconnects_and_exchanges_stream_data_with_no_rendezvous_or_stun() {
        TEST_LOCAL
            .scope(
                Ipv4Addr::LOCALHOST,
                within(async {
                    let (peers, grant) = paired().await;
                    let (client, host) = reconnect_local(&peers, grant.clone(), &peers.store).await;
                    let Incoming::Ready(host) = host.unwrap() else {
                        panic!("the existing pairing must reconnect without approval")
                    };
                    let client = client.unwrap();
                    assert_eq!(host.connection.remote().ip(), Ipv4Addr::LOCALHOST);
                    assert!(peers.store.0.lock().unwrap().as_ref().unwrap().grant == grant);
                    send_stream(&host, client.as_ref()).await;
                }),
            )
            .await;
    }

    struct Revoked;

    impl Authority for Revoked {
        fn authorize(&self) -> BoxFuture<'_, Result<()>> {
            Box::pin(async { Err(Error::Revoked) })
        }

        fn commit<'a>(
            &'a self,
            _: Option<&'a Grant>,
            _: &'a ComputerGrant,
        ) -> BoxFuture<'a, Result<()>> {
            panic!("a revoked pairing must not be committed")
        }
    }

    #[tokio::test]
    async fn offline_reconnect_requires_current_host_authorization() {
        TEST_LOCAL
            .scope(
                Ipv4Addr::LOCALHOST,
                within(async {
                    let (peers, grant) = paired().await;
                    let (client, host) = reconnect_local(&peers, grant, &Revoked).await;
                    assert_eq!(host.err(), Some(Error::Revoked));
                    assert!(client.is_err());
                }),
            )
            .await;
    }

    #[tokio::test]
    async fn a_discovered_computer_with_the_wrong_identity_receives_no_room() {
        TEST_LOCAL
            .scope(
                Ipv4Addr::LOCALHOST,
                within(async {
                    let (peers, grant) = paired().await;
                    let private = Registration::generate_identity().unwrap();
                    let (mut stranger, address) = Listener::test_bind(private).await.unwrap();
                    let client =
                        DirectClient::new(peers.client.store.clone(), Arc::new(NoRendezvous));
                    tokio::select! {
                        biased;
                        incoming = stranger.accept() => {
                            incoming.unwrap();
                            panic!("a different computer received the saved room");
                        }
                        result = TEST_ADDRESS.scope(
                            Some(address),
                            client.reconnect(grant, CancellationToken::new()),
                        ) => assert_eq!(result.err(), Some(Error::Discovery)),
                    }
                }),
            )
            .await;
    }

    struct PublicRoute(Arc<Persistent>);

    impl Network for PublicRoute {
        fn local_discovery(&self) -> bool {
            true
        }

        fn connect<'a>(
            &'a self,
            origin: &'a str,
            computer: [u8; 32],
            authorization: String,
        ) -> BoxFuture<'a, Result<Box<dyn Mailbox>>> {
            self.0.connect(origin, computer, authorization)
        }

        fn servers(&self) -> BoxFuture<'_, Result<Servers>> {
            self.0.servers()
        }
    }

    #[tokio::test]
    async fn resumes_via_rendezvous_when_local_discovery_finds_nothing() {
        within(async {
            let (peers, grant) = paired().await;
            let mut registration = peers.registration();
            let mut mailbox = registration
                .register(&*peers.service, &CancellationToken::new())
                .await
                .unwrap();
            let client = DirectClient::new(
                peers.client.store.clone(),
                Arc::new(PublicRoute(peers.service.clone())),
            );
            let (client, host) = tokio::join!(
                TEST_ADDRESS.scope(None, client.reconnect(grant, CancellationToken::new())),
                registration.accept(
                    &mut *mailbox,
                    &*peers.service,
                    &peers.store,
                    CancellationToken::new(),
                )
            );
            let Incoming::Ready(host) = host.unwrap() else {
                panic!("the existing pairing must reconnect without approval")
            };
            send_stream(&host, client.unwrap().as_ref()).await;
        })
        .await;
    }

    #[tokio::test]
    async fn cancellation_closes_a_local_introduction_waiting_for_the_computer() {
        TEST_LOCAL
            .scope(
                Ipv4Addr::LOCALHOST,
                within(async {
                    let (peers, grant) = paired().await;
                    let (mut listener, address) =
                        Listener::test_bind(peers.private.clone()).await.unwrap();
                    let admission = peers.store.0.lock().unwrap().as_ref().unwrap().admission;
                    let client =
                        DirectClient::new(peers.client.store.clone(), Arc::new(NoRendezvous));
                    let cancel = CancellationToken::new();
                    let (client, ()) = tokio::join!(
                        TEST_ADDRESS.scope(
                            Some(address),
                            client.reconnect(grant.clone(), cancel.clone()),
                        ),
                        async {
                            loop {
                                let (room, mut mailbox) = listener.accept().await.unwrap();
                                if room != grant.room {
                                    continue;
                                }
                                let text = mailbox.receive().await.unwrap();
                                crate::signal::Signal::receive(
                                    &text,
                                    crate::Role::Client,
                                    admission,
                                )
                                .unwrap();
                                cancel.cancel();
                                assert_eq!(mailbox.receive().await.err(), Some(Error::Discovery));
                                break;
                            }
                        }
                    );
                    assert_eq!(client.err(), Some(Error::Cancelled));
                }),
            )
            .await;
    }
}
