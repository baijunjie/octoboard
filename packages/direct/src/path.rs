use std::{future::Future, net::SocketAddr, sync::Arc, time::Duration};

use futures_util::{stream::FuturesUnordered, StreamExt};
use quinn::{Endpoint, RecvStream, SendStream, TokioRuntime};
use ring::signature::{UnparsedPublicKey, ED25519};
use tokio::{
    net::UdpSocket,
    time::{timeout, timeout_at, Instant},
};

use crate::{
    discovery::Peer,
    stun::Path,
    tls::{self, Certificate},
    Error, Result, Role,
};

const LAN_HEAD_START: Duration = Duration::from_millis(100);
const PUNCH_INTERVAL: Duration = Duration::from_millis(200);
const PUNCH_ATTEMPTS: usize = 8;
#[cfg(test)]
tokio::task_local! {
    pub(crate) static TEST_PUNCH_ATTEMPTS: usize;
}
const MAX_VERIFICATIONS: usize = 16;
pub(crate) const MAX_HANDSHAKES: usize = 4;
const READY: u8 = 1;
const SELECT: u8 = 2;
const ACCEPT: u8 = 3;

// Keep the socket alive for the selected channel. Dropping a racing future must
// also close its endpoint even when Quinn is still driving a handshake.
struct Socket(Endpoint);

impl Drop for Socket {
    fn drop(&mut self) {
        self.0.close(0u8.into(), &[]);
    }
}

pub(crate) struct Channel {
    _socket: Socket,
    pub connection: quinn::Connection,
}

pub(crate) struct Ready {
    channel: Channel,
    send: SendStream,
    recv: RecvStream,
}

impl Ready {
    // Only the client chooses. Never send SELECT on a second connection.
    pub(crate) async fn select(mut self, role: Role) -> Result<Channel> {
        if role == Role::Client {
            finish(&mut self.send, SELECT).await?;
            expect_end(&mut self.recv, ACCEPT).await?;
        } else {
            // Until SELECT and authorization, client streams violate QUIC's
            // advertised zero limit and abort the path at the transport layer.
            self.channel
                .connection
                .set_max_concurrent_bi_streams(1u8.into());
            finish(&mut self.send, ACCEPT).await?;
        }
        Ok(self.channel)
    }
}

#[cfg(test)]
pub(crate) async fn race<F: Future<Output = Result<()>>>(
    paths: Vec<Path>,
    lan: Option<crate::lan::Path>,
    peer: &Peer,
    cert: &Certificate,
    deadline: Instant,
    authorize: impl Fn() -> F,
) -> Result<Channel> {
    best(paths, lan, peer, cert, deadline, authorize)
        .await?
        .select(peer.local_role)
        .await
}

pub(crate) async fn best<F: Future<Output = Result<()>>>(
    paths: Vec<Path>,
    lan: Option<crate::lan::Path>,
    peer: &Peer,
    cert: &Certificate,
    deadline: Instant,
    authorize: impl Fn() -> F,
) -> Result<Ready> {
    let pin = tls::Pin::new(peer.fingerprint);
    let mut attempts = FuturesUnordered::new();
    let prefer_lan = lan.is_some();
    if let Some(local) = lan {
        attempts.push(prepare(Route::Local(local), peer, cert, pin.clone()));
    }
    for path in paths {
        if let Some(addr) = peer.candidates[usize::from(path.mapped.is_ipv6())] {
            attempts.push(prepare(
                Route::Public(path.socket, addr, prefer_lan),
                peer,
                cert,
                pin.clone(),
            ));
        }
    }
    while let Ok(Some(result)) = timeout_at(deadline, attempts.next()).await {
        let ready = match result {
            Err(Error::Unreachable) => continue,
            other => other?,
        };
        authorize().await?;
        if ready.channel.connection.close_reason().is_some() {
            continue;
        }
        // Keep competing paths alive through reauthorization. Once SELECT
        // can be on the wire we must not choose another channel.
        drop(attempts);
        return Ok(ready);
    }
    Err(pin.failure())
}

async fn finish(send: &mut SendStream, code: u8) -> Result<()> {
    send.write_all(&[code])
        .await
        .map_err(|_| Error::Unreachable)?;
    send.finish().map_err(|_| Error::Unreachable)
}

async fn expect_end(recv: &mut RecvStream, code: u8) -> Result<()> {
    match recv.read_to_end(1).await {
        Ok(bytes) if bytes == [code] => Ok(()),
        _ => Err(Error::Unreachable),
    }
}

// A packet from the expected tuple is not proof of identity. Let a genuine
// handshake overtake a stalled or rejected one, with a fixed total per path.
async fn accept(endpoint: &Endpoint, addr: SocketAddr) -> Result<quinn::Connection> {
    let mut pending = FuturesUnordered::new();
    let mut remaining = MAX_HANDSHAKES;
    loop {
        tokio::select! {
            biased;
            Some(result) = pending.next(), if !pending.is_empty() => {
                if let Ok(connection) = result {
                    return Ok(connection);
                }
            }
            incoming = endpoint.accept(), if remaining > 0 => {
                let incoming = incoming.ok_or(Error::Unreachable)?;
                if incoming.remote_address() != addr {
                    incoming.ignore();
                    continue;
                }
                remaining -= 1;
                if let Ok(connecting) = incoming.accept() {
                    pending.push(connecting);
                }
            }
            else => return Err(Error::Unreachable),
        }
    }
}

enum Route {
    Local(crate::lan::Path),
    Public(UdpSocket, SocketAddr, bool),
}

async fn prepare(
    route: Route,
    peer: &Peer,
    cert: &Certificate,
    pin: Arc<tls::Pin>,
) -> Result<Ready> {
    let (udp, addr) = match route {
        Route::Local(local) => local.open(peer).await?,
        Route::Public(udp, addr, prefer_lan) => {
            if prefer_lan {
                tokio::time::sleep(LAN_HEAD_START).await;
            }
            punch(&udp, addr, peer).await?;
            (udp, addr)
        }
    };
    let server = match peer.local_role {
        Role::Computer => Some(cert.server(pin.clone())?),
        Role::Client => None,
    };
    let socket = udp.into_std().map_err(|_| Error::Unreachable)?;
    let mut config = quinn::EndpointConfig::default();
    config.supported_versions(vec![1]);
    let endpoint = Socket(
        Endpoint::new(config, server, socket, Arc::new(TokioRuntime))
            .map_err(|_| Error::Unreachable)?,
    );
    let connection = match peer.local_role {
        Role::Computer => accept(&endpoint.0, addr).await?,
        Role::Client => endpoint
            .0
            .connect_with(cert.client(pin)?, addr, tls::NAME)
            .map_err(|_| Error::Unreachable)?
            .await
            .map_err(|_| Error::Unreachable)?,
    };
    endpoint.0.set_server_config(None);
    if connection.remote_address() != addr {
        return Err(Error::Unreachable);
    }
    let (send, recv) = match peer.local_role {
        Role::Computer => {
            let (mut send, mut recv) =
                connection.open_bi().await.map_err(|_| Error::Unreachable)?;
            send.write_all(&[READY])
                .await
                .map_err(|_| Error::Unreachable)?;
            expect_end(&mut recv, SELECT).await?;
            (send, recv)
        }
        Role::Client => {
            // TLS clients may finish locally before the server has verified their certificate.
            let (send, mut recv) = connection
                .accept_bi()
                .await
                .map_err(|_| Error::Unreachable)?;
            connection.set_max_concurrent_bi_streams(0u8.into());
            let mut byte = [0];
            recv.read_exact(&mut byte)
                .await
                .map_err(|_| Error::Unreachable)?;
            if byte != [READY] {
                return Err(Error::Unreachable);
            }
            (send, recv)
        }
    };
    Ok(Ready {
        channel: Channel {
            _socket: endpoint,
            connection,
        },
        send,
        recv,
    })
}

pub(super) async fn punch(socket: &UdpSocket, addr: SocketAddr, peer: &Peer) -> Result<()> {
    probe_peer(
        socket,
        Some(addr),
        peer,
        &peer.probe,
        &peer.expected,
        |_| true,
    )
    .await
    .map(|_| ())
}

pub(super) async fn probe_peer(
    socket: &UdpSocket,
    target: Option<SocketAddr>,
    peer: &Peer,
    signature: &[u8; 64],
    expected: &[u8; 32],
    accepts: impl Fn(SocketAddr) -> bool,
) -> Result<SocketAddr> {
    // The leading zero keeps delayed probes out of QUIC's packet space.
    let mut probe = [0; 65];
    probe[1..].copy_from_slice(signature);
    let opening = match peer.local_role {
        Role::Computer => &probe[..1],
        Role::Client => &probe[..],
    };
    let verifier = UnparsedPublicKey::new(&ED25519, peer.public_key);
    let mut packet = [0; 66];
    let mut remaining = MAX_VERIFICATIONS;
    let attempts = PUNCH_ATTEMPTS;
    #[cfg(test)]
    let attempts = TEST_PUNCH_ATTEMPTS.try_with(|n| *n).unwrap_or(attempts);
    for _ in 0..attempts {
        // A send failure consumes one slot, just like a lost datagram.
        // A response to an earlier attempt may still arrive.
        if let Some(addr) = target {
            let _ = crate::stun::send_to(socket, opening, addr).await;
        }
        let receive = async {
            loop {
                let (size, from) = crate::stun::receive(socket, &mut packet)
                    .await
                    .map_err(|_| Error::Unreachable)?;
                if size != probe.len()
                    || packet[0] != 0
                    || target.is_some_and(|addr| from != addr)
                    || !accepts(from)
                {
                    continue;
                }
                remaining -= 1;
                if verifier.verify(expected, &packet[1..size]).is_ok() {
                    return Ok(from);
                }
                if remaining == 0 {
                    return Err(Error::Unreachable);
                }
            }
        };
        if let Ok(result) = timeout(PUNCH_INTERVAL, receive).await {
            let addr = result?;
            if peer.local_role == Role::Computer {
                // The socket passes to Quinn next. Send bounded duplicates because
                // a lost response cannot be retried once the handoff has happened.
                for _ in 0..3 {
                    let _ = crate::stun::send_to(socket, &probe, addr).await;
                }
            }
            return Ok(addr);
        }
    }
    Err(Error::Unreachable)
}
