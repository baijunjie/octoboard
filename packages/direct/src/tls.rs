use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

use ed25519::pkcs8::PublicKeyBytes;
use quinn::{
    crypto::rustls::{QuicClientConfig, QuicServerConfig},
    TransportConfig,
};
use ring::digest::{digest, SHA256};
use rustls::{
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    crypto::{
        ring::{default_provider, sign::any_supported_type},
        verify_tls13_signature,
    },
    pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime},
    server::{
        danger::{ClientCertVerified, ClientCertVerifier},
        ParsedCertificate,
    },
    sign::{CertifiedKey, SingleCertAndKey},
    CertificateError, DigitallySignedStruct, DistinguishedName, Error as TlsError, SignatureScheme,
};
use zeroize::Zeroizing;

use crate::{Error, Result};

pub(crate) const NAME: &str = "direct.invalid";
const ALPN: &[u8] = b"octoboard-direct/1";
pub(crate) const STREAM_LIMIT: u32 = 16;
pub(crate) const WINDOW: u32 = 1024 * 1024;

pub(crate) struct Certificate {
    credential: Arc<SingleCertAndKey>,
    fingerprint: [u8; 32],
}

impl Certificate {
    pub fn generate() -> Result<Self> {
        let signing = Zeroizing::new(
            rcgen::KeyPair::generate_for(&rcgen::PKCS_ED25519).map_err(|_| Error::Identity)?,
        );
        let cert = rcgen::CertificateParams::new(vec![NAME.to_owned()])
            .and_then(|params| params.self_signed(&*signing))
            .map_err(|_| Error::Identity)?;
        let key = Zeroizing::new(PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(
            signing.serialize_der(),
        )));
        let signer = any_supported_type(&key).map_err(|_| Error::Identity)?;
        let fingerprint = digest(&SHA256, cert.der().as_ref())
            .as_ref()
            .try_into()
            .expect("SHA-256 digest");
        let credential = CertifiedKey::new(vec![cert.into()], signer);
        credential.keys_match().map_err(|_| Error::Identity)?;
        Ok(Self {
            credential: Arc::new(credential.into()),
            fingerprint,
        })
    }

    #[cfg(not(target_os = "ios"))]
    pub(crate) fn local_server(&self) -> Result<rustls::ServerConfig> {
        let mut config = rustls::ServerConfig::builder_with_provider(Arc::new(default_provider()))
            .with_protocol_versions(&[&rustls::version::TLS13])
            .map_err(|_| Error::Identity)?
            .with_no_client_auth()
            .with_cert_resolver(self.credential.clone());
        config.send_tls13_tickets = 0;
        Ok(config)
    }

    pub fn fingerprint(&self) -> [u8; 32] {
        self.fingerprint
    }

    pub fn server(&self, pin: Arc<Pin>) -> Result<quinn::ServerConfig> {
        let mut tls = rustls::ServerConfig::builder_with_provider(Arc::new(default_provider()))
            .with_protocol_versions(&[&rustls::version::TLS13])
            .map_err(|_| Error::Identity)?
            .with_client_cert_verifier(pin)
            .with_cert_resolver(self.credential.clone());
        tls.alpn_protocols = vec![ALPN.to_vec()];
        tls.max_early_data_size = 0;
        tls.send_tls13_tickets = 0;
        tls.session_storage = Arc::new(rustls::server::NoServerSessionStorage {});
        let crypto = QuicServerConfig::try_from(tls).map_err(|_| Error::Identity)?;
        let mut config = quinn::ServerConfig::with_crypto(Arc::new(crypto));
        config
            .transport_config(transport(0))
            .migration(false)
            .max_incoming(crate::path::MAX_HANDSHAKES)
            .incoming_buffer_size(16 * 1024)
            .incoming_buffer_size_total(64 * 1024);
        Ok(config)
    }

    pub fn client(&self, pin: Arc<Pin>) -> Result<quinn::ClientConfig> {
        let mut tls = rustls::ClientConfig::builder_with_provider(Arc::new(default_provider()))
            .with_protocol_versions(&[&rustls::version::TLS13])
            .map_err(|_| Error::Identity)?
            .dangerous()
            .with_custom_certificate_verifier(pin)
            .with_client_cert_resolver(self.credential.clone());
        tls.alpn_protocols = vec![ALPN.to_vec()];
        tls.enable_early_data = false;
        tls.resumption = rustls::client::Resumption::disabled();
        let crypto = QuicClientConfig::try_from(tls).map_err(|_| Error::Identity)?;
        let mut config = quinn::ClientConfig::new(Arc::new(crypto));
        config.transport_config(transport(1)).version(1);
        Ok(config)
    }
}

fn transport(inbound: u32) -> Arc<TransportConfig> {
    let mut config = TransportConfig::default();
    config
        .max_concurrent_uni_streams(0u8.into())
        .max_concurrent_bidi_streams(inbound.into())
        .datagram_receive_buffer_size(None)
        .allow_spin(false)
        .stream_receive_window((WINDOW / 4).into())
        .receive_window(WINDOW.into())
        .send_window(WINDOW.into())
        .max_idle_timeout(Some(
            Duration::from_secs(30).try_into().expect("idle timeout"),
        ))
        .keep_alive_interval(Some(Duration::from_secs(10)));
    Arc::new(config)
}

fn valid_leaf_key(cert: &CertificateDer<'_>) -> bool {
    let Ok(parsed) = ParsedCertificate::try_from(cert) else {
        return false;
    };
    PublicKeyBytes::try_from(parsed.subject_public_key_info().as_ref())
        .is_ok_and(|key| crate::discovery::validate_key(key.0).is_ok())
}

// The exact leaf was authenticated by the peer's long-term key. CertificateVerify
// must still prove possession of the ephemeral key over this TLS handshake.
#[derive(Debug)]
pub(crate) struct Pin {
    expected: [u8; 32],
    rejected: AtomicBool,
}

impl Pin {
    pub fn new(expected: [u8; 32]) -> Arc<Self> {
        Arc::new(Self {
            expected,
            rejected: AtomicBool::new(false),
        })
    }

    // Only local verification can establish an identity failure. A remote
    // transport close can also mean the other family won the race.
    pub fn failure(&self) -> Error {
        if self.rejected.load(Ordering::Relaxed) {
            Error::TlsMismatch
        } else {
            Error::Unreachable
        }
    }

    fn check(
        &self,
        cert: &CertificateDer<'_>,
        other: &[CertificateDer<'_>],
    ) -> std::result::Result<(), TlsError> {
        if !other.is_empty()
            || digest(&SHA256, cert.as_ref()).as_ref() != self.expected
            || !valid_leaf_key(cert)
        {
            self.rejected.store(true, Ordering::Relaxed);
            return Err(TlsError::InvalidCertificate(
                CertificateError::ApplicationVerificationFailure,
            ));
        }
        Ok(())
    }
}

macro_rules! verify_possession {
    () => {
        fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
            vec![SignatureScheme::ED25519]
        }

        fn verify_tls12_signature(
            &self,
            _: &[u8],
            _: &CertificateDer<'_>,
            _: &DigitallySignedStruct,
        ) -> std::result::Result<HandshakeSignatureValid, TlsError> {
            Err(TlsError::General("TLS 1.3 required".into()))
        }

        fn verify_tls13_signature(
            &self,
            message: &[u8],
            cert: &CertificateDer<'_>,
            signature: &DigitallySignedStruct,
        ) -> std::result::Result<HandshakeSignatureValid, TlsError> {
            if signature.scheme != SignatureScheme::ED25519 {
                self.rejected.store(true, Ordering::Relaxed);
                return Err(TlsError::InvalidCertificate(CertificateError::BadSignature));
            }
            verify_tls13_signature(
                message,
                cert,
                signature,
                &default_provider().signature_verification_algorithms,
            )
            .inspect_err(|_| self.rejected.store(true, Ordering::Relaxed))
        }
    };
}

impl ServerCertVerifier for Pin {
    fn verify_server_cert(
        &self,
        leaf: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> std::result::Result<ServerCertVerified, TlsError> {
        self.check(leaf, intermediates)?;
        Ok(ServerCertVerified::assertion())
    }
    verify_possession!();
}

impl ClientCertVerifier for Pin {
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }

    fn verify_client_cert(
        &self,
        leaf: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        _: UnixTime,
    ) -> std::result::Result<ClientCertVerified, TlsError> {
        self.check(leaf, intermediates)?;
        Ok(ClientCertVerified::assertion())
    }
    verify_possession!();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn even_a_matching_fingerprint_cannot_pin_a_weak_leaf_key() {
        let key = Zeroizing::new(rcgen::KeyPair::generate_for(&rcgen::PKCS_ED25519).unwrap());
        let cert = rcgen::CertificateParams::new(vec![NAME.to_owned()])
            .unwrap()
            .self_signed(&*key)
            .unwrap();
        let mut leaf = cert.der().to_vec();
        let public = key.public_key_raw();
        let offset = leaf
            .windows(public.len())
            .position(|bytes| bytes == public)
            .unwrap();
        leaf[offset..offset + public.len()].fill(0);
        let pin = Pin::new(digest(&SHA256, &leaf).as_ref().try_into().unwrap());
        assert!(pin.check(&leaf.into(), &[]).is_err());
        assert_eq!(pin.failure(), Error::TlsMismatch);
    }
}
