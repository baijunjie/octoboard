//! What the daemon holds in memory about connectors' OAuth sign-ins: the browser sign-ins waiting
//! for their answer, the connectors each launch was given (the only ones its token may forward
//! to), and for each launch forwarding to a server the session the server gave it.
//! Nothing here outlives the daemon: a sign-in waiting when it stops is lost (the user signs in
//! again), and a server's session is started afresh by the agent's next `initialize`.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard, PoisonError};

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
}

/// The session a connector's server gave one launch, and the protocol version it answered with.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RemoteSession {
    pub session_id: Option<String>,
    pub protocol_version: Option<String>,
}

#[derive(Default)]
pub struct Live {
    waiting: Mutex<HashMap<String, Waiting>>,
    next_generation: Mutex<u64>,
    /// The ids of the connectors each launch was given, by its MCP token.
    granted: Mutex<HashMap<String, HashSet<String>>>,
    /// By the launch's MCP token and the connector's id.
    sessions: Mutex<HashMap<(String, String), RemoteSession>>,
    /// Held across a refresh, so that two requests finding the token run out refresh it once.
    pub refreshing: tokio::sync::Mutex<()>,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Live {
    /// A generation for a sign-in about to wait.
    pub fn next_generation(&self) -> u64 {
        let mut next = locked(&self.next_generation);
        *next += 1;
        *next
    }

    /// Records `waiting` as the connector `extension`'s sign-in, ending the one it replaces;
    /// the run (generation) of the one replaced, if there was one.
    pub fn start_waiting(&self, extension: &str, waiting: Waiting) -> Option<u64> {
        locked(&self.waiting)
            .insert(extension.to_string(), waiting)
            .map(|earlier| {
                earlier.task.abort();
                earlier.generation
            })
    }

    /// The run (generation) of the sign-in to the connector `extension` that waits for the
    /// browser, if one does.
    pub fn waiting_run(&self, extension: &str) -> Option<u64> {
        locked(&self.waiting)
            .get(extension)
            .map(|waiting| waiting.generation)
    }

    /// The callback the sign-in to the connector `extension` that waits for the browser waits on,
    /// if one waits.
    pub fn waiting_callback(&self, extension: &str) -> Option<crate::protocol::LoopbackCallback> {
        locked(&self.waiting)
            .get(extension)
            .map(|waiting| waiting.callback.clone())
    }

    /// The plugin `package`'s servers whose sign-in waits for the browser, each with the address
    /// that sign-in is for.
    pub fn waiting_servers(&self, package: &str) -> Vec<(String, Option<String>)> {
        let prefix = format!("{package}/");
        locked(&self.waiting)
            .iter()
            .filter_map(|(key, waiting)| {
                Some((
                    key.strip_prefix(&prefix)?.to_string(),
                    waiting.address.clone(),
                ))
            })
            .collect()
    }

    /// Ends the connector `extension`'s waiting sign-in; its run (generation), if one was waiting.
    pub fn cancel_waiting(&self, extension: &str) -> Option<u64> {
        locked(&self.waiting).remove(extension).map(|waiting| {
            waiting.task.abort();
            waiting.generation
        })
    }

    /// Forgets the connector `extension`'s sign-in of `generation` once it has ended; whether it
    /// was still the one waiting (a later sign-in replacing it is left alone).
    pub fn end_waiting(&self, extension: &str, generation: u64) -> bool {
        let mut waiting = locked(&self.waiting);
        if waiting
            .get(extension)
            .is_some_and(|waiting| waiting.generation == generation)
        {
            waiting.remove(extension);
            return true;
        }
        false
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
