//! Opening a remote daemon in its own window over a paired connection or SSH.
//!
//! A paired entry uses the shared Direct client first. Its local listener authenticates
//! the window and carries control and terminal sockets over the same session. Only a
//! reachability failure lets the owner choose an already configured SSH route.
//!
//! The application makes the SSH connection itself (`ssh`), finds `octoboardd` on the remote
//! machine and reads the daemon's owner key, protocol generation and version through
//! `octoboardd address --json` (`octoboardd`), refuses a daemon of another generation before any
//! window opens, and then opens the window (`daemon_window`) on a loopback port of its own whose
//! connections are each carried by a run of `octoboardd proxy` over that connection (`tunnel`).
//! The pipeline is `connect`'s. The remote daemon never listens beyond its own loopback and owner
//! endpoint; nothing here asks anything of it beyond carrying connections (a remote window also
//! forwards the loopback addresses of the daemon's machine it opens, `forward`), so closing the
//! window or quitting the application ends the SSH connection and nothing on the remote daemon.
//!
//! After a first connection authenticated with the remote user's own password or key, the
//! application asks the owner whether to install a key of this device's own for the remote user,
//! and where they agree connects with it from then on (`device_key`), its private key kept in the
//! system's credential store (`credentials`). A new saved daemon that names another address of a
//! host with such a key may have its first connection signed in with that key, to be given one of
//! its own (`lent_key`). The key is taken back, its line out of the host's file and the private key
//! out of the credential store, when the saved daemon is removed or, with the owner's agreement,
//! saved as one the key cannot serve, when its key is turned off, and for all of them at once before
//! an uninstall (`key_removal`). The host's file is written from one place alone
//! (`authorized_keys`), and the saved daemons are read and changed through one place too (`saved`).
//! The user's OpenSSH configuration applies to every SSH connection (`ssh_config`): a host alias is
//! connected to as the configuration says, and an entry that signs in automatically uses the SSH
//! agent's keys and the key files, as `ssh` does.
//!
//! The owner reaches a remote daemon from the Remote devices page the main window provides
//! (`page::request_page`, from the Remote Devices item), which lists, adds and connects to the
//! saved remote daemons and opens the window of the one it connects to; or directly from the
//! Remote menu, the Dock menu, the windows' system menus on Windows (`menu::system_menu`) and the
//! jump list (`actions`), which connect quietly and leave a question or a failure to that page
//! (`page`). The menu bar icon's menu lists the connected ones, and offers no way to connect. Only
//! the local daemon's window may use the commands (`permissions/remote-daemons.toml`), and none of
//! them returns a secret: a password or passphrase goes in, the browser's address with the owner
//! key is opened by the shell itself (`browser`), and device keys stay in the credential store.
//! The page lists the saved remote daemons and how each is connected, kept up to date through
//! `CHANGED_EVENT` and `remote_daemons_status`. The types the UI exchanges with these commands
//! are `outcome`'s.

mod actions;
mod authorized_keys;
mod browser;
mod connect;
mod credentials;
mod device_key;
mod direct;
mod entries;
pub mod files;
mod forward;
mod key_removal;
pub mod left_behind;
mod lent_key;
mod octoboardd;
mod outcome;
pub mod page;
mod restore;
mod saved;
mod ssh;
mod ssh_config;
mod tunnel;
mod update_progress;

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::watch;

use crate::config_dir::config_path;
use crate::system_changes::{Answer, Change, Cleared, Exception, Outcome};
pub use actions::{
    handle_menu_item, launch_action, menu_entries, open_browser_again, run_menu_action, MenuAction,
    DEVICES_ARGUMENT, MAIN_WINDOW_ARGUMENT, OPEN_ARGUMENT,
};
// The macOS Remote menu's and the Dock menu's item ids.
#[cfg(all(test, target_os = "macos"))]
pub use actions::menu_action;
#[cfg(target_os = "macos")]
pub use actions::{DEVICES_ITEM_ID, MAIN_WINDOW_ITEM_ID, OPEN_ITEM_PREFIX};
pub use entries::{Entry, EntryInput};
use key_removal::KeyReport;
#[cfg(test)]
pub use key_removal::PrivateKeyLeft;
pub use key_removal::{KeyRemoval, LineRemoval};
pub use outcome::{ConnectOutcome, ConnectRequest, ConnectionState, Status, ViaName};
pub use restore::{
    begin as begin_restore, holding_main, remember as remember_windows, RestoreState,
};
pub use saved::SaveOutcome;

/// What the application keeps of the remote windows it has open.
#[derive(Default)]
pub struct RemoteState {
    direct: direct::State,
    /// Serializes the reads and writes of the entries' file.
    entries: Mutex<()>,
    /// The connection of each remote window, by the window's label.
    windows: Mutex<HashMap<String, Live>>,
    /// The daemons a connection is being made to, by identity, for a second request to wait on.
    connecting: connect::Connecting,
    /// What a connection asked for away from the Remote devices page left it to show.
    page: page::PageState,
    /// The saved daemons a launch could not bring back for a version mismatch.
    left_behind: left_behind::LeftBehind,
    /// The copies of remote files being written for "Download and open" (`files`).
    files: files::Copies,
}

struct Live {
    /// The identity of the daemon (`Entry::identity`) as its entry named it when the connection was
    /// first made; `Live::destination` is the one it is connected at now. Its window keeps what it
    /// remembers under this one. Two connections share one only where the entry has pinned another
    /// host key in between.
    identity: String,
    entry_id: String,
    signed_in: Option<SignedIn>,
    direct: Option<Arc<direct::Link>>,
    /// The entry's name, which the menu bar icon's menu shows the daemon by.
    name: String,
    /// When the connection was made, as a rank among the others (`NEXT_ORDER`): the menu bar icon's
    /// menu lists the connected daemons in the order they were connected in, and a quit remembers
    /// the windows in that order.
    order: u64,
    stop: watch::Sender<bool>,
    /// Whether its connection is up.
    connected: watch::Receiver<bool>,
    via: Via,
    /// The loopback ports of the daemon's machine its window forwards (`forward`); none for a
    /// connection held for the browser, which has no window to open an address from.
    forwards: Option<Arc<forward::Forwards>>,
    /// The connection itself, for its window's Try again (`remote_connection_retry`).
    link: Option<Arc<tunnel::Link>>,
}

impl Live {
    /// The SSH destination the connection was last made to, as its entry named it (`Entry::identity`).
    fn destination(&self) -> String {
        self.link
            .as_ref()
            .and_then(|link| link.identity())
            .unwrap_or_else(|| self.identity.clone())
    }
}

/// The account a held connection is signed in to and the server that has it, whatever address led
/// there. Neither changes while the connection is held: its reconnections are held to both.
#[derive(Clone, Debug, PartialEq, Eq)]
struct SignedIn {
    /// The user signed in as, never the blank an entry leaves to the SSH configuration.
    user: String,
    /// The host key the server was verified by.
    fingerprint: String,
}

impl SignedIn {
    /// Whether `entry` is held to the host key of this server, or to none.
    fn agrees_with_pin_of(&self, entry: &Entry) -> bool {
        entry
            .fingerprint
            .as_deref()
            .is_none_or(|pinned| entries::same_fingerprint(pinned, &self.fingerprint))
    }

    /// Where `entry`, which the connection was made for, now leads (`home` as for
    /// `ssh_config::resolve_entry`), if that is still this account of this server. `None` for
    /// another user or host key, and where either cannot be told: nothing pinned, or a destination
    /// that does not resolve.
    fn followed_by(&self, entry: &Entry, home: Option<&Path>) -> Option<ssh_config::Resolved> {
        if entry.fingerprint.is_none() || !self.agrees_with_pin_of(entry) {
            return None;
        }
        ssh_config::resolve_entry(home, entry)
            .ok()
            .filter(|now| now.user == self.user)
    }
}

/// The rank the next connection is given (`Live::order`).
static NEXT_ORDER: AtomicU64 = AtomicU64::new(0);

/// The rank of a connection made now.
fn next_order() -> u64 {
    NEXT_ORDER.fetch_add(1, Ordering::SeqCst)
}

impl RemoteState {
    fn windows(&self) -> std::sync::MutexGuard<'_, HashMap<String, Live>> {
        self.windows.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Ends the connection kept under `label`, which is let go: its port and its SSH connection
    /// end. Whether there was one.
    pub(crate) fn end(&self, label: &str) -> bool {
        match self.windows().remove(label) {
            Some(live) => {
                if let Some(link) = live.direct {
                    link.stop();
                }
                let _ = live.stop.send(true);
                true
            }
            None => false,
        }
    }

    /// Holds a connection under `label` for a test, and gives what says it was stopped.
    #[cfg(test)]
    pub(crate) fn hold_for_test(&self, label: &str) -> watch::Receiver<bool> {
        let (held, stopped) = live(label, label, next_order(), Via::Window);
        self.windows().insert(label.to_owned(), held);
        stopped
    }

    /// The saved daemon the connection kept under `key` was made for, and the address the browser
    /// is opened at for it; `None` where that is no connection held for the browser.
    fn browser_of(&self, key: &str) -> Option<(String, String)> {
        match self.windows().get(key) {
            Some(Live {
                entry_id,
                via: Via::Browser { url },
                ..
            }) => Some((entry_id.clone(), url.clone())),
            _ => None,
        }
    }

    /// The entries with a window of the application open, in the order their connections were made.
    fn window_entries(&self) -> Vec<String> {
        let mut open: Vec<(u64, String)> = self
            .windows()
            .values()
            .filter(|live| matches!(live.via, Via::Window))
            .map(|live| (live.order, live.entry_id.clone()))
            .collect();
        open.sort();
        open.into_iter().map(|(_, id)| id).collect()
    }
}

/// A remote daemon the application holds a connection to, as the menu bar icon's menu lists it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConnectedDaemon {
    /// The label of its window, or for one held for the browser the key its connection is kept
    /// under (no window has it).
    pub key: String,
    pub entry_id: String,
    pub name: String,
    /// Whether it is shown in the system's browser rather than in a window of the application.
    pub in_browser: bool,
}

/// The remote daemons the application holds a connection to, in the order they were connected in.
pub fn connected_daemons(app: &AppHandle) -> Vec<ConnectedDaemon> {
    let mut held: Vec<(u64, ConnectedDaemon)> = app
        .state::<RemoteState>()
        .windows()
        .iter()
        .map(|(key, live)| {
            (
                live.order,
                ConnectedDaemon {
                    key: key.clone(),
                    entry_id: live.entry_id.clone(),
                    name: live.name.clone(),
                    in_browser: matches!(live.via, Via::Browser { .. }),
                },
            )
        })
        .collect();
    held.sort_by_key(|(order, _)| *order);
    held.into_iter().map(|(_, daemon)| daemon).collect()
}

/// The event a remote window is sent when its forwarded ports (`forward`) changed: one made, stopped, or
/// opened at another address.
pub const FORWARDS_CHANGED_EVENT: &str = "remote-forwards-changed";

/// The event a remote window is sent when its SSH connection is up again after it dropped, for the
/// window to connect to its daemon at once rather than after its pause.
pub const CONNECTION_UP_EVENT: &str = "remote-connection-up";

/// What a held connection is shown in.
#[derive(Clone, Debug)]
enum Via {
    /// A window of the application, the connection kept under the window's label.
    Window,
    /// The system's browser, at this address on the connection's port with the owner key: the
    /// remote daemon's own UI, for a daemon of another protocol generation, which no window of the
    /// application can show. Kept under a label of its own (`browser_label`).
    Browser { url: String },
}

/// What the key of a connection held for the browser starts with; no window has such a label.
const BROWSER_LABEL_PREFIX: &str = "browser-";

/// What the connection of rank `order`, held for the browser for the entry `id`, is kept under. The
/// rank keeps it apart from one the entry still holds to a daemon it named before, which it must not
/// replace.
fn browser_label(id: &str, order: u64) -> String {
    format!("{BROWSER_LABEL_PREFIX}{id}-{order}")
}

/// The event every window is sent when the remote daemons, or the state of their connections, may
/// have changed: the local window's Remote devices button and page read them again.
pub const CHANGED_EVENT: &str = "remote-daemons-changed";

/// The saved remote daemons changed: every window is told, and the native menus that list them
/// (the menu bar and the Dock menu, the jump list and the system menus) are rebuilt.
fn entries_changed(app: &AppHandle) {
    let _ = app.emit(CHANGED_EVENT, ());
    crate::menu::remote_daemons_changed(app);
}

/// A connection was made, ended, dropped or made again: every window is told, and the menu bar
/// icon's menu, which lists the connected daemons, is rebuilt. The saved daemons are not read.
pub(crate) fn connections_changed(app: &AppHandle) {
    let _ = app.emit(CHANGED_EVENT, ());
    crate::tray::daemons_changed(app);
}

/// The forwarded ports of the remote window labelled `label`, if it holds a connection: no window
/// forwards through another's.
fn forwards_of(app: &AppHandle, label: &str) -> Option<Arc<forward::Forwards>> {
    app.state::<RemoteState>()
        .windows()
        .get(label)
        .and_then(|live| live.forwards.clone())
}

/// The address to open `url` at in this computer's browser, for the calling window: `url` as it is
/// unless it is an address on the loopback of the daemon's machine and the window holds a connection
/// to forward it over, and else the address of this computer's port forwarded to it, once that is
/// held (see `forward`). A failure is told by kind, for the page to word.
#[tauri::command]
pub async fn remote_link_address(
    app: AppHandle,
    webview_window: tauri::WebviewWindow,
    url: String,
) -> Result<String, forward::Failure> {
    let Some(target) = forward::target(&url) else {
        return Ok(url);
    };
    let label = webview_window.label();
    match forwards_of(&app, label) {
        Some(forwards) => forwards.open(&url, &target).await,
        // Only a remote window may call this; any other is given the address as written. A remote
        // daemon's window whose connection is gone has nowhere to forward to, and as written the
        // address would lead to this computer.
        None if label.starts_with(crate::daemon_window::REMOTE_LABEL_PREFIX) => {
            Err(forward::Failure::disconnected(target.port))
        }
        None => Ok(url),
    }
}

/// Forwards the callback address `url` of a sign-in, a loopback address of the daemon's machine, to the same port
/// number on this computer for the calling window, so that the browser's redirect to it reaches the daemon's machine;
/// the lease to let it go with when the sign-in ends (`remote_callback_forward_release`). Where that number is taken
/// here, the SSH server does not allow forwarding or the connection is down, it fails by kind and no other port is
/// used: the address cannot be rewritten. Only a remote window that holds a connection forwards.
#[tauri::command]
pub async fn remote_callback_forward(
    app: AppHandle,
    webview_window: tauri::WebviewWindow,
    url: String,
) -> Result<u64, forward::Failure> {
    let target = forward::target(&url).ok_or_else(|| forward::Failure {
        kind: forward::FailureKind::Failed,
        port: 0,
        detail: Some("not an address on the daemon machine's loopback".into()),
    })?;
    match forwards_of(&app, webview_window.label()) {
        Some(forwards) => forwards.forward_callback(&target).await,
        None => Err(forward::Failure::disconnected(target.port)),
    }
}

/// Lets go the calling window's callback forward lease `lease` (`remote_callback_forward`), whose sign-in ended.
#[tauri::command]
pub fn remote_callback_forward_release(
    app: AppHandle,
    webview_window: tauri::WebviewWindow,
    lease: u64,
) {
    if let Some(forwards) = forwards_of(&app, webview_window.label()) {
        forwards.release_callback(lease);
    }
}

/// The calling window's forwarded ports, in the order they were made.
#[tauri::command]
pub fn remote_forwards_list(
    app: AppHandle,
    webview_window: tauri::WebviewWindow,
) -> Vec<forward::ForwardInfo> {
    forwards_of(&app, webview_window.label()).map_or_else(Vec::new, |forwards| forwards.list())
}

/// Stops the calling window's forward of the remote port `remote_port`: its port is let go and the
/// connections passing through it are cut.
#[tauri::command]
pub fn remote_forward_stop(app: AppHandle, webview_window: tauri::WebviewWindow, remote_port: u16) {
    if let Some(forwards) = forwards_of(&app, webview_window.label()) {
        forwards.stop(remote_port);
    }
}

pub(crate) fn direct_window_failed(app: &AppHandle, label: &str) {
    let id = app
        .state::<RemoteState>()
        .windows()
        .get(label)
        .map(|live| live.entry_id.clone());
    if let Some(id) = id {
        page::hand_over(
            app,
            id,
            ConnectOutcome::DirectFailed {
                reason: direct::Failure::Internal,
                ssh_fallback: false,
            },
        );
    }
}

/// Lets the calling remote window's next connection start again at once, whatever
/// pause a failed attempt left: the window's Try again, which calls this before it connects.
#[tauri::command]
pub async fn remote_connection_retry(app: AppHandle, webview_window: tauri::WebviewWindow) {
    let link = app
        .state::<RemoteState>()
        .windows()
        .get(webview_window.label())
        .and_then(|live| {
            if let Some(direct) = &live.direct {
                direct.retry_now();
            }
            live.link.clone()
        });
    if let Some(link) = link {
        link.retry_now().await;
    }
}

/// The SSH host and port the calling remote window's connection is made to, as the SSH configuration
/// resolves the entry's host, for the window's Access section to name the machine by; none where the
/// window holds no connection.
#[tauri::command]
pub fn remote_connection_target(
    app: AppHandle,
    webview_window: tauri::WebviewWindow,
) -> Option<ConnectionTarget> {
    let link = app
        .state::<RemoteState>()
        .windows()
        .get(webview_window.label())
        .and_then(|live| live.link.clone())?;
    let (host, port) = link.address();
    Some(ConnectionTarget { host, port })
}

/// Where a remote window's SSH connection goes (`remote_connection_target`).
#[derive(serde::Serialize, Debug, PartialEq, Eq)]
pub struct ConnectionTarget {
    host: String,
    port: u16,
}

/// Shows and focuses the local daemon's window.
#[tauri::command]
pub fn main_window_show(app: AppHandle) {
    actions::show_main_window(&app);
}

/// The saved remote daemons of this application (`saved`): the entries' file under the
/// application's config directory, with their device keys in the system's credential store under
/// the application's own service.
fn saved(app: &AppHandle) -> Result<saved::Saved<'_>, String> {
    let state = app.state::<RemoteState>().inner();
    Ok(saved::Saved {
        path: config_path(app, entries::FILE_NAME).map_err(|err| err.to_string())?,
        lock: &state.entries,
        connecting: &state.connecting,
        store: credentials::system(),
        service: credentials::service(&app.config().identifier),
        home: ssh::home_dir(),
    })
}

/// A saved remote daemon as the list gives it to the UI.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listed {
    #[serde(flatten)]
    entry: Entry,
    /// The user the entry signs in as, where it leaves the user to the SSH configuration: the one
    /// that resolves to (blank where none does), as the clean-up lists the entry's key.
    signs_in_as: String,
    needs_pairing: bool,
}

/// The remote daemons the owner has added.
#[tauri::command]
pub fn remote_daemons_list(app: AppHandle) -> Result<Vec<Listed>, String> {
    let home = ssh::home_dir();
    let saved = saved(&app)?;
    direct::recover(&app, &saved);
    Ok(saved
        .list()
        .into_iter()
        .map(|entry| Listed {
            needs_pairing: entry.direct
                && (entry.direct_block.is_some()
                    || app.state::<RemoteState>().direct.needs_pairing(&entry.id)),
            signs_in_as: if entry.host.is_empty() {
                String::new()
            } else {
                ssh_config::user_of(home.as_deref(), &entry)
            },
            entry,
        })
        .collect())
}

/// Saves a remote daemon, new or changed, as the dialog shows it: every field is taken as given,
/// the pinned host key fingerprint included, so a dialog that shows the pin sends it back and one
/// that sends `null` removes it. The UI keeps the pin when the owner pastes nothing over it. A
/// save that would give up the entry's device key changes nothing and says so, until it is sent
/// again with what the owner agreed to as `confirmed`; it then says what became of the key.
#[tauri::command]
pub async fn remote_daemon_save(
    app: AppHandle,
    entry: EntryInput,
    confirmed: Option<String>,
) -> Result<SaveOutcome, String> {
    let before = entry.id.as_deref().and_then(|id| {
        saved(&app)
            .ok()?
            .list()
            .into_iter()
            .find(|one| one.id == id)
    });
    let outcome = saved(&app)?.save(entry, confirmed.as_deref()).await?;
    if let SaveOutcome::Saved(saved) = &outcome {
        left_behind::saved(&app, before.as_ref(), &saved.entry);
        // Outside the entries' lock: rebuilding the menus reads them again, on the main thread,
        // which may be this one.
        entries_changed(&app);
    }
    Ok(outcome)
}

/// Removes the saved device and its local credentials. A Direct window is closed
/// with the pairing. A live SSH connection may stay open until its owner closes it.
#[tauri::command]
pub async fn remote_daemon_remove(app: AppHandle, id: String) -> Result<KeyRemoval, String> {
    let removal = saved(&app)?.remove(&id).await?;
    direct::end(&app, &id);
    left_behind::forget(&app, &id);
    entries_changed(&app);
    Ok(removal)
}

/// Turns this device's key on or off for the remote daemon `id`: off takes an installed key back
/// and keeps the saved daemon; on has its next connection ask before installing one.
#[tauri::command]
pub async fn remote_daemon_device_key_set(
    app: AppHandle,
    id: String,
    enabled: bool,
) -> Result<KeyRemoval, String> {
    let removal = saved(&app)?.set_device_key(&id, enabled).await?;
    entries_changed(&app);
    Ok(removal)
}

/// This device's keys as the shell registers them for the clean-up before the application is
/// uninstalled (`crate::system_changes`): the saved remote daemons with a key installed, and those
/// with only a private half left in the credential store; and taking every one of them back, which
/// turns the key off for each. Reached through that clean-up alone, in the local daemon's window.
pub struct DeviceKeys;

impl Exception for DeviceKeys {
    fn kind(&self) -> &'static str {
        "device_key"
    }

    fn in_effect<'a>(&'a self, app: &'a AppHandle) -> Answer<'a, Change> {
        Box::pin(async move {
            let saved = saved(app)?;
            let mut items: Vec<_> = saved.with_device_key()?.iter().map(key_change).collect();
            items.extend(
                saved
                    .read()?
                    .iter()
                    .filter(|entry| entry.direct)
                    .map(direct_key),
            );
            Ok(items)
        })
    }

    fn clear_all<'a>(&'a self, app: &'a AppHandle) -> Answer<'a, Cleared> {
        Box::pin(async move {
            let saved = saved(app)?;
            let mut cleared: Vec<_> = saved
                .remove_all_device_keys()
                .await?
                .into_iter()
                .map(key_cleared)
                .collect();
            cleared.extend(
                clear_direct(&saved, |id| {
                    direct::end(app, id);
                    left_behind::forget(app, id);
                })
                .await?,
            );
            entries_changed(app);
            Ok(cleared)
        })
    }
}

async fn clear_direct(
    saved: &saved::Saved<'_>,
    removed: impl Fn(&str),
) -> Result<Vec<Cleared>, String> {
    let mut cleared = Vec::new();
    for entry in saved.read()?.into_iter().filter(|entry| entry.direct) {
        let outcome = match direct::remove_route(saved, &entry.id, || removed(&entry.id)).await {
            Ok(()) => Outcome::Cleared,
            Err(reason) => Outcome::DeviceKeyLeft {
                removal: KeyRemoval {
                    line: LineRemoval::NotInstalled,
                    private_key_left: Some(key_removal::PrivateKeyLeft {
                        service: format!("{}.direct", saved.service),
                        account: entry.id.clone(),
                        host: entry.name.clone(),
                        user: String::new(),
                        detail: format!("direct.{reason:?}").to_ascii_lowercase(),
                    }),
                },
            },
        };
        cleared.push(Cleared {
            change: direct_key(&entry),
            outcome,
        });
    }
    Ok(cleared)
}

fn direct_key(entry: &Entry) -> Change {
    Change::DeviceKey {
        id: format!("direct:{}", entry.id),
        name: entry.name.clone(),
        host: entry.name.clone(),
        user: String::new(),
        on_server: false,
    }
}

/// The device key of the saved daemon `entry`, as the clean-up lists it: installed on the host
/// where the entry signs in with it, and otherwise only its private half, kept on this computer.
fn key_change(entry: &Entry) -> Change {
    let place = key_removal::place_of(ssh::home_dir().as_deref(), entry);
    Change::DeviceKey {
        id: entry.id.clone(),
        name: entry.name.clone(),
        host: place.host,
        user: place.user,
        on_server: entry.has_device_key(),
    }
}

/// What taking one device key back came to, as the clean-up tells it: cleared where its line is
/// off the host and its private half out of the credential store, and otherwise both parts as
/// they were answered.
fn key_cleared(report: KeyReport) -> Cleared {
    let KeyReport {
        id,
        name,
        host,
        user,
        on_server,
        removal,
    } = report;
    // A file left possibly incomplete is not a key cleared: the owner has it to restore.
    let gone = matches!(
        removal.line,
        LineRemoval::Removed | LineRemoval::NotInstalled
    ) && removal.private_key_left.is_none();
    Cleared {
        change: Change::DeviceKey {
            id,
            name,
            host,
            user,
            on_server,
        },
        outcome: if gone {
            Outcome::Cleared
        } else {
            Outcome::DeviceKeyLeft { removal }
        },
    }
}

/// Inspects a pairing link locally or advances the pending request for this page.
#[tauri::command]
pub async fn remote_direct(
    app: AppHandle,
    request: direct::Request,
) -> Result<direct::Reply, direct::Failure> {
    direct::run(&app, request).await
}

/// Connects to a remote daemon and opens its window, or says why it did not.
///
/// Where the daemon has a window already, that one is brought forward. Called from the Remote
/// devices page, which may have been loaded again while the connection was made, an outcome that
/// has to be shown is handed to the page again (`page::hand_over`) rather than lost with the page
/// that asked.
#[tauri::command]
pub async fn remote_daemon_connect(
    app: AppHandle,
    webview: tauri::Webview,
    mut request: ConnectRequest,
    on_progress: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<ConnectOutcome, String> {
    let from_main = crate::daemon_window::is_main(webview.label());
    request.progress = on_progress.map(|id| id.channel_on(webview));
    let loads = page::loads(&app);
    let id = request.id.clone();
    let outcome = connect::connect(&app, request, None).await?;
    if from_main && page::should_hand_back(loads, page::loads(&app), &outcome) {
        page::hand_over(&app, id, outcome.clone());
    }
    Ok(outcome)
}

/// Ends every connection made for the remote daemon `id`: those held for the browser, and its
/// windows', closing the windows. Their ports are let go and the SSH connections ended, nothing asked
/// of the remote daemon.
#[tauri::command]
pub fn remote_daemon_disconnect(app: AppHandle, id: String) {
    let (windows, browsers): (Vec<_>, Vec<_>) = connected_daemons(&app)
        .into_iter()
        .filter(|daemon| daemon.entry_id == id)
        .partition(|daemon| !daemon.in_browser);
    for daemon in browsers {
        window_closed(&app, &daemon.key);
    }
    for ConnectedDaemon { key: label, .. } in windows {
        let closing = app.clone();
        // Destroyed rather than closed, as a menu bar icon's Disconnect does; its connection ends
        // with it (`window_closed`).
        let _ = app.run_on_main_thread(move || {
            crate::background::disconnect_window(&closing, &label);
        });
    }
}

/// Ends the connection of the remote window labelled `label`, which has closed (or never opened):
/// the port is let go and the SSH connection ended, nothing asked of the remote daemon, and the copies it
/// had begun and not opened are removed.
pub fn window_closed(app: &AppHandle, label: &str) {
    let ended = app.state::<RemoteState>().end(label);
    // After the connection is gone, so that a copy begun meanwhile was refused, or is removed here.
    app.state::<RemoteState>().files.window_closed(label);
    if ended {
        connections_changed(app);
    }
}

/// Every connection held, with the saved daemon it is a connection to; the saved daemons it names
/// none for are not connected.
#[tauri::command]
pub fn remote_daemons_status(app: AppHandle) -> Vec<Status> {
    let (entries, home) = saved(&app)
        .map(|saved| (saved.list(), saved.home))
        .unwrap_or_default();
    statuses(&app.state::<RemoteState>(), &entries, home.as_deref())
}

/// How each connection `state` holds stands, `entries` being the saved daemons now. One whose entry
/// has been removed, or names another account or server since, is no saved daemon's: opening that
/// entry makes a connection of its own (`connect::showing`).
fn statuses(state: &RemoteState, entries: &[Entry], home: Option<&Path>) -> Vec<Status> {
    let state_ref = state;
    let held: Vec<_> = state
        .windows()
        .values()
        .map(|live| {
            (
                live.entry_id.clone(),
                live.destination(),
                live.signed_in.clone(),
                match live.via {
                    Via::Window if live.direct.is_some() => ViaName::Direct,
                    Via::Window => ViaName::Window,
                    Via::Browser { .. } => ViaName::Browser,
                },
                if *live.connected.borrow() {
                    ConnectionState::Connected
                } else {
                    ConnectionState::Reconnecting
                },
            )
        })
        .collect();
    // The SSH configuration is read with the connections let go of.
    held.into_iter()
        .map(|(id, identity, signed_in, via, state)| {
            let still_named =
                entries
                    .iter()
                    .find(|one| one.id == id)
                    .is_some_and(|one| match signed_in {
                        None => one.direct,
                        Some(signed_in) => {
                            (one.identity() == identity && signed_in.agrees_with_pin_of(one))
                                || signed_in.followed_by(one, home).is_some()
                        }
                    });
            Status {
                ssh_fallback: still_named
                    && matches!(via, ViaName::Direct)
                    && state_ref.direct.allow_ssh(&id),
                id: still_named.then_some(id),
                via,
                state,
            }
        })
        .collect()
}

/// The entries with a window of the application open, in the order their connections were made.
fn window_entries(app: &AppHandle) -> Vec<String> {
    app.state::<RemoteState>().window_entries()
}

/// Ends every remote window's connection, as the application quits.
pub fn end_all(app: &AppHandle) {
    app.state::<RemoteState>().direct.cancel(None);
    let all: Vec<Live> = app
        .state::<RemoteState>()
        .windows()
        .drain()
        .map(|(_, live)| live)
        .collect();
    for live in all {
        let _ = live.stop.send(true);
    }
}

/// A connection kept for a test, with the receiving end of its stop.
#[cfg(test)]
fn live(identity: &str, entry_id: &str, order: u64, via: Via) -> (Live, watch::Receiver<bool>) {
    let (stop, stopped) = watch::channel(false);
    let (_, connected) = watch::channel(true);
    (
        Live {
            identity: identity.into(),
            entry_id: entry_id.into(),
            direct: None,
            signed_in: Some(SignedIn {
                user: "owner".into(),
                fingerprint: "SHA256:held".into(),
            }),
            name: entry_id.into(),
            order,
            stop,
            connected,
            via,
            forwards: None,
            link: None,
        },
        stopped,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The window reads the target as `{host, port}`, the two the SSH connection is made to.
    #[test]
    fn the_connection_target_reaches_the_window_as_a_host_and_a_port() {
        let target = ConnectionTarget {
            host: "10.1.2.3".into(),
            port: 2200,
        };
        assert_eq!(
            serde_json::to_value(target).unwrap(),
            serde_json::json!({"host": "10.1.2.3", "port": 2200})
        );
    }

    #[test]
    fn ending_a_window_s_connection_stops_it_and_lets_it_go_once() {
        let state = RemoteState::default();
        let (kept, stopped) = live("ssh:u@h:22", "a", 0, Via::Window);
        state.windows().insert("daemon-1".into(), kept);
        assert!(state.end("daemon-1"));
        assert!(*stopped.borrow());
        assert!(state.windows().is_empty());
        assert!(!state.end("daemon-1"));
    }

    #[test]
    fn the_windows_a_quit_remembers_follow_the_order_their_connections_were_made_in() {
        let state = RemoteState::default();
        // Labels say the order the windows were registered in, not the one the connections came in.
        for (label, entry, order) in [("daemon-1", "late", 7), ("daemon-9", "early", 2)] {
            state
                .windows()
                .insert(label.into(), live("i", entry, order, Via::Window).0);
        }
        let browser = Via::Browser { url: "u".into() };
        state
            .windows()
            .insert("browser-b".into(), live("j", "b", 1, browser).0);
        assert_eq!(state.window_entries(), ["early", "late"]);
    }

    #[test]
    fn a_browser_connection_does_not_replace_one_its_entry_still_holds_elsewhere() {
        let state = RemoteState::default();
        let mut stops = Vec::new();
        for (identity, order) in [("ssh:owner@old:22", 3), ("ssh:other@old:22", 4)] {
            let browser = Via::Browser {
                url: format!("u{order}"),
            };
            let (held, stopped) = live(identity, "e", order, browser);
            state.windows().insert(browser_label("e", order), held);
            stops.push(stopped);
        }
        assert_eq!(state.windows().len(), 2);
        // Each is opened again at its own address, by the key its tab has.
        for order in [3, 4] {
            assert_eq!(
                state.browser_of(&browser_label("e", order)),
                Some(("e".into(), format!("u{order}")))
            );
        }
        let (window, _) = live("ssh:owner@new:22", "e", 5, Via::Window);
        state.windows().insert("daemon-1".into(), window);
        assert_eq!(state.browser_of("daemon-1"), None);
        for stopped in stops {
            // Neither stopped, nor let go of, which would end its tunnel just the same.
            assert!(!stopped.has_changed().expect("the connection is held"));
        }
    }

    #[test]
    fn a_connection_is_its_saved_daemon_s_only_while_that_names_the_same_account_and_server() {
        let state = RemoteState::default();
        let (held, _) = live("ssh:owner@old:22", "e", 0, Via::Window);
        state.windows().insert("daemon-1".into(), held);
        let ids = |entries: &[Entry]| -> Vec<Option<String>> {
            statuses(&state, entries, None)
                .into_iter()
                .map(|status| status.id)
                .collect()
        };
        let entry = |host: &str, user: &str, fingerprint: Option<&str>| Entry {
            direct_block: None,
            direct_preferences: false,
            direct: false,
            id: "e".into(),
            name: "n".into(),
            host: host.into(),
            port: Some(22),
            user: user.into(),
            auth: entries::Auth::Password,
            key_path: None,
            fingerprint: fingerprint.map(str::to_owned),
            octoboardd_path: None,
            device_key: Default::default(),
        };
        let held_for = |entry: Entry| ids(&[entry]) == [Some("e".to_owned())];
        // The address it was connected at, the pin cleared since, or another address of it.
        assert!(held_for(entry("old", "owner", None)));
        assert!(held_for(entry("new", "owner", Some("SHA256:held"))));
        // Another account, another server, one that cannot be told, and a removed entry: the
        // connection is still listed, as nobody's.
        assert_eq!(ids(&[entry("old", "other", Some("SHA256:held"))]), [None]);
        assert_eq!(ids(&[entry("new", "owner", Some("SHA256:new"))]), [None]);
        assert_eq!(ids(&[entry("old", "owner", Some("SHA256:new"))]), [None]);
        assert_eq!(ids(&[entry("new", "owner", None)]), [None]);
        assert_eq!(ids(&[]), [None]);
    }

    #[test]
    fn the_clean_up_tells_a_key_cleared_only_when_both_its_parts_are_gone() {
        let report = |removal: KeyRemoval| KeyReport {
            id: "e".into(),
            name: "Build server".into(),
            host: "build.example".into(),
            user: "dev".into(),
            on_server: true,
            removal,
        };
        let change = Change::DeviceKey {
            id: "e".into(),
            name: "Build server".into(),
            host: "build.example".into(),
            user: "dev".into(),
            on_server: true,
        };
        let removed = KeyRemoval {
            line: LineRemoval::Removed,
            private_key_left: None,
        };
        assert_eq!(
            key_cleared(report(removed)),
            Cleared {
                change: change.clone(),
                outcome: Outcome::Cleared,
            }
        );
        // A private half kept with no line on the host, and removed: cleared, as a key of that kind.
        let private_only = KeyReport {
            on_server: false,
            ..report(KeyRemoval::nothing())
        };
        assert_eq!(key_cleared(private_only).outcome, Outcome::Cleared);
        let line_left = KeyRemoval {
            line: LineRemoval::LeftOnHost {
                mark: "Octoboard on Desk".into(),
                file: Some("~/.ssh/authorized_keys".into()),
                host: "build.example".into(),
                user: "dev".into(),
                detail: "unreachable".into(),
                locked: None,
            },
            private_key_left: None,
        };
        let private_key_left = KeyRemoval {
            line: LineRemoval::Removed,
            private_key_left: Some(key_removal::PrivateKeyLeft {
                service: "service".into(),
                account: "e".into(),
                host: "build.example".into(),
                user: "dev".into(),
                detail: "locked".into(),
            }),
        };
        // The host's file left possibly incomplete is a key not cleared, with the copy named.
        let file_incomplete = KeyRemoval {
            line: LineRemoval::FileIncomplete {
                host: "build.example".into(),
                user: "dev".into(),
                copy: "~/.ssh/authorized_keys.octoboard".into(),
                detail: "the disk is full".into(),
            },
            private_key_left: None,
        };
        for removal in [line_left, private_key_left, file_incomplete] {
            assert_eq!(
                key_cleared(report(removal.clone())),
                Cleared {
                    change: change.clone(),
                    outcome: Outcome::DeviceKeyLeft { removal },
                }
            );
        }
    }

    #[test]
    fn only_the_local_window_may_use_the_remote_daemons_and_no_answer_carries_a_secret() {
        assert!(
            include_str!("../../capabilities/default.json").contains("\"allow-remote-daemons\"")
        );
        assert!(
            !include_str!("../../capabilities/remote.json").contains("\"allow-remote-daemons\"")
        );
        let permission = include_str!("../../permissions/remote-daemons.toml");
        for command in [
            "remote_daemons_list",
            "remote_daemon_save",
            "remote_daemon_remove",
            "remote_daemon_device_key_set",
            "remote_daemon_connect",
            "remote_direct",
            "remote_daemons_status",
            "remote_daemon_disconnect",
            "remote_connect_pending_take",
            "remote_page_requested_take",
            "remote_daemons_left_behind",
            "remote_launch_notice_take",
            "main_window_show",
        ] {
            assert!(permission.contains(&format!("\"{command}\"")), "{command}");
        }
        // What the list hands a page is where and how to connect, and what the entry keeps about
        // this device's key (the owner's answer, the file and the mark of its line), never a
        // password, a passphrase, a device key or an owner key.
        let entry = Entry {
            direct_block: None,
            direct_preferences: false,
            direct: false,
            id: "e".into(),
            name: "n".into(),
            host: "h".into(),
            port: Some(22),
            user: "u".into(),
            auth: entries::Auth::Device,
            key_path: None,
            fingerprint: Some("SHA256:x".into()),
            octoboardd_path: None,
            device_key: entries::DeviceKey {
                declined: false,
                file: Some("~/.ssh/authorized_keys".into()),
                mark: Some("Octoboard on Desk".into()),
                previous_auth: None,
                place: None,
            },
        };
        let handed = serde_json::to_value(&entry).unwrap();
        assert_eq!(
            handed["deviceKey"],
            serde_json::json!({
                "declined": false, "file": "~/.ssh/authorized_keys", "mark": "Octoboard on Desk"
            })
        );
        let serde_json::Value::Object(fields) = handed else {
            panic!("an entry is an object");
        };
        let mut names: Vec<&str> = fields.keys().map(String::as_str).collect();
        names.sort_unstable();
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
    fn the_labels_of_a_connection_held_for_the_browser_name_no_window() {
        use crate::daemon_window::REMOTE_LABEL_PREFIX;
        assert!(!BROWSER_LABEL_PREFIX.starts_with(REMOTE_LABEL_PREFIX));
        assert!(!browser_label("e", 0).starts_with(REMOTE_LABEL_PREFIX));
    }
}
