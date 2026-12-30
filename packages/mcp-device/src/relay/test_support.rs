use std::{future::Future, net::Ipv4Addr};

use rcgen::generate_simple_self_signed;
use rustls::{pki_types::PrivatePkcs8KeyDer, ServerConfig};
use tokio::{io::AsyncWriteExt, net::TcpListener};
use tokio_rustls::{server::TlsStream, TlsAcceptor};
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::handshake::server::{Request, Response},
};

use super::*;

const HEAD_PROBE: &[u8] = b"HEAD / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";

pub(crate) type Socket = WebSocketStream<TlsStream<TcpStream>>;

// This bounds a stalled fixture without making real time part of an assertion.
pub(crate) async fn within<F: Future>(operation: F) -> F::Output {
    timeout(SETUP + SETUP, operation)
        .await
        .expect("local WSS exchange stalled")
}

pub(crate) struct RelayPeer {
    pub(crate) roots: RootCertStore,
    pub(crate) origin: String,
    listener: TcpListener,
    server: TlsAcceptor,
}

impl RelayPeer {
    pub(crate) async fn at(name: &str) -> Self {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let origin = format!("wss://localhost:{}", listener.local_addr().unwrap().port());
        let ca = generate_simple_self_signed(vec![name.to_owned()]).unwrap();
        let certificate = ca.cert.der().clone();
        let key = PrivatePkcs8KeyDer::from(ca.signing_key.serialize_der());
        let mut roots = RootCertStore::empty();
        roots.add(certificate.clone()).unwrap();
        let server = ServerConfig::builder_with_provider(Arc::new(default_provider()))
            .with_protocol_versions(&[&TLS13])
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![certificate], key.into())
            .unwrap();
        Self {
            roots,
            origin,
            listener,
            server: Arc::new(server).into(),
        }
    }

    pub(crate) fn relay(&self) -> Relay {
        Relay::new(&self.origin, self.roots.clone()).unwrap()
    }

    pub(crate) async fn send_port_probe(&self) {
        let mut tcp = TcpStream::connect(self.listener.local_addr().unwrap())
            .await
            .unwrap();
        tcp.write_all(HEAD_PROBE).await.unwrap();
    }

    pub(crate) async fn tls(&self) -> io::Result<TlsStream<TcpStream>> {
        let mut buffer = [0; 1];
        loop {
            let (tcp, _) = self.listener.accept().await?;
            // The daemon's listener discovery sends a plaintext HEAD probe.
            // An accepted socket becomes a test peer only after a TLS handshake.
            let count = tcp.peek(&mut buffer).await?;
            if count != 0 && buffer[0] == 22 {
                return self.server.accept(tcp).await;
            }
        }
    }

    pub(crate) async fn accept(&self) -> (Socket, Request) {
        let tls = self.tls().await.unwrap();
        let mut request = None;
        #[expect(
            clippy::result_large_err,
            reason = "tungstenite fixes the callback's error type"
        )]
        let socket = accept_hdr_async(tls, |received: &Request, response: Response| {
            request = Some(received.clone());
            Ok(response)
        })
        .await
        .unwrap();
        (socket, request.unwrap())
    }
}

// packages/mcp-device/testdata/relay_cases.json is shared with apps/mcp-relay/test/protocol.test.mjs.
pub(crate) fn relay_cases() -> serde_json::Value {
    serde_json::from_str(include_str!("../../testdata/relay_cases.json")).unwrap()
}
