//! The v1 vocabulary has ASCII field names and safe integers only. Signed
//! structs declare fields in lexical order. No process-wide JSON map ordering
//! (which another workspace member may change) participates in a signature.
use std::time::{SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD as BASE64, Engine};
use ed25519::pkcs8::{DecodePrivateKey, EncodePrivateKey, KeypairBytes};
use ed25519_dalek::{Signer, SigningKey};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
    signature::{UnparsedPublicKey, ED25519},
};
use serde::{de::DeserializeOwned, Deserialize, Deserializer, Serialize, Serializer};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

use crate::{discovery::validate_key, Error, Result};

pub(crate) const SKEW: i64 = 30_000;
pub(crate) const MAX_TIME: i64 = (1 << 53) - 1;

pub(crate) fn now() -> Result<i64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| d.as_millis().try_into().ok())
        .filter(|t| *t <= MAX_TIME)
        .ok_or(Error::Expired)
}

pub(crate) fn require(valid: bool) -> Result<()> {
    if valid {
        Ok(())
    } else {
        Err(Error::Invalid)
    }
}

pub(crate) fn version(v: u16) -> Result<()> {
    if v == 1 {
        Ok(())
    } else {
        Err(Error::Incompatible)
    }
}

pub(crate) fn encode(bytes: impl AsRef<[u8]>) -> String {
    BASE64.encode(bytes)
}

pub(crate) fn decode(text: &str) -> Result<Zeroizing<Vec<u8>>> {
    let mut bytes = Zeroizing::new(Vec::with_capacity(text.len()));
    BASE64
        .decode_vec(text, &mut bytes)
        .map_err(|_| Error::Invalid)?;
    // URL_SAFE_NO_PAD rejects padding and non-zero trailing bits.
    Ok(bytes)
}

pub(crate) fn fixed<const N: usize>(text: &str) -> Result<[u8; N]> {
    decode(text)?
        .as_slice()
        .try_into()
        .map_err(|_| Error::Invalid)
}

pub(crate) fn key(text: &str) -> Result<[u8; 32]> {
    let bytes = fixed(text)?;
    validate_key(bytes).map_err(|_| Error::Invalid)?;
    Ok(bytes)
}

pub(crate) fn hash(bytes: &[u8]) -> [u8; 32] {
    digest::digest(&digest::SHA256, bytes)
        .as_ref()
        .try_into()
        .expect("SHA-256 digest")
}

pub(crate) fn fresh() -> Result<[u8; 32]> {
    let mut bytes = [0; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| Error::Identity)?;
    Ok(bytes)
}

pub(crate) fn json(value: &impl Serialize) -> Result<Zeroizing<Vec<u8>>> {
    let mut out = Zeroizing::new(Vec::with_capacity(4096));
    serde_json::to_writer(&mut *out, value).map_err(|_| Error::Internal)?;
    Ok(out)
}

pub(crate) fn frame(purpose: &str, value: &impl Serialize) -> Result<Zeroizing<Vec<u8>>> {
    let mut out = Zeroizing::new(Vec::with_capacity(4096));
    out.extend_from_slice(b"octoboard-direct/v1/");
    out.extend_from_slice(purpose.as_bytes());
    out.push(0);
    serde_json::to_writer(&mut *out, value).map_err(|_| Error::Internal)?;
    Ok(out)
}

// Decode the closed structs first so a duplicate field cannot be hidden by
// object construction. Require the same shape, including explicit nulls, to
// exclude serde's positional structs and omitted nullable members.
pub(crate) fn record<T: DeserializeOwned + Serialize>(bytes: &[u8], limit: usize) -> Result<T> {
    require(!bytes.is_empty() && bytes.len() <= limit)?;
    let parsed: T = serde_json::from_slice(bytes).map_err(|_| Error::Invalid)?;
    let received: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| Error::Invalid)?;
    require(received == serde_json::to_value(&parsed).map_err(|_| Error::Internal)?)?;
    Ok(parsed)
}

pub(crate) fn sign(signer: &SigningKey, message: &[u8]) -> String {
    encode(signer.sign(message).to_bytes())
}
pub(crate) fn verify(public: [u8; 32], message: &[u8], signature: &str) -> Result<()> {
    validate_key(public).map_err(|_| Error::Invalid)?;
    UnparsedPublicKey::new(&ED25519, public)
        .verify(message, &fixed::<64>(signature)?)
        .map_err(|_| Error::InvalidProof)
}

pub(crate) fn validate_origin(origin: &str) -> Result<(&str, u16)> {
    let authority = origin.strip_prefix("wss://").ok_or(Error::Invalid)?;
    let (host, port) = if let Some((host, port)) = authority.split_once(':') {
        require(!port.starts_with('0') && port.bytes().all(|b| b.is_ascii_digit()))?;
        let port = port.parse::<u16>().map_err(|_| Error::Invalid)?;
        require(port != 443)?;
        (host, port)
    } else {
        (authority, 443)
    };
    require(
        host.len() <= 253
            && host.contains('.')
            && !host
                .split('.')
                .all(|s| s.bytes().all(|b| b.is_ascii_digit())),
    )?;
    for label in host.split('.') {
        require(
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
        )?;
    }
    Ok((host, port))
}

pub(crate) fn name(text: &str) -> Result<()> {
    let forbidden = |c: char| {
        c.is_control()
            || matches!(c,
                '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
            )
    };
    require(
        !text.is_empty()
            && text.trim() == text
            && text.len() <= 128
            && text.chars().count() <= 64
            && !text.chars().any(forbidden),
    )
}

pub(crate) struct Secret(pub Zeroizing<Vec<u8>>);
impl Serialize for Secret {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&Zeroizing::new(encode(&*self.0)))
    }
}
impl<'de> Deserialize<'de> for Secret {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        let value = Zeroizing::new(String::deserialize(d)?);
        decode(&value).map(Self).map_err(serde::de::Error::custom)
    }
}
impl Secret {
    pub fn generate() -> Result<Self> {
        let seed = Zeroizing::new(fresh()?);
        let signing = SigningKey::from_bytes(&seed);
        validate_key(signing.verifying_key().to_bytes())?;
        let der = signing.to_pkcs8_der().map_err(|_| Error::Identity)?;
        Ok(Self(Zeroizing::new(der.as_bytes().to_vec())))
    }

    pub fn signing(&self) -> Result<SigningKey> {
        let pair = KeypairBytes::from_pkcs8_der(&self.0).map_err(|_| Error::Identity)?;
        validate_key(pair.public_key.ok_or(Error::Identity)?.0)?;
        let signing = SigningKey::try_from(&pair).map_err(|_| Error::Identity)?;
        let canonical = signing.to_pkcs8_der().map_err(|_| Error::Identity)?;
        if !bool::from(canonical.as_bytes().ct_eq(&self.0)) {
            return Err(Error::Identity);
        }
        Ok(signing)
    }
}

pub(crate) mod binary {
    use super::*;
    pub fn serialize<S: Serializer>(
        bytes: &[u8; 32],
        s: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&encode(bytes))
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<[u8; 32], D::Error> {
        fixed(&String::deserialize(d)?).map_err(serde::de::Error::custom)
    }
}
