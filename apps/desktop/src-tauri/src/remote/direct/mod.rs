//! Pairing is scoped to the local page. A one-use link never crosses back to the
//! webview, including on a failed attempt or when the page reloads.
mod bridge;
mod hello;
#[cfg(test)]
mod lifecycle_tests;
mod store;

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
    time::Duration,
};

use octoboard_direct::{
    CancellationToken, Client, DeviceKind, DirectClient, Error, Profile, Provisional, Rendezvous,
    SecretLink, Session,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::{connect, credentials, device_key, entries, entries::Entry, RemoteState};
use entries::DirectBlock;
pub(super) use store::forget;
use store::Vault;

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Failure {
    Invalid,
    Incompatible,
    Offline,
    Network,
    Timeout,
    Permission,
    Key,
    Mismatch,
    Expired,
    Rejected,
    Revoked,
    Cancelled,
    Limited,
    Disabled,
    Internal,
    ReplayBlocked,
    SshUnavailable,
}

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        match error {
            Error::Invalid | Error::InvalidProof | Error::Role | Error::Candidate => Self::Invalid,
            Error::Incompatible => Self::Incompatible,
            Error::Discovery => Self::Offline,
            Error::Unreachable => Self::Network,
            Error::TimedOut => Self::Timeout,
            Error::Permission => Self::Permission,
            Error::Identity => Self::Key,
            Error::PinMismatch | Error::TlsMismatch => Self::Mismatch,
            Error::Expired => Self::Expired,
            Error::Rejected => Self::Rejected,
            Error::Revoked => Self::Revoked,
            Error::Cancelled => Self::Cancelled,
            Error::Limit => Self::Limited,
            Error::Disabled => Self::Disabled,
            Error::Closed => Self::Network,
            Error::Internal => Self::Internal,
        }
    }
}
impl Failure {
    fn ends_window(self) -> bool {
        matches!(
            self,
            Self::Mismatch | Self::Revoked | Self::Incompatible | Self::Disabled
        )
    }
    fn reachable_by_ssh(self) -> bool {
        matches!(
            self,
            Self::Offline
                | Self::Network
                | Self::Timeout
                | Self::Disabled
                | Self::Limited
                | Self::Key
        )
    }
}

// The core rejects a fifth simultaneous dial. Queue window restoration and
// interactive requests together instead of spending an invitation on that limit.
async fn dial_slot() -> Result<tokio::sync::SemaphorePermit<'static>, Failure> {
    static DIALS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    DIALS.acquire().await.map_err(|_| Failure::Internal)
}

fn log_failure(operation: &'static str, reason: Failure) {
    #[cfg(not(test))]
    crate::diagnostics::record(&format!("Direct {operation}: {reason:?}"));
    #[cfg(test)]
    let _ = (operation, reason);
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Request {
    Rename {
        id: String,
        name: String,
    },
    Remove {
        id: String,
    },
    Retry {
        id: String,
    },
    Inspect {
        token: String,
        uri: String,
        id: Option<String>,
    },
    Start {
        token: String,
    },
    Wait {
        token: String,
    },
    Cancel {
        token: String,
    },
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Reply {
    Changed,
    Target {
        name: String,
        origin: String,
        expires_at: i64,
    },
    Waiting {
        code: String,
    },
    Paired {
        id: String,
    },
    Cancelled,
}

enum Stage {
    Ready(Arc<dyn Client>, SecretLink),
    Waiting(Box<dyn Provisional>),
    Busy,
}

struct Pending {
    token: String,
    cancel: CancellationToken,
    entry: Entry,
    existing: bool,
    stage: Stage,
    vault: Arc<Vault>,
}

#[derive(Default)]
pub(super) struct State {
    network: Arc<Rendezvous>,
    install: Arc<tokio::sync::Mutex<()>>,
    pending: Mutex<Option<Pending>>,
    fallback: Mutex<HashSet<String>>,
    repair: Mutex<HashMap<String, Failure>>,
}

impl State {
    pub(super) fn cancel(&self, token: Option<&str>) {
        let mut slot = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        if slot
            .as_ref()
            .is_some_and(|p| token.is_none_or(|token| p.token == token))
        {
            if let Some(p) = slot.take() {
                p.cancel.cancel();
            }
        }
    }
    fn with<T>(&self, token: &str, f: impl FnOnce(&mut Pending) -> T) -> Result<T, Failure> {
        let mut slot = self.pending.lock().map_err(|_| Failure::Internal)?;
        let pending = slot
            .as_mut()
            .filter(|p| p.token == token)
            .ok_or(Failure::Cancelled)?;
        Ok(f(pending))
    }
    // Restore the denial before either a Direct dial or an explicit SSH request.
    // An absent marker must not undo a denial whose disk write just failed.
    pub(super) fn restore_block(&self, entry: &Entry) {
        if let Some(block) = entry.direct_block {
            self.record(
                &entry.id,
                Some(match block {
                    DirectBlock::Mismatch => Failure::Mismatch,
                    DirectBlock::Revoked => Failure::Revoked,
                }),
            );
        }
    }

    pub(super) fn allow_ssh(&self, id: &str) -> bool {
        !self.needs_pairing(id)
            && self
                .fallback
                .lock()
                .is_ok_and(|allowed| allowed.contains(id))
    }
    pub(super) fn denied(&self, id: &str) -> super::ConnectOutcome {
        let reason = self
            .repair
            .lock()
            .ok()
            .and_then(|ids| ids.get(id).copied())
            .unwrap_or(Failure::SshUnavailable);
        super::ConnectOutcome::DirectFailed {
            reason,
            ssh_fallback: false,
        }
    }

    fn failed(&self, entry: &Entry, reason: Failure) -> super::ConnectOutcome {
        self.record(&entry.id, Some(reason));
        super::ConnectOutcome::DirectFailed {
            reason,
            ssh_fallback: !entry.host.is_empty() && self.allow_ssh(&entry.id),
        }
    }

    pub(super) fn needs_pairing(&self, id: &str) -> bool {
        self.repair.lock().is_ok_and(|ids| ids.contains_key(id))
    }
    // Clear an old fallback while dialing. A trust failure survives subsequent
    // network failures until a verified greeting or a fresh pairing.
    pub(super) fn dialing(&self, id: &str) {
        if let Ok(mut allowed) = self.fallback.lock() {
            allowed.remove(id);
        }
    }

    pub(super) fn permit_update(&self, id: &str) {
        if let Ok(mut allowed) = self.fallback.lock() {
            allowed.insert(id.to_owned());
        }
    }
    pub(super) fn record(&self, id: &str, reason: Option<Failure>) {
        if let Ok(mut ids) = self.repair.lock() {
            match reason {
                Some(reason @ (Failure::Revoked | Failure::Mismatch)) => {
                    ids.insert(id.to_owned(), reason);
                }
                None => {
                    ids.remove(id);
                }
                _ => {}
            }
        }
        if let Ok(mut allowed) = self.fallback.lock() {
            if reason.is_some_and(Failure::reachable_by_ssh) {
                allowed.insert(id.to_owned());
            } else {
                allowed.remove(id);
            }
        }
    }
}

fn vault(app: &AppHandle, entry: &Entry, cancel: CancellationToken) -> Result<Arc<Vault>, Failure> {
    Ok(Arc::new(Vault {
        store: credentials::system(),
        service: format!("{}.direct", credentials::service(&app.config().identifier)),
        id: entry.id.clone(),
        replacing: entry.direct,
        staging: false,
        install: app.state::<RemoteState>().direct.install.clone(),
        cancel,
        spent: crate::config_dir::local_data_path(app, "direct-spent.json")
            .map_err(|_| Failure::Key)?,
    }))
}

pub(super) fn recover(app: &AppHandle, saved: &super::saved::Saved<'_>) {
    if vault(app, &new_entry(), CancellationToken::new())
        .and_then(|v| v.recover_if_idle(saved).map_err(Failure::from))
        .is_err()
    {
        log_failure("recover pending credential", Failure::Key);
    }
}

fn profile_name(name: &str) -> String {
    let mut result = String::new();
    let visible = |c: &char| {
        !c.is_control()
            && !matches!(*c, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    };
    for ch in name
        .chars()
        .filter(visible)
        .skip_while(|c| c.is_whitespace())
        .take(64)
    {
        if result.len() + ch.len_utf8() > 128 {
            break;
        }
        result.push(ch);
    }
    match result.trim() {
        "" => "Computer".to_owned(),
        trimmed => trimmed.to_owned(),
    }
}

pub(super) fn new_entry() -> Entry {
    Entry {
        id: entries::new_id(),
        direct_block: None,
        direct_preferences: false,
        direct: false,
        name: String::new(),
        host: String::new(),
        port: None,
        user: String::new(),
        auth: entries::Auth::Auto,
        key_path: None,
        fingerprint: None,
        octoboardd_path: None,
        device_key: Default::default(),
    }
}

pub(super) async fn run(app: &AppHandle, request: Request) -> Result<Reply, Failure> {
    let state = &app.state::<RemoteState>().inner().direct;
    match request {
        Request::Retry { id } => {
            let windows = app.state::<RemoteState>();
            let held = windows.windows();
            let link = held
                .values()
                .find(|live| live.entry_id == id)
                .and_then(|live| live.direct.as_ref())
                .ok_or(Failure::Cancelled)?;
            link.retry_now();
            Ok(Reply::Changed)
        }
        Request::Rename { id, name } => {
            let saved = super::saved(app).map_err(|_| Failure::Key)?;
            let (entry, _held) = saved.hold(&id).await.ok_or(Failure::Cancelled)?;
            let name = name.trim();
            if !entry.direct
                || name.is_empty()
                || name.contains("octoboard+direct://")
                || name.chars().any(char::is_control)
            {
                return Err(Failure::Invalid);
            }
            saved
                .change(|all| {
                    all.iter_mut()
                        .find(|one| one.id == id)
                        .ok_or("Device removed")?
                        .name = name.into();
                    Ok(())
                })
                .map_err(|_| Failure::Key)?;
            super::entries_changed(app);
            Ok(Reply::Changed)
        }
        Request::Remove { id } => {
            let saved = super::saved(app).map_err(|_| Failure::Key)?;
            remove(app, &saved, &id).await?;
            super::entries_changed(app);
            Ok(Reply::Changed)
        }
        Request::Cancel { token } => {
            state.cancel(Some(&token));
            Ok(Reply::Cancelled)
        }
        Request::Inspect { token, uri, id } => {
            let link = SecretLink::new(uri);
            let mut entry = match &id {
                Some(id) => super::saved(app)
                    .map_err(|_| Failure::Key)?
                    .list()
                    .into_iter()
                    .find(|e| e.id == *id)
                    .ok_or(Failure::Cancelled)?,
                None => new_entry(),
            };
            let cancel = CancellationToken::new();
            let mut staging = vault(app, &entry, cancel.clone())?;
            Arc::get_mut(&mut staging).ok_or(Failure::Internal)?.staging = true;
            let client = Arc::new(DirectClient::new(staging.clone(), state.network.clone()));
            let target = client.inspect(link.expose())?;
            if target.name.contains("octoboard+direct://") {
                return Err(Failure::Invalid);
            }
            if id.is_none() {
                entry.name.clone_from(&target.name);
            }
            let previous = state
                .pending
                .lock()
                .map_err(|_| Failure::Internal)?
                .replace(Pending {
                    token: token.clone(),
                    entry,
                    existing: id.is_some(),
                    cancel: cancel.clone(),
                    stage: Stage::Ready(client, link),
                    vault: staging,
                });
            if let Some(previous) = previous {
                previous.cancel.cancel();
            }
            let expiry = app.clone();
            tokio::spawn(async move {
                tokio::select! {
                    _=cancel.cancelled()=>{},
                    _=tokio::time::sleep(Duration::from_secs(120))=>expiry.state::<RemoteState>().direct.cancel(Some(&token))
                }
            });
            Ok(Reply::Target {
                name: target.name,
                origin: target.origin,
                expires_at: target.expires_at,
            })
        }
        Request::Start { token } => {
            let (stage, cancel, vault) = state.with(&token, |p| {
                (
                    std::mem::replace(&mut p.stage, Stage::Busy),
                    p.cancel.clone(),
                    p.vault.clone(),
                )
            })?;
            let Stage::Ready(client, link) = stage else {
                return Err(Failure::Cancelled);
            };
            let name = tokio::task::spawn_blocking(device_key::device_name)
                .await
                .map_err(|_| Failure::Internal)?;
            let profile = Profile {
                name: profile_name(&name),
                kind: DeviceKind::Computer,
            };
            let saved = super::saved(app).map_err(|_| Failure::Key)?;
            vault.preflight(&saved).await?;
            let _permit = tokio::select! {
                biased;
                _=cancel.cancelled()=>return Err(Failure::Cancelled),
                slot=dial_slot()=>slot?,
            };
            let pending = client.pair(link, profile, cancel).await?;
            let code = String::from_utf8(pending.code().to_vec()).map_err(|_| Failure::Invalid)?;
            state.with(&token, |p| p.stage = Stage::Waiting(pending))?;
            Ok(Reply::Waiting { code })
        }
        Request::Wait { token } => {
            let saved = super::saved(app).map_err(|_| Failure::Key)?;
            let Approved {
                entry,
                session,
                held: _held,
                was_paired,
                cancel,
            } = run_approval(state, &token, &saved).await?;
            if was_paired {
                end(app, &entry.id);
            }
            state
                .pending
                .lock()
                .map_err(|_| Failure::Internal)?
                .take_if(|p| p.token == token);
            state.record(&entry.id, None);
            super::left_behind::forget(app, &entry.id);
            super::entries_changed(app);
            if cancel.is_cancelled()
                || app
                    .state::<RemoteState>()
                    .windows()
                    .values()
                    .any(|live| live.entry_id == entry.id)
            {
                session.close();
            } else {
                let outcome = connect::open_direct(app, &entry, None, Some(session)).await;
                if !matches!(outcome, super::ConnectOutcome::Opened) {
                    super::page::hand_over(app, entry.id.clone(), outcome);
                }
            }
            Ok(Reply::Paired { id: entry.id })
        }
    }
}

// The device remains editable while the other computer is deciding. Hold it
// only after approval, and carry the hold through opening the new window.
struct Approved<'a> {
    entry: Entry,
    session: Box<dyn Session>,
    held: Option<connect::Making<'a>>,
    was_paired: bool,
    cancel: CancellationToken,
}

async fn run_approval<'a>(
    state: &State,
    token: &str,
    saved: &super::saved::Saved<'a>,
) -> Result<Approved<'a>, Failure> {
    let (stage, cancel, mut entry, existing, vault) = state.with(token, |p| {
        (
            std::mem::replace(&mut p.stage, Stage::Busy),
            p.cancel.clone(),
            p.entry.clone(),
            p.existing,
            p.vault.clone(),
        )
    })?;
    let Stage::Waiting(pending) = stage else {
        return Err(Failure::Cancelled);
    };
    let was_paired = entry.direct;
    let mut install = vault.begin(saved).await?;
    let (grant, session) = pending.wait_for_approval(cancel.clone()).await?;
    let finish = async {
        let held = if existing {
            let (now, held) = saved.hold(&entry.id).await.ok_or(Failure::Cancelled)?;
            if now != entry {
                return Err(Failure::Cancelled);
            }
            Some(held)
        } else {
            None
        };
        if cancel.is_cancelled() {
            return Err(Failure::Cancelled);
        }
        install.publish(&grant)?;
        entry.direct = true;
        entry.direct_block = None;
        let result = saved.change(|all| {
            if existing {
                let old = all
                    .iter_mut()
                    .find(|old| old.id == entry.id)
                    .ok_or("Device removed")?;
                old.direct = true;
                old.direct_block = None;
            } else {
                all.push(entry.clone());
            }
            Ok(())
        });
        if result.is_err() {
            return Err(Failure::Key);
        }
        install.finish();
        Ok(held)
    }
    .await;
    let held = finish.inspect_err(|_| session.close())?;
    Ok(Approved {
        entry,
        session,
        held,
        was_paired,
        cancel,
    })
}

pub(super) async fn remove(
    app: &AppHandle,
    saved: &super::saved::Saved<'_>,
    id: &str,
) -> Result<(), Failure> {
    remove_route(saved, id, || {
        end(app, id);
        super::left_behind::forget(app, id);
    })
    .await
}

pub(super) async fn remove_route(
    saved: &super::saved::Saved<'_>,
    id: &str,
    removed: impl FnOnce(),
) -> Result<(), Failure> {
    let Some((entry, _held)) = saved.hold(id).await else {
        return Ok(());
    };
    if !entry.direct {
        return Ok(());
    }
    forget(saved.store, &saved.service, id).map_err(|_| Failure::Key)?;
    removed();
    saved
        .change(|all| {
            if entry.host.is_empty() {
                all.retain(|one| one.id != id);
            } else if let Some(one) = all.iter_mut().find(|one| one.id == id) {
                one.direct = false;
                one.direct_block = None;
            }
            Ok(())
        })
        .map_err(|_| Failure::Key)
}

pub(super) fn end(app: &AppHandle, id: &str) {
    let state = app.state::<RemoteState>();
    state.direct.record(id, None);
    let labels: Vec<_> = state
        .windows()
        .iter()
        .filter(|(_, live)| live.entry_id == id && live.direct.is_some())
        .map(|(label, _)| label.clone())
        .collect();
    for label in labels {
        state.end(&label);
        let closing = app.clone();
        let _ =
            app.run_on_main_thread(move || crate::background::disconnect_window(&closing, &label));
    }
}

pub(super) use bridge::{End, Link};

/// A valid greeting with a different protocol generation is independent of
/// transport compatibility. Reuse the same outcome on launch and on resume.
pub(super) fn version(
    app: &AppHandle,
    id: &str,
    mut mismatch: super::octoboardd::GenerationMismatch,
    ssh: bool,
) -> super::ConnectOutcome {
    let state = &app.state::<RemoteState>().inner().direct;
    state.record(id, None);
    mismatch.update_offered &= ssh;
    if ssh {
        state.permit_update(id);
    }
    let outcome = mismatch.into();
    super::left_behind::record(app, id, &outcome);
    outcome
}

/// Only a verified greeting (including a generation mismatch) clears a trust
/// failure on the same pairing. Pairing replacement and removal clear it in
/// their own entry transaction. Ordinary retries never rewrite the file.
pub(super) fn persist_trust(
    saved: Option<&super::saved::Saved<'_>>,
    entry: &Entry,
    failure: Option<Failure>,
) {
    let block = match failure {
        Some(Failure::Mismatch) => Some(DirectBlock::Mismatch),
        Some(Failure::Revoked) => Some(DirectBlock::Revoked),
        None => None,
        _ => return,
    };
    if entry.direct_block == block {
        return;
    }
    let updated = saved.is_some_and(|saved| {
        saved
            .change(|all| {
                let current = all
                    .iter_mut()
                    .find(|item| item.id == entry.id && item.direct)
                    .ok_or("Pairing removed")?;
                current.direct_block = block;
                Ok(())
            })
            .is_ok()
    });
    if !updated {
        log_failure("save pairing status", Failure::Key);
    }
}

pub(super) async fn link(
    app: &AppHandle,
    entry: &Entry,
    session: Option<Box<dyn Session>>,
) -> Result<Arc<Link>, super::outcome::ConnectOutcome> {
    let state = &app.state::<RemoteState>().inner().direct;
    let failed = |reason: Failure| {
        log_failure("connect", reason);
        let outcome = state.failed(entry, reason);
        persist_trust(super::saved(app).ok().as_ref(), entry, Some(reason));
        outcome
    };
    let link = connected(app, entry, session).await.map_err(failed)?;
    let greeting = link.greeting(!entry.host.is_empty()).await;
    if greeting.is_ok() && entry.direct_block.is_some() {
        persist_trust(super::saved(app).ok().as_ref(), entry, None);
    }
    match greeting {
        Ok(None) => {
            state.record(&entry.id, None);
            Ok(link)
        }
        Ok(Some(mismatch)) => Err(version(app, &entry.id, mismatch, !entry.host.is_empty())),
        Err(reason) => Err(failed(reason)),
    }
}

async fn connected(
    app: &AppHandle,
    entry: &Entry,
    session: Option<Box<dyn Session>>,
) -> Result<Arc<Link>, Failure> {
    let vault = vault(app, entry, CancellationToken::new())?;
    let client = Arc::new(DirectClient::new(
        vault.clone(),
        app.state::<RemoteState>().direct.network.clone(),
    ));
    let grant = vault.grant()?;
    let device = grant.device;
    let session = match session {
        Some(session) => session,
        None => {
            let _slot = dial_slot().await?;
            match client.reconnect(grant, vault.cancel.clone()).await {
                Err(Error::Revoked) => {
                    if vault.revoke(device).is_err() {
                        log_failure("persist revocation", Failure::Key);
                    }
                    return Err(Failure::Revoked);
                }
                result => result?,
            }
        }
    };
    Ok(Arc::new(Link::new(client, vault, device, session)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_local_name_is_valid_before_pairing_spends_an_invitation() {
        assert_eq!(profile_name("  \n\u{202e}  "), "Computer");
        assert_eq!(profile_name(&"x".repeat(200)).len(), 64);
        assert_eq!(profile_name(&"🦀".repeat(200)).len(), 128);
    }

    #[test]
    fn switching_is_scoped_to_the_latest_reachability_failure_for_this_device() {
        let state = State::default();
        for blocked in [
            Error::PinMismatch,
            Error::TlsMismatch,
            Error::Revoked,
            Error::InvalidProof,
            Error::Incompatible,
            Error::Expired,
        ] {
            state.record("a", None);
            state.record("a", Some(Error::Unreachable.into()));
            assert!(state.allow_ssh("a"));
            assert!(!state.allow_ssh("b"));
            state.record("a", Some(blocked.into()));
            assert!(!state.allow_ssh("a"));
        }
        for trust in [Error::Revoked, Error::PinMismatch] {
            state.record("a", Some(trust.into()));
            state.dialing("a");
            let mut entry = new_entry();
            entry.id = "a".into();
            entry.host = "example.org".into();
            assert!(matches!(
                state.failed(&entry, Failure::Network),
                super::super::ConnectOutcome::DirectFailed {
                    ssh_fallback: false,
                    ..
                }
            ));
            assert_eq!(
                state.denied("a"),
                super::super::ConnectOutcome::DirectFailed {
                    reason: trust.into(),
                    ssh_fallback: false
                }
            );
            assert!(!state.allow_ssh("a"));
        }
        state.record("a", None);
        for transient in [
            Error::Identity,
            Error::Discovery,
            Error::TimedOut,
            Error::Unreachable,
            Error::Limit,
            Error::Disabled,
        ] {
            state.record("a", Some(transient.into()));
            assert!(state.allow_ssh("a"));
            state.record("a", None);
            assert!(!state.allow_ssh("a"));
        }
    }
}
