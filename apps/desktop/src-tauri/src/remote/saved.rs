//! The saved remote daemons as the application keeps them: the entries' file (`entries`) read and
//! written under one lock, with the device keys that go with the entries (`device_key`) in the
//! credential store. Every change of the saved daemons goes through here: what a connection
//! records (a pinned host key, an installed device key, the owner's no to one), and what the owner
//! asks for (saving, removing, turning the key on or off, taking every key back), each of which
//! takes the device key back from its host where it gives the key up (`key_removal`). A save that
//! names another address of the same account and server gives none up, and one the key cannot serve
//! asks before it does (`entries::key_fate`).
//!
//! A change that looks at whether an entry's key is installed is made only while no connection to
//! that entry's daemon is being made (`hold`): a connection that is installing the key finishes,
//! and records it, before the entry is removed or pointed elsewhere, so that no line is left on a
//! host that no entry says is installed.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Mutex;
use std::task::Poll;

use serde::Serialize;

use super::connect::{Connecting, Making};
use super::credentials::Store;
use super::device_key;
use super::entries::{self, Entry, EntryInput, GiveUpReason, KeyFate, KeyPlace};
use super::key_removal::{
    forget_private_key, place_of, take_back, take_line_back, KeyRemoval, KeyReport, LineRemoval,
};
use super::ssh_config;
use crate::diagnostics::diagnostic;

/// What a change is refused with when its entry is no longer saved.
const REMOVED: &str = "This remote device has been removed.";

/// What a save is refused with when its entry was changed while it was being decided what becomes of
/// its device key.
const CHANGED: &str = "This remote device was changed meanwhile. Save it again.";

/// A saved daemon as it was saved, and what became of the device key the save gave up.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedEntry {
    pub entry: Entry,
    pub key_removal: KeyRemoval,
}

/// What a save asks the owner before it gives up the device key installed for the entry: nothing
/// has been changed yet, on the host, in the credential store or in the entries' file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyGiveUp {
    pub reason: GiveUpReason,
    /// The host and user the key is installed for.
    pub host: String,
    pub user: String,
    /// Given back with the same save where the owner agrees. It stands for what they were shown, so
    /// a saved daemon changed since is asked about again.
    pub confirmation: String,
}

/// How a save ended.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum SaveOutcome {
    Saved(Box<SavedEntry>),
    #[serde(rename_all = "camelCase")]
    KeyInTheWay {
        key_give_up: KeyGiveUp,
    },
}

/// The saved remote daemons and where their device keys are kept.
pub struct Saved<'a> {
    /// The entries' file.
    pub path: PathBuf,
    /// Serializes the reads and writes of the entries' file; never held while a host is spoken to.
    /// A save that gives a device key up removes it from `store` under this lock too.
    pub lock: &'a Mutex<()>,
    /// The daemons a connection is being made to, which a change of their entry waits for.
    pub connecting: &'a Connecting,
    pub store: &'a dyn Store,
    /// The credential store service the device keys are kept under.
    pub service: String,
    /// The home directory whose `.ssh/config` applies to the entries' hosts; none reads no configuration.
    pub home: Option<PathBuf>,
}

impl<'a> Saved<'a> {
    /// The remote daemons the owner has added.
    pub fn list(&self) -> Vec<Entry> {
        let _lock = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        entries::load(&self.path)
    }

    /// The remote daemons the owner has added, or an error where the entries' file is there and
    /// cannot be read ([`entries::read`]): for whoever must not take that for "nothing saved".
    pub(super) fn read(&self) -> Result<Vec<Entry>, String> {
        let _lock = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        entries::read(&self.path)
    }

    /// Changes the entries as `change` does and writes them, unless it refuses. A file that is there
    /// and cannot be read is refused with the reason, never written over: what it holds (the saved
    /// daemons and which of them have this device's key installed) would be lost.
    pub(super) fn change<T>(
        &self,
        change: impl FnOnce(&mut Vec<Entry>) -> Result<T, String>,
    ) -> Result<T, String> {
        self.change_and(change, || ()).map(|(changed, ())| changed)
    }

    /// [`Saved::change`], and then, once the entries are written and before anyone else reads them,
    /// `and`.
    fn change_and<T, U>(
        &self,
        change: impl FnOnce(&mut Vec<Entry>) -> Result<T, String>,
        and: impl FnOnce() -> U,
    ) -> Result<(T, U), String> {
        let _lock = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut all = entries::read(&self.path)?;
        let changed = change(&mut all)?;
        entries::save(&self.path, &all).map_err(|err| err.to_string())?;
        Ok((changed, and()))
    }

    /// Makes the change `record` makes where it says there is one to make, and writes it;
    /// whether it is recorded now. A change that could not be written is logged as `what`, and is
    /// not recorded: the caller undoes what it stood for.
    fn record(&self, what: &str, record: impl FnOnce(&mut Vec<Entry>) -> bool) -> bool {
        let recorded = self.change(|all| {
            if record(all) {
                Ok(())
            } else {
                Err("nothing to record: the entry is gone or names another destination".to_owned())
            }
        });
        match recorded {
            Ok(()) => true,
            Err(err) => {
                diagnostic!("cannot {what}: {err}");
                false
            }
        }
    }

    /// Pins `fingerprint` for the entry `id` once a first connection confirmed by the owner has
    /// authenticated; whether it is pinned now.
    pub fn pin(&self, id: &str, fingerprint: &str) -> bool {
        self.record(&format!("pin the host key of {id}"), |all| {
            entries::pin(all, id, fingerprint)
        })
    }

    /// Switches the entry `id` to the device key installed for `identity` as a line marked `mark`
    /// in the host's `file` at `place`; whether the entry says so now. Where it does not, the
    /// caller takes the line back: an installed key no entry records would stay on the host unseen.
    pub fn use_device_key(
        &self,
        id: &str,
        identity: &str,
        file: &str,
        mark: &str,
        place: KeyPlace,
    ) -> bool {
        self.record(&format!("switch {id} to its device key"), |all| {
            entries::use_device_key(all, id, identity, file, mark, place)
        })
    }

    /// Notes that the device key of the entry `id`, which names `identity`, signed in at `place`;
    /// whether it is noted now.
    pub fn note_key_place(&self, id: &str, identity: &str, place: &KeyPlace) -> bool {
        self.record(
            &format!("note where the device key of {id} signed in"),
            |all| entries::note_key_place(all, id, identity, place),
        )
    }

    /// Remembers that the owner said no to this device's key for the entry `id`; whether it is
    /// remembered now.
    pub fn decline_device_key(&self, id: &str) -> bool {
        self.record(
            &format!("remember the declined device key of {id}"),
            |all| entries::decline_device_key(all, id),
        )
    }

    /// Notes the owner's no for the entry `id` before anything is done about it, an installed key
    /// still shown as installed; whether it is noted now.
    pub fn note_declined_device_key(&self, id: &str) -> bool {
        self.record(&format!("note the declined device key of {id}"), |all| {
            entries::note_declined_device_key(all, id)
        })
    }

    /// The entry `id` as it is saved, held: no connection to its daemon is being made, and none
    /// begins until what is returned with it is dropped. `None` where it is not saved.
    pub async fn hold(&self, id: &str) -> Option<(Entry, Making<'a>)> {
        loop {
            let entry = self.list().into_iter().find(|entry| entry.id == id)?;
            let making = self.connecting.wait_and_begin(&entry.identity()).await;
            // The entry may have been pointed elsewhere, or removed, while this waited.
            let now = self.list().into_iter().find(|entry| entry.id == id)?;
            if now.identity() == entry.identity() {
                return Some((now, making));
            }
        }
    }

    /// The entry `id` held as [`Saved::hold`] does, and the entry `beside` held with it, where that
    /// one is saved: neither is changed, removed or connected to until what is returned with them is
    /// dropped. Two entries of one identity are held as one, and the identities are always taken in
    /// one order, so that two such holds never wait for each other.
    pub async fn hold_both(
        &self,
        id: &str,
        beside: &str,
    ) -> Option<(Entry, Option<Entry>, Vec<Making<'a>>)> {
        let saved_now = || {
            let all = self.list();
            let find = |id: &str| all.iter().find(|entry| entry.id == id).cloned();
            Some((find(id)?, find(beside)))
        };
        let identities = |entry: &Entry, beside: &Option<Entry>| {
            let mut all: Vec<String> = std::iter::once(entry)
                .chain(beside)
                .map(Entry::identity)
                .collect();
            all.sort();
            all.dedup();
            all
        };
        loop {
            let (entry, other) = saved_now()?;
            let wanted = identities(&entry, &other);
            let mut held = Vec::new();
            for identity in &wanted {
                held.push(self.connecting.wait_and_begin(identity).await);
            }
            // Either may have been pointed elsewhere, or removed, while this waited.
            let (entry, other) = saved_now()?;
            if identities(&entry, &other) == wanted {
                return Some((entry, other, held));
            }
        }
    }

    /// Saves a remote daemon, new or changed. A device key installed for the entry goes on being used
    /// where the save names another address of the same account and server (`entries::key_fate`): no
    /// host is spoken to, and the next connection signs in with it. Where the key cannot serve the
    /// entry as it would be saved, nothing is changed until the owner has agreed to give it up,
    /// `confirmed` being the `KeyGiveUp::confirmation` they were asked with. The entry is then
    /// written first, so that a save that fails leaves the key where it was, and the key taken back
    /// after it: an application that ends in between leaves a line on the host that nothing here
    /// names, of a key whose private half is gone.
    pub async fn save(
        &self,
        input: EntryInput,
        confirmed: Option<&str>,
    ) -> Result<SaveOutcome, String> {
        let held = match &input.id {
            Some(id) => self.hold(id).await,
            None => None,
        };
        // What the save would come to, so that an entry that is refused asks nothing.
        let planned = entries::upsert(&mut self.read()?, input.clone(), String::new)?;
        let Some((previous, _making)) = held else {
            let entry = self.change(|all| entries::upsert(all, input, entries::new_id))?;
            return Ok(saved_with(entry, KeyRemoval::nothing()));
        };
        let home = self.home.as_deref();
        let user_of = |entry: &Entry| ssh_config::user_of(home, entry);
        let fate = entries::key_fate(&previous, &planned, input.auth, user_of);
        if let KeyFate::GivenUp(reason) = fate {
            let key_give_up = give_up_question(home, &previous, &planned, reason)?;
            if confirmed != Some(key_give_up.confirmation.as_str()) {
                return Ok(SaveOutcome::KeyInTheWay { key_give_up });
            }
        }
        // A key kept for an entry that does not sign in with it is of no use at another destination.
        let unused = !previous.has_device_key() && planned.outlives_device_key_of(&previous);
        let gives_up = unused || matches!(fate, KeyFate::GivenUp(_));
        let key = if gives_up && previous.has_device_key() {
            device_key::load(self.store, &self.service, &previous.id)
        } else {
            None
        };
        let write = |all: &mut Vec<Entry>| {
            if previous.has_device_key() && !all.contains(&previous) {
                return Err(CHANGED.to_owned());
            }
            let entry = entries::upsert(all, input, entries::new_id)?;
            let decided = match &fate {
                KeyFate::Unchanged => Some(entry),
                KeyFate::Kept(place) => {
                    entries::keep_device_key(all, &previous.id, &previous.device_key, place)
                }
                KeyFate::GivenUp(_) => entries::give_up_device_key(all, &previous.id),
            };
            decided.ok_or_else(|| REMOVED.to_owned())
        };
        // The private key goes before the lock does: a connection made to the entry as it is now
        // saved reads it under the lock first, and must neither find that key nor lose one of its own.
        let (entry, private_key_left) = self.change_and(write, || {
            gives_up
                .then(|| forget_private_key(self.store, &self.service, home, &previous))
                .flatten()
        })?;
        let line = if gives_up {
            take_line_back(home, &previous, key).await
        } else {
            LineRemoval::NotInstalled
        };
        let removal = KeyRemoval {
            line,
            private_key_left,
        };
        Ok(saved_with(entry, removal))
    }

    /// Removes the remote daemon `id`, its device key taken back first.
    pub async fn remove(&self, id: &str) -> Result<KeyRemoval, String> {
        let held = self.hold(id).await;
        if let Some((entry, _)) = &held {
            if entry.direct {
                super::direct::forget(self.store, &self.service, id)?;
            }
        }
        let removal = match &held {
            Some((entry, _)) if entry.host.is_empty() => KeyRemoval::nothing(),
            Some((entry, _)) => {
                take_back(self.store, &self.service, self.home.as_deref(), entry).await
            }
            None => KeyRemoval::nothing(),
        };
        self.change(|all| {
            all.retain(|entry| entry.id != id);
            Ok(())
        })?;
        Ok(removal)
    }

    /// Turns this device's key on or off for the remote daemon `id`. Off takes an installed key
    /// back and keeps the entry, which signs in with a password until the owner chooses otherwise
    /// and is not asked about the key; on has its next connection ask before installing one.
    pub async fn set_device_key(&self, id: &str, enabled: bool) -> Result<KeyRemoval, String> {
        if enabled {
            return self.change(|all| {
                entries::allow_device_key(all, id)
                    .then(KeyRemoval::nothing)
                    .ok_or_else(|| REMOVED.to_owned())
            });
        }
        // A file that cannot be read says so, rather than that the daemon has been removed.
        self.read()?;
        let (entry, _held) = self.hold(id).await.ok_or_else(|| REMOVED.to_owned())?;
        let removal = take_back(self.store, &self.service, self.home.as_deref(), &entry).await;
        self.change(|all| {
            entries::decline_device_key(all, id);
            Ok(())
        })?;
        Ok(removal)
    }

    /// Whether anything of this device's key is kept for `entry`: the key is installed on its
    /// host, or, for an entry that does not sign in with it, the credential store still holds a
    /// private half (one it did not remove when the key was turned off).
    fn keeps_device_key(&self, entry: &Entry) -> bool {
        !entry.host.is_empty()
            && (entry.has_device_key()
                || matches!(self.store.get(&self.service, &entry.id), Ok(Some(_))))
    }

    /// The saved daemons anything of this device's key is kept for: what
    /// [`Saved::remove_all_device_keys`] takes back. An error where the entries' file is there and
    /// cannot be read: which keys are installed is then not known, which is not "none".
    pub fn with_device_key(&self) -> Result<Vec<Entry>, String> {
        let all = {
            let _lock = self.lock.lock().unwrap_or_else(|e| e.into_inner());
            entries::read(&self.path)?
        };
        Ok(all
            .into_iter()
            .filter(|entry| self.keeps_device_key(entry))
            .collect())
    }

    /// Takes back the device key of every saved daemon that has one installed, the hosts spoken to
    /// side by side so that one that does not answer holds up no other, and turns the key off for
    /// each of them; and removes the private half the credential store still holds for a saved
    /// daemon that does not sign in with the key: what the clean-up before an uninstall runs. The
    /// report has one line per saved daemon anything was kept for, in the order they are saved in;
    /// a saved daemon without is left as it is. An error, with nothing taken back, where the
    /// entries' file cannot be read ([`Saved::with_device_key`]).
    pub async fn remove_all_device_keys(&self) -> Result<Vec<KeyReport>, String> {
        let taking: Vec<Pin<Box<dyn Future<Output = Option<KeyReport>> + Send + '_>>> = self
            .with_device_key()?
            .into_iter()
            .map(|listed| {
                let one: Pin<Box<dyn Future<Output = Option<KeyReport>> + Send + '_>> =
                    Box::pin(async move {
                        // Read again once held: its key may have been taken back meanwhile.
                        let (entry, _held) = self.hold(&listed.id).await?;
                        if !self.keeps_device_key(&entry) {
                            return None;
                        }
                        let on_server = entry.has_device_key();
                        let place = place_of(self.home.as_deref(), &entry);
                        let removal =
                            take_back(self.store, &self.service, self.home.as_deref(), &entry)
                                .await;
                        if on_server {
                            self.decline_device_key(&entry.id);
                        }
                        Some(KeyReport {
                            id: entry.id,
                            name: entry.name,
                            host: place.host,
                            user: place.user,
                            on_server,
                            removal,
                        })
                    });
                one
            })
            .collect();
        Ok(all_of(taking).await.into_iter().flatten().collect())
    }
}

/// What the owner is asked before the device key installed for `previous` is given up, for `reason`,
/// by a save that makes `planned` of it.
fn give_up_question(
    home: Option<&Path>,
    previous: &Entry,
    planned: &Entry,
    reason: GiveUpReason,
) -> Result<KeyGiveUp, String> {
    let place = place_of(home, previous);
    let shown = (previous, reason, &place, ssh_config::user_of(home, planned));
    let confirmation = serde_json::to_string(&shown).map_err(|err| err.to_string())?;
    Ok(KeyGiveUp {
        reason,
        host: place.host,
        user: place.user,
        confirmation,
    })
}

fn saved_with(entry: Entry, key_removal: KeyRemoval) -> SaveOutcome {
    SaveOutcome::Saved(Box::new(SavedEntry { entry, key_removal }))
}

/// Runs `pending` side by side until every one of them has finished; what each came to, in their
/// order.
async fn all_of<T>(mut pending: Vec<Pin<Box<dyn Future<Output = T> + Send + '_>>>) -> Vec<T> {
    let mut finished: Vec<Option<T>> = pending.iter().map(|_| None).collect();
    std::future::poll_fn(|context| {
        let mut waiting = false;
        for (slot, future) in finished.iter_mut().zip(pending.iter_mut()) {
            if slot.is_some() {
                continue;
            }
            match future.as_mut().poll(context) {
                Poll::Ready(value) => *slot = Some(value),
                Poll::Pending => waiting = true,
            }
        }
        if waiting {
            Poll::Pending
        } else {
            Poll::Ready(())
        }
    })
    .await;
    finished.into_iter().flatten().collect()
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::credentials::Memory;
    use super::super::device_key::KeepingStore;
    use super::super::entries::{Auth, DeviceKey, FILE_NAME};
    use super::super::key_removal::test_support::{
        host, installed, keys_file, left, OTHERS, SERVICE,
    };
    use super::super::key_removal::{LineRemoval, PrivateKeyLeft};
    use super::*;
    use crate::config_dir::test_support::Scratch;
    use crate::test_support::ClosedPort;

    const REMOVED_KEY: KeyRemoval = KeyRemoval {
        line: LineRemoval::Removed,
        private_key_left: None,
    };

    /// What a `Saved` borrows, kept by the test: the lock and the connections being made.
    #[derive(Default)]
    struct Kept {
        lock: Mutex<()>,
        connecting: Connecting,
    }

    /// The saved daemons kept in `home`, holding `entries`.
    fn saved<'a>(
        kept: &'a Kept,
        home: &Scratch,
        store: &'a dyn Store,
        entries: &[Entry],
    ) -> Saved<'a> {
        let path = home.0.join(FILE_NAME);
        entries::save(&path, entries).unwrap();
        Saved {
            path,
            lock: &kept.lock,
            connecting: &kept.connecting,
            store,
            service: SERVICE.into(),
            home: None,
        }
    }

    fn input(entry: &Entry) -> EntryInput {
        EntryInput {
            id: Some(entry.id.clone()),
            name: entry.name.clone(),
            host: entry.host.clone(),
            port: entry.port,
            user: entry.user.clone(),
            auth: entry.auth,
            key_path: entry.key_path.clone(),
            fingerprint: entry.fingerprint.clone(),
            octoboardd_path: entry.octoboardd_path.clone(),
        }
    }

    /// Saves `input`, which asks nothing.
    async fn save(saved: &Saved<'_>, input: EntryInput) -> SavedEntry {
        match saved.save(input, None).await.unwrap() {
            SaveOutcome::Saved(saved) => *saved,
            asked => panic!("{asked:?}"),
        }
    }

    /// Saves `input`, which is to ask before it gives the key up; what it asks.
    async fn asked(saved: &Saved<'_>, input: EntryInput, confirmed: Option<&str>) -> KeyGiveUp {
        match saved.save(input, confirmed).await.unwrap() {
            SaveOutcome::KeyInTheWay { key_give_up } => key_give_up,
            saved => panic!("{saved:?}"),
        }
    }

    /// Saves `input` as the owner does who agrees to give the key up.
    async fn agreed(saved: &Saved<'_>, input: EntryInput) -> SavedEntry {
        let question = asked(saved, input.clone(), None).await;
        match saved
            .save(input, Some(&question.confirmation))
            .await
            .unwrap()
        {
            SaveOutcome::Saved(saved) => *saved,
            asked => panic!("{asked:?}"),
        }
    }

    fn held_keys(home: &Scratch) -> String {
        std::fs::read_to_string(keys_file(home)).unwrap()
    }

    #[tokio::test]
    async fn removing_a_saved_daemon_takes_its_key_back_first() {
        let (server, home) = host("remove").await;
        let (store, kept) = (Memory::default(), Kept::default());
        let entry = installed(&store, "a", server.port, &server.fingerprint, Some(&home));
        let saved = saved(&kept, &home, &store, &[entry]);
        assert_eq!(saved.remove("a").await, Ok(REMOVED_KEY));
        assert_eq!(held_keys(&home), OTHERS);
        assert!(saved.list().is_empty());
        assert!(store.accounts().is_empty());
        // One that is no longer saved has nothing to take back.
        assert_eq!(saved.remove("a").await, Ok(KeyRemoval::nothing()));
    }

    #[tokio::test]
    async fn removing_a_saved_daemon_whose_host_is_gone_removes_it_and_tells_of_the_line() {
        let home = Scratch::new("remote-saved", "remove-gone");
        std::fs::create_dir_all(&home.0).unwrap();
        let closed = ClosedPort::new();
        let (store, kept) = (Memory::default(), Kept::default());
        let entry = installed(&store, "a", closed.port(), "SHA256:x", None);
        let saved = saved(&kept, &home, &store, std::slice::from_ref(&entry));
        left(&entry, &saved.remove("a").await.unwrap().line);
        assert!(saved.list().is_empty());
        assert!(store.accounts().is_empty());
    }

    #[tokio::test]
    async fn removing_a_saved_daemon_whose_private_key_the_store_keeps_tells_of_the_item() {
        let (server, home) = host("remove-locked").await;
        let (store, kept) = (KeepingStore::default(), Kept::default());
        let entry = installed(&store, "a", server.port, &server.fingerprint, Some(&home));
        let saved = saved(&kept, &home, &store, &[entry]);
        let removal = saved.remove("a").await.unwrap();
        assert_eq!(removal.line, LineRemoval::Removed);
        // The saved daemon is removed all the same, and the item it leaves is named, not orphaned
        // in silence.
        assert_eq!(
            removal.private_key_left,
            Some(PrivateKeyLeft {
                service: SERVICE.into(),
                account: "a".into(),
                host: "127.0.0.1".into(),
                user: "owner".into(),
                detail: "the keychain is locked".into(),
            })
        );
        assert!(saved.list().is_empty());
    }

    #[tokio::test]
    async fn two_saved_daemons_held_together_keep_both_from_changing_and_never_wait_in_a_ring() {
        let (server, home) = host("hold-both").await;
        let (store, kept) = (Memory::default(), Kept::default());
        let a = installed(&store, "a", server.port, &server.fingerprint, Some(&home));
        let b = Entry {
            host: "localhost".into(),
            ..installed(&store, "b", server.port, &server.fingerprint, Some(&home))
        };
        // Names the same destination as `a`.
        let twin = Entry {
            id: "twin".into(),
            ..a.clone()
        };
        let saved = saved(&kept, &home, &store, &[a.clone(), b.clone(), twin.clone()]);
        let held = saved.hold_both("b", "a").await.unwrap();
        assert_eq!((&held.0, held.1.as_ref()), (&b, Some(&a)));
        // Neither is removed, and the pair is not held the other way round, while it is held.
        let mut asked = std::task::Context::from_waker(std::task::Waker::noop());
        let mut removing = Box::pin(saved.remove("a"));
        assert!(removing.as_mut().poll(&mut asked).is_pending());
        let mut crossed = Box::pin(saved.hold_both("a", "b"));
        assert!(crossed.as_mut().poll(&mut asked).is_pending());
        drop(held);
        drop(crossed);
        assert_eq!(removing.await, Ok(REMOVED_KEY));
        // Two entries of one destination are one hold; one that is gone is held as nothing.
        let one = saved.hold_both("twin", "twin").await.unwrap();
        assert_eq!(one.2.len(), 1);
        drop(one);
        let gone = saved.hold_both("b", "a").await.unwrap();
        assert_eq!((gone.1, gone.2.len()), (None, 1));
        assert!(saved.hold_both("a", "b").await.is_none());
    }

    #[tokio::test]
    async fn pointing_a_saved_daemon_at_another_account_takes_its_key_back_once_agreed() {
        let (server, home) = host("repoint").await;
        let (store, kept) = (Memory::default(), Kept::default());
        let entry = installed(&store, "a", server.port, &server.fingerprint, Some(&home));
        let saved = saved(&kept, &home, &store, std::slice::from_ref(&entry));
        // A change that keeps the destination keeps the key.
        let mut renamed = input(&entry);
        renamed.name = "Renamed".into();
        let same = save(&saved, renamed).await;
        assert_eq!(same.key_removal, KeyRemoval::nothing());
        assert_eq!(same.entry.auth, Auth::Device);
        let before = (held_keys(&home), saved.list());
        // An entry that is refused asks nothing, and says what is wrong with it.
        let mut refused = input(&entry);
        refused.user = "other".into();
        refused.host = " ".into();
        assert_eq!(
            saved.save(refused, None).await,
            Err("The host is missing or contains spaces.".to_owned())
        );
        // Another user is another account: the owner is asked, and nothing has changed until then.
        let mut moved = input(&entry);
        moved.user = "other".into();
        let question = asked(&saved, moved.clone(), None).await;
        assert_eq!(question.reason, GiveUpReason::Account);
        assert_eq!(
            (question.host.as_str(), question.user.as_str()),
            ("127.0.0.1", "owner")
        );
        assert_eq!((held_keys(&home), saved.list()), before);
        assert_eq!(store.accounts(), ["a"]);
        assert_eq!(server.connections(), 0);
        let moved = agreed(&saved, moved).await;
        assert_eq!(moved.key_removal, REMOVED_KEY);
        assert_eq!(moved.entry.auth, Auth::Password);
        assert_eq!(moved.entry.device_key, DeviceKey::default());
        assert_eq!(held_keys(&home), OTHERS);
        assert!(store.accounts().is_empty());
        assert_eq!(saved.list(), [moved.entry]);
    }

    #[tokio::test]
    async fn another_address_of_the_same_account_keeps_the_key_and_speaks_to_no_host() {
        let (server, home) = host("move").await;
        let (store, kept) = (Memory::default(), Kept::default());
        let entry = installed(&store, "a", server.port, &server.fingerprint, Some(&home));
        let saved = saved(&kept, &home, &store, std::slice::from_ref(&entry));
        let lines = held_keys(&home);
        let closed = ClosedPort::new();
        let mut current = entry.clone();
        // The host, then the port, then both, none of which has been connected to.
        for (name, port) in [
            ("box.example", entry.port),
            ("box.example", Some(closed.port())),
            ("127.0.0.1", Some(closed.port())),
        ] {
            let mut moved = input(&current);
            moved.host = name.into();
            moved.port = port;
            let moved = save(&saved, moved).await;
            assert_eq!(moved.key_removal, KeyRemoval::nothing());
            current = moved.entry;
            assert_eq!(current.auth, Auth::Device);
            assert_eq!(current.fingerprint, entry.fingerprint);
            assert_eq!(current.device_key.file, entry.device_key.file);
            // It is still noted where it last signed in, however often the address changes.
            assert_eq!(
                current.device_key.place,
                Some(entry.key_place("owner".into()))
            );
            assert_eq!(saved.list(), std::slice::from_ref(&current));
        }
        assert_eq!(held_keys(&home), lines);
        assert_eq!(store.accounts(), ["a"]);
        assert_eq!(server.connections(), 0);
        // The address was wrong: the key is still taken back from where it is installed.
        assert_eq!(saved.set_device_key("a", false).await, Ok(REMOVED_KEY));
        assert_eq!(held_keys(&home), OTHERS);
        assert!(store.accounts().is_empty());
    }

    #[tokio::test]
    async fn a_key_whose_old_address_is_gone_is_taken_back_at_the_new_one() {
        let (server, home) = host("move-gone").await;
        let (store, kept) = (Memory::default(), Kept::default());
        let closed = ClosedPort::new();
        let entry = installed(&store, "a", closed.port(), &server.fingerprint, Some(&home));
        let saved = saved(&kept, &home, &store, std::slice::from_ref(&entry));
        let mut moved = input(&entry);
        moved.port = Some(server.port);
        save(&saved, moved).await;
        assert_eq!(saved.remove("a").await, Ok(REMOVED_KEY));
        assert_eq!(held_keys(&home), OTHERS);
    }

    #[tokio::test]
    async fn a_key_whose_old_address_another_server_answers_at_is_taken_back_at_the_new_one() {
        let (server, home) = host("move-taken").await;
        let (stranger, strange_home) = host("move-stranger").await;
        std::fs::write(keys_file(&strange_home), OTHERS).unwrap();
        let (store, kept) = (Memory::default(), Kept::default());
        let entry = installed(&store, "a", stranger.port, &server.fingerprint, Some(&home));
        let saved = saved(&kept, &home, &store, std::slice::from_ref(&entry));
        let mut moved = input(&entry);
        moved.port = Some(server.port);
        save(&saved, moved).await;
        assert_eq!(saved.set_device_key("a", false).await, Ok(REMOVED_KEY));
        assert_eq!(held_keys(&home), OTHERS);
        assert_eq!(held_keys(&strange_home), OTHERS);
    }

    #[tokio::test]
    async fn an_entry_no_longer_held_to_the_host_key_of_its_device_key_asks_first() {
        let (server, home) = host("repin").await;
        let (store, kept) = (Memory::default(), Kept::default());
        let entry = installed(&store, "a", server.port, &server.fingerprint, Some(&home));
        let saved = saved(&kept, &home, &store, std::slice::from_ref(&entry));
        for fingerprint in [None, Some("SHA256:other".to_owned())] {
            for host in ["127.0.0.1", "box.example"] {
                let mut changed = input(&entry);
                changed.fingerprint.clone_from(&fingerprint);
                changed.host = host.into();
                let question = asked(&saved, changed, None).await;
                assert_eq!(question.reason, GiveUpReason::HostKey);
            }
        }
        assert_eq!(saved.list(), std::slice::from_ref(&entry));
        assert_eq!(server.connections(), 0);
        // The key is taken back under the host key it was installed under, not the one given.
        let mut changed = input(&entry);
        changed.fingerprint = None;
        let changed = agreed(&saved, changed).await;
        assert_eq!(changed.key_removal, REMOVED_KEY);
        assert_eq!(changed.entry.auth, Auth::Password);
        assert_eq!(changed.entry.fingerprint, None);
        assert_eq!(held_keys(&home), OTHERS);
    }

    #[tokio::test]
    async fn the_account_is_the_one_the_ssh_configuration_resolves() {
        let home = Scratch::new("remote-saved", "accounts");
        std::fs::create_dir_all(home.0.join(".ssh")).unwrap();
        std::fs::write(
            home.0.join(".ssh/config"),
            "Host lan tail\n  User owner\nHost guest\n  User guest\n",
        )
        .unwrap();
        let (store, kept) = (Memory::default(), Kept::default());
        let entry = Entry {
            host: "lan".into(),
            port: None,
            user: String::new(),
            ..installed(&store, "a", 22, "SHA256:x", None)
        };
        let saved = Saved {
            home: Some(home.0.clone()),
            ..saved(&kept, &home, &store, std::slice::from_ref(&entry))
        };
        let pointed = |host: &str, user: &str| EntryInput {
            host: host.into(),
            user: user.into(),
            ..input(&entry)
        };
        // The same account, whether it is written on the form or left to the configuration.
        for (host, user) in [("tail", ""), ("lan", "owner"), ("guest", "owner")] {
            let moved = save(&saved, pointed(host, user)).await;
            assert_eq!(moved.entry.auth, Auth::Device, "{user}@{host}");
        }
        for (host, user) in [("guest", ""), ("tail", "guest")] {
            let question = asked(&saved, pointed(host, user), None).await;
            assert_eq!(question.reason, GiveUpReason::Account, "{user}@{host}");
            assert_eq!(
                (question.host.as_str(), question.user.as_str()),
                ("lan", "owner")
            );
        }
        assert_eq!(store.accounts(), ["a"]);
    }

    #[tokio::test]
    async fn a_save_that_cannot_be_written_leaves_the_key_where_it_was() {
        use std::os::unix::fs::PermissionsExt;
        let (server, home) = host("unwritten").await;
        let (store, kept) = (Memory::default(), Kept::default());
        let entry = installed(&store, "a", server.port, &server.fingerprint, Some(&home));
        let saved = saved(&kept, &home, &store, std::slice::from_ref(&entry));
        let lines = held_keys(&home);
        let mut moved = input(&entry);
        moved.user = "other".into();
        let question = asked(&saved, moved.clone(), None).await;
        std::fs::set_permissions(&home.0, std::fs::Permissions::from_mode(0o500)).unwrap();
        let failed = saved.save(moved, Some(&question.confirmation)).await;
        std::fs::set_permissions(&home.0, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(failed.is_err());
        assert_eq!(saved.list(), [entry]);
        assert_eq!(held_keys(&home), lines);
        assert_eq!(store.accounts(), ["a"]);
        assert_eq!(server.connections(), 0);
    }

    #[tokio::test]
    async fn an_agreement_given_for_what_was_saved_before_a_change_is_asked_for_again() {
        let (server, home) = host("stale").await;
        let (store, kept) = (Memory::default(), Kept::default());
        let entry = installed(&store, "a", server.port, &server.fingerprint, Some(&home));
        let saved = saved(&kept, &home, &store, std::slice::from_ref(&entry));
        let lines = held_keys(&home);
        let mut moved = input(&entry);
        moved.user = "other".into();
        let first = asked(&saved, moved.clone(), None).await;
        // The saved daemon is changed while the question is open.
        let mut renamed = input(&entry);
        renamed.name = "Renamed".into();
        save(&saved, renamed).await;
        let again = asked(&saved, moved, Some(&first.confirmation)).await;
        assert_ne!(again.confirmation, first.confirmation);
        assert_eq!(held_keys(&home), lines);
        assert_eq!(store.accounts(), ["a"]);
        assert_eq!(saved.list()[0].name, "Renamed");
    }

    #[test]
    fn how_a_save_ended_is_named_for_the_ui() {
        let store = Memory::default();
        let entry = installed(&store, "a", 22, "SHA256:x", None);
        let done = serde_json::to_value(saved_with(entry, KeyRemoval::nothing())).unwrap();
        assert_eq!(done["entry"]["id"], "a");
        assert_eq!(done["keyRemoval"]["line"]["result"], "not_installed");
        let asked = |reason| {
            serde_json::to_value(SaveOutcome::KeyInTheWay {
                key_give_up: KeyGiveUp {
                    reason,
                    host: "h".into(),
                    user: "u".into(),
                    confirmation: "c".into(),
                },
            })
            .unwrap()
        };
        for (reason, name) in [
            (GiveUpReason::Account, "account"),
            (GiveUpReason::HostKey, "host_key"),
            (GiveUpReason::SignIn, "sign_in"),
        ] {
            assert_eq!(
                asked(reason),
                serde_json::json!({"keyGiveUp": {
                    "reason": name, "host": "h", "user": "u", "confirmation": "c"
                }})
            );
        }
    }

    #[tokio::test]
    async fn saving_an_entry_to_sign_in_another_way_takes_its_key_back_once_agreed() {
        let (server, home) = host("another-way").await;
        let (store, kept) = (Memory::default(), Kept::default());
        let entry = installed(&store, "a", server.port, &server.fingerprint, Some(&home));
        let saved = saved(&kept, &home, &store, std::slice::from_ref(&entry));
        // As a form does whose sign-in was chosen before a connection installed the key.
        let mut password = input(&entry);
        password.auth = Auth::Password;
        let question = asked(&saved, password.clone(), None).await;
        assert_eq!(question.reason, GiveUpReason::SignIn);
        assert_eq!(store.accounts(), ["a"]);
        let changed = agreed(&saved, password).await;
        assert_eq!(changed.key_removal, REMOVED_KEY);
        assert_eq!(held_keys(&home), OTHERS);
        assert!(store.accounts().is_empty());
    }

    #[tokio::test]
    async fn a_key_kept_for_a_destination_the_entry_leaves_goes_though_it_was_never_installed() {
        let home = Scratch::new("remote-saved", "stray");
        std::fs::create_dir_all(&home.0).unwrap();
        let closed = ClosedPort::new();
        let (store, kept) = (Memory::default(), Kept::default());
        // A key made for an install that did not complete: the entry signs in with a password.
        let entry = Entry {
            auth: Auth::Password,
            device_key: DeviceKey::default(),
            ..installed(&store, "a", closed.port(), "SHA256:x", None)
        };
        let saved = saved(&kept, &home, &store, std::slice::from_ref(&entry));
        let mut moved = input(&entry);
        moved.user = "other".into();
        assert_eq!(save(&saved, moved).await.key_removal, KeyRemoval::nothing());
        assert!(store.accounts().is_empty());
    }

    #[tokio::test]
    async fn turning_the_key_off_takes_it_back_keeps_the_saved_daemon_and_on_asks_again() {
        let (server, home) = host("switch").await;
        let (store, kept) = (Memory::default(), Kept::default());
        let entry = installed(&store, "a", server.port, &server.fingerprint, Some(&home));
        let saved = saved(&kept, &home, &store, &[entry]);
        assert_eq!(saved.set_device_key("a", false).await, Ok(REMOVED_KEY));
        assert_eq!(held_keys(&home), OTHERS);
        assert!(store.accounts().is_empty());
        let now = saved.list();
        assert_eq!(now.len(), 1);
        assert_eq!(now[0].auth, Auth::Password);
        assert!(now[0].device_key.declined);
        // Off again, with nothing installed, there is nothing to take back.
        assert_eq!(
            saved.set_device_key("a", false).await,
            Ok(KeyRemoval::nothing())
        );
        // On: the next connection asks, and nothing is installed by the switch itself.
        assert_eq!(
            saved.set_device_key("a", true).await,
            Ok(KeyRemoval::nothing())
        );
        let now = saved.list();
        assert!(!now[0].device_key.declined);
        assert_eq!(now[0].auth, Auth::Password);
        assert_eq!(held_keys(&home), OTHERS);
        // A saved daemon that is gone says so, either way.
        for enabled in [true, false] {
            assert_eq!(
                saved.set_device_key("gone", enabled).await,
                Err("This remote device has been removed.".to_owned())
            );
        }
    }

    #[tokio::test]
    async fn every_installed_key_is_taken_back_at_once_and_the_other_saved_daemons_left_alone() {
        let (server, home) = host("all").await;
        let closed = ClosedPort::new();
        let (store, kept) = (Memory::default(), Kept::default());
        let reachable = installed(&store, "a", server.port, &server.fingerprint, Some(&home));
        let gone = installed(&store, "b", closed.port(), "SHA256:x", None);
        // A key an earlier build installed, on the same host as the first: the two are the same
        // daemon, and are taken back one after the other.
        let earlier = Entry {
            device_key: DeviceKey::default(),
            ..installed(&store, "c", server.port, &server.fingerprint, Some(&home))
        };
        // One whose key was turned off earlier, the credential store keeping its private half.
        let left_behind = Entry {
            id: "f".into(),
            auth: Auth::Password,
            device_key: DeviceKey {
                declined: true,
                ..DeviceKey::default()
            },
            ..reachable.clone()
        };
        store.set(SERVICE, "f", b"a private half").unwrap();
        // Two without a key: one never asked, one that said no.
        let unasked = Entry {
            id: "d".into(),
            auth: Auth::Password,
            device_key: DeviceKey::default(),
            ..reachable.clone()
        };
        let declined = Entry {
            id: "e".into(),
            auth: Auth::Key,
            key_path: Some("~/.ssh/id_ed25519".into()),
            device_key: DeviceKey {
                declined: true,
                ..DeviceKey::default()
            },
            ..reachable.clone()
        };
        let all = [
            reachable,
            gone.clone(),
            earlier,
            unasked.clone(),
            declined.clone(),
            left_behind.clone(),
        ];
        let saved = saved(&kept, &home, &store, &all);
        assert_eq!(
            saved
                .with_device_key()
                .unwrap()
                .iter()
                .map(|entry| entry.id.as_str())
                .collect::<Vec<_>>(),
            ["a", "b", "c", "f"]
        );
        let reports = saved.remove_all_device_keys().await.unwrap();
        assert_eq!(
            reports
                .iter()
                .map(|report| (report.id.as_str(), report.on_server))
                .collect::<Vec<_>>(),
            [("a", true), ("b", true), ("c", true), ("f", false)]
        );
        // The private half kept without a key on the host is removed, with no host spoken to.
        assert_eq!(reports[3].removal, KeyRemoval::nothing());
        assert_eq!(reports[0].removal, REMOVED_KEY);
        assert_eq!(
            (reports[0].name.as_str(), reports[0].host.as_str()),
            ("server a", "127.0.0.1")
        );
        left(&gone, &reports[1].removal.line);
        assert_eq!(reports[2].removal, REMOVED_KEY);
        assert_eq!(held_keys(&home), OTHERS);
        assert!(store.accounts().is_empty());
        // The saved daemons stay: those that had a key have it turned off, and the others are as
        // they were, a daemon that was never asked still to be asked.
        let now = saved.list();
        assert_eq!(now.len(), 6);
        assert!(now[..3]
            .iter()
            .all(|entry| entry.auth == Auth::Password && entry.device_key.declined));
        assert_eq!(now[3..], [unasked, declined, left_behind]);
        // Nothing is left to take back.
        assert_eq!(saved.with_device_key(), Ok(vec![]));
        assert_eq!(saved.remove_all_device_keys().await, Ok(vec![]));
    }

    #[tokio::test]
    async fn saved_daemons_that_cannot_be_read_are_not_taken_for_none_with_a_key() {
        let home = Scratch::new("remote-saved", "unreadable");
        std::fs::create_dir_all(&home.0).unwrap();
        let (store, kept) = (Memory::default(), Kept::default());
        let saved = saved(&kept, &home, &store, &[]);
        // No file at all is nothing saved.
        std::fs::remove_file(&saved.path).unwrap();
        assert_eq!(saved.with_device_key(), Ok(vec![]));
        assert_eq!(saved.remove_all_device_keys().await, Ok(vec![]));
        // A file that is there and is not what was saved: which keys are installed is not known.
        std::fs::write(&saved.path, "{ not what was saved").unwrap();
        let unread = saved.with_device_key().unwrap_err();
        assert!(unread.contains("could not be read"), "{unread}");
        assert_eq!(saved.remove_all_device_keys().await, Err(unread));
        // The file is left as it is, and the list a window shows is empty as before.
        assert_eq!(
            std::fs::read_to_string(&saved.path).unwrap(),
            "{ not what was saved"
        );
        assert!(saved.list().is_empty());
    }

    #[tokio::test]
    async fn saved_daemons_that_cannot_be_read_are_never_written_over() {
        let home = Scratch::new("remote-saved", "unreadable-change");
        std::fs::create_dir_all(&home.0).unwrap();
        let (store, kept) = (Memory::default(), Kept::default());
        let entry = Entry {
            auth: Auth::Password,
            device_key: DeviceKey::default(),
            ..installed(&store, "a", ClosedPort::new().port(), "SHA256:x", None)
        };
        let saved = saved(&kept, &home, &store, std::slice::from_ref(&entry));
        const BROKEN: &str = "{ not what was saved";
        std::fs::write(&saved.path, BROKEN).unwrap();
        let unread = |result: Result<(), String>, what: &str| {
            let err = result.expect_err(what);
            assert!(err.contains("could not be read"), "{what}: {err}");
            assert_eq!(
                std::fs::read_to_string(&saved.path).unwrap(),
                BROKEN,
                "{what}"
            );
        };
        // Every change the owner asks for is refused with the reason, the file left as it is.
        let mut new = input(&entry);
        new.id = None;
        unread(saved.save(new, None).await.map(drop), "a new entry");
        unread(
            saved.save(input(&entry), None).await.map(drop),
            "a changed entry",
        );
        unread(saved.remove("a").await.map(drop), "a removal");
        for enabled in [true, false] {
            unread(
                saved.set_device_key("a", enabled).await.map(drop),
                "a key switch",
            );
        }
        // What a connection records is not recorded either.
        assert!(!saved.pin("a", "SHA256:abc"));
        assert!(!saved.decline_device_key("a"));
        assert_eq!(std::fs::read_to_string(&saved.path).unwrap(), BROKEN);
        // No file at all is nothing saved, and a change writes a new one.
        std::fs::remove_file(&saved.path).unwrap();
        let mut new = input(&entry);
        new.id = None;
        assert!(saved.save(new, None).await.is_ok());
        assert_eq!(saved.list().len(), 1);
    }

    #[tokio::test]
    async fn a_saved_daemon_is_not_removed_or_pointed_elsewhere_while_a_connection_to_it_is_made() {
        // The connection asked to add the key is under way when the owner removes the daemon, or
        // changes its user: the change waits, the connection installs the key and records it, and
        // the change then finds the key installed and takes it back. Nothing stays on the host.
        let (server, home) = host("race").await;
        let (store, kept) = (Memory::default(), Kept::default());
        // As saved while the connection is under way: signing in with a password, no key yet.
        let before = Entry {
            auth: Auth::Password,
            device_key: DeviceKey::default(),
            ..installed(&store, "a", server.port, &server.fingerprint, None)
        };
        std::fs::write(keys_file(&home), OTHERS).unwrap();
        let saved = saved(&kept, &home, &store, std::slice::from_ref(&before));
        for change in ["remove", "save"] {
            let making = kept.connecting.begin(&before.identity()).ok().unwrap();
            let mut moved = input(&before);
            moved.user = "other".into();
            let changing: Pin<Box<dyn Future<Output = KeyRemoval> + '_>> = match change {
                "remove" => Box::pin(async { saved.remove("a").await.unwrap() }),
                _ => Box::pin(async { agreed(&saved, moved).await.key_removal }),
            };
            tokio::pin!(changing);
            // Asked while the connection is being made, it has not gone ahead.
            let mut asked = std::task::Context::from_waker(std::task::Waker::noop());
            assert!(changing.as_mut().poll(&mut asked).is_pending());
            assert_eq!(saved.list(), std::slice::from_ref(&before));
            // The connection installs the key and records it, then is over.
            let mut after = installed(&store, "a", server.port, &server.fingerprint, Some(&home));
            after.device_key.place = Some(before.key_place("owner".into()));
            assert!(saved.use_device_key(
                "a",
                &before.identity(),
                "~/.ssh/authorized_keys",
                "Octoboard on Desk",
                before.key_place("owner".into())
            ));
            assert_eq!(saved.list(), [after]);
            drop(making);
            let removal = tokio::time::timeout(crate::test_support::PATIENCE, changing)
                .await
                .expect("the change goes ahead once the connection is over");
            assert_eq!(removal, REMOVED_KEY, "{change}");
            assert_eq!(held_keys(&home), OTHERS, "{change}");
            assert!(store.accounts().is_empty(), "{change}");
            // Back to how it was saved, for the next change.
            entries::save(&saved.path, std::slice::from_ref(&before)).unwrap();
        }
    }

    #[tokio::test]
    async fn what_a_connection_records_is_refused_once_its_entry_is_gone_or_names_another_place() {
        let home = Scratch::new("remote-saved", "record");
        std::fs::create_dir_all(&home.0).unwrap();
        let closed = ClosedPort::new();
        let (store, kept) = (Memory::default(), Kept::default());
        let entry = Entry {
            auth: Auth::Password,
            fingerprint: None,
            device_key: DeviceKey::default(),
            ..installed(&store, "a", closed.port(), "SHA256:x", None)
        };
        let saved = saved(&kept, &home, &store, std::slice::from_ref(&entry));
        let record = |id: &str, identity: &str| {
            saved.use_device_key(
                id,
                identity,
                "~/.ssh/authorized_keys",
                "Octoboard on Desk",
                entry.key_place("owner".into()),
            )
        };
        // The caller takes the line back where this says the key was not recorded.
        assert!(!record("gone", &entry.identity()));
        assert!(!record("a", "ssh:owner@elsewhere:22"));
        assert_eq!(saved.list(), std::slice::from_ref(&entry));
        assert!(record("a", &entry.identity()));
        assert_eq!(saved.list()[0].auth, Auth::Device);
        // The owner's no and a pinned host key are recorded the same way.
        assert!(saved.decline_device_key("a"));
        assert!(!saved.decline_device_key("gone"));
        assert!(saved.list()[0].device_key.declined);
        assert!(saved.pin("a", "SHA256:abc"));
        assert!(!saved.pin("a", "SHA256:other"));
        assert_eq!(saved.list()[0].fingerprint.as_deref(), Some("SHA256:abc"));
        // A file that cannot be written records nothing, and says so to the caller: the entry
        // is there to change, and the directory takes no new file.
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&home.0, std::fs::Permissions::from_mode(0o500)).unwrap();
        let recorded = saved.decline_device_key("a");
        std::fs::set_permissions(&home.0, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(!recorded);
    }

    #[tokio::test]
    async fn futures_run_side_by_side_answer_in_their_order_whichever_finishes_first() {
        let (first, last) = tokio::sync::oneshot::channel::<u8>();
        let slow: Pin<Box<dyn Future<Output = u8> + Send>> =
            Box::pin(async move { last.await.unwrap() });
        let quick: Pin<Box<dyn Future<Output = u8> + Send>> = Box::pin(async move {
            // The second finishes first, and lets the first finish.
            first.send(1).unwrap();
            2
        });
        assert_eq!(all_of(vec![slow, quick]).await, [1, 2]);
        assert!(
            all_of(Vec::<Pin<Box<dyn Future<Output = u8> + Send>>>::new())
                .await
                .is_empty()
        );
    }
}
