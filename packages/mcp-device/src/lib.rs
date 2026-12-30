//! The registry and the computer agree on a proof statement. Only the
//! computer owns a DeviceKey. No MCP bearer credential takes part in a proof.

pub mod channel;
mod key;
pub mod relay;
pub mod tls;
pub mod tunnel;

use curve25519_dalek::edwards::CompressedEdwardsY;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};

pub use key::DeviceKey;

pub type PublicKey = [u8; 32];
pub type Nonce = [u8; 32];
pub type Proof = [u8; 64];

/// Enrollment adds a random 32-character label and a dot to the canonical zone.
pub fn valid_zone(zone: &str) -> bool {
    zone.len() <= 253 - 33
        && zone.contains('.')
        && matches!(url::Host::parse(zone), Ok(url::Host::Domain(domain)) if domain == zone)
        && zone.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

/// Public routing data. Never trust an echoed binding without an active
/// registry match, even if its signature verifies under the supplied key.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Binding {
    pub device_id: [u8; 16],
    pub hostname: String,
    pub public_key: PublicKey,
    pub generation: u64,
}

/// Select this from the local operation. Never let an intermediary choose
/// which statement the computer signs. For TLS both parties compute the
/// digest of the exact handshake bytes independently.
#[derive(Clone, Copy)]
pub enum Purpose<'a> {
    Enroll {
        zone: &'a str,
    },
    Replace {
        current: &'a Binding,
    },
    Tunnel {
        route: &'a Binding,
        connection: Nonce,
    },
    Tls {
        route: &'a Binding,
        transcript_sha256: [u8; 32],
    },
}

impl Purpose<'_> {
    // Fixed-width fields followed by one terminal variable-width string.
    // A replacement covers both the incumbent and the incoming public key.
    fn message(self, key: PublicKey, nonce: Nonce) -> Vec<u8> {
        let mut bytes = b"octoboard/mcp/device/v1\0".to_vec();
        bytes.extend(key);
        bytes.extend(nonce);
        let route = match self {
            Self::Enroll { zone } => {
                bytes.push(1);
                bytes.extend(zone.as_bytes());
                return bytes;
            }
            Self::Replace { current } => {
                bytes.push(2);
                current
            }
            Self::Tunnel { route, connection } => {
                bytes.push(3);
                bytes.extend(connection);
                route
            }
            Self::Tls {
                route,
                transcript_sha256,
            } => {
                bytes.push(4);
                bytes.extend(transcript_sha256);
                route
            }
        };
        bytes.extend(route.device_id);
        bytes.extend(route.public_key);
        bytes.extend(route.generation.to_be_bytes());
        bytes.extend(route.hostname.as_bytes());
        bytes
    }

    /// This checks possession only. The authority must also check challenge
    /// ownership, lifetime and authorization for the exact operation.
    pub fn verifies(self, key: PublicKey, nonce: Nonce, proof: &Proof) -> bool {
        if CompressedEdwardsY(key).decompress_nist_full().is_none() {
            return false;
        }
        VerifyingKey::from_bytes(&key).is_ok_and(|verifier| {
            verifier
                .verify_strict(&self.message(key, nonce), &Signature::from_bytes(proof))
                .is_ok()
        })
    }
}

#[cfg(test)]
mod tests;
