//! What the daemon holds in memory about connectors' OAuth sign-ins: the browser sign-ins waiting
//! for their answer, the connectors each launch was given (the only ones its token may forward
//! to), and for each launch forwarding to a server the session the server gave it.
//! Nothing here outlives the daemon: a sign-in waiting when it stops is lost (the user signs in
//! again), and a server's session is started afresh by the agent's next `initialize`.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tokio::sync::watch;
use tokio::time::Instant;

#[derive(Clone, Copy)]
pub struct BrowserClock {
    pub deadline: Instant,
    pub opening: bool,
}

/// A browser sign-in waiting for its answer.
pub struct Waiting {
    /// Tells this sign-in from a later one of the same connector, which replaces it.
    pub generation: u64,
    /// Ends the task waiting on the sign-in's loopback address.
    pub task: tokio::task::AbortHandle,
    /// For a plugin's server, the address its URL settled to as the sign-in began, which the
    /// sign-in is for.
    pub address: Option<String>,
    /// The loopback address the sign-in page sends the browser back to, where the task waits.
    pub callback: crate::protocol::LoopbackCallback,
    /// The current phase and deadline, shared with the task so it can reschedule its wait.
    pub browser_clock: Option<watch::Sender<BrowserClock>>,
}

impl Waiting {
    pub fn has_expired(&self) -> bool {
        self.browser_clock
            .as_ref()
            .is_some_and(|clock| clock.borrow().deadline <= Instant::now())
    }
}

/// The session a connector's server gave one launch, and the protocol version it answered with.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RemoteSession {
    pub session_id: Option<String>,
    pub protocol_version: Option<String>,
}

#[derive(Default)]
pub struct Live {
    sign_ins: Mutex<SignIns>,
    /// The ids of the connectors each launch was given, by its MCP token.
    granted: Mutex<HashMap<String, HashSet<String>>>,
    /// By the launch's MCP token and the connector's id.
    sessions: Mutex<HashMap<(String, String), RemoteSession>>,
    /// Held across a refresh, so that two requests finding the token run out refresh it once.
    pub refreshing: tokio::sync::Mutex<()>,
}

#[derive(Default)]
struct SignIns {
    preparing: HashMap<String, u64>,
    waiting: HashMap<String, Waiting>,
    next_generation: u64,
}

/// Reserves one connector's latest preparation until it either registers a listener or ends.
pub struct Preparation<'a> {
    sign_ins: &'a Mutex<SignIns>,
    extension: String,
    pub generation: u64,
}

/// A later preparation has taken over this connector's next run.
#[derive(Debug)]
pub struct Superseded;

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Preparation<'_> {
    pub fn is_current(&self) -> bool {
        locked(self.sign_ins).preparing.get(&self.extension) == Some(&self.generation)
    }

    /// Installs the listener only if this is still the latest preparation, ending a replaced run.
    pub fn start_waiting(self, waiting: Waiting) -> Result<Option<u64>, Superseded> {
        let earlier = {
            let mut sign_ins = locked(self.sign_ins);
            if sign_ins.preparing.get(&self.extension) != Some(&self.generation) {
                waiting.task.abort();
                return Err(Superseded);
            }
            sign_ins.preparing.remove(&self.extension);
            sign_ins.waiting.insert(self.extension.clone(), waiting)
        };
        Ok(earlier.map(|earlier| {
            earlier.task.abort();
            earlier.generation
        }))
    }
}

impl Drop for Preparation<'_> {
    fn drop(&mut self) {
        let mut sign_ins = locked(self.sign_ins);
        if sign_ins.preparing.get(&self.extension) == Some(&self.generation) {
            sign_ins.preparing.remove(&self.extension);
        }
    }
}

impl Live {
    pub fn reserve_preparation(&self, extension: String) -> Preparation<'_> {
        let mut sign_ins = locked(&self.sign_ins);
        sign_ins.next_generation += 1;
        let generation = sign_ins.next_generation;
        sign_ins.preparing.insert(extension.clone(), generation);
        Preparation {
            sign_ins: &self.sign_ins,
            extension,
            generation,
        }
    }

    /// The run (generation) of the sign-in to the connector `extension` that waits for the
    /// browser, if one does.
    pub fn waiting_run(&self, extension: &str) -> Option<u64> {
        locked(&self.sign_ins)
            .waiting
            .get(extension)
            .map(|waiting| waiting.generation)
    }

    /// The callback the sign-in to the connector `extension` that waits for the browser waits on,
    /// if one waits.
    pub fn waiting_callback(&self, extension: &str) -> Option<crate::protocol::LoopbackCallback> {
        locked(&self.sign_ins)
            .waiting
            .get(extension)
            .map(|waiting| waiting.callback.clone())
    }

    /// The plugin `package`'s servers whose sign-in waits for the browser, each with the address
    /// that sign-in is for.
    pub fn waiting_servers(&self, package: &str) -> Vec<(String, Option<String>)> {
        let prefix = format!("{package}/");
        locked(&self.sign_ins)
            .waiting
            .iter()
            .filter_map(|(key, waiting)| {
                Some((
                    key.strip_prefix(&prefix)?.to_string(),
                    waiting.address.clone(),
                ))
            })
            .collect()
    }

    /// Starts the authorization budget once, on confirmation or a matching browser callback.
    pub fn confirm_browser_open(&self, extension: &str, generation: u64, wait: Duration) -> bool {
        let sign_ins = locked(&self.sign_ins);
        let Some(waiting) = sign_ins
            .waiting
            .get(extension)
            .filter(|waiting| waiting.generation == generation)
        else {
            return false;
        };
        let Some(clock) = &waiting.browser_clock else {
            return true;
        };
        let now = Instant::now();
        let current = *clock.borrow();
        if now >= current.deadline {
            return false;
        }
        if current.opening {
            clock.send_replace(BrowserClock {
                deadline: now + wait,
                opening: false,
            });
        }
        true
    }

    /// Ends whichever sign-in waits for the connector.
    pub fn cancel_waiting(&self, extension: &str) -> Option<u64> {
        self.cancel_waiting_run(extension, None)
    }

    /// Ends the waiting sign-in, where it matches the requested run if one was given.
    pub fn cancel_waiting_run(&self, extension: &str, generation: Option<u64>) -> Option<u64> {
        self.take_waiting(extension, |waiting| {
            generation.is_none_or(|generation| waiting.generation == generation)
        })
        .map(|waiting| {
            waiting.task.abort();
            waiting.generation
        })
    }

    /// Forgets the run once it has ended, if it has not expired or been replaced.
    pub fn end_waiting(&self, extension: &str, generation: u64) -> bool {
        self.take_waiting(extension, |waiting| {
            waiting.generation == generation && !waiting.has_expired()
        })
        .is_some()
    }

    /// Forgets the run only if its deadline is still due: the browser can open as the timer fires.
    pub fn expire_waiting(&self, extension: &str, generation: u64) -> bool {
        self.take_waiting(extension, |waiting| {
            waiting.generation == generation && waiting.has_expired()
        })
        .is_some()
    }

    /// Forgets exactly this run when its listener has stopped on its own.
    pub fn close_waiting_listener(&self, extension: &str, generation: u64) -> Option<Waiting> {
        self.take_waiting(extension, |waiting| waiting.generation == generation)
    }

    fn take_waiting(
        &self,
        extension: &str,
        matches: impl FnOnce(&Waiting) -> bool,
    ) -> Option<Waiting> {
        let mut sign_ins = locked(&self.sign_ins);
        if sign_ins.waiting.get(extension).is_some_and(matches) {
            sign_ins.waiting.remove(extension)
        } else {
            None
        }
    }

    /// Records `connectors`, the ids of the connectors the launch of `token` was given, as the only
    /// ones it may forward to, forgetting those of launches `valid` no longer counts. A connector
    /// turned off later stays reachable for the launch: changes reach new sessions.
    pub fn grant(
        &self,
        token: &str,
        connectors: impl IntoIterator<Item = String>,
        valid: impl Fn(&str) -> bool,
    ) {
        let mut granted = locked(&self.granted);
        granted.retain(|token, _| valid(token));
        granted.insert(token.to_string(), connectors.into_iter().collect());
    }

    /// Whether the launch of `token` was given the connector `extension`.
    pub fn is_granted(&self, token: &str, extension: &str) -> bool {
        locked(&self.granted)
            .get(token)
            .is_some_and(|connectors| connectors.contains(extension))
    }

    /// The session the connector `extension`'s server gave the launch of `token`.
    pub fn session(&self, token: &str, extension: &str) -> RemoteSession {
        locked(&self.sessions)
            .get(&(token.to_string(), extension.to_string()))
            .cloned()
            .unwrap_or_default()
    }

    /// Records `session` for the launch of `token`, forgetting those of launches `valid` no
    /// longer counts.
    pub fn set_session(
        &self,
        token: &str,
        extension: &str,
        session: RemoteSession,
        valid: impl Fn(&str) -> bool,
    ) {
        let mut sessions = locked(&self.sessions);
        sessions.retain(|(token, _), _| valid(token));
        sessions.insert((token.to_string(), extension.to_string()), session);
    }

    /// Forgets every launch's session with the connector `extension`'s server, as a sign-out or a
    /// new sign-in does.
    pub fn forget_sessions(&self, extension: &str) {
        locked(&self.sessions).retain(|(_, of), _| of != extension);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wait_for(generation: u64) -> Waiting {
        let task = tokio::spawn(std::future::pending::<()>());
        Waiting {
            generation,
            task: task.abort_handle(),
            address: None,
            callback: crate::protocol::LoopbackCallback::http("127.0.0.1", 1, "/callback"),
            browser_clock: None,
        }
    }

    #[tokio::test]
    async fn an_earlier_preparation_cannot_install_its_listener_after_a_retry() {
        let live = Live::default();
        let extension = "connector";

        for retry_already_ended in [false, true] {
            let earlier = live.reserve_preparation(extension.to_string());
            let earlier_run = earlier.generation;
            let retry = live.reserve_preparation(extension.to_string());
            let retry_run = retry.generation;
            retry.start_waiting(wait_for(retry_run)).unwrap();

            if retry_already_ended {
                assert_eq!(live.cancel_waiting(extension), Some(retry_run));
            }

            assert!(earlier.start_waiting(wait_for(earlier_run)).is_err());
            if retry_already_ended {
                assert_eq!(live.waiting_run(extension), None);
            } else {
                assert_eq!(live.waiting_run(extension), Some(retry_run));
                assert_eq!(live.cancel_waiting(extension), Some(retry_run));
            }
        }
    }
}
