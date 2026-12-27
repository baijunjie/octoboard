//! Launch-key control socket shared by commands that manage access.
//! While waiting for a person, keep exchanging frames. Otherwise the daemon drops the silent
//! connection and withdraws any attached invitation.
use anyhow::{bail, Context, Result};
use serde_json::Value;
use std::net::TcpStream;
use std::time::{Duration, Instant};
use tokio_tungstenite::tungstenite::{self, Message, WebSocket};

/// How long the daemon is given for each response: it applies a change before it answers.
pub(super) const WAIT: Duration = Duration::from_secs(15);

pub(super) fn open(port: u16, key: &str) -> Result<WebSocket<TcpStream>> {
    let stream = crate::loopback::connect(port, WAIT)
        .with_context(|| format!("connecting to port {port}"))?;
    let url = format!("ws://127.0.0.1:{port}/ws/control?key={key}");
    let (socket, _) = tungstenite::client(url, stream).map_err(|err| match err {
        tungstenite::HandshakeError::Failure(tungstenite::Error::Http(response))
            if matches!(response.status().as_u16(), 401 | 403) =>
        {
            anyhow::anyhow!(
                "the daemon refused its key. Run as the daemon user and check for a restart"
            )
        }
        // Never format the handshake state or an error containing the request URL.
        tungstenite::HandshakeError::Failure(tungstenite::Error::Url(_)) => {
            anyhow::anyhow!("opening the control connection failed: invalid loopback URL")
        }
        tungstenite::HandshakeError::Failure(err) => {
            anyhow::anyhow!("opening the control connection failed: {err}")
        }
        tungstenite::HandshakeError::Interrupted(_) => {
            anyhow::anyhow!("opening the control connection failed: handshake interrupted")
        }
    })?;
    Ok(socket)
}

/// The next text frame of `socket`, read as JSON.
pub(super) fn read_frame(socket: &mut WebSocket<TcpStream>, deadline: Instant) -> Result<Value> {
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            bail!("daemon response timed out");
        }
        socket.get_ref().set_read_timeout(Some(left))?;
        match socket.read() {
            Ok(Message::Text(text)) => {
                return serde_json::from_str(&text)
                    .context("the daemon sent a frame that is no JSON");
            }
            Ok(Message::Close(_)) => bail!("the daemon closed the connection"),
            Ok(_) => {}
            Err(tungstenite::Error::Io(err))
                if matches!(
                    err.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                bail!("daemon response timed out")
            }
            Err(err) => bail!("reading from the daemon failed: {err}"),
        }
    }
}
