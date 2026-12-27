use std::time::Duration;

use crate::clock::Instant;
use ed25519_dalek::SigningKey;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::{wire::*, Error, Result};

const PREFIX: &str = "octoboard+direct://v1/";

pub struct SecretLink(Zeroizing<String>);
impl SecretLink {
    pub fn new(uri: String) -> Self {
        Self(Zeroizing::new(uri))
    }
    pub fn expose(&self) -> &str {
        &self.0
    }
}
impl std::fmt::Debug for SecretLink {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SecretLink([redacted])")
    }
}

#[derive(Clone, Serialize)]
pub struct Target {
    #[serde(with = "binary")]
    pub computer: [u8; 32],
    pub expires_at: i64,
    pub name: String,
    pub origin: String,
    pub ssh: Option<String>,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DeviceKind {
    Phone,
    Tablet,
    Computer,
    Unknown,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    pub kind: DeviceKind,
    pub name: String,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Grant {
    pub client_max: u16,
    #[serde(with = "binary")]
    pub computer: [u8; 32],
    pub computer_max: u16,
    #[serde(with = "binary")]
    pub device: [u8; 32],
    pub origin: String,
    #[serde(with = "binary")]
    pub room: [u8; 32],
    pub version: u16,
}

impl Grant {
    pub fn validate(&self) -> Result<()> {
        validate_origin(&self.origin)?;
        for k in [self.computer, self.room] {
            crate::discovery::validate_key(k).map_err(|_| Error::Invalid)?;
        }
        require(
            self.room != self.computer && self.version == self.client_max.min(self.computer_max),
        )?;
        version(self.version)
    }
    pub(crate) fn digest(&self) -> Result<[u8; 32]> {
        Ok(hash(&frame("grant", self)?))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Invitation {
    admission_seed: Secret,
    pub computer: String,
    pub expires_at: i64,
    issued_at: i64,
    name: String,
    pub origin: String,
    pub room: String,
    pub secret: Secret,
    #[serde(skip_serializing_if = "Option::is_none")]
    signature: Option<String>,
    ssh: Option<String>,
    v: u16,
}

pub(crate) struct Inspected {
    pub target: Target,
    pub digest: [u8; 32],
    pub invitation: Invitation,
    pub expires: Instant,
}

impl Invitation {
    pub fn admission(&self) -> Result<SigningKey> {
        let signer = SigningKey::from_bytes(
            self.admission_seed
                .0
                .as_slice()
                .try_into()
                .map_err(|_| Error::Invalid)?,
        );
        crate::discovery::validate_key(signer.verifying_key().to_bytes())?;
        Ok(signer)
    }

    pub fn parse(uri: &str, wall: i64) -> Result<Inspected> {
        require(uri.len() <= 2048)?;
        let bytes = decode(uri.strip_prefix(PREFIX).ok_or(Error::Invalid)?)?;
        let mut link: Self = serde_json::from_slice(&bytes).map_err(|_| Error::Invalid)?;
        version(link.v)?;
        require(json(&link)?.as_slice() == bytes.as_slice())?;
        let signature = link.signature.take().ok_or(Error::Invalid)?;
        let computer = key(&link.computer)?;
        verify(computer, &frame("invitation", &link)?, &signature)?;
        validate_origin(&link.origin)?;
        name(&link.name)?;
        if let Some(text) = link.ssh.as_deref() {
            check_ssh(text)?;
        }
        let room = key(&link.room)?;
        let client = link.admission()?.verifying_key().to_bytes();
        require(
            room != client && room != computer && client != computer && link.secret.0.len() == 32,
        )?;
        require(
            (0..=MAX_TIME).contains(&link.issued_at) && (0..=MAX_TIME).contains(&link.expires_at),
        )?;
        let life = link.expires_at - link.issued_at;
        require((1..=120_000).contains(&life))?;
        if wall < link.issued_at - SKEW || wall >= link.expires_at + SKEW {
            return Err(Error::Expired);
        }
        let remaining = life.min(link.expires_at + SKEW - wall);
        Ok(Inspected {
            target: Target {
                computer,
                expires_at: link.expires_at,
                name: link.name.clone(),
                origin: link.origin.clone(),
                ssh: link.ssh.clone(),
            },
            digest: hash(&bytes),
            invitation: link,
            expires: Instant::now() + Duration::from_millis(remaining as u64),
        })
    }

    pub(crate) fn issue(
        identity: &SigningKey,
        room: [u8; 32],
        name: String,
        origin: String,
        ssh: Option<String>,
        issued_at: i64,
    ) -> Result<SecretLink> {
        let mut invitation = Self {
            admission_seed: Secret(Zeroizing::new(fresh()?.to_vec())),
            computer: encode(identity.verifying_key().to_bytes()),
            expires_at: issued_at.checked_add(120_000).ok_or(Error::Invalid)?,
            issued_at,
            name,
            origin,
            room: encode(room),
            secret: Secret(Zeroizing::new(fresh()?.to_vec())),
            signature: None,
            ssh,
            v: 1,
        };
        loop {
            invitation.signature = Some(sign(identity, &frame("invitation", &invitation)?));
            let mut uri = Zeroizing::new(String::with_capacity(4096));
            uri.push_str(PREFIX);
            uri.push_str(&Zeroizing::new(encode(&*json(&invitation)?)));
            if uri.len() > 2048 && invitation.ssh.take().is_some() {
                invitation.signature = None;
                continue;
            }
            Self::parse(&uri, issued_at)?;
            return Ok(SecretLink(uri));
        }
    }
}

// The optional SSH hint is displayed for an explicit fallback only. Reject
// credentials, unrelated parameters and malformed escapes even on a signed QR.
fn check_ssh(text: &str) -> Result<()> {
    require(text.len() <= 512 && text.is_ascii() && !text.contains('#'))?;
    let rest = text
        .strip_prefix("octoboard+ssh://")
        .ok_or(Error::Invalid)?;
    let (authority, query) = rest.split_once('?').unwrap_or((rest, ""));
    let (user, host) = authority.split_once('@').ok_or(Error::Invalid)?;
    let user = unescape(user)?;
    require(
        !user.is_empty() && !user.contains([':', '@', '/']) && !user.contains(char::is_whitespace),
    )?;
    let (host, port) = if let Some(v6) = host.strip_prefix('[') {
        let (ip, tail) = v6.split_once(']').ok_or(Error::Invalid)?;
        require(
            ip.split('%')
                .next()
                .is_some_and(|i| i.parse::<std::net::Ipv6Addr>().is_ok()),
        )?;
        (
            ip,
            if tail.is_empty() {
                None
            } else {
                Some(tail.strip_prefix(':').ok_or(Error::Invalid)?)
            },
        )
    } else {
        host.split_once(':')
            .map_or((host, None), |(h, p)| (h, Some(p)))
    };
    let host = unescape(host)?;
    require(
        !host.is_empty()
            && !host.contains(char::is_whitespace)
            && !host.contains(['@', '/', '\\', '?', '#']),
    )?;
    if let Some(p) = port {
        require(p.bytes().all(|b| b.is_ascii_digit()) && p.parse::<u16>().is_ok_and(|p| p > 0))?;
    }
    if !query.is_empty() {
        let mut seen = std::collections::HashSet::new();
        for field in query.split('&') {
            let (k, v) = field.split_once('=').ok_or(Error::Invalid)?;
            require(matches!(k, "fingerprint" | "octoboardd" | "name") && seen.insert(k))?;
            unescape(v)?;
        }
    }
    Ok(())
}

fn unescape(text: &str) -> Result<String> {
    let mut bytes = text.bytes();
    let mut out = Vec::new();
    while let Some(b) = bytes.next() {
        out.push(if b == b'%' {
            let mut hex = || {
                bytes
                    .next()
                    .and_then(|c| (c as char).to_digit(16))
                    .ok_or(Error::Invalid)
            };
            (hex()? * 16 + hex()?) as u8
        } else {
            b
        });
    }
    let s = String::from_utf8(out).map_err(|_| Error::Invalid)?;
    require(!s.chars().any(char::is_control))?;
    Ok(s)
}
