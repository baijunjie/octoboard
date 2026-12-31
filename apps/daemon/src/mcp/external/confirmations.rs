//! What the application asks before it acts, asked of an external application too. A tool call the
//! user's own window would put a confirmation in front of does nothing by itself: it is reviewed
//! ([`review`]), and the review waits in the queue of pending decisions under an id that is
//! answered once. Confirming reviews the call again and carries it out only when it would do
//! nothing the user was not shown; otherwise the new review takes the place of the old one.
//!
//! This is not a permission: a token lets its holder do all of this as the user. It holds the call
//! until the application has had to read what goes along and been told to ask its user.

mod review;
mod survey;

use std::sync::{Arc, Mutex, MutexGuard};

use anyhow::Result;
use serde_json::{json, Map, Value};
use tokio::sync::watch;
use tokio::time::{sleep_until, Duration, Instant};

#[cfg(test)]
pub(super) use review::needs_review;
pub(super) use review::{review, Review};

use super::tools;
use crate::protocol::RequestBody;
use crate::state::AppState;
use crate::time::now_millis;

/// Long enough for a person to be asked and to think, short enough that a forgotten one does not
/// stay in the queue.
pub(super) const LIFETIME: Duration = Duration::from_secs(15 * 60);

/// The most that wait at once, past which the oldest goes.
const MAX_WAITING: usize = 32;

const CONFIRM: &str = "confirm";
const CANCEL: &str = "cancel";

struct Confirmation {
    id: String,
    tool: String,
    /// As the caller gave them: what a later review starts from.
    arguments: Map<String, Value>,
    review: Review,
    until: Instant,
    expires_at: i64,
}

impl Confirmation {
    fn describe(&self) -> Value {
        let review = &self.review;
        let effect = if review.destructive {
            "destroy"
        } else {
            "confirm"
        };
        let mut entry = json!({
            "action_id": self.id,
            "kind": "confirmation",
            "title": review.title,
            "effect": review.effect,
            "tool": self.tool,
            "arguments": review.arguments,
            "details": review.details,
            "options": review.options,
            "choices": [
                {"id": CONFIRM, "label": review.confirm_label, "effect": effect},
                {"id": CANCEL, "label": "Cancel", "effect": "dismiss"},
            ],
            "accepts": {"choice": "The id of one of choices."},
            "expires_at": self.expires_at,
        });
        if let Some(session) = &review.session {
            entry["session"] = json!(session);
        }
        entry
    }
}

pub(super) struct Confirmations {
    waiting: Mutex<Vec<Confirmation>>,
    changed: watch::Sender<()>,
}

impl Confirmations {
    pub(super) fn new() -> Self {
        Self {
            waiting: Mutex::default(),
            changed: watch::Sender::new(()),
        }
    }

    fn live(&self) -> MutexGuard<'_, Vec<Confirmation>> {
        let mut waiting = self.waiting.lock().expect("confirmations lock poisoned");
        let now = Instant::now();
        let before = waiting.len();
        waiting.retain(|entry| entry.until > now);
        // Whoever drops an expired one tells the waits, which can no longer see when it was due.
        if waiting.len() != before {
            self.changed.send_replace(());
        }
        waiting
    }

    pub(super) fn changes(&self) -> Changes<'_> {
        Changes {
            confirmations: self,
            changed: self.changed.subscribe(),
        }
    }

    pub(super) fn list(&self) -> Vec<Value> {
        self.live().iter().map(Confirmation::describe).collect()
    }

    /// Drops everything waiting, when an application loses its access: whichever asked is not
    /// recorded, and the others can ask again.
    pub(super) fn clear(&self) {
        self.live().clear();
        self.changed.send_replace(());
    }

    /// Puts a review in the queue, in place of an earlier one of the same operation on the same
    /// thing: a call repeated with other options replaces the question rather than adding one.
    fn add(&self, tool: &str, arguments: Map<String, Value>, review: Review) -> Value {
        let entry = Confirmation {
            id: format!("confirmation:{}", uuid::Uuid::new_v4()),
            tool: tool.to_owned(),
            arguments,
            review,
            until: Instant::now() + LIFETIME,
            expires_at: now_millis() + LIFETIME.as_millis() as i64,
        };
        let described = entry.describe();
        {
            let mut waiting = self.live();
            waiting.retain(|other| {
                other.tool != entry.tool || other.review.subject != entry.review.subject
            });
            if waiting.len() >= MAX_WAITING {
                waiting.remove(0);
            }
            waiting.push(entry);
        }
        self.changed.send_replace(());
        described
    }

    fn take(&self, id: &str) -> Option<Confirmation> {
        let taken = {
            let mut waiting = self.live();
            let index = waiting.iter().position(|entry| entry.id == id)?;
            waiting.remove(index)
        };
        self.changed.send_replace(());
        Some(taken)
    }
}

/// Tells a waiting read that the confirmations are no longer the ones it saw.
pub(in crate::mcp) struct Changes<'a> {
    confirmations: &'a Confirmations,
    changed: watch::Receiver<()>,
}

impl Changes<'_> {
    /// Returns once one is added, taken or dropped, or the next one expires, which nothing else
    /// announces. Cancel safe.
    pub(in crate::mcp) async fn next(&mut self) {
        let expiry = self
            .confirmations
            .live()
            .iter()
            .map(|entry| entry.until)
            .min();
        let expired = async {
            match expiry {
                Some(until) => sleep_until(until).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            // The sender lives as long as the confirmations borrowed here.
            _ = self.changed.changed() => {}
            _ = expired => {}
        }
    }
}

/// What a call that has to be confirmed first is answered with.
fn required(state: &AppState, tool: &str, arguments: Map<String, Value>, review: Review) -> Value {
    let action = state
        .external_mcp
        .confirmations
        .add(tool, arguments, review);
    json!({
        "status": "confirmation_required",
        "executed": false,
        "action": action,
        "note": "Nothing has been done. Show the user the title, effect, details and options, and \
                 ask for their decision. Then call answer_pending_action with this action_id and \
                 the choice they made. To change an option, call the tool again with other \
                 arguments, which replaces this confirmation.",
    })
}

/// The confirmation `tool` needs before it is carried out, or `None` when the window would not ask
/// either.
pub(super) async fn ask_first(
    state: &Arc<AppState>,
    tool: &str,
    arguments: &Map<String, Value>,
) -> Result<Option<Value>> {
    let reviewed = review(state, tool, arguments).await?;
    Ok(reviewed.map(|review| required(state, tool, arguments.clone(), review)))
}

/// What an answered confirmation leaves to do.
pub(super) enum Answered {
    /// The call may go ahead, as this request.
    CarryOut(Box<RequestBody>),
    /// Nothing is left to do: this is the answer.
    Done(Value),
}

/// Takes the confirmation `id`, so that it is answered once whatever comes of it. `None` when it
/// is gone: answered, expired or replaced.
pub(super) async fn answer(
    state: &Arc<AppState>,
    id: &str,
    choice: &str,
) -> Result<Option<Answered>> {
    let Some(asked) = state.external_mcp.confirmations.take(id) else {
        return Ok(None);
    };
    if choice != CONFIRM {
        return Ok(Some(Answered::Done(
            json!({"status": "cancelled", "executed": false}),
        )));
    }
    // The world may have moved while the user was asked.
    let Some(now) = review(state, &asked.tool, &asked.arguments).await? else {
        let body = tools::body(&asked.tool, &asked.arguments)?;
        return Ok(Some(Answered::CarryOut(Box::new(body))));
    };
    if !now.facts.is_subset(&asked.review.facts) {
        let mut again = required(state, &asked.tool, asked.arguments, now);
        again["changed"] = json!(true);
        again["note"] = json!(
            "Nothing has been done. What this would affect changed after the user was asked. Show \
             them the new details and ask again, then answer with the new action_id."
        );
        return Ok(Some(Answered::Done(again)));
    }
    let mut body = tools::body(&asked.tool, &now.arguments)?;
    now.supply(&mut body);
    Ok(Some(Answered::CarryOut(Box::new(body))))
}
