mod transcript;

use std::{
    future::Future,
    io::{self, Read, Write},
    net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpStream},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use octoboard_mcp_device::{
    channel::{self, Socket, EXCHANGE_TIMEOUT, PROTOCOL},
    tls::Endpoint,
    Binding, DeviceKey, Purpose,
};
use rcgen::{BasicConstraints, CertificateParams, DnType, IsCa, Issuer, KeyPair, KeyUsagePurpose};
use rustls::{
    client::Resumption,
    pki_types::{CertificateDer, PrivatePkcs8KeyDer, ServerName, UnixTime},
    ClientConfig, ClientConnection,
};
use tempfile::TempDir;
use time::OffsetDateTime;
use tokio::{
    io::{duplex, AsyncReadExt, AsyncWriteExt, DuplexStream},
    net::TcpListener,
    sync::mpsc,
    task::JoinHandle,
};
use tokio_rustls::{client::TlsStream, TlsConnector};

use super::{
    default_provider, Credentials, RootCertStore, Setup, Signer, StreamOwned, TimeProvider, TLS13,
};
use crate::{Error, Operator, Result, Verifier};

const ZONE: &str = "secure.mcp.example.test";
const CONTROL: &str = "signer.example.test";
const HTTP1: &[u8] = b"http/1.1";
const LOOPBACK: SocketAddr = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0));

async fn within<F: Future>(operation: F) -> F::Output {
    tokio::time::timeout(EXCHANGE_TIMEOUT + Duration::from_secs(5), operation)
        .await
        .expect("local TLS exchange stalled")
}

struct Ca {
    issuer: Issuer<'static, KeyPair>,
    root: CertificateDer<'static>,
}

impl Ca {
    fn new(name: &str) -> Self {
        let mut params = CertificateParams::default();
        params.distinguished_name.push(DnType::CommonName, name);
        params.key_usages = vec![KeyUsagePurpose::KeyCertSign];
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        let key = KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).unwrap();
        let root = params.self_signed(&key).unwrap().der().clone();
        Self {
            issuer: Issuer::new(params, key),
            root,
        }
    }

    fn intermediate(&self, end: u64) -> Self {
        let mut params = CertificateParams::default();
        params
            .distinguished_name
            .push(DnType::CommonName, "Short-lived MCP intermediate");
        params.not_after = OffsetDateTime::from_unix_timestamp(end.try_into().unwrap()).unwrap();
        params.key_usages = vec![KeyUsagePurpose::KeyCertSign];
        params.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
        let key = KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).unwrap();
        let certificate = params.signed_by(&key, &self.issuer).unwrap().der().clone();
        Self {
            issuer: Issuer::new(params, key),
            root: certificate,
        }
    }

    fn roots(&self) -> RootCertStore {
        let mut roots = RootCertStore::empty();
        roots.add(self.root.clone()).unwrap();
        roots
    }

    fn leaf(&self, names: Vec<String>, end: u64) -> Credentials {
        let mut params = CertificateParams::new(names).unwrap();
        params.not_after = OffsetDateTime::from_unix_timestamp(end.try_into().unwrap()).unwrap();
        let key = KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).unwrap();
        let cert = params.signed_by(&key, &self.issuer).unwrap();
        Credentials::new(
            vec![cert.der().clone()],
            PrivatePkcs8KeyDer::from(key.serialize_der()).into(),
        )
    }

    fn wildcard(&self, end: u64) -> Credentials {
        self.leaf(vec![format!("*.{ZONE}")], end)
    }
}

#[derive(Debug)]
struct Clock(AtomicU64);

impl TimeProvider for Clock {
    fn current_time(&self) -> Option<UnixTime> {
        Some(UnixTime::since_unix_epoch(Duration::from_secs(
            self.0.load(Ordering::Relaxed),
        )))
    }
}

struct Device {
    key: Arc<DeviceKey>,
    route: Binding,
}

fn enroll(directory: &TempDir, operator: &mut Operator, name: &str) -> Device {
    let path = directory.path().join(name);
    let key = Arc::new(DeviceKey::create(&path).unwrap());
    let approval = operator.approve_enrollment(key.public_key()).unwrap();
    let proof = key.prove(approval.nonce(), Purpose::Enroll { zone: ZONE });
    let route = operator.complete(approval, &proof).unwrap();
    Device { key, route }
}

struct Fixture {
    _directory: TempDir,
    external: Ca,
    control: Ca,
    first: Device,
    second: Device,
    signer: Arc<Signer>,
    clock: Arc<Clock>,
    initial_end: u64,
}

impl Fixture {
    fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("devices.sqlite");
        let mut operator = Operator::create(&database, ZONE).unwrap();
        let first = enroll(&directory, &mut operator, "first.key");
        let second = enroll(&directory, &mut operator, "second.key");
        let external = Ca::new("MCP wildcard CA");
        let control = Ca::new("MCP control CA");
        let now = UnixTime::now().as_secs();
        let initial_end = now + 24 * 60 * 60;
        let clock = Arc::new(Clock(AtomicU64::new(now)));
        let signer = Signer::with_clock(
            Verifier::open(&database, ZONE).unwrap(),
            control.leaf(vec![CONTROL.to_owned()], initial_end),
            external.wildcard(initial_end),
            external.roots(),
            clock.clone(),
        )
        .unwrap();
        Self {
            _directory: directory,
            external,
            control,
            first,
            second,
            signer: Arc::new(signer),
            clock,
            initial_end,
        }
    }

    fn endpoint(&self, device: &Device, address: SocketAddr) -> Endpoint {
        Endpoint::new(
            device.route.clone(),
            device.key.clone(),
            address,
            server_name(CONTROL),
            self.control.roots(),
        )
        .unwrap()
    }
}

struct Listener {
    address: SocketAddr,
    task: JoinHandle<()>,
    results: mpsc::UnboundedReceiver<(SocketAddr, Result<()>)>,
}

impl Listener {
    async fn start(
        address: SocketAddr,
        serve: impl Fn(TcpStream) -> Result<()> + Send + Sync + 'static,
    ) -> Self {
        let listener = TcpListener::bind(address).await.unwrap();
        let address = listener.local_addr().unwrap();
        let (out, results) = mpsc::unbounded_channel();
        let serve = Arc::new(serve);
        let task = tokio::spawn(async move {
            while let Ok((socket, peer)) = listener.accept().await {
                let serve = serve.clone();
                let out = out.clone();
                tokio::task::spawn_blocking(move || {
                    let socket = socket.into_std().unwrap();
                    socket.set_nonblocking(false).unwrap();
                    let result = serve(socket);
                    let _ = out.send((peer, result));
                });
            }
        });
        Self {
            address,
            task,
            results,
        }
    }

    async fn signer(signer: Arc<Signer>, address: SocketAddr) -> Self {
        Self::start(address, move |socket| signer.serve(socket)).await
    }

    async fn successful(&mut self) {
        within(async {
            while let Some((_, result)) = self.results.recv().await {
                if result.is_ok() {
                    return;
                }
            }
            panic!("signer stopped");
        })
        .await;
    }

    async fn for_peer(&mut self, address: SocketAddr) -> Result<()> {
        within(async {
            while let Some((peer, result)) = self.results.recv().await {
                if peer == address {
                    return result;
                }
            }
            panic!("signer stopped");
        })
        .await
    }

    async fn stop(mut self) {
        self.task.abort();
        assert!((&mut self.task).await.unwrap_err().is_cancelled());
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn server_name(name: &str) -> ServerName<'static> {
    ServerName::try_from(name.to_owned()).unwrap()
}

fn client_config(roots: RootCertStore, alpn: &[&[u8]], sni: bool) -> Arc<ClientConfig> {
    let mut cfg = ClientConfig::builder_with_provider(Arc::new(default_provider()))
        .with_protocol_versions(&[&TLS13])
        .unwrap()
        .with_root_certificates(roots)
        .with_no_client_auth();
    cfg.alpn_protocols = alpn.iter().map(|p| p.to_vec()).collect();
    cfg.enable_sni = sni;
    cfg.resumption = Resumption::disabled();
    Arc::new(cfg)
}

type Client = TlsStream<DuplexStream>;
type Server = tokio_rustls::server::TlsStream<DuplexStream>;

async fn negotiate(
    endpoint: &Endpoint,
    host: &str,
    config: Arc<ClientConfig>,
) -> (io::Result<Client>, io::Result<Server>) {
    let (client, server) = duplex(64 * 1024);
    let connector = TlsConnector::from(config);
    within(async {
        tokio::join!(
            connector.connect(server_name(host), client),
            endpoint.accept(server)
        )
    })
    .await
}

async fn http(client: &mut Client, server: &mut Server) {
    const REQUEST: &[u8] = b"GET /mcp HTTP/1.1\r\nHost: device.test\r\n\r\n";
    const RESPONSE: &[u8] = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nOK";
    within(async {
        tokio::join!(
            async {
                client.write_all(REQUEST).await.unwrap();
                client.flush().await.unwrap();
                let mut response = vec![0; RESPONSE.len()];
                client.read_exact(&mut response).await.unwrap();
                assert_eq!(response, RESPONSE);
            },
            async {
                let mut request = vec![0; REQUEST.len()];
                server.read_exact(&mut request).await.unwrap();
                assert_eq!(request, REQUEST);
                server.write_all(RESPONSE).await.unwrap();
                server.flush().await.unwrap();
            }
        );
    })
    .await;
}

fn open_control(
    address: SocketAddr,
    roots: RootCertStore,
) -> (SocketAddr, StreamOwned<ClientConnection, Socket>) {
    let tcp = TcpStream::connect_timeout(&address, EXCHANGE_TIMEOUT).unwrap();
    let peer = tcp.local_addr().unwrap();
    let mut socket = Socket::new(tcp, Instant::now() + EXCHANGE_TIMEOUT).unwrap();
    let mut tls = ClientConnection::new(
        client_config(roots, &[PROTOCOL], true),
        server_name(CONTROL),
    )
    .unwrap();
    tls.complete_io(&mut socket).unwrap();
    assert_eq!(tls.alpn_protocol(), Some(PROTOCOL));
    (peer, StreamOwned::new(tls, socket))
}

#[tokio::test]
async fn two_verified_hosts_sign_once_per_connection_and_keep_http_alive_without_the_signer() {
    let fixture = Fixture::new();
    let mut signer = Listener::signer(fixture.signer.clone(), LOOPBACK).await;
    let address = signer.address;
    let a = fixture.endpoint(&fixture.first, address);
    let b = fixture.endpoint(&fixture.second, address);
    assert!(!a.signing_failed());
    assert!(!b.signing_failed());
    let cfg = client_config(fixture.external.roots(), &[b"h2", HTTP1], true);
    let (left, right) = tokio::join!(
        negotiate(&a, a.hostname(), cfg.clone()),
        negotiate(&b, b.hostname(), cfg.clone())
    );
    let (mut a_client, mut a_server) = (left.0.unwrap(), left.1.unwrap());
    let (mut b_client, mut b_server) = (right.0.unwrap(), right.1.unwrap());
    for stream in [&a_client, &b_client] {
        assert_eq!(stream.get_ref().1.alpn_protocol(), Some(HTTP1));
        assert_eq!(
            stream.get_ref().1.protocol_version(),
            Some(rustls::ProtocolVersion::TLSv1_3)
        );
    }
    signer.successful().await;
    signer.successful().await;
    http(&mut a_client, &mut a_server).await;
    http(&mut b_client, &mut b_server).await;
    signer.stop().await;
    http(&mut a_client, &mut a_server).await;
    http(&mut b_client, &mut b_server).await;

    let (client, server) = negotiate(&a, a.hostname(), cfg.clone()).await;
    assert!(client.is_err());
    assert_eq!(
        server.err().unwrap().kind(),
        io::ErrorKind::ConnectionRefused
    );
    assert!(a.signing_failed());
    assert!(!b.signing_failed());

    let (client, server) = negotiate(&a, b.hostname(), cfg.clone()).await;
    assert!(client.is_err());
    assert_eq!(server.err().unwrap().kind(), io::ErrorKind::InvalidData);
    assert!(a.signing_failed());
    assert!(!b.signing_failed());

    let mut signer = Listener::signer(fixture.signer.clone(), address).await;
    let (client, server) = negotiate(&a, a.hostname(), cfg).await;
    http(&mut client.unwrap(), &mut server.unwrap()).await;
    signer.successful().await;
    assert!(!a.signing_failed());
    assert!(!b.signing_failed());
    signer.stop().await;
}

#[tokio::test]
async fn the_endpoint_refuses_both_swaps_missing_sni_and_h2_only_before_http() {
    let fixture = Fixture::new();
    let a = fixture.endpoint(&fixture.first, LOOPBACK);
    let b = fixture.endpoint(&fixture.second, LOOPBACK);
    for (endpoint, host, alpn, sni) in [
        (&a, b.hostname(), HTTP1, true),
        (&b, a.hostname(), HTTP1, true),
        (&a, a.hostname(), HTTP1, false),
        (&a, a.hostname(), &b"h2"[..], true),
    ] {
        let cfg = client_config(fixture.external.roots(), &[alpn], sni);
        let (client, server) = negotiate(endpoint, host, cfg).await;
        assert!(client.is_err());
        assert_eq!(server.err().unwrap().kind(), io::ErrorKind::InvalidData);
        assert!(!endpoint.signing_failed());
    }
}

#[tokio::test]
async fn a_wildcard_issuer_is_not_a_valid_signer_channel_root() {
    let fixture = Fixture::new();
    let signer = Listener::signer(fixture.signer.clone(), LOOPBACK).await;
    assert!(matches!(
        Endpoint::new(fixture.first.route.clone(), fixture.second.key.clone(), signer.address, server_name(CONTROL), fixture.control.roots()),
        Err(error) if error.kind() == io::ErrorKind::InvalidInput
    ));
    let endpoint = Endpoint::new(
        fixture.first.route.clone(),
        fixture.first.key.clone(),
        signer.address,
        server_name(CONTROL),
        fixture.external.roots(),
    )
    .unwrap();
    let (client, server) = negotiate(
        &endpoint,
        endpoint.hostname(),
        client_config(fixture.external.roots(), &[HTTP1], true),
    )
    .await;
    assert!(client.is_err());
    let error = server.err().unwrap();
    assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    assert!(matches!(
        error
            .get_ref()
            .and_then(|source| source.downcast_ref::<rustls::Error>()),
        Some(rustls::Error::InvalidCertificate(
            rustls::CertificateError::UnknownIssuer
        ))
    ));
    signer.stop().await;
}

#[tokio::test]
async fn invalid_rotations_leave_the_previous_chain_live_and_expiry_blocks_new_handshakes() {
    let fixture = Fixture::new();
    let mut signer = Listener::signer(fixture.signer.clone(), LOOPBACK).await;
    let initial = fixture.signer.active.read().unwrap().chain()[0].clone();
    let a = fixture.endpoint(&fixture.first, signer.address);
    let end = fixture.initial_end;
    let ca = Ca::new("Untrusted fixture CA");
    for invalid in [
        ca.wildcard(end),
        fixture.external.leaf(
            vec![format!("*.{ZONE}"), "alternate.example.test".to_owned()],
            end,
        ),
        Credentials::new(
            fixture.external.wildcard(end).chain,
            fixture.external.wildcard(end).key,
        ),
        fixture.external.leaf(vec![format!("specific.{ZONE}")], end),
    ] {
        assert!(matches!(
            fixture.signer.rotate(invalid),
            Err(Error::Configuration)
        ));
        assert_eq!(fixture.signer.active.read().unwrap().chain()[0], initial);
    }
    let cfg = client_config(fixture.external.roots(), &[HTTP1], true);
    let (client, server) = negotiate(&a, a.hostname(), cfg.clone()).await;
    let (mut client, mut server) = (client.unwrap(), server.unwrap());
    assert_eq!(client.get_ref().1.peer_certificates().unwrap()[0], initial);
    signer.successful().await;

    fixture.clock.0.store(end, Ordering::Relaxed);
    let (new_client, new_server) = negotiate(&a, a.hostname(), cfg.clone()).await;
    assert!(new_client.is_err());
    assert_eq!(
        new_server.err().unwrap().kind(),
        io::ErrorKind::UnexpectedEof
    );
    http(&mut client, &mut server).await;
    assert!(matches!(
        fixture.signer.rotate(fixture.external.wildcard(end)),
        Err(Error::Expired)
    ));

    let renewed = fixture.external.wildcard(end + 24 * 60 * 60);
    let replacement = renewed.chain[0].clone();
    fixture.signer.rotate(renewed).unwrap();
    for device in [&fixture.first, &fixture.second] {
        let endpoint = fixture.endpoint(device, signer.address);
        let (client, server) = negotiate(&endpoint, endpoint.hostname(), cfg.clone()).await;
        let (mut client, mut server) = (client.unwrap(), server.unwrap());
        assert_eq!(
            client.get_ref().1.peer_certificates().unwrap()[0],
            replacement
        );
        http(&mut client, &mut server).await;
        signer.successful().await;
    }
    signer.stop().await;
}

#[test]
fn renewal_uses_the_earliest_chain_expiry_and_refuses_invalid_setup_or_credentials() {
    let fixture = Fixture::new();
    let now = UnixTime::now();
    let day = time::Duration::DAY.unsigned_abs().as_secs();
    let distant = now.as_secs() + 60 * day;
    let near = now.as_secs() + 5 * day;
    let expired = now.as_secs() - day;
    let registry =
        || Verifier::open(&fixture._directory.path().join("devices.sqlite"), ZONE).unwrap();
    let channel = || fixture.control.leaf(vec![CONTROL.to_owned()], distant);
    let setup = Setup::new(registry(), channel(), fixture.external.roots()).unwrap();

    assert!(setup.renewal_due(None, now).unwrap());
    assert!(setup
        .renewal_due(Some(fixture.external.wildcard(expired)), now)
        .unwrap());
    assert!(!setup
        .renewal_due(Some(fixture.external.wildcard(distant)), now)
        .unwrap());
    let intermediate = fixture.external.intermediate(near);
    let mut chain = intermediate.wildcard(distant);
    chain.chain.push(intermediate.root);
    assert!(setup.renewal_due(Some(chain), now).unwrap());

    let untrusted = Ca::new("Unknown renewal issuer");
    for invalid in [
        untrusted.wildcard(near),
        untrusted.wildcard(expired),
        fixture.external.leaf(vec![format!("wrong.{ZONE}")], near),
        fixture
            .external
            .leaf(vec![format!("wrong.{ZONE}")], expired),
        fixture.external.leaf(
            vec![format!("*.{ZONE}"), "alternate.example.test".to_owned()],
            expired,
        ),
        Credentials::new(
            fixture.external.wildcard(near).chain,
            fixture.external.wildcard(near).key,
        ),
    ] {
        assert!(matches!(
            setup.renewal_due(Some(invalid), now),
            Err(Error::Configuration)
        ));
    }
    assert!(matches!(
        Setup::new(registry(), channel(), RootCertStore::empty()),
        Err(Error::Configuration)
    ));
    let invalid_control = Credentials::new(channel().chain, channel().key);
    assert!(matches!(
        Setup::new(registry(), invalid_control, fixture.external.roots()),
        Err(Error::Configuration)
    ));
    assert!(matches!(
        Credentials::from_pem(b"broken pem"),
        Err(Error::Configuration)
    ));
}
