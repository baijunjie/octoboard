//! Making a connection to a remote daemon: the SSH connection, `octoboardd` found on the host, the
//! requested action run (starting the daemon, or updating one that is behind to the application's
//! version), the owner key read and the generation checked, a device key installed
//! where the owner has agreed to it, and the loopback port and its tunnel set up, then the daemon
//! shown in a window of its own, or the browser. One window at most shows a daemon, however many entries name it,
//! and a second request for a daemon a connection is being made to waits for that one.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::keys::PrivateKey;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::watch;

use super::authorized_keys::{self, ChangeError, HeldLock, KeyChange};
use super::credentials::Store;
use super::direct::{self, Failure};
use super::entries::{self, Entry, KeyPlace};
use super::key_removal;
use super::lent_key::{self, Loan};
use super::octoboardd::{self, Address, Remote, Shell};
use super::outcome::{Action, ConnectOutcome, ConnectRequest, LineLeft, SecretKindName};
use super::saved::Saved;
use super::ssh::{self, Auto, ConnectError, RunError, Secret, Session, Target};
use super::ssh_config;
use super::{
    browser, browser_label, connections_changed, device_key, forward, next_order, tunnel,
    window_closed, Live, RemoteState, SignedIn, Via, CONNECTION_UP_EVENT, FORWARDS_CHANGED_EVENT,
};
use crate::daemon_window::{self, RemoteDaemon};
use crate::diagnostics::diagnostic;

/// How long running an action (`octoboardd start`, which waits for the daemon to come up) may take.
const ACTION_TIMEOUT: Duration = Duration::from_secs(120);

/// How long `octoboardd update --to` may take: it downloads a release, puts it in place, and waits
/// for the daemon it restarts to come back.
const UPDATE_TIMEOUT: Duration = Duration::from_secs(600);

/// The daemons a connection is being made to, by identity: a second request for one waits until
/// the first is over, and then finds its window, or makes its own connection where the first made
/// none.
#[derive(Default)]
pub struct Connecting(Mutex<HashMap<String, watch::Receiver<bool>>>);

/// A connection being made, until it is dropped.
pub struct Making<'a> {
    connecting: &'a Connecting,
    identity: String,
    done: watch::Sender<bool>,
}

impl Drop for Making<'_> {
    fn drop(&mut self) {
        self.connecting
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.identity);
        self.done.send_replace(true);
    }
}

impl Connecting {
    /// Marks a connection to `identity` as being made, or, where one already is, gives what says
    /// when it is over.
    pub fn begin(&self, identity: &str) -> Result<Making<'_>, watch::Receiver<bool>> {
        let mut all = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(under_way) = all.get(identity) {
            return Err(under_way.clone());
        }
        let (done, over) = watch::channel(false);
        all.insert(identity.to_owned(), over);
        Ok(Making {
            connecting: self,
            identity: identity.to_owned(),
            done,
        })
    }

    /// Marks a connection to `identity` as being made, once none is.
    pub async fn wait_and_begin(&self, identity: &str) -> Making<'_> {
        loop {
            match self.begin(identity) {
                Ok(making) => return making,
                Err(mut over) => {
                    let _ = over.wait_for(|over| *over).await;
                }
            }
        }
    }
}

/// A connection that gives nothing of the owner's: no secret, no fingerprint confirmed, no action,
/// no answer about this device's key. What it needs of the owner it ends with, as its outcome.
pub(super) fn quiet_request(id: &str) -> ConnectRequest {
    ConnectRequest {
        id: id.to_owned(),
        secret: None,
        passphrase: None,
        confirm_fingerprint: None,
        action: None,
        browser: false,
        device_key: None,
        lent_by: None,
        switch_to_ssh: false,
        without_asking: false,
        progress: None,
    }
}

/// A connection made at launch, which asks nothing: a `quiet_request` that also goes on without
/// this device's key where the owner would have to be asked about it.
pub(super) fn restoring_request(id: &str) -> ConnectRequest {
    ConnectRequest {
        without_asking: true,
        ..quiet_request(id)
    }
}

/// What a command that brought nothing back ends the connection with: a host that stopped
/// answering is unreachable, anything else a failure.
fn run_failed(err: RunError) -> ConnectOutcome {
    match err {
        RunError::TimedOut(_) => ConnectOutcome::Unreachable {
            detail: err.to_string(),
        },
        RunError::Ssh(_) => ConnectOutcome::Failed {
            detail: err.to_string(),
        },
    }
}

/// The SSH target `entry` names, as the user's SSH configuration resolves its host, with the secret
/// the owner gave, or for an entry using this device's key, `device_key` as it is kept. A device
/// key entry is signed in to with the secret the owner gives instead, a password or a pasted key as
/// the entry signed in before the key (`Entry::auth_without_device_key`), which is how a key removed
/// on the host, or lost here, is installed again. A key installed for another account or server than
/// the one resolved is not offered either (`KeyPlace::serves`); where the account is another, asking
/// for that secret says whose key it is. An entry that signs in automatically asks for no secret. A
/// pasted key is decoded here, and the text is not kept past it.
fn target_for(
    entry: &Entry,
    request: &ConnectRequest,
    device_key: Option<Arc<PrivateKey>>,
    home: Option<&Path>,
) -> Result<Target, ConnectOutcome> {
    let resolved = ssh_config::resolve_entry(home, entry).map_err(ConnectOutcome::from)?;
    // A pinned fingerprint always wins over one confirmed for an entry that had none.
    let pinned = entry
        .fingerprint
        .clone()
        .or_else(|| request.confirm_fingerprint.clone());
    let place = entry.key_place(resolved.user.clone());
    let secret = match entry.auth {
        entries::Auth::Auto => Secret::Auto(Auto {
            agent: ssh::AgentSource::from_config(home, resolved.identity_agent.as_deref()),
            identity_files: ssh::key_files(home, &resolved.identity_files),
            identities_only: resolved.identities_only,
        }),
        entries::Auth::Device => match (&request.secret, device_key) {
            (None, _) if place.user != resolved.user => {
                return Err(ConnectOutcome::DeviceKeyElsewhere {
                    kind: secret_kind(entry.auth_without_device_key()),
                    host: place.host,
                    user: place.user,
                    signs_in_as: resolved.user,
                });
            }
            (None, Some(key)) if place.serves(&resolved.user, pinned.as_deref()) => {
                Secret::DeviceKey(key)
            }
            _ => signed_in_secret(entry.auth_without_device_key(), request)?,
        },
        auth @ (entries::Auth::Password | entries::Auth::KeyText) => {
            signed_in_secret(auth, request)?
        }
        entries::Auth::Key => Secret::Key {
            path: ssh::expand_home_in(
                home,
                entry.key_path.as_deref().unwrap_or(ssh::DEFAULT_KEY_FILE),
            ),
            passphrase: request.passphrase.clone(),
        },
    };
    Ok(Target {
        host: resolved.hostname,
        port: resolved.port,
        user: resolved.user,
        secret,
        pinned,
    })
}

/// The secret the owner gave for an entry that signs in with `auth`, a password or a pasted key
/// (`Auth::KeyText`, decoded with the passphrase given with it), or what is to be asked for where
/// none was given yet.
fn signed_in_secret(
    auth: entries::Auth,
    request: &ConnectRequest,
) -> Result<Secret, ConnectOutcome> {
    let pasted = auth == entries::Auth::KeyText;
    match &request.secret {
        Some(text) if pasted => Ok(Secret::Pasted(Arc::new(
            ssh::decode_pasted_key(text, request.passphrase.as_deref())
                .map_err(ConnectOutcome::from)?,
        ))),
        Some(password) => Ok(Secret::Password(password.clone())),
        None => Err(ConnectOutcome::SecretNeeded {
            kind: secret_kind(auth),
        }),
    }
}

/// What is asked for to sign in with `auth`, a password or a pasted key.
pub(super) fn secret_kind(auth: entries::Auth) -> SecretKindName {
    match auth {
        entries::Auth::KeyText => SecretKindName::KeyText,
        _ => SecretKindName::Password,
    }
}

/// A daemon reached and accepted: the connection, the `octoboardd` found and what it said.
struct Reached {
    target: Target,
    session: Session,
    remote: Remote,
    key: String,
}

/// Tells the shell the host's SSH server runs a command through, with one run of `SHELL_PROBE`.
pub(super) async fn shell_of(session: &Session) -> Result<Shell, RunError> {
    let output = session.run(octoboardd::SHELL_PROBE).await?;
    Ok(Shell::classify(&String::from_utf8_lossy(&output.stdout)))
}

async fn detect_shell(session: &Session) -> Result<Shell, ConnectOutcome> {
    shell_of(session).await.map_err(run_failed)
}

/// Runs `address --json` with each place `octoboardd` may be until one is found; the `octoboardd`
/// found and what it said.
async fn discover(
    session: &Session,
    shell: Shell,
    places: &[String],
) -> Result<(Remote, Address), ConnectOutcome> {
    for place in places {
        let remote = Remote::new(shell, place);
        let output = session
            .run(&remote.address_command())
            .await
            .map_err(run_failed)?;
        match remote.read_address(output.status, &output.stdout, &output.stderr) {
            Address::NotFound => continue,
            found => return Ok((remote, found)),
        }
    }
    Err(ConnectOutcome::OctoboarddNotFound {
        tried: places.to_vec(),
    })
}

/// Runs `command` for `action`, failing with what it printed when it does not exit 0, or with the
/// time limit when it does not finish within `ACTION_TIMEOUT`.
async fn run_action(
    session: &Session,
    action: Action,
    command: &str,
) -> Result<(), ConnectOutcome> {
    let failed = |detail: String| ConnectOutcome::ActionFailed { action, detail };
    let output = session
        .run_within(command, ACTION_TIMEOUT)
        .await
        .map_err(|err| failed(err.to_string()))?;
    if output.status == Some(0) {
        return Ok(());
    }
    // Its error output, else its standard output, with any key-shaped value taken out: a daemon
    // started in the foreground prints its key there, and the detail reaches the page.
    let mut detail = octoboardd::without_keys(String::from_utf8_lossy(&output.stderr).trim());
    if detail.is_empty() {
        detail = octoboardd::without_keys(String::from_utf8_lossy(&output.stdout).trim());
    }
    if detail.is_empty() {
        detail = match output.status {
            Some(status) => format!("`{command}` exited with status {status}"),
            None => format!("`{command}` ended without an exit status"),
        };
    }
    Err(failed(detail))
}

/// Updates the daemon to the application's own version with `octoboardd update --to`, restarting
/// it into that version where the restart interrupts nothing, or where `restart`; once it runs
/// that version, or none runs, the connection goes on with its own steps.
async fn run_update(
    session: &Session,
    remote: &Remote,
    remote_version: &str,
    restart: bool,
    progress: Option<&tauri::ipc::Channel<super::update_progress::Phase>>,
) -> Result<(), ConnectOutcome> {
    let command = remote.update_command(octoboardd::LOCAL_VERSION, restart);
    let failed = |code: String, detail: String| ConnectOutcome::UpdateFailed {
        version: octoboardd::LOCAL_VERSION.to_owned(),
        remote_version: remote_version.to_owned(),
        code,
        detail,
    };
    let mut reader = super::update_progress::Reader::default();
    let output = session
        .run_observed(&command, UPDATE_TIMEOUT, |data| {
            if let Some(channel) = progress {
                reader.feed(data, |phase| {
                    let _ = channel.send(phase);
                });
            }
        })
        .await
        .map_err(|err| failed("failed".to_owned(), err.to_string()))?;
    match octoboardd::interpret_update(output.status, &output.stdout, &output.stderr) {
        octoboardd::Update::Done => Ok(()),
        octoboardd::Update::WouldInterrupt(interruptions) => {
            Err(ConnectOutcome::RestartWouldInterrupt {
                version: octoboardd::LOCAL_VERSION.to_owned(),
                remote_version: remote_version.to_owned(),
                uncertain: interruptions.uncertain,
                sessions: interruptions.sessions,
                shell_terminals: interruptions.shell_terminals,
                unreached_shell_terminals: interruptions.unreached_shell_terminals,
            })
        }
        octoboardd::Update::Failed { code, detail } => Err(failed(code, detail)),
    }
}

/// Connects to the daemon `entry` names: SSH, `octoboardd` found, the requested action run, the
/// owner key read and the generation checked. The connection is ended on every failure.
async fn reach(
    entry: &Entry,
    request: &ConnectRequest,
    device_key: Option<Arc<PrivateKey>>,
    home: Option<&Path>,
) -> Result<Reached, ConnectOutcome> {
    let target = target_for(entry, request, device_key, home)?;
    reach_target(target, entry, request).await
}

/// `reach`, at the `target` worked out for `entry`.
async fn reach_target(
    target: Target,
    entry: &Entry,
    request: &ConnectRequest,
) -> Result<Reached, ConnectOutcome> {
    let session = match ssh::connect(&target).await {
        Ok(session) => session,
        Err(err) if matches!(target.secret, Secret::LentKey(_)) => {
            return Err(lent_key::refusal(err))
        }
        Err(ConnectError::AuthFailed(_)) if matches!(target.secret, Secret::DeviceKey(_)) => {
            return Err(ConnectOutcome::DeviceKeyRefused {
                kind: secret_kind(entry.auth_without_device_key()),
            })
        }
        Err(err) => return Err(err.into()),
    };
    match reach_over(&session, entry, request, !request.browser).await {
        Ok((remote, key)) => Ok(Reached {
            target: Target {
                pinned: Some(session.fingerprint.clone()),
                ..target
            },
            session,
            remote,
            key,
        }),
        Err(outcome) => {
            session.disconnect().await;
            Err(outcome)
        }
    }
}

/// `check_generation` refuses a daemon of another protocol generation, as a window of the
/// application needs; the browser shows the daemon's own UI, of its own generation.
async fn reach_over(
    session: &Session,
    entry: &Entry,
    request: &ConnectRequest,
    check_generation: bool,
) -> Result<(Remote, String), ConnectOutcome> {
    let shell = detect_shell(session).await?;
    let places = match &entry.octoboardd_path {
        Some(path) => vec![path.clone()],
        None => octoboardd::candidates(shell),
    };
    let (remote, mut found) = discover(session, shell, &places).await?;
    if let Some(action) = request.action {
        let ran = match action {
            Action::Start => {
                run_action(session, action, &remote.start_command()).await?;
                true
            }
            // Only a daemon behind the application that updates itself is updated; any other is
            // connected to, or refused, as it is.
            Action::Update | Action::UpdateAndRestart => match &found {
                Address::Answer(answer) if answer.update_offered() => {
                    let restart = action == Action::UpdateAndRestart;
                    run_update(
                        session,
                        &remote,
                        &answer.daemon_version,
                        restart,
                        request.progress.as_ref(),
                    )
                    .await?;
                    if let Some(channel) = &request.progress {
                        let _ = channel.send(super::update_progress::Phase::Reconnecting);
                    }
                    true
                }
                _ => false,
            },
        };
        if ran {
            // A daemon that has just started or restarted may still be recording itself, which
            // `address` waits through: longer than a command is usually given.
            let output = session
                .run_within(&remote.address_command(), ACTION_TIMEOUT)
                .await
                .map_err(run_failed)?;
            found = remote.read_address(output.status, &output.stdout, &output.stderr);
        }
    }
    match found {
        Address::Answer(answer) => {
            if check_generation {
                octoboardd::check_generation(&answer, octoboardd::LOCAL_GENERATION)?;
            }
            Ok((remote, answer.owner_key))
        }
        Address::NotFound => Err(ConnectOutcome::OctoboarddNotFound { tried: places }),
        Address::NoDaemon => Err(ConnectOutcome::NoDaemon),
        Address::ApplicationNotRunning(detail) => {
            Err(ConnectOutcome::ApplicationNotRunning { detail })
        }
        Address::NoOwnerEndpoint(detail) => Err(ConnectOutcome::NoOwnerEndpoint { detail }),
        Address::EndpointUnreachable(detail) => Err(ConnectOutcome::EndpointUnreachable { detail }),
        Address::Failed(detail) => Err(ConnectOutcome::Failed { detail }),
    }
}

/// What a connection does about this device's key once its host is reached.
#[derive(Debug, PartialEq, Eq)]
enum KeyStep {
    /// Nothing: it signed in with the key, the owner said no before, or it asks nothing.
    Nothing,
    /// The owner is asked, and the connection ended until they answer.
    Ask,
    /// The owner said yes: the key is installed.
    Install,
    /// The owner said no: nothing is installed, and the answer is remembered.
    Decline,
}

/// What the connection `request` asks for does about this device's key, signed in with `secret`
/// to the daemon `entry` names. The owner's answer is taken only for a connection made with their
/// own password or a pasted key; one made with the device key has it installed already, and one that
/// signs in automatically or with a key file is not offered it: the former asks nothing, and the key
/// file is a key the host already accepts. One made with a lent key is asked about whatever the
/// entry says: the key was lent for the entry to be given its own, so a connection never goes on
/// with it unless the owner has just answered.
fn key_step(entry: &Entry, request: &ConnectRequest, secret: &Secret) -> KeyStep {
    if matches!(
        secret,
        Secret::DeviceKey(_) | Secret::Auto(_) | Secret::Key { .. }
    ) {
        return KeyStep::Nothing;
    }
    match request.device_key {
        Some(true) => KeyStep::Install,
        Some(false) => KeyStep::Decline,
        None if matches!(secret, Secret::LentKey(_)) => KeyStep::Ask,
        // A no that was noted and not carried out, the connection made with it having failed: the
        // entry still says its key is installed, and this sign-in takes it back.
        None if entry.device_key.declined && entry.has_device_key() => KeyStep::Decline,
        None if entry.device_key.declined || request.without_asking => KeyStep::Nothing,
        None => KeyStep::Ask,
    }
}

/// What the owner is asked before this device's key is installed over `reached`: the mark of the
/// line that would be added, and the file it would be added to. Nothing is written by asking.
async fn key_offer(reached: &Reached) -> Result<ConnectOutcome, String> {
    let shell = reached.remote.shell;
    Ok(ConnectOutcome::DeviceKeyOffered {
        mark: device_key::comment(&device_key::device_name()),
        file: authorized_keys::authorized_keys_file(&reached.session, shell).await?,
    })
}

/// A device key installed on a host: the file its line was added to and what the line is marked
/// with, as the owner is told of them, and the key.
struct Installed {
    file: String,
    mark: String,
    key: Arc<PrivateKey>,
}

/// Why a device key was not installed, and the line of it that may have stayed on the host.
#[derive(Debug, PartialEq, Eq)]
struct NotInstalled {
    detail: String,
    line_left: Option<Box<LineLeft>>,
    /// Where nothing was written because another change held the file.
    locked: Option<HeldLock>,
}

/// Nothing was written on the host.
impl From<String> for NotInstalled {
    fn from(detail: String) -> Self {
        Self {
            detail,
            line_left: None,
            locked: None,
        }
    }
}

/// Takes the line of `key` out of the host's file over the connection `reached` made, where it is
/// there; `whose` says which key it is, where that fails. Whether the file is known not to hold it
/// now.
async fn take_line_out(reached: &Reached, key: &PrivateKey, whose: &str) -> bool {
    match key_removal::remove_line(&reached.session, reached.remote.shell, key).await {
        Ok(()) | Err(ChangeError::NotFound) => true,
        Err(err) => {
            diagnostic!("cannot take {whose} out of the host's authorized keys: {err}");
            false
        }
    }
}

/// Removes the device key kept for `entry` from `store`, `whose` saying which key it is where the
/// store does not remove it.
fn forget_key(store: &dyn Store, service: &str, entry: &Entry, whose: &str) {
    if let Err(err) = device_key::forget(store, service, &entry.id) {
        diagnostic!(
            "cannot remove {whose} of {} from the credential store: {err}",
            entry.id
        );
    }
}

/// Installs this device's key for the remote user over the connection `reached` made with the
/// owner's own password or key, and checks that the host accepts it. Called only once the owner
/// has agreed to it. The key pair is kept in `store` under `service`, and used again where the key
/// is installed again for an entry that has it. One still kept for an entry that signs in without it
/// is what a store that would not remove it left behind, of another account maybe: a new one takes
/// its place.
/// An install that fails leaves nothing behind: a key the host does not accept is taken out of
/// its file again, and a key pair made for this attempt is removed from the credential store.
async fn install_device_key(
    store: &dyn Store,
    service: &str,
    entry: &Entry,
    reached: &Reached,
) -> Result<Installed, NotInstalled> {
    let shell = reached.remote.shell;
    let file = authorized_keys::authorized_keys_file(&reached.session, shell).await?;
    let kept = if entry.has_device_key() {
        device_key::load_or_make(store, service, &entry.id)?
    } else {
        device_key::make(store, service, &entry.id)?
    };
    let installed = add_key(reached, entry, &kept.key, file).await;
    if installed.is_err() && kept.made {
        forget_key(
            store,
            service,
            entry,
            "the device key made for a failed install",
        );
    }
    installed
}

/// Adds the line of `key` to the host's `file` for `entry` over the connection `reached` made, and
/// checks that the host accepts the key; a key it does not accept is taken out again, and so is one
/// the host did not say it added.
async fn add_key(
    reached: &Reached,
    entry: &Entry,
    key: &Arc<PrivateKey>,
    file: String,
) -> Result<Installed, NotInstalled> {
    let mark = device_key::comment(&device_key::device_name());
    let line = device_key::authorized_line(key, &mark)?;
    let body = device_key::public_body(key)?;
    let add = KeyChange::Add {
        line: &line,
        body: &body,
    };
    let left = |mark: String, file: String| {
        Box::new(LineLeft {
            mark,
            file,
            host: entry.host.clone(),
            user: reached.target.user.clone(),
        })
    };
    match authorized_keys::change_authorized_keys(&reached.session, reached.remote.shell, add).await
    {
        Ok(()) => {}
        Err(ChangeError::Unanswered(detail)) => {
            let out = take_line_out(reached, key, "the key the host did not say it added").await;
            return Err(NotInstalled {
                detail,
                line_left: (!out).then(|| left(mark, file)),
                locked: None,
            });
        }
        Err(err) => {
            return Err(NotInstalled {
                locked: HeldLock::of(&err, reached.remote.shell),
                ..err.to_string().into()
            })
        }
    }
    // A host may read keys from elsewhere, or refuse a file it finds too open: the key is used only
    // once a connection made with it has been accepted.
    let with_key = Target {
        secret: Secret::DeviceKey(key.clone()),
        ..reached.target.clone()
    };
    match ssh::connect(&with_key).await {
        Ok(check) => {
            check.disconnect().await;
            Ok(Installed {
                file,
                mark,
                key: key.clone(),
            })
        }
        Err(err) => {
            let out = take_line_out(reached, key, "the key the host did not accept").await;
            Err(NotInstalled {
                detail: format!("the host did not accept the installed key: {err:?}"),
                line_left: (!out).then(|| left(mark, file)),
                locked: None,
            })
        }
    }
}

/// Installs this device's key over `reached` and has `record` write down for its saved daemon
/// that it is installed; from then on the connection's reconnections sign in with the key. Where
/// `record` says it could not (the saved daemon is gone or names another destination, or its file
/// could not be written), the line is taken out again over the connection still open and the key
/// removed from `store`: a line on a host that no saved daemon says is installed would stay there
/// unseen.
async fn install_and_record(
    store: &dyn Store,
    service: &str,
    entry: &Entry,
    reached: &mut Reached,
    record: impl FnOnce(&Installed) -> bool,
) -> Result<(), NotInstalled> {
    let installed = install_device_key(store, service, entry, reached).await?;
    if record(&installed) {
        reached.target.secret = Secret::DeviceKey(installed.key);
        return Ok(());
    }
    let out = take_line_out(reached, &installed.key, "the key no saved daemon records").await;
    forget_key(
        store,
        service,
        entry,
        "the device key no saved daemon records",
    );
    Err(NotInstalled {
        detail: "the installed key could not be recorded for its saved daemon, and was taken back"
            .into(),
        line_left: (!out).then(|| {
            Box::new(LineLeft {
                mark: installed.mark,
                file: installed.file,
                host: entry.host.clone(),
                user: reached.target.user.clone(),
            })
        }),
        locked: None,
    })
}

/// Leaves the host and this device without the key the owner said no to, over the connection
/// `reached` made: a key kept for the entry (one the host stopped accepting, say) has its line
/// taken out where it is still there, and is removed from the credential store.
async fn drop_declined_key(store: &dyn Store, service: &str, entry: &Entry, reached: &Reached) {
    let Some(key) = device_key::load(store, service, &entry.id) else {
        return;
    };
    take_line_out(reached, &key, "the declined device key").await;
    forget_key(store, service, entry, "the declined device key");
}

/// Notes the owner's no to this device's key for `entry`, where `request` carries one, before
/// the host is spoken to: the answer is remembered whatever becomes of the connection, so the
/// owner is not asked again because a reconnection failed. Nothing else of the entry changes yet:
/// one whose key is installed goes on saying so until the connection has taken the key out of the
/// host (`settle_key`), so that a failed reconnection leaves no line that no entry shows. The
/// entry as it then is saved.
fn record_answer(saved: &Saved<'_>, mut entry: Entry, request: &ConnectRequest) -> Entry {
    if request.device_key == Some(false) {
        saved.note_declined_device_key(&entry.id);
        entries::note_declined_device_key(std::slice::from_mut(&mut entry), &request.id);
    }
    entry
}

/// Where the device key signs in over the connection `reached` made for `entry`, once it has: the
/// connection was made with it, or it was accepted after it was installed (`add_key`).
fn key_place(entry: &Entry, reached: &Reached) -> KeyPlace {
    KeyPlace {
        host: entry.host.clone(),
        port: entry.port,
        user: reached.target.user.clone(),
        fingerprint: Some(reached.session.fingerprint.clone()),
        signed_in: true,
    }
}

/// Notes that the device key signed in where `entry` now points, where that is not what the entry
/// says already: what taking the key back goes by. The connection goes on where it cannot be
/// written: the key is then looked for where it signed in before, and here after that.
fn note_key_place(saved: &Saved<'_>, entry: &Entry, reached: &Reached) {
    let place = key_place(entry, reached);
    if entry.device_key.place.as_ref() != Some(&place) {
        saved.note_key_place(&entry.id, &entry.identity(), &place);
    }
}

/// Does what `key_step` says about this device's key over the connection `reached` made for
/// `entry`, one of the daemons `saved` keeps. A connection that has to ask the owner is ended, and
/// the question is what it ends with; every other step lets it go on, a failed install included.
/// One made with a lent key goes on only with the entry's own key, or with none where the owner has
/// just said no: where the key could not be asked about or installed, it ends with why, since the
/// owner would otherwise find out only at the next connection.
async fn settle_key(
    saved: &Saved<'_>,
    entry: &Entry,
    request: &ConnectRequest,
    reached: &mut Reached,
) -> Result<(), ConnectOutcome> {
    let identity = entry.identity();
    if entry.has_device_key()
        && !entry.device_key_serves(&reached.target.user, reached.target.pinned.as_deref())
    {
        // The key is another account's or server's: installing it here, or taking it out here, would
        // lose the only record of where its line is. The owner turns it off where it is installed.
        diagnostic!("the device key kept for {identity} is not this host's: it is left as it is");
        return Ok(());
    }
    let lent = matches!(reached.target.secret, Secret::LentKey(_));
    match key_step(entry, request, &reached.target.secret) {
        KeyStep::Nothing => {
            if matches!(reached.target.secret, Secret::DeviceKey(_)) {
                note_key_place(saved, entry, reached);
            }
        }
        KeyStep::Ask => match key_offer(reached).await {
            Ok(offer) => {
                reached.session.disconnect().await;
                return Err(offer);
            }
            // A host that does not say where its keys are kept is not asked about: the connection
            // goes on with what the owner signed in with, and the next one asks again.
            Err(err) if lent => return Err(without_own_key(reached, err.into()).await),
            Err(err) => diagnostic!("cannot offer a device key for {identity}: {err}"),
        },
        KeyStep::Install => {
            let place = key_place(entry, reached);
            let record = |installed: &Installed| {
                saved.use_device_key(
                    &entry.id,
                    &identity,
                    &installed.file,
                    &installed.mark,
                    place.clone(),
                )
            };
            let installed =
                install_and_record(saved.store, &saved.service, entry, reached, record).await;
            if let Err(err) = installed {
                diagnostic!("cannot install a device key on {identity}: {}", err.detail);
                if lent {
                    return Err(without_own_key(reached, err).await);
                }
                // The window opens all the same; the next connection asks again.
            }
        }
        KeyStep::Decline => {
            drop_declined_key(saved.store, &saved.service, entry, reached).await;
            saved.decline_device_key(&entry.id);
        }
    }
    // Whatever was decided, the lent key has done what it was lent for: a connection given no key
    // of its own lasts until it drops.
    if matches!(reached.target.secret, Secret::LentKey(_)) {
        reached.target.secret = Secret::Spent;
    }
    Ok(())
}

/// Ends the connection `reached` made with a lent key, for which the entry's own was not installed.
async fn without_own_key(reached: &Reached, err: NotInstalled) -> ConnectOutcome {
    reached.session.disconnect().await;
    ConnectOutcome::OwnKeyNotInstalled {
        detail: err.detail,
        line_left: err.line_left,
        locked: err.locked,
    }
}

/// Signs in to the daemon `entry` names and reads what it says, pins the host key a first
/// connection confirmed, and settles this device's key (`settle_key`). The connection signs in with
/// what `entry` signs in with, or with the key it is lent (`loan`).
async fn sign_in(
    saved: &Saved<'_>,
    entry: &Entry,
    request: &ConnectRequest,
    loan: Option<&Loan>,
) -> Result<Reached, ConnectOutcome> {
    let mut reached = match loan {
        Some(loan) => reach_target(loan.target(saved, entry)?, entry, request).await?,
        None => {
            let device_key = match entry.auth {
                entries::Auth::Device => device_key::load(saved.store, &saved.service, &entry.id),
                _ => None,
            };
            reach(entry, request, device_key, saved.home.as_deref()).await?
        }
    };
    if entry.fingerprint.is_none() {
        saved.pin(&entry.id, &reached.session.fingerprint);
    }
    settle_key(saved, entry, request, &mut reached).await?;
    Ok(reached)
}

/// The window's query with `key` in place of the key it carried, everything else kept.
fn with_key(query: &str, key: &str) -> String {
    query
        .split('&')
        .map(|pair| {
            if pair.starts_with("key=") {
                format!("key={key}")
            } else {
                pair.to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join("&")
}

/// Points the window labelled `label` at `key`, which its daemon's key changed to.
fn point_window_at_key(app: &AppHandle, label: &str, key: &str) {
    let Some(window) = app.get_webview_window(label) else {
        return;
    };
    let result = window.url().and_then(|mut url| {
        let query = with_key(url.query().unwrap_or_default(), key);
        url.set_query(Some(&query));
        window.navigate(url)
    });
    if let Err(err) = result {
        diagnostic!("cannot point the window {label} at its daemon's new key: {err}");
    }
}

/// What already holds a connection to a daemon shows it in.
#[derive(Clone, Debug, PartialEq)]
enum Showing {
    /// Its window, labelled so; one whose connection is held but which is not built yet counts too:
    /// it is on its way, and reveals itself once built.
    Window(String),
    /// The browser, opened at this address.
    Browser(String),
}

/// A held connection `showing` looks at.
struct Candidate {
    /// Made to the SSH destination the entry names, whose pin does not contradict it.
    same_destination: bool,
    /// Made for the entry itself.
    own: bool,
    order: u64,
    signed_in: SignedIn,
    shown: Showing,
    link: Option<Arc<tunnel::Link>>,
}

/// Where the entry of a held connection leads now, which may be another address than the connection
/// was made to.
struct Moved {
    link: Option<Arc<tunnel::Link>>,
    address: tunnel::Address,
}

/// What shows the daemon `entry` names already, from where its connection is held, and, for a
/// connection made for `entry` itself, where `entry` leads now; `None` when nothing holds one.
/// A connection is to that daemon where it was made to the same SSH destination, by whichever entry,
/// unless `entry` pins another host key; or, made for `entry` at another address, where it is signed
/// in to the same account of the same server (`SignedIn::followed_by`). Any other the entry still
/// holds is another daemon's, and left alone.
///
/// `verified` is what a connection just made for `entry` signed in to, where one was: only a
/// connection to that very account and host key then counts, whatever `entry`, read before it, pins
/// or leaves blank.
fn showing(
    state: &RemoteState,
    entry: &Entry,
    verified: Option<&SignedIn>,
    home: Option<&Path>,
) -> Option<(Showing, Option<Moved>)> {
    let identity = entry.identity();
    let mut entry = entry.clone();
    if let Some(verified) = verified {
        entry.fingerprint = Some(verified.fingerprint.clone());
    }
    let entry = &entry;
    let mut candidates: Vec<Candidate> = state
        .windows()
        .iter()
        .filter_map(|(label, live)| Some((label, live, live.signed_in.as_ref()?)))
        .filter(|(_, _, signed)| verified.is_none_or(|now| now.user == signed.user))
        .map(|(label, live, signed)| Candidate {
            same_destination: live.destination() == identity && signed.agrees_with_pin_of(entry),
            own: live.entry_id == entry.id,
            order: live.order,
            signed_in: signed.clone(),
            shown: match &live.via {
                Via::Window => Showing::Window(label.clone()),
                Via::Browser { url } => Showing::Browser(url.clone()),
            },
            link: live.link.clone(),
        })
        .filter(|one| one.same_destination || one.own)
        .collect();
    // The same destination first, then the latest of those made while the entry changed. The SSH
    // configuration is read with the connections let go of.
    candidates.sort_by_key(|one| std::cmp::Reverse((one.same_destination, one.order)));
    candidates.into_iter().find_map(|one| {
        let now = one
            .own
            .then(|| one.signed_in.followed_by(entry, home))
            .flatten();
        if !one.same_destination && now.is_none() {
            return None;
        }
        let link = one.link;
        let moved = now.map(|now| Moved {
            link,
            address: tunnel::Address {
                host: now.hostname,
                port: now.port,
                identity: identity.clone(),
            },
        });
        Some((one.shown, moved))
    })
}

/// Shows what already holds a connection to the daemon `entry`, one of those `saved` keeps, names:
/// brings its window forward, or has the browser opened at its address again; `None` when nothing
/// holds one. A connection made for `entry` is left as it is while it is up, and made again at the
/// address `entry` now gives once it has dropped. `verified` is as for `showing`.
fn show_existing(
    app: &AppHandle,
    saved: &Saved<'_>,
    entry: &Entry,
    verified: Option<&SignedIn>,
) -> Option<ConnectOutcome> {
    let state = app.state::<RemoteState>();
    let direct = state
        .windows()
        .iter()
        .find(|(_, live)| live.direct.is_some() && live.entry_id == entry.id)
        .map(|(label, _)| label.clone());
    let (showing, moved) = if let Some(label) = direct {
        (Showing::Window(label), None)
    } else {
        showing(&state, entry, verified, saved.home.as_deref())?
    };
    if let Some(Moved {
        link: Some(link),
        address,
    }) = moved
    {
        if link.lead_to(address) {
            // Not waited for: an attempt under way at the old address may take its whole time limit.
            tauri::async_runtime::spawn(async move { link.forget_failures().await });
        }
    }
    match showing {
        Showing::Browser(url) => Some(opened_in_browser(&url)),
        Showing::Window(label) => {
            let showing = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(window) = showing.get_webview_window(&label) {
                    crate::background::show_window(&showing, &window);
                }
            });
            Some(ConnectOutcome::Opened)
        }
    }
}

/// Opens `url` in the system's browser: `OpenedInBrowser`, or why it could not.
pub(super) fn opened_in_browser(url: &str) -> ConnectOutcome {
    match browser::open(url) {
        Ok(()) => ConnectOutcome::OpenedInBrowser,
        Err(detail) => ConnectOutcome::Failed { detail },
    }
}

/// Connects to the remote daemon `request` names, showing it in a new window, or in the browser;
/// see `remote_daemon_connect`. `order` is the rank its connection takes among the others
/// (`Live::order`), where it was reserved before; otherwise it is ranked as it is made.
pub(super) async fn connect(
    app: &AppHandle,
    request: ConnectRequest,
    order: Option<u64>,
) -> Result<ConnectOutcome, String> {
    let saved = super::saved(app)?;
    // A request for a daemon a connection is being made to waits for it, and then shows its window;
    // one for a daemon that is being removed or pointed elsewhere waits for that, and connects to
    // what is then saved.
    // The saved daemon that lends its key is held too, so that its key is not taken back while the
    // connection is signing in with it.
    let held = match &request.lent_by {
        Some(lender) => saved.hold_both(&request.id, lender).await,
        None => saved
            .hold(&request.id)
            .await
            .map(|(entry, making)| (entry, None, vec![making])),
    };
    let (entry, lender, _making) =
        held.ok_or_else(|| "This remote device has been removed.".to_owned())?;
    if entry.direct {
        app.state::<RemoteState>().direct.restore_block(&entry);
        // An SSH window for an alias of the same host cannot stand in for this
        // pairing. Only reuse a window the owner already opened for this entry.
        let own = app
            .state::<RemoteState>()
            .windows()
            .values()
            .any(|live| live.entry_id == entry.id);
        if own && !request.switch_to_ssh {
            if let Some(outcome) = show_existing(app, &saved, &entry, None) {
                return Ok(outcome);
            }
        }
        if !request.switch_to_ssh {
            return Ok(open_direct(app, &entry, order, None).await);
        }
        if entry.host.is_empty() || !app.state::<RemoteState>().direct.allow_ssh(&entry.id) {
            return Ok(app.state::<RemoteState>().direct.denied(&entry.id));
        }
    }
    // Before anything else can end this: the answer is the owner's whatever becomes of the request.
    let entry = record_answer(&saved, entry, &request);
    let loan = Loan::asked(&entry, &request, lender);
    // One that is lent a key is made whatever already shows the daemon (its lender's window, where
    // both name the same address): it is what the entry is given its own key with.
    let shown = match loan {
        Some(_) => None,
        None if entry.direct && request.switch_to_ssh => None,
        None => show_existing(app, &saved, &entry, None),
    };
    let outcome = match shown {
        Some(shown) => shown,
        None => match hold(app, &saved, &entry, &request, loan.as_ref(), order).await {
            Ok(held) => show(app, held),
            Err(outcome) => outcome,
        },
    };
    if entry.direct
        && request.switch_to_ssh
        && matches!(
            outcome,
            ConnectOutcome::Opened | ConnectOutcome::OpenedInBrowser
        )
    {
        direct::end(app, &entry.id);
    }
    super::left_behind::settle(app, &entry.id, &outcome);
    Ok(outcome)
}

pub(super) async fn open_direct(
    app: &AppHandle,
    entry: &Entry,
    order: Option<u64>,
    session: Option<Box<dyn octoboard_direct::Session>>,
) -> ConnectOutcome {
    let state = app.state::<RemoteState>();
    state.direct.dialing(&entry.id);
    let link = match direct::link(app, entry, session).await {
        Ok(link) => link,
        Err(outcome) => {
            super::entries_changed(app);
            return outcome;
        }
    };
    let Ok(listener) = tunnel::bind().await else {
        return ConnectOutcome::DirectFailed {
            reason: Failure::Internal,
            ssh_fallback: false,
        };
    };
    let Ok(address) = listener.local_addr() else {
        return ConnectOutcome::DirectFailed {
            reason: Failure::Internal,
            ssh_fallback: false,
        };
    };
    let mut bytes = [0; 32];
    if getrandom::fill(&mut bytes).is_err() {
        return ConnectOutcome::DirectFailed {
            reason: Failure::Internal,
            ssh_fallback: false,
        };
    }
    use base64::Engine;
    let key = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes);
    let identity = entry.identity();
    let remote = RemoteDaemon {
        direct: true,
        identity: entry.window_identity(),
        name: entry.name.clone(),
        port: address.port(),
        key: key.clone(),
    };
    let label = daemon_window::register(app);
    let (stop, stopped) = watch::channel(false);
    let connected = link.live();
    state.windows().insert(
        label.clone(),
        Live {
            identity,
            entry_id: entry.id.clone(),
            signed_in: None,
            name: entry.name.clone(),
            order: order.unwrap_or_else(next_order),
            stop,
            connected: connected.clone(),
            via: Via::Window,
            forwards: None,
            link: None,
            direct: Some(link.clone()),
        },
    );
    let failed = app.clone();
    let id = entry.id.clone();
    let window = label.clone();
    let updates = app.clone();
    let tracked = entry.id.clone();
    let tracked_label = label.clone();
    tauri::async_runtime::spawn(link.serve(
        listener,
        key,
        stopped,
        move |reason| {
            let state = updates.state::<RemoteState>();
            if state.windows().contains_key(&tracked_label) {
                state.direct.record(&tracked, reason);
                connections_changed(&updates);
            }
        },
        move |reason| {
            let state = failed.state::<RemoteState>();
            if !state.end(&window) {
                return;
            }
            let saved = super::saved(&failed).ok();
            let entry = saved.as_ref().and_then(|saved| {
                saved
                    .list()
                    .into_iter()
                    .find(|entry| entry.id == id && entry.direct)
            });
            let ssh = entry.as_ref().is_some_and(|entry| !entry.host.is_empty());
            let outcome = match reason {
                direct::End::Version(mismatch) => direct::version(&failed, &id, mismatch, ssh),
                direct::End::Failure(reason) => {
                    state.direct.record(&id, Some(reason));
                    if let Some(entry) = &entry {
                        direct::persist_trust(saved.as_ref(), entry, Some(reason));
                    }
                    ConnectOutcome::DirectFailed {
                        reason,
                        ssh_fallback: ssh && state.direct.allow_ssh(&id),
                    }
                }
            };
            super::entries_changed(&failed);
            let closing = failed.clone();
            let _ = failed.run_on_main_thread(move || {
                crate::background::disconnect_window(&closing, &window)
            });
            connections_changed(&failed);
            super::page::hand_over(&failed, id, outcome);
        },
    ));
    let watching = app.clone();
    let window = label.clone();
    let changed = app.clone();
    tauri::async_runtime::spawn(follow(
        connected,
        move || connections_changed(&changed),
        move || {
            let _ = watching.emit_to(&window, CONNECTION_UP_EVENT, ());
        },
    ));
    connections_changed(app);
    let outcome = show(
        app,
        Held {
            label,
            via: Via::Window,
            remote,
        },
    );
    super::left_behind::settle(app, &entry.id, &outcome);
    outcome
}

/// A connection held for a daemon, to be shown.
struct Held {
    /// The label it is kept under: its window's, or the browser's for the entry.
    label: String,
    via: Via,
    /// What its window is opened on.
    remote: RemoteDaemon,
}

/// Holds a connection to the daemon `entry` names: reaches it, asks about this device's key or does
/// as the owner answered (`key_step`), and serves its tunnel on a loopback port, kept in
/// `RemoteState` under the label of a window registered for it, or of the browser. One that was lent
/// a key (`loan`) and finds the daemon shown already ends there, and shows that.
async fn hold(
    app: &AppHandle,
    saved: &Saved<'_>,
    entry: &Entry,
    request: &ConnectRequest,
    loan: Option<&Loan>,
    order: Option<u64>,
) -> Result<Held, ConnectOutcome> {
    let identity = entry.identity();
    let reached = sign_in(saved, entry, request, loan).await?;
    let signed_in = SignedIn {
        user: reached.target.user.clone(),
        fingerprint: reached.session.fingerprint.clone(),
    };
    if loan.is_some() && !request.switch_to_ssh {
        if let Some(shown) = show_existing(app, saved, entry, Some(&signed_in)) {
            reached.session.disconnect().await;
            return Err(shown);
        }
    }
    let bound = tunnel::bind().await.and_then(|listener| {
        let port = listener.local_addr()?.port();
        Ok((listener, port))
    });
    let (listener, port) = match bound {
        Ok(bound) => bound,
        Err(err) => {
            reached.session.disconnect().await;
            return Err(ConnectOutcome::Failed {
                detail: format!("cannot listen on a loopback port: {err}"),
            });
        }
    };
    let remote = RemoteDaemon {
        direct: false,
        identity: entry.window_identity(),
        name: entry.name.clone(),
        port,
        key: reached.key.clone(),
    };
    let order = order.unwrap_or_else(next_order);
    let (label, via) = if request.browser {
        let url = octoboardd::browser_address(port, &reached.key);
        (browser_label(&entry.id, order), Via::Browser { url })
    } else {
        // The label is taken before the window exists, so the link can point it at a new key.
        (daemon_window::register(app), Via::Window)
    };
    let following = app.clone();
    let followed = label.clone();
    let browser = request.browser;
    let link = Arc::new(tunnel::Link::new(
        reached.target,
        reached.remote,
        reached.session,
        reached.key,
        move |key| {
            if browser {
                // The page in the browser asks again itself; the address it is opened at next
                // carries the new key.
                browser_key_changed(&following, &followed, port, &key);
                return;
            }
            let app = following.clone();
            let label = followed.clone();
            let _ = following.run_on_main_thread(move || point_window_at_key(&app, &label, &key));
        },
    ));
    let (stop, stopped) = watch::channel(false);
    let connected = link.live();
    let forwards = (!request.browser).then(|| {
        let changing = app.clone();
        let window = label.clone();
        Arc::new(forward::Forwards::new(
            link.clone(),
            stopped.clone(),
            move || {
                let _ = changing.emit_to(&window, FORWARDS_CHANGED_EVENT, ());
            },
        ))
    });
    app.state::<RemoteState>().windows().insert(
        label.clone(),
        Live {
            identity,
            entry_id: entry.id.clone(),
            direct: None,
            signed_in: Some(signed_in),
            name: entry.name.clone(),
            order,
            stop,
            connected: connected.clone(),
            via: via.clone(),
            forwards,
            link: Some(link.clone()),
        },
    );
    tauri::async_runtime::spawn(tunnel::serve(listener, link, stopped));
    // The rail is told of every change of the connection's state, and the window of the connection
    // coming back, until the link is gone.
    let watching = app.clone();
    let window = (!request.browser).then(|| label.clone());
    tauri::async_runtime::spawn(follow(
        connected,
        {
            let app = app.clone();
            move || connections_changed(&app)
        },
        move || {
            if let Some(window) = &window {
                let _ = watching.emit_to(window, CONNECTION_UP_EVENT, ());
            }
        },
    ));
    connections_changed(app);
    Ok(Held { label, via, remote })
}

/// Follows whether a link's SSH connection is up until the link is gone: `changed` at every change,
/// and then `up` where it came up again.
async fn follow(mut connected: watch::Receiver<bool>, changed: impl Fn(), up: impl Fn()) {
    while connected.changed().await.is_ok() {
        let is_up = *connected.borrow_and_update();
        changed();
        if is_up {
            up();
        }
    }
}

/// Shows the connection `held` holds: opens the browser at its address, or a new window on its
/// daemon. A connection whose browser or window cannot be opened is let go.
fn show(app: &AppHandle, held: Held) -> ConnectOutcome {
    let Held { label, via, remote } = held;
    if let Via::Browser { url } = via {
        let opened = opened_in_browser(&url);
        if opened != ConnectOutcome::OpenedInBrowser {
            window_closed(app, &label);
        }
        return opened;
    }
    let opening = app.clone();
    let shown = label.clone();
    let queued = app.run_on_main_thread(move || {
        crate::window_factory::open_remote_window(&opening, shown, remote)
    });
    if let Err(err) = queued {
        crate::window_factory::window_lost(app, &label);
        return ConnectOutcome::Failed {
            detail: err.to_string(),
        };
    }
    ConnectOutcome::Opened
}

/// Keeps the address a connection held for the browser opens at in step with its daemon's key.
fn browser_key_changed(app: &AppHandle, label: &str, port: u16, key: &str) {
    if let Some(live) = app.state::<RemoteState>().windows().get_mut(label) {
        live.via = Via::Browser {
            url: octoboardd::browser_address(port, key),
        };
    }
}

#[cfg(test)]
mod tests {
    // Used by the tests that run a host's commands for real, which need a POSIX `sh`.
    #[cfg(unix)]
    use super::super::credentials;
    use super::super::live;
    #[cfg(unix)]
    use super::super::outcome::LentKeyProblem;
    use super::super::ssh::test_server::{self, Behaviour, TestServer};
    use super::*;
    use crate::config_dir::test_support::Scratch;
    use std::path::PathBuf;

    // The tests below have no home directory: no `~/.ssh/config` of the machine they run on is read,
    // and a `~` in a path stays as it is. The ones about the configuration make a home of their own.
    fn target_for(
        entry: &Entry,
        request: &ConnectRequest,
        device_key: Option<Arc<PrivateKey>>,
    ) -> Result<Target, ConnectOutcome> {
        super::target_for(entry, request, device_key, None)
    }

    async fn reach(
        entry: &Entry,
        request: &ConnectRequest,
        device_key: Option<Arc<PrivateKey>>,
    ) -> Result<Reached, ConnectOutcome> {
        super::reach(entry, request, device_key, None).await
    }

    /// A home directory whose `.ssh/config` holds `config`.
    fn home_with_config(name: &str, config: &str) -> Scratch {
        let home = Scratch::new("connect-config", name);
        std::fs::create_dir_all(home.0.join(".ssh")).unwrap();
        std::fs::write(home.0.join(".ssh/config"), config).unwrap();
        home
    }

    #[tokio::test]
    async fn a_link_coming_back_up_is_told_once_per_return_and_every_change_to_the_rail() {
        let (state, connected) = watch::channel(true);
        let changes = Arc::new(Mutex::new(0usize));
        let ups = Arc::new(Mutex::new(0usize));
        let (counted_changes, counted_ups) = (changes.clone(), ups.clone());
        let following = tokio::spawn(follow(
            connected,
            move || *counted_changes.lock().unwrap() += 1,
            move || *counted_ups.lock().unwrap() += 1,
        ));
        for (seen, up) in [false, true, false, true].into_iter().enumerate() {
            state.send(up).unwrap();
            // Each change is seen before the next is made.
            while *changes.lock().unwrap() <= seen {
                tokio::task::yield_now().await;
            }
        }
        drop(state);
        following.await.unwrap();
        assert_eq!(*ups.lock().unwrap(), 2);
        assert_eq!(*changes.lock().unwrap(), 4);
    }

    fn entry(server: &TestServer) -> Entry {
        Entry {
            direct_block: None,
            direct_preferences: false,
            direct: false,
            id: "e".into(),
            name: "server".into(),
            host: "127.0.0.1".into(),
            port: Some(server.port),
            user: "owner".into(),
            auth: entries::Auth::Password,
            key_path: None,
            fingerprint: Some(server.fingerprint.clone()),
            octoboardd_path: None,
            device_key: Default::default(),
        }
    }

    fn request(action: Option<Action>) -> ConnectRequest {
        ConnectRequest {
            secret: Some("right".into()),
            passphrase: None,
            action,
            ..quiet_request("e")
        }
    }

    async fn outcome(entry: &Entry, request: &ConnectRequest) -> Result<String, ConnectOutcome> {
        reach(entry, request, None).await.map(|reached| reached.key)
    }

    #[tokio::test]
    async fn a_password_entry_asks_for_the_password_first() {
        let server = TestServer::start(Behaviour::default()).await;
        let mut asked = request(None);
        asked.secret = None;
        assert_eq!(
            outcome(&entry(&server), &asked).await,
            Err(ConnectOutcome::SecretNeeded {
                kind: SecretKindName::Password
            })
        );
        assert_eq!(server.connections(), 0);
    }

    #[tokio::test]
    async fn a_first_connection_is_made_only_with_the_fingerprint_confirmed() {
        let server = TestServer::start(Behaviour::default()).await;
        let mut unpinned = entry(&server);
        unpinned.fingerprint = None;
        assert_eq!(
            outcome(&unpinned, &request(None)).await,
            Err(ConnectOutcome::HostKeyUnknown {
                fingerprint: server.fingerprint.clone()
            })
        );
        let mut confirmed = request(None);
        confirmed.confirm_fingerprint = Some(server.fingerprint.clone());
        let reached = reach(&unpinned, &confirmed, None).await.unwrap();
        assert_eq!(reached.session.fingerprint, server.fingerprint);
        // Reconnections verify the key now pinned.
        assert_eq!(reached.target.pinned, Some(server.fingerprint.clone()));
        // A pinned fingerprint is not overridden by a confirmed one.
        let mut pinned = entry(&server);
        pinned.fingerprint = Some("SHA256:other".into());
        assert!(matches!(
            outcome(&pinned, &confirmed).await,
            Err(ConnectOutcome::HostKeyMismatch { .. })
        ));
    }

    #[tokio::test]
    async fn octoboardd_is_looked_for_in_the_install_places() {
        let server = TestServer::start(Behaviour {
            missing: vec!["'octoboardd'".into()],
            ..Behaviour::default()
        })
        .await;
        assert_eq!(
            outcome(&entry(&server), &request(None)).await,
            Ok("aa".into())
        );
        assert_eq!(
            server.commands(),
            vec![
                octoboardd::SHELL_PROBE.to_owned(),
                "'octoboardd' address --json".to_owned(),
                "\"$HOME\"/'.local/bin/octoboardd' address --json".to_owned(),
            ]
        );
    }

    #[tokio::test]
    async fn an_octoboardd_found_nowhere_is_reported_with_the_places_tried() {
        let candidates = octoboardd::candidates(Shell::Posix);
        let server = TestServer::start(Behaviour {
            missing: candidates
                .iter()
                .map(|place| octoboardd::shell_word(place))
                .chain(["'/opt/ob'".to_owned()])
                .collect(),
            ..Behaviour::default()
        })
        .await;
        assert_eq!(
            outcome(&entry(&server), &request(None)).await,
            Err(ConnectOutcome::OctoboarddNotFound {
                tried: candidates.clone()
            })
        );
        // The entry's own path is the only place tried once given.
        let mut given = entry(&server);
        given.octoboardd_path = Some("/opt/ob".into());
        assert_eq!(
            outcome(&given, &request(None)).await,
            Err(ConnectOutcome::OctoboarddNotFound {
                tried: vec!["/opt/ob".into()]
            })
        );
    }

    #[tokio::test]
    async fn no_daemon_and_no_owner_endpoint_are_reported_as_such() {
        let server = TestServer::start(Behaviour {
            address: Some((3, Vec::new(), b"not running".to_vec())),
            ..Behaviour::default()
        })
        .await;
        assert_eq!(
            outcome(&entry(&server), &request(None)).await,
            Err(ConnectOutcome::NoDaemon)
        );
        server.set_address(Some((4, Vec::new(), b"remote access is off".to_vec())));
        assert_eq!(
            outcome(&entry(&server), &request(None)).await,
            Err(ConnectOutcome::NoOwnerEndpoint {
                detail: "remote access is off".into()
            })
        );
        server.set_address(Some((5, Vec::new(), b"refused".to_vec())));
        assert_eq!(
            outcome(&entry(&server), &request(None)).await,
            Err(ConnectOutcome::EndpointUnreachable {
                detail: "refused".into()
            })
        );
    }

    #[tokio::test]
    async fn starting_the_daemon_runs_start_and_reads_the_key_after() {
        let server = TestServer::start(Behaviour::default()).await;
        assert_eq!(
            outcome(&entry(&server), &request(Some(Action::Start))).await,
            Ok("aa".into())
        );
        assert_eq!(
            server.commands(),
            vec![
                octoboardd::SHELL_PROBE.to_owned(),
                "'octoboardd' address --json".to_owned(),
                "'octoboardd' start".to_owned(),
                "'octoboardd' address --json".to_owned(),
            ]
        );
    }

    #[tokio::test]
    async fn a_daemon_of_another_generation_is_refused() {
        let other = octoboardd::LOCAL_GENERATION - 1;
        let line =
            format!("{{\"owner_key\":\"aa\",\"generation\":{other},\"daemon_version\":\"0.9.0\"}}");
        let server = TestServer::start(Behaviour {
            address: Some((0, line.into_bytes(), Vec::new())),
            ..Behaviour::default()
        })
        .await;
        assert_eq!(
            outcome(&entry(&server), &request(None)).await,
            Err(ConnectOutcome::GenerationMismatch {
                remote_generation: other,
                local_generation: octoboardd::LOCAL_GENERATION,
                remote_version: "0.9.0".into(),
                local_version: octoboardd::LOCAL_VERSION.into(),
                update_offered: false,
            })
        );
        // Refusing it runs nothing on the server: no update, no restart.
        assert!(!server
            .commands()
            .iter()
            .any(|command| command.ends_with(" update") || command.ends_with(" restart")));
    }

    /// What `update --to --json` prints and exits with.
    fn update_report(status: u32, report: serde_json::Value) -> (u32, Vec<u8>, Vec<u8>) {
        (status, format!("{report}\n").into_bytes(), Vec::new())
    }

    /// Captures the messages at the same typed IPC boundary the window reads.
    fn collect_progress(request: &mut ConnectRequest) -> Arc<Mutex<Vec<serde_json::Value>>> {
        let phases = Arc::new(Mutex::new(Vec::new()));
        let messages = phases.clone();
        request.progress = Some(tauri::ipc::Channel::new(move |message| {
            messages
                .lock()
                .unwrap()
                .push(message.deserialize().unwrap());
            Ok(())
        }));
        phases
    }

    fn update_command(restart: bool) -> String {
        let yes = if restart { " --yes" } else { "" };
        format!(
            "'octoboardd' update --to {} --json{yes}",
            octoboardd::LOCAL_VERSION
        )
    }

    #[tokio::test]
    async fn an_update_is_offered_only_for_a_daemon_behind_that_updates_itself() {
        let local = octoboardd::LOCAL_GENERATION;
        let line = |generation: u32, updates_itself: bool| {
            format!(
                "{{\"owner_key\":\"aa\",\"generation\":{generation},\"daemon_version\":\"0.9.0\",\
                 \"updates_itself\":{updates_itself}}}"
            )
        };
        for (generation, updates_itself, offered) in [
            (local - 1, true, true),
            (local - 1, false, false),
            (local + 1, true, false),
        ] {
            let server = TestServer::start(Behaviour {
                address: Some((0, line(generation, updates_itself).into_bytes(), Vec::new())),
                ..Behaviour::default()
            })
            .await;
            match outcome(&entry(&server), &request(None)).await {
                Err(ConnectOutcome::GenerationMismatch { update_offered, .. }) => {
                    assert_eq!(update_offered, offered, "{generation} {updates_itself}");
                }
                other => panic!("{other:?}"),
            }
        }
    }

    #[tokio::test]
    async fn updating_installs_the_application_s_version_and_connects_to_the_daemon_restarted() {
        let mut update = update_report(
            0,
            serde_json::json!({"version": octoboardd::LOCAL_VERSION, "replaced": true, "restarted": true}),
        );
        update.2 = b"Octoboard diagnostics\n\
                     octoboard-update-v1 downloading 50 100\n\
                     octoboard-update-v1 installing\n\
                     octoboard-update-v1 restarting\n"
            .to_vec();
        let server = TestServer::start(Behaviour {
            address: Some(test_server::self_updating_answer(
                octoboardd::LOCAL_GENERATION - 1,
                "0.9.0",
            )),
            update: Some(update),
            updated_address: Some(test_server::self_updating_answer(
                octoboardd::LOCAL_GENERATION,
                octoboardd::LOCAL_VERSION,
            )),
            ..Behaviour::default()
        })
        .await;
        let mut request = request(Some(Action::Update));
        let phases = collect_progress(&mut request);
        assert_eq!(outcome(&entry(&server), &request).await, Ok("aa".into()));
        assert_eq!(
            *phases.lock().unwrap(),
            [
                serde_json::json!({"phase": "downloading", "downloaded": 50, "total": 100}),
                serde_json::json!({"phase": "installing"}),
                serde_json::json!({"phase": "restarting"}),
                serde_json::json!({"phase": "reconnecting"}),
            ],
        );
        assert_eq!(
            server.commands(),
            vec![
                octoboardd::SHELL_PROBE.to_owned(),
                "'octoboardd' address --json".to_owned(),
                update_command(false),
                "'octoboardd' address --json".to_owned(),
            ]
        );
    }

    #[tokio::test]
    async fn a_restart_that_would_interrupt_work_is_left_to_the_owner_and_then_made_with_yes() {
        let behind = test_server::self_updating_answer(octoboardd::LOCAL_GENERATION - 1, "0.9.0");
        let mut update = update_report(
            0,
            serde_json::json!({
                "version": octoboardd::LOCAL_VERSION,
                "replaced": true,
                "restarted": false,
                "not_restarted": {
                    "reason": "may_interrupt",
                    "sessions": [{"id": "s1", "title": "Fix the build", "status": "working"}],
                    "shell_terminals": [{"id": "t1", "title": "make"}],
                    "unreached_shell_terminals": 2,
                },
            }),
        );
        update.2 = b"octoboard-update-v1 installing\n".to_vec();
        let server = TestServer::start(Behaviour {
            address: Some(behind.clone()),
            update: Some(update),
            ..Behaviour::default()
        })
        .await;
        let mut updating = request(Some(Action::Update));
        let phases = collect_progress(&mut updating);
        assert_eq!(
            outcome(&entry(&server), &updating).await,
            Err(ConnectOutcome::RestartWouldInterrupt {
                version: octoboardd::LOCAL_VERSION.into(),
                remote_version: "0.9.0".into(),
                uncertain: true,
                sessions: vec![octoboardd::RemoteSession {
                    id: "s1".into(),
                    title: "Fix the build".into(),
                    status: "working".into(),
                    ..Default::default()
                }],
                shell_terminals: vec!["make".into()],
                unreached_shell_terminals: 2,
            })
        );
        assert_eq!(
            *phases.lock().unwrap(),
            [serde_json::json!({"phase": "installing"})],
        );
        // Nothing is read of the daemon after it: it still runs its own version.
        assert_eq!(server.commands().last(), Some(&update_command(false)));

        let mut restart = update_report(
            0,
            serde_json::json!({"version": octoboardd::LOCAL_VERSION, "replaced": false, "restarted": true}),
        );
        restart.2 = b"octoboard-update-v1 restarting\n".to_vec();
        let server = TestServer::start(Behaviour {
            address: Some(behind),
            update: Some(restart),
            updated_address: Some(test_server::answer("aa")),
            ..Behaviour::default()
        })
        .await;
        let mut restarting = request(Some(Action::UpdateAndRestart));
        let phases = collect_progress(&mut restarting);
        assert_eq!(outcome(&entry(&server), &restarting).await, Ok("aa".into()));
        assert_eq!(
            *phases.lock().unwrap(),
            [
                serde_json::json!({"phase": "restarting"}),
                serde_json::json!({"phase": "reconnecting"}),
            ],
        );
        assert!(server.commands().contains(&update_command(true)));
    }

    #[tokio::test]
    async fn a_failed_update_says_why_and_reads_nothing_more() {
        let server = TestServer::start(Behaviour {
            address: Some(test_server::self_updating_answer(
                octoboardd::LOCAL_GENERATION - 1,
                "0.9.0",
            )),
            update: Some(update_report(
                1,
                serde_json::json!({"error": {"code": "no_release", "message": "no Linux archive"}}),
            )),
            ..Behaviour::default()
        })
        .await;
        assert_eq!(
            outcome(&entry(&server), &request(Some(Action::Update))).await,
            Err(ConnectOutcome::UpdateFailed {
                version: octoboardd::LOCAL_VERSION.into(),
                remote_version: "0.9.0".into(),
                code: "no_release".into(),
                detail: "no Linux archive".into(),
            })
        );
        assert_eq!(server.commands().last(), Some(&update_command(false)));
    }

    #[tokio::test]
    async fn a_full_download_does_not_hide_an_update_failure_or_reconnect() {
        let mut update = update_report(
            1,
            serde_json::json!({"error": {"code": "download_failed", "message": "Connection lost"}}),
        );
        update.2 = b"octoboard-update-v1 downloading 100 100\n".to_vec();
        let server = TestServer::start(Behaviour {
            address: Some(test_server::self_updating_answer(
                octoboardd::LOCAL_GENERATION - 1,
                "0.9.0",
            )),
            update: Some(update),
            ..Behaviour::default()
        })
        .await;
        let mut request = request(Some(Action::Update));
        let phases = collect_progress(&mut request);
        assert_eq!(
            outcome(&entry(&server), &request).await,
            Err(ConnectOutcome::UpdateFailed {
                version: octoboardd::LOCAL_VERSION.into(),
                remote_version: "0.9.0".into(),
                code: "download_failed".into(),
                detail: "Connection lost".into(),
            })
        );
        assert_eq!(
            *phases.lock().unwrap(),
            [serde_json::json!({"phase": "downloading", "downloaded": 100, "total": 100})],
        );
        assert_eq!(server.commands().last(), Some(&update_command(false)));
    }

    #[tokio::test]
    async fn an_octoboardd_from_before_update_to_is_told_apart_from_a_failed_update() {
        let server = TestServer::start(Behaviour {
            address: Some(test_server::self_updating_answer(
                octoboardd::LOCAL_GENERATION - 1,
                "0.9.0",
            )),
            update: Some((
                2,
                Vec::new(),
                b"error: unexpected argument '--to'\n".to_vec(),
            )),
            ..Behaviour::default()
        })
        .await;
        assert_eq!(
            outcome(&entry(&server), &request(Some(Action::Update))).await,
            Err(ConnectOutcome::UpdateFailed {
                version: octoboardd::LOCAL_VERSION.into(),
                remote_version: "0.9.0".into(),
                code: "unsupported".into(),
                detail: "error: unexpected argument '--to'".into(),
            })
        );
    }

    #[tokio::test]
    async fn a_daemon_still_of_another_generation_after_the_update_is_refused_as_any_is() {
        let server = TestServer::start(Behaviour {
            address: Some(test_server::self_updating_answer(
                octoboardd::LOCAL_GENERATION - 1,
                "0.9.0",
            )),
            update: Some(update_report(
                0,
                serde_json::json!({"version": octoboardd::LOCAL_VERSION, "replaced": true, "restarted": true}),
            )),
            updated_address: Some(test_server::self_updating_answer(
                octoboardd::LOCAL_GENERATION + 1,
                "9.0.0",
            )),
            ..Behaviour::default()
        })
        .await;
        assert_eq!(
            outcome(&entry(&server), &request(Some(Action::Update))).await,
            Err(ConnectOutcome::GenerationMismatch {
                remote_generation: octoboardd::LOCAL_GENERATION + 1,
                local_generation: octoboardd::LOCAL_GENERATION,
                remote_version: "9.0.0".into(),
                local_version: octoboardd::LOCAL_VERSION.into(),
                update_offered: false,
            })
        );
    }

    #[tokio::test]
    async fn only_a_daemon_behind_that_updates_itself_is_updated() {
        // Of the same generation, or one that does not update itself: connected to, or refused, as
        // it is, with nothing run.
        for address in [
            test_server::self_updating_answer(octoboardd::LOCAL_GENERATION, "1.0.0"),
            test_server::answer("aa"),
            (
                0,
                format!(
                    "{{\"owner_key\":\"aa\",\"generation\":{},\"daemon_version\":\"0.9.0\"}}",
                    octoboardd::LOCAL_GENERATION - 1
                )
                .into_bytes(),
                Vec::new(),
            ),
            test_server::self_updating_answer(octoboardd::LOCAL_GENERATION + 1, "9.0.0"),
        ] {
            let server = TestServer::start(Behaviour {
                address: Some(address),
                ..Behaviour::default()
            })
            .await;
            for action in [Action::Update, Action::UpdateAndRestart] {
                let _ = outcome(&entry(&server), &request(Some(action))).await;
            }
            assert!(
                !server
                    .commands()
                    .iter()
                    .any(|command| command.contains(" update")),
                "{:?}",
                server.commands()
            );
        }
    }

    #[tokio::test]
    async fn the_browser_reaches_a_daemon_of_another_generation_which_a_window_cannot() {
        for other in [
            octoboardd::LOCAL_GENERATION - 1,
            octoboardd::LOCAL_GENERATION + 1,
        ] {
            let line = format!(
                "{{\"owner_key\":\"bb\",\"generation\":{other},\"daemon_version\":\"9.0.0\"}}"
            );
            let server = TestServer::start(Behaviour {
                address: Some((0, line.into_bytes(), Vec::new())),
                ..Behaviour::default()
            })
            .await;
            assert!(matches!(
                outcome(&entry(&server), &request(None)).await,
                Err(ConnectOutcome::GenerationMismatch { .. })
            ));
            let browser = ConnectRequest {
                browser: true,
                ..request(None)
            };
            assert_eq!(outcome(&entry(&server), &browser).await, Ok("bb".into()));
        }
    }

    /// A stand-in host whose `~/.ssh` is a scratch directory of the test's own.
    #[cfg(unix)]
    async fn host_with_home(name: &str) -> (TestServer, crate::config_dir::test_support::Scratch) {
        let home = crate::config_dir::test_support::Scratch::new("remote-device-key", name);
        std::fs::create_dir_all(&home.0).unwrap();
        let server = TestServer::start(Behaviour {
            home: Some(home.0.clone()),
            ..Behaviour::default()
        })
        .await;
        (server, home)
    }

    #[cfg(unix)]
    fn device_entry(server: &TestServer) -> Entry {
        Entry {
            auth: entries::Auth::Device,
            ..entry(server)
        }
    }

    #[cfg(unix)]
    fn without_secret() -> ConnectRequest {
        ConnectRequest {
            secret: None,
            passphrase: None,
            ..request(None)
        }
    }

    /// What a `Saved` borrows, kept by the test.
    #[cfg(unix)]
    #[derive(Default)]
    struct Kept {
        lock: Mutex<()>,
        connecting: Connecting,
        store: credentials::Memory,
    }

    /// The saved daemons kept in `home`, holding `entry`, with their keys in the test's store.
    #[cfg(unix)]
    fn saved_in<'a>(
        kept: &'a Kept,
        home: &crate::config_dir::test_support::Scratch,
        entry: &Entry,
    ) -> Saved<'a> {
        let path = home.0.join(entries::FILE_NAME);
        entries::save(&path, std::slice::from_ref(entry)).unwrap();
        Saved {
            path,
            lock: &kept.lock,
            connecting: &kept.connecting,
            store: &kept.store,
            service: "svc".into(),
            home: None,
        }
    }

    #[cfg(unix)]
    fn answering(answer: bool) -> ConnectRequest {
        ConnectRequest {
            device_key: Some(answer),
            ..request(None)
        }
    }

    #[cfg(unix)]
    fn keys_of(home: &crate::config_dir::test_support::Scratch) -> std::path::PathBuf {
        home.0.join(".ssh/authorized_keys")
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_yes_installs_the_key_records_it_and_later_connections_sign_in_with_it() {
        let (server, home) = host_with_home("install").await;
        let kept = Kept::default();
        let entry = entry(&server);
        let saved = saved_in(&kept, &home, &entry);
        let mut reached = reach(&entry, &answering(true), None).await.unwrap();
        assert_eq!(
            settle_key(&saved, &entry, &answering(true), &mut reached).await,
            Ok(())
        );
        // The connection's reconnections sign in with the key from now on.
        assert!(matches!(reached.target.secret, Secret::DeviceKey(_)));
        let key = device_key::load(&kept.store, "svc", "e").unwrap();
        let installed = std::fs::read_to_string(keys_of(&home)).unwrap();
        assert_eq!(installed.lines().count(), 1);
        assert!(installed.contains(&device_key::public_body(&key).unwrap()));
        // The saved daemon says the key is installed, where its line is and what it is marked
        // with, as the file has it.
        let recorded = saved.list().remove(0);
        assert_eq!(recorded.auth, entries::Auth::Device);
        assert_eq!(
            recorded.device_key.file.as_deref(),
            Some("~/.ssh/authorized_keys")
        );
        let mark = recorded.device_key.mark.clone().unwrap();
        assert!(mark.starts_with("Octoboard on "), "{mark}");
        assert!(installed.trim_end().ends_with(&mark), "{installed}");
        let place = KeyPlace {
            host: entry.host.clone(),
            port: entry.port,
            user: entry.user.clone(),
            fingerprint: Some(server.fingerprint.clone()),
            signed_in: true,
        };
        assert_eq!(recorded.device_key.place, Some(place));
        reached.session.disconnect().await;

        // With no password given, the saved daemon connects with its key, and nothing more is
        // asked or installed.
        let mut again = reach(&recorded, &without_secret(), Some(key.clone()))
            .await
            .unwrap();
        assert_eq!(
            settle_key(&saved, &recorded, &without_secret(), &mut again).await,
            Ok(())
        );
        assert_eq!(std::fs::read_to_string(keys_of(&home)).unwrap(), installed);
        // A device entry whose key is not kept here asks for the password.
        assert_eq!(
            outcome(&recorded, &without_secret()).await,
            Err(ConnectOutcome::SecretNeeded {
                kind: SecretKindName::Password
            })
        );
    }

    /// An entry whose key last signed in at another address of the host it now names.
    #[cfg(unix)]
    fn moved_entry(server: &TestServer) -> Entry {
        let mut moved = device_entry(server);
        moved.device_key.place = Some(KeyPlace {
            host: "old.example".into(),
            port: None,
            user: moved.user.clone(),
            fingerprint: moved.fingerprint.clone(),
            signed_in: true,
        });
        moved
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_key_that_signs_in_at_a_new_address_is_noted_there_and_nothing_is_asked_or_installed()
    {
        let (server, home) = host_with_home("moved").await;
        let kept = Kept::default();
        let first = reach(&entry(&server), &request(None), None).await.unwrap();
        install_device_key(&kept.store, "svc", &entry(&server), &first)
            .await
            .map(|_| ())
            .unwrap();
        first.session.disconnect().await;
        let installed = std::fs::read_to_string(keys_of(&home)).unwrap();
        let key = device_key::load(&kept.store, "svc", "e").unwrap();

        let moved = moved_entry(&server);
        let saved = saved_in(&kept, &home, &moved);
        // A host that shows another key is refused, and the key stays noted where it signed in.
        let mut other = moved.clone();
        other.fingerprint = Some("SHA256:other".into());
        other.device_key.place.as_mut().unwrap().fingerprint = other.fingerprint.clone();
        assert!(matches!(
            reach(&other, &without_secret(), Some(key.clone())).await,
            Err(ConnectOutcome::HostKeyMismatch { .. })
        ));
        assert_eq!(saved.list(), std::slice::from_ref(&moved));

        let mut reached = reach(&moved, &without_secret(), Some(key)).await.unwrap();
        assert_eq!(
            settle_key(&saved, &moved, &without_secret(), &mut reached).await,
            Ok(())
        );
        let place = saved.list().remove(0).device_key.place.unwrap();
        assert_eq!((&place.host, place.port), (&moved.host, moved.port));
        assert_eq!(std::fs::read_to_string(keys_of(&home)).unwrap(), installed);
        reached.session.disconnect().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_password_sign_in_to_another_account_leaves_the_key_of_the_first_as_it_is() {
        let (server, home) = host_with_home("other-account").await;
        let kept = Kept::default();
        let mut entry = moved_entry(&server);
        entry.device_key.place.as_mut().unwrap().user = "someone-else".into();
        let saved = saved_in(&kept, &home, &entry);
        let key = device_key::load_or_make(&kept.store, "svc", "e")
            .unwrap()
            .key;
        // The key is not offered: the owner is told whose it is, and asked for what the entry signed
        // in with before it.
        assert_eq!(
            reach(&entry, &without_secret(), Some(key.clone()))
                .await
                .map(|_| ()),
            Err(ConnectOutcome::DeviceKeyElsewhere {
                kind: SecretKindName::Password,
                host: "old.example".into(),
                user: "someone-else".into(),
                signs_in_as: entry.user.clone(),
            })
        );
        let mut reached = reach(&entry, &request(None), Some(key)).await.unwrap();
        assert_eq!(
            settle_key(&saved, &entry, &request(None), &mut reached).await,
            Ok(())
        );
        assert_eq!(saved.list(), std::slice::from_ref(&entry));
        assert_eq!(kept.store.accounts(), ["e"]);
        assert!(!keys_of(&home).exists());
        reached.session.disconnect().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_device_key_removed_on_the_host_refuses_that_device_alone_and_its_password_sign_in_asks_about_the_key_again(
    ) {
        let (server, home) = host_with_home("revoke").await;
        let (laptop, desktop) = (
            credentials::Memory::default(),
            credentials::Memory::default(),
        );
        let entry = entry(&server);
        for store in [&laptop, &desktop] {
            let reached = reach(&entry, &request(None), None).await.unwrap();
            install_device_key(store, "svc", &entry, &reached)
                .await
                .map(|_| ())
                .unwrap();
            reached.session.disconnect().await;
        }
        let laptop_key = device_key::load(&laptop, "svc", "e").unwrap();
        let desktop_key = device_key::load(&desktop, "svc", "e").unwrap();
        let file = keys_of(&home);
        let laptop_body = device_key::public_body(&laptop_key).unwrap();
        let without_laptop: String = std::fs::read_to_string(&file)
            .unwrap()
            .lines()
            .filter(|line| !line.contains(&laptop_body))
            .map(|line| format!("{line}\n"))
            .collect();
        std::fs::write(&file, &without_laptop).unwrap();

        let device = device_entry(&server);
        assert_eq!(
            reach(&device, &without_secret(), Some(laptop_key.clone()))
                .await
                .err(),
            Some(ConnectOutcome::DeviceKeyRefused {
                kind: SecretKindName::Password
            })
        );
        assert!(reach(&device, &without_secret(), Some(desktop_key))
            .await
            .is_ok());
        // The password signs the refused device in, and nothing is added again by that alone: the
        // owner is asked first, as at a first connection.
        let relogin = reach(&device, &request(None), Some(laptop_key.clone()))
            .await
            .unwrap();
        assert!(matches!(relogin.target.secret, Secret::Password(_)));
        assert_eq!(
            key_step(&device, &request(None), &relogin.target.secret),
            KeyStep::Ask
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), without_laptop);
        // On a yes the key is installed again, and signs in.
        install_device_key(&laptop, "svc", &device, &relogin)
            .await
            .map(|_| ())
            .unwrap();
        assert!(reach(&device, &without_secret(), Some(laptop_key))
            .await
            .is_ok());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_key_that_could_not_be_installed_leaves_the_connection_on_the_password_and_no_key_behind(
    ) {
        let (server, home) = host_with_home("blocked").await;
        // `~/.ssh` is a file, so nothing can be made in it.
        std::fs::write(home.0.join(".ssh"), b"").unwrap();
        let kept = Kept::default();
        let entry = entry(&server);
        let saved = saved_in(&kept, &home, &entry);
        let mut reached = reach(&entry, &answering(true), None).await.unwrap();
        let failed = install_device_key(&kept.store, "svc", &entry, &reached)
            .await
            .map(|_| ())
            .unwrap_err();
        assert!(
            failed
                .detail
                .starts_with("changing the host's authorized keys ended with Some(1)"),
            "{failed:?}"
        );
        // The key pair made for this attempt is not kept: nothing would show it.
        assert!(kept.store.accounts().is_empty());
        // The connection goes on all the same, signed in as the owner did, and the saved daemon
        // does not say a key is installed.
        assert_eq!(
            settle_key(&saved, &entry, &answering(true), &mut reached).await,
            Ok(())
        );
        assert!(matches!(reached.target.secret, Secret::Password(_)));
        assert_eq!(saved.list(), std::slice::from_ref(&entry));
        assert!(kept.store.accounts().is_empty());
        // A key the entry had before this attempt is not this attempt's to remove.
        let entry = Entry {
            auth: entries::Auth::Device,
            ..entry
        };
        let before = device_key::load_or_make(&kept.store, "svc", "e")
            .unwrap()
            .key;
        assert!(install_device_key(&kept.store, "svc", &entry, &reached)
            .await
            .is_err());
        assert_eq!(
            device_key::load(&kept.store, "svc", "e")
                .unwrap()
                .public_key(),
            before.public_key()
        );
        reached.session.disconnect().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_key_left_behind_by_an_entry_that_gave_it_up_is_not_installed_again() {
        let (server, home) = host_with_home("leftover").await;
        let store = credentials::Memory::default();
        // What a credential store that would not remove the key keeps.
        let leftover = device_key::load_or_make(&store, "svc", "e").unwrap().key;
        let entry = entry(&server);
        let reached = reach(&entry, &request(None), None).await.unwrap();
        let installed = install_device_key(&store, "svc", &entry, &reached)
            .await
            .map(|installed| installed.key)
            .unwrap();
        assert_ne!(installed.public_key(), leftover.public_key());
        assert_eq!(
            device_key::load(&store, "svc", "e").unwrap().public_key(),
            installed.public_key()
        );
        let lines = std::fs::read_to_string(keys_of(&home)).unwrap();
        assert!(lines.contains(&device_key::public_body(&installed).unwrap()));
        assert!(!lines.contains(&device_key::public_body(&leftover).unwrap()));
        reached.session.disconnect().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_key_the_host_does_not_accept_is_taken_out_of_its_file_again() {
        let (server, home) = host_with_home("unaccepted").await;
        std::fs::create_dir_all(home.0.join(".ssh")).unwrap();
        std::fs::write(keys_of(&home), "ssh-rsa AAAAother laptop\n").unwrap();
        let store = credentials::Memory::default();
        let entry = entry(&server);
        let mut reached = reach(&entry, &request(None), None).await.unwrap();
        // The connection that checks the installed key is refused, here because it expects another
        // host key, as it is on a host that does not accept the key it was just given.
        reached.target.pinned = Some("SHA256:other".into());
        let failed = install_device_key(&store, "svc", &entry, &reached)
            .await
            .map(|_| ())
            .unwrap_err();
        assert!(
            failed
                .detail
                .starts_with("the host did not accept the installed key: HostKeyMismatch"),
            "{failed:?}"
        );
        // The line was added and taken out again, and the key made for it is not kept.
        assert!(server
            .commands()
            .iter()
            .any(|command| command.contains("grep -a -vF")));
        assert_eq!(
            std::fs::read_to_string(keys_of(&home)).unwrap(),
            "ssh-rsa AAAAother laptop\n"
        );
        assert!(store.accounts().is_empty());
        reached.session.disconnect().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_key_that_cannot_be_recorded_for_its_saved_daemon_is_taken_back_at_once() {
        // The saved daemon was removed, or pointed elsewhere, or its file could not be written,
        // by the time the key was installed: nothing may stay on the host that no entry shows.
        let (server, home) = host_with_home("unrecorded").await;
        let store = credentials::Memory::default();
        let entry = entry(&server);
        let mut reached = reach(&entry, &answering(true), None).await.unwrap();
        let mut seen = None;
        let refused = install_and_record(&store, "svc", &entry, &mut reached, |installed| {
            // Installed at this moment: the line is in the file.
            seen = Some(std::fs::read_to_string(keys_of(&home)).unwrap());
            assert_eq!(installed.file, "~/.ssh/authorized_keys");
            false
        })
        .await;
        assert_eq!(
            refused,
            Err(NotInstalled::from(
                "the installed key could not be recorded for its saved daemon, and was taken back"
                    .to_owned()
            ))
        );
        assert_eq!(seen.unwrap().lines().count(), 1);
        assert_eq!(std::fs::read_to_string(keys_of(&home)).unwrap(), "");
        assert!(store.accounts().is_empty());
        // The connection is still the one the owner signed in with.
        assert!(matches!(reached.target.secret, Secret::Password(_)));
        assert!(reached.session.run("true").await.is_ok());
        reached.session.disconnect().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_key_installed_while_its_saved_daemon_was_removed_is_taken_back() {
        let (server, home) = host_with_home("removed-meanwhile").await;
        let kept = Kept::default();
        let entry = entry(&server);
        let saved = saved_in(&kept, &home, &entry);
        let mut reached = reach(&entry, &answering(true), None).await.unwrap();
        // The saved daemon goes while the connection is under way.
        entries::save(&saved.path, &[]).unwrap();
        assert_eq!(
            settle_key(&saved, &entry, &answering(true), &mut reached).await,
            Ok(())
        );
        assert_eq!(std::fs::read_to_string(keys_of(&home)).unwrap(), "");
        assert!(kept.store.accounts().is_empty());
        assert!(saved.list().is_empty());
        assert!(matches!(reached.target.secret, Secret::Password(_)));
        reached.session.disconnect().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn asking_ends_the_connection_with_the_question_and_writes_nothing_on_the_host() {
        let (server, home) = host_with_home("asked").await;
        let kept = Kept::default();
        let entry = entry(&server);
        let saved = saved_in(&kept, &home, &entry);
        let mut reached = reach(&entry, &request(None), None).await.unwrap();
        let before = server.commands().len();
        assert_eq!(
            settle_key(&saved, &entry, &request(None), &mut reached).await,
            Err(ConnectOutcome::DeviceKeyOffered {
                mark: device_key::comment(&device_key::device_name()),
                file: "~/.ssh/authorized_keys".into(),
            })
        );
        // The connection is ended: it is made again with the owner's answer, or not at all.
        tokio::time::timeout(crate::test_support::PATIENCE, reached.session.closed())
            .await
            .expect("the connection that asked is ended");
        // Nothing was run on the host to ask, its home holds nothing of the application's, no key
        // was made, and the saved daemon is as it was.
        assert_eq!(server.commands().len(), before);
        assert!(!home.0.join(".ssh").exists());
        assert!(kept.store.accounts().is_empty());
        assert_eq!(saved.list(), [entry]);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_no_is_remembered_installs_nothing_and_the_connection_goes_on_with_the_password() {
        let (server, home) = host_with_home("declined").await;
        let kept = Kept::default();
        let asked = entry(&server);
        let saved = saved_in(&kept, &home, &asked);
        // The answer is recorded before the host is spoken to.
        let entry = record_answer(&saved, asked.clone(), &answering(false));
        assert!(entry.device_key.declined);
        assert_eq!(saved.list(), std::slice::from_ref(&entry));
        let mut reached = reach(&entry, &answering(false), None).await.unwrap();
        assert_eq!(
            settle_key(&saved, &entry, &answering(false), &mut reached).await,
            Ok(())
        );
        assert!(!home.0.join(".ssh").exists());
        assert!(kept.store.accounts().is_empty());
        assert_eq!(saved.list(), std::slice::from_ref(&entry));
        // The connection is the one the owner signed in with, and still carries commands.
        assert!(matches!(reached.target.secret, Secret::Password(_)));
        assert!(reached.session.run("true").await.is_ok());
        reached.session.disconnect().await;
        // The next connection asks nothing.
        assert_eq!(
            key_step(&entry, &request(None), &Secret::Password("right".into())),
            KeyStep::Nothing
        );
        // A request that carries no answer, or a yes, records nothing.
        for unanswered in [request(None), answering(true)] {
            assert_eq!(record_answer(&saved, asked.clone(), &unanswered), asked);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_no_is_remembered_though_the_connection_made_with_it_then_fails() {
        let (server, home) = host_with_home("declined-failed").await;
        let kept = Kept::default();
        let asked = entry(&server);
        let saved = saved_in(&kept, &home, &asked);
        let wrong = ConnectRequest {
            secret: Some("wrong".into()),
            passphrase: None,
            ..answering(false)
        };
        let entry = record_answer(&saved, asked, &wrong);
        assert!(matches!(
            reach(&entry, &wrong, None).await.err(),
            Some(ConnectOutcome::AuthFailed { .. })
        ));
        // The owner is not asked again because the reconnection failed.
        assert!(saved.list()[0].device_key.declined);
        assert_eq!(
            key_step(
                &saved.list()[0],
                &request(None),
                &Secret::Password("right".into())
            ),
            KeyStep::Nothing
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_no_to_a_key_this_computer_still_holds_takes_its_line_out_and_forgets_it() {
        let (server, home) = host_with_home("declined-held").await;
        let kept = Kept::default();
        let entry = entry(&server);
        let saved = saved_in(&kept, &home, &entry);
        let mut first = reach(&entry, &answering(true), None).await.unwrap();
        assert_eq!(
            settle_key(&saved, &entry, &answering(true), &mut first).await,
            Ok(())
        );
        first.session.disconnect().await;
        let file = keys_of(&home);
        std::fs::write(
            &file,
            format!(
                "ssh-rsa AAAAother laptop\n{}",
                std::fs::read_to_string(&file).unwrap()
            ),
        )
        .unwrap();
        // Signed in with the password again, the owner says no this time.
        let installed = saved.list().remove(0);
        assert_eq!(installed.auth, entries::Auth::Device);
        // The no is noted before the host is spoken to, and the key still shown as installed: a
        // reconnection that failed now would leave nothing on the host that the entry hides.
        let device = record_answer(&saved, installed.clone(), &answering(false));
        assert_eq!(device.auth, entries::Auth::Device);
        assert!(device.device_key.declined);
        assert_eq!(device.device_key.file, installed.device_key.file);
        assert_eq!(saved.list(), std::slice::from_ref(&device));
        let wrong = ConnectRequest {
            secret: Some("wrong".into()),
            passphrase: None,
            ..answering(false)
        };
        assert!(matches!(
            reach(&device, &wrong, None).await.err(),
            Some(ConnectOutcome::AuthFailed { .. })
        ));
        assert_eq!(saved.list(), std::slice::from_ref(&device));
        assert_eq!(kept.store.accounts(), ["e"]);
        // The next sign-in with the password carries the no out, whether or not it repeats it.
        assert_eq!(
            key_step(&device, &request(None), &Secret::Password("right".into())),
            KeyStep::Decline
        );
        let mut reached = reach(&device, &request(None), None).await.unwrap();
        assert_eq!(
            settle_key(&saved, &device, &request(None), &mut reached).await,
            Ok(())
        );
        reached.session.disconnect().await;
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "ssh-rsa AAAAother laptop\n"
        );
        assert!(kept.store.accounts().is_empty());
        // The saved daemon signs in with a password and says no key is installed.
        let now = saved.list().remove(0);
        assert_eq!(now.auth, entries::Auth::Password);
        assert!(now.device_key.declined);
        assert_eq!(now.device_key.file, None);
    }

    /// A host whose keys file lets the key of a saved daemon `a` in, among another line; `a`, which
    /// names the host by an address nothing answers at any more; and a new saved daemon `b` with
    /// nothing pinned, which names it by an alias of the user's SSH configuration that says where
    /// the host is now and which user to sign in as.
    #[cfg(unix)]
    struct Lent {
        server: TestServer,
        home: Scratch,
        kept: Kept,
        a: Entry,
        b: Entry,
        /// Nothing listens there.
        _gone: crate::test_support::ClosedPort,
    }

    #[cfg(unix)]
    const LENT: &str = "e-a";

    /// What the host's file holds that is not the application's, a line the owner typed included.
    #[cfg(unix)]
    const BY_HAND: &str =
        "ssh-rsa AAAAother laptop\n# typed by hand\n\n  ssh-ed25519 AAAAhand Octoboard on phone\n";

    #[cfg(unix)]
    impl Lent {
        async fn new(name: &str) -> Self {
            let (server, home) = host_with_home(name).await;
            std::fs::create_dir_all(home.0.join(".ssh")).unwrap();
            std::fs::write(
                home.0.join(".ssh/config"),
                format!(
                    "Host tailnet\n  HostName 127.0.0.1\n  Port {}\n  User owner\n",
                    server.port
                ),
            )
            .unwrap();
            let kept = Kept::default();
            let key = device_key::load_or_make(&kept.store, "svc", LENT)
                .unwrap()
                .key;
            let line = device_key::authorized_line(&key, "Octoboard on Desk").unwrap();
            std::fs::write(keys_of(&home), format!("{BY_HAND}{line}\n")).unwrap();
            let gone = crate::test_support::ClosedPort::new();
            let mut a = Entry {
                id: LENT.into(),
                port: Some(gone.port()),
                ..entry(&server)
            };
            assert!(entries::use_device_key(
                std::slice::from_mut(&mut a),
                LENT,
                &format!("ssh:owner@127.0.0.1:{}", gone.port()),
                "~/.ssh/authorized_keys",
                "Octoboard on Desk",
                KeyPlace {
                    host: "127.0.0.1".into(),
                    port: Some(gone.port()),
                    user: "owner".into(),
                    fingerprint: Some(server.fingerprint.clone()),
                    signed_in: true,
                },
            ));
            let b = Entry {
                host: "tailnet".into(),
                port: None,
                user: String::new(),
                fingerprint: None,
                ..entry(&server)
            };
            Self {
                server,
                home,
                kept,
                a,
                b,
                _gone: gone,
            }
        }

        fn saved(&self) -> Saved<'_> {
            let saved = Saved {
                home: Some(self.home.0.clone()),
                ..saved_in(&self.kept, &self.home, &self.a)
            };
            entries::save(&saved.path, &[self.a.clone(), self.b.clone()]).unwrap();
            saved
        }

        fn keys(&self) -> String {
            std::fs::read_to_string(keys_of(&self.home)).unwrap()
        }

        /// The line of the device key kept for the saved daemon `id`, as it was installed.
        fn line_of(&self, id: &str) -> String {
            let key = device_key::load(&self.kept.store, "svc", id).unwrap();
            let mark = match id {
                LENT => "Octoboard on Desk".to_owned(),
                _ => device_key::comment(&device_key::device_name()),
            };
            format!("{}\n", device_key::authorized_line(&key, &mark).unwrap())
        }

        /// The lender is as it was: its entry, its private key, its line on the host and what
        /// surrounds it; and the new daemon has no key.
        fn assert_nothing_changed(&self, saved: &Saved<'_>, lenders_line: &str) {
            assert_eq!(saved.list()[0], self.a);
            assert_eq!(self.kept.store.accounts(), [LENT]);
            assert_eq!(self.line_of(LENT), lenders_line);
            assert_eq!(self.keys(), format!("{BY_HAND}{lenders_line}"));
            assert!(!saved.list()[1].has_device_key());
        }
    }

    /// A request for `b` to sign in with the key of `a`, with the owner's answer about its own.
    #[cfg(unix)]
    fn borrowing(answer: Option<bool>) -> ConnectRequest {
        ConnectRequest {
            device_key: answer,
            lent_by: Some(LENT.into()),
            ..quiet_request("e")
        }
    }

    /// Signs in to `b` as `connect` does for `request`, from what is saved now.
    #[cfg(unix)]
    async fn sign_in_as_saved(
        saved: &Saved<'_>,
        request: &ConnectRequest,
    ) -> Result<Reached, ConnectOutcome> {
        let (entry, lender, _making) = saved.hold_both("e", LENT).await.unwrap();
        let entry = record_answer(saved, entry, request);
        let loan = Loan::asked(&entry, request, lender);
        sign_in(saved, &entry, request, loan.as_ref()).await
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_new_address_is_signed_in_to_once_with_the_key_of_a_daemon_whose_address_is_gone() {
        let lent = Lent::new("lent").await;
        let saved = lent.saved();
        let before = lent.keys();
        // The owner is asked first, with nothing written and no key made. The host at the new
        // address showed the lender's host key, so the owner is not asked to confirm it.
        let offered = sign_in_as_saved(&saved, &borrowing(None)).await.err();
        assert_eq!(
            offered,
            Some(ConnectOutcome::DeviceKeyOffered {
                mark: device_key::comment(&device_key::device_name()),
                file: "~/.ssh/authorized_keys".into(),
            })
        );
        // Left unanswered, that is where it ends.
        lent.assert_nothing_changed(&saved, &lent.line_of(LENT));
        // A yes gives the new daemon a key of its own, and its reconnections sign in with that one.
        let reached = sign_in_as_saved(&saved, &borrowing(Some(true)))
            .await
            .unwrap();
        let own = device_key::load(&lent.kept.store, "svc", "e").unwrap();
        let lenders = device_key::load(&lent.kept.store, "svc", LENT).unwrap();
        assert_ne!(own.public_key(), lenders.public_key());
        assert!(matches!(&reached.target.secret,
            Secret::DeviceKey(key) if key.public_key() == own.public_key()));
        assert_eq!(
            (reached.target.host.as_str(), reached.target.port),
            ("127.0.0.1", lent.server.port)
        );
        reached.session.disconnect().await;
        let installed = lent.keys();
        assert!(installed.starts_with(&before));
        assert_eq!(installed.lines().count(), before.lines().count() + 1);
        // The lender is as it was, and nothing saved says who lent a key.
        let all = saved.list();
        assert_eq!(all[0], lent.a);
        assert_eq!(all[1].auth, entries::Auth::Device);
        assert_eq!(all[1].fingerprint.as_ref(), Some(&lent.server.fingerprint));
        assert!(!serde_json::to_string(&all[1]).unwrap().contains(LENT));
        // Asked for again (a second press), the loan is not made: the daemon has its own key.
        assert!(Loan::asked(&all[1], &borrowing(Some(true)), Some(lent.a.clone())).is_none());
        let again = sign_in_as_saved(&saved, &borrowing(Some(true)))
            .await
            .unwrap();
        again.session.disconnect().await;
        assert_eq!(lent.keys(), installed);
        // Taking the new daemon's key back takes its own line alone, and the lender's stays.
        let removal = saved.remove("e").await.unwrap();
        assert_eq!(removal.line, key_removal::LineRemoval::Removed);
        assert_eq!(lent.keys(), before);
        assert_eq!(lent.kept.store.accounts(), [LENT]);
        assert_eq!(saved.list(), std::slice::from_ref(&lent.a));
    }

    /// Whether the saved daemon `id` signs in by itself, with nothing asked and nothing lent.
    #[cfg(unix)]
    async fn signs_in_alone(saved: &Saved<'_>, id: &str) -> bool {
        let entry = saved.list().into_iter().find(|entry| entry.id == id);
        match sign_in(saved, &entry.unwrap(), &quiet_request(id), None).await {
            Ok(reached) => {
                reached.session.disconnect().await;
                true
            }
            Err(_) => false,
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn removing_either_daemon_takes_its_own_line_out_and_the_other_goes_on_signing_in() {
        for (removed, left) in [(LENT, "e"), ("e", LENT)] {
            let mut lent = Lent::new(&format!("independent-{removed}")).await;
            // The lender still answers where it was saved, so that it can be signed in to.
            lent.a.port = Some(lent.server.port);
            let saved = lent.saved();
            sign_in_as_saved(&saved, &borrowing(Some(true)))
                .await
                .unwrap()
                .session
                .disconnect()
                .await;
            // Two keys of their own: neither line is the other's, and neither is the private half
            // kept under the other's id.
            let (lenders, own) = (lent.line_of(LENT), lent.line_of("e"));
            assert_ne!(lenders.split(' ').nth(1), own.split(' ').nth(1));
            assert_eq!(lent.keys(), format!("{BY_HAND}{lenders}{own}"));
            let kept = |id: &str| lent.kept.store.get("svc", id).unwrap().unwrap();
            assert_ne!(kept(LENT), kept("e"));
            assert!(signs_in_alone(&saved, LENT).await && signs_in_alone(&saved, "e").await);

            let staying = lent.line_of(left);
            let removal = saved.remove(removed).await.unwrap();
            assert_eq!(removal.line, key_removal::LineRemoval::Removed);
            assert_eq!(removal.private_key_left, None);
            // Everything else in the file, typed by hand or not, is as it was.
            assert_eq!(lent.keys(), format!("{BY_HAND}{staying}"));
            assert_eq!(lent.kept.store.accounts(), [left]);
            assert!(signs_in_alone(&saved, left).await, "{left}");
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn another_host_at_the_new_address_is_refused_before_anything_is_signed_in_with() {
        let mut lent = Lent::new("lent-other-host").await;
        lent.a.fingerprint = Some("SHA256:other".into());
        lent.a.device_key.place.as_mut().unwrap().fingerprint = Some("SHA256:other".into());
        let saved = lent.saved();
        let line = lent.line_of(LENT);
        // Not even a fingerprint confirmed with the request stands in for the lender's.
        let confirmed = ConnectRequest {
            confirm_fingerprint: Some(lent.server.fingerprint.clone()),
            ..borrowing(Some(true))
        };
        for request in [borrowing(None), confirmed] {
            assert_eq!(
                sign_in_as_saved(&saved, &request).await.err(),
                Some(ConnectOutcome::LentKeyUnavailable {
                    problem: LentKeyProblem::HostKey {
                        expected: "SHA256:other".into(),
                        actual: lent.server.fingerprint.clone(),
                    }
                })
            );
        }
        assert_eq!(lent.server.connections(), 2);
        assert_eq!(lent.server.authentications(), 0);
        lent.assert_nothing_changed(&saved, &line);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_key_that_cannot_be_vouched_for_is_not_lent_and_no_host_is_spoken_to() {
        let lent = Lent::new("not-lent").await;
        let (a, b) = (&lent.a, &lent.b);
        let password = Entry {
            auth: entries::Auth::Password,
            ..a.clone()
        };
        let no_pin = Entry {
            fingerprint: None,
            ..a.clone()
        };
        let blank_pin = Entry {
            fingerprint: Some(" ".into()),
            ..a.clone()
        };
        let placed = |change: &dyn Fn(&mut KeyPlace)| {
            let mut lender = a.clone();
            change(lender.device_key.place.as_mut().unwrap());
            lender
        };
        // Whose key it is comes from its own sign-in, whatever the entry says of the user.
        let other_user = placed(&|place| place.user = "someone".into());
        let unproven = placed(&|place| place.signed_in = false);
        let unpinned_place = placed(&|place| place.fingerprint = None);
        let mut no_place = a.clone();
        no_place.device_key.place = None;
        let no_private_key = Entry {
            id: "unkept".into(),
            ..a.clone()
        };
        let own_pin = Entry {
            fingerprint: Some("SHA256:own".into()),
            ..b.clone()
        };
        let account = LentKeyProblem::Account {
            lender: "someone".into(),
            entry: "owner".into(),
        };
        let host_key = LentKeyProblem::HostKey {
            expected: lent.server.fingerprint.clone(),
            actual: "SHA256:own".into(),
        };
        let saved = lent.saved();
        let line = lent.line_of(LENT);
        for (lender, entry, problem) in [
            (None, b, LentKeyProblem::Gone),
            (Some(&password), b, LentKeyProblem::Gone),
            (Some(&no_private_key), b, LentKeyProblem::Gone),
            (Some(b), b, LentKeyProblem::Gone),
            (Some(&no_pin), b, LentKeyProblem::NotProven),
            (Some(&blank_pin), b, LentKeyProblem::NotProven),
            (Some(&unproven), b, LentKeyProblem::NotProven),
            (Some(&unpinned_place), b, LentKeyProblem::NotProven),
            (Some(&no_place), b, LentKeyProblem::NotProven),
            (Some(&other_user), b, account),
            (Some(a), &own_pin, host_key),
        ] {
            let request = borrowing(Some(true));
            let loan = Loan::asked(entry, &request, lender.cloned());
            assert_eq!(
                sign_in(&saved, entry, &request, loan.as_ref()).await.err(),
                Some(ConnectOutcome::LentKeyUnavailable { problem })
            );
        }
        assert_eq!(lent.server.connections(), 0);
        lent.assert_nothing_changed(&saved, &line);
    }

    /// A key an earlier build installed has no record of the account it signed in to: what the SSH
    /// configuration says now may be another one, and an address the owner has typed since is not a
    /// sign-in.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_key_with_no_sign_in_of_its_own_on_record_is_lent_once_it_has_signed_in() {
        let mut lent = Lent::new("lent-unproven").await;
        lent.a.device_key.place = None;
        let saved = lent.saved();
        let not_proven = Some(ConnectOutcome::LentKeyUnavailable {
            problem: LentKeyProblem::NotProven,
        });
        let refused = || async { sign_in_as_saved(&saved, &borrowing(None)).await.err() };
        assert_eq!(refused().await, not_proven);
        // Saved for another address of the same account, which is all that is known of it.
        let moved = entries::EntryInput {
            id: Some(LENT.into()),
            name: lent.a.name.clone(),
            host: "tailnet".into(),
            port: None,
            user: String::new(),
            auth: entries::Auth::Device,
            key_path: None,
            fingerprint: lent.a.fingerprint.clone(),
            octoboardd_path: None,
        };
        saved.save(moved, None).await.unwrap();
        let place = saved.list()[0].device_key.place.clone().unwrap();
        assert_eq!((place.user.as_str(), place.signed_in), ("owner", false));
        assert_eq!(refused().await, not_proven);
        assert_eq!(lent.server.connections(), 0);
        // Signed in to with the password instead, it says nothing of the key either.
        let with_password = ConnectRequest {
            secret: Some("right".into()),
            without_asking: true,
            ..quiet_request(LENT)
        };
        let by_hand = sign_in(&saved, &saved.list()[0], &with_password, None).await;
        by_hand.unwrap().session.disconnect().await;
        assert_eq!(refused().await, not_proven);
        assert!(signs_in_alone(&saved, LENT).await);
        assert!(matches!(
            refused().await,
            Some(ConnectOutcome::DeviceKeyOffered { .. })
        ));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_lender_s_changed_ssh_configuration_does_not_change_whose_key_it_is() {
        let lent = Lent::new("lent-config").await;
        let saved = lent.saved();
        let config = lent.home.0.join(".ssh/config");
        let mut text = std::fs::read_to_string(&config).unwrap();
        text = text.replace("User owner", "User someone");
        std::fs::write(&config, text).unwrap();
        // Both the lender and the new daemon would sign in as someone else now.
        let mut lender = lent.a.clone();
        (lender.host, lender.port, lender.user) = ("tailnet".into(), None, String::new());
        let loan = Loan {
            lender: Some(lender),
        };
        assert_eq!(
            loan.target(&saved, &lent.b).err(),
            Some(ConnectOutcome::LentKeyUnavailable {
                problem: LentKeyProblem::Account {
                    lender: "owner".into(),
                    entry: "someone".into(),
                }
            })
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_file_another_change_holds_is_left_as_it_is_and_the_owner_is_told_of_the_lock() {
        let lent = Lent::new("lent-locked").await;
        let saved = lent.saved();
        let line = lent.line_of(LENT);
        let lock = lent.home.0.join(".ssh/authorized_keys.octoboard-lock");
        std::fs::create_dir_all(lock.join("4711")).unwrap();
        let failed = sign_in_as_saved(&saved, &borrowing(Some(true))).await.err();
        let Some(ConnectOutcome::OwnKeyNotInstalled {
            line_left, locked, ..
        }) = failed
        else {
            panic!("{failed:?}");
        };
        assert_eq!(line_left, None);
        assert_eq!(
            locked,
            Some(HeldLock {
                folder: Some("~/.ssh/authorized_keys.octoboard-lock")
            })
        );
        assert!(lock.join("4711").is_dir());
        lent.assert_nothing_changed(&saved, &line);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_lender_s_key_the_host_took_out_is_told_apart_from_a_wrong_password() {
        let lent = Lent::new("lent-refused").await;
        let saved = lent.saved();
        std::fs::write(keys_of(&lent.home), "ssh-rsa AAAAother laptop\n").unwrap();
        assert_eq!(
            sign_in_as_saved(&saved, &borrowing(None)).await.err(),
            Some(ConnectOutcome::LentKeyUnavailable {
                problem: LentKeyProblem::Refused
            })
        );
        // Nothing about the lender changes: its own next connection finds that out.
        assert_eq!(saved.list()[0], lent.a);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_no_keeps_the_connection_until_it_drops_and_the_lent_key_is_not_used_again() {
        let lent = Lent::new("lent-declined").await;
        let saved = lent.saved();
        let line = lent.line_of(LENT);
        let reached = sign_in_as_saved(&saved, &borrowing(Some(false)))
            .await
            .unwrap();
        assert!(reached.session.run("true").await.is_ok());
        lent.assert_nothing_changed(&saved, &line);
        reached.session.disconnect().await;
        // A reconnection does not reach the host at all.
        let connections = lent.server.connections();
        assert!(matches!(reached.target.secret, Secret::Spent));
        assert!(matches!(
            ssh::connect(&reached.target).await.err(),
            Some(ConnectError::AuthFailed(_))
        ));
        assert_eq!(lent.server.connections(), connections);
        // The next connection asks for the password, as for a daemon that was lent nothing.
        let declined = saved.list().remove(1);
        assert!(declined.device_key.declined);
        assert_eq!(
            sign_in(&saved, &declined, &quiet_request("e"), None)
                .await
                .err(),
            Some(ConnectOutcome::SecretNeeded {
                kind: SecretKindName::Password
            })
        );
        // And a key lent again is asked about again, the no notwithstanding.
        assert!(matches!(
            sign_in_as_saved(&saved, &borrowing(None)).await.err(),
            Some(ConnectOutcome::DeviceKeyOffered { .. })
        ));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_key_that_could_not_be_installed_after_a_loan_ends_the_connection_and_can_be_retried()
    {
        use std::os::unix::fs::PermissionsExt;
        let lent = Lent::new("lent-blocked").await;
        let saved = lent.saved();
        let line = lent.line_of(LENT);
        let mode = |mode| {
            std::fs::set_permissions(keys_of(&lent.home), std::fs::Permissions::from_mode(mode))
                .unwrap()
        };
        mode(0o400);
        let failed = sign_in_as_saved(&saved, &borrowing(Some(true))).await.err();
        mode(0o600);
        let Some(ConnectOutcome::OwnKeyNotInstalled {
            detail,
            line_left,
            locked,
        }) = failed
        else {
            panic!("{failed:?}");
        };
        assert_eq!(locked, None);
        assert!(detail.starts_with("changing the host's authorized keys ended with"));
        assert_eq!(line_left, None);
        lent.assert_nothing_changed(&saved, &line);
        let again = sign_in_as_saved(&saved, &borrowing(Some(true)))
            .await
            .unwrap();
        again.session.disconnect().await;
        assert_eq!(saved.list()[1].auth, entries::Auth::Device);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_connection_lost_while_the_key_is_added_tells_of_the_line_that_may_have_stayed() {
        let lent = Lent::new("lent-dropped").await;
        let saved = lent.saved();
        let loan = Loan {
            lender: Some(lent.a.clone()),
        };
        let target = loan.target(&saved, &lent.b).unwrap();
        let mut reached = reach_target(target, &lent.b, &borrowing(Some(true)))
            .await
            .unwrap();
        reached.session.disconnect().await;
        tokio::time::timeout(crate::test_support::PATIENCE, reached.session.closed())
            .await
            .expect("the connection is lost");
        let ended = settle_key(&saved, &lent.b, &borrowing(Some(true)), &mut reached).await;
        let Err(ConnectOutcome::OwnKeyNotInstalled { line_left, .. }) = ended else {
            panic!("{ended:?}");
        };
        assert_eq!(
            line_left,
            Some(Box::new(LineLeft {
                mark: device_key::comment(&device_key::device_name()),
                file: "~/.ssh/authorized_keys".into(),
                host: "tailnet".into(),
                user: "owner".into(),
            }))
        );
        // The private half is gone, so whatever line stayed lets nobody in.
        assert_eq!(lent.kept.store.accounts(), [LENT]);
    }

    #[tokio::test]
    async fn a_windows_host_that_does_not_name_its_keys_file_is_not_asked_about() {
        let server = TestServer::start(Behaviour {
            shell: Shell::Cmd,
            ..Behaviour::default()
        })
        .await;
        let reached = reach(&entry(&server), &request(None), None).await.unwrap();
        // The stand-in host prints nothing for the script that asks for the file, as a host that
        // could not say would: the owner is not asked about a file that cannot be named.
        assert_eq!(
            key_offer(&reached).await,
            Err("asking the host for its authorized keys file ended with Some(0): ".to_owned())
        );
        let asked = server.commands().pop().unwrap();
        assert!(
            asked.starts_with("powershell.exe -NoProfile -NonInteractive -EncodedCommand "),
            "{asked}"
        );
        reached.session.disconnect().await;
    }

    #[tokio::test]
    async fn the_application_not_running_is_reported_with_the_reason_and_offers_no_start() {
        let server = TestServer::start(Behaviour {
            address: Some((6, Vec::new(), b"the application is not running".to_vec())),
            ..Behaviour::default()
        })
        .await;
        assert_eq!(
            outcome(&entry(&server), &request(None)).await,
            Err(ConnectOutcome::ApplicationNotRunning {
                detail: "the application is not running".into()
            })
        );
    }

    #[tokio::test]
    async fn a_windows_host_is_reached_with_the_commands_of_its_shell() {
        for shell in [Shell::Cmd, Shell::PowerShell] {
            let server = TestServer::start(Behaviour {
                shell,
                ..Behaviour::default()
            })
            .await;
            let reached = reach(&entry(&server), &request(None), None).await.unwrap();
            assert_eq!(reached.remote.shell, shell);
            let first = octoboardd::candidates(shell).remove(0);
            assert_eq!(reached.remote.path, first);
            let address = reached.remote.address_command();
            assert!(!address.starts_with("'"), "{address}");
            let listener = tunnel::bind().await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let remote = reached.remote.clone();
            let link = Arc::new(tunnel::Link::new(
                reached.target,
                reached.remote,
                reached.session,
                reached.key,
                |_| {},
            ));
            let (stop, stopped) = watch::channel(false);
            tokio::spawn(tunnel::serve(listener, link, stopped));
            let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .unwrap();
            tokio::io::AsyncWriteExt::write_all(&mut stream, b"hi")
                .await
                .unwrap();
            tokio::io::AsyncWriteExt::shutdown(&mut stream)
                .await
                .unwrap();
            let mut back = Vec::new();
            tokio::io::AsyncReadExt::read_to_end(&mut stream, &mut back)
                .await
                .unwrap();
            assert_eq!(back, b"hi");
            // The window's port carries whatever connects to it, each connection by a proxy run
            // (reading the key again once none is open), so what follows reaching the host is
            // those commands and no other, the proxy at least once.
            let commands = server.commands();
            assert_eq!(
                commands[..2],
                [octoboardd::SHELL_PROBE.to_owned(), address.clone()]
            );
            let proxy = remote.proxy_command();
            assert!(commands[2..].contains(&proxy), "{commands:?}");
            assert!(
                commands[2..]
                    .iter()
                    .all(|command| *command == proxy || *command == address),
                "{commands:?}"
            );
            let _ = stop.send(true);
        }
    }

    #[tokio::test]
    async fn a_windows_host_without_the_application_running_is_reported_as_such() {
        let server = TestServer::start(Behaviour {
            shell: Shell::Cmd,
            address: Some((3, Vec::new(), Vec::new())),
            ..Behaviour::default()
        })
        .await;
        assert_eq!(
            outcome(&entry(&server), &request(None)).await,
            Err(ConnectOutcome::ApplicationNotRunning {
                detail: String::new()
            })
        );
    }

    fn plain_entry(auth: entries::Auth) -> Entry {
        Entry {
            direct_block: None,
            direct_preferences: false,
            direct: false,
            id: "e".into(),
            name: "n".into(),
            host: "h.example".into(),
            port: Some(2222),
            user: "u".into(),
            auth,
            key_path: Some("~/.ssh/id_rsa".into()),
            fingerprint: None,
            octoboardd_path: None,
            device_key: Default::default(),
        }
    }

    fn asking(secret: Option<&str>, confirm: Option<&str>) -> ConnectRequest {
        ConnectRequest {
            secret: secret.map(str::to_owned),
            passphrase: None,
            confirm_fingerprint: confirm.map(str::to_owned),
            ..quiet_request("e")
        }
    }

    #[test]
    fn a_password_entry_signs_in_with_the_password_given_and_never_without_one() {
        let entry = plain_entry(entries::Auth::Password);
        let target = target_for(&entry, &asking(Some("pw"), None), None).unwrap();
        assert!(matches!(&target.secret, Secret::Password(pw) if pw == "pw"));
        assert_eq!(
            (target.host.as_str(), target.port, target.user.as_str()),
            ("h.example", 2222, "u")
        );
        assert_eq!(
            target_for(&entry, &asking(None, None), None).err(),
            Some(ConnectOutcome::SecretNeeded {
                kind: SecretKindName::Password
            })
        );
    }

    #[test]
    fn a_key_file_entry_signs_in_with_the_file_and_the_passphrase_given() {
        let entry = plain_entry(entries::Auth::Key);
        let given = ConnectRequest {
            passphrase: Some("phrase".into()),
            ..asking(None, None)
        };
        let target = target_for(&entry, &given, None).unwrap();
        match &target.secret {
            Secret::Key { path, passphrase } => {
                assert_eq!(path, &PathBuf::from("~/.ssh/id_rsa"));
                assert_eq!(passphrase.as_deref(), Some("phrase"));
            }
            _ => panic!("a key file entry signs in with its file"),
        }
        // The secret is a password or a pasted key's text, never a key file's passphrase.
        let target = target_for(&entry, &asking(Some("phrase"), None), None).unwrap();
        assert!(matches!(
            target.secret,
            Secret::Key {
                passphrase: None,
                ..
            }
        ));
        // An unencrypted key asks for nothing.
        let target = target_for(&entry, &asking(None, None), None).unwrap();
        assert!(matches!(
            target.secret,
            Secret::Key {
                passphrase: None,
                ..
            }
        ));
    }

    #[test]
    fn a_pasted_key_entry_asks_for_the_key_and_signs_in_with_what_was_pasted() {
        let entry = plain_entry(entries::Auth::KeyText);
        assert_eq!(
            target_for(&entry, &asking(None, None), None).err(),
            Some(ConnectOutcome::SecretNeeded {
                kind: SecretKindName::KeyText
            })
        );
        // The text the way a note may hold it: lines indented, ended as on Windows.
        let text = super::super::ssh::test_server::user_key_openssh()
            .lines()
            .map(|line| format!("   {line}\r\n"))
            .collect::<String>();
        let target = target_for(&entry, &asking(Some(&text), None), None).unwrap();
        assert!(matches!(target.secret, Secret::Pasted(_)));
        // An unencrypted key asks for no passphrase, and a pasted key is offered this device's key.
        assert_eq!(
            key_step(&entry, &request(None), &target.secret),
            KeyStep::Ask
        );
    }

    #[test]
    fn a_pasted_text_that_is_no_key_fails_without_repeating_it() {
        let entry = plain_entry(entries::Auth::KeyText);
        let text = "not a key AT ALL";
        let outcome = target_for(&entry, &asking(Some(text), None), None).err();
        match outcome {
            Some(ConnectOutcome::KeyUnreadable { detail }) => {
                assert!(!detail.contains("AT ALL"), "{detail}")
            }
            other => panic!("expected KeyUnreadable, got {other:?}"),
        }
    }

    #[test]
    fn a_pasted_key_that_has_a_passphrase_asks_for_it_and_a_wrong_one_is_unreadable() {
        let entry = plain_entry(entries::Auth::KeyText);
        assert_eq!(
            target_for(
                &entry,
                &asking(
                    Some(super::super::ssh::test_server::ENCRYPTED_USER_KEY),
                    None
                ),
                None
            )
            .err(),
            Some(ConnectOutcome::SecretNeeded {
                kind: SecretKindName::Passphrase
            })
        );
        let with = |phrase: &str| ConnectRequest {
            passphrase: Some(phrase.into()),
            ..asking(
                Some(super::super::ssh::test_server::ENCRYPTED_USER_KEY),
                None,
            )
        };
        assert!(matches!(
            target_for(&entry, &with("wrong"), None).err(),
            Some(ConnectOutcome::KeyUnreadable { .. })
        ));
        assert!(matches!(
            target_for(&entry, &with("secret phrase"), None)
                .unwrap()
                .secret,
            Secret::Pasted(_)
        ));
    }

    #[test]
    fn a_key_file_entry_with_no_path_uses_the_default_key() {
        let mut entry = plain_entry(entries::Auth::Key);
        entry.key_path = None;
        let target = target_for(&entry, &asking(None, None), None).unwrap();
        assert!(
            matches!(&target.secret, Secret::Key { path, .. } if path == &PathBuf::from("~/.ssh/id_ed25519"))
        );
    }

    #[test]
    fn an_automatic_entry_asks_for_nothing_and_offers_the_agent_and_the_key_files() {
        let entry = plain_entry(entries::Auth::Auto);
        let target = target_for(&entry, &asking(None, None), None).unwrap();
        match &target.secret {
            Secret::Auto(auto) => {
                assert_eq!(
                    auto.identity_files,
                    ssh::DEFAULT_KEY_FILES.map(PathBuf::from)
                );
            }
            _ => panic!("an automatic entry signs in with the agent and the key files"),
        }
        // It is not offered this device's key, which asks the owner for a password to install.
        for answer in [None, Some(true), Some(false)] {
            let request = ConnectRequest {
                device_key: answer,
                ..quiet_request("e")
            };
            assert_eq!(key_step(&entry, &request, &target.secret), KeyStep::Nothing);
        }
    }

    #[test]
    fn a_host_alias_is_connected_to_as_the_ssh_config_says_where_the_entry_leaves_it() {
        let home = home_with_config(
            "alias",
            "Host myserver\n  HostName 10.1.2.3\n  User deploy\n  Port 2200\n  IdentityFile ~/.ssh/work\n  IdentityAgent none\n",
        );
        let mut entry = plain_entry(entries::Auth::Auto);
        entry.host = "myserver".into();
        entry.user = String::new();
        entry.port = None;
        let target = super::target_for(&entry, &asking(None, None), None, Some(&home.0)).unwrap();
        assert_eq!(
            (target.host.as_str(), target.port, target.user.as_str()),
            ("10.1.2.3", 2200, "deploy")
        );
        match &target.secret {
            Secret::Auto(auto) => {
                assert_eq!(auto.agent, ssh::AgentSource::Off);
                // The configuration names a key file, so the default ones are not tried.
                assert_eq!(auto.identity_files, [home.0.join(".ssh/work")]);
            }
            _ => panic!("an automatic entry signs in with the agent and the key files"),
        }
        // What the entry gives wins, and the host name still is the alias's.
        entry.user = "me".into();
        entry.port = Some(22);
        let own = super::target_for(&entry, &asking(None, None), None, Some(&home.0)).unwrap();
        assert_eq!(
            (own.host.as_str(), own.port, own.user.as_str()),
            ("10.1.2.3", 22, "me")
        );
        // A key file entry with no path uses the default key of the home.
        entry.auth = entries::Auth::Key;
        entry.key_path = None;
        let keyed = super::target_for(&entry, &asking(None, None), None, Some(&home.0)).unwrap();
        assert!(
            matches!(&keyed.secret, Secret::Key { path, .. } if path == &home.0.join(".ssh/id_ed25519"))
        );
    }

    #[tokio::test]
    async fn a_host_reached_through_a_proxy_ends_the_connection_with_its_own_outcome() {
        let home = home_with_config("proxy", "Host box\n  ProxyJump bastion\n");
        let mut entry = plain_entry(entries::Auth::Auto);
        entry.host = "box".into();
        let outcome = super::reach(&entry, &asking(None, None), None, Some(&home.0))
            .await
            .err();
        match outcome {
            Some(ConnectOutcome::ConfigUnsupported { host, keyword }) => {
                assert_eq!((host.as_str(), keyword), ("box", "ProxyJump"))
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_device_key_entry_uses_its_key_and_a_password_given_replaces_it() {
        let entry = plain_entry(entries::Auth::Device);
        let key = Arc::new(device_key::generate().unwrap());
        let target = target_for(&entry, &asking(None, None), Some(key.clone())).unwrap();
        assert!(
            matches!(&target.secret, Secret::DeviceKey(used) if used.public_key() == key.public_key())
        );
        // A key removed on the host is installed again by signing in with the password.
        let target = target_for(&entry, &asking(Some("pw"), None), Some(key)).unwrap();
        assert!(matches!(target.secret, Secret::Password(_)));
        // A key lost here asks for the password.
        assert_eq!(
            target_for(&entry, &asking(None, None), None).err(),
            Some(ConnectOutcome::SecretNeeded {
                kind: SecretKindName::Password
            })
        );
    }

    #[test]
    fn a_device_key_is_offered_only_to_the_account_and_host_key_it_was_installed_for() {
        let mut entry = plain_entry(entries::Auth::Device);
        entry.fingerprint = Some("SHA256:own".into());
        entry.user = "owner".into();
        let key = Arc::new(device_key::generate().unwrap());
        let mut offered = |place: Option<(&str, &str)>| {
            entry.device_key.place = place.map(|(user, fingerprint)| KeyPlace {
                host: "old.example".into(),
                port: None,
                user: user.into(),
                fingerprint: Some(fingerprint.into()),
                signed_in: true,
            });
            target_for(&entry, &asking(None, None), Some(key.clone()))
                .is_ok_and(|target| matches!(target.secret, Secret::DeviceKey(_)))
        };
        assert!(offered(Some(("owner", "SHA256:own"))));
        assert!(!offered(Some(("other", "SHA256:own"))));
        assert!(!offered(Some(("owner", "SHA256:other"))));
        // A key an earlier build installed has no place noted yet.
        assert!(offered(None));
    }

    #[test]
    fn a_device_key_installed_after_a_pasted_key_asks_for_the_key_where_its_own_is_gone() {
        let mut entry = plain_entry(entries::Auth::Device);
        entry.device_key.previous_auth = Some(entries::Auth::KeyText);
        let key = Arc::new(device_key::generate().unwrap());
        let target = target_for(&entry, &asking(None, None), Some(key.clone())).unwrap();
        assert!(matches!(target.secret, Secret::DeviceKey(_)));
        // A key lost here asks for the private key text, not a password.
        assert_eq!(
            target_for(&entry, &asking(None, None), None).err(),
            Some(ConnectOutcome::SecretNeeded {
                kind: SecretKindName::KeyText
            })
        );
        // What is given is taken as a pasted key, with the passphrase it needs asked for.
        let text = super::super::ssh::test_server::user_key_openssh();
        let target = target_for(&entry, &asking(Some(&text), None), Some(key)).unwrap();
        assert!(matches!(target.secret, Secret::Pasted(_)));
        assert_eq!(
            key_step(&entry, &request(None), &target.secret),
            KeyStep::Ask
        );
        assert_eq!(
            target_for(
                &entry,
                &asking(
                    Some(super::super::ssh::test_server::ENCRYPTED_USER_KEY),
                    None
                ),
                None
            )
            .err(),
            Some(ConnectOutcome::SecretNeeded {
                kind: SecretKindName::Passphrase
            })
        );
        // What the host refusing the key asks for is the same.
        assert_eq!(
            secret_kind(entry.auth_without_device_key()),
            SecretKindName::KeyText
        );
        entry.device_key.previous_auth = None;
        assert_eq!(
            secret_kind(entry.auth_without_device_key()),
            SecretKindName::Password
        );
    }

    #[test]
    fn the_pinned_fingerprint_wins_over_the_one_confirmed_and_the_confirmed_one_stands_in_for_none()
    {
        let mut entry = plain_entry(entries::Auth::Password);
        let pinned = |entry: &Entry, confirm| {
            target_for(entry, &asking(Some("pw"), confirm), None)
                .unwrap()
                .pinned
        };
        assert_eq!(pinned(&entry, None), None);
        assert_eq!(pinned(&entry, Some("SHA256:c")), Some("SHA256:c".into()));
        entry.fingerprint = Some("SHA256:p".into());
        assert_eq!(pinned(&entry, Some("SHA256:c")), Some("SHA256:p".into()));
    }

    #[tokio::test]
    async fn a_failing_start_is_reported_with_what_the_host_said() {
        let server = TestServer::start(Behaviour {
            action: Some((1, b"out".to_vec(), b"  boom \n".to_vec())),
            ..Behaviour::default()
        })
        .await;
        assert_eq!(
            outcome(&entry(&server), &request(Some(Action::Start))).await,
            Err(ConnectOutcome::ActionFailed {
                action: Action::Start,
                detail: "boom".into()
            })
        );
        // Where it said nothing on stderr, what it printed is the reason.
        let server = TestServer::start(Behaviour {
            action: Some((1, b"only stdout\n".to_vec(), Vec::new())),
            ..Behaviour::default()
        })
        .await;
        assert_eq!(
            outcome(&entry(&server), &request(Some(Action::Start))).await,
            Err(ConnectOutcome::ActionFailed {
                action: Action::Start,
                detail: "only stdout".into()
            })
        );
        // Where it said nothing at all, the status is.
        let server = TestServer::start(Behaviour {
            action: Some((9, Vec::new(), Vec::new())),
            ..Behaviour::default()
        })
        .await;
        match outcome(&entry(&server), &request(Some(Action::Start))).await {
            Err(ConnectOutcome::ActionFailed {
                action: Action::Start,
                detail,
            }) => assert!(detail.contains('9'), "{detail}"),
            other => panic!("{other:?}"),
        }
    }

    #[tokio::test]
    async fn a_failed_action_s_detail_never_repeats_a_key_it_printed() {
        let key = "0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9";
        for (stdout, stderr) in [
            (
                format!("octoboardd listening on 127.0.0.1:3369 with key {key}\n"),
                String::new(),
            ),
            (
                String::new(),
                format!("cannot start: the daemon with key {key} still runs\n"),
            ),
        ] {
            let server = TestServer::start(Behaviour {
                address: Some((3, Vec::new(), b"not running".to_vec())),
                action: Some((1, stdout.clone().into_bytes(), stderr.clone().into_bytes())),
                ..Behaviour::default()
            })
            .await;
            match outcome(&entry(&server), &request(Some(Action::Start))).await {
                Err(ConnectOutcome::ActionFailed { action, detail }) => {
                    assert_eq!(action, Action::Start);
                    assert!(!detail.contains(key), "{detail}");
                    assert!(!detail.is_empty());
                }
                other => panic!("expected the start to fail, got {other:?}"),
            }
        }
    }

    #[tokio::test]
    async fn no_outcome_handed_to_a_page_repeats_the_owner_key() {
        let key = "deadbeef0123456789";
        let outcomes = [
            // A daemon of another generation.
            format!(
                "{{\"owner_key\":\"{key}\",\"generation\":{},\"daemon_version\":\"9\"}}",
                octoboardd::LOCAL_GENERATION + 1
            ),
            // An answer the application cannot read.
            format!("{{\"owner_key\":\"{key}\",\"generation\":\"x\"}}"),
            // The address a browser opens, from a daemon that does not know `--json`.
            format!("http://127.0.0.1:3369/?key={key}"),
        ];
        for printed in outcomes {
            let server = TestServer::start(Behaviour {
                address: Some((0, printed.clone().into_bytes(), Vec::new())),
                ..Behaviour::default()
            })
            .await;
            let refused = outcome(&entry(&server), &request(None))
                .await
                .expect_err("none of these opens a window");
            let handed = serde_json::to_string(&refused).unwrap();
            assert!(!handed.contains(key), "{printed} leaked into {handed}");
        }
    }

    #[test]
    fn a_window_is_pointed_at_a_new_key_by_the_key_parameter_alone() {
        assert_eq!(
            with_key("port=1&key=aa&daemon=x&remote=y&host=%7B%7D", "bb"),
            "port=1&key=bb&daemon=x&remote=y&host=%7B%7D"
        );
        // Another parameter that merely ends or starts like `key` is left as it is.
        assert_eq!(
            with_key("monkey=1&key=aa&keys=2", "bb"),
            "monkey=1&key=bb&keys=2"
        );
        assert_eq!(with_key("port=1", "bb"), "port=1");
        assert_eq!(with_key("", "bb"), "");
        assert_eq!(with_key("key=aa", "bb"), "key=bb");
    }

    #[test]
    fn the_quiet_request_gives_nothing_of_the_owner_s() {
        let quiet = quiet_request("e");
        assert!(quiet.lent_by.is_none());
        assert_eq!(quiet.id, "e");
        assert!(quiet.secret.is_none() && quiet.confirm_fingerprint.is_none());
        assert!(quiet.action.is_none() && !quiet.browser);
        // It carries no answer about this device's key, and ends with the question where the
        // owner has to be asked; a connection made at launch goes on without the key instead.
        assert!(quiet.device_key.is_none() && !quiet.without_asking);
        let restoring = restoring_request("e");
        assert!(restoring.without_asking && restoring.device_key.is_none());
        assert!(restoring.secret.is_none() && restoring.action.is_none());
    }

    #[test]
    fn the_owner_is_asked_about_the_device_key_once_and_their_answer_is_done() {
        let password = Secret::Password("pw".into());
        let key_file = Secret::Key {
            path: "/k".into(),
            passphrase: None,
        };
        let device = Secret::DeviceKey(Arc::new(device_key::generate().unwrap()));
        let pasted = Secret::Pasted(Arc::new(device_key::generate().unwrap()));
        let entry = plain_entry(entries::Auth::Password);
        let answered = |answer| ConnectRequest {
            device_key: answer,
            ..asking(Some("pw"), None)
        };
        // A sign-in with the owner's own password or a pasted key asks first.
        for secret in [&password, &pasted] {
            assert_eq!(key_step(&entry, &answered(None), secret), KeyStep::Ask);
            assert_eq!(
                key_step(&entry, &answered(Some(true)), secret),
                KeyStep::Install
            );
            assert_eq!(
                key_step(&entry, &answered(Some(false)), secret),
                KeyStep::Decline
            );
        }
        // A no is remembered: nothing is asked and nothing installed.
        let mut declined = entry.clone();
        declined.device_key.declined = true;
        assert_eq!(
            key_step(&declined, &answered(None), &password),
            KeyStep::Nothing
        );
        // A connection made at launch asks nothing, and installs nothing.
        assert_eq!(
            key_step(&entry, &restoring_request("e"), &password),
            KeyStep::Nothing
        );
        // A key file is a key the host already accepts: this device's key is never offered for it,
        // whatever the answer and whether or not a passphrase was entered.
        for answer in [None, Some(true), Some(false)] {
            assert_eq!(
                key_step(&entry, &answered(answer), &key_file),
                KeyStep::Nothing
            );
        }
        // A connection signed in with the key has it installed already, whatever it was sent.
        for answer in [None, Some(true), Some(false)] {
            assert_eq!(
                key_step(&entry, &answered(answer), &device),
                KeyStep::Nothing
            );
        }
        // A device key entry signed in to with the password, its key refused or lost, is asked
        // again like any other.
        let mut refused = plain_entry(entries::Auth::Device);
        assert_eq!(key_step(&refused, &answered(None), &password), KeyStep::Ask);
        // One whose no was noted while its key was still installed has the key taken back by the
        // next sign-in with the password, with nothing asked.
        refused.device_key.declined = true;
        assert_eq!(
            key_step(&refused, &answered(None), &password),
            KeyStep::Decline
        );
        assert_eq!(
            key_step(&refused, &answered(None), &device),
            KeyStep::Nothing
        );
    }

    #[test]
    fn a_daemon_is_found_by_its_identity_whichever_entry_connected_it() {
        // The first connection has let go of its marker and holds the daemon for a window still
        // queued to be built: a second request (a restore, the menu, the jump list) is shown that
        // window, and makes no connection of its own. No window exists anywhere here.
        let state = RemoteState::default();
        let (held, _) = live("ssh:owner@host:22", "first", 0, Via::Window);
        state.windows().insert("daemon-1".into(), held);
        // A second entry naming the same destination finds the window the first one holds the
        // connection for.
        let second = Entry {
            direct_block: None,
            direct_preferences: false,
            direct: false,
            id: "second".into(),
            name: "again".into(),
            host: "host".into(),
            port: Some(22),
            user: "owner".into(),
            auth: entries::Auth::Password,
            key_path: None,
            fingerprint: None,
            octoboardd_path: None,
            device_key: Default::default(),
        };
        assert_eq!(second.identity(), "ssh:owner@host:22");
        assert_eq!(
            shown(&state, &second, None),
            Some((Showing::Window("daemon-1".into()), None))
        );
        let elsewhere = Entry {
            host: "other".into(),
            ..second.clone()
        };
        assert_eq!(shown(&state, &elsewhere, None), None);
        // A connection held for the browser is shown in the browser again.
        let browser = RemoteState::default();
        let (held, _) = live(
            "ssh:owner@host:22",
            "e",
            0,
            Via::Browser {
                url: "http://127.0.0.1:1/".into(),
            },
        );
        browser.windows().insert("browser-e".into(), held);
        assert_eq!(
            shown(&browser, &second, None),
            Some((Showing::Browser("http://127.0.0.1:1/".into()), None))
        );
    }

    /// What `showing` finds, with the address the connection is to be made again at.
    fn shown(
        state: &RemoteState,
        entry: &Entry,
        home: Option<&Path>,
    ) -> Option<(Showing, Option<(String, u16)>)> {
        showing(state, entry, None, home).map(|(showing, moved)| {
            let address = moved.map(|moved| (moved.address.host, moved.address.port));
            (showing, address)
        })
    }

    #[test]
    fn a_connection_just_made_is_shown_only_by_one_to_the_account_and_host_key_it_verified() {
        // Another entry's window at the same address, which the new connection's entry names with the
        // user left blank and nothing pinned, as it was read before it signed in.
        let state = RemoteState::default();
        let (held, stopped) = live("ssh:@host:22", "a", 0, Via::Window);
        state.windows().insert("daemon-1".into(), held);
        let entry = Entry {
            id: "b".into(),
            ..saved_as("host", "", None)
        };
        let verified = |user: &str, fingerprint: &str| {
            let signed_in = SignedIn {
                user: user.into(),
                fingerprint: fingerprint.into(),
            };
            showing(&state, &entry, Some(&signed_in), None).map(|(showing, _)| showing)
        };
        let window = Some(Showing::Window("daemon-1".into()));
        assert_eq!(verified("owner", "SHA256:held"), window);
        // The server has another host key since, or the SSH configuration another user.
        assert_eq!(verified("owner", "SHA256:new"), None);
        assert_eq!(verified("other", "SHA256:held"), None);
        // Before any connection is made, a blank counts as a blank.
        assert_eq!(shown(&state, &entry, None), window.map(|one| (one, None)));
        assert!(!*stopped.borrow());
    }

    #[tokio::test]
    async fn a_daemon_is_found_at_the_address_its_connection_was_made_again_at_and_no_longer_at_the_old(
    ) {
        let server = TestServer::start(Behaviour::default()).await;
        let named = |id: &str, host: &str| Entry {
            id: id.into(),
            host: host.into(),
            ..entry(&server)
        };
        let reached = reach(&named("a", "127.0.0.1"), &request(None), None)
            .await
            .unwrap();
        let link = Arc::new(tunnel::Link::new(
            reached.target,
            reached.remote,
            reached.session,
            reached.key,
            |_| {},
        ));
        let state = RemoteState::default();
        let old = named("a", "127.0.0.1").identity();
        let (mut held, _) = live(&old, "a", 0, Via::Window);
        held.signed_in.as_mut().unwrap().fingerprint = server.fingerprint.clone();
        held.link = Some(link.clone());
        state.windows().insert("daemon-1".into(), held);
        let found = |id: &str, host: &str| shown(&state, &named(id, host), None).is_some();
        let (_, moved) = showing(&state, &named("a", "localhost"), None, None).unwrap();
        assert!(link.lead_to(moved.unwrap().address));
        // Up at the old address still, which is where another entry finds it.
        assert!(found("b", "127.0.0.1"));
        assert!(!found("b", "localhost"));
        server.drop_connections();
        tokio::time::timeout(crate::test_support::PATIENCE, async {
            while link.current().is_some() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("the connection dropped");
        assert!(link.session().await.is_some());
        assert!(!found("b", "127.0.0.1"));
        assert!(found("b", "localhost"));
        assert!(found("a", "localhost"));
        link.close().await;
    }

    /// The entry `e`, whose connection `live` stands for, as it is saved now.
    fn saved_as(host: &str, user: &str, fingerprint: Option<&str>) -> Entry {
        Entry {
            direct_block: None,
            direct_preferences: false,
            direct: false,
            id: "e".into(),
            name: "server".into(),
            host: host.into(),
            port: Some(22),
            user: user.into(),
            auth: entries::Auth::Device,
            key_path: None,
            fingerprint: fingerprint.map(str::to_owned),
            octoboardd_path: None,
            device_key: Default::default(),
        }
    }

    #[test]
    fn a_daemon_open_while_its_address_is_changed_is_shown_where_it_is() {
        let url = "http://127.0.0.1:1/";
        let browser = Via::Browser { url: url.into() };
        for (via, what) in [
            (Via::Window, Showing::Window("held".into())),
            (browser, Showing::Browser(url.into())),
        ] {
            let state = RemoteState::default();
            let (held, stopped) = live("ssh:owner@old:22", "e", 0, via);
            state.windows().insert("held".into(), held);
            // The pin as the owner may have pasted it.
            for pin in ["SHA256:held", "held="] {
                assert_eq!(
                    shown(&state, &saved_as("new", "owner", Some(pin)), None),
                    Some((what.clone(), Some(("new".into(), 22))))
                );
            }
            assert!(!*stopped.borrow());
        }
    }

    #[test]
    fn a_daemon_pointed_back_at_the_address_it_was_connected_at_has_its_connection_made_there_again(
    ) {
        // It may have been moved to the address in between, where it had dropped.
        let state = RemoteState::default();
        let (held, _) = live("ssh:owner@old:22", "e", 0, Via::Window);
        state.windows().insert("daemon-1".into(), held);
        assert_eq!(
            shown(&state, &saved_as("old", "owner", Some("SHA256:held")), None),
            Some((Showing::Window("daemon-1".into()), Some(("old".into(), 22))))
        );
    }

    #[test]
    fn a_saved_daemon_is_not_shown_by_another_s_connection_to_the_same_account_at_another_address()
    {
        // A's window is open. B names the same account of the same server by another address, as one
        // that was lent A's key does.
        for via in [
            Via::Window,
            Via::Browser {
                url: "http://127.0.0.1:1/".into(),
            },
        ] {
            let state = RemoteState::default();
            let (held, stopped) = live("ssh:owner@lan:22", "a", 0, via);
            state.windows().insert("held".into(), held);
            let named = |id: &str| Entry {
                id: id.into(),
                ..saved_as("tailnet", "owner", Some("SHA256:held"))
            };
            assert_eq!(shown(&state, &named("b"), None), None);
            // A itself, pointed at that address, is.
            assert!(shown(&state, &named("a"), None).is_some());
            assert!(!*stopped.borrow());
        }
    }

    #[test]
    fn a_daemon_is_not_shown_by_its_entry_s_connection_to_another_account_or_server() {
        let state = RemoteState::default();
        let (held, stopped) = live("ssh:owner@old:22", "e", 0, Via::Window);
        state.windows().insert("daemon-1".into(), held);
        for now in [
            saved_as("old", "other", Some("SHA256:held")),
            saved_as("new", "other", Some("SHA256:held")),
            saved_as("new", "owner", Some("SHA256:new")),
            saved_as("old", "owner", Some("SHA256:new")),
            // With nothing pinned there is nothing to tell the server by.
            saved_as("new", "owner", None),
        ] {
            assert_eq!(shown(&state, &now, None), None, "{now:?}");
        }
        // The connection is still held: a window of its own is opened beside it.
        assert!(!*stopped.borrow());
        assert_eq!(state.windows().len(), 1);
    }

    #[test]
    fn a_changed_address_is_compared_by_the_account_the_ssh_configuration_gives() {
        let home = home_with_config(
            "reuse",
            "Host same\n  HostName 10.0.0.2\n  Port 2200\n  User owner\n\
             Host other\n  HostName 10.0.0.2\n  User somebody\n\
             Host proxied\n  User owner\n  ProxyJump gate\n",
        );
        let state = RemoteState::default();
        let (held, _) = live("ssh:owner@old:22", "e", 0, Via::Window);
        state.windows().insert("daemon-1".into(), held);
        let alias = |host: &str| Entry {
            port: None,
            ..saved_as(host, "", Some("SHA256:held"))
        };
        assert_eq!(
            shown(&state, &alias("same"), Some(&home.0)),
            Some((
                Showing::Window("daemon-1".into()),
                Some(("10.0.0.2".into(), 2200))
            ))
        );
        assert_eq!(shown(&state, &alias("other"), Some(&home.0)), None);
        // One that cannot be connected to is told as such, by the connection made for it.
        assert_eq!(shown(&state, &alias("proxied"), Some(&home.0)), None);
    }

    #[test]
    fn the_destination_an_entry_names_comes_before_a_window_it_was_moved_away_from() {
        let state = RemoteState::default();
        for (label, identity, entry, order) in [
            ("daemon-1", "ssh:owner@old:22", "e", 5),
            ("daemon-2", "ssh:owner@older:22", "e", 1),
            ("daemon-3", "ssh:owner@new:22", "another", 0),
        ] {
            let (held, _) = live(identity, entry, order, Via::Window);
            state.windows().insert(label.into(), held);
        }
        let window = |host: &str| {
            shown(&state, &saved_as(host, "owner", Some("SHA256:held")), None)
                .map(|(showing, _)| showing)
        };
        assert_eq!(window("new"), Some(Showing::Window("daemon-3".into())));
        // Of its own at other addresses, the latest.
        assert_eq!(window("newest"), Some(Showing::Window("daemon-1".into())));
    }

    #[tokio::test]
    async fn a_second_connection_to_a_daemon_waits_for_the_one_being_made() {
        let connecting = Connecting::default();
        let first = connecting.begin("ssh:u@h:22").ok().unwrap();
        // Another daemon is not held up.
        let other = connecting.begin("ssh:u@other:22");
        assert!(other.is_ok());
        let Err(mut over) = connecting.begin("ssh:u@h:22") else {
            panic!("a second connection began while the first was being made");
        };
        assert!(!*over.borrow());
        let waiting = connecting.wait_and_begin("ssh:u@h:22");
        tokio::pin!(waiting);
        // Still waiting while the first is under way: asked once, it has not begun.
        let mut asked = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(std::future::Future::poll(waiting.as_mut(), &mut asked).is_pending());
        drop(first);
        assert!(*over.borrow_and_update());
        // Once the first is over, the second goes ahead, and holds the daemon in turn.
        let second = tokio::time::timeout(crate::test_support::PATIENCE, waiting)
            .await
            .expect("the second goes ahead once the first is over");
        assert!(connecting.begin("ssh:u@h:22").is_err());
        drop(second);
        assert!(connecting.begin("ssh:u@h:22").is_ok());
    }

    #[tokio::test]
    async fn a_host_that_stops_answering_a_command_is_unreachable_rather_than_waited_on_forever() {
        let server = TestServer::start(Behaviour {
            hang: vec!["'octoboardd' address --json".into()],
            ..Behaviour::default()
        })
        .await;
        match outcome(&entry(&server), &request(None)).await {
            Err(ConnectOutcome::Unreachable { detail }) => {
                assert!(detail.contains("did not answer"), "{detail}")
            }
            other => panic!("{other:?}"),
        }
    }
}
