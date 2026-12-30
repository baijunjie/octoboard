//! The control channel authenticates the signer to the device. One proof
//! authenticates that device and exactly one server CertificateVerify.
//! No raw signing operation or management command exists on this channel.

mod identity;
mod transcript;

use std::{
    io::{Read, Write},
    net::TcpStream,
    sync::{Arc, RwLock},
    time::{Duration, Instant},
};

use octoboard_mcp_device::{
    channel::{self, Socket, EXCHANGE_TIMEOUT},
    Binding,
};
use parking_lot::Mutex;
use rustls::{
    client::WebPkiServerVerifier,
    crypto::ring::default_provider,
    pki_types::UnixTime,
    server::NoServerSessionStorage,
    sign::SingleCertAndKey,
    time_provider::{DefaultTimeProvider, TimeProvider},
    version::TLS13,
    RootCertStore, ServerConfig, ServerConnection, StreamOwned,
};

use crate::{store, Error, Request, Result, Verifier};
use identity::Identity;
pub use identity::{certificates, Credentials};

/// Validate the local prerequisites before placing any certificate order.
pub struct Setup {
    registry: Verifier,
    config: Arc<ServerConfig>,
    channel_key: Vec<u8>,
    issuer: Arc<WebPkiServerVerifier>,
}

impl Setup {
    pub fn new(registry: Verifier, control: Credentials, roots: RootCertStore) -> Result<Self> {
        let control = control.certified()?;
        let channel_key = control
            .key
            .public_key()
            .ok_or(Error::Configuration)?
            .as_ref()
            .to_vec();
        let provider = Arc::new(default_provider());
        let issuer = WebPkiServerVerifier::builder_with_provider(Arc::new(roots), provider.clone())
            .build()
            .map_err(|_| Error::Configuration)?;
        let mut config = ServerConfig::builder_with_provider(provider)
            .with_protocol_versions(&[&TLS13])
            .map_err(|_| Error::Configuration)?
            .with_no_client_auth()
            .with_cert_resolver(Arc::new(SingleCertAndKey::from(control)));
        config.alpn_protocols = vec![channel::PROTOCOL.to_vec()];
        config.session_storage = Arc::new(NoServerSessionStorage {});
        config.send_tls13_tickets = 0;
        Ok(Self {
            registry,
            channel_key,
            issuer,
            config: Arc::new(config),
        })
    }

    fn identity(&self, credentials: Credentials, now: UnixTime) -> Result<Identity> {
        Identity::load(
            credentials,
            &self.registry.0.zone,
            &self.channel_key,
            &self.issuer,
            now,
        )
    }

    pub fn renewal_due(&self, credentials: Option<Credentials>, now: UnixTime) -> Result<bool> {
        let Some(credentials) = credentials else {
            return Ok(true);
        };
        match self.identity(credentials, now) {
            Ok(identity) => Ok(identity.renewal_due(now)),
            Err(Error::Expired) => Ok(true),
            Err(error) => Err(error),
        }
    }

    pub fn start(self, wildcard: Credentials) -> Result<Signer> {
        self.start_with_clock(wildcard, Arc::new(DefaultTimeProvider))
    }

    fn start_with_clock(
        self,
        wildcard: Credentials,
        clock: Arc<dyn TimeProvider>,
    ) -> Result<Signer> {
        let active = self.identity(wildcard, clock.current_time().ok_or(Error::Configuration)?)?;
        // Refuse a concurrent operator write promptly. A serial queue of
        // SQLite busy waits would outlive every waiting handshake.
        self.registry.0.db.busy_timeout(Duration::ZERO)?;
        Ok(Signer {
            config: self.config,
            channel_key: self.channel_key,
            zone: self.registry.0.zone.clone(),
            issuer: self.issuer,
            clock,
            active: RwLock::new(Arc::new(active)),
            registry: Mutex::new(self.registry),
        })
    }
}

pub struct Signer {
    config: Arc<ServerConfig>,
    channel_key: Vec<u8>,
    zone: String,
    issuer: Arc<WebPkiServerVerifier>,
    active: RwLock<Arc<Identity>>,
    registry: Mutex<Verifier>,
    clock: Arc<dyn TimeProvider>,
}

impl Signer {
    #[cfg(test)]
    fn with_clock(
        registry: Verifier,
        control: Credentials,
        wildcard: Credentials,
        roots: RootCertStore,
        clock: Arc<dyn TimeProvider>,
    ) -> Result<Self> {
        Setup::new(registry, control, roots)?.start_with_clock(wildcard, clock)
    }

    fn now(&self) -> Result<UnixTime> {
        self.clock.current_time().ok_or(Error::Refused)
    }

    pub fn rotate(&self, credentials: Credentials) -> Result<()> {
        let next = Identity::load(
            credentials,
            &self.zone,
            &self.channel_key,
            &self.issuer,
            self.now()?,
        )?;
        let mut guard = self.active.write().map_err(|_| Error::Refused)?;
        next.valid_at(self.now()?)?;
        *guard = Arc::new(next);
        Ok(())
    }

    /// One bounded exchange on a worker thread. No network I/O under
    /// registry or rotation locks. Send the signature only after commit.
    pub fn serve(&self, socket: TcpStream) -> Result<()> {
        let deadline = Instant::now() + EXCHANGE_TIMEOUT;
        let mut socket = Socket::new(socket, deadline)?;
        let mut connection =
            ServerConnection::new(self.config.clone()).map_err(|_| Error::Configuration)?;
        connection.complete_io(&mut socket)?;
        if connection.alpn_protocol() != Some(channel::PROTOCOL) {
            return Err(Error::Refused);
        }
        let mut stream = StreamOwned::new(connection, socket);
        let route: Binding =
            serde_json::from_slice(&channel::receive(&mut stream, channel::MAX_BINDING)?)
                .map_err(|_| Error::Refused)?;
        let registry = || {
            self.registry
                .try_lock_until(deadline)
                .filter(|_| Instant::now() < deadline)
                .ok_or(Error::Refused)
        };
        store::require_active(&registry()?.0.db, &route)?;
        let active = || self.active.read().map_err(|_| Error::Refused);
        let identity = active()?.clone();
        identity.valid_at(self.now()?)?;
        channel::send(&mut stream, &identity.packed)?;
        let bytes = channel::receive(&mut stream, channel::MAX_TRANSCRIPT)?;
        transcript::validate(&bytes, &route.hostname, identity.chain())?;
        let transcript_sha256 = channel::transcript_hash(&bytes);
        let pending = registry()?.begin(&route, Request::Tls { transcript_sha256 })?;
        stream.write_all(&pending.nonce())?;
        stream.flush()?;
        let mut proof = [0; 64];
        stream.read_exact(&mut proof)?;
        let signature = registry()?.authorize_tls(pending, transcript_sha256, &proof, |_| {
            let current = active()?;
            if !Arc::ptr_eq(&identity, &current) || Instant::now() >= deadline {
                return Err(Error::Refused);
            }
            identity.sign(transcript_sha256, self.now()?)
        })??;
        channel::send(&mut stream, &signature)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
