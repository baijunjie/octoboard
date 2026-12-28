//! The tests of `octoboardd update` (`super`), run against a stand-in for the release host and
//! the restart.

use std::cell::{Cell, RefCell};
use std::sync::Mutex;
use std::time::Duration;

use minisign_verify::PublicKey;
use sha2::{Digest, Sha256};

use super::*;
use crate::cli::restart_check::Decision;
use crate::coordinator::handover_check::{
    ImpactAccount, ImpactRefusal, ImpactSession, ImpactTerminal, RestartImpact, RestartVerdict,
};
use crate::self_update::fetch::{FetchError, Fetcher, Sink};
use crate::self_update::manifest::{archive_name, manifest_url, platform_key, release_asset_url};
use crate::test_support::ScratchDir;

const ARCHIVE: &[u8] =
    include_bytes!("../../../testdata/self_update/octoboardd_9.9.9_linux_x86_64.tar.gz");
const SIGNATURE: &str =
    include_str!("../../../testdata/self_update/octoboardd_9.9.9_linux_x86_64.tar.gz.sig");
const TEST_KEY: &str = include_str!("../../../testdata/self_update/test-release-key.txt");
const ARCHIVE_URL: &str = "https://downloads.example/octoboardd_9.9.9_linux_x86_64.tar.gz";

/// Serves one manifest, or the failure to, and the archive.
struct Host {
    manifest: Result<String, FetchError>,
    asked: Mutex<Vec<String>>,
    /// Whether the beta channel's manifest is the same one.
    on_beta: bool,
    /// Whether the versioned release of 9.9.9 holds the archive with its `.sha256` and `.sig`.
    release_files: bool,
    /// What the `.sig` of the versioned release answers, where not its content.
    signature_failure: Option<FetchError>,
    /// Whether fetching the archive comes with a Content-Length header.
    archive_length_known: bool,
}

/// The address of the 9.9.9 archive on its versioned release.
fn release_archive() -> String {
    release_asset_url("9.9.9", &archive_name("9.9.9", "x86_64"))
}

fn archive_sha256() -> String {
    Sha256::digest(ARCHIVE)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

impl Host {
    fn publishing(version: &str, floor: &str) -> Self {
        let entry = serde_json::json!({
            "url": ARCHIVE_URL,
            "signature": SIGNATURE.trim(),
            "sha256": archive_sha256(),
        });
        // Under this machine's key, which a check looks up, and under the architecture the
        // fixture installs for, which `--to` looks up.
        let manifest = serde_json::json!({
            "version": version,
            "holder_floor": floor,
            "platforms": { platform_key(): entry.clone(), "linux-x86_64": entry },
        });
        Self {
            manifest: Ok(manifest.to_string()),
            asked: Mutex::default(),
            on_beta: false,
            release_files: false,
            signature_failure: None,
            archive_length_known: true,
        }
    }

    /// No manifest at all; the versioned release of 9.9.9 holds its files.
    fn releasing_9_9_9() -> Self {
        Self {
            manifest: Err(FetchError::Status(404)),
            asked: Mutex::default(),
            on_beta: false,
            release_files: true,
            signature_failure: None,
            archive_length_known: true,
        }
    }

    fn fetched(&self, url: &str) -> bool {
        self.asked.lock().unwrap().iter().any(|asked| asked == url)
    }

    #[cfg(unix)]
    fn also_on_beta(mut self) -> Self {
        self.on_beta = true;
        self
    }
}

impl Fetcher for Host {
    fn get(
        &self,
        url: &str,
        _max_bytes: u64,
        _timeout: Duration,
        sink: &mut Sink<'_>,
    ) -> Result<(), FetchError> {
        self.asked.lock().unwrap().push(url.to_owned());
        let body = if url == manifest_url(DaemonUpdateChannel::Stable)
            || (self.on_beta && url == manifest_url(DaemonUpdateChannel::Beta))
        {
            self.manifest.clone()?.into_bytes()
        } else if url == ARCHIVE_URL || (self.release_files && url == release_archive()) {
            ARCHIVE.to_vec()
        } else if self.release_files && url == format!("{}.sha256", release_archive()) {
            format!(
                "{}  {}\n",
                archive_sha256(),
                archive_name("9.9.9", "x86_64")
            )
            .into_bytes()
        } else if self.release_files && url == format!("{}.sig", release_archive()) {
            if let Some(failure) = &self.signature_failure {
                return Err(failure.clone());
            }
            SIGNATURE.as_bytes().to_vec()
        } else {
            return Err(FetchError::Status(404));
        };
        let archive = url == ARCHIVE_URL || url == release_archive();
        let total = (!archive || self.archive_length_known).then_some(body.len() as u64);
        sink(&body, total).map_err(|err| FetchError::Failed(err.to_string()))
    }
}

fn is_running(_: &Path) -> bool {
    true
}

struct Fixture {
    _dir: ScratchDir,
    files: Files,
    exe: std::path::PathBuf,
    database: std::path::PathBuf,
    key: PublicKey,
    daemon_running: bool,
    /// What the stand-in for the restart answers.
    restart_answer: Restarted,
    /// What the stand-in for the restart says it saw.
    restart_seen: Seen,
    /// The build each restart was asked for, in order.
    restarts: RefCell<Vec<Target>>,
    /// Whether the update lock was free at every restart.
    lock_free_at_restart: Cell<bool>,
    /// How often the daemon was told of the replacement.
    told: Cell<usize>,
    /// Whether the update lock was free at every telling.
    lock_free_at_tell: Cell<bool>,
}

impl Fixture {
    fn new(label: &str) -> Self {
        let dir = ScratchDir::new(label);
        std::fs::create_dir_all(dir.join("data")).unwrap();
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        let exe = dir.join("bin").join("octoboardd");
        std::fs::write(&exe, b"the daemon that runs").unwrap();
        Self {
            files: Files::new(&dir.join("data")),
            database: dir.join("data").join("octoboard.db"),
            _dir: dir,
            exe,
            key: PublicKey::from_base64(TEST_KEY.trim()).unwrap(),
            daemon_running: false,
            restart_answer: Restarted::Ran(0),
            restart_seen: Seen::default(),
            restarts: RefCell::default(),
            lock_free_at_restart: Cell::new(true),
            told: Cell::new(0),
            lock_free_at_tell: Cell::new(true),
        }
    }

    fn previous(&self) -> std::path::PathBuf {
        self.exe.with_file_name("octoboardd.previous")
    }

    /// A database that says it is at schema version `version`.
    fn database_at(&self, version: i64) {
        let conn = rusqlite::Connection::open(&self.database).unwrap();
        conn.pragma_update(None, "user_version", version).unwrap();
    }

    /// The real path of the executable, which the record of an update names.
    fn real(&self) -> std::path::PathBuf {
        crate::hostfs::canonical(&self.exe).unwrap()
    }

    /// Runs `task` against `host`: the exit status, what was said and what was complained of.
    fn run(&self, task: Task<'_>, host: &Host) -> (i32, String, String) {
        self.run_on(task, host, DaemonUpdateChannel::Stable)
    }

    /// [`Fixture::run`] on `channel`. A task refused because the update lock is held is run
    /// again until it is not, within `PATIENCE`: the lock is an `flock`, held by the open file
    /// description, and a child another test spawns shares it until that child execs, so a
    /// lock the fixture's previous task let go can outlive it for a moment under the suite's
    /// load. A refused task changes nothing. A test that holds the lock itself runs
    /// [`Fixture::run_once`].
    fn run_on(
        &self,
        task: Task<'_>,
        host: &Host,
        channel: DaemonUpdateChannel,
    ) -> (i32, String, String) {
        let deadline = std::time::Instant::now() + crate::test_support::PATIENCE;
        loop {
            let ran = self.run_once(task, host, channel);
            let (status, _, err) = &ran;
            if *status != 1
                || !err.contains("under way already")
                || std::time::Instant::now() >= deadline
            {
                return ran;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Runs `task` against `host` on `channel` once, a refusal for a held lock included.
    fn run_once(
        &self,
        task: Task<'_>,
        host: &Host,
        channel: DaemonUpdateChannel,
    ) -> (i32, String, String) {
        let (status, out, err, _) = self.run_reporting(task, host, channel);
        (status, out, err)
    }

    /// Runs `--to version` against `host` once: the exit status, what was said, what was
    /// complained of, and the report `--json` would print.
    fn run_to(&self, version: &str, host: &Host) -> (i32, String, String, Report) {
        self.run_reporting(Task::To(version), host, DaemonUpdateChannel::Stable)
    }

    fn run_reporting(
        &self,
        task: Task<'_>,
        host: &Host,
        channel: DaemonUpdateChannel,
    ) -> (i32, String, String, Report) {
        self.run_with_progress(task, host, channel, &|_| {})
    }

    fn run_with_progress(
        &self,
        task: Task<'_>,
        host: &Host,
        channel: DaemonUpdateChannel,
        progress: &dyn Fn(UpdateEvent),
    ) -> (i32, String, String, Report) {
        let environment = Environment {
            sources: Sources {
                fetcher: host,
                key: &self.key,
                arch: "x86_64",
                is_running_image: is_running,
                stopping: &|| false,
                probe: |_, _| Ok(()),
            },
            files: &self.files,
            launch: &self.exe,
            database: &self.database,
            channel,
            daemon_running: self.daemon_running,
            progress,
            restart: &|target| {
                self.restarts.borrow_mut().push(target.clone());
                // The lock is an `flock` on an open file description that a child another
                // test is spawning shares until it execs, so it may outlive its release for a
                // moment under load: polled up to `PATIENCE`, returning at once when free.
                let free = crate::session::wait::wait_for(crate::test_support::PATIENCE, || {
                    fs::try_lock_file(&self.files.lock()).is_ok()
                });
                self.lock_free_at_restart
                    .set(self.lock_free_at_restart.get() && free);
                Ok((self.restart_answer, self.restart_seen.clone()))
            },
            tell: &|| {
                self.told.set(self.told.get() + 1);
                // Polled as at the restart: the daemon learns only once the lock is free.
                let free = crate::session::wait::wait_for(crate::test_support::PATIENCE, || {
                    fs::try_lock_file(&self.files.lock()).is_ok()
                });
                self.lock_free_at_tell
                    .set(self.lock_free_at_tell.get() && free);
            },
        };
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let mut report = Report::default();
        let status = perform_reported(task, &environment, &mut out, &mut err, &mut report).unwrap();
        (
            status,
            String::from_utf8(out).unwrap(),
            String::from_utf8(err).unwrap(),
            report,
        )
    }
}

#[test]
fn a_check_exits_0_up_to_date_10_for_a_newer_release_and_1_when_it_failed() {
    let fixture = Fixture::new("cli-update-check");
    let (status, out, _) = fixture.run(Task::Check, &Host::publishing(RUNNING, "0.0.0"));
    assert_eq!((status, out.contains("up to date")), (0, true), "{out}");

    let (status, out, _) = fixture.run(Task::Check, &Host::publishing("9.9.9", "0.0.0"));
    assert_eq!(status, 10);
    assert!(out.contains("9.9.9 is available"), "{out}");

    let failing = Host {
        manifest: Err(FetchError::Failed("offline".into())),
        asked: Mutex::default(),
        on_beta: false,
        release_files: false,
        signature_failure: None,
        archive_length_known: true,
    };
    let (status, out, err) = fixture.run(Task::Check, &failing);
    assert_eq!(status, 1);
    assert!(out.is_empty() && err.contains("offline"), "{err}");
    // A check replaces nothing and takes no lock.
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"the daemon that runs"
    );
    assert!(!fixture.files.lock().exists());
}

#[test]
fn the_channel_decides_which_manifest_is_looked_in() {
    let fixture = Fixture::new("cli-update-channel");
    // The host publishes a newer release on the stable line only.
    let host = Host::publishing("9.9.9", "0.0.0");
    for task in [Task::Check, Task::Install] {
        let (status, out, _) = fixture.run_on(task, &host, DaemonUpdateChannel::Beta);
        assert_eq!(status, 0, "{task:?}: nothing is published on beta");
        assert!(out.contains("up to date"), "{out}");
    }
    assert_eq!(
        host.asked.lock().unwrap().as_slice(),
        [
            manifest_url(DaemonUpdateChannel::Beta),
            manifest_url(DaemonUpdateChannel::Beta)
        ]
    );
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"the daemon that runs"
    );
    let (status, _, _) = fixture.run_on(Task::Check, &host, DaemonUpdateChannel::Stable);
    assert_eq!(status, 10);
}

#[test]
fn an_update_replaces_the_executable_and_has_nothing_to_restart_with_no_daemon() {
    let fixture = Fixture::new("cli-update-install");
    let host = Host::publishing("9.9.9", "0.0.0");
    let (status, out, err) = fixture.run(Task::Install, &host);
    assert_eq!(status, 0, "{err}");
    assert!(out.contains("to 9.9.9"), "{out}");
    assert!(out.contains("nothing to restart"), "{out}");
    assert!(fixture.restarts.borrow().is_empty());
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"#!/bin/sh\necho new daemon\n"
    );
    assert_eq!(
        std::fs::read(fixture.exe.with_file_name("octoboardd.previous")).unwrap(),
        b"the daemon that runs"
    );
    assert_eq!(fixture.files.read_installed().unwrap().version, "9.9.9");
}

/// A daemon that runs is restarted into the release installed, judged by its version and
/// holder floor, with the update lock let go first.
#[test]
fn a_running_daemon_is_restarted_into_the_release_installed() {
    let mut fixture = Fixture::new("cli-update-restart");
    fixture.daemon_running = true;
    let (status, out, err) = fixture.run(Task::Install, &Host::publishing("9.9.9", "9.0.0"));
    assert_eq!(status, 0, "{err}");
    assert!(!out.contains("not restarted"), "{out}");
    assert_eq!(
        fixture.restarts.borrow().as_slice(),
        [Target {
            version: Some("9.9.9".into()),
            holder_floor: Some("9.0.0".into()),
        }]
    );
    assert!(fixture.lock_free_at_restart.get());
}

/// A restart left for later (declined, or no terminal to ask in) is no failure: the update is
/// installed, and the daemon goes on running the version it runs.
#[test]
fn a_restart_left_for_later_says_what_the_daemon_runs_until_then() {
    let mut fixture = Fixture::new("cli-update-restart-left");
    fixture.daemon_running = true;
    fixture.restart_answer = Restarted::Left;
    fixture.files.write_daemon_version("0.0.9").unwrap();
    let (status, out, _) = fixture.run(Task::Install, &Host::publishing("9.9.9", "0.0.0"));
    assert_eq!(status, 0);
    assert!(
        out.contains("goes on running 0.0.9 until `octoboardd restart`"),
        "{out}"
    );
    assert!(out.contains("`octoboardd restart --yes`"), "{out}");
    assert!(!out.contains("update --yes"), "{out}");
    assert_eq!(fixture.files.read_installed().unwrap().version, "9.9.9");
}

/// A restart that fails or is refused fails the command, the update installed all the same.
#[test]
fn a_failed_restart_fails_the_command_and_keeps_the_update() {
    let mut fixture = Fixture::new("cli-update-restart-failed");
    fixture.daemon_running = true;
    fixture.restart_answer = Restarted::Ran(1);
    let (status, _, _) = fixture.run(Task::Install, &Host::publishing("9.9.9", "0.0.0"));
    assert_eq!(status, 1);
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"#!/bin/sh\necho new daemon\n"
    );
}

#[test]
fn an_update_that_finds_nothing_newer_changes_nothing() {
    let fixture = Fixture::new("cli-update-none");
    let host = Host::publishing(RUNNING, "0.0.0");
    let (status, out, _) = fixture.run(Task::Install, &host);
    assert_eq!(status, 0);
    assert!(out.contains("up to date"), "{out}");
    assert!(
        fixture.restarts.borrow().is_empty(),
        "nothing to restart into"
    );
    assert_eq!(
        host.asked.lock().unwrap().len(),
        1,
        "no archive was fetched"
    );
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"the daemon that runs"
    );
}

#[test]
fn an_update_is_busy_while_the_daemon_or_another_command_holds_the_lock() {
    let fixture = Fixture::new("cli-update-busy");
    let _held = fs::try_lock_file(&fixture.files.lock()).unwrap();
    let host = Host::publishing("9.9.9", "0.0.0");
    for task in [Task::Install, Task::Rollback] {
        let (status, out, err) = fixture.run_once(task, &host, DaemonUpdateChannel::Stable);
        assert_eq!(status, 1);
        assert!(out.is_empty() && err.contains("under way already"), "{err}");
    }
    assert!(host.asked.lock().unwrap().is_empty());
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"the daemon that runs"
    );
}

#[test]
fn a_failed_update_says_why_and_exits_1() {
    let fixture = Fixture::new("cli-update-unverified");
    // The SHA-256 the manifest names is not the archive's: the archive must be refused.
    let mut host = Host::publishing("9.9.9", "0.0.0");
    let mut manifest: serde_json::Value =
        serde_json::from_str(host.manifest.as_ref().unwrap()).unwrap();
    manifest["platforms"][platform_key()]["sha256"] = "0".repeat(64).into();
    host.manifest = Ok(manifest.to_string());
    let (status, out, err) = fixture.run(Task::Install, &host);
    assert_eq!(status, 1);
    assert!(out.contains("downloading"), "{out}");
    assert!(
        err.contains("the update failed") && err.contains("SHA-256"),
        "{err}"
    );
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"the daemon that runs"
    );
}

#[cfg(unix)]
#[test]
fn a_directory_the_user_may_not_write_has_the_install_script_named() {
    use std::os::unix::fs::PermissionsExt;
    // SAFETY: `geteuid` has no preconditions.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let fixture = Fixture::new("cli-update-readonly");
    let bin = fixture.exe.parent().unwrap().to_path_buf();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o555)).unwrap();
    let host = Host::publishing("9.9.9", "0.0.0");
    let (status, out, err) = fixture.run(Task::Install, &host);
    let (rollback_status, _, rollback_err) = fixture.run(Task::Rollback, &host);
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(status, 1);
    assert!(err.contains("install.sh | sh -s -- --bin-dir"), "{err}");
    assert!(
        err.contains("have the owner of its folder upgrade it with:\n  curl "),
        "{err}"
    );
    assert!(
        err.contains(&install_command_for(
            &fixture.real(),
            DaemonUpdateChannel::Stable
        )),
        "{err}"
    );
    assert!(!err.contains("--beta"), "{err}");
    assert!(!out.contains("downloading"), "{out}");
    assert_eq!(rollback_status, 1);
    assert!(
        rollback_err.contains("cannot be rolled back"),
        "{rollback_err}"
    );
    assert!(
        host.asked.lock().unwrap().len() <= 1,
        "no archive was fetched"
    );
}

#[test]
fn a_rollback_puts_the_previous_build_back_and_forgets_the_record() {
    let fixture = Fixture::new("cli-update-rollback");
    let host = Host::publishing("9.9.9", "0.0.0");
    let (status, _, _) = fixture.run(Task::Rollback, &host);
    assert_eq!(status, 1, "there is nothing to go back to before an update");

    fixture.run(Task::Install, &host);
    assert!(fixture.files.read_installed().is_some());
    let (status, out, err) = fixture.run(Task::Rollback, &host);
    assert_eq!(status, 0, "{err}");
    assert!(out.contains("nothing to restart"), "{out}");
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"the daemon that runs"
    );
    assert_eq!(
        std::fs::read(fixture.exe.with_file_name("octoboardd.previous")).unwrap(),
        b"#!/bin/sh\necho new daemon\n"
    );
    assert!(fixture.files.read_installed().is_none());
}

/// The command to run by hand names the channel the command is run for.
#[cfg(unix)]
#[test]
fn the_install_command_told_for_a_directory_the_user_may_not_write_follows_the_channel() {
    use std::os::unix::fs::PermissionsExt;
    // SAFETY: `geteuid` has no preconditions.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let fixture = Fixture::new("cli-update-readonly-beta");
    let bin = fixture.exe.parent().unwrap().to_path_buf();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o555)).unwrap();
    let host = Host::publishing("9.9.9", "0.0.0").also_on_beta();
    let (status, _, err) = fixture.run_on(Task::Install, &host, DaemonUpdateChannel::Beta);
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(status, 1);
    assert!(
        err.contains(&install_command_for(
            &fixture.real(),
            DaemonUpdateChannel::Beta
        )),
        "{err}"
    );
    assert!(err.contains(" --beta"), "{err}");
}

/// Writes the record an update leaves, as one that replaced the build the previous file keeps
/// and that read schema version `from_schema`.
fn record_update(fixture: &Fixture, from_schema: Option<i64>) {
    fixture
        .files
        .write_installed(&crate::self_update::record::Installed {
            version: "9.9.9".into(),
            holder_floor: None,
            from_version: "0.1.0".into(),
            from_schema,
            from_holder_floor: None,
            path: fixture.real().to_string_lossy().into_owned(),
        })
        .unwrap();
}

#[test]
fn an_update_records_the_schema_version_the_replaced_build_read() {
    let fixture = Fixture::new("cli-update-records-schema");
    let (status, _, err) = fixture.run(Task::Install, &Host::publishing("9.9.9", "0.0.0"));
    assert_eq!(status, 0, "{err}");
    assert_eq!(
        fixture.files.read_installed().unwrap().from_schema,
        Some(crate::store::Store::SCHEMA_VERSION)
    );
}

/// A rollback restarts a daemon that runs into the build put back, judged by the version and
/// holder floor the update recorded of it.
#[test]
fn a_rollback_restarts_into_the_build_put_back() {
    let mut fixture = Fixture::new("cli-update-rollback-restart");
    let host = Host::publishing("9.9.9", "0.0.0");
    fixture.run(Task::Install, &host);
    fixture.daemon_running = true;
    let (status, _, err) = fixture.run(Task::Rollback, &host);
    assert_eq!(status, 0, "{err}");
    assert_eq!(
        fixture.restarts.borrow().as_slice(),
        [Target {
            version: Some(env!("CARGO_PKG_VERSION").into()),
            holder_floor: Some(crate::holder::compat::FLOOR.into()),
        }]
    );
    assert!(fixture.lock_free_at_restart.get());
}

#[test]
fn a_rollback_says_which_version_it_went_back_to() {
    let fixture = Fixture::new("cli-update-rollback-version");
    let host = Host::publishing("9.9.9", "0.0.0");
    fixture.run(Task::Install, &host);
    let (status, out, err) = fixture.run(Task::Rollback, &host);
    assert_eq!(status, 0, "{err}");
    assert!(
        out.contains(&format!(
            "back to {} {}",
            crate::APP_NAME,
            env!("CARGO_PKG_VERSION")
        )),
        "{out}"
    );
}

#[test]
fn a_rollback_to_a_build_whose_version_is_not_known_says_so() {
    let fixture = Fixture::new("cli-update-rollback-version-unknown");
    // Put there by an install script: no record, and a file that cannot say what it is.
    std::fs::write(fixture.previous(), b"not something that runs").unwrap();
    let (status, out, err) = fixture.run(Task::Rollback, &Host::publishing("9.9.9", "0.0.0"));
    assert_eq!(status, 0, "{err}");
    assert!(
        out.contains("the previous build (its version is not known)"),
        "{out}"
    );
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"not something that runs"
    );
}

#[test]
fn a_rollback_is_refused_across_a_schema_change_and_names_the_copy_to_go_back_to() {
    let fixture = Fixture::new("cli-update-rollback-too-new");
    let host = Host::publishing("9.9.9", "0.0.0");
    fixture.run(Task::Install, &host);
    // The new build migrated the database past what the old one reads, keeping a copy.
    fixture.database_at(crate::store::Store::SCHEMA_VERSION + 1);
    let backup = fixture.database.with_file_name(format!(
        "octoboard.db.pre-v{}",
        crate::store::Store::SCHEMA_VERSION
    ));
    std::fs::write(&backup, b"a copy").unwrap();

    let (status, out, err) = fixture.run(Task::Rollback, &host);
    assert_eq!(status, 1);
    assert!(out.is_empty(), "{out}");
    assert!(err.starts_with("not rolling back"), "{err}");
    assert!(err.contains(&backup.display().to_string()), "{err}");
    assert!(err.contains("octoboardd stop"), "{err}");
    // Nothing was swapped or forgotten.
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"#!/bin/sh\necho new daemon\n"
    );
    assert_eq!(
        std::fs::read(fixture.previous()).unwrap(),
        b"the daemon that runs"
    );
    assert!(fixture.files.read_installed().is_some());
}

#[test]
fn a_refused_rollback_says_when_no_copy_from_before_the_migration_was_found() {
    let fixture = Fixture::new("cli-update-rollback-no-copy");
    std::fs::write(fixture.previous(), b"the daemon that runs").unwrap();
    record_update(&fixture, Some(2));
    fixture.database_at(3);
    let (status, _, err) = fixture.run(Task::Rollback, &Host::publishing("9.9.9", "0.0.0"));
    assert_eq!(status, 1);
    assert!(err.starts_with("not rolling back"), "{err}");
    assert!(err.contains("no copy of the database"), "{err}");
    assert!(!err.contains("octoboardd stop"), "{err}");
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"the daemon that runs"
    );
}

#[test]
fn the_newest_copy_from_before_the_migration_is_the_one_named() {
    let fixture = Fixture::new("cli-update-rollback-newest-copy");
    std::fs::write(fixture.previous(), b"the daemon that runs").unwrap();
    record_update(&fixture, Some(2));
    fixture.database_at(3);
    let older = fixture.database.with_file_name("octoboard.db.pre-v2");
    let newer = fixture
        .database
        .with_file_name("octoboard.db.pre-v2-1700000000");
    for (path, seconds) in [(&older, 1_000), (&newer, 2_000)] {
        std::fs::write(path, b"a copy").unwrap();
        std::fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH + Duration::from_secs(seconds))
            .unwrap();
    }
    let (_, _, err) = fixture.run(Task::Rollback, &Host::publishing("9.9.9", "0.0.0"));
    // The older copy's name is the start of the newer one's, so each is matched with the `;`
    // that ends it in the message.
    assert!(err.contains(&format!("{};", newer.display())), "{err}");
    assert!(!err.contains(&format!("{};", older.display())), "{err}");
}

#[test]
fn a_database_the_previous_build_reads_does_not_stop_a_rollback() {
    let fixture = Fixture::new("cli-update-rollback-reads");
    let host = Host::publishing("9.9.9", "0.0.0");
    fixture.run(Task::Install, &host);
    fixture.database_at(crate::store::Store::SCHEMA_VERSION);
    let (status, out, err) = fixture.run(Task::Rollback, &host);
    assert_eq!(status, 0, "{err}");
    assert!(!out.contains("nothing records"), "{out}");
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"the daemon that runs"
    );
}

/// Nothing records what the previous build reads: the rollback goes ahead, with a note of what
/// to do if the build does not start.
#[test]
fn a_rollback_that_cannot_tell_what_the_previous_build_reads_goes_ahead_with_a_note() {
    let fixture = Fixture::new("cli-update-rollback-unknown");
    std::fs::write(fixture.previous(), b"the daemon that runs").unwrap();
    fixture.database_at(99);
    let (status, out, err) = fixture.run(Task::Rollback, &Host::publishing("9.9.9", "0.0.0"));
    assert_eq!(status, 0, "{err}");
    assert!(
        out.contains("nothing records which database version"),
        "{out}"
    );
    assert!(out.contains("pre-v"), "{out}");
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"the daemon that runs"
    );
}

#[test]
fn a_rollback_with_no_database_yet_goes_ahead_without_a_note() {
    let fixture = Fixture::new("cli-update-rollback-no-database");
    std::fs::write(fixture.previous(), b"the daemon that runs").unwrap();
    let (status, out, err) = fixture.run(Task::Rollback, &Host::publishing("9.9.9", "0.0.0"));
    assert_eq!(status, 0, "{err}");
    assert!(!out.contains("nothing records"), "{out}");
}

/// The holder floor of the build replaced is recorded at the install, for a rollback to judge
/// the restart by.
#[test]
fn an_update_records_the_holder_floor_the_replaced_build_had() {
    let fixture = Fixture::new("cli-update-records-floor");
    let (status, _, err) = fixture.run(Task::Install, &Host::publishing("9.9.9", "0.0.0"));
    assert_eq!(status, 0, "{err}");
    assert_eq!(
        fixture.files.read_installed().unwrap().from_holder_floor,
        Some(crate::holder::compat::FLOOR.to_owned())
    );
}

/// A rollback judges the restart by the floor the record names, not by this build's own.
#[test]
fn a_rollback_restarts_by_the_holder_floor_the_record_names() {
    let mut fixture = Fixture::new("cli-update-rollback-recorded-floor");
    let host = Host::publishing("9.9.9", "0.0.0");
    fixture.run(Task::Install, &host);
    let mut record = fixture.files.read_installed().unwrap();
    record.from_holder_floor = Some("0.0.7".into());
    fixture.files.write_installed(&record).unwrap();
    fixture.daemon_running = true;
    let (status, _, err) = fixture.run(Task::Rollback, &host);
    assert_eq!(status, 0, "{err}");
    assert_eq!(
        fixture.restarts.borrow().as_slice(),
        [Target {
            version: Some(record.from_version),
            holder_floor: Some("0.0.7".into()),
        }]
    );
}

/// A record from before the floor was recorded, or none at all, leaves what the restart goes
/// into unknown rather than guessed.
#[test]
fn a_rollback_to_a_build_with_no_recorded_floor_or_version_restarts_into_the_unknown() {
    let mut fixture = Fixture::new("cli-update-rollback-unrecorded");
    fixture.daemon_running = true;
    std::fs::write(fixture.previous(), b"the daemon that runs").unwrap();
    record_update(&fixture, None);
    let (status, _, err) = fixture.run(Task::Rollback, &Host::publishing("9.9.9", "0.0.0"));
    assert_eq!(status, 0, "{err}");
    assert_eq!(
        fixture.restarts.borrow().as_slice(),
        [Target {
            version: Some("0.1.0".into()),
            holder_floor: None,
        }]
    );

    // Put there by an install script: no record, and a file that cannot say what it is.
    let mut fixture = Fixture::new("cli-update-rollback-no-record");
    fixture.daemon_running = true;
    std::fs::write(fixture.previous(), b"not something that runs").unwrap();
    let (status, _, err) = fixture.run(Task::Rollback, &Host::publishing("9.9.9", "0.0.0"));
    assert_eq!(status, 0, "{err}");
    assert_eq!(
        fixture.restarts.borrow().as_slice(),
        [Target {
            version: None,
            holder_floor: None,
        }]
    );
}

/// The daemon is told of what was installed whatever came of the restart, so that browsers
/// offer the restart where it was not made; with no daemon there is nobody to tell.
#[test]
fn the_daemon_is_told_of_the_update_whatever_came_of_the_restart() {
    let host = Host::publishing("9.9.9", "0.0.0");
    for answer in [Restarted::Ran(0), Restarted::Ran(1), Restarted::Left] {
        let mut fixture = Fixture::new("cli-update-told");
        fixture.daemon_running = true;
        fixture.restart_answer = answer;
        fixture.run(Task::Install, &host);
        assert_eq!(fixture.told.get(), 1, "{answer:?}");
        assert!(
            fixture.lock_free_at_tell.get(),
            "{answer:?}: the daemon was told with the update lock held"
        );
    }
    let fixture = Fixture::new("cli-update-told-none");
    fixture.run(Task::Install, &host);
    assert_eq!(fixture.told.get(), 0);
}

/// A rollback to the build the daemon runs already restarts nothing, and says why; the daemon
/// is told all the same.
#[test]
fn a_restart_into_the_version_the_daemon_runs_is_not_made() {
    let host = Host::publishing("9.9.9", "0.0.0");
    let mut fixture = Fixture::new("cli-update-rollback-same");
    fixture.run(Task::Install, &host);
    fixture.daemon_running = true;
    fixture
        .files
        .write_daemon_version(env!("CARGO_PKG_VERSION"))
        .unwrap();
    let (status, out, err) = fixture.run(Task::Rollback, &host);
    assert_eq!(status, 0, "{err}");
    assert!(
        out.contains(&format!(
            "runs {} already, so there is nothing to restart into",
            env!("CARGO_PKG_VERSION")
        )),
        "{out}"
    );
    assert!(fixture.restarts.borrow().is_empty());
    assert_eq!(fixture.told.get(), 1);
}

/// A rollback with no daemon to restart says there is none, and one left for later says what
/// the daemon runs until then.
#[test]
fn a_rollback_says_what_became_of_the_restart() {
    let host = Host::publishing("9.9.9", "0.0.0");
    let fixture = Fixture::new("cli-update-rollback-no-daemon");
    fixture.run(Task::Install, &host);
    let (status, out, _) = fixture.run(Task::Rollback, &host);
    assert_eq!(status, 0);
    assert!(out.contains("nothing to restart"), "{out}");
    assert!(fixture.restarts.borrow().is_empty());

    let mut fixture = Fixture::new("cli-update-rollback-left");
    fixture.run(Task::Install, &host);
    fixture.daemon_running = true;
    fixture.restart_answer = Restarted::Left;
    fixture.files.write_daemon_version("9.9.9").unwrap();
    let (status, out, _) = fixture.run(Task::Rollback, &host);
    assert_eq!(status, 0);
    assert!(
        out.contains("goes on running 9.9.9 until `octoboardd restart`"),
        "{out}"
    );
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"the daemon that runs"
    );
}

/// Nothing is restarted where nothing was installed or rolled back: up to date, a check that
/// failed, an archive refused, a rollback refused, or the lock held by another.
#[test]
fn nothing_is_restarted_where_nothing_was_replaced() {
    let mut fixture = Fixture::new("cli-update-no-restart");
    fixture.daemon_running = true;

    let (status, _, _) = fixture.run(Task::Install, &Host::publishing(RUNNING, "0.0.0"));
    assert_eq!(status, 0);

    let failing = Host {
        manifest: Err(FetchError::Failed("offline".into())),
        asked: Mutex::default(),
        on_beta: false,
        release_files: false,
        signature_failure: None,
        archive_length_known: true,
    };
    let (status, _, _) = fixture.run(Task::Install, &failing);
    assert_eq!(status, 1);

    let mut host = Host::publishing("9.9.9", "0.0.0");
    let mut manifest: serde_json::Value =
        serde_json::from_str(host.manifest.as_ref().unwrap()).unwrap();
    manifest["platforms"][platform_key()]["sha256"] = "0".repeat(64).into();
    host.manifest = Ok(manifest.to_string());
    let (status, _, _) = fixture.run(Task::Install, &host);
    assert_eq!(status, 1);

    // No previous build to go back to.
    let (status, _, _) = fixture.run(Task::Rollback, &Host::publishing("9.9.9", "0.0.0"));
    assert_eq!(status, 1);

    let _held = crate::test_support::lock_once_free(&fixture.files.lock());
    for task in [Task::Install, Task::Rollback] {
        let (status, _, _) = fixture.run_once(
            task,
            &Host::publishing("9.9.9", "0.0.0"),
            DaemonUpdateChannel::Stable,
        );
        assert_eq!(status, 1);
    }
    assert!(fixture.restarts.borrow().is_empty());
    assert_eq!(
        fixture.told.get(),
        0,
        "the daemon was told of a replacement that was not made"
    );
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"the daemon that runs"
    );
}

/// The restart is skipped only where the daemon is read to run the target's version already;
/// another version, or one that cannot be read, is restarted into as usual, and what the
/// restart says is the command's status.
#[test]
fn the_restart_is_skipped_only_for_the_version_the_daemon_is_read_to_run() {
    let host = Host::publishing("9.9.9", "0.0.0");
    // Runs the target's version already: nothing to restart into, said, and told all the same.
    let mut fixture = Fixture::new("cli-update-same-version");
    fixture.daemon_running = true;
    fixture.restart_answer = Restarted::Ran(1);
    fixture.files.write_daemon_version("9.9.9").unwrap();
    let (status, out, err) = fixture.run(Task::Install, &host);
    assert_eq!(status, 0, "{err}");
    assert!(
        out.contains("runs 9.9.9 already, so there is nothing to restart into"),
        "{out}"
    );
    assert!(fixture.restarts.borrow().is_empty());
    assert_eq!(fixture.told.get(), 1);
    assert!(fixture.lock_free_at_tell.get());
    assert_eq!(fixture.files.read_installed().unwrap().version, "9.9.9");

    // Another version.
    let mut fixture = Fixture::new("cli-update-other-version");
    fixture.daemon_running = true;
    fixture.files.write_daemon_version("0.0.9").unwrap();
    let (status, out, _) = fixture.run(Task::Install, &host);
    assert_eq!(status, 0);
    assert!(!out.contains("already"), "{out}");
    assert_eq!(fixture.restarts.borrow().len(), 1);

    // Not readable: the file is there but does not read as a version.
    let mut fixture = Fixture::new("cli-update-unreadable-version");
    fixture.daemon_running = true;
    fixture.files.write_daemon_version("not a version").unwrap();
    let (status, out, _) = fixture.run(Task::Install, &host);
    assert_eq!(status, 0);
    assert!(!out.contains("already"), "{out}");
    assert_eq!(fixture.restarts.borrow().len(), 1);
}

/// A rollback refused across a schema change replaces nothing, so restarts nothing.
#[test]
fn a_rollback_refused_across_a_schema_change_restarts_nothing() {
    let mut fixture = Fixture::new("cli-update-rollback-refused-no-restart");
    let host = Host::publishing("9.9.9", "0.0.0");
    fixture.run(Task::Install, &host);
    fixture.database_at(crate::store::Store::SCHEMA_VERSION + 1);
    fixture.daemon_running = true;
    let (status, _, _) = fixture.run(Task::Rollback, &host);
    assert_eq!(status, 1);
    assert!(fixture.restarts.borrow().is_empty());
}

/// The restart's own status is the command's, whatever it is: the update stays installed.
#[test]
fn the_status_of_the_restart_is_the_status_of_the_command() {
    for status in [0, 1, 2] {
        let mut fixture = Fixture::new("cli-update-restart-status");
        fixture.daemon_running = true;
        fixture.restart_answer = Restarted::Ran(status);
        let (got, _, _) = fixture.run(Task::Install, &Host::publishing("9.9.9", "0.0.0"));
        assert_eq!(got, status);
        assert_eq!(fixture.files.read_installed().unwrap().version, "9.9.9");
    }
}

/// A build that does not update itself names the install script only where the script serves the
/// host, sends the desktop application's copy to the application's own update, and otherwise
/// names no way out.
#[test]
fn the_refusal_names_the_way_to_upgrade_this_build() {
    let script = no_self_update(Upgrade::InstallScript);
    assert!(script.contains(&install_command()), "{script}");

    let application = no_self_update(Upgrade::Application);
    assert!(
        application.contains("update the application"),
        "{application}"
    );
    assert!(!application.contains(&install_command()), "{application}");

    let unknown = no_self_update(Upgrade::Unknown);
    assert!(!unknown.contains(&install_command()), "{unknown}");
    assert!(!unknown.contains("application"), "{unknown}");

    for message in [script, application, unknown] {
        assert!(message.contains("does not update itself"), "{message}");
    }
}

/// `--to` installs exactly the version given from its versioned release, where no manifest
/// names it, with its holder floor unknown.
#[test]
fn a_given_version_is_installed_from_its_own_release() {
    let mut fixture = Fixture::new("cli-update-to");
    fixture.daemon_running = true;
    fixture.files.write_daemon_version("0.0.9").unwrap();
    let host = Host::releasing_9_9_9();
    let (status, out, err, report) = fixture.run_to("9.9.9", &host);
    assert_eq!(status, 0, "{err}");
    assert!(out.contains("to 9.9.9"), "{out}");
    assert!(host.fetched(&release_archive()));
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"#!/bin/sh\necho new daemon\n"
    );
    assert_eq!(fixture.files.read_installed().unwrap().version, "9.9.9");
    assert_eq!(
        fixture.restarts.borrow().as_slice(),
        [Target {
            version: Some("9.9.9".into()),
            holder_floor: None,
        }]
    );
    assert_eq!(
        report,
        Report {
            version: Some("9.9.9".into()),
            replaced: Some(true),
            restarted: Some(true),
            ..Report::default()
        }
    );
}

#[test]
fn an_update_reports_archive_bytes_and_then_installation() {
    for archive_length_known in [true, false] {
        let fixture = Fixture::new("cli-update-progress");
        let host = Host {
            archive_length_known,
            ..Host::releasing_9_9_9()
        };
        let events = RefCell::new(Vec::new());
        let (status, _, err, report) = fixture.run_with_progress(
            Task::To("9.9.9"),
            &host,
            DaemonUpdateChannel::Stable,
            &|event| events.borrow_mut().push(event),
        );
        assert_eq!(status, 0, "{err}");
        let downloaded = ARCHIVE.len() as u64;
        let events = events.into_inner();
        assert_eq!(
            events,
            [
                UpdateEvent::Downloading {
                    downloaded,
                    total: archive_length_known.then_some(downloaded),
                },
                UpdateEvent::Installing,
            ],
        );
        let total = if archive_length_known { downloaded } else { 0 };
        assert_eq!(
            events.iter().map(ToString::to_string).collect::<Vec<_>>(),
            [
                format!("octoboard-update-v1 downloading {downloaded} {total}"),
                "octoboard-update-v1 installing".to_owned(),
            ]
        );
        let json = serde_json::to_value(report).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "version": "9.9.9",
                "replaced": true,
                "restarted": false,
                "not_restarted": {
                    "reason": "no_daemon",
                    "sessions": [],
                    "shell_terminals": [],
                    "unreached_shell_terminals": 0,
                },
            }),
        );
    }
}

/// A channel manifest that names the version given is used, with the holder floor it names.
#[test]
fn a_given_version_a_manifest_names_takes_its_holder_floor() {
    let mut fixture = Fixture::new("cli-update-to-manifest");
    fixture.daemon_running = true;
    fixture.files.write_daemon_version("0.0.9").unwrap();
    let host = Host::publishing("9.9.9", "9.0.0");
    let (status, _, err, report) = fixture.run_to("9.9.9", &host);
    assert_eq!(status, 0, "{err}");
    assert!(!host.fetched(&release_archive()));
    assert_eq!(
        fixture.restarts.borrow().as_slice(),
        [Target {
            version: Some("9.9.9".into()),
            holder_floor: Some("9.0.0".into()),
        }]
    );
    assert_eq!(report.version.as_deref(), Some("9.9.9"));
}

/// A manifest naming another version does not stand in for the one given.
#[test]
fn a_manifest_of_another_version_does_not_stand_in() {
    let fixture = Fixture::new("cli-update-to-other-manifest");
    let host = Host::publishing("9.9.10", "0.0.0");
    let (status, _, err, report) = fixture.run_to("9.9.9", &host);
    assert_eq!(status, 1);
    assert!(err.contains("has no release for Linux on x86_64"), "{err}");
    assert_eq!(report.error.unwrap().code, "no_release");
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"the daemon that runs"
    );
}

/// A version with no archive for this machine is refused before anything is downloaded.
#[test]
fn a_given_version_without_an_archive_is_refused_as_no_release() {
    let fixture = Fixture::new("cli-update-to-none");
    let host = Host {
        release_files: false,
        ..Host::releasing_9_9_9()
    };
    let (status, out, _, report) = fixture.run_to("9.9.9", &host);
    assert_eq!(status, 1);
    assert!(!out.contains("downloading"), "{out}");
    assert_eq!(report.error.as_ref().unwrap().code, "no_release");
    assert_eq!(report.version, None);
    assert!(!host.fetched(&release_archive()));
    assert!(fixture.restarts.borrow().is_empty());
    assert_eq!(fixture.told.get(), 0);
}

/// A release file that cannot be read for another reason than its absence is a failed lookup,
/// not a version without a release.
#[test]
fn a_release_file_that_cannot_be_read_fails_the_lookup() {
    let fixture = Fixture::new("cli-update-to-lookup-failed");
    let host = Host {
        signature_failure: Some(FetchError::Failed("offline".into())),
        ..Host::releasing_9_9_9()
    };
    let (status, _, err, report) = fixture.run_to("9.9.9", &host);
    assert_eq!(status, 1);
    assert!(err.contains("offline"), "{err}");
    assert_eq!(report.error.unwrap().code, "lookup_failed");
    assert!(!host.fetched(&release_archive()));
}

/// The archive of a given version is checked as any update's is.
#[test]
fn the_archive_of_a_given_version_is_verified() {
    let fixture = Fixture::new("cli-update-to-unverified");
    let mut host = Host::publishing("9.9.9", "0.0.0");
    let mut manifest: serde_json::Value =
        serde_json::from_str(host.manifest.as_ref().unwrap()).unwrap();
    manifest["platforms"]["linux-x86_64"]["sha256"] = "0".repeat(64).into();
    host.manifest = Ok(manifest.to_string());
    let (status, _, _, report) = fixture.run_to("9.9.9", &host);
    assert_eq!(status, 1);
    assert_eq!(report.error.unwrap().code, "unverified");
    assert_eq!(report.version, None);
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"the daemon that runs"
    );
}

/// A version not newer than the daemon that runs, or than this build where none runs, or
/// older than the build at the path, is refused before anything is looked up.
#[test]
fn a_given_version_that_is_not_newer_is_refused() {
    let host = Host::releasing_9_9_9();
    let fixture = Fixture::new("cli-update-to-not-newer");
    let (status, _, err, report) = fixture.run_to(RUNNING, &host);
    assert_eq!(status, 1);
    assert!(err.contains("is not newer than"), "{err}");
    assert!(err.contains("--rollback"), "{err}");
    assert_eq!(report.error.unwrap().code, "not_newer");

    let mut fixture = Fixture::new("cli-update-to-not-newer-daemon");
    fixture.daemon_running = true;
    fixture.files.write_daemon_version("9.9.9").unwrap();
    let (status, _, _, report) = fixture.run_to("9.9.9", &host);
    assert_eq!(status, 1);
    assert_eq!(report.error.unwrap().code, "not_newer");

    // Newer than the daemon, older than the build at the path.
    let mut fixture = Fixture::new("cli-update-to-older-than-installed");
    fixture.daemon_running = true;
    fixture.files.write_daemon_version("0.0.1").unwrap();
    let (status, _, err, report) = fixture.run_to("0.0.2", &host);
    assert_eq!(status, 1);
    assert!(err.contains(&format!("the installed {} is {RUNNING}", crate::APP_NAME)));
    assert_eq!(report.error.unwrap().code, "not_newer");

    assert!(host.asked.lock().unwrap().is_empty());
    assert!(fixture.restarts.borrow().is_empty());
}

#[test]
fn a_given_version_that_is_no_version_is_refused() {
    let fixture = Fixture::new("cli-update-to-invalid");
    let host = Host::releasing_9_9_9();
    for version in ["../9.9.9", "nine", "9.9"] {
        let (status, _, _, report) = fixture.run_to(version, &host);
        assert_eq!(status, 1, "{version}");
        assert_eq!(report.error.unwrap().code, "invalid_version", "{version}");
    }
    assert!(host.asked.lock().unwrap().is_empty());
}

/// The build at the path that is the version given already, which the daemon does not run yet
/// (installed earlier without a restart), is restarted into without a download.
#[test]
fn a_given_version_installed_already_is_restarted_into() {
    let mut fixture = Fixture::new("cli-update-to-installed");
    fixture.daemon_running = true;
    fixture.files.write_daemon_version("0.0.1").unwrap();
    let host = Host::releasing_9_9_9();
    let (status, _, err, report) = fixture.run_to(RUNNING, &host);
    assert_eq!(status, 0, "{err}");
    assert!(host.asked.lock().unwrap().is_empty());
    assert_eq!(fixture.restarts.borrow().as_slice(), [Target::this_build()]);
    assert_eq!(
        report,
        Report {
            version: Some(RUNNING.into()),
            replaced: Some(false),
            restarted: Some(true),
            ..Report::default()
        }
    );
    assert_eq!(
        std::fs::read(&fixture.exe).unwrap(),
        b"the daemon that runs"
    );
}

#[test]
fn a_given_version_is_busy_while_another_holds_the_lock() {
    let fixture = Fixture::new("cli-update-to-busy");
    let _held = fs::try_lock_file(&fixture.files.lock()).unwrap();
    let (status, _, _, report) = fixture.run_to("9.9.9", &Host::releasing_9_9_9());
    assert_eq!(status, 1);
    assert_eq!(report.error.unwrap().code, "busy");
}

fn interrupting(verdict: RestartVerdict) -> RestartImpact {
    RestartImpact {
        verdict,
        known: verdict != RestartVerdict::MayInterrupt,
        sessions: vec![ImpactSession {
            id: "s1".into(),
            title: "Fixing the build".into(),
            status: "working".into(),
            agent: "claude".into(),
            account: Some(ImpactAccount {
                name: "Work".into(),
                path: false,
            }),
        }],
        shell_terminals: vec![ImpactTerminal {
            id: "t1".into(),
            title: "make".into(),
        }],
        unreached_shell_terminals: 1,
        refusal: None,
    }
}

/// The report says why the restart was not made, with what it would interrupt, from what the
/// restart saw and came to.
#[test]
fn the_report_says_why_the_daemon_was_not_restarted() {
    let refusal = ImpactRefusal {
        reason: "agent_update_running".into(),
        message: "an agent is being updated".into(),
    };
    let refused = RestartImpact {
        refusal: Some(refusal.clone()),
        ..interrupting(RestartVerdict::Interrupts)
    };
    let cases = [
        (
            Restarted::Left,
            Some(Decision::Leave),
            Some(interrupting(RestartVerdict::Interrupts)),
            0,
            "would_interrupt",
        ),
        (
            Restarted::Left,
            Some(Decision::Leave),
            Some(interrupting(RestartVerdict::MayInterrupt)),
            0,
            "may_interrupt",
        ),
        // A daemon that cannot say what the restart interrupts.
        (
            Restarted::Left,
            Some(Decision::Leave),
            None,
            0,
            "may_interrupt",
        ),
        (
            Restarted::Ran(1),
            Some(Decision::Refused),
            Some(refused),
            1,
            "refused",
        ),
        (
            Restarted::Ran(1),
            Some(Decision::Restart),
            None,
            1,
            "failed",
        ),
        (Restarted::Left, None, None, 0, "not_requested"),
    ];
    for (answer, decision, impact, expected_status, reason) in cases {
        let mut fixture = Fixture::new("cli-update-to-not-restarted");
        fixture.daemon_running = true;
        fixture.files.write_daemon_version("0.0.9").unwrap();
        fixture.restart_answer = answer;
        fixture.restart_seen = Seen {
            impact: impact.clone(),
            decision,
        };
        let (status, _, _, report) = fixture.run_to("9.9.9", &Host::releasing_9_9_9());
        assert_eq!(status, expected_status, "{reason}");
        assert_eq!(report.version.as_deref(), Some("9.9.9"), "{reason}");
        assert_eq!(report.restarted, Some(false), "{reason}");
        let not_restarted = report.not_restarted.unwrap();
        assert_eq!(not_restarted.reason, reason);
        assert_eq!(
            not_restarted.sessions.len(),
            impact.as_ref().map_or(0, |impact| impact.sessions.len()),
            "{reason}"
        );
        if reason == "refused" {
            assert_eq!(not_restarted.refusal.as_ref(), Some(&refusal));
        }
    }

    // No daemon, or one that runs the version already.
    let fixture = Fixture::new("cli-update-to-no-daemon");
    let (_, _, _, report) = fixture.run_to("9.9.9", &Host::releasing_9_9_9());
    assert_eq!(report.not_restarted.unwrap().reason, "no_daemon");
}

/// The report as a program reads it: only the fields that apply, and the lists of what the
/// restart would interrupt as the daemon gave them.
#[test]
fn the_report_reads_as_the_documented_json() {
    let failed = Report {
        error: Some(Failure {
            code: "no_release",
            message: "no".into(),
        }),
        ..Report::default()
    };
    assert_eq!(
        serde_json::to_value(&failed).unwrap(),
        serde_json::json!({"error": {"code": "no_release", "message": "no"}})
    );
    let mut left = Report {
        version: Some("9.9.9".into()),
        replaced: Some(true),
        ..Report::default()
    };
    left.restart(Some(NotRestarted::because(
        "would_interrupt",
        &Seen {
            impact: Some(interrupting(RestartVerdict::Interrupts)),
            decision: Some(Decision::Leave),
        },
    )));
    assert_eq!(
        serde_json::to_value(&left).unwrap(),
        serde_json::json!({
            "version": "9.9.9",
            "replaced": true,
            "restarted": false,
            "not_restarted": {
                "reason": "would_interrupt",
                "sessions": [{
                    "id": "s1", "title": "Fixing the build", "status": "working",
                    "agent": "claude", "account": {"name": "Work", "path": false},
                }],
                "shell_terminals": [{"id": "t1", "title": "make"}],
                "unreached_shell_terminals": 1,
            },
        })
    );
}
