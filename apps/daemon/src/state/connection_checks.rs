//! The latest connection test of each connector and plugin MCP server, and the tests running now,
//! in memory only: a result says what the network, the server and the credentials were a moment
//! ago, and one kept across a restart would show a state that no longer holds, so the listing shows
//! none until a test (the one run at start, after a save or a sign-in, or the user's) has run
//! since the daemon started.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use tokio::sync::broadcast;

use super::AppState;
use crate::protocol::ConnectionCheck;

/// The tests running now, by server key, each with the channel its result is sent to those that
/// joined it.
pub(super) type Running = Arc<Mutex<HashMap<String, broadcast::Sender<ConnectionCheck>>>>;

/// What a request for a test finds: the test it starts, or one already running to join.
pub enum Test {
    Started(StartedTest),
    Joined(broadcast::Receiver<ConnectionCheck>),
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
    /// Starts a test of the server `key` (`oauth::target_key`), or joins the one running.
    pub fn begin_connection_test(&self, key: &str) -> Test {
        let mut running = self
            .connection_tests_running
            .lock()
            .expect("connection tests lock poisoned");
        if let Some(sender) = running.get(key) {
            return Test::Joined(sender.subscribe());
        }
        let (sender, _) = broadcast::channel(1);
        running.insert(key.to_string(), sender);
        Test::Started(StartedTest {
            key: key.to_string(),
            running: self.connection_tests_running.clone(),
            released: false,
        })
    }

    /// Records the result of `test` as the server's latest and answers those that joined.
    pub fn finish_connection_test(&self, mut test: StartedTest, check: &ConnectionCheck) {
        self.connection_checks
            .lock()
            .expect("connection checks lock poisoned")
            .insert(test.key.clone(), check.clone());
        let sender = self
            .connection_tests_running
            .lock()
            .expect("connection tests lock poisoned")
            .remove(&test.key);
        test.released = true;
        if let Some(sender) = sender {
            let _ = sender.send(check.clone());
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

    /// Forgets what is kept for the server `key`: the server is gone.
    pub fn forget_connection_check(&self, key: &str) {
        self.connection_checks
            .lock()
            .expect("connection checks lock poisoned")
            .remove(key);
    }
}
