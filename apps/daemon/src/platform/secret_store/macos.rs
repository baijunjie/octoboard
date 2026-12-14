//! The login keychain, as generic passwords of the service and account. The keychain shows the
//! service as the item's name, so `label` is not used.
//!
//! A call can wait on the keychain (a locked one asks the user to unlock it, a busy one blocks),
//! and the framework has no deadline of its own: each runs on a thread of its own and is waited
//! for at most [`DEADLINE`], as on Linux. A call that outlasts it is left to finish by itself, and
//! the calls left running that way are capped at [`MAX_LEFT`]: a call is refused at the cap rather
//! than starting another thread behind a keychain that does not answer.

use std::sync::atomic::{AtomicU8, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::time::Duration;

use security_framework::passwords::{
    delete_generic_password, get_generic_password, set_generic_password,
};

use super::SecretStoreError;

/// How long one call may take, an unlock prompt the user answers included.
const DEADLINE: Duration = Duration::from_secs(120);

/// The deadline a call is held to: [`DEADLINE`], except that under test the one test of the
/// deadline shortens it for its own thread (read on the caller's thread, which does the waiting).
fn deadline() -> Duration {
    #[cfg(test)]
    if let Some(short) = tests::DEADLINE_OVERRIDE.with(std::cell::Cell::get) {
        return short;
    }
    DEADLINE
}

/// How many calls that outlasted their deadline may still be running: past it, a call is refused
/// rather than starting another thread behind a keychain that does not answer. Calls within their
/// deadline are not counted, so a burst of ordinary ones is never refused.
const MAX_LEFT: usize = 4;

/// The calls left running past their deadline.
static LEFT: AtomicUsize = AtomicUsize::new(0);

/// Where a call is: running within its deadline, left behind past it, or finished.
const RUNNING: u8 = 0;
const ABANDONED: u8 = 1;
const FINISHED: u8 = 2;

/// `errSecItemNotFound`.
const NOT_FOUND: i32 = -25300;

fn failed(what: &str, error: &security_framework::base::Error) -> SecretStoreError {
    SecretStoreError(format!("the keychain refused to {what} the item: {error}"))
}

/// Runs `call` on a thread of its own and waits for its answer within [`DEADLINE`]; refused where
/// [`MAX_LEFT`] earlier calls are still running past theirs.
fn bounded<T: Send + 'static>(
    call: impl FnOnce() -> Result<T, SecretStoreError> + Send + 'static,
) -> Result<T, SecretStoreError> {
    if LEFT.load(Ordering::SeqCst) >= MAX_LEFT {
        return Err(SecretStoreError(
            "the keychain is not answering earlier calls, so this one was not started".into(),
        ));
    }
    let (answer, answered) = mpsc::channel();
    let place = Arc::new(AtomicU8::new(RUNNING));
    let thread_place = place.clone();
    std::thread::Builder::new()
        .name("keychain".into())
        .spawn(move || {
            let result = call();
            // Given up before the answer is sent, so the count is right whenever it is read.
            if thread_place.swap(FINISHED, Ordering::SeqCst) == ABANDONED {
                LEFT.fetch_sub(1, Ordering::SeqCst);
            }
            let _ = answer.send(result);
        })
        .map_err(|error| SecretStoreError(format!("the keychain call could not start: {error}")))?;
    match answered.recv_timeout(deadline()) {
        Ok(result) => result,
        // The call panicked and dropped its sender: it is gone, so it is not left behind.
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            Err(SecretStoreError("the keychain call failed".into()))
        }
        Err(mpsc::RecvTimeoutError::Timeout) => {
            // Counted as left behind unless it finished just now: counted first, so that the
            // thread giving its count back never takes it below zero.
            LEFT.fetch_add(1, Ordering::SeqCst);
            if place
                .compare_exchange(RUNNING, ABANDONED, Ordering::SeqCst, Ordering::SeqCst)
                .is_err()
            {
                LEFT.fetch_sub(1, Ordering::SeqCst);
                // It finished just now and its answer follows at once.
                if let Ok(result) = answered.recv() {
                    return result;
                }
            }
            Err(SecretStoreError(
                "the keychain did not answer in time".into(),
            ))
        }
    }
}

pub(super) fn available() -> bool {
    true
}

pub(super) fn store(
    service: &str,
    account: &str,
    _label: &str,
    secret: &str,
) -> Result<(), SecretStoreError> {
    let (service, account, secret) = (service.to_string(), account.to_string(), secret.to_string());
    bounded(move || {
        set_generic_password(&service, &account, secret.as_bytes())
            .map_err(|error| failed("keep", &error))
    })
}

pub(super) fn read(service: &str, account: &str) -> Result<Option<String>, SecretStoreError> {
    let (service, account) = (service.to_string(), account.to_string());
    bounded(move || match get_generic_password(&service, &account) {
        Ok(bytes) => super::text_of(bytes).map(Some),
        Err(error) if error.code() == NOT_FOUND => Ok(None),
        Err(error) => Err(failed("read", &error)),
    })
}

pub(super) fn remove(service: &str, account: &str) -> Result<(), SecretStoreError> {
    let (service, account) = (service.to_string(), account.to_string());
    bounded(move || match delete_generic_password(&service, &account) {
        Ok(()) => Ok(()),
        Err(error) if error.code() == NOT_FOUND => Ok(()),
        Err(error) => Err(failed("remove", &error)),
    })
}

#[cfg(test)]
mod tests {
    //! The bound on a keychain call, run on closures in place of the framework's calls (the
    //! keychain itself is not touched). The calls that outlast their deadline are not run: the
    //! deadline is two minutes of real time.

    use std::sync::atomic::AtomicBool;
    use std::sync::Mutex;

    use super::*;

    thread_local! {
        /// The deadline the test of the deadline holds a call to, in place of [`DEADLINE`].
        pub(super) static DEADLINE_OVERRIDE: std::cell::Cell<Option<Duration>> =
            const { std::cell::Cell::new(None) };
    }

    /// Held by every test here: they read and set the count of calls left behind, which is the
    /// process's.
    static LEFT_COUNT: Mutex<()> = Mutex::new(());

    fn counting() -> std::sync::MutexGuard<'static, ()> {
        LEFT_COUNT
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Puts `LEFT` back as it was, and the deadline as it is in production, when the test ends,
    /// even where it fails.
    struct Restore(usize);

    impl Drop for Restore {
        fn drop(&mut self) {
            LEFT.store(self.0, Ordering::SeqCst);
            DEADLINE_OVERRIDE.with(|held| held.set(None));
        }
    }

    #[test]
    fn a_call_within_its_deadline_is_answered_as_it_answers() {
        let _counting = counting();
        assert_eq!(bounded(|| Ok(7)).unwrap(), 7);
        let refused = bounded(|| -> Result<(), SecretStoreError> {
            Err(SecretStoreError("the keychain said no".into()))
        })
        .unwrap_err();
        assert_eq!(refused.0, "the keychain said no");
    }

    #[test]
    fn a_call_that_panics_is_answered_as_failed_and_is_not_counted_as_left_behind() {
        let _counting = counting();
        let before = LEFT.load(Ordering::SeqCst);
        let failed =
            bounded(|| -> Result<(), SecretStoreError> { panic!("the framework panicked") })
                .unwrap_err();
        assert!(
            failed.0.contains("failed") && !failed.0.contains("in time"),
            "{}",
            failed.0
        );
        assert_eq!(LEFT.load(Ordering::SeqCst), before);
    }

    /// A call that outlasts its deadline is answered as not answering in time and is counted as
    /// left behind; once its thread finishes it gives the count back. The call is held until the
    /// test lets it go, so that however long the deadline is, it runs out.
    #[test]
    fn a_call_that_outlasts_its_deadline_is_answered_as_late_and_counted_until_it_finishes() {
        let _counting = counting();
        let before = LEFT.load(Ordering::SeqCst);
        let _restore = Restore(before);
        DEADLINE_OVERRIDE.with(|held| held.set(Some(Duration::from_millis(1))));
        let (release, held) = mpsc::channel::<()>();

        let late = bounded(move || {
            let _ = held.recv();
            Ok(())
        })
        .unwrap_err();
        assert!(late.0.contains("in time"), "{}", late.0);
        assert_eq!(LEFT.load(Ordering::SeqCst), before + 1);

        release.send(()).unwrap();
        assert!(
            crate::session::wait::wait_for(crate::test_support::PATIENCE, || {
                LEFT.load(Ordering::SeqCst) == before
            }),
            "the finished call gave its count back"
        );
    }

    #[test]
    fn a_call_is_refused_without_starting_where_the_calls_left_behind_are_at_the_cap() {
        let _counting = counting();
        let _restore = Restore(LEFT.load(Ordering::SeqCst));
        let started = Arc::new(AtomicBool::new(false));

        LEFT.store(MAX_LEFT, Ordering::SeqCst);
        let flag = started.clone();
        let refused = bounded(move || {
            flag.store(true, Ordering::SeqCst);
            Ok(())
        })
        .unwrap_err();
        assert!(refused.0.contains("not answering"), "{}", refused.0);
        assert!(!started.load(Ordering::SeqCst), "the call was not started");
        assert_eq!(LEFT.load(Ordering::SeqCst), MAX_LEFT);

        // One short of the cap, a call is still made.
        LEFT.store(MAX_LEFT - 1, Ordering::SeqCst);
        let flag = started.clone();
        bounded(move || {
            flag.store(true, Ordering::SeqCst);
            Ok(())
        })
        .unwrap();
        assert!(started.load(Ordering::SeqCst));
        assert_eq!(LEFT.load(Ordering::SeqCst), MAX_LEFT - 1);
    }
}
