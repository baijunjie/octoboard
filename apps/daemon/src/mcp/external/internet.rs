//! Internet access binds each grant to an approved profile. Every incoming
//! stream must complete its TLS handshake on this computer before serving MCP.

use std::{io, net::SocketAddr, path::Path, sync::Arc, time::Duration};

use anyhow::{ensure, Context, Result};
use axum::{
    body::Body,
    extract::Request,
    http::{header, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
};
use futures_util::StreamExt;
use hyper_util::{
    rt::{TokioIo, TokioTimer},
    service::TowerToHyperService,
};
use octoboard_mcp_device::{
    relay::Relay,
    tls,
    tunnel::{Status, Stream, Tunnel, MAX_STREAMS},
    Binding, DeviceKey,
};
use rustls::{
    pki_types::{pem::PemObject, CertificateDer, ServerName},
    RootCertStore,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::{
    sync::{mpsc, watch},
    task::JoinSet,
};
use tokio_util::sync::CancellationToken;
use zeroize::Zeroizing;

use super::{router, Endpoint, Listener};
use crate::{
    platform::fs,
    protocol::{ExternalMcpToken, McpInternetState, McpInternetStatus, McpRelayDestination},
    request_guard::single_header,
    state::AppState,
};

pub(super) const PROFILE_LIMIT: u64 = 256 * 1024;
const PROFILE_TIMEOUT: Duration = Duration::from_secs(3);
const HEADER_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const BODY_TIMEOUT: Duration = Duration::from_secs(30);

/// Time both accepted and discarded uploads, without timing tool execution.
/// A client that keeps sending small chunks cannot renew this deadline.
pub(super) async fn limit_upload(request: Request, next: Next) -> Response {
    use std::future::Future;

    let (parts, body) = request.into_parts();
    let mut data = body.into_data_stream();
    let mut deadline = Box::pin(tokio::time::sleep(BODY_TIMEOUT));
    let expired = CancellationToken::new();
    let timed_out = expired.clone();
    let bounded = futures_util::stream::poll_fn(move |cx| {
        if deadline.as_mut().poll(cx).is_ready() {
            timed_out.cancel();
            return std::task::Poll::Ready(Some(Err(io::Error::from(io::ErrorKind::TimedOut))));
        }
        data.poll_next_unpin(cx)
            .map(|chunk| chunk.map(|bytes| bytes.map_err(io::Error::other)))
    });
    let response = next
        .run(Request::from_parts(parts, Body::from_stream(bounded)))
        .await;
    if expired.is_cancelled() {
        (StatusCode::REQUEST_TIMEOUT, [(header::CONNECTION, "close")]).into_response()
    } else {
        response
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Configuration {
    binding: Binding,
    relay: String,
    relay_ca: String,
    signer: SocketAddr,
    signer_name: String,
    signer_ca: String,
}

fn roots(pem: &str) -> Result<RootCertStore> {
    let mut roots = RootCertStore::empty();
    for certificate in CertificateDer::pem_slice_iter(pem.as_bytes()) {
        roots.add(certificate?)?;
    }
    ensure!(!roots.is_empty(), "Missing trust anchor");
    Ok(roots)
}

pub(super) struct Profile {
    relay: String,
    target: Arc<Target>,
    tunnel: Tunnel,
    tls: tls::Endpoint,
    address: String,
}

#[derive(Default)]
pub(super) enum Setup {
    #[default]
    Missing,
    Invalid,
    Ready(Arc<Profile>),
}

#[cfg(test)]
pub(super) type ProfileReadGate = (
    tokio::sync::oneshot::Sender<()>,
    tokio::sync::oneshot::Receiver<()>,
);

impl Setup {
    pub(super) async fn read(access: &super::Access) -> Result<Self> {
        let directory = access.directory.clone();
        let claim = access
            .reading
            .clone()
            .try_lock_owned()
            .map_err(|_| super::profile_changed())?;
        let (send, receive) = tokio::sync::oneshot::channel();
        // A stalled filesystem holds only its reader, including after the caller
        // times out. Never queue more readers or block a revocation or shutdown.
        std::thread::Builder::new()
            .name("mcp-profiles".into())
            .spawn(move || {
                let _ = send.send((Self::load(&directory), claim));
            })?;
        let (profile, _claim) = tokio::time::timeout(PROFILE_TIMEOUT, receive)
            .await
            .map_err(|_| super::profile_changed())?
            .map_err(|_| super::profile_changed())?;
        #[cfg(test)]
        {
            // Hold the loaded profile and its claim before applying it.
            let gate = access.profile_read_gate.lock().unwrap().take();
            if let Some((loaded, resume)) = gate {
                let _ = loaded.send(());
                let _ = resume.await;
            }
        }
        Ok(profile)
    }

    fn load(directory: &Path) -> Self {
        match directory.symlink_metadata() {
            Ok(entry) if entry.is_dir() && fs::private_credentials_dir(directory) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Self::Missing,
            _ => return Self::Invalid,
        }
        let bytes = match fs::read_managed_secret(&directory.join("secure.json"), PROFILE_LIMIT) {
            Ok(Some(bytes)) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Self::Missing,
            _ => return Self::Invalid,
        };
        match Profile::new(directory, &bytes) {
            Ok(profile) => Self::Ready(Arc::new(profile)),
            Err(_) => Self::Invalid,
        }
    }

    pub(super) fn approved(&self, audience: &str) -> Result<&Arc<Profile>> {
        match self {
            Self::Ready(profile) if profile.target.audience == audience => Ok(profile),
            _ => Err(super::profile_changed()),
        }
    }

    pub(super) fn status(
        &self,
        running: Option<&Running>,
        tokens: Vec<ExternalMcpToken>,
    ) -> McpInternetStatus {
        // A reload stages the new destination. The address, grants and signing state
        // still belong to the live tunnel until it stops.
        let active = running.map(|service| Self::Ready(service.profile.clone()));
        let mut status = McpInternetStatus {
            enabled: running.is_some(),
            state: McpInternetState::SetupRequired,
            signing_failed: None,
            replacement: None,
            profile_unavailable: None,
            address: None,
            relay: None,
            audience: None,
            tokens,
        };
        if let Some(running) = running {
            match self {
                Self::Ready(next) if next.target.audience != running.audience => {
                    status.replacement = Some(McpRelayDestination {
                        relay: next.relay.clone(),
                        audience: next.target.audience.clone(),
                    });
                }
                Self::Ready(_) => {}
                _ => status.profile_unavailable = Some(true),
            }
        }
        match active.as_ref().unwrap_or(self) {
            Self::Missing => {}
            Self::Invalid => status.state = McpInternetState::InvalidConfiguration,
            Self::Ready(profile) => {
                status.relay = Some(profile.relay.clone());
                status.audience = Some(profile.target.audience.clone());
                status.state = match running.map(Running::status) {
                    None | Some(Status::Stopped) => McpInternetState::Disabled,
                    Some(Status::Connecting) => McpInternetState::Connecting,
                    Some(Status::Online) => {
                        status.signing_failed = Some(profile.tls.signing_failed());
                        status.address = Some(profile.address.clone());
                        McpInternetState::Online
                    }
                    Some(Status::Backoff) => McpInternetState::Reconnecting,
                    Some(Status::Replaced) => McpInternetState::Replaced,
                    Some(Status::Refused) => McpInternetState::Refused,
                };
            }
        }
        status
    }
}

pub(super) struct Target {
    pub host: String,
    pub audience: String,
}

impl Target {
    pub fn allows(&self, request: &Request) -> bool {
        let uri = request.uri();
        if uri.authority().is_some()
            || uri.scheme().is_some()
            || uri.path() != "/mcp"
            || uri.query().is_some()
        {
            return false;
        }
        let matches = |host: &str| {
            host.eq_ignore_ascii_case(&self.host)
                || host
                    .strip_suffix(":443")
                    .is_some_and(|h| h.eq_ignore_ascii_case(&self.host))
        };
        let headers = request.headers();
        if !matches!(single_header(headers, &header::HOST), Ok(Some(host)) if matches(host)) {
            return false;
        }
        match single_header(headers, &header::ORIGIN) {
            Ok(None) => true,
            Ok(Some(origin)) => origin.strip_prefix("https://").is_some_and(matches),
            Err(_) => false,
        }
    }
}

pub(super) fn device_key(directory: &Path) -> Result<DeviceKey> {
    let seed = Zeroizing::new(
        fs::read_managed_secret(&directory.join("device.key"), 32)?
            .context("Inaccessible device key")?,
    );
    Ok(DeviceKey::from_private_seed(seed.as_slice().try_into()?))
}

impl Profile {
    pub(super) fn new(directory: &Path, bytes: &[u8]) -> Result<Self> {
        let key = Arc::new(device_key(directory)?);
        let config: Configuration = serde_json::from_slice(bytes)?;
        let host = &config.binding.hostname;
        ensure!(
            host.len() <= 253
                && host.split('.').count() >= 3
                && host.split('.').all(|label| {
                    !label.is_empty()
                        && label.len() <= 63
                        && !label.starts_with('-')
                        && !label.ends_with('-')
                        && label
                            .bytes()
                            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                }),
            "Invalid device hostname"
        );
        ServerName::try_from(host.as_str())?;
        // Bind grants to the device and both trust anchors. Moving a service
        // behind a stable name preserves approval. Changing its identity does not.
        let mut identity = Sha256::new();
        identity.update(b"octoboard/mcp/secure/v1\0");
        identity.update(serde_json::to_vec(&config)?);
        let audience = format!("{:x}", identity.finalize());
        let target = Arc::new(Target {
            host: host.clone(),
            audience,
        });
        let relay = Relay::new(&config.relay, roots(&config.relay_ca)?)?;
        let tunnel = Tunnel::new(relay, config.binding.clone(), key.clone())?;
        let tls = tls::Endpoint::new(
            config.binding,
            key,
            config.signer,
            ServerName::try_from(config.signer_name)?,
            roots(&config.signer_ca)?,
        )?;
        Ok(Self {
            relay: config.relay,
            address: format!("https://{}/mcp", target.host),
            target,
            tunnel,
            tls,
        })
    }

    pub(super) fn fingerprint(&self) -> &str {
        &self.target.audience
    }

    pub(super) fn label(&self) -> &str {
        self.tunnel.label()
    }

    pub(super) fn start(self: &Arc<Self>, state: Arc<AppState>) -> Running {
        let stop = CancellationToken::new();
        let (status, current) = watch::channel(Status::Connecting);
        let (wake, network) = watch::channel(());
        let profile = self.clone();
        let ending = stop.clone();
        let task = tokio::spawn(async move {
            let (send, mut incoming) = mpsc::channel(MAX_STREAMS);
            let mut streams = JoinSet::new();
            let tunnel = profile.tunnel.run(send, status, network, ending.clone());
            tokio::pin!(tunnel);
            loop {
                tokio::select! {
                    biased;
                    _ = ending.cancelled() => break,
                    _ = state.await_stop() => break,
                    _ = &mut tunnel => break,
                    Some(_) = streams.join_next(), if !streams.is_empty() => {},
                    Some(stream) = incoming.recv() => {
                        if streams.len() >= MAX_STREAMS { continue; }
                        let endpoint = Endpoint {
                            state: state.clone(),
                            stop: ending.child_token(),
                            remote: Some(profile.target.clone()),
                        };
                        streams.spawn(serve(endpoint, profile.clone(), stream));
                    }
                }
            }
            ending.cancel();
            streams.shutdown().await;
        });
        Running {
            profile: self.clone(),
            audience: self.target.audience.clone(),
            listener: Listener { stop, task },
            current,
            wake,
        }
    }
}

pub(super) struct Running {
    profile: Arc<Profile>,
    pub audience: String,
    pub listener: Listener,
    current: watch::Receiver<Status>,
    wake: watch::Sender<()>,
}

impl Running {
    pub(super) fn approved(&self, audience: &str) -> Result<()> {
        Setup::Ready(self.profile.clone())
            .approved(audience)
            .map(|_| ())
    }

    fn status(&self) -> Status {
        if self.listener.task.is_finished() {
            Status::Stopped
        } else {
            *self.current.borrow()
        }
    }

    pub(super) fn retry(&mut self, state: &Arc<AppState>) {
        if self.listener.task.is_finished() {
            *self = self.profile.start(state.clone());
        } else if self.status() != Status::Online {
            self.wake.send_replace(());
        }
    }
}

async fn serve(endpoint: Endpoint, profile: Arc<Profile>, stream: Stream) {
    let closed = stream.closed();
    let stop = endpoint.stop.clone();
    let _disconnected = stop.clone().drop_guard();
    let work = async {
        let Ok(io) = profile.tls.accept(stream).await else {
            return;
        };
        let service = TowerToHyperService::new(router(endpoint));
        let _ = hyper::server::conn::http1::Builder::new()
            .timer(TokioTimer::new())
            .header_read_timeout(HEADER_TIMEOUT)
            .serve_connection(TokioIo::new(io), service)
            .await;
    };
    tokio::select! {
        biased;
        _ = stop.cancelled() => {}
        _ = closed.cancelled() => {}
        _ = work => {}
    }
}

#[cfg(test)]
mod tests;
