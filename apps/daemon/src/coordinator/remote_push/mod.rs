//! Alerts for phones that no client on them is connected for: what the daemon announces, to whom,
//! and the queue that hands each alert to the push service (`service`). An alert says only what kind
//! of event occurred, under ids that mean nothing outside this daemon; what they stand for is asked
//! of the daemon itself ([`RemotePush::resolve`]).
//!
//! - **The events are those clients are sent.** A wait is a session whose published status enters
//!   waiting for the user, a run is one recorded, each judged by its setting (`notify_*`) as of the
//!   event: the settings are followed on the same stream, in the same order. What already waits as
//!   the daemon starts, or as a phone is enrolled, is announced to nobody.
//! - **Watching never waits for sending.** One task follows the events and one hands out attempts,
//!   each of which runs on a task of its own.
//! - **Every attempt is judged again first**: the wait must still be the same one, the binding
//!   active and the alert unexpired. A repeat is safe because the service knows the occurrence.
//! - **A restart announces nothing again and swallows nothing that shows itself as new**
//!   ([`Ledger::start`]); what it goes on from is a file of its own (`file`).
mod config;
pub(crate) use config::start;

mod file;
mod ledger;
mod service;
#[cfg(test)]
mod tests;

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::Duration;

use anyhow::{ensure, Result};
use tokio::sync::broadcast::{error::RecvError, Receiver};
use tokio::sync::Notify;
use uuid::Uuid;

use crate::protocol::{Event, ScheduledRunOutcome, Session, SessionStatus, Settings};
use crate::state::AppState;

use file::LedgerFile;
use ledger::{Alert, Attempt, Ledger, RevokeOutcome, SendOutcome, Shown, WaitChange};
pub use ledger::{BindingState, Kind, Sending, Target};
use service::Operation;
pub use service::{Environment, Identity, Service, Transport};

/// How long an answer of the service is waited for.
const ANSWER_WAIT: Duration = Duration::from_secs(30);

/// The longest the queue waits between two looks at the wall clock, which a timer falls behind
/// while the machine sleeps.
const LOOK_EVERY: Duration = Duration::from_secs(60);

/// What remote alerts run with.
pub struct Setup {
    pub service: Service,
    pub identity: Identity,
    pub transport: Arc<dyn Transport>,
    /// Where the bindings and what else a restart goes on from are kept.
    pub file: PathBuf,
    /// The wall clock, in milliseconds.
    pub clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    /// From 0 to 1, a new one for each retry.
    pub jitter: Arc<dyn Fn() -> f64 + Send + Sync>,
}

/// What the app needs to enroll: which service to go to, and the binding made for it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pairing {
    pub service: Service,
    pub binding: String,
    /// In milliseconds.
    pub grant_expires_at: i64,
}

/// What an alert's occurrence stands for now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolved {
    /// The target is there, and a wait is still the same wait.
    Current(Target),
    /// The session is there, and that wait has ended.
    Over(Target),
    /// The session was archived or deleted, or the task deleted.
    Gone,
    /// Never announced to that binding, or no longer kept.
    Unknown,
}

/// Which kinds are announced, as the user's settings say.
#[derive(Debug, Clone, Copy)]
struct Switches {
    waiting: bool,
    run_failed: bool,
    run_condition_not_met: bool,
    run_started: bool,
}

impl Switches {
    fn of(settings: &Settings) -> Self {
        Self {
            waiting: settings.notify_session_waiting,
            run_failed: settings.notify_scheduled_task_failed,
            run_condition_not_met: settings.notify_scheduled_task_condition_not_met,
            run_started: settings.notify_scheduled_task_started,
        }
    }

    fn allow(self, kind: Kind) -> bool {
        match kind {
            Kind::Waiting => self.waiting,
            Kind::RunFailed => self.run_failed,
            Kind::RunConditionNotMet => self.run_condition_not_met,
            Kind::RunStarted => self.run_started,
        }
    }
}

pub struct RemotePush {
    state: Weak<AppState>,
    setup: Setup,
    file: Arc<LedgerFile>,
    ledger: Arc<Mutex<Ledger>>,
    /// Wakes the queue when something became due.
    wake: Notify,
}

/// Starts watching and sending, from where the earlier daemon left off. To be called once the
/// sessions the holders kept are adopted: what waits then is the baseline. An error, for a file that
/// does not read among others, leaves remote alerts off and that file as it is.
pub fn spawn(state: &Arc<AppState>, setup: Setup) -> Result<Arc<RemotePush>> {
    let (file, mut ledger) = LedgerFile::open(setup.file.clone())?;
    // Subscribed before the baseline is read, so that a wait beginning in between is in one of them.
    let events = state.subscribe();
    let switches = Switches::of(&state.store.get_settings()?);
    ledger.start(&shown_sessions(state)?, (setup.clock)());
    let push = Arc::new(RemotePush {
        state: Arc::downgrade(state),
        setup,
        file: Arc::new(file),
        ledger: Arc::new(Mutex::new(ledger)),
        wake: Notify::new(),
    });
    tokio::spawn(push.clone().watch(events, switches));
    tokio::spawn(push.clone().send_when_due());
    Ok(push)
}

/// How each session that is not archived is shown to clients.
fn shown_sessions(state: &AppState) -> Result<BTreeMap<String, Shown>> {
    Ok(state
        .store
        .list_sessions()?
        .into_iter()
        .filter(|session| session.status != SessionStatus::Archived)
        .map(|session| {
            let stored = session.status;
            let session = state.wire_session(session);
            let shown = shown(&session, stored);
            (session.id, shown)
        })
        .collect())
}

/// How `session`, as clients receive it, is shown, its record being at `stored`. An agent's event
/// and a session's request move the record itself to waiting; what neither the record nor a question
/// set says was read off the terminal.
fn shown(session: &Session, stored: SessionStatus) -> Shown {
    if session.status != SessionStatus::WaitingUser {
        return Shown::At(session.status);
    }
    let asked = session.pending_question_set.is_some();
    Shown::Waiting {
        on_screen: stored != SessionStatus::WaitingUser && !asked,
    }
}

impl RemotePush {
    /// The service phones are to enroll with.
    pub fn service(&self) -> &Service {
        &self.setup.service
    }

    /// Has the service make a binding for the app installation whose public key is `installation`.
    /// Nothing is sent to it until the app reports its enrollment ([`Self::report`]).
    pub async fn pair(&self, installation: &str) -> Result<Pairing> {
        ensure!(
            service::is_public_key(installation),
            "the installation's public key is not one"
        );
        ensure!(
            self.ledger().has_room(self.now()),
            "too many phones are enrolled for remote alerts"
        );
        let service = self.setup.service.clone();
        let operation = Operation::Pair {
            installation,
            topic: &service.topic,
            environment: service.environment,
        };
        let reply = self.ask(&operation).await;
        let (binding, grant_expires_at) = service::paired(reply.as_ref())?;
        {
            let mut ledger = self.ledger();
            let now = self.now();
            ensure!(
                ledger.has_room(now)
                    && ledger.binding_state(&binding, now).is_none()
                    && grant_expires_at > now
                    && grant_expires_at
                        <= now.saturating_add(ledger::GRANT_LIFE + ledger::CLOCK_SKEW),
                "pairing grant unavailable"
            );
            ledger.paired(&binding, installation, grant_expires_at, now);
        }
        self.save().await;
        Ok(Pairing {
            service,
            binding,
            grant_expires_at,
        })
    }

    /// Takes what the app says the service answered its enrollment or a refresh of its token, and
    /// answers the binding's state; `None` for a binding this daemon did not pair. `expires_at` is
    /// in milliseconds.
    pub async fn report(
        &self,
        binding: &str,
        generation: u64,
        expires_at: i64,
    ) -> Option<BindingState> {
        if generation == 0
            || expires_at <= 0
            || expires_at
                > self
                    .now()
                    .saturating_add(ledger::BINDING_LIFE + ledger::CLOCK_SKEW)
        {
            return None;
        }
        if self.status(binding).0 == Some(BindingState::Pending) {
            let reply = self.ask(&Operation::Status { binding }).await;
            if !service::enrolled(reply.as_ref(), generation, expires_at) {
                return self.status(binding).0;
            }
        }
        let state = self
            .ledger()
            .reported(binding, generation, expires_at, self.now());
        self.save().await;
        state
    }

    /// Stops sending to `binding` at once and revokes it at the service, retrying until that is
    /// confirmed; `None` for a binding this daemon does not know.
    pub async fn unbind(&self, binding: &str) -> Option<BindingState> {
        let state = self.ledger().unbind(binding, self.now());
        self.save().await;
        self.wake.notify_one();
        state
    }

    /// The state of `binding`, `None` where it is not known, and whether alerts are being sent.
    pub fn status(&self, binding: &str) -> (Option<BindingState>, Sending) {
        let ledger = self.ledger();
        (ledger.binding_state(binding, self.now()), ledger.sending())
    }

    /// What the occurrence an alert named stands for, for the binding the alert came with alone.
    pub fn resolve(&self, binding: &str, occurrence: &str) -> Result<Resolved> {
        let found = self.ledger().resolve(binding, occurrence, self.now());
        let (Some((target, current)), Some(state)) = (found, self.state.upgrade()) else {
            return Ok(Resolved::Unknown);
        };
        Ok(match standing(&state, &target)? {
            Standing::Gone => Resolved::Gone,
            Standing::Stands if current => Resolved::Current(target),
            Standing::Stands | Standing::Over => Resolved::Over(target),
        })
    }

    fn now(&self) -> i64 {
        (self.setup.clock)()
    }

    fn ledger(&self) -> MutexGuard<'_, Ledger> {
        self.ledger.lock().expect("push ledger lock poisoned")
    }

    /// Has the file say what is held in memory, and returns once it does.
    async fn save(&self) {
        let (file, ledger) = (self.file.clone(), self.ledger.clone());
        if let Err(err) = tokio::task::spawn_blocking(move || file.save(&ledger)).await {
            tracing::warn!(%err, "saving the push ledger was cut short");
        }
    }

    /// Follows the events clients are sent, until the daemon's state is gone.
    async fn watch(self: Arc<Self>, mut events: Receiver<Event>, mut switches: Switches) {
        // Whether the events alone no longer tell how the sessions are shown.
        let mut behind = false;
        loop {
            let event = match events.recv().await {
                Ok(event) => Some(event),
                Err(RecvError::Lagged(_)) => None,
                Err(RecvError::Closed) => return,
            };
            let Some(state) = self.state.upgrade() else {
                return;
            };
            match event {
                // The sessions of these go with them, without an event each.
                Some(Event::WorkspaceDeleted { .. } | Event::ProjectDeleted { .. }) => {
                    behind = true
                }
                Some(event) => self.note(&state, event, &mut switches).await,
                None => {
                    behind = true;
                    match state.store.get_settings() {
                        Ok(settings) => switches = Switches::of(&settings),
                        Err(err) => tracing::warn!(%err, "reading the settings for push failed"),
                    }
                }
            }
            if behind && events.is_empty() {
                match shown_sessions(&state) {
                    // The store may only be read ahead of no event: one still to come is older than
                    // what it says, and a wait read from both would be announced twice.
                    Ok(sessions) if events.is_empty() => {
                        behind = false;
                        self.look_again(&sessions, switches).await;
                    }
                    Ok(_) => {}
                    // Tried again after the next event.
                    Err(err) => tracing::warn!(%err, "reading the sessions for push failed"),
                }
            }
        }
    }

    async fn note(&self, state: &AppState, event: Event, switches: &mut Switches) {
        match event {
            Event::SettingsUpdated { settings } => *switches = Switches::of(&settings),
            Event::SessionUpserted { session } => {
                let stored = match state.store.get_session(&session.id) {
                    Ok(Some(stored)) => stored.status,
                    // Gone since, which its own event tells.
                    Ok(None) => return,
                    Err(err) => {
                        tracing::warn!(%err, "reading a session for push failed");
                        session.status
                    }
                };
                let shown = shown(&session, stored);
                let change = self.ledger().session_shown(&session.id, shown, self.now());
                self.wait_changed(session.id, change, *switches).await;
            }
            Event::SessionDeleted { session } => {
                let change = self.ledger().session_gone(&session);
                self.wait_changed(session, change, *switches).await;
            }
            Event::ScheduledTaskRunAdded { run } => {
                let kind = match run.outcome {
                    ScheduledRunOutcome::Failed { .. } => Kind::RunFailed,
                    ScheduledRunOutcome::ConditionNotMet { .. } => Kind::RunConditionNotMet,
                    ScheduledRunOutcome::Started { .. } => Kind::RunStarted,
                };
                let target = Target::Run {
                    task: run.task_id,
                    run: run.id,
                };
                self.announce(kind, target, *switches);
            }
            _ => {}
        }
    }

    /// Compares how the store has the `sessions` with the waits known, and announces those that are
    /// new.
    async fn look_again(&self, sessions: &BTreeMap<String, Shown>, switches: Switches) {
        let began = self.ledger().sessions_shown(sessions, self.now());
        for session in began {
            self.announce(Kind::Waiting, Target::Session { session }, switches);
        }
        self.save().await;
    }

    async fn wait_changed(&self, session: String, change: WaitChange, switches: Switches) {
        if change == WaitChange::Began {
            self.announce(Kind::Waiting, Target::Session { session }, switches);
        }
        if change != WaitChange::Unchanged {
            self.save().await;
        }
    }

    fn announce(&self, kind: Kind, target: Target, switches: Switches) {
        if switches.allow(kind) && self.ledger().occurred(kind, target, self.now()) {
            self.wake.notify_one();
        }
    }

    /// Hands out the attempts as they come due, until the daemon stops.
    async fn send_when_due(self: Arc<Self>) {
        loop {
            match self.state.upgrade() {
                Some(state) if !state.is_shutting_down() => {}
                _ => return,
            }
            let now = self.now();
            let (due, next) = {
                let mut ledger = self.ledger();
                (ledger.take_due(now), ledger.next_due())
            };
            // Before anything is sent, so that an alert on a phone still resolves after a crash. Also
            // what time alone ended, such as the last binding.
            self.save().await;
            for attempt in due {
                tokio::spawn(self.clone().attempt(attempt));
            }
            let wait = next.map_or(LOOK_EVERY, |next| {
                Duration::from_millis(next.saturating_sub(now).max(0) as u64).min(LOOK_EVERY)
            });
            tokio::select! {
                () = self.wake.notified() => {}
                () = tokio::time::sleep(wait) => {}
            }
        }
    }

    async fn attempt(self: Arc<Self>, attempt: Attempt) {
        match attempt {
            Attempt::Alert { alert, target } => self.attempt_alert(&alert, &target).await,
            Attempt::Revoke { binding } => {
                let reply = self.ask(&Operation::Revoke { binding: &binding }).await;
                let outcome = service::revoke_outcome(reply.as_ref());
                if matches!(outcome, RevokeOutcome::NotConfirmed { .. }) {
                    tracing::debug!("a push binding's revocation is not confirmed yet");
                }
                let jitter = (self.setup.jitter)();
                self.ledger()
                    .revocation_settled(&binding, outcome, self.now(), jitter);
            }
        }
        self.save().await;
        self.wake.notify_one();
    }

    async fn attempt_alert(&self, alert: &Alert, target: &Target) {
        let stands = self
            .state
            .upgrade()
            .is_some_and(|state| match standing(&state, target) {
                Ok(standing) => standing == Standing::Stands,
                Err(err) => {
                    tracing::warn!(%err, "reading what a push alert is about failed");
                    false
                }
            });
        if !stands {
            self.ledger().alert_stale(alert);
            return;
        }
        let reply = self.ask(&Operation::Send(alert)).await;
        if reply.is_none() && !self.ledger().is_live(alert, self.now()) {
            self.ledger().alert_stale(alert);
            return;
        }
        let outcome = service::send_outcome(reply.as_ref());
        if outcome == SendOutcome::Halted {
            tracing::warn!("the push service refuses this daemon, so no more alerts are sent");
        }
        let jitter = (self.setup.jitter)();
        self.ledger()
            .alert_settled(alert, outcome, self.now(), jitter);
    }

    /// Signs `operation` anew and answers what the service said, `None` where nothing came in time.
    async fn ask(&self, operation: &Operation<'_>) -> Option<crate::http_client::Reply> {
        let request = service::sign(
            &self.setup.service,
            &self.setup.identity,
            operation,
            self.now() / 1000,
            Uuid::new_v4().into_bytes(),
        );
        let request = match request {
            Ok(request) => request,
            Err(err) => {
                tracing::warn!(%err, "signing a push request failed");
                return None;
            }
        };
        let until = tokio::time::Instant::now() + ANSWER_WAIT;
        let sending = match operation {
            Operation::Send(alert) => Some((
                self.ledger.clone(),
                self.setup.clock.clone(),
                (*alert).clone(),
            )),
            _ => None,
        };
        let state = self.state.clone();
        let allowed = Box::new(move || {
            if tokio::time::Instant::now() >= until
                || !state.upgrade().is_some_and(|s| !s.is_shutting_down())
            {
                return false;
            }
            sending.is_none_or(|(ledger, clock, alert)| {
                ledger
                    .lock()
                    .expect("push ledger lock poisoned")
                    .may_send(&alert, clock())
            })
        });
        tokio::time::timeout_at(until, self.setup.transport.exchange(request, allowed))
            .await
            .ok()
            .flatten()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Standing {
    /// The session waits for the user, or the run's task is there.
    Stands,
    /// The session is there and does not wait.
    Over,
    Gone,
}

/// How `target` stands by the store.
fn standing(state: &AppState, target: &Target) -> Result<Standing> {
    Ok(match target {
        Target::Session { session } => match state.store.get_session(session)? {
            None => Standing::Gone,
            Some(session) if session.status == SessionStatus::Archived => Standing::Gone,
            Some(session) => {
                if state.wire_session(session).status == SessionStatus::WaitingUser {
                    Standing::Stands
                } else {
                    Standing::Over
                }
            }
        },
        Target::Run { task, .. } => match state.store.get_scheduled_task(task)? {
            Some(_) => Standing::Stands,
            None => Standing::Gone,
        },
    })
}
