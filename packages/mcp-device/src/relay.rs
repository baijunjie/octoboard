//! WSS transport shared by the device and the authority. A connection is
//! never retargeted by the peer. Keep control secrets out of error messages.

use std::{io, sync::Arc, time::Duration};

use futures_util::{SinkExt, StreamExt};
use ring::rand::{SecureRandom, SystemRandom};
use rustls::{
    crypto::ring::default_provider, pki_types::ServerName, version::TLS13, ClientConfig,
    RootCertStore,
};
use tokio::{
    net::TcpStream,
    time::{sleep_until, timeout, Instant},
};
use tokio_rustls::{client::TlsStream, TlsConnector};
use tokio_tungstenite::{
    client_async_with_config,
    tungstenite::{client::IntoClientRequest, protocol::WebSocketConfig, Message},
    WebSocketStream,
};

pub const CHUNK: usize = 16 * 1024;
pub const HEADER: usize = 33;
pub const MAX_CONTROL: usize = 2048;
pub const SETUP: Duration = Duration::from_secs(15);
const KEEP_ALIVE: Duration = Duration::from_secs(30);

#[derive(Clone)]
pub struct Relay {
    origin: String,
    host: String,
    port: u16,
    config: Arc<ClientConfig>,
}

pub struct Link {
    socket: WebSocketStream<TlsStream<TcpStream>>,
    ping: Instant,
    waiting: Option<Vec<u8>>,
}

pub enum Packet {
    Text(String),
    Binary(Vec<u8>),
}

fn offline<T>(_: T) -> io::Error {
    io::ErrorKind::ConnectionAborted.into()
}

pub fn id_valid(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

pub fn valid_secret(secret: &str) -> bool {
    secret.len() == 64
        && secret
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

impl Relay {
    pub fn new(origin: &str, roots: RootCertStore) -> io::Result<Self> {
        let url = url::Url::parse(origin).map_err(|_| io::ErrorKind::InvalidInput)?;
        if url.scheme() != "wss" || url.origin().ascii_serialization() != origin || roots.is_empty()
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let host = url
            .domain()
            .filter(|host| !host.ends_with('.'))
            .ok_or(io::ErrorKind::InvalidInput)?
            .to_owned();
        let port = url.port().unwrap_or(443);
        let config = ClientConfig::builder_with_provider(Arc::new(default_provider()))
            .with_protocol_versions(&[&TLS13])
            .map_err(offline)?
            .with_root_certificates(roots)
            .with_no_client_auth();
        Ok(Self {
            origin: origin.to_owned(),
            host,
            port,
            config: Arc::new(config),
        })
    }

    pub async fn authority(&self, secret: &str) -> io::Result<Link> {
        if !valid_secret(secret) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        self.connect("authority", Some(secret)).await
    }

    pub(crate) async fn device(&self, label: &str) -> io::Result<Link> {
        if !id_valid(label) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        self.connect(&format!("device/{label}"), None).await
    }

    async fn connect(&self, path: &str, secret: Option<&str>) -> io::Result<Link> {
        timeout(SETUP, async {
            let name = ServerName::try_from(self.host.clone()).map_err(offline)?;
            let tcp = TcpStream::connect((self.host.as_str(), self.port)).await?;
            tcp.set_nodelay(true)?;
            let tls = TlsConnector::from(self.config.clone())
                .connect(name, tcp)
                .await?;
            let mut request = format!("{}/v1/{}", self.origin, path)
                .into_client_request()
                .map_err(offline)?;
            if let Some(secret) = secret {
                let mut header = tokio_tungstenite::tungstenite::http::HeaderValue::from_str(
                    &format!("Bearer {secret}"),
                )
                .map_err(offline)?;
                header.set_sensitive(true);
                request.headers_mut().insert("Authorization", header);
            }
            let config = WebSocketConfig {
                max_message_size: Some(CHUNK + HEADER),
                max_frame_size: Some(CHUNK + HEADER),
                write_buffer_size: 0,
                max_write_buffer_size: CHUNK * 2,
                ..Default::default()
            };
            let (socket, response) = client_async_with_config(request, tls, Some(config))
                .await
                .map_err(offline)?;
            if response.headers().contains_key("sec-websocket-extensions")
                || response.headers().contains_key("sec-websocket-protocol")
            {
                return Err(io::ErrorKind::InvalidData.into());
            }
            Ok(Link {
                socket,
                ping: Instant::now() + KEEP_ALIVE,
                waiting: None,
            })
        })
        .await
        .map_err(|_| io::ErrorKind::TimedOut)?
    }
}

impl Link {
    async fn write(&mut self, msg: Message) -> io::Result<()> {
        timeout(SETUP, self.socket.send(msg))
            .await
            .map_err(offline)?
            .map_err(offline)
    }

    pub async fn send(&mut self, packet: Packet) -> io::Result<()> {
        match packet {
            Packet::Binary(data) if data.len() <= CHUNK + HEADER => {
                self.write(Message::Binary(data)).await
            }
            Packet::Text(text) if text.len() <= MAX_CONTROL => {
                self.write(Message::Text(text)).await
            }
            _ => Err(io::ErrorKind::InvalidInput.into()),
        }
    }

    pub async fn receive(&mut self) -> io::Result<Packet> {
        loop {
            let message = tokio::select! {
                biased;
                _ = sleep_until(self.ping) => {
                    if self.waiting.is_some() {
                        return Err(io::ErrorKind::TimedOut.into());
                    }
                    let mut token = vec![0; 8];
                    SystemRandom::new().fill(&mut token).map_err(offline)?;
                    self.ping = Instant::now() + KEEP_ALIVE;
                    self.waiting = Some(token.clone());
                    self.write(Message::Ping(token)).await?;
                    continue;
                }
                result = self.socket.next() => result.ok_or(io::ErrorKind::UnexpectedEof)?.map_err(offline)?,
            };
            match message {
                Message::Text(text) if text.len() <= MAX_CONTROL => return Ok(Packet::Text(text)),
                Message::Binary(bytes) => return Ok(Packet::Binary(bytes)),
                Message::Pong(value) => {
                    if self.waiting.as_ref() == Some(&value) {
                        self.waiting = None;
                    }
                }
                Message::Ping(_) => timeout(SETUP, self.socket.flush())
                    .await
                    .map_err(offline)?
                    .map_err(offline)?,
                Message::Close(Some(frame)) => {
                    return Err(match u16::from(frame.code) {
                        4001 => io::ErrorKind::AlreadyExists,
                        4003 => io::ErrorKind::PermissionDenied,
                        _ => io::ErrorKind::ConnectionAborted,
                    }
                    .into())
                }
                Message::Close(None) => return Err(io::ErrorKind::ConnectionAborted.into()),
                _ => return Err(io::ErrorKind::InvalidData.into()),
            }
        }
    }
}

#[derive(Default)]
pub struct Backoff(u32);

impl Backoff {
    pub fn delay(&mut self) -> Duration {
        let ceiling = (1_u64 << self.0).min(60) * 1000;
        self.0 = (self.0 + 1).min(6);
        let mut bytes = [0; 4];
        let jitter = if SystemRandom::new().fill(&mut bytes).is_ok() {
            u64::from(u32::from_be_bytes(bytes)) % (ceiling / 2 + 1)
        } else {
            ceiling / 2
        };
        Duration::from_millis(ceiling / 2 + jitter)
    }
}

#[cfg(test)]
pub(crate) mod test_support;
#[cfg(test)]
mod tests;
