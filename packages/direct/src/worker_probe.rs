//! Standalone loopback check. This target shares the unit tests' private
//! fixtures and transport, without linking test trust into the library.
#![deny(unsafe_code)]
#[allow(
    dead_code,
    unused_imports,
    reason = "the custom runner uses a subset of the fixtures without the unit test harness"
)]
#[path = "lib.rs"]
mod direct;
use direct::*;

use computer::{ComputerGrant, Incoming, Registration};
use futures_util::future::BoxFuture;
use std::{sync::Arc, time::Duration};
use tests::{
    bridge::{sessions::ClientKeys, Store},
    within, Route, Stun,
};

struct Local {
    service: Rendezvous,
    root: rustls::pki_types::CertificateDer<'static>,
    servers: Servers,
}
impl Network for Local {
    fn connect<'a>(
        &'a self,
        origin: &'a str,
        computer: [u8; 32],
        authorization: String,
    ) -> BoxFuture<'a, Result<Box<dyn Mailbox>>> {
        Box::pin(
            self.service
                .local_worker(origin, computer, authorization, self.root.clone()),
        )
    }
    fn servers(&self) -> BoxFuture<'_, Result<Servers>> {
        Box::pin(async { Ok(self.servers) })
    }
}

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    let origin = args.next().expect("expected wss://direct.test:<port>");
    let path = args.next().expect("expected the path to the test root DER");
    let (lan, handoffs) = match args.next().as_deref() {
        None => (false, 0),
        Some("--lan") => (true, 0),
        Some("--handoff") => (false, 2),
        _ => panic!("expected --lan, --handoff or no further arguments"),
    };
    assert!(args.next().is_none());
    if lan {
        lan::TEST_LOCAL
            .scope(
                std::net::Ipv4Addr::LOCALHOST,
                run(origin, path, true, handoffs),
            )
            .await;
    } else {
        run(origin, path, false, handoffs).await;
    }
}

// Each peer gets a distinct STUN sink in LAN mode. Neither public family
// can deliver a packet, so a successful exchange requires the sealed endpoint.
async fn fixture(root: rustls::pki_types::CertificateDer<'static>, lan: bool) -> Arc<Local> {
    let stun = Stun::new(if lan { Route::BlockAll } else { Route::V4 }).await;
    let network = Arc::new(Local {
        service: Rendezvous::default(),
        root,
        servers: stun.servers,
    });
    tokio::spawn(async move {
        loop {
            stun.answer().await;
        }
    });
    network
}

async fn run(origin: String, path: String, lan: bool, handoffs: usize) {
    let root = rustls::pki_types::CertificateDer::from(std::fs::read(path).unwrap());
    let network = fixture(root.clone(), lan).await;
    let private = Registration::generate_identity().unwrap();
    let invite = || Registration::invite(&private, "Studio".into(), origin.clone(), None).unwrap();
    let token = CancellationToken::new();
    let (_, probe) = invite();
    match probe.register(&*network, &token).await {
        Err(Error::Limit) => {
            let id = Registration::identity_pin(&private).unwrap();
            let delay = network.service.retry_in(&origin, id);
            assert!(delay <= Duration::from_secs(95) && !delay.is_zero());
            tokio::time::sleep(delay + Duration::from_secs(1)).await;
        }
        Ok(_) => {}
        Err(e) => panic!("unexpected registration failure {e:?}"),
    }
    let client = DirectClient::new(Arc::new(ClientKeys::default()), fixture(root, lan).await);
    let store = Store::default();
    let (link, mut reg) = invite();
    client.inspect(link.expose()).unwrap();
    let mut mail = reg.register(&*network, &token).await.unwrap();
    let profile = Profile {
        kind: DeviceKind::Computer,
        name: "Laptop".into(),
    };
    let (host, client_result) = within(async {
        tokio::join!(
            reg.accept(&mut *mail, &*network, &store, token.child_token()),
            client.pair(link, profile, token.child_token())
        )
    })
    .await;
    let Incoming::Pending(pending) = host.unwrap() else {
        panic!()
    };
    let comparison = client_result.unwrap();
    assert_eq!(pending.code(), comparison.code());
    let (server, paired) = within(async {
        tokio::join!(
            pending.approve(&store),
            comparison.wait_for_approval(token.child_token())
        )
    })
    .await;
    drop(server.unwrap());
    let (grant, session) = paired.unwrap();
    session.close();
    let saved = store.0.lock().unwrap().take().unwrap();
    let mut reg = Registration::reconnect(
        &private,
        ComputerGrant {
            grant: saved.grant.clone(),
            client: saved.client,
            admission: saved.admission,
            private_room: saved.private_room.clone(),
        },
    )
    .unwrap();
    *store.0.lock().unwrap() = Some(saved);
    for step in 0..=handoffs {
        let mut mail = reg.register(&*network, &token).await.unwrap();
        let (server, connected) = within(async {
            tokio::join!(
                reg.accept(&mut *mail, &*network, &store, token.child_token()),
                client.reconnect(grant.clone(), token.child_token())
            )
        })
        .await;
        let Incoming::Ready(server) = server.unwrap() else {
            panic!()
        };
        let session = connected.unwrap();
        exchange(&*session, &server.connection).await;
        if step < handoffs {
            // Keep the mailbox and the authenticated QUIC session open across the operator's cutover.
            println!(
                "Handoff {} ready. Switch the origin, then enter resume.",
                step + 1
            );
            let mut line = String::new();
            std::io::stdin().read_line(&mut line).unwrap();
            assert!(line.trim() == "resume");
            exchange(&*session, &server.connection).await;
            println!("Existing connection survived handoff {}.", step + 1);
        }
        session.close();
    }
}

async fn exchange(session: &dyn Session, server: &Connection) {
    use tokio::io::AsyncWriteExt;
    within(async {
        let mut stream = session.open().await.unwrap();
        stream.write_all(b"direct").await.unwrap();
        let (_, mut reader) = server.accept().await.unwrap();
        let mut data = [0; 6];
        let mut remaining = &mut data[..];
        while !remaining.is_empty() {
            let read = reader.read(remaining).await.unwrap().unwrap();
            assert_ne!(read, 0);
            remaining = &mut remaining[read..];
        }
        assert_eq!(&data, b"direct");
    })
    .await;
}
