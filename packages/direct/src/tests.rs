#[allow(unsafe_code)]
pub(crate) mod bridge;
mod race;
mod vectors;

use std::{
    future::{poll_fn, Future},
    net::SocketAddr,
    pin::pin,
    sync::Arc,
    task::Poll,
};

use futures_util::future::BoxFuture;
use ring::{
    rand::SystemRandom,
    signature::{Ed25519KeyPair, KeyPair},
};
use tokio::{net::UdpSocket, sync::oneshot, time::timeout};

use super::*;
use signal::{Attempt, Trust};
use tokio::time::Instant;
use wire::{encode, fresh, Secret};

struct Keys {
    private: ring::pkcs8::Document,
    public: [u8; 32],
    peer: [u8; 32],
    revoked: bool,
}

impl Keys {
    fn new() -> Self {
        let private = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
        let public = Ed25519KeyPair::from_pkcs8(private.as_ref())
            .unwrap()
            .public_key()
            .as_ref()
            .try_into()
            .unwrap();
        Self {
            private,
            public,
            peer: [0; 32],
            revoked: false,
        }
    }

    fn pair() -> (Self, Self) {
        let (mut computer, mut client) = (Self::new(), Self::new());
        computer.peer = client.public;
        client.peer = computer.public;
        (computer, client)
    }
}

struct Wire {
    tx: tokio::sync::mpsc::Sender<String>,
    rx: tokio::sync::mpsc::Receiver<String>,
    change: fn(&mut serde_json::Value),
}

impl Wire {
    fn pair() -> (Self, Self) {
        let (a, b) = tokio::sync::mpsc::channel(2);
        let (c, d) = tokio::sync::mpsc::channel(2);
        (
            Self {
                tx: a,
                rx: d,
                change: |_| {},
            },
            Self {
                tx: c,
                rx: b,
                change: |_| {},
            },
        )
    }
}

impl Mailbox for Wire {
    fn send(&mut self, text: String) -> BoxFuture<'_, Result<()>> {
        Box::pin(async move { self.tx.send(text).await.map_err(|_| Error::Discovery) })
    }
    fn receive(&mut self) -> BoxFuture<'_, Result<String>> {
        Box::pin(async move {
            let text = self.rx.recv().await.ok_or(Error::Discovery)?;
            let mut frame = serde_json::from_str(&text).unwrap();
            (self.change)(&mut frame);
            Ok(frame.to_string())
        })
    }
    fn complete(&mut self) -> BoxFuture<'_, Result<()>> {
        Box::pin(async { Ok(()) })
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Route {
    Both,
    V4,
    V6,
    BlockV4,
    BlockV6,
    BlockAll,
}

pub(crate) struct Stun {
    pub(crate) servers: Servers,
    sockets: Vec<(UdpSocket, Option<UdpSocket>)>,
}

impl Stun {
    pub(crate) async fn new(route: Route) -> Self {
        let mut servers = Servers::default();
        let mut sockets = Vec::new();
        for (bind, block) in [
            (
                "127.0.0.1:0",
                matches!(route, Route::BlockV4 | Route::BlockAll),
            ),
            ("[::1]:0", matches!(route, Route::BlockV6 | Route::BlockAll)),
        ] {
            let socket = match UdpSocket::bind(bind).await {
                Ok(s) => s,
                Err(_) if bind.starts_with('[') => continue,
                Err(error) => panic!("loopback socket: {error}"),
            };
            match socket.local_addr().unwrap() {
                SocketAddr::V4(v4) if !matches!(route, Route::V6) => servers.ipv4 = Some(v4),
                SocketAddr::V6(v6) if !matches!(route, Route::V4) => servers.ipv6 = Some(v6),
                _ => continue,
            }
            let sink = if block {
                Some(UdpSocket::bind(bind).await.unwrap())
            } else {
                None
            };
            sockets.push((socket, sink));
        }
        Self { servers, sockets }
    }

    pub(crate) async fn answer(&self) -> Vec<SocketAddr> {
        self.answer_with(|source| source).await
    }

    async fn answer_with(&self, translate: fn(SocketAddr) -> SocketAddr) -> Vec<SocketAddr> {
        futures_util::future::join_all(self.sockets.iter().map(|(socket, sink)| async move {
            let mut request = [0; 21];
            let (size, source) = socket.recv_from(&mut request).await.unwrap();
            assert_eq!(size, 20);
            assert_eq!(&request[..8], &[0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]);
            let mapped = sink
                .as_ref()
                .map(|s| s.local_addr().unwrap())
                .unwrap_or_else(|| translate(source));
            let (family, ip) = match mapped {
                SocketAddr::V4(a) => (1, a.ip().octets().to_vec()),
                SocketAddr::V6(a) => (2, a.ip().octets().to_vec()),
            };
            let mut reply = request[..20].to_vec();
            reply[0] = 1;
            reply[3] = (ip.len() + 8) as u8;
            reply.extend([0, 32, 0, (ip.len() + 4) as u8, 0, family]);
            reply.extend((mapped.port() ^ 0x2112).to_be_bytes());
            reply.extend(ip.iter().zip(&request[4..]).map(|(a, b)| a ^ b));
            socket.send_to(&reply, source).await.unwrap();
            source
        }))
        .await
    }
}

fn deadline() -> Instant {
    Instant::now() + CONNECT_LIMIT
}

struct Dial {
    route: Route,
    change: fn(&mut serde_json::Value),
    cancel: CancellationToken,
}

impl Dial {
    fn new(route: Route) -> Self {
        Self {
            route,
            change: |_| {},
            cancel: CancellationToken::new(),
        }
    }

    async fn introduce(&self, a: &Keys, b: &Keys) -> (Result<Side>, Result<Side>) {
        let (mut left, right) = Wire::pair();
        left.change = self.change;
        let sa = Stun::new(self.route).await;
        let sb = Stun::new(self.route).await;
        let (pa, pb, from_a, from_b) = tokio::join!(
            stun::gather(sa.servers),
            stun::gather(sb.servers),
            sa.answer(),
            sb.answer()
        );
        let context = signal::Context {
            v: 1,
            mode: signal::Mode::Reconnect,
            attempt: encode(fresh().unwrap()),
            room: encode(a.public),
            origin: "wss://unit.example".into(),
            invitation: None,
            deadline: wire::now().unwrap() + 12_000,
        };
        let introduce = |host: bool, keys: &Keys, mut mail: Wire, paths: Vec<stun::Path>| {
            let identity = Secret(zeroize::Zeroizing::new(keys.private.as_ref().to_vec()))
                .signing()
                .unwrap();
            let context = context.clone();
            let remote = if host { b.public } else { a.public };
            let trust = Trust::Reconnect {
                pin: keys.peer,
                local_max: 1,
                remote_max: 1,
            };
            async move {
                let cert = tls::Certificate::generate()?;
                let attempt = Attempt {
                    identity: &identity,
                    admission: &identity,
                    remote_admission: remote,
                    context,
                    trust,
                    deadline: signal::dial_deadline(),
                    cancel: CancellationToken::new(),
                };
                let first = if host {
                    let signal =
                        signal::Signal::receive(&mail.receive().await?, Role::Client, remote)?;
                    if signal.context != attempt.context {
                        return Err(Error::Invalid);
                    }
                    Some(signal.check_offer(trust)?)
                } else {
                    None
                };
                let (peer, ..) = attempt
                    .authenticate(&mut mail, &cert, &paths, first, None)
                    .await?;
                Ok(Side { peer, paths, cert })
            }
        };
        let (a, b) = tokio::join!(
            introduce(true, a, left, pa.unwrap()),
            introduce(false, b, right, pb.unwrap())
        );
        if let (Ok(a), Ok(b)) = (&a, &b) {
            if !matches!(
                self.route,
                Route::BlockAll | Route::BlockV4 | Route::BlockV6
            ) {
                assert!(a
                    .peer
                    .candidates
                    .iter()
                    .flatten()
                    .all(|p| from_b.contains(p)));
                assert!(b
                    .peer
                    .candidates
                    .iter()
                    .flatten()
                    .all(|p| from_a.contains(p)));
            }
        }
        (a, b)
    }

    async fn run(self, a: &Keys, b: &Keys) -> (Result<Connection>, Result<Connection>) {
        within(async {
            let (left, right) = self.introduce(a, b).await;
            let select = |side: Result<Side>, revoked: bool, cancel: CancellationToken| async move {
                let side = side?;
                let channel = path::race(
                    side.paths,
                    None,
                    &side.peer,
                    &side.cert,
                    deadline(),
                    || async {
                        if revoked {
                            Err(Error::Revoked)
                        } else {
                            Ok(())
                        }
                    },
                )
                .await?;
                let connection = Connection::new(channel, cancel);
                connection.allow_application();
                Ok(connection)
            };
            tokio::join!(
                select(left, a.revoked, CancellationToken::new()),
                select(right, b.revoked, self.cancel)
            )
        })
        .await
    }
}

struct Side {
    paths: Vec<stun::Path>,
    peer: discovery::Peer,
    cert: tls::Certificate,
}

async fn peers(route: Route, cancel: CancellationToken) -> Option<(Connection, Connection)> {
    if matches!(route, Route::BlockV4 | Route::V6) && UdpSocket::bind("[::1]:0").await.is_err() {
        return None;
    }
    let (a, b) = Keys::pair();
    let mut dial = Dial::new(route);
    dial.cancel = cancel;
    let (computer, client) = dial.run(&a, &b).await;
    let (computer, client) = (computer.unwrap(), client.unwrap());
    assert_eq!(client.remote().is_ipv6(), computer.remote().is_ipv6());
    if !matches!(route, Route::Both) {
        assert_eq!(
            client.remote().is_ipv6(),
            matches!(route, Route::BlockV4 | Route::V6)
        );
    }
    Some((computer, client))
}

// Loopback QUIC requires the real reactor. Bound hangs without depending on a sleep.
pub(crate) async fn within<T>(work: impl std::future::Future<Output = T>) -> T {
    timeout(CONNECT_LIMIT * 2, work)
        .await
        .expect("loopback transport stalled")
}

#[tokio::test]
async fn both_peers_use_the_selected_stun_ports_after_signaling_closes() {
    for route in [
        Route::Both,
        Route::V4,
        Route::V6,
        Route::BlockV4,
        Route::BlockV6,
    ] {
        within(async {
            let Some((computer, client)) = peers(route, CancellationToken::new()).await else {
                return;
            };
            assert_eq!(computer.open().await.err(), Some(Error::Role));
            assert_eq!(client.accept().await.err(), Some(Error::Role));
            let (mut tx, mut rx) = client.open().await.unwrap();
            assert_eq!(tx.write(b"x").await, Ok(1));
            tx.finish().unwrap();
            let (mut response, mut request) = computer.accept().await.unwrap();
            let mut byte = [0];
            assert_eq!(request.read(&mut byte).await, Ok(Some(1)));
            assert_eq!(byte, *b"x");
            assert_eq!(request.read(&mut byte).await, Ok(None));
            assert_eq!(response.write(b"y").await, Ok(1));
            response.finish().unwrap();
            assert_eq!(rx.read(&mut byte).await, Ok(Some(1)));
            assert_eq!(byte, *b"y");
            assert_eq!(rx.read(&mut byte).await, Ok(None));
        })
        .await;
    }
}

#[tokio::test]
async fn refused_identity_role_and_tampered_discovery_never_open_streams() {
    type Change = fn(&mut serde_json::Value);
    for (change, expected) in [
        (
            (|o: &mut serde_json::Value| o["role"] = "computer".into()) as Change,
            Error::Role,
        ),
        (
            |o| o["body"]["challenge"] = encode([0; 32]).into(),
            Error::InvalidProof,
        ),
        (
            |o| o["body"]["fingerprint"] = encode([0; 32]).into(),
            Error::InvalidProof,
        ),
        (
            |o| o["context"]["attempt"] = encode([1; 32]).into(),
            Error::InvalidProof,
        ),
    ] {
        let (a, b) = Keys::pair();
        let mut dial = Dial::new(Route::V4);
        dial.change = change;
        let (host, client) = dial.run(&a, &b).await;
        assert_eq!(host.err(), Some(expected));
        assert_eq!(client.err(), Some(Error::Discovery));
    }
    let (mut a, b) = Keys::pair();
    a.peer = Keys::new().public;
    let (host, client) = Dial::new(Route::V4).run(&a, &b).await;
    assert_eq!(host.err(), Some(Error::PinMismatch));
    assert_eq!(client.err(), Some(Error::Discovery));
}

#[tokio::test]
async fn blocked_udp_exhausts_probes_without_fallback() {
    let (a, b) = Keys::pair();
    let (computer, client) = Dial::new(Route::BlockAll).run(&a, &b).await;
    assert_eq!(computer.err(), Some(Error::Unreachable));
    assert_eq!(client.err(), Some(Error::Unreachable));
}

#[tokio::test]
async fn cancellation_releases_a_stalled_introduction() {
    let (mut signal, _other) = Wire::pair();
    let cancel = CancellationToken::new();
    let mut work = pin!(signal::bounded(
        signal::dial_deadline(),
        &cancel,
        signal.receive()
    ));
    assert!(futures_util::FutureExt::now_or_never(work.as_mut()).is_none());
    cancel.cancel();
    assert_eq!(within(work).await, Err(Error::Cancelled));
}

#[tokio::test]
async fn cancellation_interrupts_a_backpressured_writer_and_an_idle_reader() {
    within(async {
        let cancel = CancellationToken::new();
        let (computer, client) = peers(Route::V4, cancel.clone()).await.unwrap();
        let (mut tx, mut rx) = client.open().await.unwrap();
        tx.write(b"x").await.unwrap();
        let _unread = computer.accept().await.unwrap();
        let bytes = vec![1; tls::WINDOW as usize];
        let mut sent = 0;
        loop {
            let mut write = pin!(tx.write(&bytes));
            let result = poll_fn(|cx| Poll::Ready(write.as_mut().poll(cx))).await;
            match result {
                Poll::Ready(n) => {
                    sent += n.unwrap();
                    assert!(sent <= 2 * bytes.len());
                }
                Poll::Pending => {
                    cancel.cancel();
                    assert_eq!(write.await, Err(Error::Cancelled));
                    break;
                }
            }
        }
        assert_eq!(rx.read(&mut [0]).await, Err(Error::Cancelled));
        assert_eq!(client.open().await.err(), Some(Error::Cancelled));
        assert_eq!(computer.accept().await.err(), Some(Error::Closed));
    })
    .await;
}

#[tokio::test]
async fn two_desktops_can_each_be_the_others_rust_client() {
    let (a, b) = Keys::pair();
    for (host, client) in [(&a, &b), (&b, &a)] {
        within(async {
            let (host, client) = Dial::new(Route::V4).run(host, client).await;
            let (host, client) = (host.unwrap(), client.unwrap());
            let (mut writer, _reader) = client.open().await.unwrap();
            writer.write(&[1]).await.unwrap();
            let (_response, mut request) = host.accept().await.unwrap();
            assert_eq!(request.read(&mut [0]).await, Ok(Some(1)));
            writer.reset();
            assert_eq!(request.read(&mut [0]).await, Err(Error::Closed));
            let (mut writer, _reader) = client.open().await.unwrap();
            assert_eq!(writer.write(&[2]).await, Ok(1));
            let (_response, mut request) = host.accept().await.unwrap();
            let mut byte = [0];
            assert_eq!(request.read(&mut byte).await, Ok(Some(1)));
            assert_eq!(byte, [2]);
            request.stop();
        })
        .await;
    }
}

#[tokio::test]
async fn a_revoked_pin_cannot_leave_the_handshake_as_a_connection() {
    for revoke_host in [true, false] {
        let (mut a, mut b) = Keys::pair();
        a.revoked = revoke_host;
        b.revoked = !revoke_host;
        let (computer, client) = Dial::new(Route::V4).run(&a, &b).await;
        let (refused, other) = if revoke_host {
            (computer, client)
        } else {
            (client, computer)
        };
        assert_eq!(refused.err(), Some(Error::Revoked));
        assert_eq!(other.err(), Some(Error::Unreachable));
    }
}

#[tokio::test]
async fn exhausted_stream_credit_waits_and_cancellation_wakes_open_and_read() {
    within(async {
        let cancel = CancellationToken::new();
        let (_host, client) = peers(Route::V4, cancel.clone()).await.unwrap();
        let mut streams = Vec::new();
        for _ in 0..tls::STREAM_LIMIT {
            streams.push(client.open().await.unwrap());
        }
        let mut open = pin!(client.open());
        let mut byte = [0];
        let mut read = pin!(streams[0].1.read(&mut byte));
        poll_fn(|cx| {
            assert!(open.as_mut().poll(cx).is_pending());
            assert!(read.as_mut().poll(cx).is_pending());
            Poll::Ready(())
        })
        .await;
        cancel.cancel();
        assert_eq!(open.await.err(), Some(Error::Cancelled));
        assert_eq!(read.await, Err(Error::Cancelled));
    })
    .await;
}

#[test]
fn only_canonical_non_trivial_identity_pins_are_accepted() {
    let (a, b) = Keys::pair();
    let mut unit = [0; 32];
    unit[0] = 1;
    let mut negative_zero = unit;
    negative_zero[31] = 0x80;
    let mut noncanonical = [0xff; 32];
    noncanonical[0] = 0xef;
    noncanonical[31] = 0x7f;
    for key in [[0; 32], unit, negative_zero, noncanonical] {
        assert_eq!(discovery::validate_key(key), Err(Error::Identity));
    }
    let mut corrupt = Secret(zeroize::Zeroizing::new(a.private.as_ref().to_vec()));
    *corrupt.0.last_mut().unwrap() ^= 1;
    assert!(corrupt.signing().is_err());
    assert_eq!(
        computer::Registration::identity_pin(a.private.as_ref()).unwrap(),
        a.public
    );
    assert!(discovery::validate_key(b.public).is_ok());
}

#[tokio::test]
async fn expired_attempt_does_not_start_discovery() {
    let cancel = CancellationToken::new();
    let result = signal::bounded(crate::clock::Instant::now(), &cancel, async {
        Err::<(), _>(Error::Internal)
    })
    .await;
    assert_eq!(result, Err(Error::TimedOut));
}

#[tokio::test]
async fn abandoning_a_partial_write_is_not_eof() {
    within(async {
        let (computer, client) = peers(Route::V4, CancellationToken::new()).await.unwrap();
        let (mut tx, _rx) = client.open().await.unwrap();
        tx.write(b"x").await.unwrap();
        let (_response, mut request) = computer.accept().await.unwrap();
        assert_eq!(request.read(&mut [0]).await, Ok(Some(1)));
        drop(tx);
        assert_eq!(request.read(&mut [0]).await, Err(Error::Closed));
    })
    .await;
}
