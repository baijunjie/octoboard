use std::net::SocketAddr;

use curve25519_dalek::edwards::CompressedEdwardsY;
use ring::{
    digest::{Context, SHA256},
    rand::{SecureRandom, SystemRandom},
};

use crate::{stun::Path, tls::Certificate, Error, Result};

#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Computer = 0,
    Client = 1,
}

// Apply the same validation to every identity, including provisional pins.
pub(crate) fn validate_key(bytes: [u8; 32]) -> Result<()> {
    CompressedEdwardsY(bytes)
        .decompress_nist_full()
        .ok_or(Error::Identity)?;
    Ok(())
}

#[derive(Clone)]
pub struct Offer {
    pub role: Role,
    pub public_key: [u8; 32],
    pub challenge: [u8; 32],
    pub fingerprint: [u8; 32],
    pub candidates: [Option<SocketAddr>; 2],
}

pub(crate) struct Peer {
    pub local_role: Role,
    pub public_key: [u8; 32],
    pub fingerprint: [u8; 32],
    pub candidates: [Option<SocketAddr>; 2],
    pub probe: [u8; 64],
    pub expected: [u8; 32],
}

// The fixed IPv4 then IPv6 slots make the transcript independent of address display formats.
pub(crate) fn transcript(binding: &[u8; 32], local: &Offer, remote: &Offer) -> [u8; 32] {
    let mut hash = Context::new(&SHA256);
    hash.update(b"Octoboard Direct v1 introduction\0");
    hash.update(binding);
    let ordered = match local.role {
        Role::Computer => [local, remote],
        Role::Client => [remote, local],
    };
    for offer in ordered {
        hash.update(&offer.public_key);
        hash.update(&offer.challenge);
        hash.update(&offer.fingerprint);
        for candidate in offer.candidates {
            match candidate {
                None => hash.update(&[0]),
                Some(SocketAddr::V4(addr)) => {
                    hash.update(&[4]);
                    hash.update(&addr.ip().octets());
                    hash.update(&addr.port().to_be_bytes());
                }
                Some(SocketAddr::V6(addr)) => {
                    hash.update(&[6]);
                    hash.update(&addr.ip().octets());
                    hash.update(&addr.port().to_be_bytes());
                }
            }
        }
    }
    hash.finish().as_ref().try_into().expect("SHA-256 digest")
}

pub(crate) fn message(exchange: &[u8; 32], signer: Role, kind: u8) -> [u8; 32] {
    let mut hash = Context::new(&SHA256);
    hash.update(if kind == 0 {
        b"Octoboard Direct v1 proof\0"
    } else {
        b"Octoboard Direct v1 probe\0"
    });
    hash.update(&[signer as u8]);
    hash.update(exchange);
    hash.finish().as_ref().try_into().expect("SHA-256 digest")
}

pub(crate) fn local_offer(
    role: Role,
    public_key: [u8; 32],
    cert: &Certificate,
    paths: &[Path],
) -> Result<Offer> {
    let mut challenge = [0; 32];
    SystemRandom::new()
        .fill(&mut challenge)
        .map_err(|_| Error::Identity)?;
    let mut local = Offer {
        role,
        public_key,
        challenge,
        fingerprint: cert.fingerprint(),
        candidates: [None; 2],
    };
    for path in paths {
        local.candidates[usize::from(path.mapped.is_ipv6())] = Some(path.mapped);
    }
    Ok(local)
}

pub(crate) fn validate_offer(local: &Offer, remote: &Offer, paths: &[Path]) -> Result<()> {
    if remote.role == local.role {
        return Err(Error::Role);
    }
    if remote.public_key == local.public_key
        || remote.challenge == local.challenge
        || remote.fingerprint == local.fingerprint
    {
        return Err(Error::InvalidProof);
    }
    if remote.candidates == [None, None] {
        return Err(Error::Candidate);
    }
    for (index, addr) in remote.candidates.iter().enumerate() {
        if let Some(addr) = addr {
            if index != usize::from(addr.is_ipv6())
                || !crate::stun::valid(*addr)
                || local.candidates.contains(&Some(*addr))
                || paths.iter().any(|path| path.server == *addr)
            {
                return Err(Error::Candidate);
            }
        }
    }
    Ok(())
}
