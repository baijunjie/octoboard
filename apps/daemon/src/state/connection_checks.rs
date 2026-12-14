//! The latest connection test of each connector and plugin MCP server, and the tests running now,
//! in memory only: a result says what the network, the server and the credentials were a moment
//! ago, and one kept across a restart would show a state that no longer holds, so the listing shows
//! none until a test (the one run at start, after a save or a sign-in, or the user's) has run
//! since the daemon started.
//!
//! A test claims its server before it waits for its turn, and reads the server only once it has
//! one, so a request made while it waits joins it and still sees the server as it is. A change to
//! the server once the test has read it outdates the test: a request made after the change does not
//! join it but waits for it to end and runs its own, and its result is not kept, so it never stands
//! in place of the fresh one's.

use std::collections::HashMap;
#[cfg(test)]
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::{broadcast, Semaphore, SemaphorePermit};

use super::AppState;
use crate::protocol::ConnectionCheck;

/// How many servers are tested at once; the tests beyond it wait their turn (a test that joins one
/// running does not count).
pub const MAX_RUNNING: usize = 4;

/// The tests running now, by server key.
pub(super) type Running = Arc<Mutex<HashMap<String, RunningTest>>>;

/// The daemon's [`MAX_RUNNING`] turns to test a server.
pub(super) struct Turns {
    semaphore: Semaphore,
    /// How many tests wait for a turn now.
    #[cfg(test)]
    waiting: Arc<AtomicUsize>,
}

impl Default for Turns {
    fn default() -> Self {
        Self {
            semaphore: Semaphore::new(MAX_RUNNING),
            #[cfg(test)]
            waiting: Default::default(),
        }
    }
}

/// Counts a test among those waiting for a turn until it has one or stops waiting.
#[cfg(test)]
struct Waiting(Arc<AtomicUsize>);

#[cfg(test)]
impl Drop for Waiting {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// A test running now: the channel its result is sent to those that joined it, and how far it
/// stands from the server as it is.
pub(super) struct RunningTest {
    sender: broadcast::Sender<ConnectionCheck>,
    /// Whether the test has begun to read the server's configuration (it holds its turn).
    read: bool,
    /// Whether the server changed or went since the test read it.
    outdated: bool,
}

/// What a request for a test finds: the test it starts, one already running to join, or one
/// running on the server as it was before a change, to wait out before asking again.
pub enum Test {
    Started(StartedTest),
    Joined(broadcast::Receiver<ConnectionCheck>),
    /// Hears the outdated test end (its result, or the channel closing).
    Outdated(broadcast::Receiver<ConnectionCheck>),
}

/// A test this caller runs, a claim on the server's key: [`AppState::finish_connection_test`]
/// records its result and wakes those that joined it, and a claim dropped without finishing (the
/// test's task cancelled or panicked) is released on `Drop`, so the server is never left
/// excluded; those that joined it then hear the channel close.
pub struct StartedTest {
    key: String,
    running: Running,
    /// Whether `finish` already took the key out, after which a later test may hold it.
    released: bool,
}

impl StartedTest {
    /// Marks the test as reading the server's configuration from now on, before it reads any of
    /// it: a change from here on outdates it, one before it is in what it reads.
    pub fn reads_now(&self) {
        if let Some(test) = self
            .running
            .lock()
            .expect("connection tests lock poisoned")
            .get_mut(&self.key)
        {
            test.read = true;
        }
    }
}

impl Drop for StartedTest {
    fn drop(&mut self) {
        if !self.released {
            if let Ok(mut running) = self.running.lock() {
                running.remove(&self.key);
            }
        }
    }
}

impl AppState {
    /// Starts a test of the server `key` (`oauth::target_key`), joins the one running, or finds it
    /// outdated by a change made since it read the server.
    pub fn begin_connection_test(&self, key: &str) -> Test {
        let mut running = self
            .connection_tests_running
            .lock()
            .expect("connection tests lock poisoned");
        if let Some(test) = running.get(key) {
            return if test.outdated {
                Test::Outdated(test.sender.subscribe())
            } else {
                Test::Joined(test.sender.subscribe())
            };
        }
        let (sender, _) = broadcast::channel(1);
        running.insert(
            key.to_string(),
            RunningTest {
                sender,
                read: false,
                outdated: false,
            },
        );
        Test::Started(StartedTest {
            key: key.to_string(),
            running: self.connection_tests_running.clone(),
            released: false,
        })
    }

    /// Waits for one of the daemon's [`MAX_RUNNING`] turns to test a server, held until the permit
    /// drops. `None` only where the turns were closed, which nothing does.
    pub async fn connection_test_turn(&self) -> Option<SemaphorePermit<'_>> {
        #[cfg(test)]
        let _waiting = {
            let waiting = &self.connection_test_turns.waiting;
            waiting.fetch_add(1, Ordering::SeqCst);
            Waiting(waiting.clone())
        };
        self.connection_test_turns.semaphore.acquire().await.ok()
    }

    /// The server `key` changed (its configuration, its secrets, its sign-in): a test that already
    /// read it no longer says how it stands now. Called once the change is stored.
    pub fn outdate_connection_test(&self, key: &str) {
        if let Some(test) = self
            .connection_tests_running
            .lock()
            .expect("connection tests lock poisoned")
            .get_mut(key)
        {
            test.outdated |= test.read;
        }
    }

    /// Records the result of `test` as the server's latest, unless the server changed since the
    /// test read it, and answers those that joined.
    pub fn finish_connection_test(&self, mut test: StartedTest, check: &ConnectionCheck) {
        // Under the lock a change and a forgetting take, so neither falls between the two.
        let mut running = self
            .connection_tests_running
            .lock()
            .expect("connection tests lock poisoned");
        let finished = running.remove(&test.key);
        test.released = true;
        if !finished.as_ref().is_some_and(|finished| finished.outdated) {
            self.connection_checks
                .lock()
                .expect("connection checks lock poisoned")
                .insert(test.key.clone(), check.clone());
        }
        drop(running);
        if let Some(finished) = finished {
            let _ = finished.sender.send(check.clone());
        }
    }

    /// The latest result for the server `key`, where one ran.
    pub fn connection_check(&self, key: &str) -> Option<ConnectionCheck> {
        self.connection_checks
            .lock()
            .expect("connection checks lock poisoned")
            .get(key)
            .cloned()
    }

    /// Forgets what is kept for the server `key`: the server is gone, and a test of it running now
    /// keeps no result.
    pub fn forget_connection_check(&self, key: &str) {
        let mut running = self
            .connection_tests_running
            .lock()
            .expect("connection tests lock poisoned");
        if let Some(test) = running.get_mut(key) {
            test.outdated = true;
        }
        self.connection_checks
            .lock()
            .expect("connection checks lock poisoned")
            .remove(key);
    }

    /// Whether a test of the server `key` is running, and if so whether it has begun to read it.
    #[cfg(test)]
    pub fn connection_test_read(&self, key: &str) -> Option<bool> {
        self.connection_tests_running
            .lock()
            .unwrap()
            .get(key)
            .map(|test| test.read)
    }

    /// How many tests wait for a turn now: each has claimed its server and not yet read it.
    #[cfg(test)]
    pub fn connection_tests_waiting_for_turn(&self) -> usize {
        self.connection_test_turns.waiting.load(Ordering::SeqCst)
    }

    /// Takes every turn, so a test started meanwhile claims its server and waits; they are given
    /// back when the permit drops.
    #[cfg(test)]
    pub async fn take_connection_test_turns(&self) -> SemaphorePermit<'_> {
        self.connection_test_turns
            .semaphore
            .acquire_many(MAX_RUNNING as u32)
            .await
            .unwrap()
    }

    /// How many requests wait on the test of the server `key` running now: those that joined it
    /// and those waiting for it to end.
    #[cfg(test)]
    pub fn connection_test_listeners(&self, key: &str) -> usize {
        self.connection_tests_running
            .lock()
            .unwrap()
            .get(key)
            .map_or(0, |test| test.sender.receiver_count())
    }
}
