//! The sessions' composer queues: the user's messages waiting to be sent into a session, kept in
//! the store (`crate::store::Store::replace_queued_messages_owning`) and mirrored here with what each
//! message's hand-over to the session's delivery stands at, which the store does not keep.
//!
//! Every change goes through [`AppState`] here: the mirror is changed and the session's queue
//! written under one lock, then the whole queue is broadcast (`session_message_queue`). Sending a
//! message is the coordinator's (`crate::coordinator::composer`); what delivery later reports of
//! a message it took from the queue comes back here by its ticket ([`AppState::composer_outcome`],
//! [`AppState::composer_returned_late`]). The rules are in "The composer queue" in
//! `apps/daemon/PROTOCOL.md`.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use tokio::time::Instant;

use anyhow::Result;

use super::AppState;
use crate::messaging::outbox::Ticket;
use crate::protocol::{
    error_code, notice_code, segments_files, segments_images, CodedError, Event, MessageSegment,
    Notice, QueuedMessage, QueuedMessageFailure, QueuedMessageFailureKind, QueuedMessageState,
    QueuedMode, SessionMessageQueue, SessionStatus,
};
use box_waits::ToldWaits;

mod box_waits;
pub(crate) use box_waits::WaitingOnBox;

/// The most messages one session's queue holds.
pub const MAX_QUEUED: usize = 100;

/// How many messages written from the queue are remembered, daemon-wide, for delivery to report
/// one as not carried out after all and have it put back in its place: far more than one turn's
/// worth, as the delivery's own record of what it wrote in a turn keeps sixteen per session.
const DELIVERED_KEPT: usize = 256;

/// How a message is being handed over.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum How {
    /// The daemon's own dispatch at an idle: a refusal that may pass leaves the message waiting.
    Idle,
    /// The user's send now.
    Now,
}

/// What delivery made of a message it took from the queue.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// Written into the session: it leaves the queue.
    Written,
    /// Not carried out, or refused once queued: it comes back to its place as `manual`, with
    /// this failure.
    Back(QueuedMessageFailure),
}

#[derive(Default)]
pub struct ComposerQueues {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    /// Whether `queues` has been read from the store.
    loaded: bool,
    /// Each session's queue, in order, as the store holds it, with each message's `state`.
    queues: BTreeMap<String, Vec<QueuedMessage>>,
    /// The messages being handed over, by id.
    sending: HashMap<String, Sending>,
    /// The message each ticket delivery gave a hand-over is, while it is sending or remembered as
    /// written.
    tickets: HashMap<Ticket, String>,
    /// The messages written from a queue, oldest first, bounded by [`DELIVERED_KEPT`].
    delivered: VecDeque<Delivered>,
    /// The sessions whose present idle has had its `when_idle` message, with when a slash command
    /// sent at it was written, where one was ([`Dispatched`]).
    dispatched: HashMap<String, Dispatched>,
    /// The composer's message each session's agent left unsent last, by ticket, for a later report
    /// that it sent it after all.
    unsent: HashMap<String, Ticket>,
    /// What delivery reported of a composer's ticket before the composer queue was given that
    /// ticket ([`AppState::composer_note_ticket`]), applied once it is: delivery queues the
    /// message, and a drain may write it, in the moment before. Bounded by [`EARLY_KEPT`].
    early: VecDeque<(Ticket, String, Deferred)>,
    /// The paths each message's own create or update moved into the session's composer
    /// directory, by message id: the only files withdrawing or editing it may remove. Stored
    /// with the message's row (`queued_messages.owned`), never sent to clients.
    owned: HashMap<String, Vec<String>>,
    /// What each session's clients are told of its messages waiting on its input box.
    waits: HashMap<String, ToldWaits>,
}

/// How long a session must still read idle after a slash command from its queue was written
/// before its next `when_idle` message goes. A command may start a turn whose report
/// arrives a moment after the write (one the agent expands into a prompt), or run long without
/// any (a compaction): the next message waits this long for a turn to show, and goes at once on
/// a turn's end otherwise. Provider-neutral: it waits on the session's reported status alone.
pub const COMMAND_SETTLE: Duration = Duration::from_secs(5);

/// What a session's present idle has had sent.
#[derive(Debug, Clone, Copy, Default)]
struct Dispatched {
    /// When a slash command from the queue was written at this idle: the idle is let go once the
    /// session still reads idle [`COMMAND_SETTLE`] after it. Tokio's clock, which a test pauses
    /// and advances; off a runtime it reads the system's.
    command_written: Option<Instant>,
}

/// How many reports of tickets the composer queue has not been given yet are kept.
const EARLY_KEPT: usize = 64;

/// A report of delivery's about a ticket, deferred until the composer queue is given the ticket.
#[derive(Debug, Clone)]
enum Deferred {
    Outcome(Outcome),
    NotCarriedOut(QueuedMessageFailure),
}

/// A message being handed over.
#[derive(Debug, Clone)]
struct Sending {
    session: String,
    how: How,
    /// The ticket delivery queued it under, once it has one.
    ticket: Option<Ticket>,
    /// Waiting for the session a send now resumes to be able to take a message.
    after_resume: bool,
    /// The resume `after_resume` waits on has been made: the session ending again without taking
    /// the message puts it back ([`AppState::composer_resume_ended`]).
    resumed: bool,
}

/// Where a message stands as far as withdrawing it goes.
enum Withdrawal {
    /// Waiting, or waiting for a resume: taken off the queue.
    Free,
    /// Queued in delivery under this ticket: taken out of delivery first, if it still holds it.
    Queued(Ticket),
    /// Being handed to delivery or written: refused.
    InFlight,
}

/// A message written from a queue, remembered for delivery to report it not carried out after
/// all.
#[derive(Debug, Clone)]
struct Delivered {
    session: String,
    message: QueuedMessage,
    /// The messages next to it when it was written, by id, to find its place again.
    before: Option<String>,
    after: Option<String>,
    index: usize,
    ticket: Ticket,
    /// The message as it was put back after all, for a later report that it ran to take it out
    /// again if the user has left it as it came back.
    returned: Option<QueuedMessage>,
}

/// What [`AppState::composer_outcome`] made of the message its outcome was told of.
enum Placed {
    /// Nothing: no message of the queue's, or one placed already.
    Nothing,
    /// Its row was marked back in the queue.
    Marked,
    /// It left the queue as written before, and was queued again by delivery since.
    WrittenAlready,
}

/// A change to a queue, to broadcast before the lock is let go.
struct Changed(Option<Event>);

impl Changed {
    fn of(session: &str, inner: &Inner) -> Self {
        Self(Some(Event::SessionMessageQueue {
            session: session.to_string(),
            messages: inner.shown_queue(session),
        }))
    }
}

impl AppState {
    /// Runs `change` on the composer's state, loaded from the store the first time; what it
    /// answers with a change is broadcast before the lock is let go: each event carries the whole
    /// queue, so two sent in another order than they were made in would leave clients with the older.
    /// The publication lock a broadcast takes is taken inside this one, and never the other way
    /// around.
    fn composer_change<R>(
        &self,
        change: impl FnOnce(&mut Inner) -> Result<(R, Changed)>,
    ) -> Result<R> {
        let mut inner = self.composer.inner.lock().expect("composer lock poisoned");
        self.composer_load(&mut inner)?;
        let (answer, changed) = change(&mut inner)?;
        self.broadcast_composer(changed);
        Ok(answer)
    }

    fn broadcast_composer(&self, changed: Changed) {
        if let Some(event) = changed.0 {
            self.broadcast(event);
        }
    }

    fn composer_load(&self, inner: &mut Inner) -> Result<()> {
        if !inner.loaded {
            inner.queues = self.store.load_queued_messages()?;
            inner.owned = HashMap::new();
            // A row the store left out (`Store::load_queued_messages`) keeps its files: its
            // queue's writes keep the row, with the paths it owns.
            for (id, (session, paths)) in self.store.load_queued_owned()? {
                let loaded = inner
                    .queues
                    .get(&session)
                    .is_some_and(|queue| queue.iter().any(|message| message.id == id));
                if loaded {
                    inner.owned.insert(id, paths);
                }
            }
            inner.loaded = true;
        }
        Ok(())
    }

    /// Changes the session's queue with `edit`, on a copy that replaces the mirror only once the
    /// store has it, and broadcasts it.
    fn composer_edit<R>(
        &self,
        session: &str,
        edit: impl FnOnce(&mut Vec<QueuedMessage>, &mut Inner) -> Result<R>,
    ) -> Result<R> {
        self.composer_change(|inner| self.composer_edit_locked(inner, session, edit))
    }

    fn composer_edit_locked<R>(
        &self,
        inner: &mut Inner,
        session: &str,
        edit: impl FnOnce(&mut Vec<QueuedMessage>, &mut Inner) -> Result<R>,
    ) -> Result<(R, Changed)> {
        let before = inner.queues.get(session).cloned().unwrap_or_default();
        let owned_before = inner.owned.clone();
        let mut queue = before.clone();
        let answer = match edit(&mut queue, inner) {
            Ok(answer) => answer,
            Err(err) => {
                inner.owned = owned_before;
                return Err(err);
            }
        };
        if queue != before || inner.owned != owned_before {
            if let Err(err) =
                self.store
                    .replace_queued_messages_owning(session, &queue, &inner.owned)
            {
                inner.owned = owned_before;
                return Err(err.into());
            }
            if queue == before {
                return Ok((answer, Changed(None)));
            }
            if queue.is_empty() {
                inner.queues.remove(session);
            } else {
                inner.queues.insert(session.to_string(), queue);
            }
            return Ok((answer, Changed::of(session, inner)));
        }
        Ok((answer, Changed(None)))
    }

    /// The session's queue, in order.
    pub fn queued_messages(&self, session: &str) -> Result<Vec<QueuedMessage>> {
        self.composer_change(|inner| {
            Ok((
                inner.queues.get(session).cloned().unwrap_or_default(),
                Changed(None),
            ))
        })
    }

    /// Every session's queue that holds a message, for a `snapshot`.
    pub fn message_queues(&self) -> Vec<SessionMessageQueue> {
        self.composer_change(|inner| {
            Ok((
                inner
                    .queues
                    .iter()
                    .filter(|(_, messages)| !messages.is_empty())
                    .map(|(session, _)| SessionMessageQueue {
                        session: session.clone(),
                        messages: inner.shown_queue(session),
                    })
                    .collect(),
                Changed(None),
            ))
        })
        .unwrap_or_else(|err| {
            tracing::warn!(%err, "reading the composer queues failed");
            Vec::new()
        })
    }

    /// Puts `message` at the end of the session's queue, owning the files `owned` its create moved
    /// into the session's composer directory. Refused with `limit_exceeded` (`queued_messages`)
    /// for a full queue, `session_archived` for an archived session or `unknown_session` for a deleted one.
    pub fn composer_add(
        &self,
        session: &str,
        message: QueuedMessage,
        owned: Vec<String>,
    ) -> Result<()> {
        self.composer_edit(session, |queue, inner| {
            // The session may have been archived or deleted while its files were moved.
            refuse_archived(self.session_record(session)?.status, session)?;
            if queue.len() >= MAX_QUEUED {
                return Err(queue_full());
            }
            if !owned.is_empty() {
                inner.owned.insert(message.id.clone(), owned);
            }
            queue.push(message);
            Ok(())
        })
    }

    /// Changes the waiting message `id` with `change`, clearing its failure. Refused with
    /// `queued_message_not_found` and `queued_message_sending`.
    pub fn composer_update(
        &self,
        session: &str,
        id: &str,
        change: impl FnOnce(&mut QueuedMessage) -> Result<()>,
    ) -> Result<()> {
        self.composer_edit(session, |queue, _| {
            let message = waiting_mut(queue, session, id)?;
            change(message)?;
            message.failure = None;
            Ok(())
        })
    }

    /// Moves the message `id` to `position` among the others; past the end puts it last.
    pub fn composer_move(&self, session: &str, id: &str, position: usize) -> Result<()> {
        self.composer_edit(session, |queue, _| {
            let index = index_of(queue, session, id)?;
            let message = queue.remove(index);
            queue.insert(position.min(queue.len()), message);
            Ok(())
        })
    }

    /// Withdraws the message `id`: one waiting, or waiting for a resume, leaves the queue; one
    /// queued in delivery leaves it once `take_out` has taken it out of delivery, which answers
    /// whether delivery still held it unwritten. Answers the message with the files its withdrawal
    /// may remove: those its own create or update moved in, unless it was written already (it
    /// came back as not carried out, or delivery remembers it as written), as the agent may still
    /// read them. Refused with `queued_message_not_found`, and with `queued_message_sending` for
    /// one being handed over or written. Under the composer's lock throughout, so no hand-over can
    /// take the message in between.
    pub fn composer_withdraw(
        &self,
        session: &str,
        id: &str,
        take_out: impl FnOnce(Ticket) -> bool,
    ) -> Result<(QueuedMessage, Vec<String>)> {
        self.composer_edit(session, |queue, inner| {
            let taken = take_off(queue, inner, session, id, take_out)?;
            inner.owned.remove(id);
            Ok(taken)
        })
    }

    /// Moves the message `read` of `session` to the end of the queue of `to` as `message`, the
    /// transferred copy under its new id, which owns `copied`, the files made for it in `to`'s
    /// composer directory. The message leaves `session`'s queue as [`Self::composer_withdraw`]
    /// takes one off, `take_out` as it says, and answers the files of the source its caller may
    /// remove as that does. `read` is the message as the caller copied its content from: the
    /// copy takes the mode the message has now, but a message whose text, images, files or
    /// command changed since is refused with `queued_message_not_found`, since the copies are of
    /// what it no longer holds. Either session unknown or archived by now is refused with
    /// `unknown_session` or `session_archived`. Refused with `queued_message_not_found` and
    /// `queued_message_sending` as a withdrawal is, and with `limit_exceeded` (`queued_messages`) for a full queue of `to`. Both queues
    /// are changed and stored under the composer's lock, and both broadcast; nothing is changed
    /// for a refusal.
    pub fn composer_transfer(
        &self,
        session: &str,
        read: &QueuedMessage,
        to: &str,
        mut message: QueuedMessage,
        copied: Vec<String>,
        take_out: impl FnOnce(Ticket) -> bool,
    ) -> Result<Vec<String>> {
        let id = read.id.as_str();
        self.composer_change(|inner| {
            // Made again here, where the queues change: either session may have been archived or
            // deleted since the caller looked.
            for open in [session, to] {
                refuse_archived(self.session_record(open)?.status, open)?;
            }
            let mut from_queue = inner.queues.get(session).cloned().unwrap_or_default();
            let mut to_queue = inner.queues.get(to).cloned().unwrap_or_default();
            let current = &from_queue[index_of(&from_queue, session, id)?];
            if (&current.segments, current.command) != (&read.segments, read.command) {
                return Err(not_found(session, id));
            }
            message.mode = current.mode;
            if to_queue.len() >= MAX_QUEUED {
                return Err(queue_full());
            }
            let (_, removable) = take_off(&mut from_queue, inner, session, id, take_out)?;
            let mut owned = inner.owned.clone();
            owned.remove(id);
            if !copied.is_empty() {
                owned.insert(message.id.clone(), copied);
            }
            to_queue.push(message);
            self.store.replace_two_queues_owning(
                (session, &from_queue),
                (to, &to_queue),
                &owned,
            )?;
            inner.owned = owned;
            if from_queue.is_empty() {
                inner.queues.remove(session);
            } else {
                inner.queues.insert(session.to_string(), from_queue);
            }
            inner.queues.insert(to.to_string(), to_queue);
            self.broadcast_composer(Changed::of(session, inner));
            Ok((removable, Changed::of(to, inner)))
        })
    }

    /// Changes the waiting message `id` with `change`, clearing its failure, and answers the
    /// files it named before the change and no longer does that its own create or update moved
    /// in, which the caller may remove: read under the same lock as the change, so a concurrent
    /// update cannot make it remove a file this one added. None for a message that was written
    /// already (see [`Self::composer_withdraw`]). Refused as [`Self::composer_update`] is.
    pub fn composer_update_files(
        &self,
        session: &str,
        id: &str,
        moved: Vec<String>,
        change: impl FnOnce(&mut QueuedMessage) -> Result<()>,
    ) -> Result<Vec<String>> {
        self.composer_edit(session, |queue, inner| {
            let message = waiting_mut(queue, session, id)?;
            let written = message
                .failure
                .as_ref()
                .is_some_and(|failure| failure.kind == QueuedMessageFailureKind::NotDelivered)
                || inner
                    .delivered
                    .iter()
                    .any(|delivered| delivered.message.id == id);
            change(message)?;
            message.failure = None;
            let named: Vec<String> = segments_images(&message.segments)
                .into_iter()
                .chain(segments_files(&message.segments))
                .collect();
            let owned = inner.owned.entry(id.to_string()).or_default();
            let (mut kept, dropped): (Vec<String>, Vec<String>) =
                owned.drain(..).partition(|path| named.contains(path));
            kept.extend(moved);
            if kept.is_empty() {
                inner.owned.remove(id);
            } else {
                *owned = kept;
            }
            Ok(if written { Vec::new() } else { dropped })
        })
    }

    /// Starts handing the waiting message `id` over, `how` says why: it reads `sending`, its
    /// failure cleared. Answers the message. Refused with `queued_message_not_found` and
    /// `queued_message_sending`.
    pub fn composer_begin_send(
        &self,
        session: &str,
        id: &str,
        how: How,
        after_resume: bool,
    ) -> Result<QueuedMessage> {
        self.composer_change(|inner| {
            self.composer_begin_send_locked(inner, session, id, how, after_resume)
        })
    }

    fn composer_begin_send_locked(
        &self,
        inner: &mut Inner,
        session: &str,
        id: &str,
        how: How,
        after_resume: bool,
    ) -> Result<(QueuedMessage, Changed)> {
        let change = self.composer_edit_locked(inner, session, |queue, _| {
            let message = waiting_mut(queue, session, id)?;
            message.state = QueuedMessageState::Sending;
            message.failure = None;
            Ok(message.clone())
        })?;
        // Only a committed hand-over may block the session's next dispatch.
        inner.sending.insert(
            id.to_string(),
            Sending {
                session: session.to_string(),
                how,
                ticket: None,
                after_resume,
                resumed: false,
            },
        );
        Ok(change)
    }

    /// Notes the ticket delivery queued the message `id` under, for what it reports of that
    /// ticket to find the message, and applies what delivery reported of it already. Answers
    /// whether the message is being handed over still: false once it was withdrawn, or placed by
    /// what delivery reported.
    pub fn composer_note_ticket(&self, id: &str, ticket: Ticket) -> bool {
        let noted = self.composer_change(|inner| {
            let Some(sending) = inner.sending.get_mut(id) else {
                return Ok((None, Changed(None)));
            };
            sending.ticket = Some(ticket);
            sending.after_resume = false;
            let session = sending.session.clone();
            inner.tickets.insert(ticket, id.to_string());
            let mut early = Vec::new();
            inner.early.retain(|(known, _, deferred)| {
                if *known == ticket {
                    early.push(deferred.clone());
                    false
                } else {
                    true
                }
            });
            // A write may have been refused, and its wait told, before the row had its ticket.
            let changed = if inner.tells_wait_of(&session, ticket) {
                Changed::of(&session, inner)
            } else {
                Changed(None)
            };
            Ok((Some((session, early)), changed))
        });
        let Ok(Some((session, early))) = noted else {
            return false;
        };
        let held = early.is_empty();
        for deferred in early {
            // A row placed now is placed after its notice went out unmarked: it stays an alert.
            match deferred {
                Deferred::Outcome(outcome) => {
                    self.composer_outcome(&session, ticket, outcome);
                }
                Deferred::NotCarriedOut(failure) => {
                    self.composer_not_carried_out(&session, ticket, failure);
                }
            }
        }
        held
    }

    /// Keeps what delivery reported of `ticket` for when the composer queue is given it, where it
    /// has not been yet; answers whether it was kept.
    fn composer_defer(&self, session: &str, ticket: Ticket, deferred: Deferred) -> bool {
        let mut inner = self.composer.inner.lock().expect("composer lock poisoned");
        if inner.tickets.contains_key(&ticket) {
            return false;
        }
        inner
            .early
            .push_back((ticket, session.to_string(), deferred));
        while inner.early.len() > EARLY_KEPT {
            inner.early.pop_front();
        }
        true
    }

    /// Notes that the resume a send now of the message `id` waits on has been made, and answers
    /// whether it still waits: from now on the session ending again without taking the message
    /// puts it back ([`Self::composer_resume_ended`]).
    pub fn composer_resumed(&self, id: &str) -> bool {
        let mut inner = self.composer.inner.lock().expect("composer lock poisoned");
        match inner.sending.get_mut(id) {
            Some(sending) if sending.after_resume => {
                sending.resumed = true;
                true
            }
            _ => false,
        }
    }

    /// Whether the message `id` of the session's queue is back in it, waiting, with a failure:
    /// what a refused send now has made of it, whether its own put-back or what delivery
    /// reported placed it.
    pub fn composer_marked(&self, session: &str, id: &str) -> bool {
        self.composer
            .inner
            .lock()
            .expect("composer lock poisoned")
            .queues
            .get(session)
            .and_then(|queue| queue.iter().find(|message| message.id == id))
            .is_some_and(|message| {
                message.state == QueuedMessageState::Waiting && message.failure.is_some()
            })
    }

    /// Whether `ticket` is a message delivery took from a composer queue, or one delivery queued
    /// again after writing it ([`crate::messaging::outbox::Outbox::composer_origin`]).
    pub fn composer_owns_ticket(&self, ticket: Ticket) -> bool {
        let ticket = self.outbox.composer_origin(ticket);
        self.composer
            .inner
            .lock()
            .expect("composer lock poisoned")
            .tickets
            .contains_key(&ticket)
    }

    /// Puts the message `id`, being handed over, back to waiting: with `failure` where the
    /// hand-over failed for good, switched to `mode` where given. Nothing for a message no longer
    /// being handed over: what delivery reported of it has already placed it.
    pub fn composer_back(
        &self,
        session: &str,
        id: &str,
        failure: Option<QueuedMessageFailure>,
        mode: Option<QueuedMode>,
    ) {
        let edited = self.composer_edit(session, |queue, inner| {
            let Some(sending) = inner.sending.remove(id) else {
                return Ok(());
            };
            if let Some(ticket) = sending.ticket {
                inner.tickets.remove(&ticket);
            }
            if sending.how == How::Idle {
                inner.dispatched.remove(session);
            }
            if let Some(message) = queue.iter_mut().find(|message| message.id == id) {
                message.state = QueuedMessageState::Waiting;
                message.failure = failure;
                if let Some(mode) = mode {
                    message.mode = mode;
                }
            }
            Ok(())
        });
        if let Err(err) = edited {
            tracing::warn!(session = %session, %err, "putting a queued message back failed");
        }
    }

    /// What delivery made of the message it queued as `ticket` in the session `session`
    /// (`crate::messaging::outbox::PromptSignal::composer_outcome`). Nothing for a ticket that is
    /// no queued message's, or one already placed.
    ///
    /// A message delivery queued again after writing it is told of under its new ticket, which
    /// is read as the one it was written under: it left the queue as written, so a refusal of it
    /// puts it back as one not carried out ([`Self::composer_returned_late`]) does.
    ///
    /// Says whether this marked the message's row back in its queue (`Outcome::Back`): what a
    /// notice of it says (`Notice::back_in_queue`). Not for an outcome kept for a ticket the
    /// queue has not been given yet, which places the row only once it is.
    pub fn composer_outcome(&self, session: &str, ticket: Ticket, outcome: Outcome) -> bool {
        let ticket = self.outbox.composer_origin(ticket);
        if self.composer_defer(session, ticket, Deferred::Outcome(outcome.clone())) {
            return false;
        }
        let back = match &outcome {
            Outcome::Back(failure) => Some(failure.clone()),
            Outcome::Written => None,
        };
        let edited = self.composer_edit(session, |queue, inner| {
            let Some(id) = inner.tickets.get(&ticket).cloned() else {
                return Ok(Placed::Nothing);
            };
            let Some(sending) = inner.sending.get(&id).cloned() else {
                // Written already: what comes now is of the message queued again.
                let written = inner
                    .delivered
                    .iter()
                    .any(|delivered| delivered.ticket == ticket && delivered.session == session);
                return Ok(if written {
                    Placed::WrittenAlready
                } else {
                    Placed::Nothing
                });
            };
            let Some(index) = queue.iter().position(|message| message.id == id) else {
                return Ok(Placed::Nothing);
            };
            inner.sending.remove(&id);
            match outcome {
                Outcome::Written => {
                    let mut message = queue.remove(index);
                    message.state = QueuedMessageState::Waiting;
                    // A slash command, sent at an idle or sent now, may start a turn whose report
                    // comes a moment late, or none: the idle counts as having had its message until
                    // the session still reads idle a while after it (`COMMAND_SETTLE`) or a turn
                    // shows, so a waiting `when_idle` message does not overtake it.
                    if message.command {
                        inner.dispatched.insert(
                            session.to_string(),
                            Dispatched {
                                command_written: Some(Instant::now()),
                            },
                        );
                    }
                    // Written: its files are the agent's to read from now on.
                    inner.owned.remove(&id);
                    inner.delivered.push_back(Delivered {
                        session: sending.session,
                        message,
                        before: index.checked_sub(1).map(|before| queue[before].id.clone()),
                        after: queue.get(index).map(|after| after.id.clone()),
                        index,
                        ticket,
                        returned: None,
                    });
                    while inner.delivered.len() > DELIVERED_KEPT {
                        if let Some(old) = inner.delivered.pop_front() {
                            inner.tickets.remove(&old.ticket);
                        }
                    }
                }
                Outcome::Back(failure) => {
                    inner.tickets.remove(&ticket);
                    if sending.how == How::Idle {
                        inner.dispatched.remove(session);
                    }
                    let message = &mut queue[index];
                    message.state = QueuedMessageState::Waiting;
                    message.mode = QueuedMode::Manual;
                    message.failure = Some(failure);
                    return Ok(Placed::Marked);
                }
            }
            Ok(Placed::Nothing)
        });
        match edited {
            Ok(Placed::Marked) => true,
            Ok(Placed::WrittenAlready) => back
                .is_some_and(|failure| self.composer_returned_late(session, ticket, Some(failure))),
            Ok(Placed::Nothing) => false,
            Err(err) => {
                tracing::warn!(session = %session, %err, "recording what became of a queued message failed");
                false
            }
        }
    }

    /// Delivery reported the message it wrote as `ticket` not carried out after all, with
    /// `failure`: it is put back in its place as `manual`. With no `failure`, the agent reported
    /// taking a message so reported after all: one put back and left as it came back leaves the
    /// queue again.
    ///
    /// Says whether this put the message's row back, marked with `failure`: not for a message
    /// the queue no longer remembers writing, nor one it put back already.
    pub fn composer_returned_late(
        &self,
        session: &str,
        ticket: Ticket,
        failure: Option<QueuedMessageFailure>,
    ) -> bool {
        let ticket = self.outbox.composer_origin(ticket);
        let edited = self.composer_edit(session, |queue, inner| {
            let Some(delivered) = inner
                .delivered
                .iter_mut()
                .find(|delivered| delivered.ticket == ticket && delivered.session == session)
            else {
                return Ok(false);
            };
            match failure {
                Some(failure) => {
                    if delivered.returned.is_some() {
                        return Ok(false);
                    }
                    // Past a full queue's bound too: the row is the only place a window says
                    // the message did not go (`Notice::back_in_queue`), so it is never dropped.
                    if queue.len() >= MAX_QUEUED {
                        tracing::info!(session = %session, "a queued message delivery did not carry out is put back past its full queue's bound");
                    }
                    let mut message = delivered.message.clone();
                    message.mode = QueuedMode::Manual;
                    message.failure = Some(failure);
                    let place = place_of(queue, delivered);
                    queue.insert(place, message.clone());
                    delivered.returned = Some(message);
                    // Its idle let nothing else go: the next message may.
                    inner.dispatched.remove(session);
                    Ok(true)
                }
                None => {
                    let Some(returned) = delivered.returned.take() else {
                        return Ok(false);
                    };
                    if let Some(index) = queue.iter().position(|message| *message == returned) {
                        queue.remove(index);
                    }
                    Ok(false)
                }
            }
        });
        edited.unwrap_or_else(|err| {
            tracing::warn!(session = %session, %err, "putting back a queued message delivery did not carry out failed");
            false
        })
    }

    /// Delivery wrote the message `ticket` and found it not carried out (left unsent, taken by a
    /// view, gone elsewhere, not taken by the turn, dropped or given back at a cancel), with
    /// `failure`: it leaves the queue as written and comes back to its place as `manual`, so that
    /// a later report that it ran after all can take it out again. Says whether this marked its
    /// row back ([`Self::composer_returned_late`]); not where the report is kept for a ticket the
    /// queue has not been given yet.
    pub fn composer_not_carried_out(
        &self,
        session: &str,
        ticket: Ticket,
        failure: QueuedMessageFailure,
    ) -> bool {
        let ticket = self.outbox.composer_origin(ticket);
        if self.composer_defer(session, ticket, Deferred::NotCarriedOut(failure.clone())) {
            return false;
        }
        self.composer_outcome(session, ticket, Outcome::Written);
        self.composer_returned_late(session, ticket, Some(failure))
    }

    /// [`Self::composer_not_carried_out`] for the message delivery wrote as `logical_id`
    /// (`<launch id>:<ticket>`), told with the notice `notice`; `None` says the agent reported
    /// taking such a message after all. Nothing for a message that is no composer's. Says whether
    /// this marked its row back, as [`Self::composer_not_carried_out`] does.
    pub fn composer_logical_not_carried_out(
        &self,
        session: &str,
        logical_id: &str,
        notice: Option<&Notice>,
    ) -> bool {
        let Some(ticket) = crate::messaging::outbox::Outbox::ticket_of(logical_id) else {
            return false;
        };
        if !self.composer_owns_ticket(ticket) {
            return false;
        }
        match notice {
            Some(notice) => self.composer_not_carried_out(
                session,
                ticket,
                failure_of_notice(notice.code.as_str(), notice.params.clone(), &notice.message),
            ),
            None => self.composer_returned_late(session, ticket, None),
        }
    }

    /// Notes that the session's agent left the composer's message `ticket` unsent.
    pub fn composer_note_unsent(&self, session: &str, ticket: Ticket) {
        let ticket = self.outbox.composer_origin(ticket);
        self.composer
            .inner
            .lock()
            .expect("composer lock poisoned")
            .unsent
            .insert(session.to_string(), ticket);
    }

    /// Forgets the composer's message the session left unsent ([`Self::composer_note_unsent`]),
    /// the outbox's `ticket`, which no prompt report counted after it takes out of the queue any
    /// more: what it left in the box is a draft now, and a report of it sent is found by its text.
    /// Only where the message noted as left unsent is that one: another's note stands. Says whether
    /// it was and the queue still holds its row as it put it back, marked
    /// (`Notice::back_in_queue`): not where the user withdrew or edited it meanwhile.
    pub fn composer_forget_unsent(&self, session: &str, ticket: Ticket) -> bool {
        let ticket = self.outbox.composer_origin(ticket);
        let mut inner = self.composer.inner.lock().expect("composer lock poisoned");
        if inner.unsent.get(session) != Some(&ticket) {
            return false;
        }
        inner.unsent.remove(session);
        let Some(returned) = inner
            .delivered
            .iter()
            .find(|delivered| delivered.ticket == ticket && delivered.session == session)
            .and_then(|delivered| delivered.returned.as_ref())
        else {
            return false;
        };
        inner
            .queues
            .get(session)
            .is_some_and(|queue| queue.contains(returned))
    }

    /// The session's agent sent the message it had left unsent after all, the outbox's `ticket`: a
    /// composer's message so left, back in the queue as it came back, leaves it again. Only where
    /// the message the session noted as left unsent ([`Self::composer_note_unsent`]) is that one:
    /// another noted since is not taken out for it.
    pub fn composer_unsent_sent(&self, session: &str, ticket: Ticket) {
        let ticket = self.outbox.composer_origin(ticket);
        let noted = {
            let mut inner = self.composer.inner.lock().expect("composer lock poisoned");
            let noted = inner.unsent.get(session) == Some(&ticket);
            if noted {
                inner.unsent.remove(session);
            }
            noted
        };
        if noted {
            self.composer_returned_late(session, ticket, None);
        }
    }

    /// Puts back to waiting every message of the session being handed over whose ticket
    /// `still_queued` no longer finds in delivery: what delivery holds was dropped or carried
    /// elsewhere (the process ended, a relaunch or a handoff took its queue) without the message
    /// being written; it comes back with no failure and its mode kept.
    pub fn composer_reconcile(&self, session: &str, still_queued: impl Fn(Ticket) -> bool) {
        let gone: Vec<String> = {
            let inner = self.composer.inner.lock().expect("composer lock poisoned");
            inner
                .sending
                .iter()
                .filter(|(_, sending)| {
                    sending.session == session
                        && sending.ticket.is_some_and(|ticket| !still_queued(ticket))
                })
                .map(|(id, _)| id.clone())
                .collect()
        };
        for id in gone {
            self.composer_back(session, &id, None, None);
        }
    }

    /// The session has no process again: a send now that waited on the resume made for it, and
    /// that the session ended without taking, comes back refused (`session_not_running`), its
    /// mode kept. One whose resume is still being made waits on.
    pub fn composer_resume_ended(&self, session: &str) {
        let failure = || {
            let error = CodedError::raised(
                error_code::SESSION_NOT_RUNNING,
                "the session resumed to send the message ended before it could take it",
                &[("session", session)],
            );
            let coded = error
                .downcast_ref::<CodedError>()
                .expect("a raised error is coded")
                .clone();
            failure_of(QueuedMessageFailureKind::Refused, &coded)
        };
        let ended: Vec<String> = {
            let inner = self.composer.inner.lock().expect("composer lock poisoned");
            inner
                .sending
                .iter()
                .filter(|(_, sending)| {
                    sending.session == session && sending.after_resume && sending.resumed
                })
                .map(|(id, _)| id.clone())
                .collect()
        };
        for id in ended {
            self.composer_back(session, &id, Some(failure()), None);
        }
    }

    /// The first `when_idle` message of the session's queue, begun as handed over for this idle,
    /// unless the idle has had its message already or a message of the session is being handed
    /// over.
    pub fn composer_take_idle(&self, session: &str) -> Option<QueuedMessage> {
        self.composer_change(|inner| {
            // The caller found the session idle: a command's idle that has settled is let go.
            if command_settled(inner, session) {
                inner.dispatched.remove(session);
            }
            if inner.dispatched.contains_key(session) || is_sending(inner, session) {
                return Ok((None, Changed(None)));
            }
            let Some(id) = waiting_idle(inner, session).map(|message| message.id.clone()) else {
                return Ok((None, Changed(None)));
            };
            let (message, changed) =
                self.composer_begin_send_locked(inner, session, &id, How::Idle, false)?;
            inner
                .dispatched
                .insert(session.to_string(), Dispatched::default());
            Ok((Some(message), changed))
        })
        .ok()
        .flatten()
    }

    /// The session left its idle (a turn began): its next idle may have a message again.
    pub fn composer_idle_over(&self, session: &str) {
        self.composer
            .inner
            .lock()
            .expect("composer lock poisoned")
            .dispatched
            .remove(session);
    }

    /// Whether the session, idle as `idle` says, could have a message handed over now: one a send
    /// now waits to give a resumed session, or, at an idle that has not had its message (or whose
    /// command has settled, [`COMMAND_SETTLE`]), a waiting `when_idle` one. What makes a retry
    /// drain the session for the composer queue's sake.
    pub fn composer_could_dispatch(&self, session: &str, idle: bool) -> bool {
        let mut inner = self.composer.inner.lock().expect("composer lock poisoned");
        if self.composer_load(&mut inner).is_err() {
            return false;
        }
        if waits_on_resume(&inner, session) {
            return true;
        }
        let idle_free = !inner.dispatched.contains_key(session) || command_settled(&inner, session);
        idle && idle_free && !is_sending(&inner, session) && waiting_idle(&inner, session).is_some()
    }

    /// Whether the session has a message waiting for its idle, or one a send now waits to hand
    /// over once a resumed session can take it: what makes a drain look at the queue.
    pub fn composer_has_work(&self, session: &str) -> bool {
        let mut inner = self.composer.inner.lock().expect("composer lock poisoned");
        if self.composer_load(&mut inner).is_err() {
            return false;
        }
        waits_on_resume(&inner, session) || waiting_idle(&inner, session).is_some()
    }

    /// The messages a send now waits to hand over once the resumed session can take one, taken
    /// off that wait.
    pub fn composer_take_after_resume(&self, session: &str) -> Vec<QueuedMessage> {
        let mut inner = self.composer.inner.lock().expect("composer lock poisoned");
        let ids: Vec<String> = inner
            .sending
            .iter_mut()
            .filter(|(_, sending)| sending.session == session && sending.after_resume)
            .map(|(id, sending)| {
                sending.after_resume = false;
                id.clone()
            })
            .collect();
        let queue = inner.queues.get(session).cloned().unwrap_or_default();
        queue
            .into_iter()
            .filter(|message| ids.contains(&message.id))
            .collect()
    }

    /// Drops the archived session's queue and hands each message's content back to the user in a
    /// `queued_message_discarded` notice. The files stay, with the composer directory, until the
    /// session is deleted, so the paths handed back still lead to them.
    pub(crate) fn composer_discard(&self, session: &str) {
        let dropped = self.composer_change(|inner| {
            let dropped = inner.queues.remove(session).unwrap_or_default();
            // Rows the store left out at load (`Store::load_queued_messages`) go too, with a queue
            // of none of this build's messages.
            if let Err(err) = self.store.discard_queued_messages(session) {
                // Kept in memory as gone: the rows go with the session's record when it is
                // deleted, and a resume reads the queue from memory until the daemon restarts.
                tracing::warn!(session = %session, %err, "dropping an archived session's composer queue from the store failed");
            }
            if dropped.is_empty() {
                return Ok((dropped, Changed(None)));
            }
            forget_session(inner, session);
            Ok((dropped, Changed::of(session, inner)))
        });
        for message in dropped.unwrap_or_default() {
            self.broadcast(discarded_notice(&message).about(session));
        }
    }

    /// Forgets the deleted session's queue and removes its composer directory.
    pub(crate) fn composer_forget(&self, session: &str) {
        // No event: every client drops the session's queue with the session.
        let _ = self.composer_change(|inner| {
            inner.queues.remove(session);
            forget_session(inner, session);
            Ok(((), Changed(None)))
        });
        let directory = self.composer_dir(session);
        if let Err(err) = std::fs::remove_dir_all(&directory) {
            if err.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(session = %session, %err, "removing a session's composer directory failed");
            }
        }
    }

    /// Removes those of `paths` that are in the session's composer directory: files a withdrawn
    /// or edited message's own create or update moved in, which nothing else names.
    pub fn composer_remove_files(&self, session: &str, paths: &[String]) {
        let directory = self.composer_dir(session);
        for path in paths {
            let path = Path::new(path);
            if in_composer_dir(&directory, path) {
                if let Err(err) = std::fs::remove_file(path) {
                    if err.kind() != std::io::ErrorKind::NotFound {
                        tracing::warn!(session = %session, %err, "removing a withdrawn message's file failed");
                    }
                }
            }
        }
    }
}

/// Whether the session's idle had a slash command written at it that has settled: the session
/// has read idle for [`COMMAND_SETTLE`] since.
fn command_settled(inner: &Inner, session: &str) -> bool {
    inner.dispatched.get(session).is_some_and(|dispatched| {
        dispatched
            .command_written
            .is_some_and(|written| written.elapsed() >= COMMAND_SETTLE)
    })
}

/// The first waiting `when_idle` message in queue order.
fn waiting_idle<'a>(inner: &'a Inner, session: &str) -> Option<&'a QueuedMessage> {
    inner.queues.get(session)?.iter().find(|message| {
        message.mode == QueuedMode::WhenIdle && message.state == QueuedMessageState::Waiting
    })
}

/// Whether a send now of the session waits to hand its message to the session once resumed.
fn waits_on_resume(inner: &Inner, session: &str) -> bool {
    inner
        .sending
        .values()
        .any(|sending| sending.session == session && sending.after_resume)
}

/// Whether a message of the session is being handed over.
fn is_sending(inner: &Inner, session: &str) -> bool {
    inner
        .sending
        .values()
        .any(|sending| sending.session == session)
}

/// Drops what is held in memory for a session whose queue is gone.
fn forget_session(inner: &mut Inner, session: &str) {
    let ids: Vec<String> = inner
        .sending
        .iter()
        .filter(|(_, sending)| sending.session == session)
        .map(|(id, _)| id.clone())
        .collect();
    for id in ids {
        if let Some(ticket) = inner.sending.remove(&id).and_then(|sending| sending.ticket) {
            inner.tickets.remove(&ticket);
        }
    }
    inner
        .delivered
        .retain(|delivered| delivered.session != session);
    inner.dispatched.remove(session);
    inner.unsent.remove(session);
    inner.early.retain(|(_, of, _)| of != session);
    let queued: HashSet<String> = inner
        .queues
        .values()
        .flatten()
        .map(|message| message.id.clone())
        .collect();
    inner.owned.retain(|id, _| queued.contains(id));
}

/// The place in `queue` a message written from it goes back to: after the message that was
/// before it, else before the one that was after it, else where it stood.
fn place_of(queue: &[QueuedMessage], delivered: &Delivered) -> usize {
    let at = |id: &Option<String>| {
        id.as_ref()
            .and_then(|id| queue.iter().position(|message| &message.id == id))
    };
    if let Some(before) = at(&delivered.before) {
        return before + 1;
    }
    if let Some(after) = at(&delivered.after) {
        return after;
    }
    delivered.index.min(queue.len())
}

/// Whether `path` is inside the composer directory `directory`, with no `..` to climb out of it.
pub(crate) fn in_composer_dir(directory: &Path, path: &Path) -> bool {
    path.starts_with(directory)
        && !path
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
}

/// Takes the message `id` off `queue`, as [`AppState::composer_withdraw`] says, and answers it
/// with the files its removal may remove. Its ownership entry is left for the caller to drop.
fn take_off(
    queue: &mut Vec<QueuedMessage>,
    inner: &mut Inner,
    session: &str,
    id: &str,
    take_out: impl FnOnce(Ticket) -> bool,
) -> Result<(QueuedMessage, Vec<String>)> {
    let index = index_of(queue, session, id)?;
    let withdrawal = match inner.sending.get(id) {
        None => Withdrawal::Free,
        Some(sending) if sending.after_resume => Withdrawal::Free,
        Some(Sending {
            ticket: Some(ticket),
            ..
        }) => Withdrawal::Queued(*ticket),
        Some(_) => Withdrawal::InFlight,
    };
    match withdrawal {
        Withdrawal::Free => {}
        Withdrawal::Queued(ticket) if take_out(ticket) => {}
        Withdrawal::Queued(_) | Withdrawal::InFlight => return Err(sending(session, id)),
    }
    if let Some(sending) = inner.sending.remove(id) {
        if let Some(ticket) = sending.ticket {
            inner.tickets.remove(&ticket);
        }
    }
    let message = queue.remove(index);
    let owned = inner.owned.get(id).cloned().unwrap_or_default();
    let written = message
        .failure
        .as_ref()
        .is_some_and(|failure| failure.kind == QueuedMessageFailureKind::NotDelivered)
        || inner
            .delivered
            .iter()
            .any(|delivered| delivered.message.id == id);
    let removable = if written {
        Vec::new()
    } else {
        let named: Vec<String> = segments_images(&message.segments)
            .into_iter()
            .chain(segments_files(&message.segments))
            .collect();
        owned
            .into_iter()
            .filter(|path| named.contains(path))
            .collect()
    };
    Ok((message, removable))
}

/// The refusal of a session that is archived.
pub fn refuse_archived(status: SessionStatus, session: &str) -> Result<()> {
    if status == SessionStatus::Archived {
        return Err(CodedError::raised(
            error_code::SESSION_ARCHIVED,
            "this session is archived",
            &[("session", session)],
        ));
    }
    Ok(())
}

/// The refusal of a message for a queue that is full.
fn queue_full() -> anyhow::Error {
    CodedError::raised(
        error_code::LIMIT_EXCEEDED,
        format!("a session's composer queue holds at most {MAX_QUEUED} messages"),
        &[
            ("limit", "queued_messages"),
            ("max", &MAX_QUEUED.to_string()),
        ],
    )
}

fn index_of(queue: &[QueuedMessage], session: &str, id: &str) -> Result<usize> {
    queue
        .iter()
        .position(|message| message.id == id)
        .ok_or_else(|| not_found(session, id))
}

fn waiting_mut<'a>(
    queue: &'a mut [QueuedMessage],
    session: &str,
    id: &str,
) -> Result<&'a mut QueuedMessage> {
    let index = index_of(queue, session, id)?;
    let message = &mut queue[index];
    if message.state == QueuedMessageState::Sending {
        return Err(sending(session, id));
    }
    Ok(message)
}

/// The refusal of a message no queue holds.
pub fn not_found(session: &str, id: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::QUEUED_MESSAGE_NOT_FOUND,
        "the session's composer queue holds no such message: it may have been sent or withdrawn",
        &[("session", session), ("message", id)],
    )
}

/// The refusal of a change to a message being handed over.
pub fn sending(session: &str, id: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::QUEUED_MESSAGE_SENDING,
        "the message is being sent and can no longer be changed",
        &[("session", session), ("message", id)],
    )
}

/// The failure a coded error is, of `kind`.
pub fn failure_of(kind: QueuedMessageFailureKind, error: &CodedError) -> QueuedMessageFailure {
    QueuedMessageFailure {
        kind,
        code: error.code.as_str().to_string(),
        params: error.params.clone(),
        message: error.message.clone(),
    }
}

/// The failure a delivery notice about a message is.
pub fn failure_of_notice(
    code: &str,
    params: crate::protocol::Params,
    message: &str,
) -> QueuedMessageFailure {
    QueuedMessageFailure {
        kind: QueuedMessageFailureKind::NotDelivered,
        code: code.to_string(),
        params,
        message: message.to_string(),
    }
}

/// What a queued message dropped at an archive hands back: its text in order, each image as its
/// path where it stands, set apart by a space from text it would otherwise touch, each file as it
/// is written.
pub fn content_of(message: &QueuedMessage) -> String {
    let mut content = String::new();
    let mut after_image = false;
    for segment in &message.segments {
        let (piece, image) = match segment {
            MessageSegment::Image { path } => (std::borrow::Cow::Borrowed(path.as_str()), true),
            other => (other.sent(), false),
        };
        let touches = !content.is_empty()
            && !content.ends_with(char::is_whitespace)
            && !piece.starts_with(char::is_whitespace);
        if touches && (image || after_image) {
            content.push(' ');
        }
        content.push_str(&piece);
        after_image = image;
    }
    content
}

fn discarded_notice(message: &QueuedMessage) -> Notice {
    let content = content_of(message);
    Notice::new(
        notice_code::QUEUED_MESSAGE_DISCARDED,
        "The session was archived, so its unsent queued message was dropped; its content is \
         handed back to copy.",
        &[("detail", &content)],
    )
}

#[cfg(test)]
mod tests;
