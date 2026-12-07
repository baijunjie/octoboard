//! What the daemon remembers of the user's shell environment, and when it may be served again.
//!
//! One capture is kept — the environment, when it was taken and which of its `PATH` directories
//! existed then — and every snapshot the daemon takes fills it, the start-up one included. Two
//! kinds of caller read it, each under its own policy, because taking a snapshot is slow (the
//! login shell runs a serial chain of execs, which under an endpoint-security agent that stalls
//! every exec is seconds) and the callers differ in what that cost buys them:
//!
//! - An agent launch ([`Cache::launch`]) wants the user's latest configuration: a node-version
//!   manager's `PATH` entry can point at a per-shell-instance directory, and a long-running daemon
//!   would otherwise never pick up an edit to the shell's rc files. It is served a capture younger
//!   than [`LAUNCH_MAX_AGE`] whose `PATH` directories all still exist, and retakes one in the
//!   background, stale-while-revalidate, so the next launch sees the latest configuration.
//! - A caller driven on someone else's schedule ([`Cache::scheduled`]) — the git-status sweep
//!   `refresh_git_status` runs every five minutes across all consoles while a client is connected —
//!   is served a capture younger than [`SCHEDULED_MAX_AGE`], and a *failed* attempt is remembered for as long
//!   too: ten projects in one sweep hitting a wedged rc file would otherwise serialize behind this
//!   module's one-shell-at-a-time nature for ten attempts' worth of the snapshot timeout instead of
//!   one.
//!
//! A snapshot taken while none is servable is taken by one caller at a time; the others wait for it
//! and are served what it produced.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use anyhow::Result;

use crate::time::now_millis;

type Env = HashMap<String, String>;

/// How long [`Cache::launch`] serves a capture without insisting on a fresh one. Every launch that
/// reuses one also starts a background retake, so in steady use the cache is only ever one launch
/// behind; this bound matters after an idle spell, where the first launch would otherwise run on a
/// configuration from before the user's last edit to it. Ten minutes is long enough that a burst
/// of launches (opening several sessions in a row) never pays for a login shell, and short enough
/// that an rc-file edit made before a coffee break is picked up by the first launch after it
/// rather than the second. A directory that vanishes sooner is caught by the `PATH` check instead,
/// not by this age.
const LAUNCH_MAX_AGE: Duration = Duration::from_secs(10 * 60);

/// How long [`Cache::scheduled`] serves a capture, or a failure. An hour picks up a `PATH` edit
/// within the hour instead of never, while still amortising the fork across many sweeps — the
/// daemon itself owns no timer that would call for a shorter or longer number here.
const SCHEDULED_MAX_AGE: Duration = Duration::from_secs(60 * 60);

/// A capture younger than this is not retaken in the background by a launch that serves it: a
/// burst of launches, or one right after the start-up snapshot, has nothing newer to find.
const BACKGROUND_RETAKE_FLOOR: Duration = Duration::from_secs(60);

struct Capture {
    env: Env,
    taken_at: Instant,
    taken_at_ms: i64,
    /// The `PATH` directories that existed when it was taken. A version manager's per-shell
    /// directory (fnm's multishell one) that has since been removed leaves a `PATH` entry the
    /// agent cannot resolve a binary through, and the age bound alone would not notice.
    path_dirs: Vec<PathBuf>,
}

impl Capture {
    fn new(env: Env) -> Self {
        let path_dirs = env
            .get("PATH")
            .map(|path| {
                std::env::split_paths(path)
                    .filter(|dir| dir.is_dir())
                    .collect()
            })
            .unwrap_or_default();
        Self {
            env,
            taken_at: Instant::now(),
            taken_at_ms: now_millis(),
            path_dirs,
        }
    }

    fn age(&self) -> Duration {
        self.taken_at.elapsed()
    }

    fn is_servable_to_launch(&self) -> bool {
        self.age() < LAUNCH_MAX_AGE && self.path_dirs.iter().all(|dir| dir.is_dir())
    }
}

/// A failed attempt by a scheduled caller, and when it was made.
struct Failure {
    message: String,
    at_ms: i64,
}

/// Treat a wall clock that has moved backwards as a stale entry.
fn scheduled_age(at_ms: i64, now_ms: i64) -> Option<Duration> {
    let elapsed = u64::try_from(now_ms.checked_sub(at_ms)?).ok()?;
    let age = Duration::from_millis(elapsed);
    (age < SCHEDULED_MAX_AGE).then_some(age)
}

#[derive(Default)]
struct Stored {
    capture: Option<Capture>,
    failure: Option<Failure>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Policy {
    Launch,
    Scheduled,
}

/// What a read finds servable: the outcome to answer with, and how old the capture behind it is.
struct Servable {
    outcome: Result<Env, String>,
    age: Duration,
}

pub struct Cache {
    stored: Mutex<Stored>,
    /// Held for the length of a snapshot, so callers that find nothing servable take one between
    /// them rather than one each.
    taking: Mutex<()>,
    /// Whether a background retake is running, so a burst of launches starts one login shell
    /// rather than one each.
    retaking: AtomicBool,
    /// Called, outside every lock, after a capture that differs from the one before it (or the
    /// first) was stored; set once.
    on_changed: OnceLock<Box<dyn Fn() + Send + Sync>>,
}

/// Marks a background retake as running for as long as it lives, so that it is cleared on every
/// way out, a panicking snapshot included.
struct Retaking<'a>(&'a AtomicBool);

impl Drop for Retaking<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl Cache {
    pub const fn new() -> Self {
        Self {
            stored: Mutex::new(Stored {
                capture: None,
                failure: None,
            }),
            taking: Mutex::new(()),
            retaking: AtomicBool::new(false),
            on_changed: OnceLock::new(),
        }
    }

    /// Has `hook` called after each capture that differs from the one before it, the first
    /// included: for what is judged against the environment (a listing's marks). Only the first
    /// hook set is kept.
    pub fn on_changed(&self, hook: impl Fn() + Send + Sync + 'static) {
        let _ = self.on_changed.set(Box::new(hook));
    }

    /// Records a snapshot just taken, whoever took it, and forgets any failure before it.
    pub fn store(&self, env: &Env) {
        let changed = {
            let mut stored = self.stored.lock().expect("shell env cache lock poisoned");
            let changed = stored
                .capture
                .as_ref()
                .is_none_or(|capture| capture.env != *env);
            stored.capture = Some(Capture::new(env.clone()));
            stored.failure = None;
            changed
        };
        if changed {
            if let Some(hook) = self.on_changed.get() {
                hook();
            }
        }
    }

    /// Starts a background retake when the last capture is [`BACKGROUND_RETAKE_FLOOR`] old or
    /// older, or there is none, and returns at once.
    pub fn retake_if_old(&'static self, take: fn() -> Result<Env>) {
        let old = {
            let stored = self.stored.lock().expect("shell env cache lock poisoned");
            stored
                .capture
                .as_ref()
                .is_none_or(|capture| capture.age() >= BACKGROUND_RETAKE_FLOOR)
        };
        if old {
            self.retake_in_background(take);
        }
    }

    /// The last capture, however old: what a launch falls back on when its snapshot failed.
    pub fn last_capture(&self) -> Option<Env> {
        let stored = self.stored.lock().expect("shell env cache lock poisoned");
        stored.capture.as_ref().map(|capture| capture.env.clone())
    }

    /// A fresh snapshot, waited for whatever the cache holds, and stored. Takes its turn on the
    /// same lock as every other snapshot, so it never runs alongside one a launch or a sweep
    /// started. A capture stored after the call began is served instead of taking another, so
    /// concurrent callers share one snapshot; it is stored after the call began, not necessarily
    /// taken after it, so the shell behind it may have started up to one snapshot's length before
    /// the call.
    pub fn refresh(&self, take: fn() -> Result<Env>) -> Result<Env> {
        self.refresh_asked_at(Instant::now(), take)
    }

    /// [`Cache::refresh`] for a call that began at `asked_at`.
    fn refresh_asked_at(&self, asked_at: Instant, take: fn() -> Result<Env>) -> Result<Env> {
        let _taking = self.taking.lock().expect("shell env taking lock poisoned");
        {
            let stored = self.stored.lock().expect("shell env cache lock poisoned");
            if let Some(capture) = stored.capture.as_ref().filter(|c| c.taken_at >= asked_at) {
                return Ok(capture.env.clone());
            }
        }
        let env = take()?;
        self.store(&env);
        Ok(env)
    }

    /// The environment an agent launch runs with: a capture [`LAUNCH_MAX_AGE`] allows with every
    /// `PATH` directory it found still present, retaken in the background for the next launch; a
    /// fresh snapshot, waited for, when there is none. A configuration edit reaches the launch
    /// after the one that noticed it, and a vanished per-shell `PATH` directory is never launched
    /// with.
    pub fn launch(&'static self, take: fn() -> Result<Env>) -> Result<Env> {
        if let Some(servable) = self.servable(Policy::Launch) {
            if servable.age >= BACKGROUND_RETAKE_FLOOR {
                self.retake_in_background(take);
            }
            return servable.outcome.map_err(|err| anyhow::anyhow!(err));
        }
        self.take_once(Policy::Launch, take)
    }

    /// The environment for a caller on someone else's schedule: the capture or the failure
    /// [`SCHEDULED_MAX_AGE`] allows, else a fresh snapshot.
    pub fn scheduled(&self, take: fn() -> Result<Env>) -> Result<Env> {
        if let Some(servable) = self.servable(Policy::Scheduled) {
            return servable.outcome.map_err(|err| anyhow::anyhow!(err));
        }
        self.take_once(Policy::Scheduled, take)
    }

    /// What `policy` allows serving right now. The lock is held for the copy only, never across a
    /// snapshot.
    fn servable(&self, policy: Policy) -> Option<Servable> {
        let stored = self.stored.lock().expect("shell env cache lock poisoned");
        let capture = stored.capture.as_ref();
        match policy {
            Policy::Launch => capture
                .filter(|capture| capture.is_servable_to_launch())
                .map(|capture| Servable {
                    outcome: Ok(capture.env.clone()),
                    age: capture.age(),
                }),
            Policy::Scheduled => {
                let now_ms = now_millis();
                if let Some((capture, age)) = capture.and_then(|capture| {
                    scheduled_age(capture.taken_at_ms, now_ms).map(|age| (capture, age))
                }) {
                    return Some(Servable {
                        outcome: Ok(capture.env.clone()),
                        age,
                    });
                }
                stored
                    .failure
                    .as_ref()
                    .filter(|failure| scheduled_age(failure.at_ms, now_ms).is_some())
                    .map(|failure| Servable {
                        outcome: Err(failure.message.clone()),
                        age: Duration::MAX,
                    })
            }
        }
    }

    /// Takes a snapshot unless another caller took one while this one waited its turn. Only a
    /// scheduled caller's failure is remembered: a launch that failed is retried by the next one,
    /// which the user triggers.
    fn take_once(&self, policy: Policy, take: fn() -> Result<Env>) -> Result<Env> {
        let _taking = self.taking.lock().expect("shell env taking lock poisoned");
        if let Some(servable) = self.servable(policy) {
            return servable.outcome.map_err(|err| anyhow::anyhow!(err));
        }
        match take() {
            Ok(env) => {
                self.store(&env);
                Ok(env)
            }
            Err(err) => {
                if policy == Policy::Scheduled {
                    self.stored
                        .lock()
                        .expect("shell env cache lock poisoned")
                        .failure = Some(Failure {
                        message: format!("{err:#}"),
                        at_ms: now_millis(),
                    });
                }
                Err(err)
            }
        }
    }

    /// Retakes the snapshot on a thread of its own unless one is already being taken. A failed
    /// retake leaves the previous capture in place: it stays servable until it ages out or loses a
    /// `PATH` directory, and the launch after that takes its own and reports the failure.
    fn retake_in_background(&'static self, take: fn() -> Result<Env>) {
        if self.retaking.swap(true, Ordering::AcqRel) {
            return;
        }
        thread::spawn(move || {
            let _retaking = Retaking(&self.retaking);
            // A snapshot already under way is as good as this one would be.
            let Ok(_taking) = self.taking.try_lock() else {
                return;
            };
            if let Ok(env) = take() {
                self.store(&env);
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use anyhow::bail;

    use super::*;
    use crate::test_support::{ScratchDir, PATIENCE};

    fn env_with_path(path: &str) -> Env {
        HashMap::from([("PATH".to_string(), path.to_string())])
    }

    /// The hook set by `on_changed` runs for the first capture and for one that differs from the
    /// capture before it, not for one that is the same.
    #[test]
    fn the_changed_hook_runs_only_for_a_capture_that_differs() {
        use std::sync::atomic::AtomicUsize;
        use std::sync::Arc;

        let cache = Cache::new();
        let calls = Arc::new(AtomicUsize::new(0));
        let counted = calls.clone();
        cache.on_changed(move || {
            counted.fetch_add(1, Ordering::SeqCst);
        });
        cache.store(&env_with_path("/a"));
        cache.store(&env_with_path("/a"));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        cache.store(&env_with_path("/b"));
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    fn aged(env: Env, age: Duration) -> Capture {
        let mut capture = Capture::new(env);
        capture.taken_at = Instant::now() - age;
        capture.taken_at_ms -= i64::try_from(age.as_millis()).unwrap();
        capture
    }

    #[test]
    fn a_capture_is_not_servable_to_a_launch_once_a_path_directory_it_saw_is_gone() {
        let dir = ScratchDir::new("capture-path");
        // A directory that never existed is not held against the capture.
        let never = dir.join("..").join("octoboard-test-no-such-dir");
        let path = std::env::join_paths([dir.to_path_buf(), never]).unwrap();
        let capture = Capture::new(env_with_path(path.to_str().unwrap()));
        assert!(capture.is_servable_to_launch());
        drop(dir);
        assert!(!capture.is_servable_to_launch());
    }

    #[test]
    fn a_capture_is_not_servable_to_a_launch_past_its_max_age() {
        assert!(aged(env_with_path("/"), Duration::ZERO).is_servable_to_launch());
        assert!(!aged(env_with_path("/"), LAUNCH_MAX_AGE).is_servable_to_launch());
    }

    #[test]
    fn a_launch_serves_the_capture_and_retakes_once_in_the_background() {
        static CACHE: Cache = Cache::new();
        static TAKEN: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        fn take() -> Result<Env> {
            let n = TAKEN.fetch_add(1, Ordering::SeqCst);
            Ok(HashMap::from([("N".to_string(), n.to_string())]))
        }

        // Cold: taken synchronously.
        assert_eq!(CACHE.launch(take).unwrap()["N"], "0");
        // Young: served with no retake, there being nothing newer to find.
        assert_eq!(CACHE.launch(take).unwrap()["N"], "0");
        assert_eq!(TAKEN.load(Ordering::SeqCst), 1);

        // Old enough to retake: served at once while one retake runs; the calls after start no
        // second.
        CACHE.stored.lock().unwrap().capture =
            Some(aged(env_with_path("/"), BACKGROUND_RETAKE_FLOOR));
        assert!(!CACHE.launch(take).unwrap().contains_key("N"));
        CACHE.launch(take).unwrap();
        let deadline = Instant::now() + PATIENCE;
        while CACHE.retaking.load(Ordering::SeqCst) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(TAKEN.load(Ordering::SeqCst), 2);
        // The retake landed, so the next launch gets it.
        assert_eq!(CACHE.launch(take).unwrap()["N"], "1");
    }

    /// `retake_if_old` returns at once and starts a background capture only where there is none or
    /// the last one is a minute old or older; a younger capture is left as it is. A capture that
    /// differs from the one before it runs the changed hook, and the retake of an identical one does
    /// not.
    #[test]
    fn a_retake_if_old_runs_only_for_no_capture_or_an_old_one_and_tells_a_changed_capture() {
        use std::sync::atomic::AtomicUsize;

        static CACHE: Cache = Cache::new();
        static TAKEN: AtomicUsize = AtomicUsize::new(0);
        static CHANGED: AtomicUsize = AtomicUsize::new(0);
        fn take() -> Result<Env> {
            let n = TAKEN.fetch_add(1, Ordering::SeqCst);
            // The second capture is the one the old capture below holds.
            Ok(HashMap::from([("N".to_string(), n.min(1).to_string())]))
        }
        fn settled() {
            let deadline = Instant::now() + PATIENCE;
            while CACHE.retaking.load(Ordering::SeqCst) && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(10));
            }
        }
        CACHE.on_changed(|| {
            CHANGED.fetch_add(1, Ordering::SeqCst);
        });

        // None yet: one capture is taken, and it is a change.
        CACHE.retake_if_old(take);
        assert!(CACHE.retaking.load(Ordering::SeqCst));
        settled();
        assert_eq!(TAKEN.load(Ordering::SeqCst), 1);
        assert_eq!(CHANGED.load(Ordering::SeqCst), 1);

        // Young: nothing starts.
        CACHE.retake_if_old(take);
        assert!(!CACHE.retaking.load(Ordering::SeqCst));
        assert_eq!(TAKEN.load(Ordering::SeqCst), 1);

        // Old: one starts, and finds the environment as it was, so nothing is told.
        CACHE.stored.lock().unwrap().capture = Some(aged(
            HashMap::from([("N".to_string(), "1".to_string())]),
            BACKGROUND_RETAKE_FLOOR,
        ));
        CACHE.retake_if_old(take);
        CACHE.retake_if_old(take);
        settled();
        assert_eq!(TAKEN.load(Ordering::SeqCst), 2);
        assert_eq!(CHANGED.load(Ordering::SeqCst), 1);
        assert!(
            CACHE.stored.lock().unwrap().capture.as_ref().unwrap().age() < BACKGROUND_RETAKE_FLOOR
        );
    }

    #[test]
    fn a_launch_takes_a_fresh_snapshot_when_none_is_servable_and_reports_its_failure() {
        static CACHE: Cache = Cache::new();
        fn fails() -> Result<Env> {
            bail!("no shell")
        }
        fn works() -> Result<Env> {
            Ok(env_with_path("/"))
        }
        assert!(CACHE.launch(fails).is_err());
        // A stale capture is not served, and a failed retake on top of it does not hide the error.
        CACHE.stored.lock().unwrap().capture = Some(aged(env_with_path("/"), LAUNCH_MAX_AGE));
        assert!(CACHE.launch(fails).is_err());
        assert!(CACHE.launch(works).is_ok());
        assert!(CACHE.servable(Policy::Launch).is_some());
    }

    #[test]
    fn a_scheduled_caller_is_served_a_capture_or_a_failure_for_an_hour() {
        let cache = Cache::new();
        fn fails() -> Result<Env> {
            bail!("no shell")
        }
        fn works() -> Result<Env> {
            Ok(env_with_path("/"))
        }
        assert!(cache.scheduled(fails).is_err());
        // The failure is remembered: a snapshot that would now work is not taken.
        assert!(cache.scheduled(works).is_err());
        cache.stored.lock().unwrap().failure.as_mut().unwrap().at_ms -=
            i64::try_from(SCHEDULED_MAX_AGE.as_millis()).unwrap();
        assert!(cache.scheduled(works).is_ok());
        // Served from the capture, well past what a launch would accept.
        cache.stored.lock().unwrap().capture =
            Some(aged(env_with_path("/"), SCHEDULED_MAX_AGE / 2));
        assert!(cache.scheduled(fails).is_ok());
    }

    #[test]
    fn a_capture_and_failure_from_before_a_clock_change_expire() {
        let cache = Cache::new();
        fn fails() -> Result<Env> {
            bail!("fresh snapshot failed")
        }
        fn works() -> Result<Env> {
            Ok(env_with_path("/"))
        }

        cache.store(&env_with_path("/"));
        cache
            .stored
            .lock()
            .unwrap()
            .capture
            .as_mut()
            .unwrap()
            .taken_at_ms = i64::MAX;
        assert_eq!(
            cache.scheduled(fails).unwrap_err().to_string(),
            "fresh snapshot failed"
        );
        cache.stored.lock().unwrap().failure.as_mut().unwrap().at_ms = i64::MAX;
        assert!(cache.scheduled(works).is_ok());
    }

    #[test]
    fn the_last_capture_is_served_however_old() {
        let cache = Cache::new();
        assert!(cache.last_capture().is_none());
        cache.stored.lock().unwrap().capture =
            Some(aged(env_with_path("/old"), SCHEDULED_MAX_AGE * 2));
        assert_eq!(cache.last_capture().unwrap()["PATH"], "/old");
    }

    #[test]
    fn a_snapshot_taken_by_anyone_fills_the_cache_for_both_policies() {
        let cache = Cache::new();
        cache.store(&env_with_path("/"));
        assert!(cache.servable(Policy::Launch).is_some());
        assert!(cache.servable(Policy::Scheduled).is_some());
    }

    #[test]
    fn a_refresh_takes_its_turn_and_fills_the_cache() {
        static CACHE: Cache = Cache::new();
        static TAKING: AtomicBool = AtomicBool::new(false);
        fn take() -> Result<Env> {
            assert!(
                !TAKING.swap(true, Ordering::SeqCst),
                "two snapshots at once"
            );
            thread::sleep(Duration::from_millis(100));
            TAKING.store(false, Ordering::SeqCst);
            Ok(env_with_path("/"))
        }
        let callers: Vec<_> = (0..3)
            .map(|_| thread::spawn(|| CACHE.refresh(take).is_ok()))
            .collect();
        for caller in callers {
            assert!(caller.join().unwrap());
        }
        assert!(CACHE.servable(Policy::Launch).is_some());
    }

    #[test]
    fn concurrent_refreshes_share_the_snapshot_stored_while_they_waited() {
        static CACHE: Cache = Cache::new();
        static TAKEN: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        // The first snapshot meets the test here once it has started, and again before it ends.
        static STARTED: std::sync::Barrier = std::sync::Barrier::new(2);
        static RELEASED: std::sync::Barrier = std::sync::Barrier::new(2);
        fn take() -> Result<Env> {
            if TAKEN.fetch_add(1, Ordering::SeqCst) == 0 {
                STARTED.wait();
                RELEASED.wait();
            }
            Ok(env_with_path("/"))
        }
        let first = thread::spawn(|| CACHE.refresh(take).is_ok());
        STARTED.wait();
        // Begun while the first snapshot runs, so before its capture is stored, whenever the
        // second caller reaches the lock.
        let asked_at = Instant::now();
        let second = thread::spawn(move || CACHE.refresh_asked_at(asked_at, take).is_ok());
        RELEASED.wait();
        assert!(first.join().unwrap() && second.join().unwrap());
        assert_eq!(TAKEN.load(Ordering::SeqCst), 1);
        // A call that begins after the capture takes its own.
        assert!(CACHE.refresh(take).is_ok());
        assert_eq!(TAKEN.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn callers_that_find_nothing_servable_take_one_snapshot_between_them() {
        static CACHE: Cache = Cache::new();
        static TAKEN: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        fn take() -> Result<Env> {
            TAKEN.fetch_add(1, Ordering::SeqCst);
            thread::sleep(Duration::from_millis(200));
            Ok(env_with_path("/"))
        }
        let callers: Vec<_> = (0..4)
            .map(|_| thread::spawn(|| CACHE.scheduled(take).is_ok()))
            .collect();
        for caller in callers {
            assert!(caller.join().unwrap());
        }
        assert_eq!(TAKEN.load(Ordering::SeqCst), 1);
    }
}
