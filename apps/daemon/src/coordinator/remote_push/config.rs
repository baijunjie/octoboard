//! Operator settings live outside shared settings and configuration exports.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;

use serde::Deserialize;

use super::service::SignedRequest;
use super::{spawn, Environment, Service, Setup, Transport, ANSWER_WAIT};
use crate::http_client::{self, Reply};
use crate::platform;
use crate::state::AppState;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    origin: String,
    topic: String,
    environment: Environment,
    key_file: Option<PathBuf>,
}

pub(crate) async fn start(state: &Arc<AppState>, directory: PathBuf) {
    let state = state.clone();
    let result =
        tokio::task::spawn_blocking(move || configure(&state, &directory, Arc::new(Https))).await;
    match result {
        Ok(Ok(())) => {}
        Ok(Err(reason)) => tracing::info!(reason, "remote notifications disabled"),
        Err(_) => tracing::warn!("remote notification setup interrupted"),
    }
}

pub(super) fn configure(
    state: &Arc<AppState>,
    directory: &Path,
    transport: Arc<dyn Transport>,
) -> Result<(), &'static str> {
    configure_with(state, directory, transport, embedded())
}

fn embedded() -> &'static str {
    option_env!("OCTOBOARD_DAEMON_PUSH").unwrap_or("")
}

fn settings(directory: &Path, defaults: &str) -> Result<Option<Config>, &'static str> {
    let path = directory.join("push-config.json");
    let bytes = match std::fs::symlink_metadata(&path) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            if defaults.is_empty() {
                return Ok(None);
            }
            defaults.as_bytes().to_vec()
        }
        Ok(meta) if meta.is_file() && platform::fs::is_private_to_user(&path) => {
            crate::hostfs::read_regular(&path, 4096).map_err(|_| "configuration unreadable")?
        }
        _ => return Err("unsafe configuration"),
    };
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Switch {
        enabled: bool,
    }
    if let Ok(Switch { enabled: false }) = serde_json::from_slice(&bytes) {
        return Err("disabled by configuration");
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| "invalid configuration")
}

pub(crate) fn public_key(directory: &Path) -> Result<String, &'static str> {
    let config = settings(directory, embedded())?;
    let path = config.as_ref().and_then(|c| c.key_file.as_deref());
    Ok(super::key::load(directory, path)?.public_key())
}

pub(super) fn configure_with(
    state: &Arc<AppState>,
    directory: &Path,
    transport: Arc<dyn Transport>,
    defaults: &str,
) -> Result<(), &'static str> {
    let config = settings(directory, defaults)?.ok_or("configuration absent")?;
    let service = Service::new(&config.origin, &config.topic, config.environment)
        .map_err(|_| "invalid service")?;
    let identity = super::key::load(directory, config.key_file.as_deref())?;
    // A changed operator or destination must never inherit the previous destination's bindings.
    use sha2::{Digest, Sha256};
    let scope = format!(
        "{}\n{}\n{:?}\n{}",
        service.origin(),
        service.topic,
        service.environment,
        identity.public_key()
    );
    let setup = Setup {
        service,
        identity,
        transport,
        file: directory.join(format!("push-{:x}.json", Sha256::digest(scope))),
        clock: Arc::new(crate::time::now_millis),
        jitter: Arc::new(|| f64::from(uuid::Uuid::new_v4().as_fields().0) / f64::from(u32::MAX)),
    };
    spawn(state, setup)
        .map(|_| ())
        .map_err(|_| "ledger or baseline unreadable or already configured")
}

struct Https;

impl Transport for Https {
    fn exchange(
        &self,
        signed: SignedRequest,
        allowed: Box<dyn FnOnce() -> bool + Send>,
    ) -> Pin<Box<dyn Future<Output = Option<Reply>> + Send + '_>> {
        Box::pin(async move {
            tokio::task::spawn_blocking(move || {
                let mut headers = signed
                    .headers
                    .each_ref()
                    .map(|(name, value)| (*name, value.as_str()))
                    .to_vec();
                headers.push(("Content-Type", "application/json"));
                let request = http_client::Request {
                    method: "POST",
                    timeout: ANSWER_WAIT,
                    https_only: true,
                    headers: &headers,
                    body: signed.body.as_bytes(),
                };
                if !allowed() {
                    return None;
                }
                http_client::exchange(&signed.url, None, &request, 4096, |head, reader| {
                    let mut body = String::new();
                    reader
                        .read_to_string(&mut body)
                        .map_err(|_| "invalid reply".to_string())?;
                    Ok(Reply {
                        status: head.status,
                        body,
                    })
                })
                .ok()
            })
            .await
            .ok()
            .flatten()
        })
    }
}
