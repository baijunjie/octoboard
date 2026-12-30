//! One device WSS connection with independent bounded streams. A session
//! owns every queue and cancellation handle, so a reconnect starts empty.

use std::{
    collections::HashMap,
    future::Future,
    io,
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
    time::Duration,
};

use serde::Deserialize;
use tokio::{
    io::{duplex, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, DuplexStream, ReadBuf},
    sync::{mpsc, oneshot, watch, Semaphore},
    time::{sleep, timeout, Instant},
};
use tokio_util::sync::CancellationToken;

use crate::{
    relay::{id_valid, Backoff, Link, Packet, Relay, CHUNK, HEADER, SETUP},
    Binding, DeviceKey, Purpose,
};

const OPEN: u8 = 1;
const DATA: u8 = 2;
const CREDIT: u8 = 3;
const CLOSE: u8 = 4;
const WINDOW: usize = 4;
pub const MAX_STREAMS: usize = 8;
const STABLE: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Connecting,
    Online,
    Backoff,
    Replaced,
    Refused,
    Stopped,
}

pub struct Tunnel {
    relay: Relay,
    route: Binding,
    key: Arc<DeviceKey>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Challenge {
    nonce: [u8; 32],
    connection: [u8; 32],
}

impl Tunnel {
    pub fn new(relay: Relay, route: Binding, key: Arc<DeviceKey>) -> io::Result<Self> {
        if key.public_key() != route.public_key
            || !route
                .hostname
                .split_once('.')
                .is_some_and(|(label, _)| id_valid(label))
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(Self { relay, route, key })
    }

    pub fn label(&self) -> &str {
        &self.route.hostname[..32]
    }

    async fn connect(&self) -> io::Result<Link> {
        let mut link = self.relay.device(self.label()).await?;
        link.send(Packet::Text(serde_json::to_string(&self.route)?))
            .await?;
        let Packet::Text(text) = link.receive().await? else {
            return Err(io::ErrorKind::InvalidData.into());
        };
        let Challenge { nonce, connection } = serde_json::from_str(&text)?;
        let proof = self.key.prove(
            nonce,
            Purpose::Tunnel {
                route: &self.route,
                connection,
            },
        );
        link.send(Packet::Text(
            serde_json::json!({"proof": proof.as_slice()}).to_string(),
        ))
        .await?;
        if !matches!(link.receive().await?, Packet::Text(value) if value == r#"{"ready":true}"#) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(link)
    }

    /// A local wake or network change resets the entire exchange. Do not
    /// fight a replacement or a refusal with background registrations.
    pub async fn run(
        &self,
        incoming: mpsc::Sender<Stream>,
        status: watch::Sender<Status>,
        mut wake: watch::Receiver<()>,
        stop: CancellationToken,
    ) {
        let mut backoff = Backoff::default();
        loop {
            status.send_replace(Status::Connecting);
            let session = async {
                let mut link = timeout(SETUP, self.connect())
                    .await
                    .map_err(|_| io::ErrorKind::TimedOut)??;
                status.send_replace(Status::Online);
                let start = Instant::now();
                let result = multiplex(&mut link, &incoming).await;
                if start.elapsed() >= STABLE {
                    backoff = Backoff::default();
                }
                result
            };
            tokio::select! {
                biased;
                _ = stop.cancelled() => break,
                _ = incoming.closed() => break,
                changed = wake.changed() => {
                    if changed.is_err() { break; }
                    backoff = Backoff::default();
                }
                result = session => {
                    let next = match result.map_err(|e| e.kind()) {
                        Err(io::ErrorKind::AlreadyExists) => Status::Replaced,
                        Err(io::ErrorKind::PermissionDenied) => Status::Refused,
                        _ => Status::Backoff,
                    };
                    status.send_replace(next);
                    tokio::select! {
                        _ = incoming.closed() => break,
                        _ = stop.cancelled() => break,
                        changed = wake.changed() => {
                            if changed.is_err() { break; }
                            backoff = Backoff::default();
                        }
                        _ = sleep(backoff.delay()), if next == Status::Backoff => {}
                    }
                }
            }
        }
        status.send_replace(Status::Stopped);
    }
}

pub struct Stream {
    io: DuplexStream,
    closed: CancellationToken,
    dropped: CancellationToken,
    drained: Option<oneshot::Receiver<()>>,
}

impl Drop for Stream {
    fn drop(&mut self) {
        self.dropped.cancel();
    }
}

impl Stream {
    pub fn closed(&self) -> CancellationToken {
        self.closed.child_token()
    }

    fn live(&self) -> io::Result<()> {
        if self.closed.is_cancelled() {
            return Err(io::ErrorKind::ConnectionAborted.into());
        }
        Ok(())
    }
}

impl AsyncRead for Stream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        dst: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        self.live()?;
        Pin::new(&mut self.io).poll_read(cx, dst)
    }
}

impl AsyncWrite for Stream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        data: &[u8],
    ) -> Poll<io::Result<usize>> {
        self.live()?;
        Pin::new(&mut self.io).poll_write(cx, data)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.live()?;
        Pin::new(&mut self.io).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        std::task::ready!(Pin::new(&mut self.io).poll_shutdown(cx))?;
        if let Some(drained) = &mut self.drained {
            let result = std::task::ready!(Pin::new(drained).poll(cx));
            self.drained = None;
            result.map_err(|_| io::ErrorKind::ConnectionAborted)?;
        }
        Poll::Ready(Ok(()))
    }
}

type Id = [u8; 32];

struct Peer {
    incoming: mpsc::Sender<Vec<u8>>,
    window: Arc<Semaphore>,
    unacknowledged: usize,
    outstanding: usize,
    closed: CancellationToken,
}

impl Drop for Peer {
    fn drop(&mut self) {
        self.closed.cancel();
    }
}

struct Event {
    id: Id,
    kind: u8,
    data: Vec<u8>,
}

impl Event {
    fn packet(self) -> Packet {
        let mut bytes = Vec::with_capacity(HEADER + self.data.len());
        bytes.push(self.kind);
        bytes.extend(self.id);
        bytes.extend(self.data);
        Packet::Binary(bytes)
    }
}

fn empty(id: Id, kind: u8) -> Event {
    Event {
        id,
        kind,
        data: Vec::new(),
    }
}

type Queued = (CancellationToken, Event);

// A delayed event belongs to one local stream instance. A peer can
// reuse an ID on the wire after closing its previous stream.
fn dispatch(peers: &mut HashMap<Id, Peer>, (closed, event): Queued) -> Option<Packet> {
    if closed.is_cancelled() {
        return None;
    }
    let peer = peers.get_mut(&event.id)?;
    match event.kind {
        DATA => peer.outstanding += 1,
        CREDIT => peer.unacknowledged -= 1,
        _ => {
            peers.remove(&event.id);
        }
    }
    Some(event.packet())
}

async fn multiplex(link: &mut Link, incoming: &mpsc::Sender<Stream>) -> io::Result<()> {
    let mut peers = HashMap::<Id, Peer>::new();
    let (events, mut output) = mpsc::channel::<Queued>(MAX_STREAMS * WINDOW);
    loop {
        tokio::select! {
            Some(event) = output.recv() => {
                if let Some(packet) = dispatch(&mut peers, event) {
                    link.send(packet).await?;
                }
            }
            packet = link.receive() => {
                let Packet::Binary(bytes) = packet? else { return Err(io::ErrorKind::InvalidData.into()) };
                let Some((header, payload)) = bytes.split_at_checked(HEADER) else { return Err(io::ErrorKind::InvalidData.into()) };
                let id: Id = header[1..].try_into().expect("fixed header");
                if !std::str::from_utf8(&id).is_ok_and(id_valid) || (header[0] == DATA) == payload.is_empty() {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                if header[0] == OPEN {
                    if peers.len() == MAX_STREAMS || peers.contains_key(&id) {
                        peers.remove(&id);
                        link.send(empty(id, CLOSE).packet()).await?;
                        continue;
                    }
                    let (peer, stream) = start(id, events.clone());
                    if incoming.try_send(stream).is_err() {
                        link.send(empty(id, CLOSE).packet()).await?;
                        continue;
                    }
                    peers.insert(id, peer);
                    link.send(empty(id, OPEN).packet()).await?;
                    continue;
                }
                let Some(peer) = peers.get_mut(&id) else { continue };
                match header[0] {
                    DATA if peer.unacknowledged < WINDOW && peer.incoming.try_send(payload.to_vec()).is_ok() => {
                        peer.unacknowledged += 1;
                    }
                    CREDIT if peer.outstanding > 0 => {
                        peer.outstanding -= 1;
                        peer.window.add_permits(1);
                    }
                    CLOSE => { peers.remove(&id); }
                    _ => {
                        peers.remove(&id);
                        link.send(empty(id, CLOSE).packet()).await?;
                    }
                }
            }
        }
    }
}

fn start(id: Id, output: mpsc::Sender<Queued>) -> (Peer, Stream) {
    let (incoming, mut frames) = mpsc::channel::<Vec<u8>>(WINDOW);
    let window = Arc::new(Semaphore::new(WINDOW));
    let closed = CancellationToken::new();
    let (io, bridge) = duplex(CHUNK);
    let dropped = CancellationToken::new();
    let (drained, wait) = oneshot::channel();
    let stream = Stream {
        io,
        dropped: dropped.clone(),
        drained: Some(wait),
        closed: closed.clone(),
    };
    let peer = Peer {
        incoming,
        window: window.clone(),
        closed: closed.clone(),
        unacknowledged: 0,
        outstanding: 0,
    };
    tokio::spawn(async move {
        let (mut read, mut write) = tokio::io::split(bridge);
        let upload = async {
            let mut buffer = vec![0; CHUNK];
            while let Ok(permit) = window.acquire().await {
                let Ok(n) = read.read(&mut buffer).await else {
                    break;
                };
                if n == 0 {
                    // An orderly shutdown waits for every outstanding write.
                    // Dropping the stream cancels this wait even with zero credits.
                    drop(permit);
                    if let Ok(_all) = window.acquire_many(WINDOW as u32).await {
                        let _ = drained.send(());
                    }
                    break;
                }
                permit.forget();
                if output
                    .send((
                        closed.clone(),
                        Event {
                            id,
                            kind: DATA,
                            data: buffer[..n].to_vec(),
                        },
                    ))
                    .await
                    .is_err()
                {
                    break;
                }
            }
        };
        let download = async {
            while let Some(data) = frames.recv().await {
                if write.write_all(&data).await.is_err()
                    || output
                        .send((closed.clone(), empty(id, CREDIT)))
                        .await
                        .is_err()
                {
                    break;
                }
            }
        };
        tokio::select! {
            biased;
            _ = closed.cancelled() => return,
            _ = upload => {}
            _ = dropped.cancelled() => {}
            _ = download => {}
        }
        let _ = output.send((closed, empty(id, CLOSE))).await;
    });
    (peer, stream)
}

#[cfg(test)]
mod tests;
