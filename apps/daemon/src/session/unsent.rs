//! The message the agent did not confirm sending (`message_not_sent`): the hold it keeps on later
//! messages, its submit key retried once (`SubmitRetry`), and what a prompt reported after it, or a
//! box still holding it after that retry, makes of it — sent, or left in the box as a draft that a
//! report of it finds by its text.
//!
//! The state's locks are taken in one order where several are: `notice`, then `at`, then
//! `pressed`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::{LiveSession, ToldLost};
use crate::messaging::outbox::Ticket;
use crate::platform::term::{Input, PartialWrite};

/// What [`LiveSession`] keeps of the message marked unsent.
#[derive(Default)]
pub(super) struct Unsent {
    /// The acknowledgement count and grace-period start of a message the agent did not confirm
    /// sending, whose submit key is to be retried once. A prompt acknowledgement or that bounded
    /// retry releases its hold; a retry that cannot press the key leaves what the message left in
    /// the box as a draft ([`LiveSession::retry_unsent_submit`]).
    pub(super) at: Mutex<Option<(u64, Instant)>>,
    /// Whether a retry of the submit key is scheduled ([`LiveSession::schedule_unsent_submit_retry`]).
    pub(super) retry_scheduled: AtomicBool,
    /// The acknowledgement count of the unconfirmed message the user was told was not sent, and its
    /// outbox ticket, until a prompt reported after it withdraws that
    /// ([`LiveSession::note_prompt_sent`]).
    pub(super) notice: Mutex<Option<(u64, Ticket)>>,
    /// The message marked unsent whose submit key was retried ([`SubmitRetry::Pressed`]), until a
    /// prompt is reported after it. That Enter may not have taken, and the user may have sent text
    /// of their own since: only a prompt that reads as the message tells it sent
    /// ([`LiveSession::note_prompt_sent`]); a box still holding exactly it a while later, with no
    /// prompt reported since, leaves it there as a draft ([`LiveSession::settle_pressed_retry`]).
    pub(super) pressed: Mutex<Option<PressedRetry>>,
}

/// The message marked unsent whose submit key was retried ([`SubmitRetry::Pressed`]), as
/// [`LiveSession::note_prompt_sent`] and [`LiveSession::settle_pressed_retry`] tell what became of
/// that Enter.
pub(super) struct PressedRetry {
    /// How many prompts had been reported when the key was pressed.
    prompts: u64,
    /// When the key was pressed.
    pub(super) at: Instant,
    /// The identity the queue wrote the message under, where it wrote it.
    id: Option<String>,
    /// The message's text.
    text: String,
}

/// How long after a message was marked unsent its submit key is still retried while the input box
/// shows more than the message ([`LiveSession::retry_unsent_submit`]): past it, the retry ends,
/// what the message left in the box is a draft to the next message, and the user is told.
const UNSENT_RETRY_BOUND: Duration = Duration::from_secs(30);

/// What a retry of the submit key of a message marked unsent came to
/// ([`LiveSession::retry_unsent_submit`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SubmitRetry {
    /// The key was pressed.
    Pressed,
    /// Nothing was pressed, and the retry may yet come, or is not due.
    NotYet,
    /// The retry ended without the key: what the message left in the box is a draft now. The
    /// outbox ticket of the message, where the user was told it was not sent
    /// ([`LiveSession::notice_unsent`]).
    LeftInBox(Option<Ticket>),
}

impl LiveSession {
    /// The unsent half of a prompt reported ([`Self::note_prompt_sent`]), once it is counted: the
    /// ticket of the message marked unsent whose notice it withdraws, if it does, and the ticket of
    /// that message where it is found by its text from now on instead (`PromptReport`).
    pub(super) fn unsent_prompt_sent(
        &self,
        prompt: Option<&str>,
    ) -> (Option<Ticket>, Option<Ticket>) {
        // The press is taken with the notice in one section, so a message marked unsent meanwhile
        // (`Self::mark_unsent`) cannot take it in between and leave this prompt to withdraw the
        // notice without reading it against the message's text.
        let (counted, pressed) = {
            let mut notice = self
                .unsent
                .notice
                .lock()
                .expect("unsent notice lock poisoned");
            let counted = notice
                .take_if(|(before, _)| self.prompts_sent() > *before)
                .map(|(_, ticket)| ticket);
            let pressed = counted.and_then(|_| {
                self.unsent
                    .pressed
                    .lock()
                    .expect("unsent press lock poisoned")
                    .take()
            });
            (counted, pressed)
        };
        // A prompt after a retried Enter that may not have taken is the message only where it
        // reads as its text: otherwise it is the user's own, and the message, still in the box or
        // not, is found by its text when a report of it comes ([`ToldLost::Unsent`]).
        let unsent_by_text = match pressed {
            Some(PressedRetry { id, text, .. })
                if !prompt.is_some_and(|prompt| self.same_as_written(&text, prompt)) =>
            {
                self.note_told_lost(ToldLost::Unsent, id, text);
                counted
            }
            _ => None,
        };
        let withdraw_unsent_notice = counted.filter(|_| unsent_by_text.is_none());
        (withdraw_unsent_notice, unsent_by_text)
    }

    /// Records that a message written when the count stood at `before` was not sent.
    ///
    /// A message whose retried submit key has not yet told what became of it
    /// ([`SubmitRetry::Pressed`]) is found by its text from now on, as one whose Enter did not take
    /// ([`Self::settle_pressed_retry`]): a prompt counted after this one may be this message's, and
    /// must not withdraw that one's notice or take its composer row out as sent. Its composer queue
    /// forgets it as the message left unsent before this one is noted, so the outbox marks this one
    /// unsent before it tells the queue what came of it.
    pub fn mark_unsent(&self, before: u64) {
        let earlier = {
            let mut notice = self
                .unsent
                .notice
                .lock()
                .expect("unsent notice lock poisoned");
            *self.unsent.at.lock().expect("unsent mark lock poisoned") =
                Some((before, Instant::now()));
            let earlier = self
                .unsent
                .pressed
                .lock()
                .expect("unsent press lock poisoned")
                .take();
            let noticed = earlier
                .is_some()
                .then(|| notice.take().map(|(_, ticket)| ticket))
                .flatten();
            earlier.map(|earlier| (earlier, noticed))
        };
        if let Some((PressedRetry { id, text, .. }, noticed)) = earlier {
            self.note_told_lost(ToldLost::Unsent, id, text);
            if let (Some(state), Some(ticket)) = (self.app_state(), noticed) {
                state.composer_forget_unsent(&self.id, ticket);
            }
        }
    }

    /// Records that a message went into the input box and was not sent: only in part
    /// ([`super::NotSubmitted::in_part`]), or whole, its submit key pressed or held back by the write
    /// itself. What it left there is taken as a draft of the user's ([`super::draft::Draft::left_in_box`]),
    /// which the next message stashes around itself or clears first, as it would the user's own
    /// text, rather than a message left unsent that holds later ones and is then sent joined to
    /// the next. A message left whole, written under `id` as `text`, is noted as told not sent
    /// ([`ToldLost::Unsent`]): a report of it sent later, from the box or by the agent after all,
    /// finds it by its text. One left in part never is: a prompt that sends the box carries only
    /// that part.
    pub fn note_left_in_box(&self, id: Option<String>, text: &str, whole: bool) {
        let mut draft = self.draft.lock().expect("draft lock poisoned");
        draft.left_in_box();
        if whole {
            draft.note_told_lost(Instant::now(), ToldLost::Unsent, id, text.to_string());
        }
    }

    /// Has `tell` tell the user that the message marked unsent, the outbox's `ticket`, was not
    /// confirmed sent, its submit key still to be retried, and records that it did, so that a
    /// prompt reported after the message withdraws that ([`Self::note_prompt_sent`]). Nothing when
    /// a prompt has been reported since. `tell` runs under the lock the withdrawal is decided
    /// under, so the notice goes out before its withdrawal can.
    pub fn notice_unsent(&self, ticket: Ticket, tell: impl FnOnce()) {
        let mut noticed = self
            .unsent
            .notice
            .lock()
            .expect("unsent notice lock poisoned");
        let unsent = *self.unsent.at.lock().expect("unsent mark lock poisoned");
        let Some((before, _)) = unsent else {
            return;
        };
        if self.prompts_sent() > before {
            return;
        }
        *noticed = Some((before, ticket));
        tell();
    }

    /// Whether a message marked unsent still holds later messages: until the agent reports a
    /// prompt sent after it or its bounded submit-key retry has run ([`Self::retry_unsent_submit`]).
    pub fn unsent_waiting(&self) -> bool {
        let mut unsent_at = self.unsent.at.lock().expect("unsent mark lock poisoned");
        match *unsent_at {
            Some((before, _)) if self.prompts_sent() <= before => true,
            Some(_) => {
                *unsent_at = None;
                false
            }
            None => false,
        }
    }

    /// Presses the submit key once more for a message marked unsent ([`Self::mark_unsent`]), once
    /// its grace has passed, and says what came of it. Never where the Enter could send something
    /// of the user's with the message: keys typed since the message went in end the retry, and a
    /// box that shows anything but the message itself (an empty one too, where the provider
    /// declares that one means the message went elsewhere), or is not read off a whole frame, puts
    /// it off to the next look, for [`UNSENT_RETRY_BOUND`] at most, after which the retry ends as
    /// for typed keys. A retry that ends so holds nothing any more: what the message left in the
    /// box is a draft to the next message ([`Self::leave_unsent_in_box`]).
    pub(super) fn retry_unsent_submit(
        &self,
        permits_submit: impl FnOnce() -> bool,
    ) -> Result<SubmitRetry, PartialWrite> {
        let input = self.pty.lock_input();
        if self.is_frozen()
            || self.poll_exit()
            || self.trust.holds_writes()
            || self.look_for_dialog().current.is_some()
            || self.input_swap_active()
            || self.needs_user_action()
            || !permits_submit()
        {
            return Ok(SubmitRetry::NotYet);
        }
        // Read before the mark is locked, in the order every writer takes the locks, with the
        // message as the box may be left with it: under the input lock no drain writes the next
        // one meanwhile.
        let (typed, alone, left) = {
            let draft = self.draft.lock().expect("draft lock poisoned");
            let (composer, whole, _) = self.read_box();
            // Never an empty box where the provider declares that one means the message went
            // elsewhere: it is then not there to send, and the Enter would act on whatever took it
            // (a dialog the reader did not recognise, say).
            let elsewhere = self.empty_box_is_elsewhere();
            let alone = whole.is_some()
                && composer.as_deref().is_some_and(|text| {
                    !(elsewhere && super::text::bare(text).is_empty())
                        && self.holds_only_the_message(text, draft.message_text())
                });
            let left = draft
                .message_text()
                .map(|text| (draft.message_id().map(str::to_string), text.to_string()));
            (draft.typed_since_message(), alone, left)
        };
        // The notice is taken first and held with the mark, so a prompt reported meanwhile either
        // finds both standing and withdraws the notice, or finds the notice gone with the mark,
        // the message left in the box or pressed: never both.
        let mut notice = self
            .unsent
            .notice
            .lock()
            .expect("unsent notice lock poisoned");
        let mut unsent = self.unsent.at.lock().expect("unsent mark lock poisoned");
        let Some((before, started)) = *unsent else {
            return Ok(SubmitRetry::NotYet);
        };
        if self.prompts_sent() > before {
            *unsent = None;
            return Ok(SubmitRetry::NotYet);
        }
        if started.elapsed() < crate::messaging::outbox::DRAFT_WAIT {
            return Ok(SubmitRetry::NotYet);
        }
        if typed || (!alone && started.elapsed() >= UNSENT_RETRY_BOUND) {
            // What the user typed may be in the box with the message, and the Enter would send it
            // along; or the box has shown more than the message for too long to wait on it. The
            // message holds the queue no longer: what it left in the box is a draft to the next,
            // and the caller tells the user ([`Self::schedule_unsent_submit_retry`]).
            *unsent = None;
            let noticed = notice.take().map(|(_, ticket)| ticket);
            drop(unsent);
            drop(notice);
            tracing::warn!(session = %self.id, typed, "the submit key of a message left unsent is not retried: the input box may hold more than the message, which is left there as a draft");
            // Before the input lock is let go, so no message written next is taken for it.
            self.leave_unsent_in_box(left);
            drop(input);
            return Ok(SubmitRetry::LeftInBox(noticed));
        }
        if !alone {
            return Ok(SubmitRetry::NotYet);
        }
        // The payload was already written. Retry only its submit key, once, rather than appending
        // it a second time. Noted before the key goes in, so the prompt it sends finds the note.
        *unsent = None;
        *self
            .unsent
            .pressed
            .lock()
            .expect("unsent press lock poisoned") = left.map(|(id, text)| PressedRetry {
            prompts: self.prompts_sent(),
            at: Instant::now(),
            id,
            text,
        });
        drop(unsent);
        drop(notice);
        self.input_writes.fetch_add(1, Ordering::AcqRel);
        self.pty.write_input_locked(&input, &[Input::Enter])?;
        Ok(SubmitRetry::Pressed)
    }

    /// Takes the message marked unsent, whose submit key is not retried or whose retried key did
    /// not take, as left in the box whole ([`Self::note_left_in_box`]): what it left there is a
    /// draft to the next message, and a report of it sent later finds it by its text, the prompt
    /// count no longer telling it apart from the messages written after it. The caller has cleared
    /// the notice that it was not confirmed sent, in the same section in which it took the
    /// message's mark or press, so no prompt reported next withdraws it. `left` is the message as
    /// the draft knew it, its identity and text, read under the input lock the caller still holds.
    fn leave_unsent_in_box(&self, left: Option<(Option<String>, String)>) {
        match left {
            Some((id, text)) => self.note_left_in_box(id, &text, true),
            None => self
                .draft
                .lock()
                .expect("draft lock poisoned")
                .left_in_box(),
        }
    }

    /// Where the submit key of the message marked unsent was retried ([`SubmitRetry::Pressed`]),
    /// [`crate::messaging::outbox::DRAFT_WAIT`] has passed since and no prompt has been reported
    /// since, an input box that still holds exactly that message, read off a whole frame, shows
    /// the Enter did not take: the message is taken as left in the box
    /// ([`Self::leave_unsent_in_box`]), a draft the next message stashes or clears out of its way
    /// (told as `draft_discarded`), rather than one it waits on as the message written last and
    /// then goes in joined to. Its composer row stays back as not delivered, and a report of it
    /// sent later finds it by its text. Never once a prompt has been reported since the press:
    /// one that does not read as the message may be a late report of an earlier prompt, and the
    /// message is then found by its text ([`Self::note_prompt_sent`]). Says whether it did.
    pub(crate) fn settle_pressed_retry(&self) -> bool {
        if self
            .unsent
            .pressed
            .lock()
            .expect("unsent press lock poisoned")
            .is_none()
        {
            return false;
        }
        let input = self.pty.lock_input();
        let left = {
            let pressed = self
                .unsent
                .pressed
                .lock()
                .expect("unsent press lock poisoned");
            let Some(pressed) = pressed.as_ref().filter(|pressed| {
                pressed.prompts == self.prompts_sent()
                    && pressed.at.elapsed() >= crate::messaging::outbox::DRAFT_WAIT
            }) else {
                return false;
            };
            (pressed.id.clone(), pressed.text.clone())
        };
        let still_there = {
            let draft = self.draft.lock().expect("draft lock poisoned");
            let (composer, whole, _) = self.read_box();
            whole.is_some()
                && draft.message_text() == Some(left.1.as_str())
                && composer
                    .as_deref()
                    .is_some_and(|text| self.holds_only_the_message_written_last(text, &draft))
        };
        if !still_there {
            return false;
        }
        // Re-checked and taken with the notice in one section, so a prompt reported meanwhile
        // either finds the press and the notice standing and tells the message by its text, or
        // finds both gone: never the row taken out as sent while the message is left as a draft.
        let noticed = {
            let mut notice = self
                .unsent
                .notice
                .lock()
                .expect("unsent notice lock poisoned");
            let mut pressed = self
                .unsent
                .pressed
                .lock()
                .expect("unsent press lock poisoned");
            if !pressed
                .as_ref()
                .is_some_and(|pressed| pressed.prompts == self.prompts_sent())
            {
                return false;
            }
            *pressed = None;
            notice.take().map(|(_, ticket)| ticket)
        };
        tracing::warn!(session = %self.id, "the retried submit key of a message left unsent did not take: the message is left in the input box as a draft");
        // Under the input lock, so no message written next is taken for it.
        self.leave_unsent_in_box(Some(left));
        drop(input);
        // The count tells it apart no more: its row is taken out by a report of its text.
        if let (Some(state), Some(ticket)) = (self.app_state(), noticed) {
            state.composer_forget_unsent(&self.id, ticket);
        }
        true
    }

    pub(crate) fn schedule_unsent_submit_retry(&self) {
        let due = self
            .unsent
            .at
            .lock()
            .expect("unsent mark lock poisoned")
            .is_some_and(|(_, started)| started.elapsed() >= crate::messaging::outbox::DRAFT_WAIT);
        if !due || self.unsent.retry_scheduled.swap(true, Ordering::AcqRel) {
            return;
        }
        let observer = self.title.lock().expect("title observer lock poisoned");
        let state = observer.state.upgrade();
        let runtime = observer.runtime.clone();
        drop(observer);
        let (Some(state), Some(runtime)) = (state, runtime) else {
            self.unsent.retry_scheduled.store(false, Ordering::Release);
            return;
        };
        let id = self.id.clone();
        let launch = self.launch_id.clone();
        runtime.spawn_blocking(move || {
            let Some(live) = state.live_session(&id).filter(|live| live.launch_id == launch) else { return; };
            let retried = live.retry_unsent_submit(|| state.permits_automatic_input(&id));
            // A retry that ended without its key (`retry_unsent_submit`) leaves the message in the
            // box as a draft, which the notice now says, with whether it is back in its queue: only
            // for the message the user was told of, never another one's note left standing.
            if let Ok(SubmitRetry::LeftInBox(noticed)) = retried {
                let queued =
                    noticed.is_some_and(|ticket| state.composer_forget_unsent(&id, ticket));
                state.broadcast(
                    crate::messaging::write_queue::unsent_notice(live.agent, queued).about(&id),
                );
            }
            if let Err(error) = retried {
                let detail = error.to_string();
                tracing::error!(session = %id, %detail, "submit-key retry failed");
                state.broadcast(
                    crate::protocol::Notice::new(
                        crate::protocol::notice_code::SUBMIT_RETRY_FAILED,
                        format!("Retrying the submit key of a pending message failed: {detail}. Check the session's input box before continuing."),
                        &[("agent", live.agent.label()), ("detail", &detail)],
                    )
                    .about(&id),
                );
            }
            live.unsent.retry_scheduled.store(false, Ordering::Release);
            state.retry_pending_outbox(&id);
        });
    }
}

#[cfg(test)]
mod tests;
