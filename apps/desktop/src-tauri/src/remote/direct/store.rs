//! The grant and both private keys form one replaceable platform credential. The entries
//! file carries only the presence of a pairing. Replay markers are local and expire.

use std::{
    collections::BTreeMap,
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use octoboard_direct::{CancellationToken, ClientStore, Error, Grant, Target};
use zeroize::Zeroizing;

use super::super::credentials::Store;

type Result<T> = std::result::Result<T, Error>;
type Record = (Grant, Zeroizing<Vec<u8>>);
type Answer<'a, T> = Pin<Box<dyn Future<Output = Result<T>> + Send + 'a>>;

// The application has one instance. Serialize compare-and-replace with removal, including
// a reconnect completing after the owner has forgotten or re-paired a device.
static WRITES: Mutex<()> = Mutex::new(());

pub fn forget(store: &dyn Store, service: &str, id: &str) -> std::result::Result<(), String> {
    let _guard = WRITES
        .lock()
        .map_err(|_| "Credential storage unavailable")?;
    store.delete(&format!("{service}.direct"), id)
}

#[derive(Clone)]
pub struct Vault {
    pub store: &'static dyn Store,
    pub service: String,
    pub id: String,
    pub spent: PathBuf,
    pub replacing: bool,
    pub staging: bool,
    pub install: Arc<tokio::sync::Mutex<()>>,
    pub cancel: CancellationToken,
}

fn markers(path: &Path, now: i64) -> std::result::Result<BTreeMap<String, i64>, super::Failure> {
    let mut markers: BTreeMap<String, i64> = match std::fs::read(path) {
        Ok(raw) => match serde_json::from_slice(&raw) {
            Ok(markers) => markers,
            Err(_) => {
                // Unknown spent links must age out before we accept any more.
                // Write the quarantine first, so an interrupted repair fails closed.
                let quarantine = path.with_extension(format!("invalid-{now}"));
                std::fs::copy(path, quarantine).map_err(|_| Error::Identity)?;
                let blocked = BTreeMap::from([("blocked".to_owned(), now.saturating_add(180_000))]);
                crate::config_dir::write_json(path, &blocked).map_err(|_| Error::Identity)?;
                return Err(super::Failure::ReplayBlocked);
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => BTreeMap::new(),
        Err(_) => return Err(super::Failure::Key),
    };
    markers.retain(|_, end| *end > now);
    if markers.contains_key("blocked") {
        return Err(super::Failure::ReplayBlocked);
    }
    Ok(markers)
}

fn spend(path: &Path, digest: [u8; 32], until: i64, now: i64) -> Result<()> {
    let mut markers = markers(path, now).map_err(|_| Error::Identity)?;
    if until <= now {
        return Err(Error::Expired);
    }
    if markers
        .insert(URL_SAFE_NO_PAD.encode(digest), until)
        .is_some()
    {
        return Err(Error::Invalid);
    }
    crate::config_dir::write_json(path, &markers).map_err(|_| Error::Identity)
}

impl Vault {
    fn record(&self) -> Result<Option<Record>> {
        let Some(raw) = self
            .store
            .get(&self.service, &self.id)
            .map_err(|_| Error::Identity)?
        else {
            return Ok(None);
        };
        let bytes = Zeroizing::new(raw);
        let mut parts = bytes.splitn(2, |b| *b == b'\n');
        let grant: Grant = serde_json::from_slice(parts.next().ok_or(Error::Identity)?)
            .map_err(|_| Error::Identity)?;
        grant.validate()?;
        Ok(Some((
            grant,
            Zeroizing::new(parts.next().ok_or(Error::Identity)?.to_vec()),
        )))
    }
    pub fn grant(&self) -> Result<Grant> {
        let (grant, keys) = self.record()?.ok_or(Error::Identity)?;
        if keys.as_slice() == b"revoked" {
            return Err(Error::Revoked);
        }
        Ok(grant)
    }

    // Keep the pin for a new invitation. A late close from a previous pairing
    // must never revoke the replacement grant.
    pub fn revoke(&self, device: [u8; 32]) -> Result<()> {
        let grant = self.grant()?;
        if device != grant.device {
            return Err(Error::Identity);
        }
        self.write(Some(&grant), &grant, b"revoked")
    }
    fn pin(&self, computer: &[u8; 32]) -> Result<()> {
        match self.record()? {
            None => Ok(()),
            Some((old, _)) if self.replacing && old.computer == *computer => Ok(()),
            _ => Err(Error::PinMismatch),
        }
    }

    // Test write access before spending a link. The probe contains no secret.
    pub async fn preflight(
        &self,
        saved: &super::super::saved::Saved<'_>,
    ) -> std::result::Result<(), super::Failure> {
        let _install = self.install.lock().await;
        self.recover(saved)?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| Error::Expired)?
            .as_millis() as i64;
        let _lock = WRITES.lock().map_err(|_| Error::Identity)?;
        markers(&self.spent, now)?;
        self.probe()?;
        Ok(())
    }

    fn probe(&self) -> Result<()> {
        let _ = self.record()?;
        self.store
            .set(&self.service, "probe", b"probe")
            .map_err(|_| Error::Identity)?;
        self.store
            .delete(&self.service, "probe")
            .map_err(|_| Error::Identity)
    }

    pub(super) fn write(&self, previous: Option<&Grant>, grant: &Grant, keys: &[u8]) -> Result<()> {
        let _guard = WRITES.lock().map_err(|_| Error::Identity)?;
        if self.cancel.is_cancelled() {
            return Err(Error::Cancelled);
        }
        match previous {
            Some(old) if self.grant()? != *old => return Err(Error::Identity),
            None => self.pin(&grant.computer)?,
            _ => {}
        }
        let mut bytes = Zeroizing::new(serde_json::to_vec(grant).map_err(|_| Error::Identity)?);
        bytes.push(b'\n');
        bytes.extend_from_slice(keys);
        self.store
            .set(&self.service, &self.id, &bytes)
            .map_err(|_| Error::Identity)
    }
}

// A single installation runs at a time. The core commits into a separate
// credential after approval. A cancelled or stale approval cannot overwrite
// the device currently saved under the same id.
impl Vault {
    fn stage(&self) -> Self {
        Self {
            id: "pending".into(),
            staging: false,
            replacing: false,
            ..self.clone()
        }
    }
    fn journal(&self) -> PathBuf {
        self.spent.with_file_name("direct-install.json")
    }

    fn recover(&self, saved: &super::super::saved::Saved<'_>) -> Result<()> {
        let path = self.journal();
        let raw = match std::fs::read(&path) {
            Ok(raw) => raw,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(_) => return Err(Error::Identity),
        };
        self.store
            .delete(&self.service, "pending")
            .map_err(|_| Error::Identity)?;
        let Ok(id) = serde_json::from_slice::<String>(&raw) else {
            // No reliable account id remains. Never guess which live credential to delete.
            let bad = path.with_extension(format!("invalid-{}", super::entries::new_id()));
            return std::fs::rename(path, bad).map_err(|_| Error::Identity);
        };
        if !saved
            .read()
            .map_err(|_| Error::Identity)?
            .iter()
            .any(|e| e.id == id && e.direct)
        {
            self.store
                .delete(&self.service, &id)
                .map_err(|_| Error::Identity)?;
        }
        std::fs::remove_file(path).map_err(|_| Error::Identity)
    }

    pub fn recover_if_idle(&self, saved: &super::super::saved::Saved<'_>) -> Result<()> {
        let Ok(_guard) = self.install.try_lock() else {
            return Ok(());
        };
        self.recover(saved)
    }

    pub async fn begin<'a>(
        &'a self,
        saved: &super::super::saved::Saved<'_>,
    ) -> Result<Install<'a>> {
        let guard = self.install.lock().await;
        self.recover(saved)?;
        crate::config_dir::write_json(&self.journal(), &self.id).map_err(|_| Error::Identity)?;
        Ok(Install {
            vault: self,
            _guard: guard,
            undo: false,
        })
    }
}

pub(super) struct Install<'a> {
    vault: &'a Vault,
    _guard: tokio::sync::MutexGuard<'a, ()>,
    undo: bool,
}

impl Install<'_> {
    pub fn publish(&mut self, expected: &Grant) -> Result<()> {
        let (grant, keys) = self.vault.stage().record()?.ok_or(Error::Identity)?;
        if &grant != expected {
            return Err(Error::Identity);
        }
        self.vault.write(None, &grant, &keys)?;
        self.undo = !self.vault.replacing;
        Ok(())
    }
    pub fn finish(mut self) {
        self.undo = false;
    }
}

impl Drop for Install<'_> {
    fn drop(&mut self) {
        let v = self.vault;
        let clean = v.store.delete(&v.service, "pending").is_ok();
        let rolled_back = !self.undo || v.store.delete(&v.service, &v.id).is_ok();
        if !clean || !rolled_back || std::fs::remove_file(v.journal()).is_err() {
            super::log_failure("cleanup pending credential", super::Failure::Key);
        }
    }
}

impl ClientStore for Vault {
    fn spend<'a>(
        &'a self,
        target: &'a Target,
        digest: [u8; 32],
        retain_until: i64,
    ) -> Answer<'a, ()> {
        Box::pin(async move {
            let _guard = WRITES.lock().map_err(|_| Error::Identity)?;
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| Error::Expired)?
                .as_millis() as i64;
            spend(&self.spent, digest, retain_until, now)?;
            self.pin(&target.computer)
        })
    }
    fn load<'a>(&'a self, grant: &'a Grant) -> Answer<'a, Zeroizing<Vec<u8>>> {
        Box::pin(async move {
            let (live, keys) = self.record()?.ok_or(Error::Identity)?;
            if live != *grant {
                return Err(Error::Identity);
            }
            Ok(keys)
        })
    }
    fn commit<'a>(
        &'a self,
        previous: Option<&'a Grant>,
        grant: &'a Grant,
        keys: &'a [u8],
    ) -> Answer<'a, ()> {
        Box::pin(async move {
            if self.staging && previous.is_none() {
                self.pin(&grant.computer)?;
                return self.stage().write(None, grant, keys);
            }
            self.write(previous, grant, keys)
        })
    }
}

#[cfg(test)]
pub(super) fn fixture() -> (Vault, Grant) {
    // A public v1 record, independent of the credentials supplied by each test.
    let grant = serde_json::from_value(serde_json::json!({
        "origin": "wss://direct.example.org",
        "computer": "FLZplQzjdlov9QffqqYQXVrhrmu2htsio2k5MZi5Sz0",
        "device": "6h2zXYPqR7xjSnwUO4eE3lUOtTLfKlNQfY6m1DS9R7o",
        "room": "k4e56LN9zssszNFsi-fvon48Kc065rYtG0US_Ar3Y8s",
        "version": 1,
        "computer_max": 1,
        "client_max": 1,
    }))
    .unwrap();
    let store = Box::leak(Box::<crate::remote::credentials::Memory>::default());
    (
        Vault {
            store,
            service: "test.direct".into(),
            id: "sample".into(),
            spent: PathBuf::new(),
            replacing: false,
            staging: false,
            install: Default::default(),
            cancel: CancellationToken::new(),
        },
        grant,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config_dir::test_support::Scratch;

    #[tokio::test]
    async fn preflight_quarantines_a_bad_journal_and_reports_a_replay_hold_separately() {
        let (mut vault, grant) = fixture();
        let dir = Scratch::new("direct", "quarantine");
        vault.spent = dir.0.join("spent.json");
        let state = crate::remote::RemoteState::default();
        let saved = crate::remote::saved::Saved {
            path: dir.0.join("devices.json"),
            lock: &state.entries,
            connecting: &state.connecting,
            store: vault.store,
            service: "test".into(),
            home: None,
        };
        vault.write(None, &grant, b"current").unwrap();
        vault.stage().write(None, &grant, b"pending").unwrap();
        std::fs::create_dir_all(&dir.0).unwrap();
        std::fs::write(vault.journal(), b"{").unwrap();
        vault.preflight(&saved).await.unwrap();
        assert!(vault.stage().record().unwrap().is_none());
        assert!(vault.grant().unwrap() == grant);
        assert!(std::fs::read_dir(&dir.0).unwrap().flatten().any(|e| e
            .file_name()
            .to_string_lossy()
            .starts_with("direct-install.invalid-")));
        std::fs::write(&vault.spent, b"{").unwrap();
        for _ in 0..2 {
            assert_eq!(
                vault.preflight(&saved).await,
                Err(super::super::Failure::ReplayBlocked)
            );
        }
    }

    #[tokio::test]
    async fn interrupted_installs_do_not_leave_usable_keys_without_an_entry() {
        let (mut vault, grant) = fixture();
        let dir = Scratch::new("direct", "install");
        vault.spent = dir.0.join("spent.json");
        vault.staging = true;
        let kept = crate::remote::RemoteState::default();
        let saved = crate::remote::saved::Saved {
            path: dir.0.join("devices.json"),
            lock: &kept.entries,
            connecting: &kept.connecting,
            store: vault.store,
            service: "test".into(),
            home: None,
        };
        let mut install = vault.begin(&saved).await.unwrap();
        vault.commit(None, &grant, b"new").await.unwrap();
        assert!(vault.record().unwrap().is_none());
        install.publish(&grant).unwrap();
        drop(install);
        assert!(vault.record().unwrap().is_none());
        assert!(vault.stage().record().unwrap().is_none());

        // Recreate the state after a crash between publishing the key and saving the entry.
        crate::config_dir::write_json(&vault.journal(), &vault.id).unwrap();
        vault.write(None, &grant, b"orphan").unwrap();
        vault.recover_if_idle(&saved).unwrap();
        assert!(vault.record().unwrap().is_none());
        assert!(!vault.journal().exists());
    }

    #[tokio::test]
    async fn a_real_invitation_for_another_computer_is_spent_before_dialing() {
        use octoboard_direct::{
            computer::Registration, Client, DeviceKind, DirectClient, Profile, Rendezvous,
            SecretLink,
        };
        use std::sync::Arc;

        let scratch = Scratch::new("direct", "invite");
        let (mut vault, grant) = fixture();
        vault.spent = scratch.0.join("spent.json");
        vault.write(None, &grant, b"existing").unwrap();
        vault.replacing = true;
        let (link, _registration) = Registration::invite(
            &Registration::generate_identity().unwrap(),
            "Studio".into(),
            grant.origin.clone(),
            None,
        )
        .unwrap();
        for expected in [Error::PinMismatch, Error::Invalid] {
            let client =
                DirectClient::new(Arc::new(vault.clone()), Arc::new(Rendezvous::default()));
            let target = client.inspect(link.expose()).unwrap();
            assert_eq!(target.name, "Studio");
            let profile = Profile {
                name: "Laptop".into(),
                kind: DeviceKind::Computer,
            };
            let result = client
                .pair(
                    SecretLink::new(link.expose().to_owned()),
                    profile,
                    CancellationToken::new(),
                )
                .await;
            assert_eq!(result.err(), Some(expected));
            assert!(!std::fs::read_to_string(&vault.spent)
                .unwrap()
                .contains(link.expose()));
            assert_eq!(&**vault.load(&grant).await.unwrap(), b"existing");
        }
    }

    #[test]
    fn a_spent_link_stays_spent_after_reopening_until_the_skew_window_ends() {
        let dir = Scratch::new("direct", "spent");
        let path = dir.0.join("spent.json");
        spend(&path, [9; 32], 151000, 1000).unwrap();
        assert_eq!(spend(&path, [9; 32], 151000, 150999), Err(Error::Invalid));
        assert_eq!(spend(&path, [9; 32], 151000, 151000), Err(Error::Expired));
        spend(&path, [8; 32], 180000, 151000).unwrap();
        assert!(!std::fs::read_to_string(&path)
            .unwrap()
            .contains(&URL_SAFE_NO_PAD.encode([9; 32])));
        std::fs::write(&path, b"{").unwrap();
        assert_eq!(spend(&path, [7; 32], 180000, 151001), Err(Error::Identity));
        assert!(path.with_extension("invalid-151001").exists());
        assert_eq!(spend(&path, [9; 32], 250000, 151002), Err(Error::Identity));
        spend(&path, [9; 32], 400000, 331002).unwrap();
    }

    #[test]
    fn revocation_survives_a_restart_without_releasing_the_target_pin() {
        let (mut vault, grant) = fixture();
        vault.write(None, &grant, b"keys").unwrap();
        vault.revoke(grant.device).unwrap();
        let reopened = vault.clone();
        assert_eq!(reopened.grant().err(), Some(Error::Revoked));
        vault.replacing = true;
        assert_eq!(vault.pin(&[0; 32]), Err(Error::PinMismatch));
        let mut moved = grant.clone();
        moved.origin = "wss://new.example.org".into();
        vault.write(None, &moved, b"replacement").unwrap();
        assert_eq!(vault.grant().unwrap().origin, moved.origin);
        forget(vault.store, "test", "sample").unwrap();
        vault.write(None, &grant, b"replacement").unwrap();
        assert!(vault.grant().is_ok());
    }

    #[tokio::test]
    async fn versions_replace_only_a_live_grant_and_never_touch_an_ssh_key() {
        let (mut vault, grant) = fixture();
        vault.store.set("test", "sample", b"ssh").unwrap();
        vault.commit(None, &grant, b"direct").await.unwrap();
        assert_eq!(&**vault.load(&grant).await.unwrap(), b"direct");
        vault.replacing = true;
        assert_eq!(vault.pin(&[0; 32]), Err(Error::PinMismatch));
        let mut updated = grant.clone();
        updated.computer_max += 1;
        vault
            .commit(Some(&grant), &updated, b"updated")
            .await
            .unwrap();
        assert_eq!(
            vault.commit(Some(&grant), &grant, b"late").await,
            Err(Error::Identity)
        );
        assert_eq!(&**vault.load(&updated).await.unwrap(), b"updated");
        forget(vault.store, "test", "sample").unwrap();
        assert_eq!(
            vault.commit(Some(&updated), &updated, b"late").await,
            Err(Error::Identity)
        );
        assert_eq!(vault.store.get("test", "sample").unwrap().unwrap(), b"ssh");
        assert!(vault.store.get("test.direct", "sample").unwrap().is_none());
    }
}
