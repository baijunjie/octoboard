//! `AppState`'s side of the per-session write queues in [`super::outbox`]: queuing a message,
//! flushing the queue into the running agent, the holds on a queue, and the reasons nothing is
//! written into a session for now.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::Result;

use super::outbox::{ComposerLeft, Drain, FirstTicket, HoldKind, OwnQueued, PromptSignal, Ticket};
use crate::messaging::texts::SenderNote;
use crate::protocol::{
    notice_code, AgentId, CodedError, Event, Notice, QueuedMessageFailureKind, SessionStatus,
};
use crate::session::dialogs::Sighting;
use crate::session::{LiveSession, ToldLost};
use crate::state::composer::{failure_of, failure_of_notice, Outcome};
use crate::state::AppState;

/// Why a held queue's messages were dropped when a planned stop had saved the queues first.
const HELD_STOPPING: &str =
    "the daemon is stopping and had already saved its queued messages for the next daemon";

/// Why a held queue's messages with images or a slash command were dropped: another session
/// cannot be written them as text.
pub(crate) const HELD_SHAPED: &str =
    "they carry images or a slash command, which cannot be handed to another session as text";

/// A session's queue paused by [`AppState::pause_outbox`].
pub struct OutboxPause {
    state: crate::state::DaemonState,
    id: String,
}

impl Drop for OutboxPause {
    fn drop(&mut self) {
        self.state.outbox.resume(&self.id);
        // Whatever was queued meanwhile waited on this; nothing else is coming to release it.
        if let Ok(session) = self.state.session_record(&self.id) {
            let status = self.state.agent_status(&session);
            self.state.spawn_flush_outbox(&self.id, status);
        }
    }
}

/// A session's first message, whose place is reserved before the session exists. The pause lives
/// until normal delivery has accepted it, or a failed handoff drops the reservation.
pub(crate) struct FirstMessage {
    pause: OutboxPause,
    ticket: Option<FirstTicket>,
}

impl FirstMessage {
    pub(crate) fn id(&self) -> &str {
        &self.pause.id
    }

    pub(crate) fn enqueue(&mut self, text: &str) -> Result<Ticket> {
        let first = self
            .ticket
            .take()
            .ok_or_else(|| anyhow::anyhow!("the first message was already queued"))?;
        self.pause.state.outbox.push_first(first, text)
    }
}

impl Drop for FirstMessage {
    fn drop(&mut self) {
        if let Some(first) = self.ticket.take() {
            self.pause.state.outbox.cancel_first(first);
        }
    }
}

/// Why nothing is written into a running session for now; see [`AppState::write_hold`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteHold {
    /// The agent has not yet sent the signal that it is past its startup screens: its first hook,
    /// or for Codex its first terminal title; for Claude Code also bracketed paste coming on.
    Starting,
    /// The agent's folder-trust confirmation is up and has not been answered.
    TrustConfirmation,
    /// The agent is showing a dialog only the user can answer, which a message's paste and Enter
    /// would answer destructively; see [`crate::session::dialogs`].
    AgentDialog(crate::session::dialogs::Dialog),
    /// Codex's terminal title says it is waiting on the user.
    AgentAction,
    /// The agent stopped on an error and may be showing a prompt only the user can answer; held for
    /// [`crate::session::AGENT_ERROR_SETTLE`] or until a prompt is sent there, whichever is first.
    AgentError,
    /// The session is being handed off to another agent.
    Handoff,
    /// The session is being restarted for a change of its account's sharing, and is resumed
    /// afterwards.
    SharingChange,
    /// A turn stopped on the account's usage limit, and every write would open another that fails
    /// the same way; see [`crate::messaging::usage_limit`].
    UsageLimit,
    /// A message written into it was not sent and is still in its input box.
    UnsentMessage,
    /// A native submission may have been accepted; it must not be submitted again.
    SubmissionUncertain,
}

impl WriteHold {
    pub fn code(self) -> &'static str {
        match self {
            Self::Starting => "starting",
            Self::TrustConfirmation => "trust_confirmation",
            Self::AgentDialog(_) => "agent_dialog",
            Self::AgentAction => "agent_action",
            Self::AgentError => "agent_error",
            Self::Handoff => "handoff",
            Self::SharingChange => "sharing_change",
            Self::UsageLimit => "usage_limit",
            Self::UnsentMessage => "unsent_message",
            Self::SubmissionUncertain => "submission_uncertain",
        }
    }

    /// Which dialog, for [`Self::AgentDialog`].
    pub fn dialog(self) -> Option<&'static str> {
        match self {
            Self::AgentDialog(dialog) => Some(dialog.code),
            _ => None,
        }
    }
}

/// A session's queue held by [`AppState::hold_outbox`]. While it lives the queue is kept, whatever
/// becomes of the session's process. Dropping it ends the hold, and where the queue goes depends on
/// whether the holder has named a successor ([`Self::forward_to`]): to the successor, in order,
/// or, without one, to the session itself if it is still running and nowhere if it is not, since a
/// session without a process takes nothing and would leave the queue stranded. A queue dropped for
/// that is announced as `handoff_messages_dropped`, or as `sharing_messages_dropped` for a hold taken
/// for a sharing change ([`AppState::hold_outbox_for_sharing`]): these are messages held back, never
/// ones part-written into a terminal, so the notice says nothing of an input line. One a restart
/// held ([`AppState::hold_outbox_for_restart`]) goes as what is queued for any process that ends
/// goes, with nothing announced.
pub struct OutboxHold {
    state: crate::state::DaemonState,
    id: String,
    kind: HoldKind,
    successor: std::sync::Mutex<Option<String>>,
}

impl std::fmt::Debug for OutboxHold {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OutboxHold")
            .field("id", &self.id)
            .field("kind", &self.kind)
            .finish_non_exhaustive()
    }
}

impl OutboxHold {
    /// From now on whatever is queued for the held session goes to `successor` when the hold ends.
    pub fn forward_to(&self, successor: &str) {
        *self.successor.lock().expect("hold lock poisoned") = Some(successor.to_string());
    }
}

impl Drop for OutboxHold {
    fn drop(&mut self) {
        let successor = self.successor.lock().expect("hold lock poisoned").take();
        let for_sharing = self.kind == HoldKind::Sharing;
        let target = match &successor {
            // Already where it is to go.
            Some(successor) if *successor == self.id => successor,
            Some(successor) => {
                // A message with images or a slash command cannot be written as text to another
                // session, so it counts as lost.
                let (taken, shaped) = self.state.outbox.take_counting_shaped(&self.id);
                self.state
                    .tell_held_dropped(successor, shaped, for_sharing, Some(HELD_SHAPED));
                let mut lost = 0;
                for (text, _) in taken {
                    if self.state.outbox.push(successor, &text).is_none() {
                        lost += 1;
                    }
                }
                // Too late for the successor: a planned stop has saved the queues already.
                self.state
                    .tell_held_dropped(successor, lost, for_sharing, Some(HELD_STOPPING));
                successor
            }
            None => &self.id,
        };
        self.state.outbox.release_hold(&self.id);
        let record = self.state.store.get_session(target).ok().flatten();
        // Judged by the process as well as the status: between a process leaving the live map and
        // the exit being saved the record still reads running.
        let writable = record
            .filter(|record| !record.status.has_no_process())
            .filter(|_| self.state.live_session(target).is_some());
        let Some(record) = writable else {
            // A successor being launched is no process yet but will be: a resume saves it running
            // and queues its instruction first. The launch flushes what is queued, and
            // `AppState::remove_live` forgets it if the launch fails.
            if successor.is_some() && self.state.is_launching(target) {
                return;
            }
            // Nothing to write to, and a queue left in the map would be replayed on a later resume.
            if self.kind == HoldKind::Restart {
                let dropped = self.state.outbox.forget(target);
                if dropped > 0 {
                    tracing::warn!(session = %target, dropped, "the session ended with messages still queued");
                }
            } else {
                self.state.drop_held_queue(target, for_sharing);
            }
            return;
        };
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            let (state, id) = (self.state.daemon_state(), target.clone());
            let status = state.agent_status(&record);
            runtime.spawn_blocking(move || state.flush_outbox(&id, status));
        }
    }
}

#[cfg(test)]
thread_local! {
    // Draw a fixture's screen after its message was written, before its send wait expires.
    static ON_SEND_WAIT: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
}

/// Runs `act` on this thread once the next message has been written, before the wait for the agent
/// to report sending it.
#[cfg(test)]
pub(crate) fn on_next_send_wait(act: impl FnOnce() + 'static) {
    ON_SEND_WAIT.with(|on_wait| *on_wait.borrow_mut() = Some(Box::new(act)));
}

/// A running session's prompts as its hooks report them, for the outbox to tell a message the agent
/// sent from one it left in the input box.
struct HookPrompts<'a> {
    state: &'a AppState,
    live: &'a LiveSession,
    notes: &'a FlushNotes,
}

/// What the drains of one flush tell of themselves, for what the flush says after them.
#[derive(Default)]
struct FlushNotes {
    /// The composer's messages whose rows a drain marked back in their queue
    /// ([`PromptSignal::composer_outcome`]): a notice of one says so (`Notice::back_in_queue`).
    back: Mutex<HashSet<Ticket>>,
    /// A drain began a pass over the queue ([`PromptSignal::drain_pass_begun`]).
    passed: AtomicBool,
    /// Another drain held the queue ([`PromptSignal::drained_elsewhere`]): what waits on the input
    /// box is for that drain's flush to say.
    elsewhere: AtomicBool,
}

impl FlushNotes {
    /// Whether the row of the composer's message `ticket` was marked back in this flush.
    fn back(&self, ticket: Ticket) -> bool {
        self.back
            .lock()
            .expect("flush notes lock poisoned")
            .contains(&ticket)
    }
}

impl HookPrompts<'_> {
    /// Places the composer's message `ticket` in its queue by what became of it, `left`; says
    /// whether its row was marked back.
    fn place_composer_message(&self, ticket: Ticket, left: ComposerLeft) -> bool {
        let (id, agent) = (&self.live.id, self.live.agent);
        // As the notice the session is told with, its English text included.
        let notice = |notice: Notice| {
            failure_of_notice(notice.code.as_str(), notice.params, &notice.message)
        };
        match left {
            ComposerLeft::Written => self.state.composer_outcome(id, ticket, Outcome::Written),
            // Back in the queue as not delivered while its submit key is retried; a prompt
            // reported before the retry has run takes it out again (`composer_unsent_sent`).
            ComposerLeft::Unsent => {
                let marked = self.state.composer_not_carried_out(
                    id,
                    ticket,
                    notice(unsent_notice(agent, true)),
                );
                self.state.composer_note_unsent(id, ticket);
                marked
            }
            // A report of it sent later is found by its text (`LiveSession::note_left_in_box`), the
            // messages written after it being sent first.
            ComposerLeft::LeftWhole => {
                self.state
                    .composer_not_carried_out(id, ticket, notice(unsent_notice(agent, true)))
            }
            // Its first pieces are in the box, so it counts as written, its files the agent's to
            // read; but the prompt that sends the box carries only them, so it is never noted as
            // the unsent message a later report takes out of the queue again.
            ComposerLeft::LeftInPart => self.state.composer_not_carried_out(
                id,
                ticket,
                notice(left_in_part_notice(agent, true)),
            ),
            ComposerLeft::Diverted => {
                self.state
                    .composer_not_carried_out(id, ticket, notice(diverted_notice(agent)))
            }
            ComposerLeft::WentElsewhere(text) => {
                let error = crate::messaging::delivery::not_delivered_error(agent, &text);
                error.downcast_ref::<CodedError>().is_some_and(|error| {
                    self.state.composer_not_carried_out(
                        id,
                        ticket,
                        failure_of(QueuedMessageFailureKind::NotDelivered, error),
                    )
                })
            }
            ComposerLeft::Refused(refused) => {
                let error = crate::messaging::delivery::refusal_error(agent, refused);
                error.downcast_ref::<CodedError>().is_some_and(|error| {
                    self.state.composer_outcome(
                        id,
                        ticket,
                        Outcome::Back(failure_of(QueuedMessageFailureKind::Refused, error)),
                    )
                })
            }
            // Partly written too, so its files are the agent's to read as well: withdrawing it
            // from the queue leaves them where the fragment in the box points.
            ComposerLeft::Lost => self.state.composer_not_carried_out(
                id,
                ticket,
                notice(queued_messages_dropped_notice()),
            ),
        }
    }

    fn wait(&self) -> Option<Duration> {
        *self
            .state
            .send_wait
            .lock()
            .expect("send wait lock poisoned")
    }
}

/// The queue looks for a prompt report every 10 ms so it can go on soon after the report arrives.
fn wait_for_report(bound: Duration, reported: impl Fn() -> bool) -> bool {
    let deadline = Instant::now() + bound;
    while !reported() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return false;
        }
        std::thread::sleep(remaining.min(Duration::from_millis(10)));
    }
    true
}

/// How long a message written when `before` prompts had been reported is given to be reported
/// sent, `wait` being what a later prompt of a launch is given: the first prompt's report comes
/// from the launch's first hook, which some hosts start cold
/// (`platform::shell::FIRST_HOOK_SLOWDOWN`).
fn send_wait(wait: Duration, before: u64) -> Duration {
    if before == 0 {
        wait * crate::platform::shell::FIRST_HOOK_SLOWDOWN
    } else {
        wait
    }
}

/// How long a message written mid-turn is given to be reported queued before the next message is
/// written all the same ([`PromptSignal::wait_for_queued_report`]). Claude Code 2.1.339 posted its
/// `UserPromptSubmit` 1.2–3.1 ms after Enter in a local PTY probe. A second leaves room for a
/// loaded host and bounds the delay if the report never arrives.
const QUEUED_REPORT_WAIT: Duration = Duration::from_secs(1);

/// [`QUEUED_REPORT_WAIT`], unless a test on the waiting thread sets
/// `QUEUED_REPORT_WAIT_OVERRIDE`: a short bound to see it run out, a long one where the report
/// comes from another thread a loaded machine can hold up.
fn queued_report_wait() -> Duration {
    #[cfg(test)]
    if let Some(wait) = QUEUED_REPORT_WAIT_OVERRIDE.with(std::cell::Cell::get) {
        return wait;
    }
    QUEUED_REPORT_WAIT
}

#[cfg(test)]
thread_local! {
    static QUEUED_REPORT_WAIT_OVERRIDE: std::cell::Cell<Option<Duration>> =
        const { std::cell::Cell::new(None) };
}

impl PromptSignal for HookPrompts<'_> {
    /// Asked of the provider's hooks; nothing reports while the launch's hooks are absent.
    fn reports_prompt_when_queued(&self) -> bool {
        crate::adapter::provider(self.live.agent)
            .hooks()
            .reports_prompt_when_queued()
            && !self.live.hooks_absent()
    }

    fn wait_for_queued_report(&self, ticket: Ticket) -> bool {
        let logical_id = format!("{}:{ticket}", self.live.launch_id);
        wait_for_report(queued_report_wait(), || {
            self.live.queued_message_reported(&logical_id)
        })
    }

    fn queued_again(&self, ticket: Ticket) {
        let logical_id = format!("{}:{ticket}", self.live.launch_id);
        self.live.forget_skipped_wait(&logical_id);
        self.live.forget_released_waits();
    }

    fn message_written(&self, ticket: Ticket) {
        self.state.box_wait_written(&self.live.id, ticket);
    }

    fn message_placed(&self, ticket: Ticket) {
        self.state.box_wait_over(&self.live.id, ticket);
    }

    fn composer_outcome(&self, ticket: Ticket, left: ComposerLeft) -> bool {
        let marked = self.place_composer_message(ticket, left);
        if marked {
            self.notes
                .back
                .lock()
                .expect("flush notes lock poisoned")
                .insert(ticket);
        }
        marked
    }

    fn drain_pass_begun(&self) {
        self.notes.passed.store(true, Ordering::Release);
        // What held a message on a hidden box before is for this pass to say again.
        self.live.forget_waits_on_input();
    }

    fn drained_elsewhere(&self) {
        self.notes.elsewhere.store(true, Ordering::Release);
    }

    fn mark_submission_uncertain(&self, before: u64) {
        self.live.mark_submission_uncertain(before);
    }

    fn submission_uncertain(&self) -> bool {
        self.live.submission_uncertain()
    }

    fn input_recovery_pending(&self) -> bool {
        self.live.input_recovery_pending().is_some()
    }

    /// A hold that has lasted its bound no longer starts a message's grace again, so the message
    /// can come past it (`LiveSession::input_swap_held_too_long`).
    fn input_held(&self) -> bool {
        self.live.input_swap_active() && !self.live.input_swap_held_too_long()
    }

    fn usage_limit_held(&self) -> bool {
        self.live.usage_limit.holds()
    }

    fn sent(&self) -> u64 {
        self.live.prompts_sent()
    }

    /// Only for a provider that declares its writes confirmed by its report of the prompt it sent
    /// (`DeliveryQuirks::confirms_by_reported_prompt`): one whose agent can take a write and not
    /// send it, or whose screen can hide where a write landed. Read now rather than taken from
    /// the status the drain was started with, which can be stale by the time a message reaches
    /// the front: a write that lands mid-turn is queued by the agent and sent only when the turn
    /// ends, which no short wait would see.
    fn expects_send(&self) -> bool {
        self.wait().is_some()
            && self
                .live
                .agent
                .descriptor()
                .capabilities
                .delivery
                .confirms_by_reported_prompt
            // Nothing reports a prompt sent while the launch's hooks are absent.
            && !self.live.hooks_absent()
            && self
                .state
                .session_record(&self.live.id)
                .is_ok_and(|record| self.state.agent_status(&record) == SessionStatus::Idle)
    }

    fn wait_past(&self, before: u64) -> bool {
        #[cfg(test)]
        ON_SEND_WAIT.with(|on_wait| {
            let on_wait = on_wait.borrow_mut().take();
            if let Some(on_wait) = on_wait {
                on_wait();
            }
        });
        wait_for_report(send_wait(self.wait().unwrap_or_default(), before), || {
            self.live.prompts_sent() > before
        })
    }

    fn mark_unsent(&self, before: u64) {
        self.live.mark_unsent(before);
    }

    fn unsent_waiting(&self) -> bool {
        self.live.unsent_waiting()
    }

    fn note_left_in_box(&self, ticket: Ticket, text: &str, whole: bool) {
        // Under the id the drain wrote it as (`Outbox::drain`), so a late report of it is told to
        // its sender and its composer queue (`AppState::ran_after_all`).
        let logical_id = format!("{}:{ticket}", self.live.launch_id);
        self.live.note_left_in_box(Some(logical_id), text, whole);
    }

    fn sighting(&self) -> Sighting {
        self.live.look_for_dialog()
    }

    fn watch_screen(&self, on: bool) {
        self.live.watch_screen(on);
    }

    fn trust_holds_writes(&self) -> bool {
        self.live.trust.holds_writes() || self.state.awaits_tool_listing(self.live)
    }

    fn mid_turn(&self) -> bool {
        self.state
            .session_record(&self.live.id)
            .is_ok_and(|record| self.state.agent_status(&record) == SessionStatus::Working)
    }

    fn note_written_mid_turn(&self) {
        self.state.note_written_mid_turn(&self.live.id);
    }

    fn write_went_elsewhere(&self) -> bool {
        self.live.write_went_elsewhere()
    }

    fn went_elsewhere(&self, ticket: Ticket, text: &str) {
        let (id, agent) = (&self.live.id, self.live.agent);
        // Told after the drain placed it (`Self::composer_outcome`).
        let queued = self.notes.back(ticket);
        self.state.broadcast(
            went_elsewhere_notice(agent, text)
                .back_in_queue(queued)
                .about(id),
        );
        // Under the id the drain wrote it as (`Outbox::drain`): a late report of it withdraws the
        // notice and tells its sender it ran after all (`AppState::ran_after_all`).
        let logical_id = format!("{}:{ticket}", self.live.launch_id);
        self.live.note_told_lost(
            ToldLost::Undelivered,
            Some(logical_id.clone()),
            text.to_string(),
        );
        // Its sender is answered by the error of the same code where it waits on a drain
        // (`crate::messaging::delivery`); otherwise it was answered already, that the message was
        // queued or written, and is told now. Reached from within the drain, which holds no handle
        // of the state to tell the sender from: the session's own is used.
        if !self.state.outbox.claim_went_elsewhere(ticket, text) {
            if let Some(state) = self.live.app_state() {
                state.tell_senders_of(
                    id,
                    agent,
                    SenderNote::NotDelivered,
                    &[(Some(logical_id), text.to_string())],
                );
            }
        }
    }

    fn writes_stopped(&self) -> bool {
        self.state.handover_barrier_raised()
    }

    fn given_back_while_written(&self, ticket: Ticket) {
        // Under the id the drain wrote it as (`Outbox::drain`).
        self.state
            .message_returned(&self.live.id, &format!("{}:{ticket}", self.live.launch_id));
    }
}

impl AppState {
    /// Counts a prompt the agent of `live` reported sending ([`LiveSession::note_prompt_sent`]),
    /// and withdraws the `message_not_sent` notice of a message it confirms was sent after all,
    /// and the notice of a message told as not carried out that it is ([`Self::ran_after_all`]).
    pub fn note_prompt_sent(&self, live: &LiveSession, prompt: Option<&str>) {
        if let Some(prompt) = prompt {
            self.withdraw_dropped_message(live, prompt);
        }
        let report = live.note_prompt_sent(prompt);
        self.ran_after_all(live, report.ran_after_all);
        if let Some(ticket) = report.withdraw_unsent_notice {
            self.broadcast(Event::SessionNoticeWithdrawn {
                session: live.id.clone(),
                code: notice_code::MESSAGE_NOT_SENT,
                detail: None,
            });
            self.composer_unsent_sent(&live.id, ticket);
        } else if let Some(ticket) = report.unsent_by_text {
            // Its row is taken out by a report of its text now (`Self::ran_after_all`).
            self.composer_forget_unsent(&live.id, ticket);
        }
    }

    /// Withdraws each notice a prompt report found by its text. The senders are told their
    /// messages ran after all, so neither the user nor a sender sends one again.
    fn ran_after_all(&self, live: &LiveSession, ran: Vec<(ToldLost, Option<String>, String)>) {
        if ran.is_empty() {
            return;
        }
        tracing::info!(
            session = %live.id,
            messages = ran.len(),
            "the agent reported sending messages told as not carried out; their notices are \
             withdrawn"
        );
        let mut senders_told = Vec::with_capacity(ran.len());
        for (told, logical_id, text) in ran {
            // A `message_not_sent` notice carries no text to tell it from another by.
            let (code, detail) = match told {
                ToldLost::Untaken => (notice_code::MESSAGE_NOT_TAKEN, Some(text.clone())),
                ToldLost::Undelivered => (notice_code::MESSAGE_NOT_DELIVERED, Some(text.clone())),
                ToldLost::Unsent => (notice_code::MESSAGE_NOT_SENT, None),
            };
            self.broadcast(Event::SessionNoticeWithdrawn {
                session: live.id.clone(),
                code,
                detail,
            });
            senders_told.push((logical_id, text));
        }
        // Reached from the hooks' path, which holds no handle of the state to tell the sender
        // from: the session's own is used.
        if let Some(state) = live.app_state() {
            state.tell_senders_of(&live.id, live.agent, SenderNote::RanAfterAll, &senders_told);
        }
    }

    /// Accepts a message for a session, to be written as soon as it can take one. Queued rather
    /// than written even when the session looks ready, so order is structural rather than something
    /// each caller has to get right.
    ///
    /// `None`, with nothing queued, once a planned stop has saved the queues for the next daemon
    /// ([`super::outbox::Outbox::push`]).
    pub fn queue_message(&self, id: &str, text: &str) -> Option<Ticket> {
        self.cancel_recoveries_for_queued(id);
        let ticket = self.outbox.push(id, text)?;
        self.note_activity(id);
        Some(ticket)
    }

    /// [`Self::queue_message`], unless a planned stop has saved the queues for the next daemon:
    /// then `None`, and nothing is queued (see [`super::outbox::Outbox::push_unless_sealed`]).
    pub fn queue_message_unless_sealed(&self, id: &str, text: &str) -> Option<Ticket> {
        self.cancel_recoveries_for_queued(id);
        let ticket = self.outbox.push_unless_sealed(id, text)?;
        self.note_activity(id);
        Some(ticket)
    }

    /// [`Self::queue_message_unless_sealed`] for the user's own message, which a hold for the
    /// account's usage limit does not hold (see [`super::outbox::Outbox::push_past_usage_limit`]).
    pub(crate) fn queue_users_message(&self, id: &str, text: &str) -> Option<Ticket> {
        self.cancel_recoveries_silently(id);
        let ticket = self.outbox.push_past_usage_limit(id, text)?;
        self.note_activity(id);
        Some(ticket)
    }

    /// [`Self::queue_message_unless_sealed`] for a message of Octoboard's own of the given
    /// pieces whose files outlast the session's process: held by every hold, and carried over as
    /// text (see [`super::outbox::Outbox::push_octoboards_shaped`]).
    pub(crate) fn queue_octoboards_shaped(
        &self,
        id: &str,
        text: &str,
        pieces: Vec<crate::session::term::Piece>,
    ) -> Option<Ticket> {
        self.cancel_recoveries_for_queued(id);
        let ticket = self.outbox.push_octoboards_shaped(id, text, pieces)?;
        self.note_activity(id);
        Some(ticket)
    }

    /// [`Self::queue_users_message`] for a message of the given `shape`: images, or a slash
    /// command (see [`crate::session::term::Shape`]).
    pub(crate) fn queue_users_shaped(
        &self,
        id: &str,
        text: &str,
        shape: crate::session::term::Shape,
    ) -> Option<Ticket> {
        self.cancel_recoveries_silently(id);
        let ticket = self.outbox.push_shaped(id, text, shape, true)?;
        self.note_activity(id);
        Some(ticket)
    }

    /// [`Self::queue_users_message`] for a message of a session's composer queue, written as
    /// `shape` says where given, and marked as the composer's in the same step
    /// (`super::outbox::Outbox::push_composer`).
    pub(crate) fn queue_users_composer(
        &self,
        id: &str,
        text: &str,
        shape: Option<crate::session::term::Shape>,
    ) -> Option<Ticket> {
        self.cancel_recoveries_silently(id);
        let ticket = self.outbox.push_composer(id, text, shape, true)?;
        self.note_activity(id);
        Some(ticket)
    }

    /// Reserves a new session's first automatic message before the session can receive reports.
    pub(crate) fn reserve_first_message(self: &Arc<Self>, id: &str) -> Result<FirstMessage> {
        anyhow::ensure!(
            self.store.get_session(id)?.is_none(),
            "a first message must be reserved before the session exists"
        );
        let pause = self.pause_outbox(id);
        let ticket = self.outbox.reserve_first(id)?;
        Ok(FirstMessage {
            pause,
            ticket: Some(ticket),
        })
    }

    /// [`Self::queue_message`] for a message kept in the store as `row` (see
    /// [`Self::keep_message_if_not_running`]): the row is deleted once the message has been written
    /// into the session, not when it is queued, so a queue that is lost leaves it for the next
    /// resume.
    pub fn queue_kept_message(&self, id: &str, text: &str, row: i64) {
        if self.outbox.push_kept(id, text, row).is_some() {
            self.note_activity(id);
        }
    }

    /// Queues `task`, the first task of a launch that writes it as a message
    /// (`crate::adapter::LaunchPlan::first_message`), ahead of everything queued for the session
    /// while it was being launched, and keeps it in the store until it has been written, as a
    /// message for an interrupted session is kept: the task can wait for as long as a startup
    /// screen goes unanswered, and a queue lost meanwhile (a daemon that exits without saving it)
    /// leaves the row, which the session's next launch queues again. `from` is the session that gave
    /// the task, where one did ([`super::outbox::Outbox::note_sender`]).
    pub(crate) fn queue_first_task(&self, id: &str, task: &str, from: Option<&str>) -> Result<()> {
        let row = self.store.add_kept_message(id, task)?;
        if let Some(ticket) = self.outbox.push_kept_first(id, task, row) {
            if let Some(from) = from {
                self.outbox.note_sender(ticket, from);
            }
            self.note_activity(id);
        }
        Ok(())
    }

    /// How many messages are kept in the store for the session and not on the queue, which counts
    /// the ones that are (see [`Self::queued_count`]).
    pub fn kept_unqueued_count(&self, id: &str) -> Result<usize> {
        Ok(self
            .store
            .kept_messages(id)?
            .iter()
            .filter(|(row, _)| !self.outbox.is_row_queued(*row))
            .count())
    }

    /// Tells the session of each of its messages that failed alone (the agent's own queue refused
    /// it, the agent would have run another command than the one written, or it could not be
    /// written as sent) that it has not been told of yet; whichever caller asks first tells it.
    pub(crate) fn announce_refusals(&self, id: &str, agent: AgentId) {
        for (_, refused, queued) in self.outbox.refusals_to_announce(id) {
            let notice = refusal_notice(agent, &refused).back_in_queue(queued);
            self.broadcast(notice.about(id));
        }
    }

    /// Writes out whatever is queued for this session, and says what became of it.
    ///
    /// **Blocks** on the PTY write and on the wait for an idle Claude Code session to send what was
    /// written — twice over for a message a dialog discarded, which is written again in the same
    /// call — so callers on an async path go through [`Self::spawn_flush_outbox`].
    ///
    /// Writes nothing once a planned stop has raised its handover barrier: the queue stays, for the
    /// stop to save for the next daemon. A drain under way then is waited for, and stops before its
    /// next message.
    pub fn flush_outbox(&self, id: &str, status: SessionStatus) -> Drain {
        let Ok(_admission) = self.admit_change() else {
            return Drain::Pending;
        };
        let notes = FlushNotes::default();
        let outcome = self.flush_outbox_once(id, status, true, &notes);
        if let Some(live) = self.live_session(id) {
            // A drain of another flush holds the queue, or one is to come as a pause ends: whether a
            // message waits on the box is for it to say. Otherwise a flush that wrote nothing (the
            // queue held for something else) leaves none waiting on it.
            if !notes.elsewhere.load(Ordering::Acquire) {
                if !notes.passed.load(Ordering::Acquire) {
                    live.forget_waits_on_input();
                }
                live.settle_waits_on_input(self);
                // Its process may have ended meanwhile, and what clients were told with it been
                // taken back (`AppState::after_live_removed`) before this told them again.
                if !self.is_current(&live) {
                    live.forget_waits_on_input();
                    live.settle_waits_on_input(self);
                }
            }
            if self.outbox.len(id) == 0 {
                live.settle_save_without_message();
            }
        }
        self.composer_after_flush(id, status);
        outcome
    }

    /// Once a message was taken off session `id`'s delivery queue unwritten, where one is told of
    /// as waiting on the session's input box, perhaps that message: told no more where nothing
    /// is left to write, and otherwise the queue written out again, whose drain says whether the
    /// next message waits on the box too (`LiveSession::settle_waits_on_input`).
    pub(crate) fn after_queue_withdrawal(self: &Arc<Self>, id: &str) {
        let Some(live) = self.live_session(id) else {
            return;
        };
        if self.outbox.len(id) == 0 {
            live.settle_save_without_message();
        }
        if !live.waits_on_input_shown() && self.told_waiting(id).is_none() {
            return;
        }
        // A message being written is off the queue meanwhile, and its drain says what it waits on.
        if self.outbox.is_pending(id) {
            self.retry_pending_outbox(id);
        } else {
            live.forget_waits_on_input();
            live.settle_waits_on_input(self);
        }
    }

    /// `send_waiting_message`: ends the wait on the session's input box of `message`, one its
    /// clients are told waits on it, and of those before it, as if their time had run out, and writes
    /// the queue out in its order under every other hold. Nothing for a message that does not wait
    /// any more, so a request made twice, or late, neither writes a message again nor reaches the
    /// next one. **Blocks** as
    /// [`Self::flush_outbox`] does.
    pub(crate) fn send_waiting_message(&self, id: &str, message: &str) -> Result<()> {
        self.session_record(id)?;
        if let Some(live) = self.live_session(id) {
            if live.release_told_waits(self, message) {
                self.flush_pending_outbox(id);
            }
        }
        Ok(())
    }

    /// What the session's composer queue does once its delivery queue has been drained: a turn
    /// that began ends the idle its last message was sent at, what delivery holds no longer is
    /// put back to waiting, and a message that can go now is handed over
    /// (`crate::coordinator::composer::after_drain`).
    fn composer_after_flush(&self, id: &str, status: SessionStatus) {
        if status == SessionStatus::Working {
            self.composer_idle_over(id);
        }
        self.composer_reconcile(id, |ticket| self.outbox.holds_composer(id, ticket));
        if self.composer_has_work(id) {
            if let Some(state) = self.live_session(id).and_then(|live| live.app_state()) {
                crate::coordinator::composer::after_drain(&state, id);
            }
        }
    }

    /// [`Self::flush_outbox`]; `again` says whether a message a dialog discarded may be written
    /// again here, which is allowed once per call so that a dialog every write brings back cannot
    /// keep the caller waiting.
    fn flush_outbox_once(
        &self,
        id: &str,
        status: SessionStatus,
        again: bool,
        notes: &FlushNotes,
    ) -> Drain {
        // Each check below leaves the queue pending, and nothing retries a pending queue by itself:
        // whatever lifts a hold — a hook, a screen watch seeing the screen go, a timer, the person
        // answering in the terminal — has to call for a drain on every path it can lift by, and a
        // hold must never wait on an event that may not come. The same goes for a message put back
        // on the queue while no drain is running.
        //
        // A write while a modal dialog is up has its trailing Enter confirm whatever option is
        // highlighted. Check both the caller's hook state and the live interaction below.
        if !matches!(status, SessionStatus::Working | SessionStatus::Idle) {
            return Drain::Pending;
        }
        // And never a session on its way out. Archiving records the status before the process is
        // gone, so a hook from the dying process can arrive reporting work while the live entry it
        // would be drained through is still registered. Nothing is waiting on this answer: a sender
        // is refused before it ever queues for a session without a process, and what is held for an
        // interrupted one is in the store (`Store::add_kept_message`), not in the queue.
        match self.store.get_session(id) {
            Ok(Some(record)) if !record.status.has_no_process() => {}
            _ => return Drain::Pending,
        }
        let Some(live) = self.live_session(id) else {
            return Drain::Pending;
        };
        // Nor while the agent may be showing its trust screen, which the paste's trailing Enter
        // would accept (Codex, Grok Build) or decline (Claude Code); see `crate::session::trust`.
        // The press that answers it, its first hook (for Claude Code, with bracketed paste on by
        // then or coming on after it), the end of the watch or, for an agent whose hook may never
        // come, its fallback releases the queue.
        if live.trust.holds_writes() || live.needs_user_action() {
            return Drain::Pending;
        }
        // Nor while it shows a dialog of its own, looked for now rather than taken from the watch,
        // which polls: a dialog that came up since its last look would be answered by the paste.
        // The drain looks again before each message.
        if live.look_for_dialog().current.is_some() {
            return Drain::Pending;
        }
        // Nor just after an error the agent stopped on, which can leave a prompt that no hook
        // announces and the screen may not show yet; for `AGENT_ERROR_SETTLE`, or until a prompt
        // is sent.
        if live.agent_error() {
            return Drain::Pending;
        }
        let outcome = self.outbox.drain(
            &live,
            &HookPrompts {
                state: self,
                live: &live,
                notes,
            },
        );
        // What was kept in the store is now in the session, or at least in its input box.
        let written = self.outbox.take_written();
        if !written.is_empty() {
            if let Err(err) = self.forget_delivered_messages(&written) {
                tracing::warn!(
                    session = %id, %err,
                    "deleting information written into a session failed"
                );
            }
        }
        let still_running = self.is_current(&live);
        self.announce_refusals(id, live.agent);
        if let Drain::Unsent(ticket) = outcome {
            if still_running {
                // A later message must not repeat the already written payload. A prompt reported
                // after the message withdraws the notice.
                let queued = notes.back(ticket);
                live.notice_unsent(ticket, || {
                    self.broadcast(
                        unsent_retry_notice(live.agent)
                            .back_in_queue(queued)
                            .about(id),
                    )
                });
            }
        }
        if let Drain::LeftWhole { queued, .. } = outcome {
            if still_running {
                self.broadcast(unsent_notice(live.agent, queued).about(id));
                // Nothing holds the queue behind it: the next message goes on, taking what is left
                // in the box for a draft.
                live.retry_queue_soon();
            }
        }
        // Never withdrawn by a prompt reported after it, which sent only the part in the box.
        if let Drain::LeftInPart { queued, .. } = outcome {
            if still_running {
                self.broadcast(left_in_part_notice(live.agent, queued).about(id));
                // Nothing holds the queue behind it: the next message goes on, taking what is left
                // in the box for a draft.
                live.retry_queue_soon();
            }
        }
        if let Drain::Diverted(ticket) = outcome {
            if still_running {
                let queued = notes.back(ticket);
                self.broadcast(diverted_notice(live.agent).back_in_queue(queued).about(id));
            }
        }
        // Told to the user and its sender by the drain as it met it (`HookPrompts::went_elsewhere`).
        if matches!(outcome, Drain::WentElsewhere(_)) && still_running {
            // Nothing holds the queue behind it, and nothing else is coming to write it: each
            // message after it is written, and checked, as this one was, by a drain of its own,
            // so the sender of this one is told what became of this one.
            live.retry_queue_soon();
        }
        if matches!(outcome, Drain::Discarded(_)) && still_running {
            self.broadcast(
                Notice::new(
                    notice_code::MESSAGE_DISCARDED_BY_DIALOG,
                    format!(
                        "{} showed a dialog while {} wrote a message into this session and \
                         discarded the message. {} will write it again once the dialog has been \
                         answered.",
                        live.agent.label(),
                        crate::APP_NAME,
                        crate::APP_NAME
                    ),
                    &[("agent", live.agent.label())],
                )
                .about(id),
            );
            // The dialog has usually been answered by the message's own Enter, and taken down,
            // within the write, and answering it runs no hook: with no drain under way any more
            // and no dialog left for the watch to see go, nothing else would write the message
            // again. One still up is left to the watch, which drains when it goes. What the second
            // drain came to is what the sender is told, except a pending one, which does not say
            // what was written: the first outcome still holds for whatever went in before the
            // discarded message. A second discard by a dialog gone before anything looks waits for
            // the next drain.
            if again && live.look_for_dialog().current.is_none() {
                if let Ok(record) = self.session_record(id) {
                    return match self.flush_outbox_once(
                        id,
                        self.agent_status(&record),
                        false,
                        notes,
                    ) {
                        Drain::Pending => outcome,
                        other => other,
                    };
                }
            }
        }
        if matches!(outcome, Drain::Uncertain(_)) && still_running {
            self.broadcast(
                Notice::new(
                    notice_code::MESSAGE_ACCEPTANCE_UNCONFIRMED,
                    format!(
                        "{} did not confirm that it accepted a message {} wrote into this \
                         session. The message may already be queued and will not be sent \
                         again. Later messages are held for at most three seconds or until \
                         another prompt is sent; check the conversation before deciding whether \
                         to send it again.",
                        live.agent.label(),
                        crate::APP_NAME
                    ),
                    &[("agent", live.agent.label())],
                )
                .about(id),
            );
        }
        // A message `Drain::Fragmented` lost was announced as `typing_blocked`, which says what
        // holds there; this notice's warning that the next message runs together with it does
        // not, and nothing behind it was dropped.
        if outcome == Drain::Lost {
            // Nobody is waiting on a return value for most of these drains, and a message Octoboard
            // accepted and then could not deliver is the user's business — the more so because the
            // session's input line is the thing left in a state only they can see.
            self.broadcast(queued_messages_dropped_notice().about(id));
        }
        self.note_activity(id);
        outcome
    }

    pub(crate) fn permits_automatic_input(&self, id: &str) -> bool {
        self.session_record(id).is_ok_and(|record| {
            matches!(
                self.agent_status(&record),
                SessionStatus::Idle | SessionStatus::Working
            ) && matches!(
                self.write_hold(id),
                None | Some(
                    WriteHold::UnsentMessage
                        | WriteHold::SubmissionUncertain
                        | WriteHold::UsageLimit
                )
            )
        })
    }

    pub(crate) fn retry_pending_outbox(self: &Arc<Self>, id: &str) {
        if let Some(status) = self.pending_flush_status(id) {
            self.spawn_flush_outbox(id, status);
        }
    }

    /// [`Self::retry_pending_outbox`] on the calling thread, for a caller off the runtime that may
    /// block on the write.
    pub(crate) fn flush_pending_outbox(&self, id: &str) {
        if let Some(status) = self.pending_flush_status(id) {
            self.flush_outbox(id, status);
        }
    }

    /// The agent's status to drain the session `id` at, where a retry has something to drain:
    /// what a drain may take (one held until the next message is written is not), or a message
    /// the composer queue could hand over now (`AppState::composer_could_dispatch`), which a
    /// drain hands over from. Nothing for a session with neither: the session's record, a store
    /// read, is read only where delivery's queue or the composer queue holds something for it, so
    /// a retry costs a session with nothing queued no store read.
    fn pending_flush_status(&self, id: &str) -> Option<SessionStatus> {
        let takeable = self.outbox.takeable(id) > 0;
        if !takeable && !self.composer_has_work(id) {
            return None;
        }
        let record = self.session_record(id).ok()?;
        let status = self.agent_status(&record);
        (takeable || self.composer_could_dispatch(id, status == SessionStatus::Idle))
            .then_some(status)
    }

    /// Drains this session's queue off the runtime. Used wherever releasing a message is a side
    /// effect of something else — a status change reported by a hook — and the caller must not wait
    /// for a PTY write: every agent gives its hooks a few seconds and renders a timed-out one to
    /// the user.
    pub fn spawn_flush_outbox(self: &Arc<Self>, id: &str, status: SessionStatus) {
        let state = self.daemon_state();
        let id = id.to_string();
        tokio::task::spawn_blocking(move || state.flush_outbox(&id, status));
    }

    /// Holds a session's queue for as long as the guard lives: messages for it are accepted and
    /// queued, none is written. A handoff holds the original's, so that nothing reaches a session
    /// whose work is being moved; see [`OutboxHold`].
    pub fn hold_outbox(self: &Arc<Self>, id: &str) -> OutboxHold {
        self.hold_outbox_for(id, HoldKind::Handoff)
    }

    /// Pauses the session's queue for as long as the guard lives: messages are accepted and queued,
    /// none is written, and the drain it lets go of is started when the guard drops. Unlike
    /// [`Self::hold_outbox`] it is no hold a client or a caller is told of: it lasts the few seconds
    /// an interrupt types into the session (`crate::session::interrupt`). Every step that reads or
    /// clears the agent's input box with keys of its own takes it from before its first key until it
    /// is done, so no message of Octoboard's lands in the box meanwhile; a step typed from inside the
    /// queue's own write (`crate::session::draft_clear`) needs none, holding the drain already.
    pub fn pause_outbox(self: &Arc<Self>, id: &str) -> OutboxPause {
        self.outbox.pause(id);
        OutboxPause {
            state: self.daemon_state(),
            id: id.to_string(),
        }
    }

    /// [`Self::hold_outbox`] for a session a change of its account's sharing restarts; the only
    /// difference is the notice for messages dropped when it is not relaunched.
    pub fn hold_outbox_for_sharing(self: &Arc<Self>, id: &str) -> OutboxHold {
        self.hold_outbox_for(id, HoldKind::Sharing)
    }

    /// [`Self::hold_outbox`] for a session a switch of its account or a change of its model
    /// restarts: what is queued is kept across the end of its process and written into the process
    /// a relaunch starts, behind that relaunch's instruction ([`Self::queue_relaunch_instruction`]),
    /// once it has started ([`Self::relaunched_after_restart`]). It is not reported in
    /// [`Self::write_hold`], the session being shown as switching or restarting meanwhile, and it
    /// does not hold back what the user types into the terminal.
    pub(crate) fn hold_outbox_for_restart(self: &Arc<Self>, id: &str) -> OutboxHold {
        self.hold_outbox_for(id, HoldKind::Restart)
    }

    fn hold_outbox_for(self: &Arc<Self>, id: &str, kind: HoldKind) -> OutboxHold {
        self.outbox.hold(id, kind);
        OutboxHold {
            state: self.daemon_state(),
            id: id.to_string(),
            kind,
            successor: std::sync::Mutex::new(None),
        }
    }

    /// Forgets what is queued for `id`, a session that will never take it, and says so as a
    /// `sharing_messages_dropped` notice when `for_sharing` or `handoff_messages_dropped` otherwise,
    /// when anything was queued.
    pub(crate) fn drop_held_queue(&self, id: &str, for_sharing: bool) {
        let dropped = self.outbox.forget(id);
        self.tell_held_dropped(id, dropped, for_sharing, None);
    }

    /// Tells every client that `dropped` messages held back for `id` were dropped, as
    /// [`Self::drop_held_queue`] does, when there were any; with `because`, the reason it gives
    /// in place of the session having no process to receive them ([`HELD_STOPPING`],
    /// [`HELD_SHAPED`]).
    pub(crate) fn tell_held_dropped(
        &self,
        id: &str,
        dropped: usize,
        for_sharing: bool,
        because: Option<&str>,
    ) {
        if dropped == 0 {
            return;
        }
        let (code, during, why) = if for_sharing {
            (
                notice_code::SHARING_MESSAGES_DROPPED,
                "while its account's sharing changed",
                "the session was not restarted",
            )
        } else {
            (
                notice_code::HANDOFF_MESSAGES_DROPPED,
                "during a handoff",
                "the session has no process to receive them",
            )
        };
        let why = because.unwrap_or(why);
        self.broadcast(
            Notice::new(
                code,
                format!(
                    "{} dropped {dropped} message(s) held back for this session {during}, \
                     because {why}",
                    crate::APP_NAME
                ),
                &[],
            )
            .about(id),
        );
    }

    /// Removes and returns what is queued for a session, oldest first.
    #[cfg(test)]
    pub fn take_queued(&self, id: &str) -> Vec<String> {
        self.take_queued_with_rows(id)
            .into_iter()
            .map(|(text, _)| text)
            .collect()
    }

    /// Removes and returns what is queued for a session, oldest first, each message with the row of
    /// the store it is kept in, if it is (see [`Self::queue_kept_message`]).
    #[cfg(test)]
    pub fn take_queued_with_rows(&self, id: &str) -> Vec<(String, Option<i64>)> {
        self.outbox.take(id)
    }

    /// [`Self::take_queued_with_rows`], also counting the messages with images or a slash command
    /// it left out because they cannot be written as text.
    pub fn take_queued_counting_shaped(&self, id: &str) -> (Vec<(String, Option<i64>)>, usize) {
        self.outbox.take_counting_shaped(id)
    }

    /// See [`crate::messaging::outbox::Outbox::own_queued`].
    pub(crate) fn own_queued(&self, id: &str) -> Vec<OwnQueued> {
        self.outbox.own_queued(id)
    }

    /// How many messages are queued for a session and not yet written into it.
    pub fn queued_count(&self, id: &str) -> usize {
        self.outbox.len(id)
    }

    /// What keeps [`Self::flush_outbox`] from writing into a running session apart from the status
    /// a hook reported, which a caller reads off the record: a session can read as idle and still
    /// hold everything queued for it. `None` for one with no process running, or nothing holding
    /// it.
    pub fn write_hold(&self, id: &str) -> Option<WriteHold> {
        let live = self.live_session(id)?;
        if live.trust.holds_writes() {
            return Some(if live.trust.waiting() {
                WriteHold::TrustConfirmation
            } else {
                WriteHold::Starting
            });
        }
        // Past its startup screens, but its agent does not offer Octoboard's tools yet.
        if self.awaits_tool_listing(&live) {
            return Some(WriteHold::Starting);
        }
        if let Some(dialog) = live.look_for_dialog().current {
            Some(WriteHold::AgentDialog(dialog))
        } else if live.needs_user_action() {
            Some(WriteHold::AgentAction)
        } else if live.agent_error() {
            Some(WriteHold::AgentError)
        } else if self.outbox.held_for(id) == Some(HoldKind::Sharing) {
            Some(WriteHold::SharingChange)
        } else if self.outbox.held_for(id) == Some(HoldKind::Handoff) {
            Some(WriteHold::Handoff)
        } else if live.usage_limit.confirmed() {
            Some(WriteHold::UsageLimit)
        } else if live.submission_uncertain() {
            Some(WriteHold::SubmissionUncertain)
        } else if live.unsent_waiting() {
            Some(WriteHold::UnsentMessage)
        } else {
            None
        }
    }

    /// Queues `instruction`, what a relaunch of the session `id` gives it: at the front, ahead of
    /// what a restart that holds the queue carries over ([`Self::hold_outbox_for_restart`]), and
    /// otherwise like any message.
    pub(crate) fn queue_relaunch_instruction(&self, id: &str, instruction: &str) {
        if self.outbox.held_for(id) == Some(HoldKind::Restart) {
            if self
                .outbox
                .push_relaunch_instruction(id, instruction)
                .is_some()
            {
                self.note_activity(id);
            } else {
                tracing::warn!(session = %id, "the relaunch instruction was refused by a sealed queue");
            }
        } else {
            self.queue_message(id, instruction);
        }
    }

    /// The relaunch of the session `id` has started its process: what a restart holds for it is
    /// written into that process from now on, as into any session, though still kept if the
    /// process ends. Whether a restart held its queue.
    pub(crate) fn relaunched_after_restart(&self, id: &str) -> bool {
        let restarted = self.outbox.held_for(id) == Some(HoldKind::Restart);
        if restarted {
            self.outbox.hold(id, HoldKind::Relaunched);
        }
        restarted
    }

    /// The relaunch of the session `id` after a restart failed: its instruction is taken back, and
    /// what the restart carried over is held again for whatever brings the session back up.
    /// Whether a restart holds the queue.
    pub(crate) fn relaunch_failed_after_restart(&self, id: &str) -> bool {
        if !matches!(
            self.outbox.held_for(id),
            Some(HoldKind::Restart | HoldKind::Relaunched)
        ) {
            return false;
        }
        self.outbox.withdraw_relaunch_instruction(id);
        self.outbox.hold(id, HoldKind::Restart);
        true
    }

    /// Throws away anything queued for a session that will never take it — a relaunch that failed,
    /// so nothing would ever release what was queued ahead of it.
    pub fn discard_outbox(&self, id: &str) {
        self.outbox.forget(id);
    }
}

/// The `message_diverted_by_view` notice for a message a view of `agent`'s background agents
/// took ([`Drain::Diverted`]).
pub(crate) fn diverted_notice(agent: AgentId) -> Notice {
    Notice::new(
        notice_code::MESSAGE_DIVERTED_BY_VIEW,
        format!(
            "{} was showing a view of its background agents while {} wrote a message into this \
             session, so the message went there rather than to the conversation. Check the \
             session.",
            agent.label(),
            crate::APP_NAME
        ),
        &[("agent", agent.label())],
    )
}

/// The `queued_messages_dropped` notice for a message written only in part, which took what was
/// queued behind it along ([`Drain::Lost`]).
pub(crate) fn queued_messages_dropped_notice() -> Notice {
    Notice::new(
        notice_code::QUEUED_MESSAGES_DROPPED,
        format!(
            "{} dropped what it had queued for this session: {}",
            crate::APP_NAME,
            crate::session::term::FRAGMENT_HAZARD
        ),
        &[],
    )
}

/// The `message_not_delivered` notice for a message `agent` did not report sending whose input
/// box then read empty ([`Drain::WentElsewhere`]), with the message's `text` as `detail`, for the
/// user to copy and send again.
pub(crate) fn went_elsewhere_notice(agent: AgentId, text: &str) -> Notice {
    Notice::new(
        notice_code::MESSAGE_NOT_DELIVERED,
        format!(
            "{} wrote a message into this session, but {} did not send it to the conversation, \
             and its input box is empty: the message went elsewhere (into a dialog, say) and may \
             be lost. It was not delivered and will not be written again; send it again if it is \
             still needed. It read:\n{text}",
            crate::APP_NAME,
            agent.label()
        ),
        &[("agent", agent.label()), ("detail", text)],
    )
}

/// What the sender of such a message is told by the `message_not_delivered` error
/// (`crate::messaging::delivery`), in its own words: the session it names is the one written
/// into, never the sender's own.
pub(crate) fn went_elsewhere_error_text(agent: AgentId) -> String {
    format!(
        "The message was written into the session, but {} did not send it to the conversation, \
         and its input box then read empty: the message went elsewhere (into a dialog, say) and \
         may be lost. It was not delivered and will not be written again; send it again if it is \
         still needed.",
        agent.label()
    )
}

/// The `message_left_in_part` notice for a message that went into `agent`'s input box only in part
/// ([`Drain::LeftInPart`]): with `queued`, the whole message is back in the session's composer
/// queue, to be sent again from there.
pub(crate) fn left_in_part_notice(agent: AgentId, queued: bool) -> Notice {
    let opening = format!(
        "{} wrote only part of a message into this session's input box, so it was not sent.",
        crate::APP_NAME
    );
    if queued {
        Notice::new(
            notice_code::MESSAGE_LEFT_IN_PART,
            format!(
                "{opening} The whole message is back in the queue as not delivered: remove any \
                 part of it still in the input box, then send it again from the queue."
            ),
            &[("agent", agent.label()), ("queue", "back")],
        )
    } else {
        Notice::new(
            notice_code::MESSAGE_LEFT_IN_PART,
            format!(
                "{opening} Send the message again, and remove any part of it still in the input \
                 box."
            ),
            &[("agent", agent.label())],
        )
    }
}

/// The `message_not_sent` notice for a message `agent` did not confirm sending, whose submit key is
/// pressed once more where the box holds nothing but the message
/// (`LiveSession::retry_unsent_submit`).
pub(crate) fn unsent_retry_notice(agent: AgentId) -> Notice {
    Notice::new(
        notice_code::MESSAGE_NOT_SENT,
        format!(
            "{} wrote a message into this session, but {} has not confirmed sending it. After \
             three seconds its submit key is pressed once more, without repeating the text, if \
             the input box holds nothing but the message, and later messages may proceed. Answer \
             pending dialogs first.",
            crate::APP_NAME,
            agent.label()
        ),
        &[("agent", agent.label()), ("submit_retry", "once")],
    )
}

/// The `message_not_sent` notice for a message `agent` left unsent in its input box, its submit key
/// not retried: what it left there is a draft to the next message, which is not held for it. With
/// `queued`, the message is back in the session's composer queue as not delivered.
pub(crate) fn unsent_notice(agent: AgentId, queued: bool) -> Notice {
    let opening = format!(
        "{} did not send a message {} wrote into this session,",
        agent.label(),
        crate::APP_NAME
    );
    if queued {
        Notice::new(
            notice_code::MESSAGE_NOT_SENT,
            format!(
                "{opening} so it is back in the queue as not delivered. Later messages are not \
                 held for it. Send it again from the queue, and remove it from the input box if \
                 it is still there."
            ),
            &[("agent", agent.label()), ("queue", "back")],
        )
    } else {
        Notice::new(
            notice_code::MESSAGE_NOT_SENT,
            format!(
                "{opening} so it was not delivered. Later messages are not held for it. Send it \
                 again, and remove it from the input box if it is still there."
            ),
            &[("agent", agent.label())],
        )
    }
}

/// The notice that tells a session of a message of its that failed alone
/// ([`AppState::announce_refusals`]).
fn refusal_notice(agent: AgentId, refused: &super::outbox::Refused) -> Notice {
    use super::outbox::RefusalKind;
    let reason = &refused.reason;
    match &refused.kind {
        RefusalKind::Agent => Notice::new(
            notice_code::MESSAGE_REFUSED,
            format!(
                "{} refused a message {} wrote for this session, so it was not sent: \
                     {reason}. Later messages are still sent.",
                agent.label(),
                crate::APP_NAME
            ),
            &[("agent", agent.label()), ("detail", reason)],
        ),
        RefusalKind::Unwritable => Notice::new(
            notice_code::MESSAGE_NOT_WRITTEN,
            format!(
                "A message {} queued for this session could not be written, so it was \
                     not sent: {reason}. Later messages are still sent.",
                crate::APP_NAME
            ),
            &[("agent", agent.label()), ("detail", reason)],
        ),
        RefusalKind::OtherCommand(command, offered) => Notice::new(
            notice_code::COMMAND_NOT_RECOGNISED,
            format!(
                "{} would have run {offered} instead of {command}, so the command was not \
                     sent.",
                agent.label()
            ),
            &[
                ("agent", agent.label()),
                ("command", command),
                ("offered", offered),
            ],
        ),
        RefusalKind::NoSuchCommand(command) => Notice::new(
            notice_code::COMMAND_NOT_FOUND,
            format!(
                "{} has no command {command}, so the command was not sent.",
                agent.label()
            ),
            &[("agent", agent.label()), ("command", command)],
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::messaging::outbox::Drain;

    /// A command the agent would have run as another is told with the command offered, under
    /// `command_not_recognised`; one the agent has no command for is told so under a code of its
    /// own, `command_not_found`, with no `offered` param.
    #[test]
    fn a_refused_command_is_told_with_the_command_offered_or_as_not_found() {
        use crate::messaging::outbox::{RefusalKind, Refused};
        let refused = |kind| Refused {
            reason: "why".to_string(),
            kind,
        };
        let other = refusal_notice(
            AgentId::OPENCODE,
            &refused(RefusalKind::OtherCommand(
                "/zzz".to_string(),
                "/zzzcmd".to_string(),
            )),
        );
        assert_eq!(other.code, notice_code::COMMAND_NOT_RECOGNISED);
        assert_eq!(
            other.params.get("offered").map(String::as_str),
            Some("/zzzcmd")
        );
        assert!(other
            .message
            .contains("would have run /zzzcmd instead of /zzz"));
        let none = refusal_notice(
            AgentId::OPENCODE,
            &refused(RefusalKind::NoSuchCommand("/zzz".to_string())),
        );
        assert_eq!(none.code, notice_code::COMMAND_NOT_FOUND);
        assert_eq!(none.params.get("command").map(String::as_str), Some("/zzz"));
        assert!(!none.params.contains_key("offered"), "{:?}", none.params);
        assert!(
            none.message.contains("has no command /zzz"),
            "{}",
            none.message
        );
    }
    use crate::protocol::{AgentId, Code, Event, SessionStatus};
    use crate::state::test_support::{insert_record, session_record};
    use crate::test_support::{app_state, fake_live_session, PATIENCE};
    use std::time::{Duration, Instant};

    #[test]
    fn the_first_prompt_of_a_launch_is_waited_on_as_its_host_starts_a_first_hook() {
        let wait = Duration::from_secs(3);
        assert_eq!(
            send_wait(wait, 0),
            wait * crate::platform::shell::FIRST_HOOK_SLOWDOWN
        );
        assert_eq!(send_wait(wait, 1), wait);
        assert_eq!(send_wait(wait, 7), wait);
        assert_eq!(send_wait(Duration::ZERO, 0), Duration::ZERO);
        assert_eq!(
            crate::platform::shell::FIRST_HOOK_SLOWDOWN == 1,
            !cfg!(windows),
            "only Windows starts a first hook cold"
        );
    }

    /// Hooks that report a message written mid-turn as a prompt the moment the agent queues it.
    struct QueuingHooks;

    impl crate::hooks::HookInterpreter for QueuingHooks {
        fn past_startup(&self, _event: &str, _payload: &serde_json::Value) -> bool {
            true
        }

        fn reports_prompt_when_queued(&self) -> bool {
            true
        }
    }

    static QUEUING_HOOKS: QueuingHooks = QueuingHooks;

    /// The queue waits for a message queued mid-turn to be reported only where the provider's
    /// hooks report one as it queues it and the launch's hooks are there to report it.
    #[test]
    fn a_queued_report_is_waited_for_only_where_the_launchs_hooks_give_one() {
        let (state, _dir) = app_state("queued-report-agents");
        let reports = |live: &LiveSession| {
            HookPrompts {
                state: &state,
                live,
                notes: &FlushNotes::default(),
            }
            .reports_prompt_when_queued()
        };
        let live = fake_live_session("s", AgentId::TEST, 120, 40, "sleep 30");
        assert!(!reports(&live), "hooks that declare nothing");
        let _hooks = crate::test_support::test_provider::declaring_hooks(&QUEUING_HOOKS);
        assert!(reports(&live));
        let bare = crate::test_support::bare_stand_in_of("s", AgentId::TEST, 120, 40);
        assert!(bare.hooks_absent());
        assert!(!reports(&bare), "a launch without hooks reports nothing");
    }

    /// A delayed report of the previous write or an unrelated prompt does not release the wait
    /// for the current write. The current report releases it even if it beats the waiter.
    #[test]
    fn the_wait_for_a_queued_report_follows_its_own_message() {
        let (state, dir) = app_state("queued-report-wait");
        insert_record(&state, &dir, "s", SessionStatus::Working);
        let live = fake_live_session("s", AgentId::TEST, 120, 40, "sleep 30");
        state.register_live(live.clone());
        let prompts = HookPrompts {
            state: &state,
            live: &live,
            notes: &FlushNotes::default(),
        };
        live.note_told_lost(
            ToldLost::Untaken,
            Some(format!("{}:0", live.launch_id)),
            "two".into(),
        );
        for (ticket, text) in [(1, "one"), (2, "two")] {
            let logical_id = format!("{}:{ticket}", live.launch_id);
            crate::session::term::send_message_with_id(
                &live,
                text,
                &logical_id,
                crate::session::term::Writing::default(),
                &|| false,
            )
            .unwrap();
        }
        QUEUED_REPORT_WAIT_OVERRIDE.with(|wait| wait.set(Some(Duration::ZERO)));
        state.note_prompt_sent(&live, Some("one"));
        assert!(!prompts.wait_for_queued_report(2), "the previous write");
        state.note_prompt_sent(&live, Some("another prompt"));
        assert!(!prompts.wait_for_queued_report(2), "an unrelated prompt");
        state.note_prompt_sent(&live, Some("two"));
        assert!(
            !prompts.wait_for_queued_report(2),
            "the older write told as lost"
        );

        // The test's bound gives the reporting thread time to run under load.
        let state = state.clone();
        let agent = live.clone();
        QUEUED_REPORT_WAIT_OVERRIDE.with(|wait| wait.set(Some(crate::test_support::PATIENCE)));
        let reporting = std::thread::spawn(move || state.note_prompt_sent(&agent, Some("two")));
        let reported = prompts.wait_for_queued_report(2);
        reporting.join().unwrap();
        assert!(reported);

        QUEUED_REPORT_WAIT_OVERRIDE.with(|wait| wait.set(Some(Duration::ZERO)));
        assert!(
            prompts.wait_for_queued_report(2),
            "the report was already in"
        );
        QUEUED_REPORT_WAIT_OVERRIDE.with(|wait| wait.set(None));
    }

    /// A message the write left in the box whole is noted under the id the drain wrote it as, so
    /// that a report of it sent later, found by its text, withdraws its `message_not_sent`, which
    /// carries no text to narrow the withdrawal by, and tells its sender and composer queue that it
    /// ran after all. One left in part is never found so.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_report_of_a_message_left_whole_in_the_box_withdraws_its_notice() {
        let (state, dir) = app_state("left-whole-report");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::TEST, 120, 40, "sleep 30");
        state.register_live(live.clone());
        let prompts = HookPrompts {
            state: &state,
            live: &live,
            notes: &FlushNotes::default(),
        };
        prompts.note_left_in_box(5, "peer", true);
        assert_eq!(
            live.note_prompt_sent(Some("peer")).ran_after_all,
            [(
                ToldLost::Unsent,
                Some(format!("{}:5", live.launch_id)),
                "peer".to_string()
            )]
        );

        let mut events = state.subscribe();
        prompts.note_left_in_box(6, "again", true);
        prompts.note_left_in_box(7, "part", false);
        state.note_prompt_sent(&live, Some("part"));
        state.note_prompt_sent(&live, Some("again"));
        let withdrawn: Vec<_> = std::iter::from_fn(|| events.try_recv().ok())
            .filter_map(|event| match event {
                Event::SessionNoticeWithdrawn {
                    session,
                    code,
                    detail,
                } => Some((session, code, detail)),
                _ => None,
            })
            .collect();
        assert_eq!(
            withdrawn,
            [(
                "s".to_string(),
                notice_code::MESSAGE_NOT_SENT,
                None::<String>
            )]
        );
    }

    #[test]
    fn submit_retry_respects_hook_permissions_and_lifecycle_holds() {
        let (state, dir) = app_state("submit-retry-permissions");
        insert_record(&state, &dir, "s", SessionStatus::WaitingUser);
        let live = fake_live_session("s", AgentId::CLAUDE, 120, 40, "sleep 30");
        state.register_live(live.clone());
        assert!(!state.permits_automatic_input("s"));
        state.apply_hook_status("s", SessionStatus::Idle).unwrap();
        live.mark_unsent(0);
        assert!(state.permits_automatic_input("s"));
        state.outbox.hold("s", HoldKind::Handoff);
        assert!(!state.permits_automatic_input("s"));
        state.outbox.release_hold("s");
        assert!(state.permits_automatic_input("s"));
        let mut record = state.session_record("s").unwrap();
        record.status = SessionStatus::Interrupted;
        state.save_session(&record).unwrap();
        assert!(!state.permits_automatic_input("s"));
    }

    #[tokio::test]
    async fn answering_a_codex_manual_approval_releases_queued_messages_off_the_reader() {
        let (state, dir) = app_state("codex-approval-outbox");
        insert_record(&state, &dir, "s", SessionStatus::Working);
        let live = fake_live_session("s", AgentId::CODEX, 80, 24, "sleep 30").with_auto_review();
        state.register_live(live.clone());
        live.on_output(include_bytes!("../../testdata/codex_working_title.bin"));
        assert!(
            !live.needs_user_action(),
            "ordinary auto-review work raises no hand"
        );
        live.on_output(include_bytes!("../../testdata/codex_approval_title.bin"));
        state.queue_message("s", "Queued while waiting");
        assert_eq!(
            state.flush_outbox("s", SessionStatus::Working),
            Drain::Pending
        );
        assert_eq!(state.outbox.len("s"), 1);
        let reader = live.clone();
        std::thread::spawn(move || {
            reader.on_output(include_bytes!("../../testdata/codex_working_title.bin"));
        })
        .join()
        .unwrap();
        let deadline = Instant::now() + PATIENCE;
        while state.outbox.len("s") != 0 {
            assert!(
                Instant::now() < deadline,
                "answering must release the message without another hook"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(!live.needs_user_action());
    }

    #[tokio::test]
    async fn a_prompt_hook_before_the_composer_redraw_is_retried_without_another_hook() {
        let (state, dir) = app_state("draft-redraw-retry");
        insert_record(&state, &dir, "s", SessionStatus::Working);
        let live = fake_live_session("s", AgentId::CLAUDE, 120, 40, "sleep 30").with_composer();
        state.register_live(live.clone());
        live.on_output(include_bytes!("../../testdata/claude_input_restored.bin"));
        live.write_terminal_input(b"typed\r").unwrap();
        live.note_prompt_sent(Some("typed"));
        // Written mid-turn once released, where Claude Code reports it as it queues it.
        let queued = crate::test_support::report_prompts_once_written(
            &state,
            &live,
            &["peer message"],
            None,
        );
        state.queue_message("s", "peer message");
        assert_eq!(
            state.flush_outbox("s", SessionStatus::Working),
            Drain::Pending
        );
        crate::session::dialogs::watch(&state, &live);
        live.on_output(b"\x1b[2J\x1b[H");
        live.on_output(include_bytes!(
            "../../testdata/claude_input_placeholder.bin"
        ));
        let deadline = Instant::now() + PATIENCE;
        while state.outbox.len("s") > 0 {
            assert!(
                Instant::now() < deadline,
                "the clean composer never released the queued message"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        queued.join().unwrap();
    }

    const LAUNCH_DIALOG: &str = "  Resume this conversation?\r\n  \u{276f} 1. Resume\r\n    2. Start a new conversation\r\n  Enter to confirm \u{b7} Esc to resume\r\n";
    const CLEAR_SCREEN: &str = "\x1b[2J\x1b[H";

    /// A dialog on the screen holds the writes, shows the session as waiting for the user, and the
    /// queue goes in once the screen shows none.
    #[test]
    fn an_agent_dialog_on_the_screen_holds_writes_until_it_is_gone() {
        let (state, dir) = app_state("state-agent-dialog");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state.register_live(live.clone());
        assert_eq!(state.write_hold("s"), None);

        live.on_output(LAUNCH_DIALOG.as_bytes());
        let hold = state.write_hold("s").expect("held");
        assert_eq!(hold.code(), "agent_dialog");
        assert_eq!(hold.dialog(), Some("claude_resume_at_launch"));
        assert_eq!(
            state
                .wire_session(state.session_record("s").unwrap())
                .status,
            SessionStatus::WaitingUser
        );

        state.queue_message("s", "go on");
        assert_eq!(state.flush_outbox("s", SessionStatus::Idle), Drain::Pending);
        assert_eq!(state.outbox.len("s"), 1);

        live.on_output(CLEAR_SCREEN.as_bytes());
        assert_eq!(state.write_hold("s"), None);
        assert_eq!(state.flush_outbox("s", SessionStatus::Idle), Drain::Clear);
        assert_eq!(state.outbox.len("s"), 0);
    }

    /// Claude Code's dialog about whose a resumed conversation is has Exit focused, so a write would
    /// have the Enter pick Exit and end the session: while it, or the confirmation of Copy, is on
    /// the screen (real captures of 2.1.340), nothing is written, the session reads as waiting for
    /// the user, and once Continue has forked the conversation and the prompt is back both messages
    /// are written into the fork's box, one terminal write each.
    #[test]
    fn the_account_dialogs_hold_the_queue_until_the_fork_shows_its_prompt() {
        for (name, capture, code) in [
            (
                "the owner dialog",
                &include_bytes!("../../testdata/claude_account_owner_dialog_2.1.340.bin")[..],
                "claude_account_owner",
            ),
            (
                "the owner dialog with a known account",
                &include_bytes!("../../testdata/claude_account_owner_dialog_known_2.1.340.bin")[..],
                "claude_account_owner",
            ),
            (
                "the confirmation",
                &include_bytes!("../../testdata/claude_account_copy_confirm_2.1.340.bin")[..],
                "claude_account_copy_confirm",
            ),
        ] {
            let (state, dir) = app_state("state-claude-account-dialog");
            insert_record(&state, &dir, "s", SessionStatus::Idle);
            let live = fake_live_session("s", AgentId::CLAUDE, 120, 40, "sleep 30");
            state.register_live(live.clone());
            assert_eq!(state.write_hold("s"), None, "{name}");

            live.on_output(capture);
            let hold = state
                .write_hold("s")
                .unwrap_or_else(|| panic!("{name}: not held"));
            assert_eq!(hold.code(), "agent_dialog", "{name}");
            assert_eq!(hold.dialog(), Some(code), "{name}");
            assert_eq!(
                state
                    .wire_session(state.session_record("s").unwrap())
                    .status,
                SessionStatus::WaitingUser,
                "{name}"
            );
            assert!(live.waits_for_user(), "{name}");

            state.queue_message("s", "first");
            state.queue_message("s", "second");
            let before = live.input_writes();
            assert_eq!(
                state.flush_outbox("s", SessionStatus::Idle),
                Drain::Pending,
                "{name}"
            );
            assert_eq!(
                live.input_writes(),
                before,
                "{name}: written into the dialog"
            );
            assert_eq!(state.outbox.len("s"), 2, "{name}");

            live.on_output(CLEAR_SCREEN.as_bytes());
            live.on_output(include_bytes!(
                "../../testdata/claude_account_copy_continue_2.1.340.bin"
            ));
            assert_eq!(state.write_hold("s"), None, "{name}: the fork's prompt");
            assert_eq!(
                state.flush_outbox("s", SessionStatus::Idle),
                Drain::Clear,
                "{name}"
            );
            assert_eq!(
                live.input_writes(),
                before + 2,
                "{name}: each message is pasted into the fork's box"
            );
            assert_eq!(state.outbox.len("s"), 0, "{name}");
        }
    }

    /// The watch publishes the session when a dialog comes and goes, and writes out what waited.
    #[tokio::test]
    async fn the_dialog_watch_raises_the_hand_and_releases_the_queue() {
        let (state, dir) = app_state("state-agent-dialog-watch");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state.register_live(live.clone());
        crate::session::dialogs::watch(&state, &live);
        let mut events = state.subscribe();

        live.on_output(LAUNCH_DIALOG.as_bytes());
        let deadline = Instant::now() + PATIENCE;
        loop {
            match events.try_recv() {
                Ok(Event::SessionUpserted { session }) => {
                    assert_eq!(session.status, SessionStatus::WaitingUser);
                    break;
                }
                _ => {
                    assert!(Instant::now() < deadline, "the hand was not raised");
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            }
        }

        state.queue_message("s", "go on");
        live.on_output(CLEAR_SCREEN.as_bytes());
        let deadline = Instant::now() + PATIENCE;
        while state.outbox.len("s") != 0 {
            assert!(Instant::now() < deadline, "the queue was not released");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    /// A launch dialog that comes up as a message is written discards it: the message is queued
    /// again, no unsent mark holds the queue, and the user is told what happened.
    #[test]
    fn a_message_a_launch_dialog_discarded_is_queued_again_and_announced() {
        let (state, dir) = app_state("state-agent-dialog-discard");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state.register_live(live.clone());
        *state.send_wait.lock().unwrap() = Some(Duration::ZERO);
        let mut events = state.subscribe();
        state.queue_message("s", "go on");
        state.queue_message("s", "and then");

        let screen = live.clone();
        ON_SEND_WAIT.with(|on_wait| {
            *on_wait.borrow_mut() = Some(Box::new(move || {
                screen.on_output(LAUNCH_DIALOG.as_bytes());
            }))
        });
        let outcome = state.flush_outbox("s", SessionStatus::Idle);

        assert_eq!(outcome, Drain::Discarded(0));
        assert_eq!(state.outbox.len("s"), 2);
        assert!(!live.unsent_waiting());
        assert!(matches!(
            state.write_hold("s"),
            Some(WriteHold::AgentDialog(_))
        ));
        let mut announced = None;
        while let Ok(event) = events.try_recv() {
            if let Event::SessionNotice {
                session,
                code,
                params,
                ..
            } = event
            {
                announced = Some((session, code, params));
            }
        }
        let (session, code, params) = announced.expect("a notice");
        assert_eq!(
            (session.as_str(), code.as_str()),
            ("s", "message_discarded_by_dialog")
        );
        assert_eq!(params.get("agent").map(String::as_str), Some("Claude Code"));
    }

    /// The dialog a write closes within milliseconds is gone before anything looks at the screen
    /// after the write, and the message is still known to have been discarded: the screen is looked
    /// at on every chunk of output while the write is waited on. With the dialog gone, the message
    /// is written again at once.
    #[test]
    fn a_dialog_drawn_and_closed_inside_the_write_still_discards_the_message() {
        let (state, dir) = app_state("state-agent-dialog-closed");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state.register_live(live.clone());
        *state.send_wait.lock().unwrap() = Some(Duration::ZERO);
        state.queue_message("s", "go on");

        let screen = live.clone();
        ON_SEND_WAIT.with(|on_wait| {
            *on_wait.borrow_mut() = Some(Box::new(move || {
                screen.on_output(LAUNCH_DIALOG.as_bytes());
                screen.on_output(CLEAR_SCREEN.as_bytes());
            }))
        });
        let before = live.input_writes();
        let outcome = state.flush_outbox("s", SessionStatus::Idle);

        // Written again, and what the second write came to is the answer: the stand-in sends no
        // prompt, so this time it is left unsent.
        assert_eq!(
            live.input_writes(),
            before + 2,
            "the discarded message was written again"
        );
        assert_eq!(outcome, Drain::Unsent(0));
        assert_eq!(state.outbox.len("s"), 0);
        assert!(live.unsent_waiting());
        assert_eq!(state.write_hold("s"), Some(WriteHold::UnsentMessage));
        assert_eq!(live.look_for_dialog().current, None);
    }

    /// The user is told a message was not sent, and a prompt the agent reports after it, which
    /// says it was sent after all, withdraws that; a later prompt withdraws nothing more.
    #[test]
    fn a_late_report_of_an_unsent_message_withdraws_its_notice() {
        let (state, dir) = app_state("state-unsent-withdrawn");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state.register_live(live.clone());
        *state.send_wait.lock().unwrap() = Some(Duration::ZERO);
        let mut events = state.subscribe();
        state.queue_message("s", "go on");

        assert_eq!(
            state.flush_outbox("s", SessionStatus::Idle),
            Drain::Unsent(0)
        );
        let mut drained = Vec::new();
        while let Ok(event) = events.try_recv() {
            drained.push(event);
        }
        let notice = drained.iter().find_map(|event| match event {
            Event::SessionNotice {
                session,
                code,
                params,
                ..
            } => Some((
                session.clone(),
                code.as_str(),
                params.get("submit_retry").cloned(),
            )),
            _ => None,
        });
        assert_eq!(
            notice,
            Some((
                "s".to_string(),
                "message_not_sent",
                Some("once".to_string())
            ))
        );

        state.note_prompt_sent(&live, Some("go on"));
        let withdrawn: Vec<(String, Code)> = std::iter::from_fn(|| events.try_recv().ok())
            .filter_map(|event| match event {
                Event::SessionNoticeWithdrawn { session, code, .. } => Some((session, code)),
                _ => None,
            })
            .collect();
        assert_eq!(
            withdrawn,
            vec![("s".to_string(), notice_code::MESSAGE_NOT_SENT)]
        );
        assert!(!live.unsent_waiting());

        state.note_prompt_sent(&live, Some("later"));
        assert!(std::iter::from_fn(|| events.try_recv().ok())
            .all(|event| !matches!(event, Event::SessionNoticeWithdrawn { .. })));
    }

    /// A view of background agents takes the message it is written while it comes up: the message
    /// is not queued again and holds nothing, the sender is told it did not reach the conversation,
    /// and the user is told where it went.
    #[test]
    fn a_message_a_view_of_background_agents_took_is_announced_and_not_queued_again() {
        let (state, dir) = app_state("state-agent-view-diverted");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state.register_live(live.clone());
        *state.send_wait.lock().unwrap() = Some(Duration::ZERO);
        let mut events = state.subscribe();
        state.queue_message("s", "go on");
        state.queue_message("s", "and then");

        let screen = live.clone();
        ON_SEND_WAIT.with(|on_wait| {
            *on_wait.borrow_mut() = Some(Box::new(move || {
                screen.on_output("  \u{25ef} main\r\n".as_bytes());
            }))
        });
        let outcome = state.flush_outbox("s", SessionStatus::Idle);

        assert_eq!(outcome, Drain::Diverted(0));
        assert_eq!(state.outbox.len("s"), 1);
        assert!(!live.unsent_waiting());
        assert!(matches!(
            state.write_hold("s"),
            Some(WriteHold::AgentDialog(_))
        ));
        let mut announced = None;
        while let Ok(event) = events.try_recv() {
            if let Event::SessionNotice { session, code, .. } = event {
                announced = Some((session, code));
            }
        }
        let (session, code) = announced.expect("a notice");
        assert_eq!(
            (session.as_str(), code.as_str()),
            ("s", "message_diverted_by_view")
        );
    }

    /// A flush has nothing to write to while no process is registered, and must not take the queue
    /// apart on the way to finding that out. The queue's own properties are
    /// `crate::messaging::outbox`'s to test; what matters here is that the status gate and the
    /// live-session check come first.
    #[test]
    fn a_flush_with_nowhere_to_write_leaves_the_queue_alone() {
        let (state, _dir) = app_state("state-outbox");
        state.queue_message("s", "first");
        state.queue_message("s", "second");

        assert_eq!(state.flush_outbox("s", SessionStatus::Idle), Drain::Pending);
        assert_eq!(
            state.flush_outbox("s", SessionStatus::WaitingUser),
            Drain::Pending
        );
        assert_eq!(state.outbox.len("s"), 2);

        // A relaunch that failed has nothing left that would ever release these.
        state.discard_outbox("s");
        assert_eq!(state.outbox.len("s"), 0);
    }

    /// A handoff holds the queue of the session it moves. The queue is not forgotten when that
    /// session's process ends meanwhile; it goes to the successor the holder names, and is
    /// discarded, not stranded, when the session has nowhere to be written and no successor.
    #[test]
    fn a_held_queue_outlives_its_sessions_process_and_goes_where_its_holder_says() {
        let (state, dir) = app_state("state-held-queue");
        insert_record(&state, &dir, "t", SessionStatus::Idle);
        let successor = crate::test_support::idle_stand_in("t");
        state.register_live(successor.clone());
        let live = crate::test_support::idle_stand_in("s");
        state.register_live(live.clone());
        let hold = state.hold_outbox("s");
        state.queue_message("s", "one");
        let was_current = state.remove_live(&live);
        state.after_live_removed("s", was_current);
        assert_eq!(state.outbox.len("s"), 1);

        // No runtime here, so the successor's queue is left for a flush to write.
        hold.forward_to("t");
        drop(hold);
        assert_eq!((state.outbox.len("s"), state.outbox.len("t")), (0, 1));

        let hold = state.hold_outbox("u");
        state.queue_message("u", "two");
        drop(hold);
        assert_eq!(state.outbox.len("u"), 0);

        // A successor with no process takes nothing either, and keeps nothing for a later resume.
        let mut events = state.subscribe();
        let hold = state.hold_outbox("v");
        state.queue_message("v", "three");
        hold.forward_to("w");
        drop(hold);
        assert_eq!((state.outbox.len("v"), state.outbox.len("w")), (0, 0));
        match events.try_recv().expect("a notice") {
            Event::SessionNotice { session, code, .. } => {
                assert_eq!(
                    (session.as_str(), code.as_str()),
                    ("w", "handoff_messages_dropped")
                );
            }
            other => panic!("expected a notice, got {other:?}"),
        }

        // A hold taken for a sharing change says so when it drops what it held.
        let mut events = state.subscribe();
        let hold = state.hold_outbox_for_sharing("z");
        state.queue_message("z", "five");
        drop(hold);
        assert_eq!(state.outbox.len("z"), 0);
        match events.try_recv().expect("a notice") {
            Event::SessionNotice { session, code, .. } => {
                assert_eq!(
                    (session.as_str(), code.as_str()),
                    ("z", "sharing_messages_dropped")
                );
            }
            other => panic!("expected a notice, got {other:?}"),
        }

        // Unless it is being launched: the launch will flush what is queued for it.
        state
            .store
            .insert_session(&session_record("x", SessionStatus::Idle))
            .unwrap();
        let claim = state.begin_launch("x").unwrap();
        let hold = state.hold_outbox("y");
        state.queue_message("y", "four");
        hold.forward_to("x");
        drop(hold);
        assert_eq!(state.outbox.len("x"), 1);
        drop(claim);
    }

    /// A hold that forwards its queue to a successor sends the plain messages and counts the ones
    /// with images or a slash command as lost, saying so.
    #[test]
    fn a_held_queue_forwards_no_message_that_is_more_than_text() {
        let (state, dir) = app_state("state-held-shaped");
        insert_record(&state, &dir, "t", SessionStatus::Idle);
        let successor = crate::test_support::idle_stand_in("t");
        state.register_live(successor.clone());
        let live = crate::test_support::idle_stand_in("s");
        state.register_live(live.clone());
        let mut events = state.subscribe();
        let hold = state.hold_outbox("s");
        state.queue_message("s", "one");
        state
            .queue_users_shaped("s", "/status", crate::session::term::Shape::Command)
            .unwrap();
        hold.forward_to("t");
        drop(hold);
        assert_eq!((state.outbox.len("s"), state.outbox.len("t")), (0, 1));
        match events.try_recv().expect("a notice") {
            Event::SessionNotice { session, code, .. } => {
                assert_eq!(
                    (session.as_str(), code.as_str()),
                    ("t", "handoff_messages_dropped")
                );
            }
            other => panic!("expected a notice, got {other:?}"),
        }
    }

    /// While a turn's usage limit holds a session, Octoboard's messages stay queued, the user's own
    /// go past them, the hold is reported after the holds that come before it, and queuing does not
    /// end the automatic switch's wait for quota; once it lets go the held ones follow in order.
    #[test]
    fn a_usage_limit_hold_keeps_octoboard_s_messages_and_lets_the_user_s_through() {
        let (state, dir) = app_state("state-usage-limit-hold");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state.register_live(live.clone());
        let judgement = live.usage_limit.begin_judging(1);
        live.usage_limit.judged(judgement, true);
        assert_eq!(state.write_hold("s"), Some(WriteHold::UsageLimit));
        assert!(
            state.permits_automatic_input("s"),
            "a draft is still restored"
        );

        state.quota_recovery.wait_for_test(&state, "s");
        assert!(state.quota_recovery.is_waiting_for_test("s"));
        state.queue_message("s", "from the owner");
        assert!(
            state.quota_recovery.is_waiting_for_test("s"),
            "a held message opens no turn"
        );
        let before = live.input_writes();
        assert_eq!(
            state.flush_outbox("s", SessionStatus::Idle),
            Drain::HeldForUsageLimit
        );
        assert_eq!(live.input_writes(), before);

        state.queue_users_message("s", "mine");
        assert!(!state.quota_recovery.is_waiting_for_test("s"));
        assert_eq!(
            state.flush_outbox("s", SessionStatus::Idle),
            Drain::HeldForUsageLimit
        );
        assert_eq!(live.input_writes(), before + 1, "the user's message went");
        assert_eq!(state.outbox.len("s"), 1);

        // A handoff's hold comes first.
        let hold = state.hold_outbox("s");
        assert_eq!(state.write_hold("s"), Some(WriteHold::Handoff));
        drop(hold);
        // A restart's is not reported at all.
        let hold = state.hold_outbox_for_restart("s");
        assert_eq!(state.write_hold("s"), Some(WriteHold::UsageLimit));
        hold.forward_to("s");
        drop(hold);
        assert_eq!(state.outbox.len("s"), 1, "kept where it was");

        assert!(live.usage_limit.release_armed_at(1));
        assert_eq!(state.write_hold("s"), None);
        assert_eq!(state.flush_outbox("s", SessionStatus::Idle), Drain::Clear);
        assert_eq!(live.input_writes(), before + 2);
    }

    /// A restart's hold keeps the queue across the end of the process it restarts, and leaves it
    /// for the relaunch when told to; without a relaunch it goes, with nothing announced.
    #[test]
    fn a_restart_s_hold_keeps_the_queue_for_the_relaunched_process() {
        let (state, dir) = app_state("state-restart-hold");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = crate::test_support::idle_stand_in("s");
        state.register_live(live.clone());
        let hold = state.hold_outbox_for_restart("s");
        state.queue_message("s", "one");
        let was_current = state.remove_live(&live);
        state.after_live_removed("s", was_current);
        assert_eq!(state.outbox.len("s"), 1);
        let claim = state.begin_launch("s").unwrap();
        hold.forward_to("s");
        drop(hold);
        assert_eq!(state.outbox.len("s"), 1, "left for the launch to write");
        drop(claim);

        let mut events = state.subscribe();
        let hold = state.hold_outbox_for_restart("s");
        drop(hold);
        assert_eq!(state.outbox.len("s"), 0);
        assert!(events.try_recv().is_err(), "nothing announced");
    }

    /// The hold for the usage limit has its place among the reasons nothing is written: after the
    /// agent's dialogs, actions and errors and after a sharing change or a handoff, before a
    /// submission that may have been accepted and a message left unsent.
    #[test]
    fn a_usage_limit_hold_takes_its_place_among_the_reasons_for_a_hold() {
        let (state, dir) = app_state("state-usage-limit-precedence");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state.register_live(live.clone());
        let judgement = live.usage_limit.begin_judging(1);
        live.usage_limit.judged(judgement, true);
        live.mark_unsent(live.prompts_sent());
        live.mark_submission_uncertain(live.prompts_sent());
        assert_eq!(
            state.write_hold("s"),
            Some(WriteHold::UsageLimit),
            "before an uncertain submission and an unsent message"
        );
        let hold = state.write_hold("s").unwrap();
        assert_eq!(hold.code(), "usage_limit");
        assert_eq!(hold.dialog(), None);

        let handoff = state.hold_outbox("s");
        assert_eq!(state.write_hold("s"), Some(WriteHold::Handoff));
        let sharing = state.hold_outbox_for_sharing("s");
        assert_eq!(state.write_hold("s"), Some(WriteHold::SharingChange));
        live.mark_agent_error();
        assert_eq!(state.write_hold("s"), Some(WriteHold::AgentError));
        live.on_output(LAUNCH_DIALOG.as_bytes());
        assert!(matches!(
            state.write_hold("s"),
            Some(WriteHold::AgentDialog(_))
        ));
        drop((handoff, sharing));
    }

    /// Codex's usage prompt, drawn as its screen shows when the account is out of credits.
    const CODEX_CREDIT_LIMIT: &str = "You've reached your workspace credit limit\r\nYour workspace is out of credits. Ask your workspace owner to add more. Your included usage resets at 10:09 on 14 Nov.\r\n\u{203a} 1. Request credits\r\nPress a number to choose\r\n";

    /// While Codex shows its usage prompt, everything Octoboard writes stays queued, since the
    /// Enter ending a message would pick "Request credits"; the session reads as waiting for the
    /// user, but is still one the automatic account switch may switch; once the prompt is gone the
    /// queue is written, oldest first.
    #[test]
    fn codex_s_usage_prompt_holds_the_queue_until_it_is_gone() {
        use crate::test_support::{idle_stand_in_of, AcceptingServer};
        let (state, dir) = app_state("state-codex-usage-prompt");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let mut record = state.session_record("s").unwrap();
        record.agent = AgentId::CODEX;
        state.store.update_session(&record).unwrap();
        let server = AcceptingServer::new();
        let live = idle_stand_in_of("s", AgentId::CODEX).with_transport(server.clone());
        state.register_live(live.clone());
        assert_eq!(state.write_hold("s"), None);

        live.on_output(CODEX_CREDIT_LIMIT.as_bytes());
        let hold = state.write_hold("s").expect("held");
        assert_eq!(hold.code(), "agent_dialog");
        assert_eq!(hold.dialog(), Some("codex_usage_limit"));
        assert_eq!(
            state
                .wire_session(state.session_record("s").unwrap())
                .status,
            SessionStatus::WaitingUser
        );
        assert!(live.waits_for_user());
        assert!(
            !live.waits_for_user_beyond_usage_limit(),
            "the automatic switch still treats it as switchable"
        );

        state.queue_message("s", "first");
        state.queue_message("s", "second");
        assert_eq!(state.flush_outbox("s", SessionStatus::Idle), Drain::Pending);
        assert!(server.offered().is_empty(), "{:?}", server.offered());
        assert_eq!(state.outbox.len("s"), 2);

        live.on_output(CLEAR_SCREEN.as_bytes());
        assert_eq!(state.write_hold("s"), None);
        assert_eq!(state.flush_outbox("s", SessionStatus::Idle), Drain::Clear);
        assert_eq!(server.offered(), ["first", "second"]);
    }

    /// A relaunch after a restart puts its instruction ahead of what the restart carried over, and
    /// what is queued is written once the relaunch has started a process; a relaunch that fails
    /// takes its instruction back and leaves the rest held for a restore.
    #[test]
    fn a_relaunch_s_instruction_goes_ahead_of_what_a_restart_carried() {
        let (state, dir) = app_state("state-relaunch-instruction");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let hold = state.hold_outbox_for_restart("s");
        state.queue_message("s", "carried");
        state.queue_relaunch_instruction("s", "carry on");
        assert!(state.outbox.blocks_writes("s"));

        assert!(state.relaunch_failed_after_restart("s"));
        assert_eq!(state.outbox.len("s"), 1, "the instruction is taken back");
        assert!(state.outbox.blocks_writes("s"));

        state.queue_relaunch_instruction("s", "carry on again");
        assert!(state.relaunched_after_restart("s"));
        assert!(
            !state.outbox.blocks_writes("s"),
            "written into the relaunch"
        );
        assert!(state.outbox.is_held("s"), "and kept if it ends");
        assert_eq!(state.take_queued("s"), ["carry on again", "carried"]);
        drop(hold);

        // With no restart holding the queue, an instruction is queued like any message.
        state.queue_message("s", "first");
        state.queue_relaunch_instruction("s", "then this");
        assert!(!state.relaunch_failed_after_restart("s"));
        assert_eq!(state.take_queued("s"), ["first", "then this"]);
    }

    /// Two idle sessions with a process each: `held`, whose queue holds only a message held until
    /// the next one is written, and `plain`, with a message a drain may take.
    fn held_and_plain(label: &str) -> (Arc<AppState>, Vec<crate::test_support::StandIn>) {
        let (state, dir) = app_state(label);
        let mut live = Vec::new();
        for id in ["held", "plain"] {
            insert_record(&state, &dir, id, SessionStatus::Idle);
            let process = fake_live_session(id, AgentId::CLAUDE, 80, 24, "sleep 30");
            state.register_live(process.clone());
            live.push(process);
        }
        state.outbox.queue_held("held", "given back");
        state.queue_message("plain", "go on");
        (state, live)
    }

    /// A message held until the next one is written is not one to flush: with nothing else queued
    /// the flush on the calling thread starts no drain, where a message a drain may take starts
    /// one.
    #[test]
    fn a_held_message_alone_is_not_flushed() {
        let (state, _live) = held_and_plain("state-held-alone-flush");
        let before = state.outbox.drains_started();
        state.flush_pending_outbox("held");
        assert_eq!(state.outbox.drains_started(), before);
        assert_eq!(state.outbox.len("held"), 1);

        state.flush_pending_outbox("plain");
        assert_eq!(state.outbox.drains_started(), before + 1);
    }

    /// Nor does the retry start a flush for it. The flush runs in a blocking task, which holds the
    /// paused clock until it ends, so none is still to come once the runtime has settled.
    #[tokio::test]
    async fn a_held_message_alone_is_not_retried() {
        let (state, _live) = held_and_plain("state-held-alone-retry");
        let before = state.outbox.drains_started();
        state.retry_pending_outbox("held");
        crate::test_support::runtime_settled().await;
        assert_eq!(state.outbox.drains_started(), before);
        assert_eq!(state.outbox.len("held"), 1);

        state.retry_pending_outbox("plain");
        let deadline = Instant::now() + PATIENCE;
        while state.outbox.drains_started() == before {
            assert!(Instant::now() < deadline, "the retry started no flush");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    /// What a drain made of a message it took from the composer's queue is placed there: written,
    /// it leaves; left unsent, taken by a view, gone elsewhere or written only in part, it comes
    /// back as manual, not delivered, with the code of the notice about it; refused as it was
    /// written, it comes back as manual, refused, with the refusal's code. A message the agent
    /// left unsent while its submit key is retried leaves again on a prompt reported after it; one
    /// left as a draft in the box only on a report of its own text, found by its id.
    #[test]
    fn what_a_drain_made_of_a_composers_message_is_placed_in_its_queue() {
        use crate::messaging::outbox::{ComposerLeft, RefusalKind, Refused};
        use crate::protocol::{QueuedMessage, QueuedMessageState, QueuedMode};
        use crate::state::composer::How;

        let refused = |kind| {
            ComposerLeft::Refused(Refused {
                reason: "why".to_string(),
                kind,
            })
        };
        let not_delivered = QueuedMessageFailureKind::NotDelivered;
        let refusal = QueuedMessageFailureKind::Refused;
        let cases: Vec<(ComposerLeft, Option<(&str, QueuedMessageFailureKind)>)> = vec![
            (ComposerLeft::Written, None),
            (
                ComposerLeft::Unsent,
                Some(("message_not_sent", not_delivered)),
            ),
            (
                ComposerLeft::LeftWhole,
                Some(("message_not_sent", not_delivered)),
            ),
            (
                ComposerLeft::LeftInPart,
                Some(("message_left_in_part", not_delivered)),
            ),
            (
                ComposerLeft::Diverted,
                Some(("message_diverted_by_view", not_delivered)),
            ),
            (
                ComposerLeft::WentElsewhere("text".to_string()),
                Some(("message_not_delivered", not_delivered)),
            ),
            (
                ComposerLeft::Lost,
                Some(("queued_messages_dropped", not_delivered)),
            ),
            (
                refused(RefusalKind::Agent),
                Some(("message_refused", refusal)),
            ),
            (
                refused(RefusalKind::Unwritable),
                Some(("message_not_written", refusal)),
            ),
            (
                refused(RefusalKind::OtherCommand("/a".into(), "/b".into())),
                Some(("command_not_recognised", refusal)),
            ),
            (
                refused(RefusalKind::NoSuchCommand("/a".into())),
                Some(("command_not_found", refusal)),
            ),
        ];
        let (state, dir) = app_state("state-composer-outcomes");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        for (n, (left, expected)) in cases.into_iter().enumerate() {
            let id = format!("m{n}");
            state
                .composer_add(
                    "s",
                    QueuedMessage {
                        id: id.clone(),
                        segments: crate::protocol::text_segments(&id),
                        command: false,
                        mode: QueuedMode::WhenIdle,
                        state: QueuedMessageState::Waiting,
                        failure: None,
                        created_at: 1,
                        wait: None,
                    },
                    Vec::new(),
                )
                .unwrap();
            state
                .composer_begin_send("s", &id, How::Now, false)
                .unwrap();
            let ticket = 1 + n as u64;
            state.composer_note_ticket(&id, ticket);
            HookPrompts {
                state: &state,
                live: &live,
                notes: &FlushNotes::default(),
            }
            .composer_outcome(ticket, left.clone());
            let queued = state.queued_messages("s").unwrap();
            let found = queued.iter().find(|message| message.id == id);
            match expected {
                None => assert!(found.is_none(), "{left:?}"),
                Some((code, kind)) => {
                    let message = found.unwrap_or_else(|| panic!("{left:?} is back"));
                    assert_eq!(message.state, QueuedMessageState::Waiting, "{left:?}");
                    assert_eq!(message.mode, QueuedMode::Manual, "{left:?}");
                    let failure = message.failure.as_ref().expect("a failure");
                    assert_eq!(
                        (failure.code.as_str(), failure.kind),
                        (code, kind),
                        "{left:?}"
                    );
                    // The English text the session's notice of it carries.
                    assert!(!failure.message.is_empty(), "{left:?}");
                }
            }
        }
        let queued = |id: &str| {
            state
                .queued_messages("s")
                .unwrap()
                .iter()
                .any(|message| message.id == id)
        };
        // The one the agent left unsent is sent after all; the one left whole as a draft is not
        // taken out by that.
        assert!(queued("m1") && queued("m2"));
        state.composer_unsent_sent("s", 2);
        assert!(!queued("m1"));
        assert!(queued("m2"));
        // A report of its own text takes it out.
        state.tell_senders_of(
            "s",
            AgentId::CLAUDE,
            SenderNote::RanAfterAll,
            &[(Some(format!("{}:3", live.launch_id)), "m2".to_string())],
        );
        assert!(!queued("m2"));
    }

    /// A message left unsent whose submit key is no longer retried is forgotten as the one a
    /// prompt reported next takes out of its queue: it stays back, as not delivered.
    #[test]
    fn a_composers_message_left_as_a_draft_once_its_retry_ends_stays_back_in_its_queue() {
        use crate::protocol::{QueuedMessage, QueuedMessageState, QueuedMode};
        use crate::state::composer::How;

        let (state, dir) = app_state("state-composer-forget-unsent");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state
            .composer_add(
                "s",
                QueuedMessage {
                    id: "m".into(),
                    segments: crate::protocol::text_segments("m"),
                    command: false,
                    mode: QueuedMode::WhenIdle,
                    state: QueuedMessageState::Waiting,
                    failure: None,
                    created_at: 1,
                    wait: None,
                },
                Vec::new(),
            )
            .unwrap();
        state
            .composer_begin_send("s", "m", How::Now, false)
            .unwrap();
        state.composer_note_ticket("m", 1);
        HookPrompts {
            state: &state,
            live: &live,
            notes: &FlushNotes::default(),
        }
        .composer_outcome(1, ComposerLeft::Unsent);
        assert!(state.composer_forget_unsent("s", 1), "it was noted");
        assert!(!state.composer_forget_unsent("s", 1), "once");
        state.composer_unsent_sent("s", 1);
        assert!(state
            .queued_messages("s")
            .unwrap()
            .iter()
            .any(|message| message.id == "m"));
    }

    /// A notice of a composer's message says it is back in its queue exactly where its row was
    /// marked by it: not a second time for a message already put back, nor for a ticket the queue
    /// does not know, and a message told of by its sender note the same way.
    #[test]
    fn a_composers_notice_is_marked_back_only_where_its_row_was_marked() {
        use crate::protocol::{QueuedMessage, QueuedMessageState, QueuedMode};
        use crate::state::composer::How;

        let (state, dir) = app_state("state-composer-marked-exactly");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        for (id, ticket) in [("m", 1), ("n", 2)] {
            state
                .composer_add(
                    "s",
                    QueuedMessage {
                        id: id.into(),
                        segments: crate::protocol::text_segments(id),
                        command: false,
                        mode: QueuedMode::WhenIdle,
                        state: QueuedMessageState::Waiting,
                        failure: None,
                        created_at: 1,
                        wait: None,
                    },
                    Vec::new(),
                )
                .unwrap();
            state.composer_begin_send("s", id, How::Now, false).unwrap();
            state.composer_note_ticket(id, ticket);
        }
        let notes = FlushNotes::default();
        let prompts = HookPrompts {
            state: &state,
            live: &live,
            notes: &notes,
        };
        assert!(prompts.composer_outcome(1, ComposerLeft::LeftWhole));
        assert!(notes.back(1));
        assert!(
            !prompts.composer_outcome(1, ComposerLeft::Diverted),
            "already back"
        );
        assert!(
            !prompts.composer_outcome(9, ComposerLeft::Unsent),
            "unknown"
        );
        assert!(!notes.back(9));

        let logical = |ticket: u64| Some(format!("{}:{ticket}", live.launch_id));
        let told = |ticket: u64| {
            state.tell_senders_of(
                "s",
                AgentId::CLAUDE,
                SenderNote::NotTaken,
                &[(logical(ticket), "n".to_string()), (None, "x".to_string())],
            )
        };
        assert_eq!(told(2), [true, false], "marked once, never with no id");
        assert_eq!(told(2), [false, false], "already back");
    }

    /// A message left in the input box only in part stays back in its queue when the agent then
    /// reports a prompt sent: that prompt sent what the box held, its first pieces with whatever
    /// went in after them, never the message. Its files count as written, the agent having had
    /// their paths.
    #[test]
    fn a_composers_message_left_in_part_stays_back_after_a_prompt_is_sent() {
        use crate::messaging::outbox::ComposerLeft;
        use crate::protocol::{QueuedMessage, QueuedMessageState, QueuedMode};
        use crate::state::composer::How;

        let (state, dir) = app_state("state-composer-left-in-part");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state
            .composer_add(
                "s",
                QueuedMessage {
                    id: "m".to_string(),
                    segments: crate::protocol::text_segments("look at this"),
                    command: false,
                    mode: QueuedMode::WhenIdle,
                    state: QueuedMessageState::Waiting,
                    failure: None,
                    created_at: 1,
                    wait: None,
                },
                Vec::new(),
            )
            .unwrap();
        state
            .composer_begin_send("s", "m", How::Idle, false)
            .unwrap();
        state.composer_note_ticket("m", 1);
        HookPrompts {
            state: &state,
            live: &live,
            notes: &FlushNotes::default(),
        }
        .composer_outcome(1, ComposerLeft::LeftInPart);
        state.composer_unsent_sent("s", 1);
        let queued = state.queued_messages("s").unwrap();
        let message = queued
            .iter()
            .find(|message| message.id == "m")
            .expect("still back in its queue");
        assert_eq!(message.mode, QueuedMode::Manual);
        let failure = message.failure.as_ref().expect("a failure");
        assert_eq!(failure.code, "message_left_in_part");
        // Worded as back in the queue, to be sent again from there.
        assert_eq!(
            failure.params.get("queue").map(String::as_str),
            Some("back")
        );
    }

    /// The notice of a message left in the box in part says whether the whole message is back in
    /// its composer queue, which its wording turns on.
    #[test]
    fn a_message_left_in_part_is_noticed_with_where_it_went_back_to() {
        let queued = left_in_part_notice(AgentId::CODEX, true);
        assert_eq!(queued.code, notice_code::MESSAGE_LEFT_IN_PART);
        assert_eq!(queued.params.get("queue").map(String::as_str), Some("back"));
        assert_eq!(
            queued.params.get("agent").map(String::as_str),
            Some("Codex")
        );
        let alone = left_in_part_notice(AgentId::CODEX, false);
        assert_eq!(alone.code, notice_code::MESSAGE_LEFT_IN_PART);
        assert!(!alone.params.contains_key("queue"), "{:?}", alone.params);
    }

    /// A message that went by a route of the agent's own and was not carried out is told as back
    /// in its composer queue (`queue: "back"`) where the drain marked its row back, so a window
    /// marks the row and raises no alert, and as the notice of any other sender's message where
    /// not: a composer's message whose row was not marked by it included.
    #[test]
    fn a_message_that_went_elsewhere_is_noticed_as_back_only_where_a_composer_queue_holds_it() {
        use crate::protocol::{QueuedMessage, QueuedMessageState, QueuedMode};
        use crate::state::composer::How;

        let (state, dir) = app_state("state-went-elsewhere-tag");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state
            .composer_add(
                "s",
                QueuedMessage {
                    id: "row".to_string(),
                    segments: crate::protocol::text_segments("row"),
                    command: false,
                    mode: QueuedMode::WhenIdle,
                    state: QueuedMessageState::Waiting,
                    failure: None,
                    created_at: 1,
                    wait: None,
                },
                Vec::new(),
            )
            .unwrap();
        state
            .composer_begin_send("s", "row", How::Now, false)
            .unwrap();
        state.composer_note_ticket("row", 1);
        let mut events = state.subscribe();
        let notes = FlushNotes::default();
        let prompts = HookPrompts {
            state: &state,
            live: &live,
            notes: &notes,
        };
        // Told after the drain placed it, as `Outbox::drain` does.
        assert!(prompts.composer_outcome(1, ComposerLeft::WentElsewhere("row".into())));
        prompts.went_elsewhere(1, "row");
        prompts.went_elsewhere(2, "direct");
        // A composer's message whose row this flush did not mark.
        prompts.went_elsewhere(3, "unmarked");
        let queue_params: Vec<_> = std::iter::from_fn(|| events.try_recv().ok())
            .filter_map(|event| match event {
                Event::SessionNotice { code, params, .. }
                    if code == notice_code::MESSAGE_NOT_DELIVERED =>
                {
                    Some(params.get("queue").cloned())
                }
                _ => None,
            })
            .collect();
        assert_eq!(queue_params, [Some("back".to_string()), None, None]);
    }

    /// The notice of a message the agent left whole in the box, its submit key not retried, says
    /// whether the message is back in its composer queue, which its wording turns on, and is never
    /// the one that announces a retry of the submit key.
    #[test]
    fn a_message_left_whole_is_noticed_with_where_it_went_back_to() {
        let queued = unsent_notice(AgentId::CLAUDE, true);
        assert_eq!(queued.code, notice_code::MESSAGE_NOT_SENT);
        assert_eq!(queued.params.get("queue").map(String::as_str), Some("back"));
        assert_eq!(
            queued.params.get("agent").map(String::as_str),
            Some("Claude Code")
        );
        let alone = unsent_notice(AgentId::CLAUDE, false);
        assert_eq!(alone.code, notice_code::MESSAGE_NOT_SENT);
        assert!(!alone.params.contains_key("queue"), "{:?}", alone.params);
        for notice in [&queued, &alone] {
            assert!(!notice.params.contains_key("submit_retry"));
        }
        let retried = unsent_retry_notice(AgentId::CLAUDE);
        assert_eq!(
            retried.params.get("submit_retry").map(String::as_str),
            Some("once")
        );
        assert!(!retried.params.contains_key("queue"));
    }

    /// A composer's message that comes back after being written only in part, left in the input
    /// box or dropped with the queue behind it, keeps its files as written ones: the agent has
    /// their paths, so neither a change of the message (which clears its failure) nor withdrawing
    /// it then hands them over for removal.
    #[test]
    fn a_composers_message_written_in_part_keeps_its_files_once_back() {
        use crate::messaging::outbox::ComposerLeft;
        use crate::protocol::{MessageSegment, QueuedMessage, QueuedMessageState, QueuedMode};
        use crate::state::composer::How;

        let (state, dir) = app_state("state-composer-part-files");
        insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = fake_live_session("s", AgentId::CODEX, 80, 24, "sleep 30");
        for (n, left) in [ComposerLeft::LeftInPart, ComposerLeft::Lost]
            .into_iter()
            .enumerate()
        {
            let id = format!("m{n}");
            let image = format!("/composer/s/pasted/{id}.png");
            state
                .composer_add(
                    "s",
                    QueuedMessage {
                        id: id.clone(),
                        segments: vec![
                            MessageSegment::Image {
                                path: image.clone(),
                            },
                            MessageSegment::Text {
                                text: "look at this".to_string(),
                            },
                        ],
                        command: false,
                        mode: QueuedMode::WhenIdle,
                        state: QueuedMessageState::Waiting,
                        failure: None,
                        created_at: 1,
                        wait: None,
                    },
                    vec![image],
                )
                .unwrap();
            state
                .composer_begin_send("s", &id, How::Now, false)
                .unwrap();
            let ticket = 1 + n as u64;
            state.composer_note_ticket(&id, ticket);
            HookPrompts {
                state: &state,
                live: &live,
                notes: &FlushNotes::default(),
            }
            .composer_outcome(ticket, left.clone());
            state
                .composer_update("s", &id, |message| {
                    message.mode = QueuedMode::WhenIdle;
                    Ok(())
                })
                .unwrap();
            let (_, removable) = state.composer_withdraw("s", &id, |_| true).unwrap();
            assert!(removable.is_empty(), "{left:?}: {removable:?}");
        }
    }
}
