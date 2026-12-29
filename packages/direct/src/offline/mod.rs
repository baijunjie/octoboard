//! Local introductions for previously paired clients. Discovery is untrusted.
//! A signed TLS pin protects the room and both signed offers on the LAN.
use crate::{lan::Subnet, tls, wire, Error, Grant, Mailbox, Result};
use futures_util::future::BoxFuture;
use std::{future::Future, net::SocketAddr, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::timeout,
};
use tokio_rustls::{TlsConnector, TlsStream};

#[cfg(not(target_os = "ios"))]
mod desktop;
#[cfg(not(target_os = "ios"))]
pub use desktop::Listener;
#[cfg(target_os = "ios")]
#[allow(unsafe_code)]
mod ios;

fn name(computer: [u8; 32]) -> String {
    let tag = wire::hash(&computer);
    format!(
        "ob-{:032x}",
        u128::from_be_bytes(tag[..16].try_into().expect("16 bytes"))
    )
}

fn binding(pin: &[u8; 32]) -> Vec<u8> {
    [b"Octoboard Direct local TLS v1\0".as_slice(), pin].concat()
}

const LOCAL_TIMEOUT: Duration = Duration::from_secs(4);

pub(crate) async fn local_first<T>(
    local: impl Future<Output = Result<T>>,
    public: impl Future<Output = Result<T>>,
) -> Result<T> {
    // Polling the service dial can spend a matched-client slot even if
    // the local path subsequently succeeds.
    let local_error = match timeout(LOCAL_TIMEOUT, local).await {
        Ok(Ok(value)) => return Ok(value),
        Ok(Err(error)) => error,
        Err(_) => Error::TimedOut,
    };
    public.await.map_err(|e| failure(local_error, e))
}

// An unverified DNS-SD result cannot establish a mismatch. Only failures
// inside the authenticated mailbox can take precedence over reachability.
fn failure(local: Error, public: Error) -> Error {
    if matches!(
        local,
        Error::PinMismatch
            | Error::TlsMismatch
            | Error::Identity
            | Error::InvalidProof
            | Error::Incompatible
    ) && matches!(
        public,
        Error::Discovery
            | Error::TimedOut
            | Error::Unreachable
            | Error::Closed
            | Error::Disabled
            | Error::Limit
    ) {
        local
    } else {
        public
    }
}

fn unavailable<T>(_: T) -> Error {
    Error::Discovery
}

#[cfg(test)]
tokio::task_local! {
    pub(crate) static TEST_ADDRESS: Option<SocketAddr>;
}

pub(crate) async fn connect(grant: &Grant) -> Result<Box<dyn Mailbox>> {
    #[cfg(not(target_os = "ios"))]
    use desktop::resolve;
    #[cfg(target_os = "ios")]
    use ios::resolve;
    let resolve = resolve(name(grant.computer));
    #[cfg(test)]
    let addresses = match TEST_ADDRESS.try_with(|addr| *addr) {
        Ok(addr) => addr.into_iter().collect(),
        Err(_) => resolve.await?,
    };
    #[cfg(not(test))]
    let addresses = resolve.await?;
    for addr in addresses.into_iter().take(8) {
        if let Ok(Ok(mail)) = timeout(Duration::from_secs(1), dial(addr, grant)).await {
            return Ok(mail);
        }
    }
    Err(Error::Discovery)
}

async fn check(addr: SocketAddr) -> Result<()> {
    wire::require(
        Subnet::discover(addr)
            .await
            .is_some_and(|s| s.accepts(addr)),
    )
}

async fn dial(addr: SocketAddr, grant: &Grant) -> Result<Box<dyn Mailbox>> {
    check(addr).await?;
    let socket = tokio::net::TcpSocket::new_v4().map_err(unavailable)?;
    socket2::SockRef::from(&socket)
        .set_ttl_v4(1)
        .map_err(unavailable)?;
    let mut tcp = socket.connect(addr).await.map_err(unavailable)?;
    let mut pin = [0; 32];
    let mut signature = [0; 64];
    tcp.read_exact(&mut pin).await.map_err(unavailable)?;
    tcp.read_exact(&mut signature).await.map_err(unavailable)?;
    wire::verify(grant.computer, &binding(&pin), &wire::encode(signature))?;
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_protocol_versions(&[&rustls::version::TLS13])
    .map_err(unavailable)?
    .dangerous()
    .with_custom_certificate_verifier(tls::Pin::new(pin))
    .with_no_client_auth();
    let mut stream = TlsConnector::from(Arc::new(config))
        .connect(tls::NAME.try_into().map_err(unavailable)?, tcp)
        .await
        .map_err(unavailable)?;
    stream.write_all(&grant.room).await.map_err(unavailable)?;
    Ok(Box::new(Local {
        stream: stream.into(),
        addr,
    }))
}

struct Local {
    stream: TlsStream<TcpStream>,
    addr: SocketAddr,
}

impl Mailbox for Local {
    fn local_peer(&self) -> Option<SocketAddr> {
        Some(self.addr)
    }
    fn supports_lan(&self) -> bool {
        true
    }
    fn send(&mut self, text: String) -> BoxFuture<'_, Result<()>> {
        Box::pin(async move {
            wire::require(text.len() <= 4096)?;
            self.stream
                .write_u16(text.len() as u16)
                .await
                .map_err(unavailable)?;
            self.stream
                .write_all(text.as_bytes())
                .await
                .map_err(unavailable)?;
            self.stream.flush().await.map_err(unavailable)
        })
    }
    fn receive(&mut self) -> BoxFuture<'_, Result<String>> {
        Box::pin(async move {
            let n = self.stream.read_u16().await.map_err(unavailable)?;
            wire::require((1..=4096).contains(&n))?;
            let mut buf = vec![0; usize::from(n)];
            self.stream
                .read_exact(&mut buf)
                .await
                .map_err(unavailable)?;
            String::from_utf8(buf).map_err(unavailable)
        })
    }
    fn complete(&mut self) -> BoxFuture<'_, Result<()>> {
        Box::pin(async { Ok(()) })
    }
}

#[cfg(test)]
mod tests;
