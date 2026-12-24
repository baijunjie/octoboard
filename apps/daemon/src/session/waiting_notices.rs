//! The standing notices that say what a message of the session's queue, or the draft in its
//! input box, waits on: the draft protection's (`draft_save_unconfirmed`,
//! `draft_restore_unconfirmed`, `typing_held`), settled from the input swap's state
//! (`super::swap`), and `message_waits_on_input`, settled from what each drain pass met
//! (`super::draft_clear`). Each stands while its state lasts, one of a code for the session, and
//! goes with the process; none is an alert, since each state ends by itself.

use std::time::Instant;

use super::draft_clear::UNCLEARABLE_DRAFT_WAIT;
use super::swap::RecoveryPhase;
use super::LiveSession;
use crate::messaging::outbox::DRAFT_WAIT;
use crate::protocol::{notice_code, AgentId, BoxWaitReason, Code, Notice};
use crate::state::WaitingOnBox;

/// What left a stash unsettled ([`super::swap::InputSwap::stash_unsettled`]), as the standing
/// notice that stands for it says ([`LiveSession::settle_draft_notices`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Unsettled {
    /// The agent did not confirm taking the draft, and the message it was taken for waits:
    /// `draft_save_unconfirmed`.
    Save,
    /// As [`Self::Save`], but no message of the session's waits any more (written, withdrawn or
    /// transferred), and the box did not show text then: the agent may still hold the draft
    /// aside, which `draft_save_unconfirmed` says with `message: "none"`.
    SaveDraft,
    /// As [`Self::Save`], but no message waits any more and the box showed text then: the draft
    /// evidently was not set aside, and no notice stands. The stash key is held back all the
    /// same.
    SaveSeen,
    /// The agent did not confirm putting the draft back: `draft_restore_unconfirmed`.
    Restore,
}

/// Which `draft_save_unconfirmed` stands ([`DraftNotices::save`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SaveNotice {
    /// A message waits on the draft.
    MessageWaits,
    /// No message waits: the agent may still hold the draft aside (`message: "none"`).
    DraftOnly,
}

/// The standing notices of the session's draft protection that stand, as last settled
/// ([`LiveSession::settle_draft_notices`]): each stands while its state lasts, one of a code for
/// the session, and never as an alert, since each state ends by itself.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct DraftNotices {
    /// `draft_save_unconfirmed`: a stash key the agent did not confirm, until a prompt is
    /// reported sent after it, in the form for whether a message still waits.
    save: Option<SaveNotice>,
    /// `draft_restore_unconfirmed`: a restore the agent did not confirm, until a prompt is
    /// reported sent after it.
    restore: bool,
    /// `typing_held`: keys retained while a message went in, which the protection has let go of
    /// and has not typed in yet.
    typing: bool,
}

/// The standing notice of `code`, one of the draft protection's ([`DraftNotices`]), for `agent`:
/// its English text, which the log line that raises it carries too. That of
/// `draft_save_unconfirmed` tells of the draft alone: clients are told of each message that waits
/// (`AppState::tell_box_wait`).
fn draft_notice(code: Code, agent: AgentId) -> Notice {
    let label = agent.label();
    let app = crate::APP_NAME;
    let message = if code == notice_code::DRAFT_SAVE_UNCONFIRMED {
        format!(
            "{label} may still hold the draft from this session's input box aside, since it did \
             not confirm saving it. It puts the draft back once a prompt is sent in this session, \
             and this notice goes away."
        )
    } else if code == notice_code::DRAFT_RESTORE_UNCONFIRMED {
        format!(
            "{label} did not confirm putting the draft back into this session's input box after \
             {app} sent its message. What was typed into the session while the draft was set \
             aside goes into the input box as it is now, and the message is not sent again. If \
             {label} still holds the draft aside, it puts the draft back once a prompt is sent in \
             this session, and this notice goes away. Check the input box before sending what it \
             holds."
        )
    } else {
        format!(
            "Some of what was typed into this session while {app} wrote a message into it has \
             not reached {label} yet. {label} is showing a dialog or is not taking input. What was \
             held back is typed in, in order, once it takes input again. This notice goes away \
             then. If the session shows a dialog, answer it."
        )
    };
    Notice::new(code, message, &[("agent", label)]).standing()
}

/// The `draft_save_unconfirmed` of a stash key `agent` did not confirm once no message waits on
/// it any more: `message: "none"`, by which a window released before waiting messages were listed
/// tells it from one that a message waits on.
fn draft_only_notice(agent: AgentId) -> Notice {
    let mut notice = draft_notice(notice_code::DRAFT_SAVE_UNCONFIRMED, agent);
    notice
        .params
        .insert("message".to_string(), "none".to_string());
    notice
}

/// Whether a message of the session's queue waits on an input box that may be hidden behind a view
/// only the user can close ([`LiveSession::settle_waits_on_input`]).
#[derive(Debug, Default)]
pub(super) struct WaitsOnInput {
    /// The last write of a queued message in this drain pass was refused for
    /// [`super::draft_clear::WaitCause::HiddenBox`].
    held: bool,
    /// The session's standing `message_waits_on_input` stands.
    shown: bool,
    /// The queued message whose write this drain pass was refused while it waits on the input
    /// box, by its identity ([`LiveSession::message_key`]), and whether the box could be read.
    message: Option<(String, BoxWaitReason)>,
    /// The message refused last, and when its write was first refused.
    pub(super) since: Option<(String, Instant)>,
    /// The messages behind the first whose waits the user ended with its own, by identity: each
    /// has its wait ended as its turn comes ([`LiveSession::take_released_wait`]).
    pub(super) released: Vec<String>,
}

/// The standing notice that a message waits on `agent`'s input box, which cannot be read and may
/// be hidden behind a list or another view, until the user closes it or sends or clears what the
/// box holds, or [`UNCLEARABLE_DRAFT_WAIT`] has passed: `message_waits_on_input`.
pub(crate) fn waits_on_input_notice(agent: AgentId) -> Notice {
    let app = crate::APP_NAME;
    let seconds = UNCLEARABLE_DRAFT_WAIT.as_secs();
    Notice::new(
        notice_code::MESSAGE_WAITS_ON_INPUT,
        format!(
            "A message from {app} is waiting because this session's input box cannot be read. A \
             list or another view may be covering it. Close the list or view, or send or clear \
             what the input box holds, so the message can go in. Otherwise, {app} writes the \
             message into the input box anyway within {seconds} seconds."
        ),
        &[("agent", agent.label())],
    )
    .standing()
}

impl LiveSession {
    /// Raises the standing notices of the draft protection whose state has begun and withdraws
    /// those whose state has ended ([`DraftNotices`]): a stash left unsettled
    /// ([`super::swap::InputSwap::stash_unsettled`]) until a prompt is reported sent after it, and
    /// keys the protection let go of until they are typed in. Asked after each step that may change
    /// either; nothing is told for a session the state no longer holds. Never with the input or
    /// swap lock held: raising a notice publishes the session.
    pub(super) fn settle_draft_notices(&self) {
        let mut shown = self
            .draft_notices
            .lock()
            .expect("draft notices lock poisoned");
        let due = {
            let swap = self.swap.lock().expect("input swap lock poisoned");
            let unsettled = swap
                .stash_unsettled
                .filter(|(at, _)| self.prompts_sent() <= *at)
                .map(|(_, by)| by);
            DraftNotices {
                save: match unsettled {
                    Some(Unsettled::Save) => Some(SaveNotice::MessageWaits),
                    Some(Unsettled::SaveDraft) => Some(SaveNotice::DraftOnly),
                    _ => None,
                },
                restore: unsettled == Some(Unsettled::Restore),
                typing: matches!(
                    swap.phase,
                    Some(RecoveryPhase::ReleasePending | RecoveryPhase::Replaying)
                ) && !swap.buffered.is_empty(),
            }
        };
        if due == *shown {
            return;
        }
        let state = self
            .title
            .lock()
            .expect("title observer lock poisoned")
            .state
            .upgrade();
        let Some(state) = state else {
            return;
        };
        // Each notice due in place of the one shown, or none to withdraw it; one of the same code
        // raised again replaces the one shown.
        let save = |notice: Option<SaveNotice>| {
            notice.map(|notice| match notice {
                // Raised from the write of the message that waits, or settled by the drain.
                SaveNotice::MessageWaits => {
                    draft_notice(notice_code::DRAFT_SAVE_UNCONFIRMED, self.agent)
                }
                SaveNotice::DraftOnly => draft_only_notice(self.agent),
            })
        };
        let other = |code: Code, on: bool| on.then(|| draft_notice(code, self.agent));
        for (code, changed, notice) in [
            (
                notice_code::DRAFT_SAVE_UNCONFIRMED,
                shown.save != due.save,
                save(due.save),
            ),
            (
                notice_code::DRAFT_RESTORE_UNCONFIRMED,
                shown.restore != due.restore,
                other(notice_code::DRAFT_RESTORE_UNCONFIRMED, due.restore),
            ),
            (
                notice_code::TYPING_HELD,
                shown.typing != due.typing,
                other(notice_code::TYPING_HELD, due.typing),
            ),
        ] {
            if !changed {
                continue;
            }
            match notice {
                Some(notice) => {
                    tracing::warn!(session = %self.id, %code, detail = %notice.message, "input replacement recovery is pending");
                    state.raise_standing_notice(&self.id, notice, crate::time::now_millis());
                }
                None => {
                    tracing::info!(session = %self.id, %code, "input replacement recovery is over");
                    state.withdraw_standing_notice(&self.id, code, None);
                }
            }
        }
        *shown = due;
    }

    /// Once no message of the session's waits in its delivery queue any more (written, withdrawn
    /// or transferred), a stash key the agent did not confirm for one no longer has a message
    /// waiting on it: where the box shows text, the draft evidently was not set aside and its
    /// `draft_save_unconfirmed` is withdrawn; otherwise it says only that the agent may still
    /// hold the draft aside. Either way the stash key stays held back until a prompt is reported
    /// sent ([`super::swap::InputSwap::stash_unsettled`]). Nothing for any other state.
    pub(crate) fn settle_save_without_message(&self) {
        let waiting_save = self
            .swap
            .lock()
            .expect("input swap lock poisoned")
            .stash_unsettled
            .is_some_and(|(at, by)| by == Unsettled::Save && self.prompts_sent() <= at);
        if !waiting_save {
            return;
        }
        // Read outside the swap lock; never the draft itself, only whether it shows.
        let shows_text = self.composer().is_some_and(|text| !text.is_empty());
        {
            let mut swap = self.swap.lock().expect("input swap lock poisoned");
            let Some((at, Unsettled::Save)) = swap.stash_unsettled else {
                return;
            };
            let by = if shows_text {
                Unsettled::SaveSeen
            } else {
                Unsettled::SaveDraft
            };
            swap.stash_unsettled = Some((at, by));
        }
        tracing::info!(session = %self.id, shows_text, "no message waits on a stash the agent did not confirm any more");
        self.settle_draft_notices();
    }

    /// The session's record of messages waiting on an input box that may be hidden
    /// ([`WaitsOnInput`]).
    pub(super) fn waits_on_input(&self) -> std::sync::MutexGuard<'_, WaitsOnInput> {
        self.waits_on_input
            .lock()
            .expect("waits on input lock poisoned")
    }

    /// Notes that the last write of a queued message was refused on an input box that may be
    /// hidden behind a view ([`super::draft_clear::WaitCause::HiddenBox`]), for
    /// [`Self::settle_waits_on_input`].
    pub(super) fn note_waits_on_hidden_box(&self) {
        self.waits_on_input().held = true;
    }

    /// Notes that the write of the queued message `id` was refused while it waits on the input
    /// box, for [`Self::settle_waits_on_input`]. Not where the session takes no message at all
    /// now (a dialog, a trust confirmation, a wait for the user, its output archived) or its input
    /// is held (a draft being stashed or put back, typing not yet replayed): that hold is not the
    /// box's.
    pub(super) fn note_waiting_message(&self, id: &str) {
        if !self.is_frozen() && !self.input_swap_active() && self.takes_automatic_keys() {
            let reason = if self.composer().is_none() {
                BoxWaitReason::Unreadable
            } else {
                BoxWaitReason::Text
            };
            let mut waits = self.waits_on_input();
            waits.message = Some((id.to_string(), reason));
            if waits
                .since
                .as_ref()
                .is_none_or(|(waiting, _)| waiting != id)
            {
                waits.since = Some((id.to_string(), Instant::now()));
            }
        }
    }

    /// The message waiting on the session's input box, as this drain pass found it.
    fn waiting_on_box(&self, waits: &WaitsOnInput) -> Option<WaitingOnBox> {
        let (message, reason) = waits.message.clone()?;
        let since = waits.since.as_ref()?.1;
        Some(WaitingOnBox {
            reason: if self.box_wait_skipped(&message) || waits.released.contains(&message) {
                BoxWaitReason::Sending
            } else {
                reason
            },
            since,
            until: self
                .unclearable_wait_ends(&message)
                .unwrap_or(since + DRAFT_WAIT + UNCLEARABLE_DRAFT_WAIT),
            released: waits
                .released
                .iter()
                .filter_map(|id| crate::messaging::outbox::Outbox::ticket_of(id))
                .collect(),
            usage_limit: self.usage_limit.holds(),
            message,
        })
    }

    /// Has the wait of the message refused last begun `by` earlier.
    #[cfg(test)]
    pub(crate) fn age_box_wait(&self, by: std::time::Duration) {
        let mut waits = self.waits_on_input();
        let since = &mut waits.since.as_mut().expect("a message was refused").1;
        *since = since.checked_sub(by).expect("a clock that reaches back");
    }

    /// Ends the wait on the input box of `message` and of every message before it, as if their
    /// time had run out, where clients are told that it waits, and says whether they are. The
    /// messages after it wait as they did, and the order stands.
    pub(crate) fn release_told_waits(&self, state: &crate::state::AppState, message: &str) -> bool {
        let first = state.told_waiting(&self.id);
        let messages = state.release_told_waits(&self.id, message);
        for id in &messages {
            // The one that waits now is let go at once, for a write under way to see. One behind it
            // only in its turn: what ends the wait before it would end its own too
            // ([`Self::end_unclearable_wait`]).
            if first.as_ref() == Some(id) {
                self.skip_box_wait(id);
            } else {
                let mut waits = self.waits_on_input();
                if !waits.released.contains(id) {
                    waits.released.push(id.clone());
                }
            }
        }
        !messages.is_empty()
    }

    /// Ends the wait on the input box of the message `id`, whose turn to be written has come, where
    /// the user ended it ahead of its turn ([`Self::release_told_waits`]).
    pub(crate) fn take_released_wait(&self, id: &str) {
        let released = {
            let mut waits = self.waits_on_input();
            let before = waits.released.len();
            waits.released.retain(|released| released != id);
            waits.released.len() != before
        };
        if released {
            self.skip_box_wait(id);
        }
    }

    /// Forgets the waits the user ended ahead of their turn: a message before them came back to
    /// the queue and waits again, and so do they, behind it.
    pub(crate) fn forget_released_waits(&self) {
        self.waits_on_input().released.clear();
    }

    /// Notes that no message of the session's queue is known to wait on its input box any more,
    /// for [`Self::settle_waits_on_input`]: a drain begins a pass, whose refusal on a hidden box
    /// says so again (a refusal ends the pass, so no later write of the same pass can undo it); a
    /// flush found the queue held before any write (the session not idle, a dialog, a hold); or a
    /// message was taken off the queue unwritten with none left to write.
    pub(crate) fn forget_waits_on_input(&self) {
        let mut waits = self.waits_on_input();
        waits.held = false;
        waits.message = None;
    }

    /// Whether the session's standing `message_waits_on_input` stands
    /// ([`Self::settle_waits_on_input`]).
    pub(crate) fn waits_on_input_shown(&self) -> bool {
        self.waits_on_input().shown
    }

    /// Raises the session's standing `message_waits_on_input` in `state` where the last write of
    /// a queued message was refused on an input box that may be hidden behind a list or another
    /// view ([`Self::refuse_waiting_on_box`]), and withdraws it where none is any more: written
    /// (its wait over or the box seen again), refused for another reason, taken off the queue or
    /// refused by the agent. One notice for the session, however many messages wait behind it; it
    /// goes with the session's process. Has clients told of the message that waits, whatever the
    /// box holds or hides, and of those behind it (`AppState::tell_box_wait`).
    pub(crate) fn settle_waits_on_input(&self, state: &crate::state::AppState) {
        let mut waits = self.waits_on_input();
        if waits.held != waits.shown {
            waits.shown = waits.held;
            if waits.held {
                state.raise_standing_notice(
                    &self.id,
                    waits_on_input_notice(self.agent),
                    crate::time::now_millis(),
                );
            } else {
                state.withdraw_standing_notice(&self.id, notice_code::MESSAGE_WAITS_ON_INPUT, None);
            }
        }
        let waiting = self.waiting_on_box(&waits);
        if waiting.is_none() {
            waits.since = None;
        }
        state.tell_box_wait(&self.id, waiting);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AGENT: AgentId = AgentId::CLAUDE;

    /// Each standing notice is one of its code, for the agent it is about, and stands: the notices
    /// of a state that ends by itself are kept on the session's record while it lasts.
    #[test]
    fn each_waiting_notice_stands_for_its_code_and_its_agent() {
        let notices = [
            (
                notice_code::DRAFT_SAVE_UNCONFIRMED,
                draft_notice(notice_code::DRAFT_SAVE_UNCONFIRMED, AGENT),
            ),
            (
                notice_code::DRAFT_RESTORE_UNCONFIRMED,
                draft_notice(notice_code::DRAFT_RESTORE_UNCONFIRMED, AGENT),
            ),
            (
                notice_code::TYPING_HELD,
                draft_notice(notice_code::TYPING_HELD, AGENT),
            ),
            (
                notice_code::DRAFT_SAVE_UNCONFIRMED,
                draft_only_notice(AGENT),
            ),
            (
                notice_code::MESSAGE_WAITS_ON_INPUT,
                waits_on_input_notice(AGENT),
            ),
        ];
        for (code, notice) in notices {
            assert_eq!(notice.code, code);
            assert!(notice.standing, "{code:?}");
            assert_eq!(
                notice.params.get("agent").map(String::as_str),
                Some(AGENT.label()),
                "{code:?}"
            );
            assert!(!notice.message.is_empty(), "{code:?}");
        }
        assert_eq!(
            draft_only_notice(AGENT)
                .params
                .get("message")
                .map(String::as_str),
            Some("none"),
            "the form for no message waiting"
        );
        assert_eq!(
            draft_notice(notice_code::DRAFT_SAVE_UNCONFIRMED, AGENT)
                .params
                .get("message"),
            None,
            "the form for a message waiting"
        );
    }

    /// The English text of a notice that speaks of the app names it as the app is named, and one
    /// that speaks of the wait says the wait it is: neither is written into the text by hand.
    #[test]
    fn the_notices_name_the_app_and_the_wait_from_what_they_are() {
        let app = crate::APP_NAME;
        for code in [
            notice_code::DRAFT_RESTORE_UNCONFIRMED,
            notice_code::TYPING_HELD,
        ] {
            let text = draft_notice(code, AGENT).message;
            assert!(text.contains(app), "{code:?}: {text}");
            assert!(text.contains(AGENT.label()), "{code:?}: {text}");
            assert!(!text.contains('{'), "{code:?}: {text}");
        }
        let text = waits_on_input_notice(AGENT).message;
        assert!(text.contains(app), "{text}");
        assert!(
            text.contains(&format!(
                "within {} seconds",
                UNCLEARABLE_DRAFT_WAIT.as_secs()
            )),
            "{text}"
        );
        assert!(!text.contains('{'), "{text}");
        let text = draft_only_notice(AGENT).message;
        assert!(text.contains(AGENT.label()), "{text}");
        assert!(!text.contains('{'), "{text}");
    }
}
