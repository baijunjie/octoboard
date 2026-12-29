use super::*;
use ed25519_dalek::Signer;
use futures_util::{stream::FuturesUnordered, StreamExt};
use mdns_sd::{IfKind, ServiceDaemon, ServiceEvent, ServiceInfo};
use std::net::Ipv4Addr;
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;
use zeroize::Zeroizing;

const SERVICE: &str = "_octoboard._tcp.local.";

struct Discovery(ServiceDaemon, Option<String>);

impl Discovery {
    async fn start() -> Result<Self> {
        tokio::task::spawn_blocking(|| {
            let interfaces: Vec<_> = if_addrs::get_if_addrs()
                .map_err(unavailable)?
                .iter()
                .filter_map(Subnet::interface)
                .map(|ip| IfKind::Addr(ip.into()))
                .collect();
            if interfaces.is_empty() {
                return Err(Error::Discovery);
            }
            let service = Self(ServiceDaemon::new().map_err(unavailable)?, None);
            service
                .0
                .disable_interface(IfKind::All)
                .map_err(unavailable)?;
            service
                .0
                .enable_interface(interfaces)
                .map_err(unavailable)?;
            Ok(service)
        })
        .await
        .map_err(unavailable)?
    }
}

impl Drop for Discovery {
    fn drop(&mut self) {
        if let Some(fullname) = &self.1 {
            let _ = self.0.unregister(fullname);
        }
        let _ = self.0.shutdown();
    }
}

pub(super) async fn resolve(instance: String) -> Result<Vec<SocketAddr>> {
    let discovery = Discovery::start().await?;
    let events = discovery.0.browse(SERVICE).map_err(unavailable)?;
    let wanted = format!("{instance}.{SERVICE}");
    while let Ok(event) = events.recv_async().await {
        if let ServiceEvent::ServiceResolved(info) = event {
            if info.get_fullname().eq_ignore_ascii_case(&wanted) {
                return Ok(info
                    .get_addresses_v4()
                    .into_iter()
                    .map(|ip| SocketAddr::from((ip, info.get_port())))
                    .collect());
            }
        }
    }
    Err(Error::Discovery)
}

type Incoming = ([u8; 32], Box<dyn Mailbox>);

/// One announcement per computer. Only the encrypted channel identifies a room.
pub struct Listener {
    _discovery: Option<Discovery>,
    socket: TcpListener,
    header: [u8; 96],
    tls: TlsAcceptor,
    pending: FuturesUnordered<BoxFuture<'static, Result<Incoming>>>,
}

impl Listener {
    pub async fn bind(private: Zeroizing<Vec<u8>>) -> Result<Self> {
        let (mut listener, instance) = Self::open(private, Ipv4Addr::UNSPECIFIED).await?;
        let port = listener.socket.local_addr().map_err(unavailable)?.port();
        let mut discovery = Discovery::start().await?;
        let info = ServiceInfo::new(
            SERVICE,
            &instance,
            &format!("{instance}.local."),
            "",
            port,
            None,
        )
        .map_err(unavailable)?
        .enable_addr_auto();
        discovery.1 = Some(info.get_fullname().to_owned());
        discovery.0.register(info).map_err(unavailable)?;
        listener._discovery = Some(discovery);
        Ok(listener)
    }

    #[cfg(test)]
    pub(crate) async fn test_bind(private: Zeroizing<Vec<u8>>) -> Result<(Self, SocketAddr)> {
        let (listener, _) = Self::open(private, Ipv4Addr::LOCALHOST).await?;
        let addr = listener.socket.local_addr().map_err(unavailable)?;
        Ok((listener, addr))
    }

    async fn open(private: Zeroizing<Vec<u8>>, bind: Ipv4Addr) -> Result<(Self, String)> {
        let identity = wire::Secret(private).signing()?;
        let instance = name(identity.verifying_key().to_bytes());
        let cert = tls::Certificate::generate()?;
        let tls = TlsAcceptor::from(Arc::new(cert.local_server()?));
        let pin = cert.fingerprint();
        let mut header = [0; 96];
        header[..32].copy_from_slice(&pin);
        header[32..].copy_from_slice(&identity.sign(&binding(&pin)).to_bytes());
        let socket = TcpListener::bind((bind, 0)).await.map_err(unavailable)?;
        socket.set_ttl(1).map_err(unavailable)?;
        Ok((
            Self {
                _discovery: None,
                socket,
                header,
                tls,
                pending: FuturesUnordered::new(),
            },
            instance,
        ))
    }

    pub async fn accept(&mut self) -> Result<Incoming> {
        loop {
            tokio::select! {
                Some(result) = self.pending.next(), if !self.pending.is_empty() => {
                    if let Ok(incoming) = result { return Ok(incoming); }
                }
                incoming = self.socket.accept(), if self.pending.len() < 8 => {
                    let (mut tcp,addr) = incoming.map_err(unavailable)?;
                    let header = self.header;
                    let tls = self.tls.clone();
                    self.pending.push(Box::pin(async move {
                        timeout(Duration::from_secs(2), async move {
                            check(addr).await?;
                            tcp.set_ttl(1).map_err(unavailable)?;
                            tcp.write_all(&header).await.map_err(unavailable)?;
                            let mut stream = tls.accept(tcp).await.map_err(unavailable)?;
                            let mut room = [0;32];
                            stream.read_exact(&mut room).await.map_err(unavailable)?;
                            let mail: Box<dyn Mailbox> = Box::new(Local { stream: stream.into(), addr });
                            Ok((room, mail))
                        }).await.map_err(unavailable)?
                    }));
                }
            }
        }
    }
}
