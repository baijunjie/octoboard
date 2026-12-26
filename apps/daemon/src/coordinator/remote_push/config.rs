//! Operator settings live outside shared settings and configuration exports.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::Deserialize;

use super::service::SignedRequest;
use super::{spawn, Environment, Identity, Service, Setup, Transport, ANSWER_WAIT};
use crate::http_client::{self, Reply};
use crate::state::AppState;
use crate::{hostfs, platform};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    origin: String,
    topic: String,
    environment: Environment,
    key_file: PathBuf,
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
    let path = directory.join("push-config.json");
    if !path.exists() {
        return Err("configuration absent");
    }
    if !platform::fs::is_private_to_user(&path) || path.is_symlink() {
        return Err("unsafe configuration permissions");
    }
    let bytes = hostfs::read_regular(&path, 4096).map_err(|_| "configuration unreadable")?;
    let config: Config = serde_json::from_slice(&bytes).map_err(|_| "invalid configuration")?;
    let service = Service::new(&config.origin, &config.topic, config.environment)
        .map_err(|_| "invalid service")?;
    let key = &config.key_file;
    if !key.is_absolute() {
        return Err("key missing or not private");
    }
    let bytes = platform::fs::read_secret(key, 128)
        .ok()
        .flatten()
        .ok_or("key missing or not private")?;
    let seed = URL_SAFE_NO_PAD
        .decode(bytes.trim_ascii())
        .map_err(|_| "invalid key encoding")?;
    let identity = Identity::from_seed(&seed).map_err(|_| "invalid key length")?;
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
    let push = spawn(state, setup).map_err(|_| "ledger or baseline unreadable")?;
    state
        .remote_push
        .set(push)
        .map_err(|_| "already configured")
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
