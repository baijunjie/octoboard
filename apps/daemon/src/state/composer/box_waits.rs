//! What clients are told of the messages that wait on a session's input box: the wait of a composer
//! queue's message on its row (`QueuedMessage::wait`), and each other message delivery holds
//! behind the box as a held one (`HeldMessage`), so that a client can show every one of them until
//! it is written. Delivery says what waits ([`AppState::tell_box_wait`]) and stays the only
//! writer; nothing here is stored, and the rules are in "Messages waiting on the input box" in
//! `docs/product/composer-queue.md`.

use std::time::{Duration, Instant};

use super::{Changed, Inner};
use crate::messaging::outbox::Ticket;
use crate::protocol::{
    BoxWait, BoxWaitReason, Event, HeldMessage, HeldSource, QueuedMessage, SessionHeldMessages,
};
use crate::state::AppState;

/// How long a message has waited on the box before clients are told: a frame not yet drawn whole
/// holds one for up to about this long, and a row that comes and goes with it would only flicker.
const TOLD_AFTER: Duration = Duration::from_secs(2);

/// The message that waits on a session's input box, as delivery last found it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct WaitingOnBox {
    /// Its queue identity, `<launch id>:<ticket>`.
    pub message: String,
    pub reason: BoxWaitReason,
    /// When its write was first refused, in the run of refusals going on.
    pub since: Instant,
    /// When it is written into the box as it stands, at the latest.
    pub until: Instant,
    /// The messages whose waits the user ended ahead of their turn
    /// ([`AppState::release_told_waits`]).
    pub released: Vec<Ticket>,
    /// Whether the account's usage limit holds the queue: what it holds waits on it, not the box.
    pub usage_limit: bool,
}

/// What a session's clients are told of its messages waiting on its input box.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct ToldWaits {
    /// The message that waits, and none once it has been written.
    first: Option<WaitingOnBox>,
    /// The message gone into the session whose outcome the drain still looks for: shown on its way
    /// in, in its place, until then.
    written: Option<Ticket>,
    /// The messages whose waits the user ended: each is shown on its way in, in its turn.
    released: Vec<Ticket>,
    /// The launch the messages are queued for, the first part of their identities.
    launch: String,
    /// Every message of the session's delivery queue, in the order they are written in.
    queue: Vec<ToldMessage>,
}

#[derive(Debug, Clone, PartialEq)]
struct ToldMessage {
    ticket: Ticket,
    /// The message as it is shown where it is on no composer queue.
    held: Option<Held>,
}

#[derive(Debug, Clone, PartialEq)]
struct Held {
    id: String,
    source: HeldSource,
    text: String,
}

impl ToldWaits {
    fn wait_of(&self, ticket: Ticket) -> Option<BoxWait> {
        let place = self.queue.iter().position(|told| told.ticket == ticket)?;
        let first = self.first.as_ref().filter(|_| place == 0);
        let reason = if self.written == Some(ticket) || self.released.contains(&ticket) {
            BoxWaitReason::Sending
        } else {
            first.map_or(BoxWaitReason::Behind, |first| first.reason)
        };
        let timed = matches!(reason, BoxWaitReason::Text | BoxWaitReason::Unreadable);
        Some(BoxWait {
            reason,
            place: u32::try_from(place).unwrap_or(u32::MAX),
            within_ms: first.filter(|_| timed).map(|first| {
                let left = first.until.saturating_duration_since(Instant::now());
                u32::try_from(left.as_millis()).unwrap_or(u32::MAX)
            }),
        })
    }

    fn held(&self) -> Vec<HeldMessage> {
        self.queue
            .iter()
            .filter_map(|told| {
                let held = told.held.clone()?;
                Some(HeldMessage {
                    id: held.id,
                    source: held.source,
                    text: held.text,
                    wait: self.wait_of(told.ticket)?,
                })
            })
            .collect()
    }
}

impl Inner {
    /// The session's queue as clients are shown it: each message with its wait on the input box.
    pub(super) fn shown_queue(&self, session: &str) -> Vec<QueuedMessage> {
        let mut queue = self.queues.get(session).cloned().unwrap_or_default();
        if let Some(waits) = self.waits.get(session) {
            for message in &mut queue {
                message.wait = self
                    .sending
                    .get(&message.id)
                    .and_then(|sending| sending.ticket)
                    .and_then(|ticket| waits.wait_of(ticket));
            }
        }
        queue
    }

    /// Whether clients are told of a wait of the message `ticket`.
    pub(super) fn tells_wait_of(&self, session: &str, ticket: Ticket) -> bool {
        self.waits
            .get(session)
            .is_some_and(|waits| waits.queue.iter().any(|told| told.ticket == ticket))
    }
}

impl AppState {
    /// Has the clients told that `waiting`, the first message of the session's delivery queue,
    /// waits on its input box, with what is written after it, or that none does. A wait shorter
    /// than [`TOLD_AFTER`] is not told, except of a message they were shown as waiting already.
    pub(crate) fn tell_box_wait(&self, session: &str, waiting: Option<WaitingOnBox>) {
        self.change_waits(session, |told| {
            let first = waiting?;
            let launch = first
                .message
                .rsplit_once(':')
                .map_or("", |(id, _)| id)
                .to_string();
            let queue: Vec<ToldMessage> = self
                .outbox
                .queued(session)
                .into_iter()
                .filter(|queued| {
                    !queued.held_back && (queued.past_usage_limit || !first.usage_limit)
                })
                .map(|queued| ToldMessage {
                    ticket: queued.ticket,
                    held: (!queued.composer).then(|| {
                        let (source, text) = queued.shown_to_the_user();
                        Held {
                            id: format!("{launch}:{}", queued.ticket),
                            source,
                            text,
                        }
                    }),
                })
                .collect();
            let ticket = crate::messaging::outbox::Outbox::ticket_of(&first.message)?;
            // Written or withdrawn since it was refused.
            if queue.first().map(|told| told.ticket) != Some(ticket) {
                return None;
            }
            let shown =
                told.is_some_and(|told| told.queue.iter().any(|told| told.ticket == ticket));
            (shown || first.since.elapsed() >= TOLD_AFTER).then_some(ToldWaits {
                written: None,
                released: first.released.clone(),
                first: Some(first),
                launch,
                queue,
            })
        });
    }

    /// Has the message `ticket`, where clients are told it waits, shown as on its way in: it has
    /// gone into the session, and keeps its place until [`Self::box_wait_over`].
    pub(crate) fn box_wait_written(&self, session: &str, ticket: Ticket) {
        self.change_waits(session, |told| {
            let told = told?;
            let listed = told.queue.iter().any(|told| told.ticket == ticket);
            Some(ToldWaits {
                first: told.first.clone().filter(|_| !listed),
                written: listed.then_some(ticket).or(told.written),
                ..told.clone()
            })
        });
    }

    /// Takes the message `ticket`, which delivery is through with, out of what clients are told
    /// waits; those behind it stay until delivery has been through them.
    pub(crate) fn box_wait_over(&self, session: &str, ticket: Ticket) {
        self.change_waits(session, |told| {
            let told = told?;
            let mut queue = told.queue.clone();
            queue.retain(|told| told.ticket != ticket);
            let first = told
                .first
                .clone()
                .filter(|_| told.queue.first().map(|told| told.ticket) != Some(ticket));
            (!queue.is_empty()).then_some(ToldWaits {
                first,
                written: told.written.filter(|written| *written != ticket),
                queue,
                ..told.clone()
            })
        });
    }

    fn change_waits(
        &self,
        session: &str,
        change: impl FnOnce(Option<&ToldWaits>) -> Option<ToldWaits>,
    ) {
        let mut inner = self.composer.inner.lock().expect("composer lock poisoned");
        let before = inner.waits.remove(session);
        let after = change(before.as_ref());
        let changed = before != after;
        let tells = |of: &dyn Fn(&ToldMessage) -> bool| {
            changed
                && [&before, &after]
                    .into_iter()
                    .flatten()
                    .any(|told| told.queue.iter().any(of))
        };
        // Not for a row that has left the queue or is back to waiting there, which was told with it.
        let rows = tells(&|told| {
            let mut sending = inner.sending.values();
            told.held.is_none() && sending.any(|sending| sending.ticket == Some(told.ticket))
        });
        let others = tells(&|told| told.held.is_some());
        if let Some(after) = after {
            inner.waits.insert(session.to_string(), after);
        }
        // Under the lock, as `AppState::composer_change` broadcasts.
        if rows {
            self.broadcast_composer(Changed::of(session, &inner));
        }
        if others {
            self.broadcast(Event::SessionHeldMessages {
                session: session.to_string(),
                messages: inner
                    .waits
                    .get(session)
                    .map(ToldWaits::held)
                    .unwrap_or_default(),
            });
        }
    }

    /// The message clients are told waits on the session's input box.
    pub(crate) fn told_waiting(&self, session: &str) -> Option<String> {
        let inner = self.composer.inner.lock().expect("composer lock poisoned");
        let first = inner.waits.get(session)?.first.as_ref()?;
        Some(first.message.clone())
    }

    /// The identity of the message `id` of the session's composer queue, where clients are told
    /// that it waits on the session's input box and it has not gone in.
    pub(crate) fn row_told_waiting(&self, session: &str, id: &str) -> Option<String> {
        let inner = self.composer.inner.lock().expect("composer lock poisoned");
        let told = inner.waits.get(session)?;
        let ticket = inner.sending.get(id)?.ticket?;
        (told.written != Some(ticket) && told.queue.iter().any(|told| told.ticket == ticket))
            .then(|| format!("{}:{ticket}", told.launch))
    }

    /// Has the waits of the messages told of up to `message` shown as ended by the user, and
    /// answers those messages' identities in the order they are written in: `message` last, as
    /// nothing is written before what was queued before it. None where `message` is not one that
    /// clients are told waits, or has gone in.
    pub(crate) fn release_told_waits(&self, session: &str, message: &str) -> Vec<String> {
        let mut through = Vec::new();
        self.change_waits(session, |told| {
            let told = told?;
            let mut released = told.released.clone();
            let place = told.queue.iter().position(|queued| {
                told.written != Some(queued.ticket)
                    && format!("{}:{}", told.launch, queued.ticket) == message
            });
            for queued in place.map_or(&[][..], |place| &told.queue[..=place]) {
                if told.written == Some(queued.ticket) {
                    continue;
                }
                through.push(format!("{}:{}", told.launch, queued.ticket));
                if !released.contains(&queued.ticket) {
                    released.push(queued.ticket);
                }
            }
            Some(ToldWaits {
                released,
                ..told.clone()
            })
        });
        through
    }

    /// Every session's held messages, for a `snapshot`.
    pub fn held_messages(&self) -> Vec<SessionHeldMessages> {
        let inner = self.composer.inner.lock().expect("composer lock poisoned");
        let mut all: Vec<SessionHeldMessages> = inner
            .waits
            .iter()
            .map(|(session, waits)| SessionHeldMessages {
                session: session.clone(),
                messages: waits.held(),
            })
            .filter(|held| !held.messages.is_empty())
            .collect();
        all.sort_by(|a, b| a.session.cmp(&b.session));
        all
    }
}
