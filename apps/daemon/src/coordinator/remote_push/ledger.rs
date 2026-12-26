//! What the daemon remembers for remote alerts: the bindings, which sessions are waiting, the
//! occurrences it announced and the alerts still to be sent. Pure bookkeeping: every method is
//! given the time, and nothing here reads the store, signs or sends.
//!
//! It is kept across restarts ([`super::file`]): the bindings, the revocations not confirmed yet,
//! the waits, the occurrences and the alerts to be sent. How sending is going is not, so a new
//! daemon tries again.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::protocol::{PushObservation, SessionStatus};

// Proposed budgets for local qualification.
const SECOND: i64 = 1000;
const MINUTE: i64 = 60 * SECOND;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;

pub(super) const GRANT_LIFE: i64 = 10 * MINUTE;
pub(super) const CLOCK_SKEW: i64 = 5 * MINUTE;
pub(super) const BINDING_LIFE: i64 = 30 * DAY;

/// How long after its occurrence an alert may still be sent; the service takes no longer one.
pub(super) const ALERT_LIFE: i64 = HOUR;
/// How often one alert is tried.
pub(super) const ATTEMPTS: u32 = 6;
/// The wait before an alert's second attempt, which doubles up to [`LONGEST_RETRY`].
pub(super) const FIRST_RETRY: i64 = 5 * SECOND;
const LONGEST_RETRY: i64 = 5 * MINUTE;
/// The longest wait between two attempts at a revocation, which are made until one is confirmed.
const LONGEST_REVOCATION_RETRY: i64 = HOUR;
/// How many alerts wait for one binding at most; a newer one is not queued beyond that.
pub(super) const QUEUED_PER_BINDING: usize = 64;
/// How many bindings the daemon holds, those over or being revoked aside. One past its expiry gives
/// way to a new one.
pub(super) const BINDINGS: usize = 16;
/// How many rounds of failed attempts in a row, whoever they were for, pause sending.
pub(super) const FAILED_ROUNDS_BEFORE_PAUSE: u32 = 5;
/// The failures within this long of a round's first are one round, so that one outage counts once
/// however many phones were being sent to.
pub(super) const ROUND: i64 = 30 * SECOND;
pub(super) const PAUSE: i64 = 15 * MINUTE;
/// How long an occurrence can be resolved.
pub(super) const OCCURRENCE_KEPT: i64 = DAY;
/// How long a binding that has ended, or was paired and never reported back, is remembered.
const ENDED_BINDING_KEPT: i64 = DAY;
/// How long past the expiry it knows the daemon keeps a binding it was not told has ended, sending it
/// nothing: the app may have renewed it at the service and not have reached this daemon since. A
/// revocation is asked for as long past the expiry, or past its request where that is later. A life
/// of a binding.
pub(super) const LAPSED_BINDING_KEPT: i64 = BINDING_LIFE;
/// How long after a restart a wait read off a session's screen is taken for the one it had before
/// (see [`Ledger::start`]).
pub(super) const RESTART_GRACE: i64 = 2 * MINUTE;

/// How a session is shown to clients.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shown {
    /// Waiting for the user. `on_screen` where only the terminal says so (a dialog on it, its
    /// title), rather than an event of the agent's or a question set.
    Waiting { on_screen: bool },
    /// At this other status.
    At(SessionStatus),
}

/// What a session being shown came to for its wait.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WaitChange {
    Began,
    /// The wait it had before the restart was found again.
    FoundAgain,
    Ended,
    Unchanged,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Wait {
    #[serde(default)]
    observation: Option<PushObservation>,
    occurrence: Option<String>,
    on_screen: bool,
}

/// A wait on the screen that a restart interrupted.
#[derive(Debug, Clone)]
struct Interrupted {
    wait: Wait,
    /// What the session is shown at since the restart; any other status shows that it moved on.
    shown: SessionStatus,
    until: i64,
}

/// What an alert is about, as the service and the phone name it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Waiting,
    RunFailed,
    RunConditionNotMet,
    RunStarted,
}

/// What an occurrence happened to. It stays on the daemon: an alert never carries it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Target {
    Session { session: String },
    Run { task: String, run: String },
}

/// One alert for one binding: everything the service is told, in the order it is sent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Alert {
    pub binding: String,
    pub occurrence: String,
    pub kind: Kind,
    /// In seconds, as every time on the wire.
    pub expires_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BindingState {
    /// Paired; the app has not reported its enrollment yet, so nothing is sent.
    Pending,
    Active,
    /// APNs refused the device token of the generation known; nothing is sent until a higher one
    /// is reported.
    NeedsToken,
    /// Asked to end. Nothing is sent, and the service has not confirmed it.
    Revoking,
    Revoked,
    /// Past its expiry. One the service did not call expired comes back with a report that renews it.
    Expired,
}

impl Binding {
    /// Whether its expiry has passed, as far as this daemon was told.
    fn has_lapsed(&self, now: i64) -> bool {
        self.expires_at <= now
    }

    /// Whether it is neither over nor being revoked, past its expiry or not.
    fn is_held(&self) -> bool {
        matches!(
            self.state,
            BindingState::Pending | BindingState::Active | BindingState::NeedsToken
        )
    }

    /// Whether an alert may be sent to it.
    fn receives(&self, now: i64) -> bool {
        self.state == BindingState::Active && !self.has_lapsed(now)
    }
}

impl BindingState {
    fn has_ended(self) -> bool {
        matches!(self, Self::Revoked | Self::Expired)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Binding {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    limited_until: Option<i64>,
    /// The public key of the app installation it was paired for.
    installation: String,
    state: BindingState,
    generation: u64,
    /// When it ends unless renewed; while it is pending, when its grant does.
    expires_at: i64,
    ended_at: Option<i64>,
    /// While revoking: how often the service was asked, when it is asked next, and until when.
    revocations: u32,
    revoke_at: i64,
    revoke_until: i64,
    #[serde(skip)]
    revoke_in_flight: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Occurrence {
    kind: Kind,
    target: Target,
    at: i64,
    recipients: BTreeSet<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Delivery {
    binding: String,
    occurrence: String,
    expires_at: i64,
    attempts: u32,
    due_at: i64,
    #[serde(skip)]
    in_flight: bool,
}

/// Whether alerts are being sent.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Sending {
    #[default]
    Ready,
    /// Paused until the time given, after attempts that kept failing. What is queued stays queued.
    Degraded { until: i64 },
    /// The service refused the daemon itself, which waiting does not mend.
    Halted,
}

/// What came of an attempt to send an alert.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SendOutcome {
    /// Submitted, or possibly so: never sent again.
    Done,
    /// Certainly not submitted, or safe to repeat because the service knows the occurrence. `after`
    /// is the least wait it asked for, in milliseconds.
    Retry { after: Option<i64> },
    /// This alert will never go through.
    Dropped,
    /// APNs refused the device token of `generation`; `None` where the answer did not say.
    TokenRefused { generation: Option<u64> },
    /// The binding is over at the service.
    Ended(BindingState),
    /// The service refuses the daemon.
    Halted,
}

/// What came of an attempt to revoke a binding.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RevokeOutcome {
    Ended(BindingState),
    NotConfirmed {
        /// How long the service asks to be left alone for, in milliseconds.
        after: Option<i64>,
    },
}

/// Something to be sent now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Attempt {
    Alert { alert: Alert, target: Target },
    Revoke { binding: String },
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Ledger {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) pair_retry_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    daemon_limit: Option<i64>,
    bindings: BTreeMap<String, Binding>,
    /// The sessions shown waiting for the user.
    waits: BTreeMap<String, Wait>,
    /// The waits a restart interrupted and that have not been seen since.
    #[serde(skip)]
    interrupted: BTreeMap<String, Interrupted>,
    occurrences: BTreeMap<String, Occurrence>,
    deliveries: Vec<Delivery>,
    #[serde(skip)]
    sending: Sending,
    #[serde(skip)]
    failed_rounds: u32,
    /// Until when a failure belongs to the latest failed round.
    #[serde(skip)]
    round_until: i64,
}

pub(super) fn ownership_tag(occurrence: &str, binding: &str) -> String {
    format!("{:x}", Sha256::digest(format!("{occurrence}\n{binding}")))
}

impl Ledger {
    /// Takes the sessions as they are shown when the daemon starts as the baseline: what waits then
    /// is not new.
    ///
    /// A wait that only the terminal told of can be missing from it: its screen is read again, or
    /// drawn again by the agent, a moment after the terminal is taken over. So such a wait of the
    /// earlier daemon's stays open for [`RESTART_GRACE`], and ends early once the session is shown
    /// at another status than now. An agent's event or a question set is stored, so one that comes
    /// after the start is always a new wait.
    pub fn start(&mut self, sessions: &BTreeMap<String, Shown>, now: i64) {
        let before = std::mem::take(&mut self.waits);
        for (session, wait) in before {
            match sessions.get(&session) {
                Some(Shown::Waiting { .. }) => {
                    self.waits.insert(session, wait);
                }
                Some(Shown::At(shown)) if wait.on_screen => {
                    let interrupted = Interrupted {
                        wait,
                        shown: *shown,
                        until: now + RESTART_GRACE,
                    };
                    self.interrupted.insert(session, interrupted);
                }
                _ => {}
            }
        }
        for (session, shown) in sessions {
            if let Shown::Waiting { on_screen } = *shown {
                let wait = self.waits.entry(session.clone()).or_insert(Wait {
                    observation: None,
                    occurrence: None,
                    on_screen,
                });
                wait.on_screen = on_screen;
            }
        }
    }

    /// Notes how `session` is shown now.
    pub fn session_shown(&mut self, session: &str, shown: Shown, now: i64) -> WaitChange {
        let on_screen = match shown {
            Shown::Waiting { on_screen } => on_screen,
            Shown::At(status) => {
                if self
                    .interrupted
                    .get(session)
                    .is_some_and(|interrupted| interrupted.shown != status)
                {
                    self.interrupted.remove(session);
                }
                return self.wait_ended(session);
            }
        };
        if let Some(wait) = self.waits.get_mut(session) {
            wait.on_screen = on_screen;
            return WaitChange::Unchanged;
        }
        let found = self
            .interrupted
            .remove(session)
            .filter(|interrupted| on_screen && now < interrupted.until);
        let (wait, change) = match found {
            Some(interrupted) => (interrupted.wait, WaitChange::FoundAgain),
            None => {
                let wait = Wait {
                    observation: None,
                    occurrence: None,
                    on_screen,
                };
                (wait, WaitChange::Began)
            }
        };
        self.waits.insert(session.to_string(), wait);
        change
    }

    fn wait_ended(&mut self, session: &str) -> WaitChange {
        let Some(wait) = self.waits.remove(session) else {
            return WaitChange::Unchanged;
        };
        self.deliveries.retain(|delivery| {
            delivery.in_flight || Some(&delivery.occurrence) != wait.occurrence.as_ref()
        });
        WaitChange::Ended
    }

    /// Notes that `session` is gone.
    pub fn session_gone(&mut self, session: &str) -> WaitChange {
        self.interrupted.remove(session);
        self.wait_ended(session)
    }

    pub fn waiting_ids(&self) -> BTreeSet<String> {
        self.waits
            .keys()
            .chain(self.interrupted.keys())
            .cloned()
            .collect()
    }

    pub fn observation(&self, session: &str) -> Option<PushObservation> {
        self.waits.get(session)?.observation.clone()
    }

    /// An address that has not received the activation reply yet can recognize its remote path
    /// without learning any other phone's binding. The tag changes with every occurrence.
    pub fn observe(
        &mut self,
        kind: Kind,
        target: Target,
        enabled: bool,
        now: i64,
    ) -> PushObservation {
        let occurrence = Uuid::new_v4().to_string();
        let tags = self
            .bindings
            .iter()
            .filter(|(id, b)| {
                self.limited_until(id, now).is_none()
                    && matches!(b.state, BindingState::Active | BindingState::NeedsToken)
                    && !b.has_lapsed(now)
            })
            .map(|(id, _)| ownership_tag(&occurrence, id))
            .collect();
        let observation = PushObservation { occurrence, tags };
        if let Target::Session { session } = &target {
            if let Some(wait) = self.waits.get_mut(session) {
                wait.observation = Some(observation.clone());
            }
        }
        if enabled {
            self.enqueue(kind, target, observation.occurrence.clone(), now);
        }
        observation
    }

    #[cfg(test)]
    pub fn occurred(&mut self, kind: Kind, target: Target, now: i64) -> bool {
        self.enqueue(kind, target, Uuid::new_v4().to_string(), now)
    }

    fn enqueue(&mut self, kind: Kind, target: Target, id: String, now: i64) -> bool {
        self.sweep(now);
        if self.sending == Sending::Halted {
            return false;
        }
        let recipients: BTreeSet<String> = self
            .bindings
            .iter()
            .filter(|(id, binding)| {
                self.limited_until(id, now).is_none()
                    && binding.receives(now)
                    && self
                        .deliveries
                        .iter()
                        .filter(|delivery| delivery.binding == **id)
                        .count()
                        < QUEUED_PER_BINDING
            })
            .map(|(id, _)| id.clone())
            .collect();
        if recipients.is_empty() {
            return false;
        }
        if let Target::Session { session } = &target {
            if let Some(wait) = self.waits.get_mut(session) {
                wait.occurrence = Some(id.clone());
            }
        }
        self.deliveries
            .extend(recipients.iter().map(|binding| Delivery {
                binding: binding.clone(),
                occurrence: id.clone(),
                expires_at: now + ALERT_LIFE,
                attempts: 0,
                due_at: now,
                in_flight: false,
            }));
        self.occurrences.insert(
            id,
            Occurrence {
                kind,
                target,
                at: now,
                recipients,
            },
        );
        true
    }

    /// A queued attempt may have been withdrawn while its task waited for an I/O thread.
    pub fn may_send(&self, alert: &Alert, now: i64) -> bool {
        self.sending == Sending::Ready && self.is_live(alert, now)
    }

    pub fn is_live(&self, alert: &Alert, now: i64) -> bool {
        self.binding_state(&alert.binding, now) == Some(BindingState::Active)
            && self.is_current(&alert.occurrence)
            && self.deliveries.iter().any(|d| {
                d.in_flight
                    && d.binding == alert.binding
                    && d.occurrence == alert.occurrence
                    && now < d.expires_at
            })
    }

    /// What is to be sent now, marked as on its way: at most one alert for each binding, so that a
    /// recipient that is slow or fails holds back no other, and every revocation that is due,
    /// whether or not alerts are being sent.
    pub fn take_due(&mut self, now: i64) -> Vec<Attempt> {
        self.sweep(now);
        let mut attempts = Vec::new();
        for (id, binding) in &mut self.bindings {
            if binding.state == BindingState::Revoking
                && !binding.revoke_in_flight
                && binding.revoke_at <= now
            {
                binding.revoke_in_flight = true;
                attempts.push(Attempt::Revoke {
                    binding: id.clone(),
                });
            }
        }
        if self.sending != Sending::Ready {
            return attempts;
        }
        let mut busy = self.bindings_in_flight();
        for delivery in &mut self.deliveries {
            if delivery.due_at > now || busy.contains(&delivery.binding) {
                continue;
            }
            let Some(occurrence) = self.occurrences.get(&delivery.occurrence) else {
                continue;
            };
            busy.insert(delivery.binding.clone());
            delivery.in_flight = true;
            delivery.attempts += 1;
            attempts.push(Attempt::Alert {
                alert: Alert {
                    binding: delivery.binding.clone(),
                    occurrence: delivery.occurrence.clone(),
                    kind: occurrence.kind,
                    expires_at: delivery.expires_at / SECOND,
                },
                target: occurrence.target.clone(),
            });
        }
        attempts
    }

    /// When [`Self::take_due`] next has something, as far as is known now. What waits for an attempt
    /// on its way is due once that is settled.
    pub fn next_due(&self) -> Option<i64> {
        let busy = self.bindings_in_flight();
        let revocations = self
            .bindings
            .values()
            .filter(|binding| binding.state == BindingState::Revoking && !binding.revoke_in_flight)
            .map(|binding| binding.revoke_at);
        let alerts = self
            .deliveries
            .iter()
            .filter(|delivery| !busy.contains(&delivery.binding))
            .map(|delivery| match self.sending {
                Sending::Degraded { until } => delivery.due_at.max(until),
                _ => delivery.due_at,
            });
        revocations.chain(alerts).min()
    }

    fn bindings_in_flight(&self) -> BTreeSet<String> {
        self.deliveries
            .iter()
            .filter(|delivery| delivery.in_flight)
            .map(|delivery| delivery.binding.clone())
            .collect()
    }

    /// Notes what came of sending `alert`. `jitter`, from 0 to 1, spreads the retries.
    pub fn alert_settled(&mut self, alert: &Alert, outcome: SendOutcome, now: i64, jitter: f64) {
        let Alert {
            binding,
            occurrence,
            ..
        } = alert;
        match outcome {
            SendOutcome::Done | SendOutcome::Dropped => {
                self.failed_rounds = 0;
                self.forget_delivery(binding, occurrence);
            }
            SendOutcome::Retry { after } => {
                self.retry(binding, occurrence, after.unwrap_or(0), now, jitter);
                self.attempt_failed(now);
            }
            SendOutcome::TokenRefused { generation } => {
                self.failed_rounds = 0;
                if self.token_refused(binding, generation) {
                    self.forget_deliveries_to(binding);
                } else {
                    // The app has registered another token since: the answer is about the old one.
                    self.retry(binding, occurrence, 0, now, jitter);
                }
            }
            SendOutcome::Ended(state) => {
                self.failed_rounds = 0;
                self.end_binding(binding, state, now);
            }
            SendOutcome::Halted => {
                self.sending = Sending::Halted;
                self.failed_rounds = 0;
                self.deliveries.clear();
            }
        }
    }

    /// Drops an alert that [`Self::take_due`] handed out and that turned out to be stale.
    pub fn alert_stale(&mut self, alert: &Alert) {
        self.forget_delivery(&alert.binding, &alert.occurrence);
    }

    fn retry(&mut self, binding: &str, occurrence: &str, after: i64, now: i64, jitter: f64) {
        let current = self.is_current(occurrence);
        self.deliveries.retain_mut(|delivery| {
            if delivery.binding != binding || delivery.occurrence != occurrence {
                return true;
            }
            delivery.in_flight = false;
            delivery.due_at = now + backoff(delivery.attempts, LONGEST_RETRY, jitter).max(after);
            current && delivery.attempts < ATTEMPTS && delivery.due_at < delivery.expires_at
        });
    }

    /// Marks the binding as in need of a token and answers `true`, unless a higher generation than
    /// the one refused is known.
    fn token_refused(&mut self, id: &str, refused: Option<u64>) -> bool {
        let Some(binding) = self.bindings.get_mut(id) else {
            return true;
        };
        let refused = refused.unwrap_or(binding.generation);
        if refused < binding.generation {
            return false;
        }
        binding.generation = refused;
        if binding.state == BindingState::Active {
            binding.state = BindingState::NeedsToken;
        }
        true
    }

    /// Counts a failed attempt, and pauses sending once rounds of them have kept failing. The count
    /// stands through the pause, so that the first round after it that fails too pauses again.
    fn attempt_failed(&mut self, now: i64) {
        if self.failed_rounds > 0 && now < self.round_until {
            return;
        }
        self.failed_rounds += 1;
        self.round_until = now + ROUND;
        if self.failed_rounds >= FAILED_ROUNDS_BEFORE_PAUSE && self.sending == Sending::Ready {
            self.sending = Sending::Degraded { until: now + PAUSE };
        }
    }

    fn forget_delivery(&mut self, binding: &str, occurrence: &str) {
        self.deliveries
            .retain(|delivery| delivery.binding != binding || delivery.occurrence != occurrence);
    }

    fn forget_deliveries_to(&mut self, binding: &str) {
        self.deliveries
            .retain(|delivery| delivery.binding != binding);
    }

    pub(super) fn limited_until(&self, id: &str, now: i64) -> Option<i64> {
        self.bindings
            .get(id)?
            .limited_until
            .max(self.daemon_limit)
            .filter(|at| *at > now)
    }

    pub(super) fn limit(&mut self, id: &str, until: i64, all: bool) -> Vec<String> {
        if all {
            self.daemon_limit = Some(until);
        }
        let mut limited = Vec::new();
        for (name, binding) in &mut self.bindings {
            if all || name == id {
                binding.limited_until = Some(until);
                limited.push(name.clone());
            }
        }
        self.deliveries.retain(|d| !all && d.binding != id);
        limited
    }

    pub fn sending(&self) -> Sending {
        self.sending
    }

    /// Whether another binding may be paired.
    pub fn has_room(&mut self, now: i64) -> bool {
        self.sweep(now);
        self.bindings
            .values()
            .filter(|binding| binding.is_held() && !binding.has_lapsed(now))
            .count()
            < BINDINGS
    }

    /// Forgets the bindings longest past their expiry until there is room for one more. Nothing is
    /// lost to a phone still enrolled at the service: its next report is answered as unknown, and it
    /// enrolls again.
    fn make_room(&mut self, now: i64) {
        loop {
            let held = self.bindings.values().filter(|binding| binding.is_held());
            if held.count() < BINDINGS {
                return;
            }
            let lapsed = self
                .bindings
                .iter()
                .filter(|(_, binding)| binding.is_held() && binding.has_lapsed(now))
                .min_by_key(|(_, binding)| binding.expires_at)
                .map(|(id, _)| id.clone());
            let Some(id) = lapsed else {
                return;
            };
            self.bindings.remove(&id);
            self.forget_deliveries_to(&id);
        }
    }

    /// Notes a binding the service made for `installation`. That it did shows it takes this
    /// daemon's requests, so sending resumes if it was halted.
    pub fn paired(&mut self, id: &str, installation: &str, grant_expires_at: i64, now: i64) {
        self.make_room(now);
        self.bindings.insert(
            id.to_string(),
            Binding {
                limited_until: None,
                installation: installation.to_string(),
                state: BindingState::Pending,
                generation: 0,
                expires_at: grant_expires_at,
                ended_at: None,
                revocations: 0,
                revoke_at: 0,
                revoke_until: 0,
                revoke_in_flight: false,
            },
        );
        if self.sending == Sending::Halted {
            self.sending = Sending::Ready;
        }
    }

    /// Notes what the app reports the service answered its enrollment or refresh, and answers the
    /// binding's state; `None` for a binding this daemon did not pair. The highest generation
    /// stands, so a report that arrives late changes nothing, and one that is over stays so. One past
    /// its expiry that is renewed is sent what happens from then on, and nothing from before.
    pub fn reported(
        &mut self,
        id: &str,
        generation: u64,
        expires_at: i64,
        now: i64,
    ) -> Option<BindingState> {
        self.sweep(now);
        let binding = self.bindings.get_mut(id)?;
        let first = binding.state == BindingState::Pending;
        if !binding.is_held() || (!first && generation < binding.generation) {
            return self.binding_state(id, now);
        }
        if first || generation > binding.generation {
            binding.state = BindingState::Active;
            binding.generation = generation;
            binding.expires_at = expires_at;
        } else {
            binding.expires_at = binding.expires_at.max(expires_at);
        }
        if first {
            // The service ended the installation's earlier bindings as it enrolled this one.
            let installation = binding.installation.clone();
            let earlier: Vec<String> = self
                .bindings
                .iter()
                .filter(|(other, binding)| {
                    *other != id
                        && binding.installation == installation
                        && binding.state != BindingState::Pending
                })
                .map(|(other, _)| other.clone())
                .collect();
            for other in earlier {
                self.end_binding(&other, BindingState::Revoked, now);
            }
        }
        self.binding_state(id, now)
    }

    /// Stops sending to a binding at once and has the service asked to revoke it, and answers its
    /// state; `None` for one this daemon does not know. One past the expiry known here is revoked all
    /// the same, since the service may have renewed it.
    pub fn unbind(&mut self, id: &str, now: i64) -> Option<BindingState> {
        let binding = self.bindings.get_mut(id)?;
        if !binding.state.has_ended() {
            binding.state = BindingState::Revoking;
            binding.revoke_at = now;
            binding.revoke_until = binding.expires_at.max(now) + LAPSED_BINDING_KEPT;
            self.forget_deliveries_to(id);
        }
        self.binding_state(id, now)
    }

    /// Notes what came of asking the service to revoke a binding.
    pub fn revocation_settled(&mut self, id: &str, outcome: RevokeOutcome, now: i64, jitter: f64) {
        match outcome {
            RevokeOutcome::Ended(state) => self.end_binding(id, state, now),
            RevokeOutcome::NotConfirmed { after } => {
                if let Some(binding) = self.bindings.get_mut(id) {
                    binding.revoke_in_flight = false;
                    binding.revocations += 1;
                    let wait = backoff(binding.revocations, LONGEST_REVOCATION_RETRY, jitter);
                    binding.revoke_at = now + wait.max(after.unwrap_or(0));
                }
            }
        }
    }

    /// Whether there is anything to keep: without a binding nobody is told of anything.
    pub fn is_empty(&self) -> bool {
        self.bindings.is_empty() && self.pair_retry_at.is_none() && self.daemon_limit.is_none()
    }

    /// The state of a binding as a client is told it; `None` for one this daemon does not know.
    pub fn binding_state(&self, id: &str, now: i64) -> Option<BindingState> {
        let binding = self.bindings.get(id)?;
        let enrolled = matches!(
            binding.state,
            BindingState::Active | BindingState::NeedsToken
        );
        Some(if enrolled && binding.has_lapsed(now) {
            BindingState::Expired
        } else {
            binding.state
        })
    }

    fn end_binding(&mut self, id: &str, state: BindingState, now: i64) {
        if let Some(binding) = self.bindings.get_mut(id) {
            if !binding.state.has_ended() {
                binding.state = state;
                binding.ended_at = Some(now);
            }
        }
        self.forget_deliveries_to(id);
    }

    /// What `occurrence` happened to, and whether that still stands as far as is known here;
    /// `None` unless it was announced to `binding` and is still kept.
    pub fn resolve(&mut self, binding: &str, occurrence: &str, now: i64) -> Option<(Target, bool)> {
        self.sweep(now);
        let found = self
            .occurrences
            .get(occurrence)
            .filter(|found| found.recipients.contains(binding))?;
        Some((found.target.clone(), self.is_current(occurrence)))
    }

    /// Whether the event still stands: a run always does, a wait only until it ends.
    fn is_current(&self, occurrence: &str) -> bool {
        match self.occurrences.get(occurrence).map(|found| &found.target) {
            Some(Target::Session { session }) => {
                let wait = self.waits.get(session);
                wait.and_then(|wait| wait.occurrence.as_deref()) == Some(occurrence)
            }
            Some(Target::Run { .. }) => true,
            None => false,
        }
    }

    /// Drops what time has ended.
    fn sweep(&mut self, now: i64) {
        self.pair_retry_at = self.pair_retry_at.filter(|at| *at > now);
        self.daemon_limit = self.daemon_limit.filter(|at| *at > now);
        if matches!(self.sending, Sending::Degraded { until } if until <= now) {
            self.sending = Sending::Ready;
        }
        self.interrupted
            .retain(|_, interrupted| now < interrupted.until);
        self.occurrences
            .retain(|_, occurrence| now < occurrence.at + OCCURRENCE_KEPT);
        self.bindings.retain(|_, binding| {
            let forgotten_at = match (binding.state, binding.ended_at) {
                (_, Some(ended_at)) => ended_at + ENDED_BINDING_KEPT,
                (BindingState::Pending, _) => binding.expires_at + ENDED_BINDING_KEPT,
                (BindingState::Revoking, _) => binding.revoke_until,
                _ => binding.expires_at + LAPSED_BINDING_KEPT,
            };
            now < forgotten_at
        });
        let bindings = &self.bindings;
        self.deliveries.retain(|delivery| {
            let received = bindings
                .get(&delivery.binding)
                .is_some_and(|binding| binding.receives(now));
            delivery.in_flight || (received && now < delivery.expires_at)
        });
    }
}

/// The wait after attempt number `attempts`: doubling up to `longest`, and up to half as long again
/// by `jitter`, from 0 to 1.
fn backoff(attempts: u32, longest: i64, jitter: f64) -> i64 {
    let doublings = attempts.saturating_sub(1).min(16);
    let wait = (FIRST_RETRY << doublings).min(longest);
    wait + (wait as f64 / 2.0 * jitter.clamp(0.0, 1.0)) as i64
}
