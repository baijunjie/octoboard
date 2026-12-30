//! A private, outbound verifier link. No registry file, management method
//! or wildcard key travels with the relay. Lost links lose all approvals.

use std::{
    collections::HashMap,
    io,
    path::{Path, PathBuf},
    time::Duration,
};

use notify::{EventKind, RecursiveMode, Watcher};
use octoboard_mcp_device::{
    relay::{id_valid, valid_secret, Backoff, Link, Packet, Relay},
    Binding, Nonce, Proof,
};
use serde_json::{json, Value};
use tokio::{
    sync::mpsc,
    task::spawn_blocking,
    time::{sleep, Instant},
};
use tokio_util::sync::CancellationToken;
use zeroize::Zeroizing;

use crate::{fresh, store::require_active, Error, Pending, Request, Result, Verifier};

const LIMIT: usize = 2048;
const STABLE: Duration = Duration::from_secs(60);

struct Session {
    path: PathBuf,
    zone: String,
    verifier: Verifier,
    pending: HashMap<String, (Pending, Nonce)>,
    online: HashMap<String, Binding>,
}

impl Session {
    fn new(path: PathBuf, zone: String) -> Result<Self> {
        let verifier = Verifier::open(&path, &zone)?;
        Ok(Self {
            path,
            zone,
            verifier,
            pending: HashMap::new(),
            online: HashMap::new(),
        })
    }

    fn current(&self) -> Result<Verifier> {
        Verifier::open(&self.path, &self.zone)
    }

    fn forget(&mut self, id: &str) {
        self.pending.remove(id);
        self.online.remove(id);
    }

    fn begin(&mut self, id: &str, binding: Value) -> Result<Value> {
        if self.pending.len() + self.online.len() >= LIMIT
            || self.pending.contains_key(id)
            || self.online.contains_key(id)
        {
            return Err(Error::Refused);
        }
        let route = serde_json::from_value(binding).map_err(|_| Error::Refused)?;
        let connection = fresh()?;
        let pending = self
            .verifier
            .begin(&route, Request::Tunnel { connection })?;
        let nonce = pending.nonce();
        self.pending.insert(id.to_owned(), (pending, connection));
        Ok(json!({"op":"challenge", "id":id, "connection":connection, "nonce":nonce}))
    }

    fn finish(&mut self, id: &str, proof: Value) -> Result<Value> {
        let (pending, connection) = self.pending.remove(id).ok_or(Error::Refused)?;
        let proof: Vec<u8> = serde_json::from_value(proof).map_err(|_| Error::Refused)?;
        let proof: Proof = proof.try_into().map_err(|_| Error::Refused)?;
        let route = self.verifier.register_tunnel(pending, connection, &proof)?;
        require_active(&self.current()?.0.db, &route)?;
        let ready = json!({"op":"ready", "id":id, "hostname":route.hostname});
        self.online.insert(id.to_owned(), route);
        Ok(ready)
    }

    fn handle(&mut self, mut message: Value) -> Result<Option<Value>> {
        let id = message["id"]
            .as_str()
            .filter(|id| id_valid(id))
            .ok_or(Error::Refused)?
            .to_owned();
        let result = match message["op"].as_str() {
            Some("begin") => self.begin(&id, message["binding"].take()),
            Some("finish") => self.finish(&id, message["proof"].take()),
            Some("forget") => {
                self.forget(&id);
                return Ok(None);
            }
            Some("open") => {
                // A missed or coalesced notification must never reopen a
                // retired route, even just after a registration finished.
                let stream = message["stream"]
                    .as_str()
                    .filter(|s| id_valid(s))
                    .ok_or(Error::Refused)?;
                let current = self.current()?;
                if let Some(route) = self.online.get(&id) {
                    if active(&current, route)? {
                        return Ok(Some(json!({"op":"allow", "id":id, "stream":stream})));
                    }
                }
                self.forget(&id);
                return Ok(Some(json!({"op":"revoke", "id":id})));
            }
            _ => return Err(Error::Refused),
        };
        match result {
            Ok(value) => Ok(Some(value)),
            Err(Error::Refused) => {
                self.forget(&id);
                Ok(Some(json!({"op":"deny", "id":id})))
            }
            Err(error) => Err(error),
        }
    }

    fn reconcile(&mut self) -> Result<Vec<Value>> {
        let current = self.current()?;
        let mut replies = Vec::new();
        let mut retired = Vec::new();
        for (id, route) in &self.online {
            if !active(&current, route)? {
                retired.push(id.clone());
            }
        }
        for id in retired {
            self.online.remove(&id);
            replies.push(json!({"op":"revoke", "id":id}));
        }
        Ok(replies)
    }
}

// Only a definitive retirement stops retries. On storage errors, close
// the link and have every peer register again after recovery.
fn active(current: &Verifier, route: &Binding) -> Result<bool> {
    match require_active(&current.0.db, route) {
        Ok(()) => Ok(true),
        Err(Error::Refused) => Ok(false),
        Err(error) => Err(error),
    }
}

fn unavailable<T>(_: T) -> Error {
    Error::File(io::ErrorKind::ConnectionAborted.into())
}

// Watch the parent as SQLite also writes a journal beside the database.
// Coalesce bursts. A watcher failure invalidates this entire authority link.
async fn serve(path: &Path, zone: &str, mut link: Link) -> Result<()> {
    let directory = path.parent().ok_or(Error::Configuration)?;
    let (changed, mut changes) = mpsc::channel(1);
    let failed = CancellationToken::new();
    let error = failed.clone();
    let mut watcher =
        notify::recommended_watcher(move |event: notify::Result<notify::Event>| match event {
            Ok(event) if event.need_rescan() || !matches!(event.kind, EventKind::Access(_)) => {
                let _ = changed.try_send(());
            }
            Err(_) => error.cancel(),
            _ => {}
        })
        .map_err(unavailable)?;
    watcher
        .watch(directory, RecursiveMode::NonRecursive)
        .map_err(unavailable)?;
    let path = path.to_owned();
    let zone = zone.to_owned();
    let mut session = spawn_blocking(move || Session::new(path, zone))
        .await
        .map_err(unavailable)??;
    loop {
        let request = tokio::select! {
            _ = failed.cancelled() => return Err(Error::Configuration),
            event = changes.recv() => {
                event.ok_or(Error::Configuration)?;
                None
            }
            packet = link.receive() => {
                let Packet::Text(text) = packet? else { return Err(Error::Refused) };
                Some(serde_json::from_str(&text).map_err(|_| Error::Refused)?)
            }
        };
        let replies;
        (session, replies) = spawn_blocking(move || -> Result<_> {
            let replies = match request {
                Some(message) => session.handle(message)?.into_iter().collect(),
                None => session.reconcile()?,
            };
            Ok((session, replies))
        })
        .await
        .map_err(unavailable)??;
        for reply in replies {
            link.send(Packet::Text(reply.to_string())).await?;
        }
    }
}

pub async fn run(
    path: &Path,
    zone: &str,
    relay: Relay,
    secret: Zeroizing<String>,
    stop: CancellationToken,
) -> Result<()> {
    if !valid_secret(&secret) {
        return Err(Error::Configuration);
    }
    let mut backoff = Backoff::default();
    loop {
        let start = Instant::now();
        let session = async {
            let link = relay.authority(&secret).await?;
            serve(path, zone, link).await
        };
        tokio::select! {
            _ = stop.cancelled() => return Ok(()),
            result = session => {
                if matches!(result, Err(Error::File(ref e)) if e.kind() == io::ErrorKind::AlreadyExists) {
                    return Ok(());
                }
            }
        }
        if start.elapsed() >= STABLE {
            backoff = Backoff::default();
        }
        eprintln!("MCP relay verifier disconnected");
        tokio::select! {
            _ = stop.cancelled() => return Ok(()),
            _ = sleep(backoff.delay()) => {}
        }
    }
}

#[cfg(test)]
mod tests;
