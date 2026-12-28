//! `octoboardd update`: checking for a newer daemon, installing it (the channel's newest, or with
//! `--to` the release of one given version) over the one at this installation's path, and putting
//! the previous one back. The same download, checks and replacement as the daemon's own
//! (`crate::self_update`), run in this process.
//!
//! With `--json` (only with `--to`) the outcome is printed as one JSON object on standard output,
//! for the desktop application on another device to read over SSH ([`report`]); everything else
//! the command says goes to its error output then.
//!
//! A rollback first makes sure the previous build can read the database: one an update migrated
//! past what that build reads is refused, with the copy from before the migration named
//! (`crate::self_update::rollback`).
//!
//! Once the file is replaced, a daemon that runs is restarted into it as `octoboardd restart`
//! restarts it (`super::restart_check`): at once where every session can be handed over, after
//! asking where the restart would or may interrupt some and there is a terminal to ask in, and not
//! at all where there is none (or with `--no-restart`), the daemon going on running the build it
//! started as until `octoboardd restart`. The update lock (`update.lock` in the data directory)
//! keeps this command and the daemon's own update from replacing the file together; it is let go
//! before the restart.

use std::io::Write;
use std::path::Path;

use anyhow::{Context, Result};

use super::restart_check::{self, Mode, Restarted, Seen, Target};
use crate::owner_record::Owner;
use crate::platform::{fs, proc};
use crate::protocol::DaemonUpdateChannel;
use crate::self_update::check::{check, find_version, Checked, Found};
use crate::self_update::fetch::UreqFetcher;
use crate::self_update::install::{self, InstallError, Sources};
use crate::self_update::manifest::{
    install_command, install_command_for, is_newer, is_version, Release,
};
use crate::self_update::record::Files;
use crate::self_update::replace::{self, ReplaceError};
use crate::self_update::rollback::{
    previous_fits_database, previous_holder_floor, previous_version, DatabaseFit,
};
use crate::self_update::verify::release_key;
use crate::self_update::RUNNING;
use report::{not_restarted, Failure, NotRestarted, Report};

/// The exit status of `update --check` when a newer daemon is published.
const UPDATE_AVAILABLE: i32 = 10;

mod report;

/// What the command was asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Task<'a> {
    /// The channel's newest release, where it is newer.
    Install,
    /// The release of exactly this version (`--to`), which has to be newer than the running
    /// daemon.
    To(&'a str),
    Check,
    Rollback,
}

/// Says `message` on `err` and records it in `report` under `code`: the command fails.
fn refuse(
    err: &mut dyn Write,
    report: &mut Report,
    code: &'static str,
    message: String,
) -> Result<Finished> {
    writeln!(err, "{message}")?;
    report.error = Some(Failure { code, message });
    Ok(Finished::Status(1))
}

/// Optional stderr records for SSH clients. The stdout report remains the only outcome.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum UpdateEvent {
    Downloading { downloaded: u64, total: Option<u64> },
    Installing,
    Restarting,
}

impl std::fmt::Display for UpdateEvent {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("octoboard-update-v1 ")?;
        match self {
            Self::Downloading { downloaded, total } => {
                write!(f, "downloading {downloaded} {}", total.unwrap_or(0))
            }
            Self::Installing => f.write_str("installing"),
            Self::Restarting => f.write_str("restarting"),
        }
    }
}

/// What the command reaches, handed in so that a test reaches none of the real network, key or
/// installation.
pub(crate) struct Environment<'a> {
    pub sources: Sources<'a>,
    pub files: &'a Files,
    /// The installation's path, as the daemon relaunches itself from it (`launch_path`).
    pub launch: &'a Path,
    /// The database, whose schema version a rollback checks the previous build against.
    pub database: &'a Path,
    pub channel: DaemonUpdateChannel,
    /// Whether a daemon runs against this data directory: the build it runs is the one an update
    /// replaces, which may not be the build of this process.
    pub daemon_running: bool,
    pub progress: &'a dyn Fn(UpdateEvent),
    /// Restarts the daemon that runs into the build given, once the file is replaced and the lock
    /// let go, or leaves it running as it is: [`restart_check::restart_into`], or the daemon told
    /// of the update with `--no-restart`.
    pub restart: &'a dyn Fn(&Target) -> Result<(Restarted, Seen)>,
    /// Tells the daemon that runs of the file replaced under it, whatever came of the restart, so
    /// that browsers offer the restart at once where it was not made
    /// ([`restart_check::tell_daemon`]).
    pub tell: &'a dyn Fn(),
}

/// Whether this build updates itself: built with the self-update, on a host a release build is
/// published for. `update` refuses with `not_self_updating` otherwise.
pub(super) fn this_build_updates_itself() -> bool {
    cfg!(feature = "self-update") && proc::self_update_host()
}

/// Whether `octoboardd update` updates the daemon `owner` records: this build updates itself, and
/// the daemon does not follow the desktop application, which `update` refuses with
/// `follows_application`. What `address --json` says as `updates_itself`.
pub(super) fn updates(owner: &Owner) -> bool {
    this_build_updates_itself() && !follows_application(owner)
}

fn follows_application(owner: &Owner) -> bool {
    owner.follows_application == Some(true)
}

/// How a build that does not update itself is upgraded instead.
#[derive(Clone, Copy)]
enum Upgrade {
    /// With the install script: a host the script and the release archives serve.
    InstallScript,
    /// By updating the desktop application, whose copy of `octoboardd` this is.
    Application,
    /// In no way this build can name: one built by hand for a host the install script does not
    /// serve.
    Unknown,
}

impl Upgrade {
    /// The way out for the running executable.
    fn of_this_build() -> Self {
        if proc::self_update_host() {
            Self::InstallScript
        } else if proc::running_image()
            .is_ok_and(|exe| crate::platform::is_application_copy(&exe, crate::APP_NAME))
        {
            Self::Application
        } else {
            Self::Unknown
        }
    }
}

/// What `octoboardd update` says for a build that does not update itself, with the way to upgrade
/// it where there is one.
fn no_self_update(upgrade: Upgrade) -> String {
    let name = crate::APP_NAME;
    match upgrade {
        Upgrade::InstallScript => format!(
            "this build of {name} does not update itself; upgrade by hand with `{}`",
            install_command()
        ),
        Upgrade::Application => format!(
            "this build of {name} does not update itself: it comes with the {name} application, \
             which updates it together with itself; update the application instead"
        ),
        Upgrade::Unknown => format!("this build of {name} does not update itself"),
    }
}

/// Runs `task` as `octoboardd update` does, restarting the daemon that runs into what it installed
/// in `restart`'s mode, or with `None` leaving it running as it is; the exit status. With `json`,
/// the outcome is printed as a [`Report`] on standard output, and nothing else is.
pub(super) fn run(
    task: Task<'_>,
    channel: Option<DaemonUpdateChannel>,
    restart: Option<Mode>,
    json: bool,
) -> Result<i32> {
    if json {
        report::print(|report| {
            run_reported(task, channel, restart, report, &|event| {
                writeln!(std::io::stderr(), "{event}").ok();
            })
        })
    } else {
        run_reported(task, channel, restart, &mut Report::default(), &|_| {})
    }
}

/// [`run`], recording the outcome in `report`.
fn run_reported(
    task: Task<'_>,
    channel: Option<DaemonUpdateChannel>,
    restart: Option<Mode>,
    report: &mut Report,
    progress: &dyn Fn(UpdateEvent),
) -> Result<i32> {
    let err = &mut std::io::stderr();
    if !this_build_updates_itself() {
        let message = no_self_update(Upgrade::of_this_build());
        refuse(err, report, "not_self_updating", message)?;
        return Ok(1);
    }
    if crate::instance_lock::is_running()?
        && Owner::recorded().is_some_and(|owner| follows_application(&owner))
    {
        let message = format!(
            "the running {} follows the desktop application, which updates it itself; not \
             updating it",
            crate::APP_NAME
        );
        refuse(err, report, "follows_application", message)?;
        return Ok(1);
    }
    let launch = super::launch_path()?;
    let files = Files::new(&crate::paths::data_dir());
    let channel = channel
        .or_else(|| crate::store::Store::peek_daemon_update_channel(&crate::paths::db_path()))
        .unwrap_or_default();
    let key = release_key();
    let daemon_running = crate::instance_lock::is_running()?;
    let environment = Environment {
        sources: Sources {
            fetcher: &UreqFetcher::command_line(),
            key: &key,
            arch: std::env::consts::ARCH,
            is_running_image: proc::names_running_image,
            // Nothing of a daemon's stops a command line process.
            stopping: &|| false,
            probe: crate::self_update::probe::expect_version,
        },
        files: &files,
        launch: &launch,
        database: &crate::paths::db_path(),
        channel,
        daemon_running,
        progress,
        restart: &|target| match restart {
            Some(mode) => restart_check::restart_notifying(target, mode, || {
                progress(UpdateEvent::Restarting);
            }),
            None => Ok((Restarted::Left, Seen::default())),
        },
        tell: &restart_check::tell_daemon,
    };
    let (stdout, stderr) = (&mut std::io::stdout(), &mut std::io::stderr());
    perform_reported(task, &environment, stdout, stderr, report)
}

/// Runs `task` in `environment`, writing what it says to `out` and the reasons it did not do it to
/// `err`, and recording the outcome in `report`; the exit status.
pub(crate) fn perform_reported(
    task: Task<'_>,
    environment: &Environment<'_>,
    out: &mut dyn Write,
    err: &mut dyn Write,
    report: &mut Report,
) -> Result<i32> {
    if task == Task::Check {
        return check_only(environment, out, err);
    }
    let Some(lock) = take_lock(environment.files, err)? else {
        report.error = Some(Failure {
            code: "busy",
            message: busy_message(),
        });
        return Ok(1);
    };
    let finished = match task {
        Task::Install => install_newer(environment, out, err, report)?,
        Task::To(version) => install_version(environment, version, out, err, report)?,
        Task::Rollback => roll_back(environment, out, err)?,
        Task::Check => unreachable!("answered above"),
    };
    // Let go before the restart: the next daemon falls back to the build that ran, where the new
    // one does not start, only while no other process holds it (`self_update::successor`), and the
    // daemon learns of the update only once it is free.
    drop(lock);
    match finished {
        Finished::Replaced(target) => restart_after(environment, &target, out, report),
        Finished::Status(status) => Ok(status),
    }
}

/// What installing or rolling back came to.
enum Finished {
    /// The file was replaced by the build given, which a restart would start.
    Replaced(Target),
    /// Nothing to restart into; the exit status.
    Status(i32),
}

/// Restarts the daemon that runs into `target`, once the file is replaced, or says why not, then
/// tells the daemon of the replacement whatever came of it; the exit status.
fn restart_after(
    environment: &Environment<'_>,
    target: &Target,
    out: &mut dyn Write,
    report: &mut Report,
) -> Result<i32> {
    if !environment.daemon_running {
        writeln!(
            out,
            "no {} runs against this data directory, so there is nothing to restart",
            crate::APP_NAME
        )?;
        report.restart(Some(NotRestarted::because("no_daemon", &Seen::default())));
        return Ok(0);
    }
    let restarted = restart_unless_running(environment, target, out, report);
    (environment.tell)();
    restarted
}

/// [`restart_after`]'s restart: none where the daemon runs the target's version already (a
/// rollback to the build it runs, say), which it says.
fn restart_unless_running(
    environment: &Environment<'_>,
    target: &Target,
    out: &mut dyn Write,
    report: &mut Report,
) -> Result<i32> {
    let running = environment.files.read_daemon_version();
    if let Some(version) = running
        .as_deref()
        .filter(|running| target.version.as_deref() == Some(*running))
    {
        writeln!(
            out,
            "the running {} runs {version} already, so there is nothing to restart into",
            crate::APP_NAME
        )?;
        report.restart(Some(NotRestarted::because(
            "already_running",
            &Seen::default(),
        )));
        return Ok(0);
    }
    let (restarted, seen) = (environment.restart)(target)?;
    report.restart(not_restarted(restarted, &seen));
    match restarted {
        Restarted::Ran(status) => Ok(status),
        Restarted::Left => {
            writeln!(
                out,
                "the running {} goes on running {} until `octoboardd restart`, which asks first \
                 in a terminal, or `octoboardd restart --yes`, which restarts it whatever it \
                 interrupts",
                crate::APP_NAME,
                restarting_from(environment)
            )?;
            Ok(0)
        }
    }
}

/// The update lock, or `None` after saying that the daemon or another command holds it.
fn take_lock(files: &Files, err: &mut dyn Write) -> Result<Option<std::fs::File>> {
    if let Some(dir) = files.lock().parent() {
        std::fs::create_dir_all(dir).context("creating the data directory")?;
    }
    match fs::try_lock_file(&files.lock()) {
        Ok(lock) => Ok(Some(lock)),
        Err(fs::Busy::Held) => {
            writeln!(err, "{}", busy_message())?;
            Ok(None)
        }
        Err(fs::Busy::Open(cause) | fs::Busy::Lock(cause)) => {
            Err(cause).context("taking the update lock")
        }
    }
}

/// What is said where the update lock is held by another.
fn busy_message() -> String {
    format!(
        "an update is under way already (in the running {} or in another command); try again once \
         it has ended",
        crate::APP_NAME
    )
}

fn check_only(
    environment: &Environment<'_>,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> Result<i32> {
    match check(environment.sources.fetcher, environment.channel, RUNNING) {
        Ok(Checked::UpToDate) => {
            writeln!(out, "{} {RUNNING} is up to date", crate::APP_NAME)?;
            Ok(0)
        }
        Ok(Checked::Available(release)) => {
            writeln!(
                out,
                "{} {} is available (this is {RUNNING}); run `octoboardd update` to install it",
                crate::APP_NAME,
                release.version
            )?;
            Ok(UPDATE_AVAILABLE)
        }
        Err(detail) => {
            writeln!(err, "could not check for an update: {detail}")?;
            Ok(1)
        }
    }
}

fn install_newer(
    environment: &Environment<'_>,
    out: &mut dyn Write,
    err: &mut dyn Write,
    report: &mut Report,
) -> Result<Finished> {
    let release = match check(environment.sources.fetcher, environment.channel, RUNNING) {
        Ok(Checked::UpToDate) => {
            writeln!(out, "{} {RUNNING} is up to date", crate::APP_NAME)?;
            return Ok(Finished::Status(0));
        }
        Ok(Checked::Available(release)) => release,
        Err(detail) => {
            // Only `--to` prints a report, so no code is recorded for a failure of this task.
            writeln!(err, "could not check for an update: {detail}")?;
            return Ok(Finished::Status(1));
        }
    };
    install_release(environment, &release, out, err, report)
}

/// `--to`: the release of exactly `version`, refused before anything is downloaded where it is not
/// newer than the daemon that runs (or, with none running, than this build), is older than the
/// build at the path, or has no archive for this machine. Where the build at the path is that
/// version already (installed earlier and not restarted into), nothing is downloaded and the
/// daemon is restarted into it.
fn install_version(
    environment: &Environment<'_>,
    version: &str,
    out: &mut dyn Write,
    err: &mut dyn Write,
    report: &mut Report,
) -> Result<Finished> {
    let name = crate::APP_NAME;
    if !is_version(version) {
        let message = format!("`{version}` is not a version");
        return refuse(err, report, "invalid_version", message);
    }
    let daemon = environment
        .daemon_running
        .then(|| environment.files.read_daemon_version())
        .flatten();
    let running = daemon.as_deref().unwrap_or(RUNNING);
    if !is_newer(version, running) {
        let message = format!(
            "{name} {version} is not newer than {running}, the version {}; going back to an \
             older build is what `octoboardd update --rollback` does",
            if daemon.is_some() {
                "the running daemon runs"
            } else {
                "installed"
            }
        );
        return refuse(err, report, "not_newer", message);
    }
    if version == RUNNING {
        writeln!(
            out,
            "{} is {name} {version} already",
            environment.launch.display()
        )?;
        report.version = Some(version.to_owned());
        report.replaced = Some(false);
        return Ok(Finished::Replaced(Target::this_build()));
    }
    if !is_newer(version, RUNNING) {
        let message = format!(
            "the installed {name} is {RUNNING}, newer than {version}; going back to an older \
             build is what `octoboardd update --rollback` does"
        );
        return refuse(err, report, "not_newer", message);
    }
    let arch = environment.sources.arch;
    let release = match find_version(environment.sources.fetcher, version, arch) {
        Ok(Found::Release(release)) => release,
        Ok(Found::NotPublished) => {
            let message =
                format!("{name} {version} has no release for Linux on {arch}; nothing was changed");
            return refuse(err, report, "no_release", message);
        }
        Err(detail) => {
            let message = format!("could not look up {name} {version}: {detail}");
            return refuse(err, report, "lookup_failed", message);
        }
    };
    install_release(environment, &release, out, err, report)
}

/// Downloads, checks and puts `release` in place, saying what came of it.
fn install_release(
    environment: &Environment<'_>,
    release: &Release,
    out: &mut dyn Write,
    err: &mut dyn Write,
    report: &mut Report,
) -> Result<Finished> {
    let mut downloading = false;
    let mut last_percent = None;
    let installed = install::install_observed(
        &environment.sources,
        release,
        environment.launch,
        environment.files,
        &mut |progress| {
            // Said when the archive begins to come, not before: an installation that cannot be
            // replaced is refused before anything is downloaded.
            if !downloading {
                downloading = true;
                writeln!(out, "downloading {} {}", crate::APP_NAME, release.version).ok();
            }
            // One record per whole percentage point at most. A missing length stays unknown.
            let total = progress.total.unwrap_or(0);
            let percent = progress
                .downloaded
                .saturating_mul(100)
                .checked_div(total)
                .unwrap_or(0)
                .min(100);
            if last_percent != Some(percent) {
                last_percent = Some(percent);
                (environment.progress)(UpdateEvent::Downloading {
                    downloaded: progress.downloaded,
                    total: progress.total,
                });
            }
        },
        || (environment.progress)(UpdateEvent::Installing),
    );
    match installed {
        Ok(done) if done.replaced => {
            writeln!(
                out,
                "updated {} from {RUNNING} to {}; the previous build is kept as `{}`",
                done.path.display(),
                release.version,
                replace::previous_path(&done.path)
                    .unwrap_or_default()
                    .display()
            )?;
            report.version = Some(release.version.clone());
            report.replaced = Some(true);
            Ok(Finished::Replaced(Target {
                version: Some(release.version.clone()),
                holder_floor: release.holder_floor.clone(),
            }))
        }
        Ok(done) => {
            let message = format!(
                "{} is not the build this command runs any more (something else replaced it); \
                 nothing was changed",
                done.path.display()
            );
            refuse(err, report, "replaced_elsewhere", message)
        }
        Err(InstallError::NotWritable(path)) => {
            let message = format!(
                "{} cannot be replaced by this user; have the owner of its folder upgrade it \
                 with:\n  {}",
                path.display(),
                install_command_for(&path, environment.channel)
            );
            refuse(err, report, "not_writable", message)
        }
        Err(failure) => {
            let code = match failure {
                InstallError::Download(_) => "download_failed",
                InstallError::Unverified(_) => "unverified",
                InstallError::Replace(_) | InstallError::NotWritable(_) => "replace_failed",
            };
            let message = format!("the update failed: {}", failure.detail());
            refuse(err, report, code, message)
        }
    }
}

/// The version a restart would leave: the running daemon's, which `daemon.version` records at its
/// start, else this build's.
fn restarting_from(environment: &Environment<'_>) -> String {
    environment
        .daemon_running
        .then(|| environment.files.read_daemon_version())
        .flatten()
        .unwrap_or_else(|| RUNNING.to_owned())
}

fn roll_back(
    environment: &Environment<'_>,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> Result<Finished> {
    let real = match install::replaceable(environment.launch) {
        Ok(real) => real,
        Err(InstallError::NotWritable(path)) => {
            writeln!(
                err,
                "{} cannot be replaced by this user, so it cannot be rolled back",
                path.display()
            )?;
            return Ok(Finished::Status(1));
        }
        Err(failure) => {
            writeln!(err, "could not roll back: {}", failure.detail())?;
            return Ok(Finished::Status(1));
        }
    };
    match previous_fits_database(environment.files, &real, environment.database) {
        DatabaseFit::Reads => {}
        DatabaseFit::Unknown => {
            writeln!(
                out,
                "nothing records which database version the previous build reads; if it does not \
                 start after the restart, an update replaced it since and migrated the database \
                 (see the copies named `{}.pre-v<N>` beside it)",
                environment.database.display()
            )?;
        }
        DatabaseFit::TooNew {
            database,
            reads,
            backups,
        } => {
            refuse_across_schema(environment, database, reads, &backups, err)?;
            return Ok(Finished::Status(1));
        }
    }
    // Read before the swap: the record names the build kept beside the file as it stands.
    let version = previous_version(environment.files, &real);
    let holder_floor = previous_holder_floor(environment.files, &real);
    match replace::swap_with_previous(&real) {
        Ok(()) => {
            // What `update-installed.json` says was installed no longer holds for this file.
            environment.files.forget_installed().ok();
            writeln!(
                out,
                "rolled {} back to {}; the build it replaced is kept as `{}`",
                real.display(),
                version.as_deref().map_or_else(
                    || "the previous build (its version is not known)".to_owned(),
                    |version| format!("{} {version}", crate::APP_NAME)
                ),
                replace::previous_path(&real).unwrap_or_default().display()
            )?;
            Ok(Finished::Replaced(Target {
                version,
                holder_floor,
            }))
        }
        Err(
            ReplaceError::Failed(detail)
            | ReplaceError::Filling(detail)
            | ReplaceError::Refused(detail),
        ) => {
            writeln!(err, "could not roll back: {detail}")?;
            Ok(Finished::Status(1))
        }
        Err(ReplaceError::NotWritable(path)) => {
            writeln!(
                err,
                "{} cannot be replaced by this user, so it cannot be rolled back",
                path.display()
            )?;
            Ok(Finished::Status(1))
        }
    }
}

/// Says why a rollback is refused when the database is at schema version `database`, above the
/// `reads` the previous build reads, and how to go back anyway: with the daemon stopped, the
/// database moved aside and the copy from before the migration put in its place.
fn refuse_across_schema(
    environment: &Environment<'_>,
    database: i64,
    reads: i64,
    backups: &[std::path::PathBuf],
    err: &mut dyn Write,
) -> Result<()> {
    let db = environment.database.display();
    writeln!(
        err,
        "not rolling back: the database {db} is at schema version {database}, and the previous \
         build reads version {reads}, so it would not start"
    )?;
    match backups.first() {
        Some(backup) => writeln!(
            err,
            "the copy kept before the database was migrated is {}; going back to it loses what \
             changed since the update. To do so: `octoboardd stop` (with `--force` where it refuses because work is running), move {db} (and any {db}-wal \
             and {db}-shm) aside, copy that file to {db}, then run `octoboardd update --rollback` \
             again and `octoboardd start`",
            backup.display()
        )?,
        None => writeln!(
            err,
            "no copy of the database from before the migration (`{db}.pre-v{reads}`) was found"
        )?,
    }
    Ok(())
}

#[cfg(test)]
mod tests;
