use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    time::Duration,
};

use ring::rand::{SecureRandom, SystemRandom};
use tokio::{net::UdpSocket, time::timeout};

use crate::{Error, Result, Servers};

const COOKIE: [u8; 4] = 0x2112_a442u32.to_be_bytes();
const RETRY: Duration = Duration::from_millis(500);
const MAX_PACKET: usize = 1200;

pub(crate) struct Path {
    pub socket: UdpSocket,
    pub mapped: SocketAddr,
    pub server: SocketAddr,
}

// Restrict discovery to global unicast. A separately authorized local-network path
// needs its own scope checks. In particular, never accept a mapped IPv4 literal as IPv6.
pub(crate) fn valid(addr: SocketAddr) -> bool {
    if addr.port() < 1024
        || matches!(addr, SocketAddr::V6(a) if a.scope_id() != 0 || a.flowinfo() != 0)
    {
        return false;
    }
    #[cfg(test)]
    if addr.ip().is_loopback() {
        return true;
    }
    match addr.ip() {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && !matches!(
                    (a, b, c),
                    (0 | 224..=255, _, _)
                        | (100, 64..=127, _)
                        | (192, 0, 0)
                        | (192, 88, 99)
                        | (198, 18..=19, _)
                )
        }
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            (0x2000..=0x3fff).contains(&a)
                && !matches!(
                    (a, b),
                    (0x2001, 0..=0x1ff | 0xdb8) | (0x2002, _) | (0x3fff, 0..=0xfff)
                )
        }
    }
}

pub(crate) async fn gather(servers: Servers) -> Result<Vec<Path>> {
    let (v4, v6) = tokio::join!(
        bind(servers.ipv4.map(SocketAddr::V4)),
        bind(servers.ipv6.map(SocketAddr::V6)),
    );
    let denied = [&v4, &v6]
        .into_iter()
        .any(|r| matches!(r, Err(Error::Permission)));
    let paths = [v4, v6].into_iter().flatten().collect::<Vec<_>>();
    if paths.is_empty() {
        return Err(if denied {
            Error::Permission
        } else {
            Error::Unreachable
        });
    }
    Ok(paths)
}

#[cfg(test)]
tokio::task_local! {
    pub(crate) static FAIL_NEXT_SEND: std::cell::Cell<Option<usize>>;
}

pub(crate) async fn send_to(
    socket: &UdpSocket,
    bytes: &[u8],
    addr: SocketAddr,
) -> std::io::Result<usize> {
    #[cfg(test)]
    if FAIL_NEXT_SEND
        .try_with(|size| size.get() == Some(bytes.len()))
        .unwrap_or(false)
    {
        FAIL_NEXT_SEND.with(|size| size.set(None));
        return Err(std::io::ErrorKind::ConnectionReset.into());
    }
    socket.send_to(bytes, addr).await
}

// Windows may report an ICMP port unreachable for a previous datagram.
pub(crate) async fn receive(
    socket: &UdpSocket,
    packet: &mut [u8],
) -> std::io::Result<(usize, SocketAddr)> {
    loop {
        if let Some(datagram) = received(socket.recv_from(packet).await)? {
            return Ok(datagram);
        }
    }
}

fn received<T>(result: std::io::Result<T>) -> std::io::Result<Option<T>> {
    match result {
        Err(e) if e.kind() == std::io::ErrorKind::ConnectionReset => Ok(None),
        // Winsock reports an oversized UDP datagram as WSAEMSGSIZE. Unix
        // truncates to the extra byte reserved by both packet readers.
        #[cfg(windows)]
        Err(e) if e.raw_os_error() == Some(10040) => Ok(None),
        result => result.map(Some),
    }
}

fn no_route(kind: std::io::ErrorKind) -> bool {
    use std::io::ErrorKind::{AddrNotAvailable, HostUnreachable, NetworkUnreachable};
    matches!(
        kind,
        AddrNotAvailable | HostUnreachable | NetworkUnreachable
    )
}

fn socket_error(e: std::io::Error) -> Error {
    if e.kind() == std::io::ErrorKind::PermissionDenied {
        Error::Permission
    } else {
        Error::Unreachable
    }
}

async fn bind(server: Option<SocketAddr>) -> Result<Path> {
    // The trusted local policy can select an internal STUN server or a low port.
    let server = server.ok_or(Error::Unreachable)?;
    let ip: IpAddr = if server.ip().is_loopback() {
        server.ip()
    } else if server.is_ipv4() {
        Ipv4Addr::UNSPECIFIED.into()
    } else {
        Ipv6Addr::UNSPECIFIED.into()
    };
    let socket = UdpSocket::bind(SocketAddr::new(ip, 0))
        .await
        .map_err(socket_error)?;
    let mut request = [0; 20];
    request[1] = 1;
    request[4..8].copy_from_slice(&COOKIE);
    SystemRandom::new()
        .fill(&mut request[8..])
        .map_err(|_| Error::Identity)?;
    let mut packet = [0; MAX_PACKET + 1];
    for wait in [RETRY, RETRY * 2] {
        // Unsupported address families must not delay the usable path.
        // A transient error consumes a slot but can still have a delayed reply.
        if let Err(error) = send_to(&socket, &request, server).await {
            if no_route(error.kind()) || error.kind() == std::io::ErrorKind::PermissionDenied {
                return Err(socket_error(error));
            }
        }
        let response = async {
            loop {
                let (size, from) = receive(&socket, &mut packet).await.map_err(socket_error)?;
                if from != server || size > MAX_PACKET {
                    continue;
                }
                if let Some(addr) = mapped(&packet[..size], &request) {
                    if valid(addr) && addr.is_ipv4() == server.is_ipv4() && addr != server {
                        return Ok::<_, Error>(addr);
                    }
                }
            }
        };
        if let Ok(mapped) = timeout(wait, response).await {
            return Ok(Path {
                socket,
                mapped: mapped?,
                server,
            });
        }
    }
    Err(Error::Unreachable)
}

// RFC 8489 §§5, 6 and 14.2. Walk the whole record, including padding, before
// accepting an address. Unrecognized mandatory attributes invalidate the response.
fn mapped(packet: &[u8], request: &[u8; 20]) -> Option<SocketAddr> {
    let (header, mut rest) = packet.split_at_checked(20)?;
    if header[..2] != [1, 1]
        || header[4..] != request[4..]
        || u16::from_be_bytes([header[2], header[3]]) as usize != rest.len()
    {
        return None;
    }
    let mut address = None;
    while !rest.is_empty() {
        let (tl, body) = rest.split_at_checked(4)?;
        let len = u16::from_be_bytes([tl[2], tl[3]]) as usize;
        let (padded, next) = body.split_at_checked(len.next_multiple_of(4))?;
        rest = next;
        match u16::from_be_bytes([tl[0], tl[1]]) {
            0x0020 if address.is_none() && matches!(len, 8 | 20) => {
                let port = u16::from_be_bytes([padded[2] ^ COOKIE[0], padded[3] ^ COOKIE[1]]);
                let mut bytes = [0; 16];
                for (i, octet) in padded[4..len].iter().enumerate() {
                    bytes[i] = octet ^ request[4 + i];
                }
                let ip = match (padded[1], len) {
                    (1, 8) => IpAddr::from(<[u8; 4]>::try_from(&bytes[..4]).ok()?),
                    (2, 20) => IpAddr::from(bytes),
                    _ => return None,
                };
                address = Some(SocketAddr::new(ip, port));
            }
            0x0001 | 0x8000..=0xffff => {}
            _ => return None,
        }
    }
    address
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_permanent_route_errors_short_circuit_a_family() {
        use std::io::ErrorKind::*;
        for kind in [NetworkUnreachable, HostUnreachable, AddrNotAvailable] {
            assert!(super::no_route(kind));
        }
        for kind in [Interrupted, WouldBlock, ConnectionReset, TimedOut] {
            assert!(!super::no_route(kind));
        }
    }

    use super::*;

    #[test]
    fn a_udp_reset_does_not_discard_the_next_datagram() {
        use std::io::ErrorKind::{ConnectionReset, PermissionDenied};
        let mut reads = [Err(ConnectionReset.into()), Ok(42)].into_iter();
        assert_eq!(received(reads.next().unwrap()).unwrap(), None);
        assert_eq!(received(reads.next().unwrap()).unwrap(), Some(42));
        assert_eq!(
            received::<()>(Err(PermissionDenied.into()))
                .unwrap_err()
                .kind(),
            PermissionDenied
        );
        #[cfg(windows)]
        assert_eq!(
            received::<()>(Err(std::io::Error::from_raw_os_error(10040))).unwrap(),
            None
        );
    }

    #[test]
    fn non_global_or_scoped_targets_are_rejected() {
        for addr in [
            "0.0.0.0:6789",
            "224.1.2.3:4000",
            "10.1.2.3:5000",
            "100.64.2.3:5000",
            "192.0.2.1:4567",
            "192.168.1.255:6789",
            "169.254.1.2:6789",
            "255.255.255.255:6789",
            "8.8.8.8:53",
            "[::ffff:10.1.2.3]:6789",
            "[2001:db8::1]:6789",
            "[fe80::1]:6789",
            "[2002:abcd::1]:6789",
            "[2606:4700::1%1]:6789",
            "[ff02::1]:5678",
        ] {
            assert!(!valid(addr.parse().unwrap()), "{addr}");
        }
        assert!(valid("1.1.1.0:3478".parse().unwrap()));
        assert!(valid("1.1.1.255:3478".parse().unwrap()));
        assert!(valid("1.1.1.1:3478".parse().unwrap()));
        assert!(valid("[2606:4700::1]:3478".parse().unwrap()));
    }

    #[test]
    fn only_a_complete_matching_binding_is_usable() {
        let mut request = [0; 20];
        request[4..8].copy_from_slice(&COOKIE);
        let mut packet = request.to_vec();
        packet[..4].copy_from_slice(&[1, 1, 0, 12]);
        packet.extend([0, 32, 0, 8, 0, 1, 0x33, 0x26, 0x29, 0x1a, 0xac, 0x4a]);
        assert_eq!(
            mapped(&packet, &request),
            Some("8.8.8.8:4660".parse().unwrap())
        );
        for i in [0, 3, 4, 19, 23, 25] {
            packet[i] ^= 1;
            assert_eq!(mapped(&packet, &request), None);
            packet[i] ^= 1;
        }
        packet[3] += 4;
        packet.extend([0, 32, 0, 8]);
        assert_eq!(mapped(&packet, &request), None);
    }
}
