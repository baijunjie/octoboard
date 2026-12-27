//! The daemon's own part of the update: the scheduled check, and the work each request starts.
//!
//! A request answers once its work has begun and the work runs on a thread of its own, announcing
//! its progress and end as the status; the claim it holds (`Claim`) is released when the thread
//! ends, or when it panics. Not on the runtime's blocking pool, whose tasks the runtime waits for
//! when it shuts down: a check or a download that waits on the network must not hold a stop or a
//! planned restart.

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Result;

use super::check::{check, find_version, Checked, Found};
use super::fetch::UreqFetcher;
use super::install::{self, InstallError, Progress, Sources};
use super::manifest::{is_newer, is_version, Release};
use super::record::Files;
use super::verify::release_key;
use super::{Claim, InstallRefusal, Setup, RUNNING};
use crate::platform::{fs, proc};
use crate::protocol::{error_code, CodedError, DaemonUpdateProgress};
use crate::state::{holders_in_service_refusal, shutting_down_refusal, AppState, RestartRefusal};
use crate::time::now_millis;

/// How long after the daemon starts the first check is made, for the login shell's environment
/// (the proxy variables the check goes through) to have been taken.
const START_DELAY: Duration = Duration::from_secs(30);

/// How often the schedule looks at the clock. Hours, not the period itself: a timer does not
/// advance while the machine sleeps, so one of six hours fires days late on a laptop.
const WAKE: Duration = Duration::from_secs(60 * 60);

/// How long after a check the next scheduled one is due, in milliseconds.
const CHECK_EVERY_MS: i64 = 6 * 60 * 60 * 1000;

/// The bytes the archive grows by between two announcements of its progress, and the shortest time
/// between two.
const PROGRESS_STEP: u64 = 256 * 1024;
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

/// Turns the update on for a daemon that can carry it out, and starts its schedule: the build has
/// the `self-update` feature, the daemon follows no application, and the host is one there is a
/// release for. Notes the version the previous run recorded, for `updated_from`. Whether it is on.
/// Called at start, in a runtime, before anything is served.
pub(crate) fn start(state: &Arc<AppState>, follows_application: bool, data_dir: &Path) -> bool {
    if !cfg!(feature = "self-update") || follows_application || !proc::self_update_host() {
        return false;
    }
    let files = Files::new(data_dir);
    state.daemon_update.enable(Setup {
        files: files.clone(),
        fetcher: Arc::new(UreqFetcher::daemon()),
        key: release_key(),
        arch: std::env::consts::ARCH.to_owned(),
        launch: std::path::PathBuf::from(&state.install_exe),
        is_running_image: proc::names_running_image,
        probe: super::probe::expect_version,
    });
    state
        .daemon_update
        .set_updated_from(files.started_as(RUNNING));
    // What a stop during a download left in `updates/`, unless another process is downloading.
    files.sweep_updates();
    tokio::spawn(scheduled(state.clone()));
    true
}

fn unavailable() -> anyhow::Error {
    CodedError::raised(
        error_code::DAEMON_UPDATE_UNAVAILABLE,
        "this daemon does not update itself",
        &[],
    )
}

fn setup_of(state: &AppState) -> Result<Arc<Setup>> {
    state.daemon_update.setup().ok_or_else(unavailable)
}

/// Whether `check_daemon_update` started a check, and the `at` of the last check that had ended
/// when it did (None for none, and when nothing started), which the end of the one started is
/// told apart by.
#[derive(Debug)]
pub(crate) struct CheckStart {
    pub started: bool,
    pub last_check_at: Option<i64>,
}

/// `check_daemon_update`: starts a check unless one or the download runs, one ended a moment ago,
/// or an update is installed, and returns once it is known whether it started, not when it ends.
pub(crate) async fn check_requested(state: &Arc<AppState>) -> Result<CheckStart> {
    let setup = setup_of(state)?;
    let state = state.daemon_state();
    let (told, start) = tokio::sync::oneshot::channel();
    // On the check's own thread all the way, the look at the disk before the claim included; the
    // reply waits only for the claim, not for the check.
    spawn_check(move || {
        forget_rolled_back(&state, &setup);
        // Read under the claim: no other check can end until this one has.
        let claim = state.daemon_update.begin_check(&state, false);
        let _ = told.send(CheckStart {
            started: claim.is_some(),
            last_check_at: claim
                .is_some()
                .then(|| state.daemon_update.last_check_at())
                .flatten(),
        });
        if let Some(claim) = claim {
            run_check(&state, &setup, claim);
        }
    });
    // A thread that could not be started, or that panicked before it answered, started nothing.
    Ok(start.await.unwrap_or(CheckStart {
        started: false,
        last_check_at: None,
    }))
}

/// Runs `check` (blocking: it reads the disk and the manifest) on a thread of its own, which the
/// runtime does not wait for at its end; see the module.
fn spawn_check(check: impl FnOnce() + Send + 'static) {
    let spawned = std::thread::Builder::new()
        .name("daemon-update-check".to_owned())
        .spawn(check);
    if let Err(err) = spawned {
        tracing::warn!(%err, "the update check could not be started");
    }
}

/// `update_daemon`: starts the download and replacement of the release the last check found, or of
/// a newer one its channel names by the time the download starts (`newest`), and returns once it
/// has started, with the `install.started_at` the status gives it. With `version` it installs
/// exactly that release instead (`octoboardd update --to`): refused before anything is taken when
/// it is not newer than this build or has no archive for this machine, and with no look at a
/// newer release.
pub(crate) async fn update_requested(
    state: &Arc<AppState>,
    version: Option<String>,
) -> Result<i64> {
    let setup = setup_of(state)?;
    state.refuse_while_shutting_down()?;
    if let Some(version) = &version {
        if !is_version(version) {
            return Err(no_release(version));
        }
        if !is_newer(version, RUNNING) {
            return Err(CodedError::raised(
                error_code::DAEMON_UPDATE_NOT_NEWER,
                format!("{version} is not newer than {RUNNING}, the running build"),
                &[],
            ));
        }
    }
    let looking = {
        let (state, setup) = (state.clone(), setup.clone());
        // Blocking: it reads files, and the lock is a file.
        tokio::task::spawn_blocking(move || {
            // The lock first: with it held, no other update is writing the record or the file.
            let lock = fs::try_lock_file(&setup.files.lock());
            if lock.is_ok() {
                // An update `octoboardd update` made while the daemon ran is learned of, so that
                // it is refused as installed rather than made again, and one it rolled back is
                // forgotten.
                forget_rolled_back(&state, &setup);
                adopt_recorded(&state, &setup);
            }
            (lock, install::replaceable(&setup.launch))
        })
        .await?
    };
    if let Some(refusal) = state.daemon_update.refusal_to_install(version.is_some()) {
        return Err(refused(refusal));
    }
    let lock = match looking.0 {
        Ok(lock) => lock,
        Err(fs::Busy::Held) => return Err(refused(InstallRefusal::Running)),
        Err(fs::Busy::Open(err) | fs::Busy::Lock(err)) => {
            return Err(anyhow::Error::new(err).context("taking the update's lock"))
        }
    };
    if let Err(InstallError::NotWritable(exe)) = looking.1 {
        let channel = state.store.daemon_update_channel().unwrap_or_default();
        // `manual` is an available update the daemon cannot install itself: a targeted install with
        // nothing on offer leaves it unset.
        if version.is_none() || state.daemon_update.has_offer() {
            state
                .daemon_update
                .record_manual(state, super::not_writable(&exe, channel));
        }
        let path = exe.to_string_lossy().into_owned();
        return Err(CodedError::raised(
            error_code::DAEMON_UPDATE_NOT_WRITABLE,
            format!("the daemon cannot replace {path}: the user it runs as may not write there"),
            &[("path", &path)],
        ));
    }
    let target = match &version {
        Some(version) => Some(release_of(&setup, version).await?),
        None => None,
    };
    // Looked at again: the stop may have begun while the lock and the executable were looked at.
    state.refuse_while_shutting_down()?;
    let daemon = state.admit_job()?;
    let (claim, release) = state
        .daemon_update
        .begin_install(state, target)
        .map_err(refused)?;
    // Read under the claim, before the work starts: the install in the status is this one.
    let started_at = state
        .daemon_update
        .status()
        .and_then(|status| status.install)
        .map_or_else(now_millis, |install| install.started_at);
    tracing::info!(version = %release.version, "updating the daemon");
    // A thread of its own, not the runtime's blocking pool, whose end the runtime waits for: a
    // download that stalls must not hold the daemon's exit. A stop that begins meanwhile keeps the
    // executable from being replaced (`Sources::stopping`).
    std::thread::spawn(move || {
        run_install(&daemon, &setup, claim, &release, version.is_some(), lock)
    });
    Ok(started_at)
}

fn no_release(version: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::DAEMON_UPDATE_NO_RELEASE,
        format!("{version} has no release for this machine"),
        &[],
    )
}

/// The release of exactly `version` for this machine, looked up on a thread of its own (see the
/// module), or the refusal of `update_daemon` for one that has none or could not be looked up.
async fn release_of(setup: &Arc<Setup>, version: &str) -> Result<Release> {
    let (told, found) = tokio::sync::oneshot::channel();
    let (setup, asked) = (setup.clone(), version.to_owned());
    spawn_check(move || {
        let _ = told.send(find_version(&*setup.fetcher, &asked, &setup.arch));
    });
    match found.await {
        Ok(Ok(Found::Release(release))) => Ok(release),
        Ok(Ok(Found::NotPublished)) => Err(no_release(version)),
        Ok(Err(detail)) => Err(CodedError::raised(
            error_code::DAEMON_UPDATE_LOOKUP_FAILED,
            format!("could not look up {version}: {detail}"),
            &[],
        )),
        Err(_) => Err(CodedError::raised(
            error_code::DAEMON_UPDATE_LOOKUP_FAILED,
            format!("could not look up {version}"),
            &[],
        )),
    }
}

/// `restart_daemon`: asks for the planned restart `octoboardd restart` makes, which hands every
/// session over to the daemon that starts from the file now at the launch path.
pub(crate) fn restart_requested(state: &Arc<AppState>) -> Result<()> {
    setup_of(state)?;
    state.refuse_while_shutting_down()?;
    // A restart under a download is refused there (`RestartRefusal::DaemonUpdateRunning`), as
    // `POST /restart` is.
    match state.request_planned_restart_unless_stopping() {
        Ok(()) => {
            tracing::info!("a planned restart was asked for to run the daemon's update");
            Ok(())
        }
        Err(refusal) => Err(restart_refused(refusal)),
    }
}

/// The error `restart_daemon` answers a refused planned restart with. Every refusal is named, so
/// that one added later has to be given its own answer here.
pub(super) fn restart_refused(refusal: RestartRefusal) -> anyhow::Error {
    match refusal {
        // A clean-up run is about to stop, and is refused as a stopping daemon is.
        RestartRefusal::StopInProgress | RestartRefusal::CleanUpRun => shutting_down_refusal(),
        RestartRefusal::HoldersInService => holders_in_service_refusal(),
        RestartRefusal::AgentUpdateRunning => {
            CodedError::raised(error_code::AGENT_UPDATE_RUNNING, refusal.message(), &[])
        }
        RestartRefusal::DaemonUpdateRunning => {
            CodedError::raised(error_code::DAEMON_UPDATE_RUNNING, refusal.message(), &[])
        }
        // A daemon that follows an application never enables the update, so this is not reached
        // through `restart_daemon`; it is that daemon's answer all the same.
        RestartRefusal::FollowsApplication => unavailable(),
    }
}

fn refused(refusal: InstallRefusal) -> anyhow::Error {
    let (code, message) = match refusal {
        InstallRefusal::Installed => (
            error_code::DAEMON_UPDATE_INSTALLED,
            "an update is installed already; restart the daemon to run it",
        ),
        InstallRefusal::Running => (
            error_code::DAEMON_UPDATE_RUNNING,
            "an update is being downloaded already",
        ),
        InstallRefusal::NothingToInstall => (
            error_code::DAEMON_UPDATE_NOTHING_TO_INSTALL,
            "no update has been found to install",
        ),
    };
    CodedError::raised(code, message, &[])
}

/// A check, under `claim`. Blocking.
fn run_check(state: &Arc<AppState>, setup: &Setup, claim: Claim) {
    if adopt_recorded(state, setup) {
        return;
    }
    // The channel changed while the manifest was read: what it says is of the old one (the claim
    // says so, `record_check`), and the manifest of the new one is read, under the same claim (the
    // automatic check that follows the change may be off, and this one would otherwise end with
    // no result). Not more than a few times, for a channel that keeps changing.
    for _ in 0..3 {
        let channel = state.store.daemon_update_channel().unwrap_or_default();
        let found = check(&*setup.fetcher, channel, RUNNING);
        let (found, manual) = match found {
            Ok(Checked::Available(release)) => {
                // An update the user would have to install by hand is shown as such from the check on.
                let manual = match install::replaceable(&setup.launch) {
                    Err(InstallError::NotWritable(exe)) => Some(super::not_writable(&exe, channel)),
                    _ => None,
                };
                (Ok(Some(release)), manual)
            }
            Ok(Checked::UpToDate) => (Ok(None), None),
            Err(detail) => (Err(detail), None),
        };
        if state.daemon_update.record_check(&claim, found, manual) {
            return;
        }
    }
}

/// The download and replacement, under `claim` and the update's `lock`, which is held until the end
/// is recorded. Blocking.
fn run_install(
    daemon: &crate::state::DaemonState,
    setup: &Setup,
    claim: Claim,
    release: &super::manifest::Release,
    targeted: bool,
    lock: std::fs::File,
) {
    let state = &**daemon;
    // A given version is installed as it is: no newer release stands in for it.
    let release = &if targeted {
        release.clone()
    } else {
        newest(state, setup, &claim, release)
    };
    let stopping = || state.stop_asked();
    let sources = Sources {
        fetcher: &*setup.fetcher,
        key: &setup.key,
        arch: &setup.arch,
        is_running_image: setup.is_running_image,
        stopping: &stopping,
        probe: setup.probe,
    };
    let mut throttle = Throttle::default();
    let outcome = install::install(
        &sources,
        release,
        &setup.launch,
        &setup.files,
        &mut |progress| {
            if throttle.due(progress.downloaded, Instant::now()) {
                let Progress { downloaded, total } = progress;
                state
                    .daemon_update
                    .record_progress(&claim, DaemonUpdateProgress { downloaded, total });
            }
        },
    );
    if let Err(failure) = &outcome {
        tracing::warn!(detail = %failure.detail(), "updating the daemon failed");
    }
    state
        .daemon_update
        .record_installed(&claim, release, outcome.map(|done| done.replaced));
    drop(lock);
}

/// The release an installation under `claim` installs in place of `offered`: the one the manifest
/// of its channel names now, where that is newer, as `offered` was found by the last check, up to
/// a scheduled period earlier, and a release may have been published since. Any other answer
/// installs `offered`: the manifest never moves back, and the download finds out for itself
/// whether the host can be reached. Blocking.
fn newest(
    state: &AppState,
    setup: &Setup,
    claim: &Claim,
    offered: &super::manifest::Release,
) -> super::manifest::Release {
    match check(&*setup.fetcher, offered.channel, RUNNING) {
        Ok(Checked::Available(found)) if found.is_newer_than(&offered.version) => {
            tracing::info!(
                offered = %offered.version,
                version = %found.version,
                "a newer release was published since the last check"
            );
            state.daemon_update.record_newer_release(claim, &found);
            found
        }
        _ => offered.clone(),
    }
}

/// Learns at once of what `octoboardd update` did to this daemon's executable meanwhile, rather
/// than at the next check: an update it installed, after which the status says installed and every
/// browser offers the restart, or a rollback, after which there is nothing to restart into. The
/// command asks `POST /restart-check` once it has replaced the file and let the update lock go,
/// which does this first. Nothing where the update is not enabled, or while the lock is held: the
/// file may be being replaced. Blocking.
pub(crate) fn learn_of_command_line_update(state: &AppState) {
    let Some(setup) = state.daemon_update.setup() else {
        return;
    };
    let Ok(_lock) = fs::try_lock_file(&setup.files.lock()) else {
        return;
    };
    forget_rolled_back(state, &setup);
    adopt_recorded(state, &setup);
}

/// Learns of an update `octoboardd update` installed over this daemon's executable: the record it
/// left names this daemon's file and a version newer than this build. Whether one was found, in
/// which case the status says installed. Blocking.
fn adopt_recorded(state: &AppState, setup: &Setup) -> bool {
    let Some(record) = setup.files.read_installed() else {
        return false;
    };
    let ours = crate::hostfs::canonical(&setup.launch)
        .ok()
        .map(|path| path.to_string_lossy().into_owned());
    if !is_newer(&record.version, RUNNING) || ours.as_deref() != Some(record.path.as_str()) {
        return false;
    }
    state
        .daemon_update
        .record_installed_elsewhere(state, record.version, record.holder_floor)
}

/// Forgets an installed update once the launch path leads to the running build again, as after
/// `octoboardd update --rollback`: there is nothing to restart into. Blocking, as a look at the
/// disk.
fn forget_rolled_back(state: &AppState, setup: &Setup) {
    if !state.daemon_update.installed() {
        return;
    }
    let back =
        crate::hostfs::canonical(&setup.launch).is_ok_and(|real| (setup.is_running_image)(&real));
    if back {
        state.daemon_update.forget_installed(state);
    }
}

/// Whether a check is due `now` (milliseconds since the epoch) when the last ended at `last`:
/// none yet, six hours have passed, or the wall clock went backwards past it.
pub(super) fn due(now: i64, last: Option<i64>) -> bool {
    match last {
        None => true,
        Some(last) => now < last || now - last >= CHECK_EVERY_MS,
    }
}

/// The schedule: a check after [`START_DELAY`], then whenever one is due at an hourly look, and at
/// once when the channel changes or the check is turned back on.
async fn scheduled(state: Arc<AppState>) {
    tokio::time::sleep(START_DELAY).await;
    let mut forced = false;
    loop {
        scheduled_check(&state, forced).await;
        forced = false;
        tokio::select! {
            () = tokio::time::sleep(WAKE) => {}
            () = state.daemon_update.again.notified() => forced = true,
        }
    }
}

/// One look of the schedule: checks if the setting is on, nothing is installed, and a check is due
/// or `forced`. The check has run when this returns.
pub(super) async fn scheduled_check(state: &Arc<AppState>, forced: bool) {
    let Some(setup) = state.daemon_update.setup() else {
        return;
    };
    let state = state.daemon_state();
    let (done, ended) = tokio::sync::oneshot::channel::<()>();
    // Blocking all the way: the look at the disk and the store's reads come before the check.
    spawn_check(move || {
        let _done = done;
        let updates = &state.daemon_update;
        forget_rolled_back(&state, &setup);
        if updates.installed() || !state.store.daemon_update_check().unwrap_or(false) {
            return;
        }
        if !forced && !due(now_millis(), updates.last_check_at()) {
            return;
        }
        if let Some(claim) = updates.begin_check(&state, forced) {
            run_check(&state, &setup, claim);
        }
    });
    // Ended, or the thread is gone: either way the check has run, or never will.
    ended.await.ok();
}

/// Tells when the progress of the archive is worth announcing: [`PROGRESS_STEP`] bytes more than
/// at the last announcement, and [`PROGRESS_EVERY`] since it.
#[derive(Default)]
pub(super) struct Throttle {
    sent: u64,
    at: Option<Instant>,
}

impl Throttle {
    pub(super) fn due(&mut self, downloaded: u64, now: Instant) -> bool {
        let far_enough = downloaded.saturating_sub(self.sent) >= PROGRESS_STEP;
        let late_enough = self
            .at
            .is_none_or(|at| now.duration_since(at) >= PROGRESS_EVERY);
        if far_enough && late_enough {
            self.sent = downloaded;
            self.at = Some(now);
            return true;
        }
        false
    }
}
