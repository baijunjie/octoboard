//! One optional, single-hop IPv4 path per authenticated introduction. Public
//! candidates never become LAN destinations. Only the computer advertises a
//! socket, and only after verifying the client's proof.
use crate::{discovery, stun, wire, Error, Offer, Result, Role};
use ed25519_dalek::{Signer, SigningKey};
use if_addrs::IfAddr;
use ring::{aead, agreement, hkdf, rand::SystemRandom};
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    time::Duration,
};
use tokio::net::UdpSocket;

const MARKER: &[u8; 8] = b"OB-LAN01";
const INFO: &[u8] = b"Octoboard Direct v1 LAN endpoint";
const MIN_PORT: u16 = 1024;

pub(crate) fn attempt() -> Result<String> {
    let mut bytes = wire::fresh()?;
    bytes[..MARKER.len()].copy_from_slice(MARKER);
    Ok(wire::encode(bytes))
}

pub(crate) fn requested(attempt: &str) -> bool {
    wire::fixed::<32>(attempt).is_ok_and(|bytes| bytes.starts_with(MARKER))
}

// Each signed challenge is an independent ephemeral public key. No grant or
// identity key participates in agreement. One key seals exactly one endpoint.
pub(crate) struct Challenge(agreement::EphemeralPrivateKey);

impl Challenge {
    pub fn generate() -> Result<(Self, [u8; 32])> {
        let secret =
            agreement::EphemeralPrivateKey::generate(&agreement::X25519, &SystemRandom::new())
                .map_err(|_| Error::Identity)?;
        let public = secret.compute_public_key().map_err(|_| Error::Identity)?;
        Ok((
            Self(secret),
            public.as_ref().try_into().map_err(|_| Error::Identity)?,
        ))
    }

    fn key(self, remote: &[u8; 32], exchange: &[u8; 32]) -> Option<aead::LessSafeKey> {
        let public = agreement::UnparsedPublicKey::new(&agreement::X25519, remote);
        agreement::agree_ephemeral(self.0, &public, |shared| {
            let prk = hkdf::Salt::new(hkdf::HKDF_SHA256, exchange).extract(shared);
            let info = [INFO];
            let okm = prk.expand(&info, &aead::CHACHA20_POLY1305).ok()?;
            Some(aead::LessSafeKey::new(okm.into()))
        })
        .ok()?
    }
}

#[cfg(test)]
tokio::task_local! {
    pub(crate) static TEST_LOCAL: Ipv4Addr;
}

pub(crate) struct Subnet {
    local: Ipv4Addr,
    mask: u32,
    own: Vec<Ipv4Addr>,
}

impl Subnet {
    pub(crate) fn accepts(&self, addr: SocketAddr) -> bool {
        let IpAddr::V4(ip) = addr.ip() else {
            return false;
        };
        #[cfg(test)]
        if self.local.is_loopback() {
            return ip == self.local && addr.port() >= MIN_PORT;
        }
        let host = ip.to_bits() & !self.mask;
        addr.port() >= MIN_PORT
            && ip.is_private()
            && !self.own.contains(&ip)
            && host != 0
            && host != !self.mask
            && (ip.to_bits() ^ self.local.to_bits()) & self.mask == 0
    }

    pub(crate) async fn discover(server: SocketAddr) -> Option<Self> {
        #[cfg(test)]
        if let Ok(local) = TEST_LOCAL.try_with(|ip| *ip) {
            return local.is_loopback().then_some(Self {
                local,
                mask: u32::MAX,
                own: vec![],
            });
        }
        tokio::time::timeout(
            Duration::from_millis(200),
            tokio::task::spawn_blocking(move || Self::current(server)),
        )
        .await
        .ok()?
        .ok()?
    }

    pub(crate) fn interface(iface: &if_addrs::Interface) -> Option<Ipv4Addr> {
        let IfAddr::V4(v4) = &iface.addr else {
            return None;
        };
        let mask = v4.netmask.to_bits();
        (iface.is_oper_up()
            && !iface.is_p2p()
            && v4.ip.is_private()
            && (8..=30).contains(&mask.leading_ones())
            && mask.leading_ones() == mask.count_ones())
        .then_some(v4.ip)
    }

    fn current(server: SocketAddr) -> Option<Self> {
        // Ask the OS which interface it would use for this destination.
        // UDP connect here sets a route only and sends no datagram.
        let route = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
        route.connect(server).ok()?;
        let IpAddr::V4(local) = route.local_addr().ok()?.ip() else {
            return None;
        };
        if !local.is_private() {
            return None;
        }
        let interfaces = if_addrs::get_if_addrs().ok()?;
        let own = interfaces
            .iter()
            .filter_map(|iface| match iface.ip() {
                IpAddr::V4(ip) => Some(ip),
                _ => None,
            })
            .collect();
        let iface = interfaces
            .iter()
            .find(|i| Self::interface(i) == Some(local))?;
        let IfAddr::V4(v4) = &iface.addr else {
            return None;
        };
        let mask = v4.netmask.to_bits();
        Some(Self { local, mask, own })
    }
}

pub(crate) struct Path {
    socket: UdpSocket,
    subnet: Subnet,
    target: Option<SocketAddr>,
    probe: [u8; 64],
    expected: [u8; 32],
}

pub(crate) struct Setup<'a> {
    pub local: &'a Offer,
    pub remote: &'a Offer,
    pub paths: &'a [stun::Path],
    pub identity: &'a SigningKey,
    pub exchange: &'a [u8; 32],
    pub challenge: Challenge,
}

fn seal(key: &aead::LessSafeKey, exchange: &[u8; 32], ip: Ipv4Addr, port: u16) -> Option<String> {
    let mut data = ip.octets().to_vec();
    data.extend(port.to_be_bytes());
    key.seal_in_place_append_tag(
        aead::Nonce::assume_unique_for_key([0; 12]),
        aead::Aad::from(exchange),
        &mut data,
    )
    .ok()?;
    Some(wire::encode(data))
}

fn open(key: &aead::LessSafeKey, exchange: &[u8; 32], encrypted: &str) -> Option<SocketAddr> {
    let mut data = wire::fixed::<22>(encrypted).ok()?;
    let bytes = key
        .open_in_place(
            aead::Nonce::assume_unique_for_key([0; 12]),
            aead::Aad::from(exchange),
            &mut data,
        )
        .ok()?;
    let ip = Ipv4Addr::new(bytes[0], bytes[1], bytes[2], bytes[3]);
    Some(SocketAddr::new(
        ip.into(),
        u16::from_be_bytes([bytes[4], bytes[5]]),
    ))
}

impl Setup<'_> {
    pub async fn prepare_route(
        self,
        encrypted: Option<&str>,
        peer: Option<SocketAddr>,
    ) -> Option<(Path, Option<String>)> {
        let server = if let Some(addr) = peer {
            addr
        } else {
            let local = self.local.candidates[0]?;
            if local.ip() != self.remote.candidates[0]?.ip() {
                return None;
            }
            self.paths.iter().find(|path| path.mapped == local)?.server
        };
        let key = self.challenge.key(&self.remote.challenge, self.exchange)?;
        let subnet = Subnet::discover(server).await?;
        let socket = UdpSocket::bind((subnet.local, 0)).await.ok()?;
        socket.set_ttl(1).ok()?;
        let (target, sealed) = match self.local.role {
            Role::Computer => {
                let port = socket.local_addr().ok()?.port();
                if port < MIN_PORT {
                    return None;
                }
                (None, Some(seal(&key, self.exchange, subnet.local, port)?))
            }
            Role::Client => {
                let addr = open(&key, self.exchange, encrypted?)?;
                if !subnet.accepts(addr) || peer.is_some_and(|p| p.ip() != addr.ip()) {
                    return None;
                }
                (Some(addr), None)
            }
        };
        let probe = self
            .identity
            .sign(&discovery::message(self.exchange, self.local.role, 2))
            .to_bytes();
        let expected = discovery::message(self.exchange, self.remote.role, 2);
        Some((
            Path {
                socket,
                subnet,
                target,
                probe,
                expected,
            },
            sealed,
        ))
    }
}

impl Path {
    pub async fn open(self, peer: &discovery::Peer) -> Result<(UdpSocket, SocketAddr)> {
        // A computer waits for a signed LAN probe before learning where to reply.
        let addr = crate::path::probe_peer(
            &self.socket,
            self.target,
            peer,
            &self.probe,
            &self.expected,
            |from| self.subnet.accepts(from),
        )
        .await?;
        Ok((self.socket, addr))
    }
}

#[cfg(test)]
mod tests;
