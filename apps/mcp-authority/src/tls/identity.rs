//! Validate a complete replacement before publishing any of it. The
//! authority owns exactly one wildcard name, with no alternate identities.

use octoboard_mcp_device::channel;
use rustls::{
    client::{danger::ServerCertVerifier, WebPkiServerVerifier},
    crypto::ring::default_provider,
    pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer, ServerName, UnixTime},
    sign::CertifiedKey,
    SignatureScheme,
};
use x509_parser::prelude::{FromDer, GeneralName, X509Certificate};

use super::{Error, Result};

const SCHEME: SignatureScheme = SignatureScheme::ECDSA_NISTP256_SHA256;

pub struct Credentials {
    pub(super) chain: Vec<CertificateDer<'static>>,
    pub(super) key: PrivateKeyDer<'static>,
}

impl Credentials {
    pub fn new(chain: Vec<CertificateDer<'static>>, key: PrivateKeyDer<'static>) -> Self {
        Self { chain, key }
    }

    pub fn from_pem(pem: &[u8]) -> Result<Self> {
        let chain = certificates(pem)?;
        let mut keys = PrivateKeyDer::pem_slice_iter(pem);
        let key = keys
            .next()
            .ok_or(Error::Configuration)?
            .map_err(|_| Error::Configuration)?;
        if keys.next().is_some() {
            return Err(Error::Configuration);
        }
        Ok(Self::new(chain, key))
    }

    pub(super) fn certified(self) -> Result<CertifiedKey> {
        let key = CertifiedKey::from_der(self.chain, self.key, &default_provider())
            .map_err(|_| Error::Configuration)?;
        key.keys_match().map_err(|_| Error::Configuration)?;
        Ok(key)
    }
}

pub fn certificates(pem: &[u8]) -> Result<Vec<CertificateDer<'static>>> {
    CertificateDer::pem_slice_iter(pem)
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|_| Error::Configuration)
}

pub(super) struct Identity {
    key: CertifiedKey,
    pub packed: Vec<u8>,
    start: u64,
    end: u64,
}

impl Identity {
    pub fn load(
        credentials: Credentials,
        zone: &str,
        channel_key: &[u8],
        issuer: &WebPkiServerVerifier,
        now: UnixTime,
    ) -> Result<Self> {
        let key = credentials.certified()?;
        if key.key.choose_scheme(&[SCHEME]).is_none()
            || key
                .key
                .public_key()
                .is_none_or(|spki| spki.as_ref() == channel_key)
        {
            return Err(Error::Configuration);
        }
        let packed = channel::pack_chain(&key.cert).map_err(|_| Error::Configuration)?;
        let (leaf, intermediates) = key.cert.split_first().ok_or(Error::Configuration)?;
        let name =
            ServerName::try_from(format!("check.{zone}")).map_err(|_| Error::Configuration)?;

        let mut start = 0;
        let mut end = u64::MAX;
        for (index, der) in key.cert.iter().enumerate() {
            let (extra, cert) = X509Certificate::from_der(der).map_err(|_| Error::Configuration)?;
            if !extra.is_empty() {
                return Err(Error::Configuration);
            }
            if index == 0 {
                let san = cert
                    .subject_alternative_name()
                    .map_err(|_| Error::Configuration)?
                    .ok_or(Error::Configuration)?;
                if !matches!(san.value.general_names.as_slice(),
                    [GeneralName::DNSName(dns)] if *dns == format!("*.{zone}"))
                {
                    return Err(Error::Configuration);
                }
            }
            start = start.max(cert.validity().not_before.timestamp().max(0) as u64);
            end = end.min(cert.validity().not_after.timestamp().max(0) as u64);
        }
        if start >= end {
            return Err(Error::Configuration);
        }
        let verify = |at| {
            issuer
                .verify_server_cert(leaf, intermediates, &name, &[], at)
                .map_err(|_| Error::Configuration)
        };
        if now.as_secs() >= end {
            // An already expired chain may prompt a renewal only when
            // it previously matched our trust policy. Never activate it.
            verify(UnixTime::since_unix_epoch(std::time::Duration::from_secs(
                end - 1,
            )))?;
            return Err(Error::Expired);
        }
        verify(now)?;
        let value = Self {
            key,
            packed,
            start,
            end,
        };
        value.valid_at(now)?;
        Ok(value)
    }

    pub fn valid_at(&self, now: UnixTime) -> Result<()> {
        if now.as_secs() >= self.end {
            return Err(Error::Expired);
        }
        if now.as_secs() < self.start {
            return Err(Error::Refused);
        }
        Ok(())
    }

    pub fn renewal_due(&self, now: UnixTime) -> bool {
        const WINDOW_SECONDS: u64 = 30 * 24 * 60 * 60;
        self.end.saturating_sub(now.as_secs()) <= WINDOW_SECONDS
    }

    pub fn chain(&self) -> &[CertificateDer<'static>] {
        &self.key.cert
    }

    pub fn sign(&self, hash: [u8; 32], now: UnixTime) -> Result<Vec<u8>> {
        self.valid_at(now)?;
        self.key
            .key
            .choose_scheme(&[SCHEME])
            .ok_or(Error::Refused)?
            .sign(&channel::server_message(hash))
            .map_err(|_| Error::Refused)
    }
}
