//! Daemon end of a TLS 1.3 stream. The public chain is supplied by the
//! authenticated signer. The computer owns the external TLS connection,
//! including key agreement, traffic secrets and all HTTP data.

mod capture;

use std::{
    fmt,
    io::{self, Read, Write},
    net::{SocketAddr, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Instant,
};

use rustls::{
    client::Resumption,
    crypto::ring::{default_provider, kx_group::X25519},
    pki_types::ServerName,
    server::{Acceptor, NoServerSessionStorage},
    sign::{CertifiedKey, Signer, SigningKey, SingleCertAndKey},
    version::TLS13,
    ClientConfig, ClientConnection, RootCertStore, ServerConfig, SignatureAlgorithm,
    SignatureScheme, StreamOwned,
};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    sync::Semaphore,
};
use tokio_rustls::{server::TlsStream, LazyConfigAcceptor};

use crate::{
    channel::{self, Socket, EXCHANGE_TIMEOUT},
    Binding, DeviceKey, Purpose,
};

const SCHEME: SignatureScheme = SignatureScheme::ECDSA_NISTP256_SHA256;
const MAX_HANDSHAKES: usize = 16;

type Stream = StreamOwned<ClientConnection, Socket>;

#[derive(Clone)]
pub struct Endpoint {
    route: Binding,
    device: Arc<DeviceKey>,
    signer: SocketAddr,
    name: ServerName<'static>,
    config: Arc<ClientConfig>,
    slots: Arc<Semaphore>,
    signing_failed: Arc<AtomicBool>,
}

impl Endpoint {
    /// Resolve the signer through trusted configuration independently of
    /// the relay. Its channel certificate must chain to these roots.
    pub fn new(
        route: Binding,
        device: Arc<DeviceKey>,
        signer: SocketAddr,
        name: ServerName<'static>,
        roots: RootCertStore,
    ) -> io::Result<Self> {
        if device.public_key() != route.public_key || roots.is_empty() || route.hostname.len() > 253
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut config = ClientConfig::builder_with_provider(Arc::new(default_provider()))
            .with_protocol_versions(&[&TLS13])
            .map_err(io::Error::other)?
            .with_root_certificates(roots)
            .with_no_client_auth();
        config.alpn_protocols = vec![channel::PROTOCOL.to_vec()];
        config.resumption = Resumption::disabled();
        Ok(Self {
            route,
            device,
            signer,
            name,
            config: Arc::new(config),
            slots: Arc::new(Semaphore::new(MAX_HANDSHAKES)),
            signing_failed: Arc::default(),
        })
    }

    pub fn hostname(&self) -> &str {
        &self.route.hostname
    }

    /// Only actual signing exchanges change this diagnostic. An unrelated
    /// client error must neither trip the warning nor signal recovery.
    pub fn signing_failed(&self) -> bool {
        self.signing_failed.load(Ordering::Relaxed)
    }

    /// Consumes an already routed byte stream. No local listener is opened.
    pub async fn accept<IO>(&self, io: IO) -> io::Result<TlsStream<IO>>
    where
        IO: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        let deadline = Instant::now() + EXCHANGE_TIMEOUT;
        let slot = self
            .slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| io::ErrorKind::WouldBlock)?;
        tokio::time::timeout(EXCHANGE_TIMEOUT, async {
            let start = LazyConfigAcceptor::new(Acceptor::default(), io).await?;
            let hello = start.client_hello();
            if hello.server_name() != Some(self.hostname())
                || !hello.signature_schemes().contains(&SCHEME)
                || hello
                    .alpn()
                    .is_some_and(|mut protocols| !protocols.any(|p| p == b"http/1.1"))
            {
                return Err(io::ErrorKind::InvalidData.into());
            }

            // rustls invokes Signer synchronously as it processes the first
            // ClientHello. Bound that work even if the caller cancels.
            let endpoint = self.clone();
            let (accept, _slot) = tokio::task::spawn_blocking(move || {
                let failed = endpoint.signing_failed.clone();
                let (config, signed) = endpoint.prepare(deadline).inspect_err(|_| {
                    failed.store(true, Ordering::Relaxed);
                })?;
                let accept = capture::scoped(|| start.into_stream(config));
                // A retry flight could otherwise call a blocking signer later,
                // outside the bounded worker and the capture scope.
                if !signed.load(Ordering::Relaxed) {
                    return Err(io::Error::other("MCP handshake signing failed"));
                }
                Ok((accept, slot))
            })
            .await
            .map_err(io::Error::other)??;
            accept.await
        })
        .await
        .map_err(|_| io::ErrorKind::TimedOut)?
    }

    fn prepare(self, deadline: Instant) -> io::Result<(Arc<ServerConfig>, Arc<AtomicBool>)> {
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .ok_or(io::ErrorKind::TimedOut)?;
        let socket = Socket::new(
            TcpStream::connect_timeout(&self.signer, remaining)?,
            deadline,
        )?;
        let mut conn = ClientConnection::new(self.config, self.name).map_err(io::Error::other)?;
        let mut socket = socket;
        conn.complete_io(&mut socket)?;
        if conn.alpn_protocol() != Some(channel::PROTOCOL) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut stream = Stream::new(conn, socket);
        channel::send(&mut stream, &serde_json::to_vec(&self.route)?)?;
        let chain = channel::unpack_chain(&channel::receive(&mut stream, channel::MAX_CHAIN)?)?;
        let signed = Arc::new(AtomicBool::new(false));
        let key = RemoteKey {
            exchange: Arc::new(Mutex::new(Some(Exchange {
                stream,
                signing_failed: self.signing_failed,
                device: self.device,
                route: self.route,
            }))),
            signed: signed.clone(),
        };
        let certified = CertifiedKey::new(chain, Arc::new(key));
        let mut provider = default_provider();
        provider.cipher_suites = vec![capture::suite()];
        provider.kx_groups = vec![X25519];
        let mut config = ServerConfig::builder_with_provider(Arc::new(provider))
            .with_protocol_versions(&[&TLS13])
            .map_err(io::Error::other)?
            .with_no_client_auth()
            .with_cert_resolver(Arc::new(SingleCertAndKey::from(certified)));
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        config.session_storage = Arc::new(NoServerSessionStorage {});
        config.send_tls13_tickets = 0;
        config.max_early_data_size = 0;
        config.cert_compressors.clear();
        Ok((Arc::new(config), signed))
    }
}

struct Exchange {
    stream: Stream,
    signing_failed: Arc<AtomicBool>,
    device: Arc<DeviceKey>,
    route: Binding,
}

impl Exchange {
    fn sign(mut self, message: &[u8]) -> io::Result<Vec<u8>> {
        let transcript = capture::take().ok_or(io::ErrorKind::InvalidData)?;
        let transcript_sha256 = channel::transcript_hash(&transcript);
        if message != channel::server_message(transcript_sha256) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let signature = self.request_signature(transcript, transcript_sha256);
        self.signing_failed
            .store(signature.is_err(), Ordering::Relaxed);
        signature
    }

    fn request_signature(
        &mut self,
        transcript: Vec<u8>,
        transcript_sha256: [u8; 32],
    ) -> io::Result<Vec<u8>> {
        channel::send(&mut self.stream, &transcript)?;
        let mut nonce = [0; 32];
        self.stream.read_exact(&mut nonce)?;
        let proof = self.device.prove(
            nonce,
            Purpose::Tls {
                route: &self.route,
                transcript_sha256,
            },
        );
        self.stream.write_all(&proof)?;
        self.stream.flush()?;
        channel::receive(&mut self.stream, 80)
    }
}

#[derive(Clone)]
struct RemoteKey {
    exchange: Arc<Mutex<Option<Exchange>>>,
    signed: Arc<AtomicBool>,
}

impl fmt::Debug for RemoteKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("MCP remote signer")
    }
}

impl SigningKey for RemoteKey {
    fn choose_scheme(&self, offered: &[SignatureScheme]) -> Option<Box<dyn Signer>> {
        offered
            .contains(&SCHEME)
            .then(|| Box::new(self.clone()) as Box<dyn Signer>)
    }

    fn algorithm(&self) -> SignatureAlgorithm {
        SignatureAlgorithm::ECDSA
    }
}

impl Signer for RemoteKey {
    fn sign(&self, message: &[u8]) -> Result<Vec<u8>, rustls::Error> {
        let refused = || rustls::Error::General("MCP certificate authorization failed".into());
        let exchange = self
            .exchange
            .lock()
            .map_err(|_| refused())?
            .take()
            .ok_or_else(refused)?;
        let signature = exchange.sign(message).map_err(|_| refused())?;
        self.signed.store(true, Ordering::Relaxed);
        Ok(signature)
    }

    fn scheme(&self) -> SignatureScheme {
        SCHEME
    }
}
