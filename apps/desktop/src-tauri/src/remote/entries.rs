//! The remote daemons the owner has added, kept in `remote-daemons.json` under the application's
//! config directory. Direct records only routing and trust state here. A Direct-only entry has an empty host.
//! SSH settings include the name its window shows, the SSH host, port and user (the last
//! two may be left blank for the user's SSH configuration, or the defaults, to fill in), how to
//! authenticate, the host key fingerprint pinned for it and the path of `octoboardd` where it is
//! not found by itself. No password or passphrase is ever written here: one is asked for at a
//! connection and kept in memory for that connection's reconnections alone. Once this device's own
//! key is installed on the remote host (`device_key`), the entry authenticates with it, and its
//! private key is kept in the system's credential store, not here. What the owner answered when
//! asked about that key, and where its line was added, is kept with the entry (`DeviceKey`).

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::config_dir::write_json;
use crate::diagnostics::diagnostic;

/// The file the entries are kept in, under the application's config directory.
pub const FILE_NAME: &str = "remote-daemons.json";

/// How the application authenticates to the remote host.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Auth {
    /// No secret asked: the SSH agent's keys, then the key files of the user's SSH configuration and
    /// the default ones, as `ssh` tries them.
    Auto,
    /// The remote user's password, asked for at every connection.
    Password,
    /// A private key file on this computer, for one `Auto` does not find, its passphrase asked for
    /// when it has one; the default key where `key_path` is blank. This device's key is never
    /// offered for it.
    Key,
    /// A private key the owner pastes at every connection, for one that exists only as text. The
    /// text is never kept: not in these entries, not in the credential store, not on disk.
    #[serde(rename = "keyText")]
    KeyText,
    /// This device's own key, installed on the host after a login with a password or a pasted private key and kept
    /// in the system's credential store. An entry that authenticates so has its key installed,
    /// whichever build installed it.
    Device,
}

/// What an entry keeps about this device's key.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DeviceKey {
    /// The owner said no to installing the key, or turned it off: nothing is installed and
    /// nothing asked until it is turned on again.
    pub declined: bool,
    /// The file on the host the key's line was added to, as the owner was told of it; `None` with
    /// no key installed, and for a key an earlier build installed.
    pub file: Option<String>,
    /// What the line is marked with there (`device_key::comment`); `None` as `file` is.
    pub mark: Option<String>,
    /// How the entry signed in before the key was installed (`Auth::Password` or
    /// `Auth::KeyText`), which it signs in with again where the key is turned off, given up or no
    /// longer accepted; `None` with no key installed, and for a key an earlier build installed,
    /// which signed in with a password. Only the method: never the password or the key's text.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_auth: Option<Auth>,
    /// Where the key is installed; `None` with no key installed, and for a key an earlier build
    /// installed that has not signed in since, whose place is taken to be the entry's own destination:
    /// which account that was, where the entry leaves the user blank, is only known as the SSH
    /// configuration says it now.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub place: Option<KeyPlace>,
}

/// The account and server a device key is installed at. It stays as it is while the entry is
/// pointed at another address, until the key has signed in there, so that the key's line can still
/// be taken out of the host's file where that address turns out to be wrong.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyPlace {
    /// As the entry named it: an alias stays one, for the SSH configuration to resolve.
    pub host: String,
    pub port: Option<u16>,
    /// The user signed in as, never the blank an entry leaves to the SSH configuration.
    pub user: String,
    /// The host key it was accepted under.
    pub fingerprint: Option<String>,
    /// Whether the key itself was accepted here, for this user and under this host key. Otherwise
    /// the place is only what the entry said when it was given another address, which nobody has
    /// checked: enough to take the key back by, and not to have it used for another entry.
    #[serde(default)]
    pub signed_in: bool,
}

impl KeyPlace {
    /// Whether the key installed here may be offered to a host that signs in `user` and is held to
    /// the host key `pinned`: the same account of the same server, whatever its address.
    pub fn serves(&self, user: &str, pinned: Option<&str>) -> bool {
        self.user == user
            && match (&self.fingerprint, pinned) {
                (Some(own), Some(pinned)) => same_fingerprint(own, pinned),
                // With none pinned the host is refused before anything is offered to it.
                _ => true,
            }
    }
}

/// What a save does with the device key installed for the entry it changes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum KeyFate {
    /// Nothing the key depends on changes, or none is installed.
    Unchanged,
    /// The entry names another address of the same account and server: the key goes on being used,
    /// installed at this place.
    Kept(KeyPlace),
    /// The key cannot serve the entry as it would be saved, and is taken back once the owner agrees.
    GivenUp(GiveUpReason),
}

/// Why a device key cannot serve an entry as it would be saved.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GiveUpReason {
    /// It signs in as another user, or as one that is not known.
    Account,
    /// It is not held to the host key the key was installed under.
    HostKey,
    /// It does not sign in with the key.
    SignIn,
}

impl Auth {
    /// The method a device key installed after a sign-in with `self` falls back to: what the owner
    /// signed in with, a password where it was anything else.
    fn fallback(self) -> Auth {
        match self {
            Auth::KeyText => Auth::KeyText,
            _ => Auth::Password,
        }
    }
}

/// A later network or credential error must not make SSH available again after a restart.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DirectBlock {
    Mismatch,
    Revoked,
}

/// One remote daemon, as the UI sees and edits it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Direct credentials live under this entry's id in a separate platform service.
    /// A blank host is reserved for a paired device without SSH.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub direct: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direct_block: Option<DirectBlock>,
    /// This device first acquired a window before it had an SSH destination.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub direct_preferences: bool,
    pub id: String,
    pub name: String,
    pub host: String,
    /// `None` leaves the port to the SSH configuration, then 22.
    pub port: Option<u16>,
    /// Blank leaves the user to the SSH configuration, then the local login name.
    pub user: String,
    pub auth: Auth,
    pub key_path: Option<String>,
    /// The pinned host key fingerprint, `SHA256:<base64>` as OpenSSH prints it; `None` until the
    /// owner confirms the one shown at a first connection.
    pub fingerprint: Option<String>,
    pub octoboardd_path: Option<String>,
    /// Absent from a file an earlier build wrote.
    #[serde(default)]
    pub device_key: DeviceKey,
}

/// An entry as the UI sends it to be saved: `id` is `None` for a new one. What the entry keeps
/// about this device's key is not the form's to send; it is changed by a connection's answer and
/// by the entry's switch.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryInput {
    pub id: Option<String>,
    pub name: String,
    pub host: String,
    pub port: Option<u16>,
    pub user: String,
    pub auth: Auth,
    pub key_path: Option<String>,
    pub fingerprint: Option<String>,
    pub octoboardd_path: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
struct Stored {
    entries: Vec<Entry>,
}

impl Entry {
    /// Window preferences follow the original route even when a second one is added.
    pub fn window_identity(&self) -> String {
        if self.direct_preferences {
            format!("direct:{}", self.id)
        } else {
            self.identity()
        }
    }

    /// The destination used for connection locking, matching SSH aliases and tracking keys.
    pub fn identity(&self) -> String {
        if self.host.is_empty() {
            return format!("direct:{}", self.id);
        }
        let port = self.port.map(|port| port.to_string()).unwrap_or_default();
        format!("ssh:{}@{}:{port}", self.user, self.host)
    }

    /// Whether this entry names another destination than `previous`, where a private key kept for
    /// `previous` with no line installed is of no use. An installed key may serve there all the
    /// same, which is `key_fate`'s to say.
    pub fn outlives_device_key_of(&self, previous: &Entry) -> bool {
        self.identity() != previous.identity()
    }

    /// How the entry signs in without this device's key: as it does, or for one whose key is
    /// installed, as it did before (`DeviceKey::previous_auth`), a password where that is not
    /// recorded. What a sign-in is asked for where the key is refused or lost, and what the entry
    /// goes back to where the key is turned off or given up.
    pub fn auth_without_device_key(&self) -> Auth {
        match self.auth {
            Auth::Device => self
                .device_key
                .previous_auth
                .map_or(Auth::Password, Auth::fallback),
            auth => auth,
        }
    }

    /// Whether this device's key is installed for the entry.
    pub fn has_device_key(&self) -> bool {
        self.auth == Auth::Device
    }

    /// Where the device key of this entry is installed, `user` being the one the entry signs in as.
    pub fn key_place(&self, user: String) -> KeyPlace {
        self.device_key.place.clone().unwrap_or_else(|| KeyPlace {
            host: self.host.clone(),
            port: self.port,
            user,
            fingerprint: self.fingerprint.clone(),
            signed_in: false,
        })
    }

    /// The account and the host key this entry's device key was accepted for, where it was: the
    /// entry has to have the key still, and a host key pinned that is the same one.
    pub fn proven_key_place(&self) -> Option<(&str, &str)> {
        let place = self.device_key.place.as_ref()?;
        let (own, pinned) = (place.fingerprint.as_deref()?, self.fingerprint.as_deref()?);
        let proven = self.has_device_key()
            && place.signed_in
            && !place.user.is_empty()
            && !pinned.trim().is_empty()
            && same_fingerprint(own, pinned);
        proven.then_some((place.user.as_str(), own))
    }

    /// Whether this device's key may be offered to a host this entry resolves to, which signs in
    /// `user` and is held to the host key `pinned`. A changed SSH configuration can lead an entry
    /// nobody edited to another account.
    pub fn device_key_serves(&self, user: &str, pinned: Option<&str>) -> bool {
        self.device_key
            .place
            .as_ref()
            .is_none_or(|place| place.serves(user, pinned))
    }
}

/// What saving `planned`, asked to sign in with `auth`, in place of `previous` does with the device
/// key installed for `previous`; `user_of` gives the user an entry signs in as, blank where none is
/// known.
pub fn key_fate(
    previous: &Entry,
    planned: &Entry,
    auth: Auth,
    user_of: impl Fn(&Entry) -> String,
) -> KeyFate {
    if !previous.has_device_key() {
        return KeyFate::Unchanged;
    }
    if auth != Auth::Device {
        return KeyFate::GivenUp(GiveUpReason::SignIn);
    }
    let moved = planned.outlives_device_key_of(previous);
    let same_pin = match (&previous.fingerprint, &planned.fingerprint) {
        (Some(before), Some(after)) => same_fingerprint(before, after),
        // An entry with nothing pinned may be given a host key to be held to where it is, but there
        // is nothing to tell the server by at another address.
        (None, _) => !moved,
        (Some(_), None) => false,
    };
    if !moved && same_pin {
        return KeyFate::Unchanged;
    }
    let place = previous.key_place(user_of(previous));
    if place.user.is_empty() || user_of(planned) != place.user {
        return KeyFate::GivenUp(GiveUpReason::Account);
    }
    if !same_pin || !place.serves(&place.user, planned.fingerprint.as_deref()) {
        return KeyFate::GivenUp(GiveUpReason::HostKey);
    }
    KeyFate::Kept(place)
}

/// The entries kept at `path`: none when there is no such file, and an error, with the system's
/// or the decoder's own words, when the file is there and cannot be read or is not what `save`
/// writes. For whoever must not take a file it cannot read for "nothing saved".
pub fn read(path: &Path) -> Result<Vec<Entry>, String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(format!("{} could not be read: {err}", path.display())),
    };
    serde_json::from_slice::<Stored>(&bytes)
        .map(|stored| stored.entries)
        .map_err(|err| format!("{} could not be read: {err}", path.display()))
}

/// The entries kept at `path`; none when the file is missing or unreadable.
pub fn load(path: &Path) -> Vec<Entry> {
    read(path).unwrap_or_else(|err| {
        diagnostic!("ignoring the saved remote daemons: {err}");
        Vec::new()
    })
}

/// Writes `entries` to `path`.
pub fn save(path: &Path, entries: &[Entry]) -> anyhow::Result<()> {
    write_json(
        path,
        &Stored {
            entries: entries.to_vec(),
        },
    )
}

/// Trims what the owner typed and refuses an entry the application could not connect with.
fn validated(input: EntryInput) -> Result<EntryInput, String> {
    let trimmed = |value: Option<String>| {
        value
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
    };
    if [
        Some(input.host.as_str()),
        Some(&input.name),
        Some(&input.user),
        input.key_path.as_deref(),
        input.fingerprint.as_deref(),
        input.octoboardd_path.as_deref(),
    ]
    .into_iter()
    .flatten()
    .any(|text| text.contains("octoboard+direct://"))
    {
        return Err("Use the Direct connection tab for pairing links.".into());
    }
    let host = input.host.trim().to_owned();
    let user = input.user.trim().to_owned();
    let name = match input.name.trim() {
        "" => host.clone(),
        name => name.to_owned(),
    };
    if host.is_empty() || host.chars().any(char::is_whitespace) {
        return Err("The host is missing or contains spaces.".into());
    }
    if user.chars().any(char::is_whitespace) {
        return Err("The user contains spaces.".into());
    }
    if input.port == Some(0) {
        return Err("The SSH port must be between 1 and 65535.".into());
    }
    let key_path = trimmed(input.key_path);
    Ok(EntryInput {
        id: input.id,
        name,
        host,
        port: input.port,
        user,
        auth: input.auth,
        key_path: if input.auth == Auth::Key {
            key_path
        } else {
            None
        },
        fingerprint: trimmed(input.fingerprint),
        octoboardd_path: trimmed(input.octoboardd_path),
    })
}

/// Saves `input` into `entries`, replacing the entry of its id or adding a new one under the id
/// `new_id` makes, and returns the entry as saved. The device key is kept only by an entry that
/// already has one installed at the same destination; any other entry asking for it is saved to
/// authenticate as the saved entry did without the key (`Entry::auth_without_device_key`), a
/// password for a new one, which installs a key again. Whether a key follows an entry to another
/// destination is not decided here (`key_fate`, `keep_device_key`).
pub fn upsert(
    entries: &mut Vec<Entry>,
    input: EntryInput,
    new_id: impl FnOnce() -> String,
) -> Result<Entry, String> {
    let input = validated(input)?;
    let id = match input.id {
        Some(id) if entries.iter().any(|entry| entry.id == id) => id,
        Some(_) => return Err("This remote device has been removed.".into()),
        None => new_id(),
    };
    let existing = entries.iter().find(|existing| existing.id == id);
    let mut entry = Entry {
        id: id.clone(),
        name: input.name,
        host: input.host,
        port: input.port,
        user: input.user,
        auth: input.auth,
        key_path: input.key_path,
        fingerprint: input.fingerprint,
        octoboardd_path: input.octoboardd_path,
        direct: existing.is_some_and(|entry| entry.direct),
        direct_block: existing.and_then(|entry| entry.direct_block),
        direct_preferences: existing
            .is_some_and(|entry| entry.direct_preferences || entry.host.is_empty()),
        device_key: existing
            .map(|existing| existing.device_key.clone())
            .unwrap_or_default(),
    };
    if entry.auth == Auth::Device {
        let installed = existing.is_some_and(|existing| {
            existing.auth == Auth::Device && !entry.outlives_device_key_of(existing)
        });
        if !installed {
            entry.auth = existing.map_or(Auth::Password, Entry::auth_without_device_key);
        }
    }
    // Where the line is, and how the entry signed in before, belong to an installed key alone; the
    // owner's no stays with the entry.
    if entry.auth != Auth::Device {
        entry.device_key.file = None;
        entry.device_key.mark = None;
        entry.device_key.previous_auth = None;
        entry.device_key.place = None;
    }
    match entries.iter_mut().find(|existing| existing.id == id) {
        Some(existing) => *existing = entry.clone(),
        None => entries.push(entry.clone()),
    }
    Ok(entry)
}

/// Has the entry `id` go on signing in with the device key `kept` tells of, installed at `place`,
/// after it was saved for another address; the entry as it then is.
pub fn keep_device_key(
    entries: &mut [Entry],
    id: &str,
    kept: &DeviceKey,
    place: &KeyPlace,
) -> Option<Entry> {
    let entry = entries.iter_mut().find(|entry| entry.id == id)?;
    entry.auth = Auth::Device;
    entry.key_path = None;
    entry.device_key = DeviceKey {
        place: Some(place.clone()),
        ..kept.clone()
    };
    Some(entry.clone())
}

/// Has the entry `id` sign in as it did before its device key, which is given up without the owner
/// having said no to one; the entry as it then is.
pub fn give_up_device_key(entries: &mut [Entry], id: &str) -> Option<Entry> {
    let entry = entries.iter_mut().find(|entry| entry.id == id)?;
    entry.auth = entry.auth_without_device_key();
    entry.device_key = DeviceKey {
        declined: entry.device_key.declined,
        ..DeviceKey::default()
    };
    Some(entry.clone())
}

/// Notes that the device key of the entry `id` signed in at `place`, unless the owner has pointed
/// the entry away from `identity` since; whether it is noted now.
pub fn note_key_place(entries: &mut [Entry], id: &str, identity: &str, place: &KeyPlace) -> bool {
    let Some(entry) = entries
        .iter_mut()
        .find(|entry| entry.id == id && entry.has_device_key() && entry.identity() == identity)
    else {
        return false;
    };
    entry.device_key.place = Some(place.clone());
    true
}

/// Pins `fingerprint` for the entry `id`, unless the owner has pinned another one since; whether
/// it is pinned now.
pub fn pin(entries: &mut [Entry], id: &str, fingerprint: &str) -> bool {
    let Some(entry) = entries.iter_mut().find(|entry| entry.id == id) else {
        return false;
    };
    match &entry.fingerprint {
        Some(pinned) => same_fingerprint(pinned, fingerprint),
        None => {
            entry.fingerprint = Some(fingerprint.to_owned());
            true
        }
    }
}

/// Switches the entry `id` to this device's key, installed for `identity` as a line marked `mark`
/// in the host's `file` at `place`, unless the owner has pointed it at another destination since;
/// whether it is switched now. How the entry signed in until then is kept, to go back to without the
/// key; a key installed again for an entry that has one keeps what the first one kept.
pub fn use_device_key(
    entries: &mut [Entry],
    id: &str,
    identity: &str,
    file: &str,
    mark: &str,
    place: KeyPlace,
) -> bool {
    let Some(entry) = entries
        .iter_mut()
        .find(|entry| entry.id == id && entry.identity() == identity)
    else {
        return false;
    };
    let previous_auth = entry.auth_without_device_key().fallback();
    entry.auth = Auth::Device;
    entry.key_path = None;
    entry.device_key = DeviceKey {
        declined: false,
        file: Some(file.to_owned()),
        mark: Some(mark.to_owned()),
        previous_auth: Some(previous_auth),
        place: Some(place),
    };
    true
}

/// Turns this device's key off for the entry `id`, which signs in as it did before the key from now
/// on where it signed in with the key (`Entry::auth_without_device_key`), and is not asked about the
/// key again; whether there is such an entry.
pub fn decline_device_key(entries: &mut [Entry], id: &str) -> bool {
    let Some(entry) = entries.iter_mut().find(|entry| entry.id == id) else {
        return false;
    };
    entry.auth = entry.auth_without_device_key();
    entry.device_key = DeviceKey {
        declined: true,
        ..DeviceKey::default()
    };
    true
}

/// Notes the owner's no to this device's key for the entry `id` and changes nothing else: an
/// entry whose key is installed goes on saying so until the key has been taken out of its host
/// (`decline_device_key`). Whether there is such an entry.
pub fn note_declined_device_key(entries: &mut [Entry], id: &str) -> bool {
    let Some(entry) = entries.iter_mut().find(|entry| entry.id == id) else {
        return false;
    };
    entry.device_key.declined = true;
    true
}

/// Turns this device's key on again for the entry `id`: its next connection asks before
/// installing it. Whether there is such an entry.
pub fn allow_device_key(entries: &mut [Entry], id: &str) -> bool {
    let Some(entry) = entries.iter_mut().find(|entry| entry.id == id) else {
        return false;
    };
    entry.device_key.declined = false;
    true
}

/// Whether two fingerprints name the same key, however the owner copied them: with or without the
/// `SHA256:` prefix and the base64 padding.
pub fn same_fingerprint(a: &str, b: &str) -> bool {
    fn bare(value: &str) -> &str {
        let value = value.trim();
        value
            .strip_prefix("SHA256:")
            .unwrap_or(value)
            .trim_end_matches('=')
    }
    let (a, b) = (bare(a), bare(b));
    !a.is_empty() && a == b
}

/// A new entry's id: unique among the entries of this computer, which is all it needs to be.
pub fn new_id() -> String {
    use std::sync::atomic::{AtomicU32, Ordering};
    static COUNTER: AtomicU32 = AtomicU32::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or_default();
    format!("{nanos:x}{:x}", COUNTER.fetch_add(1, Ordering::Relaxed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config_dir::test_support::Scratch;

    /// Switches the entry to a key installed in the usual file under the usual mark, for the user
    /// `me` at the destination of the first entry.
    fn install(entries: &mut [Entry], id: &str, identity: &str) -> bool {
        let place = entries[0].key_place("me".into());
        use_device_key(
            entries,
            id,
            identity,
            "~/.ssh/authorized_keys",
            "Octoboard on Desk",
            place,
        )
    }

    fn input(id: Option<&str>) -> EntryInput {
        EntryInput {
            id: id.map(str::to_owned),
            name: " ".into(),
            host: " server.example ".into(),
            port: Some(22),
            user: "me".into(),
            auth: Auth::Password,
            key_path: Some("~/.ssh/id_ed25519".into()),
            fingerprint: Some("  ".into()),
            octoboardd_path: None,
        }
    }

    #[test]
    fn a_new_entry_is_trimmed_named_after_its_host_and_keeps_no_key_path_for_a_password() {
        let mut entries = Vec::new();
        let entry = upsert(&mut entries, input(None), || "a".into()).unwrap();
        assert_eq!(entry.id, "a");
        assert_eq!(entry.name, "server.example");
        assert_eq!(entry.host, "server.example");
        assert_eq!(entry.key_path, None);
        assert_eq!(entry.fingerprint, None);
        assert_eq!(entries, vec![entry.clone()]);
        assert_eq!(entry.identity(), "ssh:me@server.example:22");
    }

    #[test]
    fn saving_an_existing_entry_replaces_it_and_a_removed_one_is_refused() {
        let mut entries = Vec::new();
        upsert(&mut entries, input(None), || "a".into()).unwrap();
        let mut changed = input(Some("a"));
        changed.port = Some(2222);
        upsert(&mut entries, changed, || unreachable!()).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].port, Some(2222));
        assert!(upsert(&mut entries, input(Some("gone")), || unreachable!()).is_err());
    }

    #[test]
    fn an_entry_that_cannot_be_connected_with_is_refused() {
        let mut entries = Vec::new();
        let mut no_host = input(None);
        no_host.host = "  ".into();
        assert!(upsert(&mut entries, no_host, new_id).is_err());
        let mut spaced_user = input(None);
        spaced_user.user = "a b".into();
        assert!(upsert(&mut entries, spaced_user, new_id).is_err());
        let mut no_port = input(None);
        no_port.port = Some(0);
        assert!(upsert(&mut entries, no_port, new_id).is_err());
        assert!(entries.is_empty());
    }

    #[test]
    fn a_user_a_port_and_a_key_file_may_be_left_blank_for_the_configuration_and_the_defaults() {
        let mut entries = Vec::new();
        let mut blank = input(None);
        blank.user = " ".into();
        blank.port = None;
        blank.auth = Auth::Key;
        blank.key_path = Some("  ".into());
        let saved = upsert(&mut entries, blank, || "a".into()).unwrap();
        assert_eq!(
            (saved.user.as_str(), saved.port, saved.key_path.clone()),
            ("", None, None)
        );
        assert_eq!(saved.identity(), "ssh:@server.example:");
        let mut auto = input(None);
        auto.auth = Auth::Auto;
        assert_eq!(
            upsert(&mut entries, auto, || "b".into()).unwrap().auth,
            Auth::Auto
        );
    }

    #[test]
    fn a_pasted_key_entry_keeps_no_key_text_and_is_named_key_text_for_the_ui() {
        assert_eq!(serde_json::to_value(Auth::KeyText).unwrap(), "keyText");
        let mut pasted = input(None);
        pasted.auth = Auth::KeyText;
        pasted.key_path = Some("~/.ssh/not_kept".into());
        let mut entries = Vec::new();
        let saved = upsert(&mut entries, pasted, || "a".into()).unwrap();
        assert_eq!(saved.auth, Auth::KeyText);
        assert_eq!(saved.key_path, None);
        // The entry has no field a key's text could be in: what is written is the plain list of its fields.
        let json = serde_json::to_value(&saved).unwrap();
        let mut names: Vec<_> = json.as_object().unwrap().keys().cloned().collect();
        names.sort();
        assert_eq!(
            names,
            [
                "auth",
                "deviceKey",
                "fingerprint",
                "host",
                "id",
                "keyPath",
                "name",
                "octoboarddPath",
                "port",
                "user"
            ]
        );
    }

    #[test]
    fn an_entry_saved_with_a_port_number_reads_back_and_a_blank_one_is_null() {
        let saved = r#"{"id":"a","name":"n","host":"h","port":22,"user":"u","auth":"key","keyPath":null,"fingerprint":null,"octoboardd_path":null}"#;
        let read: Entry =
            serde_json::from_str(&saved.replace("octoboardd_path", "octoboarddPath")).unwrap();
        assert_eq!(read.port, Some(22));
        let written = serde_json::to_value(Entry { port: None, ..read }).unwrap();
        assert_eq!(written["port"], serde_json::Value::Null);
        assert_eq!(serde_json::to_value(Auth::Auto).unwrap(), "auto");
    }

    #[test]
    fn a_fingerprint_is_pinned_only_where_none_is() {
        let mut entries = Vec::new();
        upsert(&mut entries, input(None), || "a".into()).unwrap();
        assert!(pin(&mut entries, "a", "SHA256:abc"));
        assert_eq!(entries[0].fingerprint.as_deref(), Some("SHA256:abc"));
        assert!(pin(&mut entries, "a", "abc="));
        assert!(!pin(&mut entries, "a", "SHA256:other"));
        assert_eq!(entries[0].fingerprint.as_deref(), Some("SHA256:abc"));
        assert!(!pin(&mut entries, "missing", "SHA256:abc"));
    }

    #[test]
    fn an_entry_switches_to_the_device_key_installed_for_its_destination_alone() {
        let mut entries = Vec::new();
        let mut keyed = input(None);
        keyed.auth = Auth::Key;
        let saved = upsert(&mut entries, keyed, || "a".into()).unwrap();
        assert_eq!(saved.key_path.as_deref(), Some("~/.ssh/id_ed25519"));
        assert!(!install(&mut entries, "a", "ssh:me@elsewhere:22"));
        assert!(!install(&mut entries, "missing", &saved.identity()));
        assert_eq!(entries[0].auth, Auth::Key);
        assert!(install(&mut entries, "a", &saved.identity()));
        assert_eq!(entries[0].auth, Auth::Device);
        assert_eq!(entries[0].key_path, None);
        // Where the line is, and what it is marked with, is kept for the owner to be told.
        assert_eq!(
            entries[0].device_key,
            DeviceKey {
                declined: false,
                file: Some("~/.ssh/authorized_keys".into()),
                mark: Some("Octoboard on Desk".into()),
                // A key file is not what a key is installed after; a password is what is left.
                previous_auth: Some(Auth::Password),
                place: Some(saved.key_place("me".into())),
            }
        );
    }

    #[test]
    fn the_device_key_is_kept_by_an_entry_that_has_it_at_the_same_destination_alone() {
        let mut entries = Vec::new();
        let mut asked = input(None);
        asked.auth = Auth::Device;
        // A new entry has no key installed yet.
        let saved = upsert(&mut entries, asked, || "a".into()).unwrap();
        assert_eq!(saved.auth, Auth::Password);
        assert!(install(&mut entries, "a", &saved.identity()));
        // Renamed, it keeps the key.
        let mut renamed = input(Some("a"));
        renamed.name = "Renamed".into();
        renamed.auth = Auth::Device;
        let kept = upsert(&mut entries, renamed, || unreachable!()).unwrap();
        assert_eq!(kept.auth, Auth::Device);
        assert!(!kept.outlives_device_key_of(&saved));
        assert_eq!(kept.device_key.mark.as_deref(), Some("Octoboard on Desk"));
        // Pointed at another destination, it signs in with a password again.
        let mut moved = input(Some("a"));
        moved.user = "other".into();
        moved.auth = Auth::Device;
        let moved = upsert(&mut entries, moved, || unreachable!()).unwrap();
        assert_eq!(moved.auth, Auth::Password);
        assert!(moved.outlives_device_key_of(&kept));
        // The key installed at the destination it left is given up, and nothing says where a line
        // is any more; it was never declined, so the new destination is asked about.
        assert!(!moved.has_device_key());
        assert_eq!(moved.device_key, DeviceKey::default());
    }

    #[test]
    fn an_entry_saved_to_sign_in_another_way_gives_up_its_device_key() {
        let mut entries = Vec::new();
        let saved = upsert(&mut entries, input(None), || "a".into()).unwrap();
        assert!(install(&mut entries, "a", &saved.identity()));
        let installed = entries[0].clone();
        let changed = upsert(&mut entries, input(Some("a")), || unreachable!()).unwrap();
        assert_eq!(changed.auth, Auth::Password);
        assert!(installed.has_device_key() && !changed.has_device_key());
        assert_eq!(changed.device_key, DeviceKey::default());
    }

    #[test]
    fn a_declined_key_is_remembered_until_it_is_turned_on_again() {
        let mut entries = Vec::new();
        let saved = upsert(&mut entries, input(None), || "a".into()).unwrap();
        assert!(!decline_device_key(&mut entries, "missing"));
        assert!(decline_device_key(&mut entries, "a"));
        assert!(entries[0].device_key.declined);
        assert_eq!(entries[0].auth, Auth::Password);
        // Saving the form keeps the answer, whatever the form sent.
        let mut renamed = input(Some("a"));
        renamed.name = "Renamed".into();
        assert!(
            upsert(&mut entries, renamed, || unreachable!())
                .unwrap()
                .device_key
                .declined
        );
        assert!(!allow_device_key(&mut entries, "missing"));
        assert!(allow_device_key(&mut entries, "a"));
        assert!(!entries[0].device_key.declined);
        // A no that is only noted leaves an installed key shown as installed, where its line is
        // included, until the key has been taken out of its host.
        assert!(install(&mut entries, "a", &saved.identity()));
        assert!(!note_declined_device_key(&mut entries, "missing"));
        assert!(note_declined_device_key(&mut entries, "a"));
        assert_eq!(entries[0].auth, Auth::Device);
        assert_eq!(
            entries[0].device_key,
            DeviceKey {
                declined: true,
                file: Some("~/.ssh/authorized_keys".into()),
                mark: Some("Octoboard on Desk".into()),
                previous_auth: Some(Auth::Password),
                place: Some(saved.key_place("me".into())),
            }
        );
        assert!(allow_device_key(&mut entries, "a"));
        // Turned off where it is installed, the entry signs in with a password and no longer says
        // where a line is.
        assert!(install(&mut entries, "a", &saved.identity()));
        assert!(decline_device_key(&mut entries, "a"));
        assert_eq!(entries[0].auth, Auth::Password);
        assert_eq!(
            entries[0].device_key,
            DeviceKey {
                declined: true,
                ..DeviceKey::default()
            }
        );
    }

    #[test]
    fn a_file_an_earlier_build_wrote_reads_with_no_answer_about_the_key() {
        let stored: Stored = serde_json::from_value(serde_json::json!({"entries": [{
            "id": "a", "name": "n", "host": "h", "port": 22, "user": "u", "auth": "device",
            "keyPath": null, "fingerprint": null, "octoboarddPath": null
        }]}))
        .unwrap();
        assert_eq!(stored.entries[0].device_key, DeviceKey::default());
        // Its key counts as installed all the same.
        assert!(stored.entries[0].has_device_key());
    }

    #[test]
    fn an_entry_goes_back_to_the_way_it_signed_in_before_its_device_key() {
        for before in [Auth::Password, Auth::KeyText] {
            let mut entries = Vec::new();
            let mut pasted = input(None);
            pasted.auth = before;
            let saved = upsert(&mut entries, pasted, || "a".into()).unwrap();
            assert!(install(&mut entries, "a", &saved.identity()));
            assert_eq!(entries[0].auth, Auth::Device);
            assert_eq!(entries[0].device_key.previous_auth, Some(before));
            assert_eq!(entries[0].auth_without_device_key(), before);
            // Installed again (the key was refused, or lost here), it keeps how the entry signed
            // in before the first key, not the key it signs in with.
            assert!(install(&mut entries, "a", &saved.identity()));
            assert_eq!(entries[0].device_key.previous_auth, Some(before));
            // The form saved at the same destination keeps it, whatever it sends.
            let mut renamed = input(Some("a"));
            renamed.name = "Renamed".into();
            renamed.auth = Auth::Device;
            let kept = upsert(&mut entries, renamed, || unreachable!()).unwrap();
            assert_eq!(kept.auth, Auth::Device);
            assert_eq!(kept.device_key.previous_auth, Some(before));
            // Turned off, it signs in as it did before.
            assert!(decline_device_key(&mut entries, "a"));
            assert_eq!(entries[0].auth, before);
            assert_eq!(
                entries[0].device_key,
                DeviceKey {
                    declined: true,
                    ..DeviceKey::default()
                }
            );
        }
    }

    #[test]
    fn an_entry_pointed_elsewhere_signs_in_as_it_did_before_its_device_key() {
        let mut entries = Vec::new();
        let mut pasted = input(None);
        pasted.auth = Auth::KeyText;
        let saved = upsert(&mut entries, pasted, || "a".into()).unwrap();
        assert!(install(&mut entries, "a", &saved.identity()));
        let installed = entries[0].clone();
        let mut moved = input(Some("a"));
        moved.host = "elsewhere.example".into();
        moved.auth = Auth::Device;
        let moved = upsert(&mut entries, moved, || unreachable!()).unwrap();
        assert_eq!(moved.auth, Auth::KeyText);
        assert!(installed.has_device_key() && !moved.has_device_key());
        assert_eq!(moved.device_key, DeviceKey::default());
        // A new entry asking for the key has nothing to go back to but a password.
        let mut asked = input(None);
        asked.auth = Auth::Device;
        assert_eq!(
            upsert(&mut entries, asked, || "b".into()).unwrap().auth,
            Auth::Password
        );
    }

    #[test]
    fn a_key_follows_an_entry_to_another_address_and_stays_noted_where_it_signed_in() {
        let mut entries = Vec::new();
        let mut pinned = input(None);
        pinned.fingerprint = Some("SHA256:own".into());
        let saved = upsert(&mut entries, pinned, || "a".into()).unwrap();
        assert!(install(&mut entries, "a", &saved.identity()));
        let previous = entries[0].clone();
        let fate = |change: &dyn Fn(&mut Entry)| {
            let mut planned = previous.clone();
            change(&mut planned);
            key_fate(&previous, &planned, Auth::Device, |entry| {
                entry.user.clone()
            })
        };
        assert_eq!(fate(&|entry| entry.name = "n".into()), KeyFate::Unchanged);
        // The same host key written another way is the same one.
        assert_eq!(
            fate(&|entry| entry.fingerprint = Some("own".into())),
            KeyFate::Unchanged
        );
        let place = previous.key_place("me".into());
        assert_eq!(
            fate(&|entry| entry.host = "elsewhere.example".into()),
            KeyFate::Kept(place.clone())
        );
        assert_eq!(
            fate(&|entry| entry.port = None),
            KeyFate::Kept(place.clone())
        );
        // Another account is said to be one, whatever else changes with it.
        assert_eq!(
            fate(&|entry| {
                entry.user = "other".into();
                entry.fingerprint = None;
            }),
            KeyFate::GivenUp(GiveUpReason::Account)
        );
        // With no user known, nothing says it is the same account.
        assert_eq!(
            key_fate(
                &previous,
                &Entry {
                    host: "h".into(),
                    ..previous.clone()
                },
                Auth::Device,
                |_| String::new()
            ),
            KeyFate::GivenUp(GiveUpReason::Account)
        );
        // An entry with nothing pinned has nothing to tell the server by at another address.
        let unpinned = Entry {
            fingerprint: None,
            ..previous.clone()
        };
        let moved = Entry {
            host: "h".into(),
            ..unpinned.clone()
        };
        assert_eq!(
            key_fate(&unpinned, &moved, Auth::Device, |entry| entry.user.clone()),
            KeyFate::GivenUp(GiveUpReason::HostKey)
        );

        // Kept, it signs in with the key again, and the place is replaced once the key signed in.
        let mut moved = input(Some("a"));
        moved.host = "elsewhere.example".into();
        moved.auth = Auth::Device;
        upsert(&mut entries, moved, || unreachable!()).unwrap();
        let kept = keep_device_key(&mut entries, "a", &previous.device_key, &place).unwrap();
        assert_eq!(kept.auth, Auth::Device);
        assert_eq!(kept.device_key.mark, previous.device_key.mark);
        assert_eq!(kept.key_place("me".into()), place);
        let now = KeyPlace {
            host: "elsewhere.example".into(),
            signed_in: true,
            ..place.clone()
        };
        assert!(!note_key_place(
            &mut entries,
            "a",
            &previous.identity(),
            &now
        ));
        assert!(note_key_place(&mut entries, "a", &kept.identity(), &now));
        assert_eq!(entries[0].device_key.place, Some(now));
        let written = serde_json::to_value(&entries[0]).unwrap();
        assert_eq!(
            written["deviceKey"]["place"],
            serde_json::json!({
                "host": "elsewhere.example", "port": 22, "user": "me", "fingerprint": "SHA256:own",
                "signedIn": true
            })
        );
        // It goes with the key.
        assert!(decline_device_key(&mut entries, "a"));
        assert_eq!(entries[0].device_key.place, None);
    }

    #[test]
    fn whose_key_it_is_is_known_only_where_the_key_signed_in_under_the_host_key_still_pinned() {
        let mut entries = Vec::new();
        let saved = upsert(&mut entries, input(None), || "a".into()).unwrap();
        assert!(install(&mut entries, "a", &saved.identity()));
        let mut entry = entries.remove(0);
        entry.fingerprint = Some("SHA256:own".into());
        let place = KeyPlace {
            fingerprint: entry.fingerprint.clone(),
            signed_in: true,
            ..entry.key_place("me".into())
        };
        type Change<'a> = &'a dyn Fn(&mut Entry, &mut KeyPlace);
        let known = |change: Change<'_>| {
            let (mut entry, mut place) = (entry.clone(), place.clone());
            change(&mut entry, &mut place);
            entry.device_key.place = Some(place);
            entry
                .proven_key_place()
                .map(|(user, pinned)| (user.to_owned(), pinned.to_owned()))
        };
        let own = Some(("me".to_owned(), "SHA256:own".to_owned()));
        assert_eq!(known(&|_, _| ()), own);
        // Pointed at another address since, it is still the same account and server.
        assert_eq!(known(&|entry, _| entry.host = "new.example".into()), own);
        let unknown: [Change<'_>; 7] = [
            &|_, place| place.signed_in = false,
            &|_, place| place.fingerprint = None,
            &|_, place| place.user = String::new(),
            &|entry, _| entry.fingerprint = None,
            &|entry, _| entry.fingerprint = Some(" ".into()),
            &|entry, _| entry.fingerprint = Some("SHA256:other".into()),
            &|entry, _| entry.auth = Auth::Password,
        ];
        for (index, change) in unknown.into_iter().enumerate() {
            assert_eq!(known(change), None, "{index}");
        }
        entry.device_key.place = None;
        assert_eq!(entry.proven_key_place(), None);
        // What an earlier build wrote of a place says nothing of a sign-in.
        let written = r#"{"host": "h", "port": null, "user": "me", "fingerprint": "SHA256:own"}"#;
        assert!(!serde_json::from_str::<KeyPlace>(written).unwrap().signed_in);
    }

    #[test]
    fn how_an_entry_signed_in_before_its_key_is_kept_as_the_method_alone() {
        let mut entries = Vec::new();
        let mut pasted = input(None);
        pasted.auth = Auth::KeyText;
        let saved = upsert(&mut entries, pasted, || "a".into()).unwrap();
        assert!(install(&mut entries, "a", &saved.identity()));
        let written = serde_json::to_value(&entries[0]).unwrap();
        assert_eq!(
            written["deviceKey"],
            serde_json::json!({
                "declined": false, "file": "~/.ssh/authorized_keys",
                "mark": "Octoboard on Desk", "previousAuth": "keyText",
                "place": {
                    "host": "server.example", "port": 22, "user": "me", "fingerprint": null,
                    "signedIn": false
                }
            })
        );
        // Nothing is written for an entry without a key.
        assert!(decline_device_key(&mut entries, "a"));
        let written = serde_json::to_value(&entries[0]).unwrap();
        assert!(written["deviceKey"].get("previousAuth").is_none());
    }

    #[test]
    fn a_key_an_earlier_build_installed_goes_back_to_a_password() {
        let stored: Stored = serde_json::from_value(serde_json::json!({"entries": [{
            "id": "a", "name": "n", "host": "h", "port": 22, "user": "u", "auth": "device",
            "keyPath": null, "fingerprint": null, "octoboarddPath": null,
            "deviceKey": {"declined": false, "file": "~/.ssh/authorized_keys", "mark": "m"}
        }]}))
        .unwrap();
        let mut entries = stored.entries;
        assert_eq!(entries[0].device_key.previous_auth, None);
        assert_eq!(entries[0].auth_without_device_key(), Auth::Password);
        assert!(decline_device_key(&mut entries, "a"));
        assert_eq!(entries[0].auth, Auth::Password);
    }

    #[test]
    fn fingerprints_compare_without_prefix_or_padding() {
        assert!(same_fingerprint("SHA256:abc", "abc"));
        assert!(same_fingerprint("SHA256:abc=", " SHA256:abc "));
        assert!(!same_fingerprint("SHA256:abc", "SHA256:abd"));
        assert!(!same_fingerprint("", "SHA256:"));
    }

    #[test]
    fn entries_survive_a_save_and_a_missing_or_broken_file_is_empty() {
        let scratch = Scratch::new("remote", "entries");
        let path = scratch.0.join(FILE_NAME);
        assert!(load(&path).is_empty());
        let mut entries = Vec::new();
        upsert(&mut entries, input(None), || "a".into()).unwrap();
        save(&path, &entries).unwrap();
        assert_eq!(load(&path), entries);
        let written = std::fs::read_to_string(&path).unwrap();
        assert!(!written.contains("password\":"), "{written}");
        std::fs::write(&path, b"{not json").unwrap();
        assert!(load(&path).is_empty());
    }

    #[test]
    fn a_host_or_user_with_a_space_inside_is_refused() {
        let mut entries = Vec::new();
        let mut host = input(None);
        host.host = "my server".into();
        assert!(upsert(&mut entries, host, new_id).is_err());
        let mut user = input(None);
        user.user = "my user".into();
        assert!(upsert(&mut entries, user, new_id).is_err());
        assert!(entries.is_empty());
    }

    #[test]
    fn what_is_typed_is_saved_trimmed_and_an_empty_optional_field_is_none() {
        let mut entries = Vec::new();
        let mut typed = input(None);
        typed.name = "  Build box ".into();
        typed.user = " me ".into();
        typed.fingerprint = Some(" SHA256:abc ".into());
        typed.octoboardd_path = Some("  /opt/octoboardd ".into());
        let saved = upsert(&mut entries, typed, || "a".into()).unwrap();
        assert_eq!(saved.name, "Build box");
        assert_eq!(saved.user, "me");
        assert_eq!(saved.fingerprint.as_deref(), Some("SHA256:abc"));
        assert_eq!(saved.octoboardd_path.as_deref(), Some("/opt/octoboardd"));
        let mut blank = input(Some("a"));
        blank.octoboardd_path = Some("   ".into());
        let saved = upsert(&mut entries, blank, || unreachable!()).unwrap();
        assert_eq!(saved.octoboardd_path, None);
    }

    #[test]
    fn a_key_file_entry_keeps_its_trimmed_path_and_a_failed_save_changes_nothing() {
        let mut entries = Vec::new();
        let mut keyed = input(None);
        keyed.auth = Auth::Key;
        keyed.key_path = Some("  ~/.ssh/id_rsa ".into());
        let saved = upsert(&mut entries, keyed, || "a".into()).unwrap();
        assert_eq!(saved.key_path.as_deref(), Some("~/.ssh/id_rsa"));
        let before = entries.clone();
        let mut bad = input(Some("a"));
        bad.port = Some(0);
        assert!(upsert(&mut entries, bad, || unreachable!()).is_err());
        assert_eq!(entries, before);
    }

    #[test]
    fn an_entry_that_signed_in_with_a_password_asking_for_the_device_key_is_not_given_it() {
        // The key is installed by a login with a password or key file and then switched to
        // (`use_device_key`); saving the form does not claim one is installed.
        let mut entries = Vec::new();
        upsert(&mut entries, input(None), || "a".into()).unwrap();
        let mut asked = input(Some("a"));
        asked.auth = Auth::Device;
        let saved = upsert(&mut entries, asked, || unreachable!()).unwrap();
        assert_eq!(saved.auth, Auth::Password);
    }

    #[test]
    fn two_entries_for_one_destination_are_kept_apart_by_their_ids() {
        let mut entries = Vec::new();
        let first = upsert(&mut entries, input(None), || "a".into()).unwrap();
        let second = upsert(&mut entries, input(None), || "b".into()).unwrap();
        assert_eq!(entries.len(), 2);
        assert_ne!(first.id, second.id);
        // They name one window identity, so one daemon has one window however it was added.
        assert_eq!(first.identity(), second.identity());
    }

    #[test]
    fn a_pairing_link_pasted_into_the_ssh_form_never_becomes_a_saved_host() {
        let mut device = input(None);
        device.host = "octoboard+direct://v1/example".into();
        assert!(validated(device).is_err());
    }

    #[test]
    fn legacy_ssh_devices_keep_their_destination_credentials_and_pin_when_paired() {
        let legacy = serde_json::json!({"id":"old","name":"Staging","host":"stage","port":2222,"user":"owner","auth":"password","keyPath":null,"fingerprint":"SHA256:abc","octoboarddPath":"/opt/bin/octoboardd"});
        let mut entry: Entry = serde_json::from_value(legacy).unwrap();
        assert!(!entry.direct);
        let before = serde_json::to_value(&entry).unwrap();
        assert!(before.get("direct").is_none());
        entry.direct = true;
        let mut after = serde_json::to_value(&entry).unwrap();
        assert_eq!(
            after.as_object_mut().unwrap().remove("direct"),
            Some(true.into())
        );
        assert_eq!(before, after);
        entry.direct_block = Some(DirectBlock::Mismatch);
        let mut entries = vec![entry];
        let changed = upsert(&mut entries, input(Some("old")), new_id).unwrap();
        assert!(changed.direct);
        assert_eq!(changed.direct_block, Some(DirectBlock::Mismatch));
    }

    #[test]
    fn adding_ssh_preserves_the_original_window_key_but_uses_ssh_for_destination_matching() {
        let mut entry = crate::remote::direct::new_entry();
        entry.direct = true;
        entry.id = "first".into();
        let original = entry.window_identity();
        let changed = upsert(&mut vec![entry], input(Some("first")), new_id).unwrap();
        let loaded: Entry = serde_json::from_value(serde_json::to_value(changed).unwrap()).unwrap();
        assert_eq!(original, loaded.window_identity());
        assert!(loaded.identity().starts_with("ssh:"));
    }

    #[test]
    fn new_ids_are_never_empty_and_never_repeat() {
        let ids: std::collections::HashSet<String> = (0..1000).map(|_| new_id()).collect();
        assert_eq!(ids.len(), 1000);
        assert!(ids.iter().all(|id| !id.is_empty()));
    }

    #[test]
    fn an_entry_is_handed_to_the_ui_by_camel_case_names_and_the_auth_by_a_lowercase_one() {
        let mut keyed = input(None);
        keyed.auth = Auth::Key;
        let mut entries = Vec::new();
        let saved = upsert(&mut entries, keyed, || "a".into()).unwrap();
        let json = serde_json::to_value(&saved).unwrap();
        assert_eq!(json["auth"], "key");
        assert_eq!(json["keyPath"], "~/.ssh/id_ed25519");
        assert!(json["fingerprint"].is_null());
        for auth in [Auth::Password, Auth::Device] {
            let expected = if auth == Auth::Password {
                "password"
            } else {
                "device"
            };
            assert_eq!(serde_json::to_value(auth).unwrap(), expected);
        }
        // What the UI sends to be saved is read by the same names.
        let sent: EntryInput = serde_json::from_value(serde_json::json!({
            "id": null, "name": "n", "host": "h", "port": 22, "user": "u", "auth": "device",
            "keyPath": null, "fingerprint": null, "octoboarddPath": "/x"
        }))
        .unwrap();
        assert_eq!(sent.auth, Auth::Device);
        assert_eq!(sent.octoboardd_path.as_deref(), Some("/x"));
    }

    #[test]
    fn a_saved_file_holds_no_secret_whatever_the_entry_signs_in_with() {
        let scratch = Scratch::new("remote", "entries-secret");
        let path = scratch.0.join(FILE_NAME);
        let mut entries = Vec::new();
        for (index, auth) in [Auth::Password, Auth::Key, Auth::Device]
            .into_iter()
            .enumerate()
        {
            let mut typed = input(None);
            typed.auth = auth;
            typed.host = format!("host{index}");
            let saved = upsert(&mut entries, typed, || format!("e{index}")).unwrap();
            if auth == Auth::Device {
                assert!(install(&mut entries, &saved.id, &saved.identity()));
            }
        }
        save(&path, &entries).unwrap();
        let written = std::fs::read_to_string(&path).unwrap().to_lowercase();
        for forbidden in ["secret", "passphrase", "\"password\":", "private"] {
            assert!(!written.contains(forbidden), "{forbidden} in {written}");
        }
    }

    #[test]
    fn an_automatic_entry_keeps_no_key_path_and_gives_up_an_installed_device_key() {
        let mut entries = Vec::new();
        let saved = upsert(&mut entries, input(None), || "a".into()).unwrap();
        assert!(install(&mut entries, "a", &saved.identity()));
        let installed = entries[0].clone();
        let mut automatic = input(Some("a"));
        automatic.auth = Auth::Auto;
        let changed = upsert(&mut entries, automatic, || unreachable!()).unwrap();
        assert_eq!(changed.auth, Auth::Auto);
        assert_eq!(changed.key_path, None);
        assert!(installed.has_device_key() && !changed.has_device_key());
        assert_eq!(changed.device_key, DeviceKey::default());
    }

    #[test]
    fn the_port_the_ui_sends_may_be_a_number_null_or_missing() {
        let sent = |port: &str| -> EntryInput {
            serde_json::from_str(&format!(
                r#"{{"id":null,"name":"n","host":"h","user":"","auth":"auto"{port},"keyPath":null,"fingerprint":null,"octoboarddPath":null}}"#
            ))
            .unwrap()
        };
        assert_eq!(sent(r#","port":2222"#).port, Some(2222));
        assert_eq!(sent(r#","port":null"#).port, None);
        assert_eq!(sent("").port, None);
        assert_eq!(sent("").auth, Auth::Auto);
    }
}
